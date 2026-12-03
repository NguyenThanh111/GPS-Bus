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

  const lng0 = coordinates[0][0];
  const lat0 = coordinates[0][1];
  if (!Number.isFinite(lng0) || !Number.isFinite(lat0)) {
    throw new Error("Polyline contains non-finite coordinates");
  }

  lngs[0] = lng0;
  lats[0] = lat0;
  cumKm[0] = 0;

  for (let i = 1; i < vertexCount; i += 1) {
    const lng = coordinates[i][0];
    const lat = coordinates[i][1];
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
      throw new Error("Polyline contains non-finite coordinates");
    }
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

// ponytail: pass a reusable `out` object in 20Hz simulation ticks for 0 GC allocations
export function samplePolylineAtKm(
  indexed: IndexedPolyline,
  km: number,
  out?: PolylineSample,
  lookDistKm = DEFAULT_BEARING_LOOK_KM,
): PolylineSample {
  const { vertexCount, lats, lngs, cumKm, totalDistanceKm } = indexed;
  const clampedKm =
    Number.isNaN(km) || km <= 0 ? 0 : km >= totalDistanceKm ? totalDistanceKm : km;
  const safeLookKm =
    Number.isFinite(lookDistKm) && lookDistKm > 0 ? lookDistKm : DEFAULT_BEARING_LOOK_KM;

  let lat: number;
  let lng: number;
  if (vertexCount === 1 || clampedKm <= 0) {
    lat = lats[0];
    lng = lngs[0];
  } else if (clampedKm >= totalDistanceKm) {
    lat = lats[vertexCount - 1];
    lng = lngs[vertexCount - 1];
  } else {
    const idx = findSegmentIndex(cumKm, vertexCount, clampedKm);
    const startKm = cumKm[idx];
    const segKm = cumKm[idx + 1] - startKm;
    const t = segKm > 0 ? (clampedKm - startKm) / segKm : 0;
    lat = lats[idx] + (lats[idx + 1] - lats[idx]) * t;
    lng = lngs[idx] + (lngs[idx + 1] - lngs[idx]) * t;
  }

  let headingDeg = 0;
  if (totalDistanceKm > 0) {
    const remainingKm = totalDistanceKm - clampedKm;
    let refKm: number;
    let lookingAhead: boolean;

    if (remainingKm >= safeLookKm) {
      refKm = clampedKm + safeLookKm;
      lookingAhead = true;
    } else if (clampedKm > 0) {
      refKm = Math.max(0, clampedKm - safeLookKm);
      lookingAhead = false;
    } else {
      refKm = totalDistanceKm;
      lookingAhead = true;
    }

    let refLat: number;
    let refLng: number;
    if (refKm <= 0) {
      refLat = lats[0];
      refLng = lngs[0];
    } else if (refKm >= totalDistanceKm) {
      refLat = lats[vertexCount - 1];
      refLng = lngs[vertexCount - 1];
    } else {
      const refIdx = findSegmentIndex(cumKm, vertexCount, refKm);
      const refStartKm = cumKm[refIdx];
      const refSegKm = cumKm[refIdx + 1] - refStartKm;
      const refT = refSegKm > 0 ? (refKm - refStartKm) / refSegKm : 0;
      refLat = lats[refIdx] + (lats[refIdx + 1] - lats[refIdx]) * refT;
      refLng = lngs[refIdx] + (lngs[refIdx + 1] - lngs[refIdx]) * refT;
    }

    headingDeg = normalizeHeadingDeg(
      lookingAhead
        ? initialBearingDeg(lat, lng, refLat, refLng)
        : initialBearingDeg(refLat, refLng, lat, lng),
    );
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

const MULTI_PASS_TOLERANCE_KM = 0.005; // 5m tolerance when disambiguating repeated vertices via leg distance

export function alignStopsToPolylineVertices(
  indexed: IndexedPolyline,
  waypoints: readonly LngLatTuple[],
  expectedDistancesKm?: readonly number[],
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
    const expectedKm = expectedDistancesKm?.[s];
    const hasExpected = typeof expectedKm === "number" && Number.isFinite(expectedKm);

    let bestIdx = searchStart;
    let bestDistKm = Infinity;

    for (let v = searchStart; v <= lastVertex; v += 1) {
      const distKm = haversineKm(indexed.lats[v], indexed.lngs[v], wpLat, wpLng);
      if (distKm < bestDistKm) {
        bestDistKm = distKm;
        bestIdx = v;
        if (!hasExpected && distKm === 0) break;
      }
    }

    if (hasExpected) {
      const maxAllowedDistKm = bestDistKm + MULTI_PASS_TOLERANCE_KM;
      let bestDeltaKm = Math.abs(indexed.cumKm[bestIdx] - expectedKm);
      for (let v = searchStart; v <= lastVertex; v += 1) {
        const distKm = haversineKm(indexed.lats[v], indexed.lngs[v], wpLat, wpLng);
        if (distKm <= maxAllowedDistKm) {
          const deltaKm = Math.abs(indexed.cumKm[v] - expectedKm);
          if (deltaKm < bestDeltaKm) {
            bestDeltaKm = deltaKm;
            bestIdx = v;
          }
        }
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

export interface PolylineProjection {
  progressKm: number;
  distanceKm: number;
}

/**
 * Projects a geographic point onto the closest segment of an indexed polyline.
 * Uses local equirectangular scaling for fast per-segment projection (~0.05ms per 300-vertex route).
 */
export function projectPointOntoPolylineKm(
  indexed: IndexedPolyline,
  lat: number,
  lng: number,
  preferredKm?: number,
): PolylineProjection {
  const { vertexCount, lats, lngs, cumKm } = indexed;
  if (vertexCount === 0 || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { progressKm: 0, distanceKm: Infinity };
  }
  if (vertexCount === 1) {
    return {
      progressKm: 0,
      distanceKm: haversineKm(lat, lng, lats[0], lngs[0]),
    };
  }

  const cosLat = Math.max(0.1, Math.cos(lat * DEG_TO_RAD));
  const px = lng * cosLat;
  const py = lat;

  let bestKm = 0;
  let bestDistSq = Infinity;
  let bestProjLat = lats[0];
  let bestProjLng = lngs[0];
  const hasPreferred = typeof preferredKm === "number" && Number.isFinite(preferredKm);

  for (let i = 0; i < vertexCount - 1; i += 1) {
    const latA = lats[i];
    const lngA = lngs[i];
    const latB = lats[i + 1];
    const lngB = lngs[i + 1];

    const ax = lngA * cosLat;
    const ay = latA;
    const bx = lngB * cosLat;
    const by = latB;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;

    const projX = ax + dx * t;
    const projY = ay + dy * t;
    const ex = px - projX;
    const ey = py - projY;
    const distSq = ex * ex + ey * ey;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestProjLat = latA + (latB - latA) * t;
      bestProjLng = lngA + (lngB - lngA) * t;
      bestKm = cumKm[i] + (cumKm[i + 1] - cumKm[i]) * t;
    } else if (
      hasPreferred &&
      Math.abs(distSq - bestDistSq) <= 1e-10
    ) {
      const candidateKm = cumKm[i] + (cumKm[i + 1] - cumKm[i]) * t;
      if (Math.abs(candidateKm - preferredKm) < Math.abs(bestKm - preferredKm)) {
        bestProjLat = latA + (latB - latA) * t;
        bestProjLng = lngA + (lngB - lngA) * t;
        bestKm = candidateKm;
      }
    }
  }

  return {
    progressKm: bestKm,
    distanceKm: haversineKm(lat, lng, bestProjLat, bestProjLng),
  };
}
