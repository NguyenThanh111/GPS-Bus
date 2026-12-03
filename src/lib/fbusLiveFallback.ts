import { buildRouteKey } from "@/data/thuduc-stops";
import {
  computeFptuDepotBayPose,
  FPTU_DEPOT_HEADING_DEG,
  FPTU_DEPOT_LAT,
  FPTU_DEPOT_LNG,
  resolveDepotBayIndex,
} from "@/engine/depot";
import { calculateEtaToStop } from "@/engine/eta";
import {
  haversineKm,
  indexPolyline,
  projectPointOntoPolylineKm,
  type IndexedPolyline,
} from "@/engine/polyline";
import { isRushHour } from "@/engine/rushHour";
import {
  buildStandbyTripsForUnassignedVehicles,
  normalizeActiveTripsResponse,
  resolveFbusRequestTarget,
} from "@/lib/fbusNormalizer";
import {
  applyGeometryStopDistances,
  getCachedRouteGeometry,
  getIndexedRouteGeometry,
} from "@/lib/osrm";
import type {
  FleetSnapshot,
  FleetSnapshotRoute,
  TripStop,
  VehicleDispatchPhase,
  VehicleRunStatus,
  VehicleSimState,
} from "@/types/telemetry";

const LIVE_FALLBACK_TIMEOUT_MS = 7000;
const LIVE_FALLBACK_CACHE_TTL_MS = 350;
const VEHICLE_CATALOG_CACHE_TTL_MS = 60_000;
const LOW_FUEL_PCT = 15;
export const STALE_TELEMETRY_MS = 90_000;
const POLYLINE_PROJECTION_MAX_OFFSET_KM = 0.15;
const TERMINAL_SNAP_EPSILON_KM = 0.025;
const STOP_DWELL_PROXIMITY_KM = 0.03;

const VALID_RUN_STATUSES = new Set<VehicleRunStatus>([
  "IDLE",
  "RUNNING",
  "PAUSED",
  "DWELLING",
  "COMPLETED",
]);

const VALID_DISPATCH_PHASES = new Set<VehicleDispatchPhase>([
  "STANDBY_DEPOT",
  "DEPOT_IDLE",
  "DEADHEAD_TO_ORIGIN",
  "STAGING_AT_ORIGIN",
  "IN_SERVICE",
  "RETURNING_TO_DEPOT",
]);

interface CachedFallback {
  snapshot: FleetSnapshot | null;
  fetchedAtMs: number;
}

interface CachedVehicleCatalog {
  vehicles: unknown[];
  fetchedAtMs: number;
}

declare global {
  var __gpsBusFbusLiveFallback: CachedFallback | undefined;
  var __gpsBusFbusVehicleCatalog: CachedVehicleCatalog | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readRunStatus(value: unknown): VehicleRunStatus | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase() as VehicleRunStatus;
  return VALID_RUN_STATUSES.has(upper) ? upper : null;
}

function readDispatchPhase(value: unknown): VehicleDispatchPhase | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase() as VehicleDispatchPhase;
  return VALID_DISPATCH_PHASES.has(upper) ? upper : null;
}

function readEpochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function computeTotalDistanceKm(stops: readonly TripStop[]): number {
  if (stops.length < 2) return 0;
  const lastDeclared = stops[stops.length - 1]?.distanceFromStartKm ?? 0;
  if (lastDeclared > 0) return lastDeclared;

  let total = 0;
  for (let i = 1; i < stops.length; i += 1) {
    total += haversineKm(stops[i - 1].lat, stops[i - 1].lng, stops[i].lat, stops[i].lng);
  }
  return Math.max(0.1, Number(total.toFixed(3)));
}

function extractRawTrips(payload: unknown): Record<string, unknown>[] {
  const list = Array.isArray(payload)
    ? payload
    : asRecord(payload)?.trips && Array.isArray(asRecord(payload)?.trips)
      ? (asRecord(payload)?.trips as unknown[])
      : [];
  return list.map(asRecord).filter((item): item is Record<string, unknown> => item !== null);
}

function isRawTelemetryFresh(raw: Record<string, unknown> | undefined, nowMs: number): boolean {
  if (!raw || raw.hasLiveTelemetry !== true) return false;
  const status = readRunStatus(raw.status);
  if (status === "COMPLETED") return true;
  const updatedAtMs = readEpochMs(raw.telemetryUpdatedAt);
  if (updatedAtMs === null) return true;
  return nowMs - updatedAtMs <= STALE_TELEMETRY_MS;
}

function buildIndexedForStops(stops: readonly TripStop[]): {
  alignedStops: TripStop[];
  indexed: IndexedPolyline | null;
  hasOsrmGeometry: boolean;
} {
  if (stops.length < 2) {
    return { alignedStops: [...stops], indexed: null, hasOsrmGeometry: false };
  }
  const routeKey = buildRouteKey(stops);
  const cachedGeom = getCachedRouteGeometry(routeKey);
  if (cachedGeom && cachedGeom.coordinates.length >= 2) {
    const alignedStops =
      cachedGeom.stopDistancesKm.length === stops.length
        ? applyGeometryStopDistances(stops, cachedGeom)
        : [...stops];
    const indexed = getIndexedRouteGeometry(cachedGeom);
    if (indexed) {
      return { alignedStops, indexed, hasOsrmGeometry: true };
    }
  }

  try {
    const indexed = indexPolyline(stops.map((s) => [s.lng, s.lat]));
    const alignedStops = stops.map((s, idx) => ({
      ...s,
      distanceFromStartKm: indexed.cumKm[idx] ?? s.distanceFromStartKm,
    }));
    return { alignedStops, indexed, hasOsrmGeometry: false };
  } catch {
    return { alignedStops: [...stops], indexed: null, hasOsrmGeometry: false };
  }
}

/**
 * Converts F-BUS `/api/telemetry/live-fleet` or `/api/trips/live` (shared DB telemetry)
 * or `/api/telemetry/active-trips` into an OSRM-aligned FleetSnapshot for `/api/fleet/state` & `/embed`.
 */
export function buildFleetSnapshotFromFbusPayload(
  rawPayload: unknown,
  nowMs = Date.now(),
): FleetSnapshot | null {
  const normalized = normalizeActiveTripsResponse(rawPayload, nowMs);
  if (normalized.allTrips.length === 0) {
    return null;
  }

  const rawByTripId = new Map<string, Record<string, unknown>>();
  for (const rawItem of extractRawTrips(rawPayload)) {
    const id = typeof rawItem.tripId === "string" ? rawItem.tripId.trim() : "";
    if (id) rawByTripId.set(id, rawItem);
  }

  // Deduplicate by vehicleCode, preferring trips with fresh live telemetry first, then nearest departure.
  const bestByVehicle = new Map<string, (typeof normalized.allTrips)[number]>();
  for (const trip of normalized.allTrips) {
    const key = trip.vehicleCode.trim() || trip.tripId;
    const current = bestByVehicle.get(key);
    if (!current) {
      bestByVehicle.set(key, trip);
      continue;
    }

    const candLive = isRawTelemetryFresh(rawByTripId.get(trip.tripId), nowMs);
    const currLive = isRawTelemetryFresh(rawByTripId.get(current.tripId), nowMs);
    if (candLive !== currLive) {
      if (candLive) bestByVehicle.set(key, trip);
      continue;
    }

    const candDiff = Math.abs(Date.parse(trip.departureTime) - nowMs);
    const currDiff = Math.abs(Date.parse(current.departureTime) - nowMs);
    if (Number.isFinite(candDiff) && (!Number.isFinite(currDiff) || candDiff < currDiff)) {
      bestByVehicle.set(key, trip);
    }
  }

  const selectedTrips = Array.from(bestByVehicle.values()).sort((a, b) =>
    a.vehicleCode.localeCompare(b.vehicleCode, undefined, { numeric: true, sensitivity: "base" }),
  );

  const routes: FleetSnapshotRoute[] = [];
  const vehicles: VehicleSimState[] = [];

  for (const trip of selectedTrips) {
    if (trip.stops.length < 2) continue;

    const { alignedStops, indexed } = buildIndexedForStops(trip.stops);
    const totalDistanceKm = indexed
      ? indexed.totalDistanceKm
      : computeTotalDistanceKm(alignedStops);

    const raw = rawByTripId.get(trip.tripId);
    const rawStatus = readRunStatus(raw?.status);
    const rawPhase = readDispatchPhase(raw?.dispatchPhase);
    const rawProgressKm = readFiniteNumber(raw?.progressKm);
    const rawTotalDistKm = readFiniteNumber(raw?.totalDistanceKm);
    const rawDwellSec = readFiniteNumber(raw?.remainingDwellSec);
    const hasLive = isRawTelemetryFresh(raw, nowMs);

    const rawLat = readFiniteNumber(raw?.lat);
    const rawLng = readFiniteNumber(raw?.lng);
    const rawSpeed = readFiniteNumber(raw?.speedKmh);
    const rawFuel = readFiniteNumber(raw?.fuelLevelPct);
    const rawHeading = readFiniteNumber(raw?.headingDeg);
    const rawStopOrder = readFiniteNumber(raw?.currentStopOrder);

    const firstStop = alignedStops[0];
    const lastStop = alignedStops[alignedStops.length - 1];
    const campusStop = alignedStops.find((s) => s.kind === "CAMPUS") ?? null;
    const depotLat = campusStop?.lat ?? FPTU_DEPOT_LAT;
    const depotLng = campusStop?.lng ?? FPTU_DEPOT_LNG;

    // When backend marks a trip non-live (DEPOT_IDLE), preserve its depot coordinates (e.g. FPTU Campus
    // 10.8411, 106.8099 from F-BUS c5ccbef) instead of overwriting with the outer origin stop.
    // Only fall back to FPTU depot anchor if coordinates are missing or stale mid-route telemetry was dropped.
    const backendMarkedNonLive = raw?.hasLiveTelemetry !== true;
    const lat =
      (hasLive || backendMarkedNonLive) && rawLat !== null
        ? rawLat
        : depotLat;
    const lng =
      (hasLive || backendMarkedNonLive) && rawLng !== null
        ? rawLng
        : depotLng;
    const fuelLevelPct = Math.max(0, Math.min(100, rawFuel ?? trip.fuelLevelPct));
    const headingDeg =
      hasLive && rawHeading !== null
        ? ((Math.round(rawHeading) % 360) + 360) % 360
        : FPTU_DEPOT_HEADING_DEG;

    // Resolve progressKm strictly in OSRM polyline arc-length space (never clamped to shorter DB distance)
    let progressKm = 0;
    if (hasLive) {
      const hasMatchingServerProgress =
        rawProgressKm !== null &&
        rawTotalDistKm !== null &&
        Math.abs(rawTotalDistKm - totalDistanceKm) <= 0.08;

      if (hasMatchingServerProgress) {
        progressKm = Math.max(0, Math.min(totalDistanceKm, rawProgressKm));
      } else if (indexed) {
        const preferredKm =
          rawProgressKm !== null ? Math.max(0, Math.min(totalDistanceKm, rawProgressKm)) : undefined;
        const projected = projectPointOntoPolylineKm(indexed, lat, lng, preferredKm);
        if (projected.distanceKm <= POLYLINE_PROJECTION_MAX_OFFSET_KM) {
          progressKm = Math.max(0, Math.min(totalDistanceKm, projected.progressKm));
        } else if (rawProgressKm !== null) {
          progressKm = Math.max(0, Math.min(totalDistanceKm, rawProgressKm));
        }
      } else if (rawProgressKm !== null) {
        progressKm = Math.max(0, Math.min(totalDistanceKm, rawProgressKm));
      }
    }

    const rawSpeedSafe = hasLive ? Math.max(0, rawSpeed ?? 0) : 0;
    const depMs = Date.parse(trip.departureTime);
    const atPolylineEnd =
      totalDistanceKm > 0 && progressKm >= totalDistanceKm - TERMINAL_SNAP_EPSILON_KM;

    // Determine authoritative run status & dispatchPhase (explicit DB fields first, then resilient inference)
    let status: VehicleRunStatus;
    let dispatchPhase: VehicleDispatchPhase;
    if (!hasLive) {
      status = "IDLE";
      dispatchPhase = "DEPOT_IDLE";
    } else if (rawStatus) {
      status = rawStatus;
      dispatchPhase =
        rawPhase ??
        (rawStatus === "COMPLETED"
          ? "DEPOT_IDLE"
          : rawStatus === "IDLE"
            ? "STAGING_AT_ORIGIN"
            : "IN_SERVICE");
    } else if (rawSpeedSafe <= 0.1) {
      if (atPolylineEnd) {
        status = "COMPLETED";
        dispatchPhase = rawPhase ?? "DEPOT_IDLE";
      } else if (Number.isFinite(depMs) && nowMs < depMs) {
        status = "IDLE";
        dispatchPhase = rawPhase ?? "STAGING_AT_ORIGIN";
      } else {
        const nearAnyStop = alignedStops.some(
          (stop) => Math.abs(stop.distanceFromStartKm - progressKm) <= STOP_DWELL_PROXIMITY_KM,
        );
        if (nearAnyStop) {
          status = "DWELLING";
          dispatchPhase = rawPhase ?? "IN_SERVICE";
        } else {
          // Briefly stopped mid-segment (e.g., red traffic light)
          status = "RUNNING";
          dispatchPhase = rawPhase ?? "IN_SERVICE";
        }
      }
    } else {
      status = "RUNNING";
      dispatchPhase =
        rawPhase ??
        (Number.isFinite(depMs) && nowMs < depMs ? "DEADHEAD_TO_ORIGIN" : "IN_SERVICE");
    }

    if (status === "COMPLETED") {
      progressKm = totalDistanceKm;
    }

    const speedKmh =
      status === "IDLE" || status === "COMPLETED" || status === "DWELLING" || status === "PAUSED"
        ? 0
        : rawSpeedSafe;
    const remainingDwellSec =
      status === "DWELLING" && rawDwellSec !== null ? Math.max(0, rawDwellSec) : 0;

    // Resolve currentStopOrder consistent with SimulationEngine semantics:
    // - RUNNING: target (next) stop ahead
    // - DWELLING / COMPLETED: stop currently occupied
    // - IDLE: origin stop (1)
    let currentStopOrder =
      rawStopOrder !== null && Number.isInteger(rawStopOrder) && rawStopOrder >= 1
        ? Math.min(rawStopOrder, lastStop.stopOrder)
        : firstStop.stopOrder;

    if (status === "COMPLETED") {
      currentStopOrder = lastStop.stopOrder;
    } else if (status === "IDLE") {
      currentStopOrder = firstStop.stopOrder;
    } else if (status === "RUNNING") {
      const targetStop = alignedStops.find((s) => s.stopOrder === currentStopOrder);
      if (!targetStop || targetStop.distanceFromStartKm <= progressKm + 0.01) {
        const nextAhead =
          alignedStops.find((s) => s.distanceFromStartKm > progressKm + 0.01) ?? lastStop;
        currentStopOrder = nextAhead.stopOrder;
      }
    }

    let nextStop: TripStop | null = null;
    if (status === "COMPLETED") {
      nextStop = null;
    } else if (status === "IDLE") {
      nextStop = alignedStops[1] ?? firstStop;
    } else if (status === "DWELLING") {
      const idx = alignedStops.findIndex((s) => s.stopOrder === currentStopOrder);
      nextStop = idx >= 0 ? (alignedStops[idx + 1] ?? null) : null;
    } else {
      nextStop =
        alignedStops.find((s) => s.stopOrder === currentStopOrder) ?? lastStop;
    }

    // Compute ETA using avgSpeedKmh along OSRM polyline so red lights (speedKmh = 0) never drop ETA to null
    let etaToNextStopSec: number | null = null;
    if (nextStop && indexed && (status === "RUNNING" || status === "DWELLING")) {
      etaToNextStopSec = calculateEtaToStop({
        indexed,
        stops: alignedStops,
        targetStop: nextStop,
        progressKm,
        currentStopOrder,
        status,
        remainingDwellSec,
        fuelLevelPct,
        avgSpeedKmh: trip.avgSpeedKmh,
        manualTrafficJam: false,
        simulatedEpochMs: nowMs,
      });
    }

    let secondsUntilDeparture: number | null = null;
    if (
      Number.isFinite(depMs) &&
      (dispatchPhase === "DEPOT_IDLE" ||
        dispatchPhase === "DEADHEAD_TO_ORIGIN" ||
        dispatchPhase === "STAGING_AT_ORIGIN")
    ) {
      const deltaSec = Math.round((depMs - nowMs) / 1000);
      secondsUntilDeparture = deltaSec > 0 ? deltaSec : 0;
    }

    routes.push({
      tripId: trip.tripId,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      stops: alignedStops,
    });

    vehicles.push({
      tripId: trip.tripId,
      vehicleCode: trip.vehicleCode,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      lat: status === "COMPLETED" && indexed ? indexed.lats[indexed.vertexCount - 1] : lat,
      lng: status === "COMPLETED" && indexed ? indexed.lngs[indexed.vertexCount - 1] : lng,
      speedKmh,
      fuelLevelPct,
      currentStopOrder,
      headingDeg,
      nextStopName: nextStop?.name ?? null,
      status,
      remainingDwellSec,
      progressKm,
      totalDistanceKm,
      manualTrafficJam: false,
      inRushHourHotspotId: null,
      lowFuelWarning: fuelLevelPct <= LOW_FUEL_PCT,
      etaToNextStopSec,
      updatedAtMs: nowMs,
      dispatchPhase,
      departureTimeIso: trip.departureTime,
      secondsUntilDeparture,
    });
  }

  const nowIso = new Date(nowMs).toISOString();

  // Include unassigned active DB vehicles (e.g. spare Xe 19, Xe 20) as STANDBY_DEPOT
  // parked neatly at FPTU Campus bays; as soon as a real trip is assigned, they switch automatically.
  if (normalized.vehicles.length > 0) {
    const assignedCodes = new Set(
      vehicles.map((v) => v.vehicleCode.trim().toLowerCase()),
    );
    const standbyTrips = buildStandbyTripsForUnassignedVehicles(
      normalized.vehicles,
      assignedCodes,
      nowIso,
    );
    for (let i = 0; i < standbyTrips.length; i += 1) {
      const standby = standbyTrips[i];
      const bayIdx = resolveDepotBayIndex(standby.vehicleCode, vehicles.length + i);
      const bayPose = computeFptuDepotBayPose(bayIdx);

      routes.push({
        tripId: standby.tripId,
        routeCode: standby.routeCode,
        routeName: standby.routeName,
        stops: standby.stops,
      });

      vehicles.push({
        tripId: standby.tripId,
        vehicleCode: standby.vehicleCode,
        routeCode: standby.routeCode,
        routeName: standby.routeName,
        lat: bayPose.lat,
        lng: bayPose.lng,
        speedKmh: 0,
        fuelLevelPct: standby.fuelLevelPct,
        currentStopOrder: 1,
        headingDeg: bayPose.headingDeg,
        nextStopName: null,
        status: "IDLE",
        remainingDwellSec: 0,
        progressKm: 0,
        totalDistanceKm: 0,
        manualTrafficJam: false,
        inRushHourHotspotId: null,
        lowFuelWarning: standby.fuelLevelPct <= LOW_FUEL_PCT,
        etaToNextStopSec: null,
        updatedAtMs: nowMs,
        dispatchPhase: "STANDBY_DEPOT",
        isStandby: true,
        departureTimeIso: null,
        secondsUntilDeparture: null,
        depotBayIndex: bayPose.bayIndex,
      });
    }
  }

  if (vehicles.length === 0) {
    return null;
  }

  vehicles.sort((a, b) =>
    a.vehicleCode.localeCompare(b.vehicleCode, undefined, { numeric: true, sensitivity: "base" }),
  );

  return {
    writerId: "fbus-backend-live",
    simulatedTimeIso: nowIso,
    timeScale: 1,
    isRushHour: isRushHour(nowMs),
    dataSourceMode: "LIVE",
    routes,
    vehicles,
    updatedAtIso: nowIso,
  };
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; data: unknown } | null> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(LIVE_FALLBACK_TIMEOUT_MS),
      cache: "no-store",
    });
    if (res.status >= 300 && res.status < 400) return null;
    if (!res.ok) return { status: res.status, data: null };
    const text = await res.text();
    if (!text.trim()) return { status: res.status, data: null };
    return { status: res.status, data: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

async function resolveCachedVehicleCatalog(
  baseUrl: string,
  headers: Record<string, string>,
  nowMs: number,
): Promise<unknown[]> {
  const cached = globalThis.__gpsBusFbusVehicleCatalog;
  if (cached && nowMs - cached.fetchedAtMs < VEHICLE_CATALOG_CACHE_TTL_MS) {
    return cached.vehicles;
  }

  const activeRes = await fetchJsonWithTimeout(
    `${baseUrl}/api/telemetry/active-trips`,
    headers,
  );
  const rawVehicles = asRecord(activeRes?.data)?.vehicles;
  const vehicles = Array.isArray(rawVehicles) ? rawVehicles : [];
  if (vehicles.length > 0) {
    globalThis.__gpsBusFbusVehicleCatalog = { vehicles, fetchedAtMs: nowMs };
  }
  return vehicles;
}

export async function fetchFbusLiveFallbackSnapshot(
  nowMs = Date.now(),
): Promise<FleetSnapshot | null> {
  const cached = globalThis.__gpsBusFbusLiveFallback;
  if (cached && nowMs - cached.fetchedAtMs < LIVE_FALLBACK_CACHE_TTL_MS) {
    return cached.snapshot;
  }

  const target = resolveFbusRequestTarget();
  if (!target.ok) {
    return null;
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (target.telemetryKey) {
    headers["X-Telemetry-Key"] = target.telemetryKey;
  }

  // Prefer `/api/telemetry/live-fleet` (authenticated via X-Telemetry-Key, avoids 401 on JWT-protected /api/trips/live);
  // fall back to `/api/telemetry/active-trips` if running against an older backend release.
  let payload: unknown = null;
  const liveFleetRes = await fetchJsonWithTimeout(
    `${target.baseUrl}/api/telemetry/live-fleet`,
    headers,
  );
  if (liveFleetRes && liveFleetRes.status === 200 && liveFleetRes.data !== null) {
    const obj = asRecord(liveFleetRes.data);
    if (obj && (!Array.isArray(obj.vehicles) || obj.vehicles.length === 0)) {
      // Older backend release without `vehicles` on live-fleet: merge cached catalog so Xe 19 & 20 are always visible
      const catalog = await resolveCachedVehicleCatalog(target.baseUrl, headers, nowMs);
      payload = catalog.length > 0 ? { ...obj, vehicles: catalog } : obj;
    } else {
      if (obj && Array.isArray(obj.vehicles) && obj.vehicles.length > 0) {
        globalThis.__gpsBusFbusVehicleCatalog = { vehicles: obj.vehicles, fetchedAtMs: nowMs };
      }
      payload = liveFleetRes.data;
    }
  } else {
    const activeRes = await fetchJsonWithTimeout(
      `${target.baseUrl}/api/telemetry/active-trips`,
      headers,
    );
    if (activeRes && activeRes.status === 200 && activeRes.data !== null) {
      payload = activeRes.data;
    }
  }

  const snapshot = payload ? buildFleetSnapshotFromFbusPayload(payload, nowMs) : null;
  globalThis.__gpsBusFbusLiveFallback = { snapshot, fetchedAtMs: nowMs };
  return snapshot;
}
