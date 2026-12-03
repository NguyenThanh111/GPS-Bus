import { isThuDucRoute } from "@/lib/routePlanner";
import type { TelemetryPingLogEntry } from "@/types/simulator";
import type { VehicleSimState } from "@/types/telemetry";

export type StudioFleetFilter = "ALL" | "THU_DUC" | "RUNNING";

export interface StudioFleetCounts {
  total: number;
  running: number;
  thuDuc: number;
  outOfFuel: number;
}

export interface TelemetryLogSummary {
  total: number;
  okCount: number;
  errorCount: number;
  slowCount: number;
  avgLatencyMs: number | null;
}

export function isVehicleRunning(vehicle: Pick<VehicleSimState, "status">): boolean {
  return vehicle.status === "RUNNING" || vehicle.status === "DWELLING";
}

function matchesThuDucVehicle(
  vehicle: Pick<VehicleSimState, "tripId" | "routeCode">,
  thuDucTripIds?: ReadonlySet<string>,
): boolean {
  if (thuDucTripIds) {
    return thuDucTripIds.has(vehicle.tripId);
  }
  return isThuDucRoute({ routeCode: vehicle.routeCode, stops: [] });
}

export function filterStudioVehicles(
  vehicles: readonly VehicleSimState[],
  filter: StudioFleetFilter,
  thuDucTripIds?: ReadonlySet<string>,
): VehicleSimState[] {
  switch (filter) {
    case "RUNNING":
      return vehicles.filter((vehicle) => isVehicleRunning(vehicle));
    case "THU_DUC":
      return vehicles.filter((vehicle) => matchesThuDucVehicle(vehicle, thuDucTripIds));
    case "ALL":
    default:
      return [...vehicles];
  }
}

export function computeStudioFleetCounts(
  vehicles: readonly VehicleSimState[],
  thuDucTripIds?: ReadonlySet<string>,
): StudioFleetCounts {
  let running = 0;
  let thuDuc = 0;
  let outOfFuel = 0;

  for (const vehicle of vehicles) {
    if (isVehicleRunning(vehicle)) running += 1;
    if (matchesThuDucVehicle(vehicle, thuDucTripIds)) thuDuc += 1;
    if (vehicle.fuelLevelPct <= 0) outOfFuel += 1;
  }

  return {
    total: vehicles.length,
    running,
    thuDuc,
    outOfFuel,
  };
}

export function shouldSyncAccordionToSelectedTrip(params: {
  selectedTripId: string | null;
  lastSyncedSelectedTripId: string | null;
  availableVehicles: readonly Pick<VehicleSimState, "tripId">[];
}): boolean {
  if (!params.selectedTripId) return false;
  if (params.selectedTripId === params.lastSyncedSelectedTripId) return false;
  return params.availableVehicles.some((vehicle) => vehicle.tripId === params.selectedTripId);
}

export function resolveExpandedVehicleTripId(
  vehicles: readonly Pick<VehicleSimState, "tripId">[],
  currentExpandedTripId: string | null,
  options: {
    userCollapsed?: boolean;
    preferredTripId?: string | null;
  } = {},
): string | null {
  if (vehicles.length === 0) return null;

  const availableIds = new Set(vehicles.map((vehicle) => vehicle.tripId));

  if (options.preferredTripId && availableIds.has(options.preferredTripId)) {
    return options.preferredTripId;
  }

  if (currentExpandedTripId && availableIds.has(currentExpandedTripId)) {
    return currentExpandedTripId;
  }

  if (options.userCollapsed) {
    return null;
  }

  return vehicles[0]?.tripId ?? null;
}

export function summarizeTelemetryLogs(
  logs: readonly TelemetryPingLogEntry[],
): TelemetryLogSummary {
  if (logs.length === 0) {
    return {
      total: 0,
      okCount: 0,
      errorCount: 0,
      slowCount: 0,
      avgLatencyMs: null,
    };
  }

  let okCount = 0;
  let errorCount = 0;
  let slowCount = 0;
  let latencySum = 0;

  for (const entry of logs) {
    if (entry.ok) {
      okCount += 1;
    } else {
      errorCount += 1;
    }
    if (entry.latencyMs >= 3000) {
      slowCount += 1;
    }
    latencySum += Math.max(0, entry.latencyMs);
  }

  return {
    total: logs.length,
    okCount,
    errorCount,
    slowCount,
    avgLatencyMs: Math.round(latencySum / logs.length),
  };
}

export function shouldAutoOpenApiConfig(params: {
  pausedByAuthBreaker: boolean;
  liveError: string | null;
  fbusBaseUrl: string;
  telemetryKey: string;
}): boolean {
  return (
    params.pausedByAuthBreaker ||
    Boolean(params.liveError && params.liveError.trim().length > 0) ||
    params.fbusBaseUrl.trim().length > 0 ||
    params.telemetryKey.trim().length > 0
  );
}
