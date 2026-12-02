import osrmCacheJson from "@/data/thuduc-osrm-cache.json";
import { buildRouteKey, type RouteKeyStopInput } from "@/data/thuduc-stops";
import { alignStopsToPolylineVertices, indexPolyline } from "@/engine/polyline";
import type { TripStop } from "@/types/telemetry";
import type { CachedOsrmRoute, LngLatTuple, RouteGeometry } from "@/types/transit";

const PREBAKED_OSRM_ROUTES = osrmCacheJson as unknown as Record<string, CachedOsrmRoute>;
const OSRM_BASE_URL = "https://router.project-osrm.org/route/v1/driving";
const DEFAULT_OSRM_TIMEOUT_MS = 2500;
const LOCAL_STORAGE_PREFIX = "gps-bus:osrm:v1:";

// Runtime cache for unseen dynamic stop sequences (never writes to project filesystem)
const memoryRouteCache = new Map<string, RouteGeometry>();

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
      coordinates?: LngLatTuple[];
    };
  }>;
  waypoints?: Array<{
    location?: LngLatTuple;
  }>;
}

function readFromLocalStorage(routeKey: string): RouteGeometry | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${LOCAL_STORAGE_PREFIX}${routeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RouteGeometry;
    if (
      !parsed ||
      !Array.isArray(parsed.coordinates) ||
      parsed.coordinates.length < 2 ||
      !Array.isArray(parsed.stopDistancesKm) ||
      !Array.isArray(parsed.stopVertexIndices)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeToLocalStorage(routeKey: string, geometry: RouteGeometry): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${LOCAL_STORAGE_PREFIX}${routeKey}`, JSON.stringify(geometry));
  } catch {
    // Ignore quota / cross-site iframe storage errors
  }
}

export function getPrebakedRouteKeys(): string[] {
  return Object.keys(PREBAKED_OSRM_ROUTES);
}

export function getCachedRouteGeometry(routeKey: string): RouteGeometry | null {
  const prebaked = PREBAKED_OSRM_ROUTES[routeKey];
  if (prebaked) {
    return {
      routeKey: prebaked.routeKey,
      coordinates: prebaked.coordinates,
      stopVertexIndices: prebaked.stopVertexIndices,
      stopDistancesKm: prebaked.stopDistancesKm,
      totalDistanceKm: prebaked.totalDistanceKm,
      source: "osrm-cache",
    };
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
  if (cached) return cached;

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
    const coordinates = data.routes?.[0]?.geometry?.coordinates;
    if (data.code !== "Ok" || !Array.isArray(coordinates) || coordinates.length < 2) {
      return buildFallbackRouteGeometry(routeKey, stops);
    }

    const indexed = indexPolyline(coordinates);
    const waypoints: LngLatTuple[] =
      Array.isArray(data.waypoints) &&
      data.waypoints.length === stops.length &&
      data.waypoints.every((wp) => Array.isArray(wp.location) && wp.location.length === 2)
        ? data.waypoints.map((wp) => wp.location as LngLatTuple)
        : stops.map((stop) => [stop.lng, stop.lat]);

    const { stopVertexIndices, stopDistancesKm } = alignStopsToPolylineVertices(
      indexed,
      waypoints,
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
