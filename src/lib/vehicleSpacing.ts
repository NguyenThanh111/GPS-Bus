import {
  haversineKm,
  indexPolyline,
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import type { VehicleRunStatus, VehicleSimState } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

const BUS_PHYSICAL_LENGTH_M = 11.2;
const MIN_WORLD_QUEUE_SPACING_M = 22;
const MAX_VISUAL_QUEUE_SPACING_M = 58;
const VISUAL_BUMPER_GAP_FACTOR = 1.24; // 24% clean asphalt daylight between bumpers
const SAME_DIRECTION_MAX_HEADING_DIFF_DEG = 55;
const POLYLINE_MATCH_TOLERANCE_KM = 0.065;
const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;

const indexedCache = new WeakMap<RouteGeometry, IndexedPolyline>();
const scratchSample: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };

function getIndexed(
  tripId: string,
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
): IndexedPolyline | null {
  const geom = routeGeometries?.get(tripId);
  if (!geom || geom.coordinates.length < 2) return null;
  let indexed = indexedCache.get(geom);
  if (!indexed) {
    try {
      indexed = indexPolyline(geom.coordinates);
      indexedCache.set(geom, indexed);
    } catch {
      return null;
    }
  }
  return indexed;
}

function shortestAngleDiffDeg(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.abs(((((b - a) % 360) + 540) % 360) - 180);
}

function offsetLatLngBackward(
  lat: number,
  lng: number,
  headingDeg: number,
  backoffMeters: number,
): { lat: number; lng: number } {
  const rad = headingDeg * DEG_TO_RAD;
  const backNorthM = -Math.cos(rad) * backoffMeters;
  const backEastM = -Math.sin(rad) * backoffMeters;
  const cosLat = Math.max(0.1, Math.cos(lat * DEG_TO_RAD));
  return {
    lat: lat + backNorthM / METERS_PER_DEG_LAT,
    lng: lng + backEastM / (METERS_PER_DEG_LAT * cosLat),
  };
}

function statusPriorityRank(status: VehicleRunStatus): number {
  switch (status) {
    case "RUNNING":
      return 0;
    case "DWELLING":
      return 1;
    case "PAUSED":
      return 2;
    case "IDLE":
      return 3;
    case "COMPLETED":
      return 4;
    default:
      return 5;
  }
}

/**
 * Matches Bus3DLayer zoom scaling so queued 3D coaches always preserve clear asphalt
 * between front and rear bumpers at every zoom level.
 */
export function computeVisualBusSpacingMeters(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) ? zoom : 16.5;
  const zoomScale =
    safeZoom >= 17.5
      ? 1.35
      : Math.min(10.5, Math.max(1.35, 1.35 * Math.pow(2, (17.5 - safeZoom) * 0.62)));
  const visualLengthM = BUS_PHYSICAL_LENGTH_M * zoomScale;
  return Math.min(
    MAX_VISUAL_QUEUE_SPACING_M,
    Math.max(MIN_WORLD_QUEUE_SPACING_M, visualLengthM * VISUAL_BUMPER_GAP_FACTOR),
  );
}

interface PlacedPose {
  lat: number;
  lng: number;
  headingDeg: number;
  progressKm: number;
  status: VehicleRunStatus;
}

function resolveBackedOffPose(
  vehicle: Pick<VehicleSimState, "lat" | "lng" | "headingDeg" | "progressKm" | "status">,
  backoffMeters: number,
  indexed: IndexedPolyline | null,
  polylineAligned: boolean,
): PlacedPose {
  if (backoffMeters <= 0.05) {
    return {
      lat: vehicle.lat,
      lng: vehicle.lng,
      headingDeg: vehicle.headingDeg,
      progressKm: vehicle.progressKm,
      status: vehicle.status,
    };
  }

  if (indexed && polylineAligned && Number.isFinite(vehicle.progressKm)) {
    const targetKm = vehicle.progressKm - backoffMeters / 1000;
    if (targetKm >= 0) {
      samplePolylineAtKm(indexed, targetKm, scratchSample);
      return {
        lat: scratchSample.lat,
        lng: scratchSample.lng,
        headingDeg: scratchSample.headingDeg,
        progressKm: targetKm,
        status: vehicle.status,
      };
    }

    // Backing up past km 0 (e.g. multiple IDLE buses queued at a terminal start stop):
    // continue straight back along the route's initial road tangent.
    samplePolylineAtKm(indexed, 0, scratchSample);
    const extraBackMeters = -targetKm * 1000;
    const shifted = offsetLatLngBackward(
      scratchSample.lat,
      scratchSample.lng,
      scratchSample.headingDeg,
      extraBackMeters,
    );
    return {
      lat: shifted.lat,
      lng: shifted.lng,
      headingDeg: scratchSample.headingDeg,
      progressKm: 0,
      status: vehicle.status,
    };
  }

  const shifted = offsetLatLngBackward(
    vehicle.lat,
    vehicle.lng,
    vehicle.headingDeg,
    backoffMeters,
  );
  return {
    lat: shifted.lat,
    lng: shifted.lng,
    headingDeg: vehicle.headingDeg,
    progressKm: Math.max(0, vehicle.progressKm - backoffMeters / 1000),
    status: vehicle.status,
  };
}

export interface SeparateVehiclesOptions {
  routeGeometries?: ReadonlyMap<string, RouteGeometry>;
  minSpacingMeters?: number;
  lateralToleranceMeters?: number;
}

/**
 * Separates visually overlapping same-direction buses into a crisp single-file queue
 * locked onto each route's road polyline. Opposite-direction vehicles are untouched.
 */
export function separateOverlappingVehicles<T extends VehicleSimState>(
  vehicles: readonly T[],
  options: SeparateVehiclesOptions = {},
): T[] {
  if (vehicles.length <= 1) {
    return vehicles as T[];
  }

  const minSpacingMeters = Math.max(
    MIN_WORLD_QUEUE_SPACING_M,
    options.minSpacingMeters ?? MIN_WORLD_QUEUE_SPACING_M,
  );
  const lateralToleranceMeters =
    options.lateralToleranceMeters ??
    Math.min(14, Math.max(8, minSpacingMeters * 0.28));
  const routeGeometries = options.routeGeometries;

  // Sort indices deterministically front-to-back so the lead bus stays fixed at the
  // stop bar / traffic light while trailing buses line up neatly behind it.
  const sortedIndices = new Array<number>(vehicles.length);
  for (let i = 0; i < vehicles.length; i += 1) {
    sortedIndices[i] = i;
  }
  sortedIndices.sort((ia, ib) => {
    const a = vehicles[ia];
    const b = vehicles[ib];
    const rankDiff = statusPriorityRank(a.status) - statusPriorityRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    if (Math.abs(b.progressKm - a.progressKm) > 1e-5) {
      return b.progressKm - a.progressKm;
    }
    const codeCmp = a.vehicleCode.localeCompare(b.vehicleCode, undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (codeCmp !== 0) return codeCmp;
    return a.tripId.localeCompare(b.tripId);
  });

  const placed: PlacedPose[] = [];
  const results = new Array<T>(vehicles.length);
  let anyShifted = false;
  const degRejectThreshold = (minSpacingMeters * 2.5) / METERS_PER_DEG_LAT;

  for (let s = 0; s < sortedIndices.length; s += 1) {
    const origIdx = sortedIndices[s];
    const v = vehicles[origIdx];
    const indexed = getIndexed(v.tripId, routeGeometries);

    let polylineAligned = false;
    let effectiveHeading = v.headingDeg;
    if (indexed && Number.isFinite(v.progressKm) && v.progressKm >= 0) {
      samplePolylineAtKm(indexed, v.progressKm, scratchSample);
      polylineAligned =
        haversineKm(scratchSample.lat, scratchSample.lng, v.lat, v.lng) <=
        POLYLINE_MATCH_TOLERANCE_KM;
      if (polylineAligned && v.status === "IDLE" && v.headingDeg === 0 && scratchSample.headingDeg !== 0) {
        effectiveHeading = scratchSample.headingDeg;
      }
    }

    const baseVehicle = effectiveHeading !== v.headingDeg ? { ...v, headingDeg: effectiveHeading } : v;
    let backoffMeters = 0;
    let pose = resolveBackedOffPose(baseVehicle, 0, indexed, polylineAligned);
    const maxIterations = placed.length + 2;

    for (let iter = 0; iter < maxIterations; iter += 1) {
      let extraBackoffNeeded = 0;
      const headingRad = pose.headingDeg * DEG_TO_RAD;
      const fwdEast = Math.sin(headingRad);
      const fwdNorth = Math.cos(headingRad);
      const rightEast = Math.cos(headingRad);
      const rightNorth = -Math.sin(headingRad);
      const cosLat = Math.max(0.1, Math.cos(pose.lat * DEG_TO_RAD));

      for (let p = 0; p < placed.length; p += 1) {
        const other = placed[p];
        const dLat = other.lat - pose.lat;
        const dLng = other.lng - pose.lng;
        if (Math.abs(dLat) > degRejectThreshold || Math.abs(dLng) > degRejectThreshold) {
          continue;
        }

        const headingDiff = shortestAngleDiffDeg(pose.headingDeg, other.headingDeg);
        const bothIdleAtTerminal =
          v.status === "IDLE" && other.status === "IDLE" && Math.abs(dLat) < 0.0001 && Math.abs(dLng) < 0.0001;
        if (!bothIdleAtTerminal && headingDiff > SAME_DIRECTION_MAX_HEADING_DIFF_DEG) {
          continue;
        }

        const dNorthM = dLat * METERS_PER_DEG_LAT;
        const dEastM = dLng * METERS_PER_DEG_LAT * cosLat;
        const longitudinalM = dEastM * fwdEast + dNorthM * fwdNorth;
        const lateralM = Math.abs(dEastM * rightEast + dNorthM * rightNorth);

        if (lateralM > lateralToleranceMeters) continue;

        if (Math.abs(longitudinalM) < minSpacingMeters - 0.15) {
          const pushBack = Math.max(2, longitudinalM + minSpacingMeters);
          if (pushBack > extraBackoffNeeded) {
            extraBackoffNeeded = pushBack;
          }
        }
      }

      if (extraBackoffNeeded <= 0) {
        break;
      }

      backoffMeters += extraBackoffNeeded;
      pose = resolveBackedOffPose(baseVehicle, backoffMeters, indexed, polylineAligned);
    }

    placed.push(pose);
    if (backoffMeters > 0.05 || effectiveHeading !== v.headingDeg) {
      anyShifted = true;
      results[origIdx] = {
        ...v,
        lat: pose.lat,
        lng: pose.lng,
        headingDeg: pose.headingDeg,
        progressKm: pose.progressKm,
      };
    } else {
      results[origIdx] = v;
    }
  }

  return anyShifted ? results : (vehicles as T[]);
}
