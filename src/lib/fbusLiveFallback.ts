import { isRushHour } from "@/engine/rushHour";
import {
  normalizeActiveTripsResponse,
  resolveFbusRequestTarget,
} from "@/lib/fbusNormalizer";
import type {
  FleetSnapshot,
  FleetSnapshotRoute,
  TripStop,
  VehicleSimState,
} from "@/types/telemetry";

const LIVE_FALLBACK_TIMEOUT_MS = 4500;
const LIVE_FALLBACK_CACHE_TTL_MS = 900;
const LOW_FUEL_PCT = 15;

interface CachedFallback {
  snapshot: FleetSnapshot | null;
  fetchedAtMs: number;
}

declare global {
  var __gpsBusFbusLiveFallback: CachedFallback | undefined;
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

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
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

function computeStopDistanceKm(stops: readonly TripStop[], index: number): number {
  const stop = stops[index];
  if (!stop) return 0;
  if (stop.distanceFromStartKm > 0 || index === 0) {
    return stop.distanceFromStartKm;
  }
  let acc = 0;
  for (let i = 1; i <= index; i += 1) {
    acc += haversineKm(stops[i - 1].lat, stops[i - 1].lng, stops[i].lat, stops[i].lng);
  }
  return Number(acc.toFixed(3));
}

function extractRawTrips(payload: unknown): Record<string, unknown>[] {
  const list = Array.isArray(payload)
    ? payload
    : asRecord(payload)?.trips && Array.isArray(asRecord(payload)?.trips)
      ? (asRecord(payload)?.trips as unknown[])
      : [];
  return list.map(asRecord).filter((item): item is Record<string, unknown> => item !== null);
}

/**
 * Converts either F-BUS `/api/telemetry/live-fleet` (with real telemetry lat/lng/speed)
 * or `/api/telemetry/active-trips` (scheduled open trips) into a FleetSnapshot for `/embed`.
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

  // Deduplicate by vehicleCode, preferring trips with active live telemetry first, then nearest departure.
  const bestByVehicle = new Map<string, (typeof normalized.allTrips)[number]>();
  for (const trip of normalized.allTrips) {
    const key = trip.vehicleCode.trim() || trip.tripId;
    const current = bestByVehicle.get(key);
    if (!current) {
      bestByVehicle.set(key, trip);
      continue;
    }

    const candLive = rawByTripId.get(trip.tripId)?.hasLiveTelemetry === true;
    const currLive = rawByTripId.get(current.tripId)?.hasLiveTelemetry === true;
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

    const raw = rawByTripId.get(trip.tripId);
    const hasLive = raw?.hasLiveTelemetry === true;
    const rawLat = readFiniteNumber(raw?.lat);
    const rawLng = readFiniteNumber(raw?.lng);
    const rawSpeed = readFiniteNumber(raw?.speedKmh);
    const rawFuel = readFiniteNumber(raw?.fuelLevelPct);
    const rawHeading = readFiniteNumber(raw?.headingDeg);
    const rawStopOrder = readFiniteNumber(raw?.currentStopOrder);

    const firstStop = trip.stops[0];
    const lat = rawLat !== null ? rawLat : firstStop.lat;
    const lng = rawLng !== null ? rawLng : firstStop.lng;
    const currentStopOrder =
      rawStopOrder !== null && Number.isInteger(rawStopOrder) && rawStopOrder >= 1
        ? Math.min(rawStopOrder, trip.stops.length)
        : 1;

    const totalDistanceKm = computeTotalDistanceKm(trip.stops);
    const currentStopIdx = Math.max(
      0,
      trip.stops.findIndex((s) => s.stopOrder >= currentStopOrder),
    );
    const nextStopIdx = Math.min(trip.stops.length - 1, currentStopIdx + 1);
    const nextStop = trip.stops[nextStopIdx] ?? trip.stops[trip.stops.length - 1];

    const speedKmh = hasLive ? Math.max(0, rawSpeed ?? 0) : 0;
    const fuelLevelPct = Math.max(0, Math.min(100, rawFuel ?? trip.fuelLevelPct));
    const headingDeg =
      rawHeading !== null ? ((Math.round(rawHeading) % 360) + 360) % 360 : 0;

    const baseStopDist = computeStopDistanceKm(trip.stops, currentStopIdx);
    const nextStopDist = computeStopDistanceKm(trip.stops, nextStopIdx);
    const distToNextKm = haversineKm(lat, lng, nextStop.lat, nextStop.lng);
    const currentStop = trip.stops[currentStopIdx] ?? firstStop;
    const distFromCurrentKm = haversineKm(currentStop.lat, currentStop.lng, lat, lng);
    const segmentDistKm = Math.max(0, nextStopDist - baseStopDist);
    const segSumKm = distFromCurrentKm + distToNextKm;
    const segmentFraction =
      hasLive && segmentDistKm > 0 && segSumKm > 0.001
        ? Math.max(0, Math.min(1, distFromCurrentKm / segSumKm))
        : 0;
    const progressKm = Math.max(
      0,
      Math.min(totalDistanceKm, baseStopDist + segmentDistKm * segmentFraction),
    );
    const etaToNextStopSec =
      hasLive && speedKmh > 1 ? Math.round((distToNextKm / speedKmh) * 3600) : null;

    routes.push({
      tripId: trip.tripId,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      stops: trip.stops,
    });

    vehicles.push({
      tripId: trip.tripId,
      vehicleCode: trip.vehicleCode,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      lat,
      lng,
      speedKmh,
      fuelLevelPct,
      currentStopOrder,
      headingDeg,
      nextStopName: nextStop.name,
      status: hasLive ? "RUNNING" : "IDLE",
      remainingDwellSec: 0,
      progressKm,
      totalDistanceKm,
      manualTrafficJam: false,
      inRushHourHotspotId: null,
      lowFuelWarning: fuelLevelPct <= LOW_FUEL_PCT,
      etaToNextStopSec,
      updatedAtMs: nowMs,
    });
  }

  if (vehicles.length === 0) {
    return null;
  }

  const nowIso = new Date(nowMs).toISOString();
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

  // Prefer `/api/telemetry/live-fleet` (includes live GPS coordinates from trip_telemetry);
  // fall back to `/api/telemetry/active-trips` if running against an older backend release.
  let payload: unknown = null;
  const liveFleetRes = await fetchJsonWithTimeout(
    `${target.baseUrl}/api/telemetry/live-fleet`,
    headers,
  );
  if (liveFleetRes && liveFleetRes.status === 200 && liveFleetRes.data !== null) {
    payload = liveFleetRes.data;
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
