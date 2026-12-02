import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import { findContainingHotspot, isRushHour } from "@/engine/rushHour";
import type { TrafficHotspot, TripStop, VehicleRunStatus } from "@/types/telemetry";

export const ETA_SEGMENT_KM = 0.1; // 100m polyline sampling resolution
export const CONGESTED_ETA_SPEED_KMH = 8.0;
export const INTERMEDIATE_STOP_DWELL_SEC = 5;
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
