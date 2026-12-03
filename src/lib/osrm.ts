import osrmCacheJson from "@/data/thuduc-osrm-cache.json";
import { buildRouteKey, type RouteKeyStopInput } from "@/data/thuduc-stops";
import {
  alignStopsToPolylineVertices,
  indexPolyline,
  samplePolylineAtKm,
  type IndexedPolyline,
} from "@/engine/polyline";
import type { TripStop } from "@/types/telemetry";
import type { CachedOsrmRoute, LngLatTuple, RouteGeometry } from "@/types/transit";

const PREBAKED_OSRM_ROUTES = osrmCacheJson as unknown as Record<string, CachedOsrmRoute>;
const OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving";
const DEFAULT_OSRM_TIMEOUT_MS = 2500;
const LOCAL_STORAGE_PREFIX = "gps-bus:osrm:v1:";

// Runtime cache for unseen dynamic stop sequences (never writes to project filesystem)
const memoryRouteCache = new Map<string, RouteGeometry>();
// Stable wrapper cache for pre-baked OSRM routes so WeakMap<RouteGeometry, IndexedPolyline> always hits
const prebakedRouteCache = new Map<string, RouteGeometry>();

export interface OsrmStopInput extends RouteKeyStopInput {
  lat: number;
  lng: number;
}

export interface ResolveOsrmOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface OsrmRouteApiResponse {
  code?: string;
  routes?: Array<{
    geometry?: {
      type?: string;
      coordinates?: unknown[];
    };
    legs?: Array<{
      distance?: number;
    }>;
  }>;
  waypoints?: Array<{
    location?: unknown;
  }>;
}

function isValidCoordinateTuple(value: unknown): value is LngLatTuple {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  );
}

function isValidRouteGeometry(value: unknown): value is RouteGeometry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RouteGeometry>;
  if (
    typeof candidate.routeKey !== "string" ||
    !Array.isArray(candidate.coordinates) ||
    candidate.coordinates.length < 2 ||
    !Array.isArray(candidate.stopDistancesKm) ||
    !Array.isArray(candidate.stopVertexIndices) ||
    candidate.stopDistancesKm.length < 2 ||
    candidate.stopDistancesKm.length !== candidate.stopVertexIndices.length ||
    typeof candidate.totalDistanceKm !== "number" ||
    !Number.isFinite(candidate.totalDistanceKm) ||
    candidate.totalDistanceKm < 0
  ) {
    return false;
  }

  for (const coord of candidate.coordinates) {
    if (!isValidCoordinateTuple(coord)) return false;
  }

  const maxIdx = candidate.coordinates.length - 1;
  for (let i = 0; i < candidate.stopVertexIndices.length; i += 1) {
    const idx = candidate.stopVertexIndices[i];
    const dist = candidate.stopDistancesKm[i];
    if (
      typeof idx !== "number" ||
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx > maxIdx ||
      typeof dist !== "number" ||
      !Number.isFinite(dist) ||
      dist < 0
    ) {
      return false;
    }
  }

  return true;
}

function readFromLocalStorage(routeKey: string): RouteGeometry | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(`${LOCAL_STORAGE_PREFIX}${routeKey}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidRouteGeometry(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeToLocalStorage(routeKey: string, geometry: RouteGeometry): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(`${LOCAL_STORAGE_PREFIX}${routeKey}`, JSON.stringify(geometry));
  } catch {
    // Ignore quota / cross-site iframe storage errors
  }
}

export function getPrebakedRouteKeys(): string[] {
  return Object.keys(PREBAKED_OSRM_ROUTES);
}

export function getCachedRouteGeometry(routeKey: string): RouteGeometry | null {
  const cachedPrebaked = prebakedRouteCache.get(routeKey);
  if (cachedPrebaked) return cachedPrebaked;

  const prebaked = PREBAKED_OSRM_ROUTES[routeKey];
  if (prebaked) {
    const wrapped: RouteGeometry = {
      routeKey: prebaked.routeKey,
      coordinates: prebaked.coordinates,
      stopVertexIndices: prebaked.stopVertexIndices,
      stopDistancesKm: prebaked.stopDistancesKm,
      totalDistanceKm: prebaked.totalDistanceKm,
      source: "osrm-cache",
    };
    prebakedRouteCache.set(routeKey, wrapped);
    return wrapped;
  }

  const inMemory = memoryRouteCache.get(routeKey);
  if (inMemory) return inMemory;

  const stored = readFromLocalStorage(routeKey);
  if (stored) {
    memoryRouteCache.set(routeKey, stored);
    return stored;
  }

  return null;
}

export function buildFallbackRouteGeometry(
  routeKey: string,
  stops: readonly OsrmStopInput[],
): RouteGeometry {
  if (stops.length === 0) {
    return {
      routeKey,
      coordinates: [],
      stopVertexIndices: [],
      stopDistancesKm: [],
      totalDistanceKm: 0,
      source: "fallback",
    };
  }

  const coordinates: LngLatTuple[] = stops.map((stop) => [stop.lng, stop.lat]);
  const indexed = indexPolyline(coordinates);
  const stopVertexIndices = stops.map((_, idx) => idx);
  const stopDistancesKm = Array.from(indexed.cumKm);

  return {
    routeKey,
    coordinates,
    stopVertexIndices,
    stopDistancesKm,
    totalDistanceKm: indexed.totalDistanceKm,
    source: "fallback",
  };
}

export function buildReversedRouteGeometry(
  forwardGeometry: RouteGeometry,
  reversedStops: readonly OsrmStopInput[],
): RouteGeometry {
  const routeKey = buildRouteKey(reversedStops);
  if (forwardGeometry.coordinates.length < 2) {
    return buildFallbackRouteGeometry(routeKey, reversedStops);
  }

  const coordinates: LngLatTuple[] = [...forwardGeometry.coordinates].reverse();
  const indexed = indexPolyline(coordinates);
  const maxVertexIdx = coordinates.length - 1;
  const totalKm = indexed.totalDistanceKm;

  if (
    forwardGeometry.stopDistancesKm.length === reversedStops.length &&
    forwardGeometry.stopVertexIndices.length === reversedStops.length &&
    reversedStops.length > 0
  ) {
    const stopVertexIndices = [...forwardGeometry.stopVertexIndices]
      .reverse()
      .map((idx) => Math.max(0, Math.min(maxVertexIdx, maxVertexIdx - idx)));

    let prevKm = 0;
    const stopDistancesKm = [...forwardGeometry.stopDistancesKm].reverse().map((dist) => {
      const mirrored = Number.isFinite(dist) ? totalKm - dist : prevKm;
      const clamped = Math.max(prevKm, Math.min(totalKm, mirrored));
      prevKm = clamped;
      return clamped;
    });

    return {
      routeKey,
      coordinates,
      stopVertexIndices,
      stopDistancesKm,
      totalDistanceKm: totalKm,
      source: forwardGeometry.source,
    };
  }

  const { stopVertexIndices, stopDistancesKm } = alignStopsToPolylineVertices(
    indexed,
    reversedStops.map((stop) => [stop.lng, stop.lat]),
  );

  return {
    routeKey,
    coordinates,
    stopVertexIndices,
    stopDistancesKm,
    totalDistanceKm: totalKm,
    source: forwardGeometry.source,
  };
}

const routeIndexedPolylineCache = new WeakMap<RouteGeometry, IndexedPolyline>();

export function getIndexedRouteGeometry(geometry: RouteGeometry): IndexedPolyline | null {
  if (geometry.coordinates.length < 2) return null;
  let indexed = routeIndexedPolylineCache.get(geometry);
  if (!indexed) {
    try {
      indexed = indexPolyline(geometry.coordinates);
      routeIndexedPolylineCache.set(geometry, indexed);
    } catch {
      return null;
    }
  }
  return indexed;
}

export function resolveAlignedStopCoord(
  stop: Pick<TripStop, "lat" | "lng" | "distanceFromStartKm">,
  stopIndex: number,
  geometry: RouteGeometry | null | undefined,
): { lat: number; lng: number } {
  if (!geometry || geometry.source === "fallback" || geometry.coordinates.length < 2) {
    return { lat: stop.lat, lng: stop.lng };
  }
  const indexed = getIndexedRouteGeometry(geometry);
  if (!indexed) {
    return { lat: stop.lat, lng: stop.lng };
  }
  const km =
    stopIndex >= 0 &&
    stopIndex < geometry.stopDistancesKm.length &&
    Number.isFinite(geometry.stopDistancesKm[stopIndex])
      ? geometry.stopDistancesKm[stopIndex]
      : stop.distanceFromStartKm;
  if (!Number.isFinite(km)) {
    return { lat: stop.lat, lng: stop.lng };
  }
  const sampled = samplePolylineAtKm(indexed, km);
  return { lat: sampled.lat, lng: sampled.lng };
}

export function applyGeometryStopDistances(
  stops: readonly TripStop[],
  geometry: RouteGeometry,
): TripStop[] {
  if (geometry.stopDistancesKm.length !== stops.length) {
    return stops.map((stop) => ({ ...stop }));
  }

  return stops.map((stop, index) => ({
    ...stop,
    distanceFromStartKm: geometry.stopDistancesKm[index],
  }));
}

export function clearDynamicOsrmCache(): void {
  memoryRouteCache.clear();
  if (typeof window !== "undefined") {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key?.startsWith(LOCAL_STORAGE_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage restrictions
    }
  }
}

// ponytail: direct OSRM fetch with straight-segment fallback instead of a multi-provider routing abstraction
export async function resolveRouteGeometry(
  stops: readonly OsrmStopInput[],
  options: ResolveOsrmOptions = {},
): Promise<RouteGeometry> {
  const routeKey = buildRouteKey(stops);
  const cached = getCachedRouteGeometry(routeKey);
  if (cached && cached.stopDistancesKm.length === stops.length) {
    return cached;
  }

  if (stops.length < 2) {
    return buildFallbackRouteGeometry(routeKey, stops);
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OSRM_TIMEOUT_MS;
  const coordPath = stops.map((stop) => `${stop.lng},${stop.lat}`).join(";");
  const url = `${OSRM_BASE_URL}/${coordPath}?overview=full&geometries=geojson`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      return buildFallbackRouteGeometry(routeKey, stops);
    }

    const data = (await response.json()) as OsrmRouteApiResponse;
    const rawCoords = data.routes?.[0]?.geometry?.coordinates;
    if (
      data.code !== "Ok" ||
      !Array.isArray(rawCoords) ||
      rawCoords.length < 2 ||
      !rawCoords.every(isValidCoordinateTuple)
    ) {
      return buildFallbackRouteGeometry(routeKey, stops);
    }

    const coordinates: LngLatTuple[] = rawCoords.map((pt) => [pt[0], pt[1]]);
    const indexed = indexPolyline(coordinates);
    const waypoints: LngLatTuple[] =
      Array.isArray(data.waypoints) &&
      data.waypoints.length === stops.length &&
      data.waypoints.every((wp) => isValidCoordinateTuple(wp.location))
        ? data.waypoints.map((wp) => {
            const loc = wp.location as LngLatTuple;
            return [loc[0], loc[1]];
          })
        : stops.map((stop) => [stop.lng, stop.lat]);

    const legs = data.routes?.[0]?.legs;
    let expectedDistancesKm: number[] | undefined;
    if (
      Array.isArray(legs) &&
      legs.length === stops.length - 1 &&
      legs.every((leg) => typeof leg.distance === "number" && Number.isFinite(leg.distance) && leg.distance >= 0)
    ) {
      const cumMeters = [0];
      for (const leg of legs) {
        cumMeters.push(cumMeters[cumMeters.length - 1] + (leg.distance as number));
      }
      const totalMeters = cumMeters[cumMeters.length - 1];
      const scale = totalMeters > 0 ? indexed.totalDistanceKm / totalMeters : 0;
      expectedDistancesKm = cumMeters.map((m) => m * scale);
    }

    const { stopVertexIndices, stopDistancesKm } = alignStopsToPolylineVertices(
      indexed,
      waypoints,
      expectedDistancesKm,
    );

    const resolved: RouteGeometry = {
      routeKey,
      coordinates,
      stopVertexIndices,
      stopDistancesKm,
      totalDistanceKm: indexed.totalDistanceKm,
      source: "osrm-live",
    };

    memoryRouteCache.set(routeKey, resolved);
    writeToLocalStorage(routeKey, resolved);
    return resolved;
  } catch {
    return buildFallbackRouteGeometry(routeKey, stops);
  } finally {
    clearTimeout(timer);
  }
}
