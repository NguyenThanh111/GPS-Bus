import type { PassengerStopMetrics } from "@/engine/eta";
import type { VehicleRunStatus, VehicleSimState } from "@/types/telemetry";

export const EMBED_POSTMESSAGE_SOURCE = "gps-bus-embed" as const;
export const EMBED_POSTMESSAGE_TYPE = "GPS_BUS_TELEMETRY_UPDATE" as const;
export const EMBED_PASSENGER_PROGRESS_TYPE = "GPS_BUS_PASSENGER_PROGRESS" as const;
export const EMBED_STOP_SELECTED_TYPE = "GPS_BUS_STOP_SELECTED" as const;
export const EMBED_ROUTE_SELECTED_TYPE = "GPS_BUS_ROUTE_SELECTED" as const;
export const EMBED_ROUTE_SYNC_SOURCE = "fbus-parent" as const;
export const EMBED_ROUTE_SYNC_TYPE = "FBUS_ROUTE_SYNC" as const;
export const EMBED_POSTMESSAGE_INTERVAL_MS = 2000;

export interface EmbedRouteCoord {
  lat: number;
  lng: number;
}

export interface EmbedRouteStopPoint {
  locationId: string;
  name: string;
  stopOrder: number;
  lat: number;
  lng: number;
}

export interface EmbedSyncedLeg {
  mode: string;
  routeName: string;
  fromName: string;
  toName: string;
  boardingStopOrder: number | null;
  alightingStopOrder: number | null;
  durationMins: number;
  distanceKm: number;
  path: EmbedRouteCoord[];
  fullRoutePath?: EmbedRouteCoord[] | null;
  fullRouteStops?: EmbedRouteStopPoint[] | null;
}

export interface EmbedRouteSyncPayload {
  optionLabel?: string | null;
  badge?: string | null;
  legs: EmbedSyncedLeg[];
  boardingStopOrder?: number | null;
  alightingStopOrder?: number | null;
  ticketStatus?: string | null;
  focusTripId?: string | null;
  focusVehicleCode?: string | null;
}

export interface EmbedStopSelectedMessage {
  source: typeof EMBED_POSTMESSAGE_SOURCE;
  type: typeof EMBED_STOP_SELECTED_TYPE;
  locationId: string;
  name: string;
  lat: number;
  lng: number;
}

export interface EmbedRouteSelectedMessage {
  source: typeof EMBED_POSTMESSAGE_SOURCE;
  type: typeof EMBED_ROUTE_SELECTED_TYPE;
  tripId: string;
  routeCode: string;
  vehicleCode: string;
  originName: string;
  originLat: number;
  originLng: number;
  destName: string;
  destLat: number;
  destLng: number;
}

export interface EmbedFilterCriteria {
  tripId?: string | null;
  vehicleCode?: string | null;
}

export interface EmbedTelemetryMessageVehicle {
  tripId: string;
  vehicleCode: string;
  lat: number;
  lng: number;
  speedKmh: number;
  fuelLevelPct: number;
  currentStopOrder: number;
  headingDeg: number;
  etaToNextStopSec: number | null;
}

export interface EmbedTelemetryMessage {
  source: typeof EMBED_POSTMESSAGE_SOURCE;
  type: typeof EMBED_POSTMESSAGE_TYPE;
  timestamp: string;
  vehicles: EmbedTelemetryMessageVehicle[];
}

export interface EmbedPassengerProgressPayload extends PassengerStopMetrics {
  tripId: string;
  vehicleCode: string;
  routeCode: string;
  status: VehicleRunStatus;
  speedKmh: number;
  fuelLevelPct: number;
  currentStopOrder: number;
  departureTimeIso: string | null;
}

export interface EmbedPassengerProgressMessage {
  source: typeof EMBED_POSTMESSAGE_SOURCE;
  type: typeof EMBED_PASSENGER_PROGRESS_TYPE;
  timestamp: string;
  progress: EmbedPassengerProgressPayload;
}

export function filterEmbedVehicles(
  vehicles: readonly VehicleSimState[],
  criteria: EmbedFilterCriteria,
): VehicleSimState[] {
  const tripId = criteria.tripId?.trim() || null;
  const vehicleCode = criteria.vehicleCode?.trim().toLowerCase() || null;

  if (!tripId && !vehicleCode) {
    return [...vehicles];
  }

  const strictMatches = vehicles.filter((vehicle) => {
    if (tripId && vehicle.tripId !== tripId) return false;
    if (vehicleCode && vehicle.vehicleCode.trim().toLowerCase() !== vehicleCode) {
      return false;
    }
    return true;
  });

  if (strictMatches.length > 0) {
    return strictMatches;
  }

  // Cross-environment fallback (e.g. local F-BUS DB UUIDs embedding Vercel GPS-Bus on Render DB):
  // if tripId does not exist in this fleet at all, fall back to deterministic vehicleCode match.
  if (tripId && vehicleCode) {
    const tripExistsInFleet = vehicles.some((vehicle) => vehicle.tripId === tripId);
    if (!tripExistsInFleet) {
      return vehicles.filter(
        (vehicle) => vehicle.vehicleCode.trim().toLowerCase() === vehicleCode,
      );
    }
  }

  return [];
}

export function buildEmbedTelemetryMessage(
  vehicles: readonly VehicleSimState[],
  timestampIso = new Date().toISOString(),
): EmbedTelemetryMessage {
  return {
    source: EMBED_POSTMESSAGE_SOURCE,
    type: EMBED_POSTMESSAGE_TYPE,
    timestamp: timestampIso,
    vehicles: vehicles.map((vehicle) => ({
      tripId: vehicle.tripId,
      vehicleCode: vehicle.vehicleCode,
      lat: vehicle.lat,
      lng: vehicle.lng,
      speedKmh: vehicle.speedKmh,
      fuelLevelPct: vehicle.fuelLevelPct,
      currentStopOrder: vehicle.currentStopOrder,
      headingDeg: vehicle.headingDeg,
      etaToNextStopSec: vehicle.etaToNextStopSec,
    })),
  };
}

function isValidCoord(raw: unknown): raw is EmbedRouteCoord {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.lat === "number" &&
    Number.isFinite(obj.lat) &&
    obj.lat >= -90 &&
    obj.lat <= 90 &&
    typeof obj.lng === "number" &&
    Number.isFinite(obj.lng) &&
    obj.lng >= -180 &&
    obj.lng <= 180
  );
}

function sanitizeCoords(raw: unknown): EmbedRouteCoord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidCoord).map((c) => ({ lat: c.lat, lng: c.lng }));
}

function sanitizeStops(raw: unknown): EmbedRouteStopPoint[] {
  if (!Array.isArray(raw)) return [];
  const stops: EmbedRouteStopPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (!isValidCoord(obj)) continue;
    const locationId = typeof obj.locationId === "string" ? obj.locationId.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const stopOrder =
      typeof obj.stopOrder === "number" && Number.isInteger(obj.stopOrder) ? obj.stopOrder : 0;
    if (locationId && name) {
      stops.push({ locationId, name, stopOrder, lat: obj.lat, lng: obj.lng });
    }
  }
  return stops;
}

export function isAllowedParentOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (host === "localhost" || host === "127.0.0.1")
    ) {
      return true;
    }
    if (parsed.protocol === "https:" && host.endsWith(".vercel.app")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseEmbedRouteSyncMessage(raw: unknown): EmbedRouteSyncPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.source !== EMBED_ROUTE_SYNC_SOURCE || obj.type !== EMBED_ROUTE_SYNC_TYPE) {
    return null;
  }

  const rawLegs = Array.isArray(obj.legs) ? obj.legs : [];
  const legs: EmbedSyncedLeg[] = [];
  for (const rawLeg of rawLegs) {
    if (!rawLeg || typeof rawLeg !== "object") continue;
    const l = rawLeg as Record<string, unknown>;
    const path = sanitizeCoords(l.path);
    const fullRoutePath = sanitizeCoords(l.fullRoutePath);
    if (path.length < 2 && fullRoutePath.length < 2) continue;
    legs.push({
      mode: typeof l.mode === "string" ? l.mode : "FBUS",
      routeName: typeof l.routeName === "string" ? l.routeName : "",
      fromName: typeof l.fromName === "string" ? l.fromName : "",
      toName: typeof l.toName === "string" ? l.toName : "",
      boardingStopOrder:
        typeof l.boardingStopOrder === "number" && Number.isInteger(l.boardingStopOrder)
          ? l.boardingStopOrder
          : null,
      alightingStopOrder:
        typeof l.alightingStopOrder === "number" && Number.isInteger(l.alightingStopOrder)
          ? l.alightingStopOrder
          : null,
      durationMins: typeof l.durationMins === "number" ? l.durationMins : 0,
      distanceKm: typeof l.distanceKm === "number" ? l.distanceKm : 0,
      path,
      fullRoutePath: fullRoutePath.length >= 2 ? fullRoutePath : null,
      fullRouteStops: sanitizeStops(l.fullRouteStops),
    });
  }

  return {
    optionLabel: typeof obj.optionLabel === "string" ? obj.optionLabel : null,
    badge: typeof obj.badge === "string" ? obj.badge : null,
    legs,
    boardingStopOrder:
      typeof obj.boardingStopOrder === "number" && Number.isInteger(obj.boardingStopOrder)
        ? obj.boardingStopOrder
        : null,
    alightingStopOrder:
      typeof obj.alightingStopOrder === "number" && Number.isInteger(obj.alightingStopOrder)
        ? obj.alightingStopOrder
        : null,
    ticketStatus: typeof obj.ticketStatus === "string" ? obj.ticketStatus : null,
    focusTripId: typeof obj.focusTripId === "string" && obj.focusTripId.trim() ? obj.focusTripId.trim() : null,
    focusVehicleCode:
      typeof obj.focusVehicleCode === "string" && obj.focusVehicleCode.trim()
        ? obj.focusVehicleCode.trim()
        : null,
  };
}
