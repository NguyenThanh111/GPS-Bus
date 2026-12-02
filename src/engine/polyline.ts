import type { LngLatTuple } from "@/types/transit";

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const DEFAULT_BEARING_LOOK_KM = 0.015; // 15m look-ahead / terminal look-behind

export interface IndexedPolyline {
  readonly vertexCount: number;
  readonly lats: Float64Array;
  readonly lngs: Float64Array;
  readonly cumKm: Float64Array;
  readonly totalDistanceKm: number;
}

export interface PolylineSample {
  lat: number;
  lng: number;
  headingDeg: number;
  clampedKm: number;
}

export interface AlignedStopVertices {
  stopVertexIndices: number[];
  stopDistancesKm: number[];
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  if (lat1 === lat2 && lng1 === lng2) return 0;

  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLng = (lng2 - lng1) * DEG_TO_RAD;
  const radLat1 = lat1 * DEG_TO_RAD;
  const radLat2 = lat2 * DEG_TO_RAD;

  const sinHalfLat = Math.sin(dLat * 0.5);
  const sinHalfLng = Math.sin(dLng * 0.5);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(radLat1) * Math.cos(radLat2) * sinHalfLng * sinHalfLng;

  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function initialBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  if (lat1 === lat2 && lng1 === lng2) return 0;

  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lng2 - lng1) * DEG_TO_RAD;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);

  return Math.atan2(y, x) * RAD_TO_DEG;
}

export function normalizeHeadingDeg(bearingDeg: number): number {
  if (!Number.isFinite(bearingDeg)) return 0;
  const normalized = ((Math.round(bearingDeg) % 360) + 360) % 360;
  return normalized === 0 ? 0 : normalized;
}

export function indexPolyline(coordinates: readonly LngLatTuple[]): IndexedPolyline {
  const vertexCount = coordinates.length;
  if (vertexCount === 0) {
    throw new Error("Cannot index an empty polyline");
  }

  const lats = new Float64Array(vertexCount);
  const lngs = new Float64Array(vertexCount);
  const cumKm = new Float64Array(vertexCount);

  lngs[0] = coordinates[0][0];
  lats[0] = coordinates[0][1];
  cumKm[0] = 0;

  for (let i = 1; i < vertexCount; i += 1) {
    const lng = coordinates[i][0];
    const lat = coordinates[i][1];
    lngs[i] = lng;
    lats[i] = lat;
    cumKm[i] = cumKm[i - 1] + haversineKm(lats[i - 1], lngs[i - 1], lat, lng);
  }

  return {
    vertexCount,
    lats,
    lngs,
    cumKm,
    totalDistanceKm: cumKm[vertexCount - 1],
  };
}

function findSegmentIndex(cumKm: Float64Array, vertexCount: number, km: number): number {
  let lo = 0;
  let hi = vertexCount - 2;

  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (cumKm[mid] <= km) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return lo;
}

function interpolateLat(indexed: IndexedPolyline, km: number): number {
  const { vertexCount, lats, cumKm, totalDistanceKm } = indexed;
  if (vertexCount === 1 || km <= 0) return lats[0];
  if (km >= totalDistanceKm) return lats[vertexCount - 1];

  const idx = findSegmentIndex(cumKm, vertexCount, km);
  const startKm = cumKm[idx];
  const segKm = cumKm[idx + 1] - startKm;
  if (segKm <= 0) return lats[idx];

  const t = (km - startKm) / segKm;
  return lats[idx] + (lats[idx + 1] - lats[idx]) * t;
}

function interpolateLng(indexed: IndexedPolyline, km: number): number {
  const { vertexCount, lngs, cumKm, totalDistanceKm } = indexed;
  if (vertexCount === 1 || km <= 0) return lngs[0];
  if (km >= totalDistanceKm) return lngs[vertexCount - 1];

  const idx = findSegmentIndex(cumKm, vertexCount, km);
  const startKm = cumKm[idx];
  const segKm = cumKm[idx + 1] - startKm;
  if (segKm <= 0) return lngs[idx];

  const t = (km - startKm) / segKm;
  return lngs[idx] + (lngs[idx + 1] - lngs[idx]) * t;
}

// ponytail: pass a reusable `out` object in 20Hz simulation ticks for 0 GC allocations
export function samplePolylineAtKm(
  indexed: IndexedPolyline,
  km: number,
  out?: PolylineSample,
  lookDistKm = DEFAULT_BEARING_LOOK_KM,
): PolylineSample {
  const { totalDistanceKm } = indexed;
  const clampedKm =
    Number.isNaN(km) || km <= 0 ? 0 : km >= totalDistanceKm ? totalDistanceKm : km;

  const lat = interpolateLat(indexed, clampedKm);
  const lng = interpolateLng(indexed, clampedKm);

  let headingDeg = 0;
  if (totalDistanceKm > 0) {
    const remainingKm = totalDistanceKm - clampedKm;
    if (remainingKm >= lookDistKm) {
      const aheadKm = clampedKm + lookDistKm;
      const aheadLat = interpolateLat(indexed, aheadKm);
      const aheadLng = interpolateLng(indexed, aheadKm);
      headingDeg = normalizeHeadingDeg(initialBearingDeg(lat, lng, aheadLat, aheadLng));
    } else if (clampedKm > 0) {
      const behindKm = Math.max(0, clampedKm - lookDistKm);
      const behindLat = interpolateLat(indexed, behindKm);
      const behindLng = interpolateLng(indexed, behindKm);
      headingDeg = normalizeHeadingDeg(initialBearingDeg(behindLat, behindLng, lat, lng));
    } else {
      const endLat = interpolateLat(indexed, totalDistanceKm);
      const endLng = interpolateLng(indexed, totalDistanceKm);
      headingDeg = normalizeHeadingDeg(initialBearingDeg(lat, lng, endLat, endLng));
    }
  }

  if (out) {
    out.lat = lat;
    out.lng = lng;
    out.headingDeg = headingDeg;
    out.clampedKm = clampedKm;
    return out;
  }

  return { lat, lng, headingDeg, clampedKm };
}

export function alignStopsToPolylineVertices(
  indexed: IndexedPolyline,
  waypoints: readonly LngLatTuple[],
): AlignedStopVertices {
  const stopCount = waypoints.length;
  if (stopCount === 0) {
    return { stopVertexIndices: [], stopDistancesKm: [] };
  }

  const lastVertex = indexed.vertexCount - 1;
  const stopVertexIndices = new Array<number>(stopCount);
  const stopDistancesKm = new Array<number>(stopCount);

  stopVertexIndices[0] = 0;
  stopDistancesKm[0] = 0;

  if (stopCount === 1) {
    return { stopVertexIndices, stopDistancesKm };
  }

  let searchStart = 0;
  for (let s = 1; s < stopCount - 1; s += 1) {
    const [wpLng, wpLat] = waypoints[s];
    let bestIdx = searchStart;
    let bestDistKm = Infinity;

    for (let v = searchStart; v <= lastVertex; v += 1) {
      const distKm = haversineKm(indexed.lats[v], indexed.lngs[v], wpLat, wpLng);
      if (distKm < bestDistKm) {
        bestDistKm = distKm;
        bestIdx = v;
        if (distKm === 0) break;
      }
    }

    stopVertexIndices[s] = bestIdx;
    stopDistancesKm[s] = indexed.cumKm[bestIdx];
    searchStart = bestIdx;
  }

  stopVertexIndices[stopCount - 1] = lastVertex;
  stopDistancesKm[stopCount - 1] = indexed.totalDistanceKm;

  return { stopVertexIndices, stopDistancesKm };
}
