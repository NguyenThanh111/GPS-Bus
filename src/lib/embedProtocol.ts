import type { VehicleSimState } from "@/types/telemetry";

export const EMBED_POSTMESSAGE_SOURCE = "gps-bus-embed" as const;
export const EMBED_POSTMESSAGE_TYPE = "GPS_BUS_TELEMETRY_UPDATE" as const;
export const EMBED_POSTMESSAGE_INTERVAL_MS = 2000;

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

export function filterEmbedVehicles(
  vehicles: readonly VehicleSimState[],
  criteria: EmbedFilterCriteria,
): VehicleSimState[] {
  const tripId = criteria.tripId?.trim() || null;
  const vehicleCode = criteria.vehicleCode?.trim().toLowerCase() || null;

  if (!tripId && !vehicleCode) {
    return [...vehicles];
  }

  return vehicles.filter((vehicle) => {
    if (tripId && vehicle.tripId !== tripId) return false;
    if (vehicleCode && vehicle.vehicleCode.trim().toLowerCase() !== vehicleCode) {
      return false;
    }
    return true;
  });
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
