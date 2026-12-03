import { resolveCanonicalLocationId, THUDUC_STOPS_BY_ID } from "@/data/thuduc-stops";
import { computeFptuDepotBayPose, resolveDepotBayIndex } from "@/engine/depot";
import type {
  ActiveTrip,
  FleetVehicleCatalogItem,
  StopKind,
  TelemetryPingPayload,
  TripStop,
} from "@/types/telemetry";

export const DEFAULT_FBUS_API_BASE_URL = "https://fbus-shuttle-reservation.onrender.com";
const DEFAULT_AVG_SPEED_KMH = 38.0;
const DEFAULT_FUEL_COST_PER_KM = 0.8;
const DEFAULT_FUEL_LEVEL_PCT = 100.0;

const ALLOWED_HTTPS_SUFFIXES = [".onrender.com", ".vercel.app"] as const;
const DEV_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export interface BaseUrlValidationOptions {
  configuredBaseUrl?: string | null;
  nodeEnv?: string;
}

export type BaseUrlValidationResult =
  | {
      ok: true;
      baseUrl: string;
      usesDefaultBaseUrl: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface FbusRequestTargetOptions {
  overrideBaseUrl?: string | null;
  overrideTelemetryKey?: string | null;
  configuredBaseUrl?: string | null;
  serverTelemetryKey?: string | null;
  nodeEnv?: string;
}

export type FbusRequestTargetResult =
  | {
      ok: true;
      baseUrl: string;
      telemetryKey: string;
      usesDefaultBaseUrl: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface NormalizedActiveTripsResult {
  trips: ActiveTrip[];
  allTrips: ActiveTrip[];
  vehicles: FleetVehicleCatalogItem[];
  fetchedAtIso: string;
}

export type PingValidationResult =
  | { ok: true; payload: TelemetryPingPayload }
  | { ok: false; error: string };

function parseCleanHttpUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  return parsed;
}

function formatNormalizedBaseUrl(url: URL): string {
  const cleanPath = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${cleanPath}`;
}

function isAllowedHost(url: URL, nodeEnv: string): boolean {
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:") {
    for (const suffix of ALLOWED_HTTPS_SUFFIXES) {
      if (host.endsWith(suffix) && host.length > suffix.length) {
        const prefix = host.slice(0, -suffix.length);
        if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(prefix) && !prefix.includes("..")) {
          return true;
        }
      }
    }
  }
  if (url.protocol === "http:" && nodeEnv !== "production" && DEV_LOCAL_HOSTS.has(host)) {
    return true;
  }
  return false;
}

// ponytail: direct URL allowlist check without external URI validation libraries
export function validateFbusBaseUrl(
  rawBaseUrl?: string | null,
  options: BaseUrlValidationOptions = {},
): BaseUrlValidationResult {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const envConfigured = process.env.FBUS_API_BASE_URL?.trim();
  const configuredRaw =
    options.configuredBaseUrl !== undefined
      ? options.configuredBaseUrl
      : envConfigured || DEFAULT_FBUS_API_BASE_URL;

  const configuredParsed = configuredRaw ? parseCleanHttpUrl(configuredRaw) : null;
  const normalizedConfigured = configuredParsed
    ? formatNormalizedBaseUrl(configuredParsed)
    : null;

  const hasOverride = typeof rawBaseUrl === "string" && rawBaseUrl.trim().length > 0;
  const candidateRaw = hasOverride ? rawBaseUrl.trim() : (configuredRaw?.trim() ?? "");

  if (!candidateRaw) {
    return { ok: false, error: "Chưa cấu hình FBUS_API_BASE_URL hợp lệ." };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateRaw);
  } catch {
    return { ok: false, error: "URL F-BUS không hợp lệ." };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, error: "URL F-BUS không được chứa thông tin đăng nhập (userinfo)." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Chỉ cho phép giao thức http:// hoặc https://." };
  }

  if (parsed.search !== "" || parsed.hash !== "") {
    return { ok: false, error: "Base URL F-BUS không được chứa query string hoặc hash." };
  }

  const normalizedCandidate = formatNormalizedBaseUrl(parsed);
  const matchesConfigured =
    normalizedConfigured !== null && normalizedCandidate === normalizedConfigured;

  if (!matchesConfigured && !isAllowedHost(parsed, nodeEnv)) {
    return {
      ok: false,
      error: "Host F-BUS không nằm trong danh sách cho phép (SSRF allowlist).",
    };
  }

  return {
    ok: true,
    baseUrl: normalizedCandidate,
    usesDefaultBaseUrl: !hasOverride || matchesConfigured,
  };
}

// Guarantees server FBUS_TELEMETRY_KEY is NEVER forwarded to a custom override baseUrl
export function resolveFbusRequestTarget(
  options: FbusRequestTargetOptions = {},
): FbusRequestTargetResult {
  const validation = validateFbusBaseUrl(options.overrideBaseUrl, {
    configuredBaseUrl: options.configuredBaseUrl,
    nodeEnv: options.nodeEnv,
  });

  if (!validation.ok) {
    return validation;
  }

  const rawOverrideKey = options.overrideTelemetryKey ?? "";
  if (/[\r\n]/.test(rawOverrideKey)) {
    return { ok: false, error: "X-Telemetry-Key không được chứa ký tự xuống dòng." };
  }
  const overrideKey = rawOverrideKey.trim();
  const serverKey =
    options.serverTelemetryKey !== undefined
      ? (options.serverTelemetryKey?.trim() ?? "")
      : (process.env.FBUS_TELEMETRY_KEY?.trim() ?? "");

  const telemetryKey = overrideKey
    ? overrideKey
    : validation.usesDefaultBaseUrl
      ? serverKey
      : "";

  return {
    ok: true,
    baseUrl: validation.baseUrl,
    telemetryKey,
    usesDefaultBaseUrl: validation.usesDefaultBaseUrl,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function inferStopKind(rawKind: unknown, locationId: string, name: string): StopKind {
  if (rawKind === "PICKUP_POINT" || rawKind === "METRO_STATION" || rawKind === "CAMPUS") {
    return rawKind;
  }
  const upperId = locationId.toUpperCase();
  const lowerName = name.toLowerCase();
  if (upperId === "LOC-FPTU" || lowerName.includes("fptu") || lowerName.includes("fpt")) {
    return "CAMPUS";
  }
  if (lowerName.includes("metro")) {
    return "METRO_STATION";
  }
  return "PICKUP_POINT";
}

function normalizeStop(raw: unknown, fallbackOrder: number): TripStop | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const lat = readFiniteNumber(obj.lat ?? obj.latitude);
  const lng = readFiniteNumber(obj.lng ?? obj.lon ?? obj.longitude);
  if (lat === null || lng === null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }

  const rawStopOrder = readFiniteNumber(obj.stopOrder ?? obj.order);
  const stopOrder =
    rawStopOrder !== null && Number.isInteger(rawStopOrder) && rawStopOrder >= 1
      ? rawStopOrder
      : fallbackOrder;

  const rawLocationId = readNonEmptyString(obj.locationId ?? obj.stationId ?? obj.id);
  const name = readNonEmptyString(obj.name ?? obj.stationName) ?? rawLocationId ?? `Trạm ${stopOrder}`;
  const canonicalId =
    resolveCanonicalLocationId(rawLocationId) ?? resolveCanonicalLocationId(name);
  const locationId = canonicalId ?? rawLocationId ?? `STOP-${stopOrder}`;

  const rawDistance = readFiniteNumber(obj.distanceFromStartKm ?? obj.distanceKm);
  const distanceFromStartKm = rawDistance !== null && rawDistance >= 0 ? rawDistance : 0;

  return {
    stopOrder,
    locationId,
    name,
    kind: inferStopKind(obj.kind, locationId, name),
    lat,
    lng,
    distanceFromStartKm,
  };
}

function normalizeTrip(raw: unknown, nowIso: string): ActiveTrip | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const tripId = readNonEmptyString(obj.tripId ?? obj.id);
  if (!tripId) return null;

  const rawStops = Array.isArray(obj.stops) ? obj.stops : [];
  const stops: TripStop[] = [];
  for (let i = 0; i < rawStops.length; i += 1) {
    const normalized = normalizeStop(rawStops[i], i + 1);
    if (normalized) stops.push(normalized);
  }
  if (stops.length < 2) return null;

  stops.sort((a, b) => a.stopOrder - b.stopOrder);

  const vehicleCode = readNonEmptyString(obj.vehicleCode ?? obj.busCode) ?? tripId;
  const routeCode = readNonEmptyString(obj.routeCode) ?? "FB-UNKNOWN";
  const routeName =
    readNonEmptyString(obj.routeName) ?? `${stops[0].name} → ${stops[stops.length - 1].name}`;

  const rawAvgSpeed = readFiniteNumber(obj.avgSpeedKmh);
  const avgSpeedKmh = rawAvgSpeed !== null && rawAvgSpeed > 0 ? rawAvgSpeed : DEFAULT_AVG_SPEED_KMH;

  // Keep raw VNĐ/km or %/km untouched on ActiveTrip for display; physics.ts normalizes burn rate
  const rawFuelCost = readFiniteNumber(obj.fuelCostPerKm);
  const fuelCostPerKm =
    rawFuelCost !== null && rawFuelCost > 0 ? rawFuelCost : DEFAULT_FUEL_COST_PER_KM;

  const rawFuelLevel = readFiniteNumber(obj.fuelLevelPct);
  const fuelLevelPct =
    rawFuelLevel !== null
      ? Math.max(0, Math.min(100, rawFuelLevel))
      : DEFAULT_FUEL_LEVEL_PCT;

  const departureTime = readNonEmptyString(obj.departureTime) ?? nowIso;

  return {
    tripId,
    routeCode,
    routeName,
    vehicleCode,
    avgSpeedKmh,
    fuelCostPerKm,
    fuelLevelPct,
    departureTime,
    stops,
  };
}

function extractRawTripArray(rawPayload: unknown): unknown[] {
  if (Array.isArray(rawPayload)) return rawPayload;
  const obj = asRecord(rawPayload);
  if (!obj) return [];
  if (Array.isArray(obj.trips)) return obj.trips;
  if (Array.isArray(obj.data)) return obj.data;
  const nestedData = asRecord(obj.data);
  if (nestedData && Array.isArray(nestedData.trips)) return nestedData.trips;
  return [];
}

function isOfficialFbRoute(routeCode: string): boolean {
  return /^FB-/i.test(routeCode.trim());
}

function isLegacyRoute(routeCode: string): boolean {
  return routeCode.trim().toUpperCase() === "LEGACY";
}

function comparePrimaryTripCandidate(a: ActiveTrip, b: ActiveTrip, nowMs: number): number {
  const depA = Date.parse(a.departureTime);
  const depB = Date.parse(b.departureTime);
  const validA = Number.isFinite(depA);
  const validB = Number.isFinite(depB);

  if (validA !== validB) return validA ? -1 : 1;

  if (validA && validB) {
    const diffA = Math.abs(depA - nowMs);
    const diffB = Math.abs(depB - nowMs);
    if (diffA !== diffB) return diffA - diffB;
  }

  const fbA = isOfficialFbRoute(a.routeCode);
  const fbB = isOfficialFbRoute(b.routeCode);
  if (fbA !== fbB) return fbA ? -1 : 1;

  const legA = isLegacyRoute(a.routeCode);
  const legB = isLegacyRoute(b.routeCode);
  if (legA !== legB) return legA ? 1 : -1;

  if (validA && validB && depA !== depB) {
    // Prefer upcoming/current over past when equidistant
    const futureA = depA >= nowMs;
    const futureB = depB >= nowMs;
    if (futureA !== futureB) return futureA ? -1 : 1;
    return depA - depB;
  }

  return a.tripId.localeCompare(b.tripId);
}

function compareVehicleCode(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

// Selects at most 1 primary trip per vehicleCode across F-BUS's 48h schedule window
export function deduplicateTripsByVehicle(
  allTrips: readonly ActiveTrip[],
  nowMs = Date.now(),
): ActiveTrip[] {
  const bestByVehicle = new Map<string, ActiveTrip>();

  for (const trip of allTrips) {
    const key = trip.vehicleCode.trim() || trip.tripId;
    const current = bestByVehicle.get(key);
    if (!current || comparePrimaryTripCandidate(trip, current, nowMs) < 0) {
      bestByVehicle.set(key, trip);
    }
  }

  return Array.from(bestByVehicle.values()).sort((a, b) =>
    compareVehicleCode(a.vehicleCode, b.vehicleCode),
  );
}

function extractRawVehicleArray(rawPayload: unknown): unknown[] {
  const obj = asRecord(rawPayload);
  if (!obj) return [];
  if (Array.isArray(obj.vehicles)) return obj.vehicles;
  const nestedData = asRecord(obj.data);
  if (nestedData && Array.isArray(nestedData.vehicles)) return nestedData.vehicles;
  return [];
}

function normalizeCatalogVehicle(raw: unknown): FleetVehicleCatalogItem | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const vehicleCode = readNonEmptyString(obj.vehicleCode ?? obj.busCode);
  if (!vehicleCode) return null;

  const id = readNonEmptyString(obj.id) ?? `veh-${vehicleCode}`;
  const licensePlate = readNonEmptyString(obj.licensePlate);
  const rawCapacity = readFiniteNumber(obj.capacity);
  const capacity = rawCapacity !== null && rawCapacity > 0 ? Math.round(rawCapacity) : 45;
  const rawAvgSpeed = readFiniteNumber(obj.avgSpeedKmh);
  const avgSpeedKmh = rawAvgSpeed !== null && rawAvgSpeed > 0 ? rawAvgSpeed : DEFAULT_AVG_SPEED_KMH;
  const rawFuelCost = readFiniteNumber(obj.fuelCostPerKm);
  const fuelCostPerKm =
    rawFuelCost !== null && rawFuelCost > 0 ? rawFuelCost : DEFAULT_FUEL_COST_PER_KM;
  const rawFuelLevel = readFiniteNumber(obj.fuelLevelPct);
  const fuelLevelPct =
    rawFuelLevel !== null
      ? Math.max(0, Math.min(100, rawFuelLevel))
      : DEFAULT_FUEL_LEVEL_PCT;

  return {
    id,
    vehicleCode,
    licensePlate,
    capacity,
    avgSpeedKmh,
    fuelCostPerKm,
    fuelLevelPct,
  };
}

/**
 * Creates synthetic standby ActiveTrip entries parked neatly at FPTU Campus for any active DB
 * vehicles that currently have no assigned OPEN/DEPARTED trip (e.g. standby buses 19, 20).
 */
export function buildStandbyTripsForUnassignedVehicles(
  catalogVehicles: readonly FleetVehicleCatalogItem[],
  assignedVehicleCodes: ReadonlySet<string>,
  nowIso = new Date().toISOString(),
): ActiveTrip[] {
  const fptuStop = THUDUC_STOPS_BY_ID["LOC-FPTU"];
  const standbyTrips: ActiveTrip[] = [];

  for (let i = 0; i < catalogVehicles.length; i += 1) {
    const veh = catalogVehicles[i];
    const key = veh.vehicleCode.trim().toLowerCase();
    if (!key || assignedVehicleCodes.has(key)) continue;

    const bayIdx = resolveDepotBayIndex(veh.vehicleCode, i);
    const bayPose = computeFptuDepotBayPose(bayIdx);

    standbyTrips.push({
      tripId: `standby-vehicle-${veh.vehicleCode.trim()}`,
      routeCode: "FPTU-DEPOT",
      routeName: "Bãi xe dự phòng FPTU Campus",
      vehicleCode: veh.vehicleCode.trim(),
      avgSpeedKmh: veh.avgSpeedKmh,
      fuelCostPerKm: veh.fuelCostPerKm,
      fuelLevelPct: veh.fuelLevelPct > 0 ? veh.fuelLevelPct : DEFAULT_FUEL_LEVEL_PCT,
      departureTime: nowIso,
      isStandby: true,
      stops: [
        {
          stopOrder: 1,
          locationId: fptuStop.locationId,
          name: fptuStop.name,
          kind: "CAMPUS",
          lat: bayPose.lat,
          lng: bayPose.lng,
          distanceFromStartKm: 0,
        },
        {
          stopOrder: 2,
          locationId: fptuStop.locationId,
          name: fptuStop.name,
          kind: "CAMPUS",
          lat: bayPose.lat,
          lng: bayPose.lng,
          distanceFromStartKm: 0,
        },
      ],
    });
  }

  return standbyTrips;
}

export function normalizeActiveTripsResponse(
  rawPayload: unknown,
  nowMs = Date.now(),
): NormalizedActiveTripsResult {
  const fetchedAtIso = new Date(nowMs).toISOString();
  const rawList = extractRawTripArray(rawPayload);

  const seenTripIds = new Set<string>();
  const allTrips: ActiveTrip[] = [];
  for (const item of rawList) {
    const trip = normalizeTrip(item, fetchedAtIso);
    if (!trip || seenTripIds.has(trip.tripId)) continue;
    seenTripIds.add(trip.tripId);
    allTrips.push(trip);
  }

  allTrips.sort((a, b) => {
    const vehCmp = compareVehicleCode(a.vehicleCode, b.vehicleCode);
    if (vehCmp !== 0) return vehCmp;
    const depA = Date.parse(a.departureTime);
    const depB = Date.parse(b.departureTime);
    if (Number.isFinite(depA) && Number.isFinite(depB) && depA !== depB) {
      return depA - depB;
    }
    return a.tripId.localeCompare(b.tripId);
  });

  const rawVehicles = extractRawVehicleArray(rawPayload);
  const seenVehicleCodes = new Set<string>();
  const vehicles: FleetVehicleCatalogItem[] = [];
  for (const rawVeh of rawVehicles) {
    const normalizedVeh = normalizeCatalogVehicle(rawVeh);
    if (!normalizedVeh) continue;
    const key = normalizedVeh.vehicleCode.toLowerCase();
    if (seenVehicleCodes.has(key)) continue;
    seenVehicleCodes.add(key);
    vehicles.push(normalizedVeh);
  }
  vehicles.sort((a, b) => compareVehicleCode(a.vehicleCode, b.vehicleCode));

  const trips = deduplicateTripsByVehicle(allTrips, nowMs);
  return { trips, allTrips, vehicles, fetchedAtIso };
}

// Validates all 8 F-BUS telemetry ping fields, explicitly allowing 0.0 for speed/fuel/heading
export function validateTelemetryPingPayload(raw: unknown): PingValidationResult {
  const obj = asRecord(raw);
  if (!obj) {
    return { ok: false, error: "Payload telemetry ping phải là JSON object." };
  }

  const tripId = readNonEmptyString(obj.tripId);
  if (!tripId) return { ok: false, error: "Thiếu trường tripId hợp lệ." };

  const vehicleCode = readNonEmptyString(obj.vehicleCode);
  if (!vehicleCode) return { ok: false, error: "Thiếu trường vehicleCode hợp lệ." };

  const lat = obj.lat;
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, error: "Trường lat không hợp lệ (cần trong [-90, 90])." };
  }

  const lng = obj.lng;
  if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, error: "Trường lng không hợp lệ (cần trong [-180, 180])." };
  }

  const speedKmh = obj.speedKmh;
  if (typeof speedKmh !== "number" || !Number.isFinite(speedKmh) || speedKmh < 0) {
    return { ok: false, error: "Trường speedKmh không hợp lệ (cần số >= 0)." };
  }

  const fuelLevelPct = obj.fuelLevelPct;
  if (
    typeof fuelLevelPct !== "number" ||
    !Number.isFinite(fuelLevelPct) ||
    fuelLevelPct < 0 ||
    fuelLevelPct > 100
  ) {
    return { ok: false, error: "Trường fuelLevelPct không hợp lệ (cần trong [0, 100])." };
  }

  const currentStopOrder = obj.currentStopOrder;
  if (
    typeof currentStopOrder !== "number" ||
    !Number.isInteger(currentStopOrder) ||
    currentStopOrder < 1
  ) {
    return { ok: false, error: "Trường currentStopOrder không hợp lệ (cần số nguyên >= 1)." };
  }

  const headingDeg = obj.headingDeg;
  if (
    typeof headingDeg !== "number" ||
    !Number.isFinite(headingDeg) ||
    headingDeg < 0 ||
    headingDeg >= 360
  ) {
    return { ok: false, error: "Trường headingDeg không hợp lệ (cần trong [0, 360))." };
  }

  const VALID_STATUSES = new Set(["IDLE", "RUNNING", "PAUSED", "DWELLING", "COMPLETED"]);
  const VALID_PHASES = new Set([
    "STANDBY_DEPOT",
    "DEPOT_IDLE",
    "DEADHEAD_TO_ORIGIN",
    "STAGING_AT_ORIGIN",
    "IN_SERVICE",
    "RETURNING_TO_DEPOT",
  ]);

  const rawStatus =
    typeof obj.status === "string" ? obj.status.trim().toUpperCase() : undefined;
  const status =
    rawStatus && VALID_STATUSES.has(rawStatus)
      ? (rawStatus as TelemetryPingPayload["status"])
      : undefined;

  const rawPhase =
    typeof obj.dispatchPhase === "string" ? obj.dispatchPhase.trim().toUpperCase() : undefined;
  const dispatchPhase =
    rawPhase && VALID_PHASES.has(rawPhase)
      ? (rawPhase as TelemetryPingPayload["dispatchPhase"])
      : undefined;

  const progressKm =
    typeof obj.progressKm === "number" && Number.isFinite(obj.progressKm) && obj.progressKm >= 0
      ? obj.progressKm
      : undefined;
  const totalDistanceKm =
    typeof obj.totalDistanceKm === "number" &&
    Number.isFinite(obj.totalDistanceKm) &&
    obj.totalDistanceKm >= 0
      ? obj.totalDistanceKm
      : undefined;
  const remainingDwellSec =
    typeof obj.remainingDwellSec === "number" &&
    Number.isFinite(obj.remainingDwellSec) &&
    obj.remainingDwellSec >= 0
      ? obj.remainingDwellSec
      : undefined;

  return {
    ok: true,
    payload: {
      tripId,
      vehicleCode,
      lat,
      lng,
      speedKmh: speedKmh === 0 ? 0 : speedKmh,
      fuelLevelPct: fuelLevelPct === 0 ? 0 : fuelLevelPct,
      currentStopOrder,
      headingDeg: headingDeg === 0 ? 0 : headingDeg,
      ...(status ? { status } : {}),
      ...(dispatchPhase ? { dispatchPhase } : {}),
      ...(progressKm !== undefined ? { progressKm } : {}),
      ...(totalDistanceKm !== undefined ? { totalDistanceKm } : {}),
      ...(remainingDwellSec !== undefined ? { remainingDwellSec } : {}),
    },
  };
}
