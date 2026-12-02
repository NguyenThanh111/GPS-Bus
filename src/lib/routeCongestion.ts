import type { Feature, FeatureCollection, LineString } from "geojson";
import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  haversineKm,
  indexPolyline,
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import { isVehicleCongested } from "@/lib/routePlanner";
import type { TrafficHotspot, VehicleSimState } from "@/types/telemetry";
import type { LngLatTuple } from "@/types/transit";

export const MIN_CONGESTED_SEGMENT_KM = 0.005; // 5m minimum slice length
export const INTERVAL_MERGE_GAP_KM = 0.02; // 20m adjacency merge threshold
export const HOTSPOT_SAMPLE_STEP_KM = 0.04; // 40m max hotspot sampling spacing
export const VEHICLE_JAM_BEHIND_KM = 0.15; // 150m behind jammed bus
export const VEHICLE_JAM_AHEAD_KM = 0.6; // 600m ahead of jammed bus

const KM_EPSILON = 1e-9;
const HOTSPOT_BOUNDARY_BISECT_STEPS = 5;

export interface KmInterval {
  startKm: number;
  endKm: number;
}

export interface CongestedRouteInput {
  tripId: string;
  coordinates: readonly LngLatTuple[];
}

export interface CongestedRouteLineProperties {
  tripId: string;
  isSelected: boolean;
}

export interface BuildCongestedRouteFeaturesInput {
  routes: readonly CongestedRouteInput[];
  vehicles?: readonly VehicleSimState[];
  isRushHour?: boolean;
  hotspots?: readonly TrafficHotspot[];
  selectedTripId?: string | null;
}

const coordinatesIndexCache = new WeakMap<readonly LngLatTuple[], IndexedPolyline>();
const hotspotIntervalsCache = new WeakMap<
  IndexedPolyline,
  WeakMap<readonly TrafficHotspot[], KmInterval[]>
>();

function getOrIndexCoordinates(coordinates: readonly LngLatTuple[]): IndexedPolyline | null {
  if (coordinates.length < 2) return null;
  let indexed = coordinatesIndexCache.get(coordinates);
  if (!indexed) {
    try {
      indexed = indexPolyline(coordinates);
      coordinatesIndexCache.set(coordinates, indexed);
    } catch {
      return null;
    }
  }
  return indexed;
}

function findFirstVertexStrictlyAfter(cumKm: Float64Array, thresholdKm: number): number {
  let lo = 0;
  let hi = cumKm.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cumKm[mid] <= thresholdKm) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function isSamePoint(a: LngLatTuple, lng: number, lat: number): boolean {
  return a[0] === lng && a[1] === lat;
}

function isPointInAnyHotspot(
  lat: number,
  lng: number,
  hotspots: readonly TrafficHotspot[],
): boolean {
  for (let i = 0; i < hotspots.length; i += 1) {
    const hotspot = hotspots[i];
    if (
      !Number.isFinite(hotspot.lat) ||
      !Number.isFinite(hotspot.lng) ||
      !Number.isFinite(hotspot.radiusMeters) ||
      hotspot.radiusMeters <= 0
    ) {
      continue;
    }
    if (haversineKm(lat, lng, hotspot.lat, hotspot.lng) * 1000 <= hotspot.radiusMeters) {
      return true;
    }
  }
  return false;
}

function refineHotspotBoundaryKm(
  lat0: number,
  lng0: number,
  km0: number,
  lat1: number,
  lng1: number,
  km1: number,
  startInside: boolean,
  hotspots: readonly TrafficHotspot[],
): number {
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < HOTSPOT_BOUNDARY_BISECT_STEPS; iter += 1) {
    const mid = (lo + hi) * 0.5;
    const midInside = isPointInAnyHotspot(
      lat0 + (lat1 - lat0) * mid,
      lng0 + (lng1 - lng0) * mid,
      hotspots,
    );
    if (midInside === startInside) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return km0 + (km1 - km0) * ((lo + hi) * 0.5);
}

/**
 * Slices a road-locked sub-polyline from `startKm` to `endKm`, preserving every
 * interior vertex so curves never chord-cut across intersections.
 */
export function slicePolylineSegment(
  indexed: IndexedPolyline,
  startKm: number,
  endKm: number,
): LngLatTuple[] {
  const { vertexCount, lats, lngs, cumKm, totalDistanceKm } = indexed;
  if (
    vertexCount < 2 ||
    !Number.isFinite(totalDistanceKm) ||
    totalDistanceKm <= 0 ||
    !Number.isFinite(startKm) ||
    !Number.isFinite(endKm)
  ) {
    return [];
  }

  const clampedStart = Math.max(0, Math.min(totalDistanceKm, startKm));
  const clampedEnd = Math.max(0, Math.min(totalDistanceKm, endKm));
  if (clampedEnd - clampedStart < MIN_CONGESTED_SEGMENT_KM) {
    return [];
  }

  const sample: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };
  const result: LngLatTuple[] = [];

  samplePolylineAtKm(indexed, clampedStart, sample);
  result.push([sample.lng, sample.lat]);

  const firstInterior = findFirstVertexStrictlyAfter(cumKm, clampedStart + KM_EPSILON);
  const endLimit = clampedEnd - KM_EPSILON;
  for (let v = firstInterior; v < vertexCount && cumKm[v] < endLimit; v += 1) {
    const vLng = lngs[v];
    const vLat = lats[v];
    if (!isSamePoint(result[result.length - 1], vLng, vLat)) {
      result.push([vLng, vLat]);
    }
  }

  samplePolylineAtKm(indexed, clampedEnd, sample);
  if (!isSamePoint(result[result.length - 1], sample.lng, sample.lat)) {
    result.push([sample.lng, sample.lat]);
  }

  return result.length >= 2 ? result : [];
}

/**
 * Sorts and merges overlapping or adjacent (<= maxGapKm) distance intervals.
 */
export function mergeKmIntervals(
  intervals: readonly KmInterval[],
  maxGapKm = INTERVAL_MERGE_GAP_KM,
): KmInterval[] {
  const safeGap = Number.isFinite(maxGapKm) && maxGapKm >= 0 ? maxGapKm : INTERVAL_MERGE_GAP_KM;
  const valid: KmInterval[] = [];

  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i];
    if (
      Number.isFinite(iv.startKm) &&
      Number.isFinite(iv.endKm) &&
      iv.endKm > iv.startKm
    ) {
      valid.push({ startKm: iv.startKm, endKm: iv.endKm });
    }
  }

  if (valid.length === 0) return [];

  valid.sort((a, b) =>
    a.startKm !== b.startKm ? a.startKm - b.startKm : a.endKm - b.endKm,
  );

  const merged: KmInterval[] = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    const next = valid[i];
    const last = merged[merged.length - 1];
    if (next.startKm <= last.endKm + safeGap + KM_EPSILON) {
      if (next.endKm > last.endKm) {
        last.endKm = next.endKm;
      }
    } else {
      merged.push(next);
    }
  }

  return merged;
}

/**
 * Computes memoized [startKm, endKm] intervals where `indexed` passes through any
 * traffic hotspot, walking every polyline vertex at <= 40m resolution.
 */
export function computeHotspotKmIntervals(
  indexed: IndexedPolyline,
  hotspots: readonly TrafficHotspot[] = THUDUC_HOTSPOTS,
): KmInterval[] {
  let byHotspots = hotspotIntervalsCache.get(indexed);
  const cached = byHotspots?.get(hotspots);
  if (cached) {
    return cached;
  }

  const { vertexCount, lats, lngs, cumKm, totalDistanceKm } = indexed;
  let computed: KmInterval[] = [];

  if (vertexCount >= 2 && Number.isFinite(totalDistanceKm) && totalDistanceKm > 0 && hotspots.length > 0) {
    const rawIntervals: KmInterval[] = [];

    let prevLat = lats[0];
    let prevLng = lngs[0];
    let prevKm = cumKm[0];
    let prevInside = isPointInAnyHotspot(prevLat, prevLng, hotspots);
    let openStartKm: number | null = prevInside ? prevKm : null;

    for (let v = 0; v < vertexCount - 1; v += 1) {
      const latA = lats[v];
      const lngA = lngs[v];
      const kmA = cumKm[v];
      const latB = lats[v + 1];
      const lngB = lngs[v + 1];
      const kmB = cumKm[v + 1];
      const segKm = kmB - kmA;
      if (segKm <= 0) continue;

      const steps = Math.max(1, Math.ceil(segKm / HOTSPOT_SAMPLE_STEP_KM));
      for (let s = 1; s <= steps; s += 1) {
        const isLastStep = s === steps;
        const t = isLastStep ? 1 : s / steps;
        const currLat = isLastStep ? latB : latA + (latB - latA) * t;
        const currLng = isLastStep ? lngB : lngA + (lngB - lngA) * t;
        const currKm = isLastStep ? kmB : kmA + segKm * t;
        const currInside = isPointInAnyHotspot(currLat, currLng, hotspots);

        if (!prevInside && currInside) {
          openStartKm = refineHotspotBoundaryKm(
            prevLat,
            prevLng,
            prevKm,
            currLat,
            currLng,
            currKm,
            false,
            hotspots,
          );
        } else if (prevInside && !currInside && openStartKm !== null) {
          const endKm = refineHotspotBoundaryKm(
            prevLat,
            prevLng,
            prevKm,
            currLat,
            currLng,
            currKm,
            true,
            hotspots,
          );
          if (endKm > openStartKm) {
            rawIntervals.push({ startKm: openStartKm, endKm });
          }
          openStartKm = null;
        }

        prevLat = currLat;
        prevLng = currLng;
        prevKm = currKm;
        prevInside = currInside;
      }
    }

    if (openStartKm !== null && totalDistanceKm > openStartKm) {
      rawIntervals.push({ startKm: openStartKm, endKm: totalDistanceKm });
    }

    computed = mergeKmIntervals(rawIntervals);
    for (let i = 0; i < computed.length; i += 1) {
      Object.freeze(computed[i]);
    }
  }
  Object.freeze(computed);

  if (!byHotspots) {
    byHotspots = new WeakMap<readonly TrafficHotspot[], KmInterval[]>();
    hotspotIntervalsCache.set(indexed, byHotspots);
  }
  byHotspots.set(hotspots, computed);

  return computed;
}

const POLYLINE_LENGTH_MISMATCH_KM = 0.2;
const POLYLINE_POSE_MISMATCH_KM = 0.15;
const POLYLINE_SCALED_IMPROVEMENT_KM = 0.05;

function resolveVehicleProgressOnPolylineKm(
  vehicle: VehicleSimState,
  indexed: IndexedPolyline,
): number {
  const totalKm = indexed.totalDistanceKm;
  const clampedRaw = Math.max(0, Math.min(totalKm, vehicle.progressKm));

  // Guard against fallback-vs-OSRM arc-length mismatch (e.g. /embed before OSRM resolves):
  // rescale only when totalDistanceKm disagrees and scaled progress matches actual GPS better.
  if (
    Number.isFinite(vehicle.totalDistanceKm) &&
    vehicle.totalDistanceKm > 0 &&
    Math.abs(vehicle.totalDistanceKm - totalKm) > POLYLINE_LENGTH_MISMATCH_KM &&
    Number.isFinite(vehicle.lat) &&
    Number.isFinite(vehicle.lng)
  ) {
    const scaled = Math.max(
      0,
      Math.min(totalKm, (vehicle.progressKm / vehicle.totalDistanceKm) * totalKm),
    );
    const rawPose = samplePolylineAtKm(indexed, clampedRaw);
    const scaledPose = samplePolylineAtKm(indexed, scaled);
    const rawDistKm = haversineKm(rawPose.lat, rawPose.lng, vehicle.lat, vehicle.lng);
    const scaledDistKm = haversineKm(scaledPose.lat, scaledPose.lng, vehicle.lat, vehicle.lng);
    if (
      rawDistKm > POLYLINE_POSE_MISMATCH_KM &&
      scaledDistKm + POLYLINE_SCALED_IMPROVEMENT_KM < rawDistKm
    ) {
      return scaled;
    }
  }

  return clampedRaw;
}

function shouldHighlightVehicleCongestion(vehicle: VehicleSimState): boolean {
  return (
    (vehicle.manualTrafficJam && vehicle.status !== "COMPLETED") ||
    isVehicleCongested(vehicle)
  );
}

/**
 * Builds GeoJSON LineString segments representing congested road sections across all
 * routes, combining rush-hour hotspot intersections and per-vehicle jam corridors.
 */
export function buildCongestedRouteFeatures(
  input: BuildCongestedRouteFeaturesInput,
): FeatureCollection<LineString, CongestedRouteLineProperties> {
  const {
    routes,
    vehicles = [],
    isRushHour = false,
    hotspots = THUDUC_HOTSPOTS,
    selectedTripId = null,
  } = input;

  const congestedVehiclesByTripId = new Map<string, VehicleSimState[]>();
  for (let i = 0; i < vehicles.length; i += 1) {
    const vehicle = vehicles[i];
    if (!shouldHighlightVehicleCongestion(vehicle)) continue;
    if (!Number.isFinite(vehicle.progressKm)) continue;
    const list = congestedVehiclesByTripId.get(vehicle.tripId);
    if (list) {
      list.push(vehicle);
    } else {
      congestedVehiclesByTripId.set(vehicle.tripId, [vehicle]);
    }
  }

  if (!isRushHour && congestedVehiclesByTripId.size === 0) {
    return { type: "FeatureCollection", features: [] };
  }

  const features: Feature<LineString, CongestedRouteLineProperties>[] = [];

  for (let r = 0; r < routes.length; r += 1) {
    const route = routes[r];
    const tripVehicles = congestedVehiclesByTripId.get(route.tripId);
    if (!isRushHour && (!tripVehicles || tripVehicles.length === 0)) {
      continue;
    }

    const indexed = getOrIndexCoordinates(route.coordinates);
    if (!indexed || indexed.totalDistanceKm <= 0) continue;

    const rawIntervals: KmInterval[] = [];

    if (isRushHour && hotspots.length > 0) {
      const hotspotIntervals = computeHotspotKmIntervals(indexed, hotspots);
      for (let h = 0; h < hotspotIntervals.length; h += 1) {
        rawIntervals.push(hotspotIntervals[h]);
      }
    }

    if (tripVehicles) {
      const totalKm = indexed.totalDistanceKm;
      for (let v = 0; v < tripVehicles.length; v += 1) {
        const clampedProgress = resolveVehicleProgressOnPolylineKm(tripVehicles[v], indexed);
        rawIntervals.push({
          startKm: Math.max(0, clampedProgress - VEHICLE_JAM_BEHIND_KM),
          endKm: Math.min(totalKm, clampedProgress + VEHICLE_JAM_AHEAD_KM),
        });
      }
    }

    if (rawIntervals.length === 0) continue;

    const merged = mergeKmIntervals(rawIntervals);
    const isSelected = selectedTripId !== null && route.tripId === selectedTripId;

    for (let m = 0; m < merged.length; m += 1) {
      const segmentCoords = slicePolylineSegment(indexed, merged[m].startKm, merged[m].endKm);
      if (segmentCoords.length < 2) continue;

      features.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: segmentCoords,
        },
        properties: {
          tripId: route.tripId,
          isSelected,
        },
      });
    }
  }

  return {
    type: "FeatureCollection",
    features,
  };
}
