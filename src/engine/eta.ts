import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  haversineKm,
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import { findContainingHotspot, isRushHour } from "@/engine/rushHour";
import type {
  TrafficHotspot,
  TripStop,
  VehicleDispatchPhase,
  VehicleRunStatus,
} from "@/types/telemetry";

export const ETA_SEGMENT_KM = 0.1; // 100m polyline sampling resolution
export const CONGESTED_ETA_SPEED_KMH = 8.0;
export const INTERMEDIATE_STOP_DWELL_SEC = 5;
export const APPROACHING_DESTINATION_METERS = 500;
export const ARRIVED_DESTINATION_METERS = 50;
const DEFAULT_FALLBACK_SPEED_KMH = 40.0;
const SEGMENT_EPSILON_KM = 1e-9;

export interface SegmentTravelOptions {
  manualTrafficJam?: boolean;
  rushHourActive?: boolean;
  hotspots?: readonly TrafficHotspot[];
}

export interface EtaToStopInput {
  indexed: IndexedPolyline;
  stops: readonly TripStop[];
  targetStop: TripStop;
  progressKm: number;
  currentStopOrder: number;
  status: VehicleRunStatus;
  remainingDwellSec: number;
  fuelLevelPct: number;
  avgSpeedKmh: number;
  manualTrafficJam: boolean;
  simulatedEpochMs: number;
  hotspots?: readonly TrafficHotspot[];
}

// ponytail: uniform 8.0 km/h congested segment speed per spec section B.3
export function calculateSegmentTravelSec(
  indexed: IndexedPolyline,
  fromKm: number,
  toKm: number,
  avgSpeedKmh: number,
  options: SegmentTravelOptions = {},
): number {
  if (
    !Number.isFinite(indexed.totalDistanceKm) ||
    indexed.totalDistanceKm <= 0 ||
    !Number.isFinite(fromKm) ||
    !Number.isFinite(toKm)
  ) {
    return 0;
  }

  const startKm = Math.max(0, Math.min(indexed.totalDistanceKm, fromKm));
  const endKm = Math.max(0, Math.min(indexed.totalDistanceKm, toKm));
  if (endKm <= startKm) return 0;

  const safeAvgSpeed =
    Number.isFinite(avgSpeedKmh) && avgSpeedKmh > 0
      ? avgSpeedKmh
      : DEFAULT_FALLBACK_SPEED_KMH;

  if (options.manualTrafficJam) {
    return ((endKm - startKm) / CONGESTED_ETA_SPEED_KMH) * 3600;
  }

  const hotspots = options.hotspots ?? THUDUC_HOTSPOTS;
  if (!options.rushHourActive || hotspots.length === 0) {
    return ((endKm - startKm) / safeAvgSpeed) * 3600;
  }

  const sample: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };
  let totalSec = 0;
  let km = startKm;

  while (km < endKm - SEGMENT_EPSILON_KM) {
    const segEnd =
      endKm - km <= ETA_SEGMENT_KM + SEGMENT_EPSILON_KM ? endKm : km + ETA_SEGMENT_KM;
    const segKm = segEnd - km;
    const midKm = km + segKm * 0.5;

    samplePolylineAtKm(indexed, midKm, sample);
    const inHotspot = findContainingHotspot(sample.lat, sample.lng, hotspots) !== null;
    const segSpeedKmh = inHotspot ? CONGESTED_ETA_SPEED_KMH : safeAvgSpeed;
    totalSec += (segKm / segSpeedKmh) * 3600;

    km = segEnd;
  }

  return totalSec;
}

export function calculateEtaToStop(input: EtaToStopInput): number | null {
  const {
    indexed,
    stops,
    targetStop,
    progressKm,
    currentStopOrder,
    status,
    remainingDwellSec,
    fuelLevelPct,
    avgSpeedKmh,
    manualTrafficJam,
    simulatedEpochMs,
    hotspots = THUDUC_HOTSPOTS,
  } = input;

  if (status === "IDLE" || status === "COMPLETED" || fuelLevelPct <= 0) {
    return null;
  }

  if (targetStop.stopOrder < currentStopOrder) {
    return null;
  }

  if (status === "DWELLING" && targetStop.stopOrder === currentStopOrder) {
    return 0;
  }

  const rushHourActive = isRushHour(simulatedEpochMs);
  const travelSec = calculateSegmentTravelSec(
    indexed,
    progressKm,
    targetStop.distanceFromStartKm,
    avgSpeedKmh,
    {
      manualTrafficJam,
      rushHourActive,
      hotspots,
    },
  );

  const dwellSec =
    status === "DWELLING" && Number.isFinite(remainingDwellSec)
      ? Math.max(0, remainingDwellSec)
      : 0;

  let intermediateStops = 0;
  for (let i = 0; i < stops.length; i += 1) {
    const stopOrder = stops[i].stopOrder;
    const isAfterCurrent =
      status === "DWELLING" ? stopOrder > currentStopOrder : stopOrder >= currentStopOrder;
    if (isAfterCurrent && stopOrder < targetStop.stopOrder) {
      intermediateStops += 1;
    }
  }

  return Math.max(
    0,
    Math.round(travelSec + dwellSec + intermediateStops * INTERMEDIATE_STOP_DWELL_SEC),
  );
}

export interface PassengerStopMetricsInput {
  indexed: IndexedPolyline | null;
  stops: readonly TripStop[];
  vehicleLat: number;
  vehicleLng: number;
  progressKm: number;
  currentStopOrder: number;
  status: VehicleRunStatus;
  dispatchPhase?: VehicleDispatchPhase;
  remainingDwellSec: number;
  fuelLevelPct: number;
  avgSpeedKmh: number;
  manualTrafficJam: boolean;
  simulatedEpochMs: number;
  secondsUntilDeparture?: number | null;
  boardStopOrder: number | null;
  alightStopOrder: number | null;
  hotspots?: readonly TrafficHotspot[];
}

export interface PassengerStopMetrics {
  dispatchPhase: VehicleDispatchPhase;
  secondsUntilDeparture: number | null;
  boardStopOrder: number | null;
  boardStopName: string | null;
  distanceToBoardMeters: number | null;
  etaToBoardSec: number | null;
  stopsRemainingToBoard: number | null;
  alightStopOrder: number | null;
  alightStopName: string | null;
  distanceToAlightMeters: number | null;
  etaToAlightSec: number | null;
  stopsRemainingToAlight: number | null;
  isApproachingAlight: boolean;
  hasArrivedAtAlight: boolean;
}

/**
 * Computes passenger-centric boarding & alighting distance (meters) and ETA (seconds),
 * supporting all real-world phases (waiting at FPTU depot, deadheading to origin,
 * staging at origin stop before departureTime, in-service, approaching <= 500m, and arrived).
 */
export function computePassengerStopMetrics(
  input: PassengerStopMetricsInput,
): PassengerStopMetrics {
  const {
    indexed,
    stops,
    vehicleLat,
    vehicleLng,
    progressKm,
    currentStopOrder,
    status,
    remainingDwellSec,
    fuelLevelPct,
    avgSpeedKmh,
    manualTrafficJam,
    simulatedEpochMs,
    secondsUntilDeparture = null,
    boardStopOrder,
    alightStopOrder,
    hotspots = THUDUC_HOTSPOTS,
  } = input;

  const phase: VehicleDispatchPhase =
    input.dispatchPhase ??
    (status === "RUNNING" || status === "DWELLING" ? "IN_SERVICE" : "DEPOT_IDLE");

  const boardStop =
    boardStopOrder != null ? stops.find((s) => s.stopOrder === boardStopOrder) ?? null : null;
  const alightStop =
    alightStopOrder != null ? stops.find((s) => s.stopOrder === alightStopOrder) ?? null : null;

  const isPreDeparture =
    phase === "DEPOT_IDLE" ||
    phase === "DEADHEAD_TO_ORIGIN" ||
    phase === "STAGING_AT_ORIGIN" ||
    status === "IDLE";

  const waitSec =
    secondsUntilDeparture != null && Number.isFinite(secondsUntilDeparture)
      ? Math.max(0, Math.round(secondsUntilDeparture))
      : null;

  const rushHourActive = isRushHour(simulatedEpochMs);

  let distanceToBoardMeters: number | null = null;
  let etaToBoardSec: number | null = null;
  let stopsRemainingToBoard: number | null = null;

  if (boardStop) {
    if (isPreDeparture) {
      stopsRemainingToBoard = Math.max(0, boardStop.stopOrder - 1);
      const fromOriginKm = boardStop.distanceFromStartKm;
      distanceToBoardMeters = Math.round(
        fromOriginKm > 0
          ? fromOriginKm * 1000
          : haversineKm(vehicleLat, vehicleLng, boardStop.lat, boardStop.lng) * 1000,
      );
      if (waitSec !== null) {
        const travelFromOriginSec = indexed
          ? calculateSegmentTravelSec(indexed, 0, fromOriginKm, avgSpeedKmh, {
              manualTrafficJam,
              rushHourActive,
              hotspots,
            })
          : ((fromOriginKm / Math.max(10, avgSpeedKmh)) * 3600);
        const intermediateBeforeBoard = Math.max(0, boardStop.stopOrder - 2);
        etaToBoardSec = Math.round(
          waitSec + travelFromOriginSec + intermediateBeforeBoard * INTERMEDIATE_STOP_DWELL_SEC,
        );
      }
    } else if (phase === "IN_SERVICE") {
      if (status === "DWELLING" && currentStopOrder === boardStop.stopOrder) {
        distanceToBoardMeters = 0;
        etaToBoardSec = 0;
        stopsRemainingToBoard = 0;
      } else if (currentStopOrder <= boardStop.stopOrder) {
        const remKm = Math.max(0, boardStop.distanceFromStartKm - progressKm);
        distanceToBoardMeters = Math.round(remKm * 1000);
        stopsRemainingToBoard = Math.max(0, boardStop.stopOrder - currentStopOrder);
        if (indexed) {
          etaToBoardSec = calculateEtaToStop({
            indexed,
            stops,
            targetStop: boardStop,
            progressKm,
            currentStopOrder,
            status,
            remainingDwellSec,
            fuelLevelPct,
            avgSpeedKmh,
            manualTrafficJam,
            simulatedEpochMs,
            hotspots,
          });
        }
      }
    }
  }

  let distanceToAlightMeters: number | null = null;
  let etaToAlightSec: number | null = null;
  let stopsRemainingToAlight: number | null = null;
  let isApproachingAlight = false;
  let hasArrivedAtAlight = false;

  if (alightStop) {
    if (phase === "RETURNING_TO_DEPOT" || status === "COMPLETED") {
      distanceToAlightMeters = 0;
      etaToAlightSec = 0;
      stopsRemainingToAlight = 0;
      hasArrivedAtAlight = true;
    } else if (isPreDeparture) {
      stopsRemainingToAlight = Math.max(0, alightStop.stopOrder - 1);
      distanceToAlightMeters = Math.round(alightStop.distanceFromStartKm * 1000);
      if (waitSec !== null) {
        const travelSec = indexed
          ? calculateSegmentTravelSec(indexed, 0, alightStop.distanceFromStartKm, avgSpeedKmh, {
              manualTrafficJam,
              rushHourActive,
              hotspots,
            })
          : (alightStop.distanceFromStartKm / Math.max(10, avgSpeedKmh)) * 3600;
        const intermediateBeforeAlight = Math.max(0, alightStop.stopOrder - 2);
        etaToAlightSec = Math.round(
          waitSec + travelSec + intermediateBeforeAlight * INTERMEDIATE_STOP_DWELL_SEC,
        );
      }
    } else if (phase === "IN_SERVICE") {
      if (
        (status === "DWELLING" && currentStopOrder === alightStop.stopOrder) ||
        currentStopOrder > alightStop.stopOrder
      ) {
        distanceToAlightMeters = 0;
        etaToAlightSec = 0;
        stopsRemainingToAlight = 0;
        hasArrivedAtAlight = true;
      } else {
        const routeRemMeters = Math.max(0, (alightStop.distanceFromStartKm - progressKm) * 1000);
        const directMeters =
          haversineKm(vehicleLat, vehicleLng, alightStop.lat, alightStop.lng) * 1000;
        // Use polyline distance primarily, clamped with direct distance when very close
        const effectiveMeters =
          routeRemMeters <= 120 ? Math.min(routeRemMeters, directMeters) : routeRemMeters;
        distanceToAlightMeters = Math.round(effectiveMeters);
        stopsRemainingToAlight = Math.max(0, alightStop.stopOrder - currentStopOrder);

        if (indexed) {
          etaToAlightSec = calculateEtaToStop({
            indexed,
            stops,
            targetStop: alightStop,
            progressKm,
            currentStopOrder,
            status,
            remainingDwellSec,
            fuelLevelPct,
            avgSpeedKmh,
            manualTrafficJam,
            simulatedEpochMs,
            hotspots,
          });
        }

        if (effectiveMeters <= ARRIVED_DESTINATION_METERS) {
          hasArrivedAtAlight = true;
        } else if (effectiveMeters <= APPROACHING_DESTINATION_METERS) {
          isApproachingAlight = true;
        }
      }
    }
  }

  return {
    dispatchPhase: phase,
    secondsUntilDeparture: waitSec,
    boardStopOrder: boardStop?.stopOrder ?? boardStopOrder,
    boardStopName: boardStop?.name ?? null,
    distanceToBoardMeters,
    etaToBoardSec,
    stopsRemainingToBoard,
    alightStopOrder: alightStop?.stopOrder ?? alightStopOrder,
    alightStopName: alightStop?.name ?? null,
    distanceToAlightMeters,
    etaToAlightSec,
    stopsRemainingToAlight,
    isApproachingAlight,
    hasArrivedAtAlight,
  };
}
