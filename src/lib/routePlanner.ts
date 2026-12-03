import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  buildRouteKey,
  normalizeStationText,
  resolveCanonicalLocationId,
  THUDUC_STOPS,
} from "@/data/thuduc-stops";
import {
  calculateEtaToStop,
  calculateSegmentTravelSec,
  CONGESTED_ETA_SPEED_KMH,
  INTERMEDIATE_STOP_DWELL_SEC,
} from "@/engine/eta";
import { haversineKm, indexPolyline, type IndexedPolyline } from "@/engine/polyline";
import { findContainingHotspot, isRushHour } from "@/engine/rushHour";
import { buildFallbackRouteGeometry } from "@/lib/osrm";
import type {
  FleetSnapshotRoute,
  TrafficHotspot,
  TripStop,
  VehicleSimState,
} from "@/types/telemetry";
import type {
  CanonicalStop,
  RouteGeometry,
  RoutePlanMatch,
  StopIncomingEta,
} from "@/types/transit";

export const DEFAULT_FBUS_WEB_URL = "https://fbus-shuttle-reservation.vercel.app";
const DEFAULT_PLANNER_SPEED_KMH = 38.0;
const RUSH_HOUR_DELAY_THRESHOLD_SEC = 15;

export type RouteRegionFilter = "ALL" | "THU_DUC";

export interface RoutePlannerRouteInput {
  tripId: string;
  routeCode: string;
  routeName: string;
  avgSpeedKmh?: number;
  stops: readonly TripStop[];
}

export interface RoutePlanResultMatch extends RoutePlanMatch {
  fromStopName: string;
  toStopName: string;
  intermediateStopCount: number;
  hasRushHourDelay: boolean;
}

export type RoutePlanStatus = "OK" | "INCOMPLETE" | "SAME_STOP" | "NO_MATCH";

export interface RoutePlanResult {
  status: RoutePlanStatus;
  matches: RoutePlanResultMatch[];
  isRushHour: boolean;
}

export interface FilterRoutesOptions {
  query?: string;
  region?: RouteRegionFilter;
}

export interface PlanDirectRoutesOptions {
  originLocationId: string;
  destinationLocationId: string;
  routes: readonly RoutePlannerRouteInput[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  simulatedEpochMs?: number;
  isRushHourOverride?: boolean;
  hotspots?: readonly TrafficHotspot[];
}

const THU_DUC_CANONICAL_STOP_IDS = new Set<string>([
  ...THUDUC_STOPS.map((stop) => stop.locationId),
  "LOC-MDHQG",
  "LOC-CTNP",
  "LOC-VCTD",
  "LOC-LVV",
]);

export function normalizePlannerStopId(locationId: string, name?: string): string {
  if (!locationId.trim() && !name?.trim()) return "";
  return (
    resolveCanonicalLocationId(locationId) ??
    resolveCanonicalLocationId(name) ??
    locationId.trim().toUpperCase()
  );
}

// Filters TD-*, FB-01..04 (incl. FB-01E-IN/OUT), and Thu Duc LEGACY routes
export function isThuDucRoute(
  route: Pick<RoutePlannerRouteInput, "routeCode" | "stops">,
): boolean {
  const code = route.routeCode.trim().toUpperCase();
  if (/^TD-/i.test(code)) return true;
  if (/^FB-0[1-4](?:$|[^0-9])/i.test(code)) return true;
  if (code === "LEGACY") {
    if (route.stops.length === 0) return false;
    return route.stops.every((stop) =>
      THU_DUC_CANONICAL_STOP_IDS.has(normalizePlannerStopId(stop.locationId, stop.name)),
    );
  }
  return false;
}

export function filterRoutes<T extends RoutePlannerRouteInput>(
  routes: readonly T[],
  options: FilterRoutesOptions = {},
): T[] {
  const region = options.region ?? "ALL";
  const normalizedQuery = normalizeStationText(options.query ?? "");

  return routes.filter((route) => {
    if (region === "THU_DUC" && !isThuDucRoute(route)) {
      return false;
    }

    if (!normalizedQuery) return true;

    const haystackParts = [
      route.routeCode,
      route.routeName,
      ...route.stops.map((stop) => stop.name),
    ];

    return haystackParts.some((part) => normalizeStationText(part).includes(normalizedQuery));
  });
}

export function collectPlannerStops(
  routes: readonly RoutePlannerRouteInput[],
): CanonicalStop[] {
  const byId = new Map<string, CanonicalStop>();

  for (const route of routes) {
    for (const stop of route.stops) {
      const key = normalizePlannerStopId(stop.locationId, stop.name);
      if (key && !byId.has(key)) {
        byId.set(key, {
          locationId: key,
          name: stop.name,
          kind: stop.kind,
          lat: stop.lat,
          lng: stop.lng,
        });
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

function lookupGeometry(
  routeGeometries: PlanDirectRoutesOptions["routeGeometries"],
  tripId: string,
  routeKey: string,
): RouteGeometry | null {
  if (!routeGeometries) return null;
  if (routeGeometries instanceof Map) {
    return routeGeometries.get(tripId) ?? routeGeometries.get(routeKey) ?? null;
  }
  const record = routeGeometries as Readonly<Record<string, RouteGeometry>>;
  return record[tripId] ?? record[routeKey] ?? null;
}

function estimateFallbackSegmentTravelSec(
  stops: readonly TripStop[],
  originIdx: number,
  destIdx: number,
  avgSpeedKmh: number,
  rushHourActive: boolean,
  hotspots: readonly TrafficHotspot[],
): { distanceKm: number; durationSec: number } {
  let distanceKm = 0;
  let durationSec = 0;

  for (let i = originIdx; i < destIdx; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    const stopDeltaKm = b.distanceFromStartKm - a.distanceFromStartKm;
    const legKm =
      Number.isFinite(stopDeltaKm) && stopDeltaKm > 0
        ? stopDeltaKm
        : haversineKm(a.lat, a.lng, b.lat, b.lng);

    const midLat = (a.lat + b.lat) * 0.5;
    const midLng = (a.lng + b.lng) * 0.5;
    const inHotspot =
      rushHourActive &&
      (findContainingHotspot(a.lat, a.lng, hotspots) !== null ||
        findContainingHotspot(midLat, midLng, hotspots) !== null ||
        findContainingHotspot(b.lat, b.lng, hotspots) !== null);

    const legSpeed = inHotspot ? CONGESTED_ETA_SPEED_KMH : avgSpeedKmh;
    distanceKm += legKm;
    durationSec += (legKm / legSpeed) * 3600;
  }

  return { distanceKm, durationSec };
}

export function planDirectRoutes(options: PlanDirectRoutesOptions): RoutePlanResult {
  const {
    originLocationId,
    destinationLocationId,
    routes,
    routeGeometries,
    simulatedEpochMs,
    isRushHourOverride,
    hotspots = THUDUC_HOTSPOTS,
  } = options;

  const rushHourActive =
    typeof isRushHourOverride === "boolean"
      ? isRushHourOverride
      : typeof simulatedEpochMs === "number"
        ? isRushHour(simulatedEpochMs)
        : false;

  const originKey = originLocationId.trim() ? normalizePlannerStopId(originLocationId) : "";
  const destKey = destinationLocationId.trim() ? normalizePlannerStopId(destinationLocationId) : "";

  if (!originKey || !destKey) {
    return { status: "INCOMPLETE", matches: [], isRushHour: rushHourActive };
  }

  if (originKey === destKey) {
    return { status: "SAME_STOP", matches: [], isRushHour: rushHourActive };
  }

  const indexedCache = new Map<string, IndexedPolyline>();
  const matches: RoutePlanResultMatch[] = [];
  const seenSignatures = new Set<string>();

  for (const route of routes) {
    const sortedStops = [...route.stops].sort((a, b) => a.stopOrder - b.stopOrder);
    let originIdx = -1;
    let destIdx = -1;

    for (let i = 0; i < sortedStops.length; i += 1) {
      const stopKey = normalizePlannerStopId(sortedStops[i].locationId, sortedStops[i].name);
      if (originIdx === -1 && stopKey === originKey) {
        originIdx = i;
      } else if (originIdx !== -1 && stopKey === destKey) {
        destIdx = i;
        break;
      }
    }

    if (originIdx === -1 || destIdx === -1) continue;

    const originStop = sortedStops[originIdx];
    const destStop = sortedStops[destIdx];
    if (originStop.stopOrder >= destStop.stopOrder) continue;

    const routeKey = buildRouteKey(sortedStops);

    // Deduplicate identical routeCode + corridor + leg direction while keeping distinct LEGACY corridors
    const signature = `${route.routeCode.trim().toUpperCase()}|${routeKey}|${originStop.stopOrder}|${destStop.stopOrder}`;
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);

    const avgSpeedKmh =
      typeof route.avgSpeedKmh === "number" &&
      Number.isFinite(route.avgSpeedKmh) &&
      route.avgSpeedKmh > 0
        ? route.avgSpeedKmh
        : DEFAULT_PLANNER_SPEED_KMH;

    const intermediateStopCount = Math.max(0, destIdx - originIdx - 1);
    const dwellSec = intermediateStopCount * INTERMEDIATE_STOP_DWELL_SEC;

    const geometry = lookupGeometry(routeGeometries, route.tripId, routeKey);

    let distanceKm: number;
    let travelSec: number;
    let freeFlowTravelSec: number;

    if (geometry && geometry.coordinates.length >= 2) {
      let indexed = indexedCache.get(geometry.routeKey);
      if (!indexed) {
        indexed = indexPolyline(geometry.coordinates);
        indexedCache.set(geometry.routeKey, indexed);
      }

      const hasStopDistances = geometry.stopDistancesKm.length === sortedStops.length;
      const fromKm = hasStopDistances
        ? geometry.stopDistancesKm[originIdx]
        : originStop.distanceFromStartKm;
      const toKm = hasStopDistances
        ? geometry.stopDistancesKm[destIdx]
        : destStop.distanceFromStartKm;

      distanceKm = Math.max(0, toKm - fromKm);
      travelSec = calculateSegmentTravelSec(indexed, fromKm, toKm, avgSpeedKmh, {
        rushHourActive,
        hotspots,
      });
      freeFlowTravelSec = calculateSegmentTravelSec(indexed, fromKm, toKm, avgSpeedKmh, {
        rushHourActive: false,
        hotspots,
      });
    } else {
      const est = estimateFallbackSegmentTravelSec(
        sortedStops,
        originIdx,
        destIdx,
        avgSpeedKmh,
        rushHourActive,
        hotspots,
      );
      const freeFlowEst = estimateFallbackSegmentTravelSec(
        sortedStops,
        originIdx,
        destIdx,
        avgSpeedKmh,
        false,
        hotspots,
      );
      distanceKm = est.distanceKm;
      travelSec = est.durationSec;
      freeFlowTravelSec = freeFlowEst.durationSec;
    }

    matches.push({
      tripId: route.tripId,
      routeCode: route.routeCode,
      routeName: route.routeName,
      fromStopOrder: originStop.stopOrder,
      toStopOrder: destStop.stopOrder,
      fromStopName: originStop.name,
      toStopName: destStop.name,
      intermediateStopCount,
      distanceKm: Number(distanceKm.toFixed(2)),
      estimatedDurationSec: Math.max(0, Math.round(travelSec + dwellSec)),
      hasRushHourDelay:
        rushHourActive && travelSec - freeFlowTravelSec > RUSH_HOUR_DELAY_THRESHOLD_SEC,
    });
  }

  matches.sort((a, b) => {
    if (a.estimatedDurationSec !== b.estimatedDurationSec) {
      return a.estimatedDurationSec - b.estimatedDurationSec;
    }
    if (a.distanceKm !== b.distanceKm) {
      return a.distanceKm - b.distanceKm;
    }
    return a.routeCode.localeCompare(b.routeCode);
  });

  return {
    status: matches.length > 0 ? "OK" : "NO_MATCH",
    matches,
    isRushHour: rushHourActive,
  };
}

// ponytail: strict http/https URL guard using standard URL constructor with safe default fallback
export function buildFbusTripsUrl(baseUrl?: string | null): string {
  const candidate = baseUrl?.trim();
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.username === "" &&
        parsed.password === ""
      ) {
        return new URL("/trips", candidate).toString();
      }
    } catch {
      // Fall through to safe default URL
    }
  }
  return new URL("/trips", DEFAULT_FBUS_WEB_URL).toString();
}

export function isVehicleOutOfFuel(
  vehicle: Pick<VehicleSimState, "fuelLevelPct">,
): boolean {
  return vehicle.fuelLevelPct <= 0;
}

export function isVehicleLowFuel(
  vehicle: Pick<VehicleSimState, "fuelLevelPct" | "lowFuelWarning">,
): boolean {
  return vehicle.fuelLevelPct > 0 && (vehicle.lowFuelWarning || vehicle.fuelLevelPct < 15);
}

export function isVehicleCongested(
  vehicle: Pick<
    VehicleSimState,
    "status" | "fuelLevelPct" | "manualTrafficJam" | "inRushHourHotspotId" | "speedKmh"
  >,
): boolean {
  if (
    vehicle.status === "IDLE" ||
    vehicle.status === "COMPLETED" ||
    vehicle.fuelLevelPct <= 0
  ) {
    return false;
  }
  return (
    vehicle.manualTrafficJam ||
    Boolean(vehicle.inRushHourHotspotId) ||
    (vehicle.status === "RUNNING" && vehicle.speedKmh < 12)
  );
}

export function formatEtaVi(etaSec: number | null): string {
  if (etaSec === null || !Number.isFinite(etaSec) || etaSec < 0) return "--";
  if (etaSec === 0) return "Đang tại trạm";
  if (etaSec < 60) return "< 1 phút";
  return `~${Math.round(etaSec / 60)} phút`;
}

export function formatDistanceVi(km: number): string {
  if (!Number.isFinite(km) || km < 0) return "--";
  if (km < 1) {
    return `${Math.round(km * 1000)} m`;
  }
  return `${km.toFixed(1)} km`;
}

export interface StopIncomingEtaItem extends StopIncomingEta {
  status: VehicleSimState["status"];
  remainingDwellSec: number;
}

export interface ComputeStopIncomingEtasInput {
  targetStop: Pick<CanonicalStop, "locationId" | "name">;
  routes: readonly FleetSnapshotRoute[];
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  tripAvgSpeedKmhById?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  simulatedEpochMs: number;
  hotspots?: readonly TrafficHotspot[];
}

function getAvgSpeedForVehicle(
  tripAvgSpeedKmhById: ComputeStopIncomingEtasInput["tripAvgSpeedKmhById"],
  vehicle: VehicleSimState,
): number {
  if (tripAvgSpeedKmhById) {
    const mapped =
      tripAvgSpeedKmhById instanceof Map
        ? tripAvgSpeedKmhById.get(vehicle.tripId)
        : (tripAvgSpeedKmhById as Readonly<Record<string, number>>)[vehicle.tripId];
    if (typeof mapped === "number" && Number.isFinite(mapped) && mapped > 0) {
      return mapped;
    }
  }
  return vehicle.speedKmh >= 12 ? vehicle.speedKmh : DEFAULT_PLANNER_SPEED_KMH;
}

export function computeStopIncomingEtas(
  input: ComputeStopIncomingEtasInput,
): StopIncomingEtaItem[] {
  const {
    targetStop,
    routes,
    vehicles,
    routeGeometries,
    tripAvgSpeedKmhById,
    simulatedEpochMs,
    hotspots = THUDUC_HOTSPOTS,
  } = input;

  const targetKey = normalizePlannerStopId(targetStop.locationId, targetStop.name);
  const routesByTripId = new Map<string, FleetSnapshotRoute>();
  for (const route of routes) {
    routesByTripId.set(route.tripId, route);
  }

  const indexedCache = new Map<string, IndexedPolyline>();
  const rushHourNow = isRushHour(simulatedEpochMs);
  const incoming: StopIncomingEtaItem[] = [];

  for (const vehicle of vehicles) {
    // Strictly exclude IDLE, COMPLETED, and out-of-fuel (<= 0%) vehicles
    if (
      vehicle.status === "IDLE" ||
      vehicle.status === "COMPLETED" ||
      vehicle.fuelLevelPct <= 0
    ) {
      continue;
    }

    const route = routesByTripId.get(vehicle.tripId);
    if (!route || route.stops.length < 2) continue;

    const sortedStops = [...route.stops].sort((a, b) => a.stopOrder - b.stopOrder);
    const matchedIdx = sortedStops.findIndex(
      (stop) => normalizePlannerStopId(stop.locationId, stop.name) === targetKey,
    );
    if (matchedIdx === -1) continue;
    if (sortedStops[matchedIdx].stopOrder < vehicle.currentStopOrder) continue;

    const routeKey = buildRouteKey(sortedStops);
    const geometry =
      lookupGeometry(routeGeometries, vehicle.tripId, routeKey) ??
      buildFallbackRouteGeometry(routeKey, sortedStops);
    if (geometry.coordinates.length < 2) continue;

    const alignedStops =
      geometry.stopDistancesKm.length === sortedStops.length
        ? sortedStops.map((stop, idx) => ({
            ...stop,
            distanceFromStartKm: geometry.stopDistancesKm[idx],
          }))
        : sortedStops;
    const matchedStop = alignedStops[matchedIdx];

    let indexed = indexedCache.get(geometry.routeKey);
    if (!indexed) {
      indexed = indexPolyline(geometry.coordinates);
      indexedCache.set(geometry.routeKey, indexed);
    }

    const avgSpeedKmh = getAvgSpeedForVehicle(tripAvgSpeedKmhById, vehicle);
    const etaSec = calculateEtaToStop({
      indexed,
      stops: alignedStops,
      targetStop: matchedStop,
      progressKm: vehicle.progressKm,
      currentStopOrder: vehicle.currentStopOrder,
      status: vehicle.status,
      remainingDwellSec: vehicle.remainingDwellSec,
      fuelLevelPct: vehicle.fuelLevelPct,
      avgSpeedKmh,
      manualTrafficJam: vehicle.manualTrafficJam,
      simulatedEpochMs,
      hotspots,
    });

    if (etaSec === null) continue;

    let routeAheadCongested = false;
    if (rushHourNow && !vehicle.manualTrafficJam && !vehicle.inRushHourHotspotId) {
      const freeFlowEta = calculateEtaToStop({
        indexed,
        stops: alignedStops,
        targetStop: matchedStop,
        progressKm: vehicle.progressKm,
        currentStopOrder: vehicle.currentStopOrder,
        status: vehicle.status,
        remainingDwellSec: vehicle.remainingDwellSec,
        fuelLevelPct: vehicle.fuelLevelPct,
        avgSpeedKmh,
        manualTrafficJam: false,
        simulatedEpochMs,
        hotspots: [],
      });
      if (freeFlowEta !== null && etaSec - freeFlowEta > RUSH_HOUR_DELAY_THRESHOLD_SEC) {
        routeAheadCongested = true;
      }
    }

    const isCongested =
      vehicle.manualTrafficJam ||
      Boolean(vehicle.inRushHourHotspotId) ||
      (vehicle.status === "RUNNING" && vehicle.speedKmh < 12) ||
      routeAheadCongested;

    incoming.push({
      tripId: vehicle.tripId,
      routeCode: vehicle.routeCode,
      routeName: vehicle.routeName,
      vehicleCode: vehicle.vehicleCode,
      remainingDistanceKm: Math.max(0, matchedStop.distanceFromStartKm - vehicle.progressKm),
      speedKmh: vehicle.speedKmh,
      etaSec,
      isCongested,
      status: vehicle.status,
      remainingDwellSec: vehicle.remainingDwellSec,
    });
  }

  incoming.sort((a, b) => {
    if (a.etaSec !== b.etaSec) return a.etaSec - b.etaSec;
    if (a.remainingDistanceKm !== b.remainingDistanceKm) {
      return a.remainingDistanceKm - b.remainingDistanceKm;
    }
    return a.vehicleCode.localeCompare(b.vehicleCode, undefined, { numeric: true });
  });

  return incoming;
}
