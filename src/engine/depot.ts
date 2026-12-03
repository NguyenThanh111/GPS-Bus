import { INTERMEDIATE_STOP_DWELL_SEC } from "@/engine/eta";
import type { ActiveTrip, TripStop, VehicleDispatchPhase } from "@/types/telemetry";

// FPT University HCM Campus central bus depot anchor (Khu Công Nghệ Cao, TP. Thủ Đức)
export const FPTU_DEPOT_LAT = 10.8411;
export const FPTU_DEPOT_LNG = 106.8099;
export const FPTU_DEPOT_HEADING_DEG = 122;
export const FPTU_STAGING_BUFFER_SEC = 180; // Arrive at origin stop 3 minutes before departureTime
export const REAL_WORLD_TERMINAL_DWELL_SEC = 10;
export const AUTO_REFUEL_LOW_THRESHOLD_PCT = 20.0;

const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const BAY_LATERAL_SPACING_M = 4.5;
const BAY_ROW_SPACING_M = 15.0;
const BAYS_PER_ROW = 10;

export interface DepotBayPose {
  bayIndex: number;
  lat: number;
  lng: number;
  headingDeg: number;
}

export interface RealWorldTripTimeline {
  startsAtFptu: boolean;
  deadheadStartMs: number;
  stagingArriveMs: number;
  departureMs: number;
  tripEndMs: number;
  returnDepotArriveMs: number;
  deadheadTravelSec: number;
  inServiceDurationSec: number;
  returnTravelSec: number;
}

export interface RealWorldPhaseEvaluation {
  phase: VehicleDispatchPhase;
  secondsUntilDeparture: number | null;
  /** Progress in [0, 1] along the active deadhead / in-service / return leg, or null when stationary. */
  legFraction: number | null;
}

export function isFptuCampusStop(
  stop: Pick<TripStop, "locationId" | "name" | "kind"> | null | undefined,
): boolean {
  if (!stop) return false;
  if (stop.kind === "CAMPUS") return true;
  const id = stop.locationId.trim().toUpperCase();
  if (id === "LOC-FPTU") return true;
  const lower = stop.name.trim().toLowerCase();
  return lower.includes("fptu") || lower.includes("fpt university") || lower.includes("đại học fpt");
}

/**
 * Computes a deterministic, non-overlapping parking bay at FPTU Campus for up to 20+ buses
 * arranged in two parallel rows of 10 bays.
 */
export function computeFptuDepotBayPose(bayIndex: number): DepotBayPose {
  const safeIndex = Number.isInteger(bayIndex) && bayIndex >= 0 ? bayIndex : 0;
  const row = Math.floor(safeIndex / BAYS_PER_ROW);
  const col = safeIndex % BAYS_PER_ROW;

  // Local depot frame aligned with FPTU Campus frontage road (~122deg heading)
  const headingRad = FPTU_DEPOT_HEADING_DEG * DEG_TO_RAD;
  const forwardNorth = Math.cos(headingRad);
  const forwardEast = Math.sin(headingRad);
  const rightNorth = Math.cos(headingRad + Math.PI / 2);
  const rightEast = Math.sin(headingRad + Math.PI / 2);

  const centeredCol = col - (BAYS_PER_ROW - 1) * 0.5;
  const alongMeters = -row * BAY_ROW_SPACING_M;
  const acrossMeters = centeredCol * BAY_LATERAL_SPACING_M;

  const dNorth = alongMeters * forwardNorth + acrossMeters * rightNorth;
  const dEast = alongMeters * forwardEast + acrossMeters * rightEast;

  const dLat = dNorth / METERS_PER_DEG_LAT;
  const cosLat = Math.max(0.1, Math.cos(FPTU_DEPOT_LAT * DEG_TO_RAD));
  const dLng = dEast / (METERS_PER_DEG_LAT * cosLat);

  return {
    bayIndex: safeIndex,
    lat: FPTU_DEPOT_LAT + dLat,
    lng: FPTU_DEPOT_LNG + dLng,
    headingDeg: FPTU_DEPOT_HEADING_DEG,
  };
}

export function resolveDepotBayIndex(vehicleCode: string, fallbackIndex = 0): number {
  const numeric = Number.parseInt(vehicleCode.replace(/\D+/g, ""), 10);
  if (Number.isInteger(numeric) && numeric >= 1) {
    return numeric - 1;
  }
  return Math.max(0, fallbackIndex);
}

export function estimateLegTravelSec(
  distanceKm: number,
  avgSpeedKmh: number,
  stopCount: number,
  includeStopDwells: boolean,
): number {
  const safeDist = Number.isFinite(distanceKm) && distanceKm > 0 ? distanceKm : 0;
  const safeSpeed = Number.isFinite(avgSpeedKmh) && avgSpeedKmh > 0 ? avgSpeedKmh : 38;
  const driveSec = (safeDist / safeSpeed) * 3600;
  if (!includeStopDwells) {
    return Math.max(0, Math.round(driveSec));
  }
  const intermediateStops = Math.max(0, stopCount - 2);
  return Math.max(
    10,
    Math.round(driveSec + intermediateStops * INTERMEDIATE_STOP_DWELL_SEC + REAL_WORLD_TERMINAL_DWELL_SEC),
  );
}

/**
 * Builds the real-world Unix-timestamp lifecycle of a scheduled trip anchored at FPTU Campus depot:
 * - IN trips (origin outside FPTU): leave FPTU early by `deadheadTravelSec + 3min`, stage at origin stop,
 *   depart at exact `departureTime`, finish at FPTU Campus.
 * - OUT trips (origin at FPTU): stage at FPTU 3min early, depart at exact `departureTime`,
 *   finish at outer terminal, then return empty to FPTU Campus depot.
 */
export function buildRealWorldTripTimeline(params: {
  departureTimeIso: string;
  firstStop: Pick<TripStop, "locationId" | "name" | "kind"> | null | undefined;
  forwardDistanceKm: number;
  returnDistanceKm: number;
  avgSpeedKmh: number;
  stopCount: number;
  stagingBufferSec?: number;
}): RealWorldTripTimeline | null {
  const departureMs = Date.parse(params.departureTimeIso);
  if (!Number.isFinite(departureMs)) return null;

  const stagingBufferSec = params.stagingBufferSec ?? FPTU_STAGING_BUFFER_SEC;
  const startsAtFptu = isFptuCampusStop(params.firstStop);
  const inServiceDurationSec = estimateLegTravelSec(
    params.forwardDistanceKm,
    params.avgSpeedKmh,
    params.stopCount,
    true,
  );
  const returnLegTravelSec = estimateLegTravelSec(
    params.returnDistanceKm > 0 ? params.returnDistanceKm : params.forwardDistanceKm,
    params.avgSpeedKmh,
    2,
    false,
  );

  const deadheadTravelSec = startsAtFptu ? 0 : returnLegTravelSec;
  const returnTravelSec = startsAtFptu ? returnLegTravelSec : 0;

  const stagingArriveMs = departureMs - stagingBufferSec * 1000;
  const deadheadStartMs = stagingArriveMs - deadheadTravelSec * 1000;
  const tripEndMs = departureMs + inServiceDurationSec * 1000;
  const returnDepotArriveMs = tripEndMs + returnTravelSec * 1000;

  return {
    startsAtFptu,
    deadheadStartMs,
    stagingArriveMs,
    departureMs,
    tripEndMs,
    returnDepotArriveMs,
    deadheadTravelSec,
    inServiceDurationSec,
    returnTravelSec,
  };
}

export function evaluateRealWorldPhase(
  timeline: RealWorldTripTimeline,
  nowMs: number,
): RealWorldPhaseEvaluation {
  if (nowMs < timeline.deadheadStartMs) {
    return {
      phase: "DEPOT_IDLE",
      secondsUntilDeparture: Math.max(0, Math.round((timeline.departureMs - nowMs) / 1000)),
      legFraction: null,
    };
  }

  if (!timeline.startsAtFptu && nowMs < timeline.stagingArriveMs && timeline.deadheadTravelSec > 0) {
    const elapsedSec = (nowMs - timeline.deadheadStartMs) / 1000;
    return {
      phase: "DEADHEAD_TO_ORIGIN",
      secondsUntilDeparture: Math.max(0, Math.round((timeline.departureMs - nowMs) / 1000)),
      legFraction: Math.max(0, Math.min(1, elapsedSec / timeline.deadheadTravelSec)),
    };
  }

  if (nowMs < timeline.departureMs) {
    return {
      phase: "STAGING_AT_ORIGIN",
      secondsUntilDeparture: Math.max(0, Math.round((timeline.departureMs - nowMs) / 1000)),
      legFraction: 0,
    };
  }

  if (nowMs < timeline.tripEndMs) {
    const elapsedSec = (nowMs - timeline.departureMs) / 1000;
    return {
      phase: "IN_SERVICE",
      secondsUntilDeparture: 0,
      legFraction: Math.max(0, Math.min(1, elapsedSec / Math.max(1, timeline.inServiceDurationSec))),
    };
  }

  if (timeline.startsAtFptu && nowMs < timeline.returnDepotArriveMs && timeline.returnTravelSec > 0) {
    const elapsedSec = (nowMs - timeline.tripEndMs) / 1000;
    return {
      phase: "RETURNING_TO_DEPOT",
      secondsUntilDeparture: null,
      legFraction: Math.max(0, Math.min(1, elapsedSec / timeline.returnTravelSec)),
    };
  }

  return {
    phase: "DEPOT_IDLE",
    secondsUntilDeparture: null,
    legFraction: null,
  };
}

/**
 * Selects the exact active or next upcoming real-world trip for a vehicle using full Unix timestamps:
 * 1. A trip whose active real-world lifecycle `[deadheadStartMs, returnDepotArriveMs)` contains `nowMs`.
 * 2. Otherwise the earliest upcoming trip (`departureMs >= nowMs`).
 * 3. Fallback to the most recent trip if all trips in the window have already completed.
 */
export function pickRealWorldTripForVehicle(
  vehicleTrips: readonly ActiveTrip[],
  nowMs: number,
  distanceByTripId?: ReadonlyMap<string, number>,
): ActiveTrip | null {
  if (vehicleTrips.length === 0) return null;
  if (vehicleTrips.length === 1) return vehicleTrips[0];

  const sorted = [...vehicleTrips].sort((a, b) => {
    const da = Date.parse(a.departureTime);
    const db = Date.parse(b.departureTime);
    if (Number.isFinite(da) && Number.isFinite(db) && da !== db) {
      return da - db;
    }
    return a.tripId.localeCompare(b.tripId);
  });

  // 1. Prefer a trip currently active in any phase (deadhead, staging, in-service, or returning to depot)
  for (const trip of sorted) {
    const lastStopDist = trip.stops[trip.stops.length - 1]?.distanceFromStartKm ?? 6;
    const distKm = distanceByTripId?.get(trip.tripId) ?? (lastStopDist > 0 ? lastStopDist : 6);
    const timeline = buildRealWorldTripTimeline({
      departureTimeIso: trip.departureTime,
      firstStop: trip.stops[0],
      forwardDistanceKm: distKm,
      returnDistanceKm: distKm,
      avgSpeedKmh: trip.avgSpeedKmh,
      stopCount: trip.stops.length,
    });
    if (!timeline) continue;
    if (nowMs >= timeline.deadheadStartMs && nowMs < timeline.returnDepotArriveMs) {
      return trip;
    }
  }

  // 2. Otherwise pick the earliest upcoming trip
  for (const trip of sorted) {
    const depMs = Date.parse(trip.departureTime);
    if (Number.isFinite(depMs) && depMs >= nowMs) {
      return trip;
    }
  }

  // 3. Fallback to the most recent trip
  return sorted[sorted.length - 1];
}
