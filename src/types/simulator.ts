import type { ScheduleWindowUtc7 } from "@/engine/schedule";
import type { ActiveTrip, FleetSnapshot, TelemetryPingPayload } from "./telemetry";
import type { RouteGeometry } from "./transit";

export type TimeScale = 1 | 5 | 10;

export type DataSourceMode = "MOCK" | "LIVE";

export type RushHourPreset = "MORNING" | "EVENING";

export interface TelemetryPingLogEntry {
  id: string;
  timestampIso: string;
  tripId: string;
  vehicleCode: string;
  httpStatus: number | null;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

export interface SimulatorRuntimeConfig {
  timeScale: TimeScale;
  autoLoop: boolean;
  dataSourceMode: DataSourceMode;
  fbusBaseUrl?: string;
  telemetryKey?: string;
}

export interface WorkerTripInput {
  trip: ActiveTrip;
  geometry: RouteGeometry;
  returnGeometry?: RouteGeometry;
  scheduleWindowsUtc7?: ScheduleWindowUtc7[];
}

export type WorkerInMessage =
  | {
      type: "SYNC_ACTIVE_TRIPS";
      payload: {
        trips: WorkerTripInput[];
        dataSourceMode?: DataSourceMode;
      };
    }
  | { type: "START_ALL" }
  | { type: "PAUSE_ALL" }
  | { type: "RESTART_ALL" }
  | { type: "START_VEHICLE"; payload: { tripId: string } }
  | { type: "START_ONLY_VEHICLE"; payload: { tripId: string } }
  | { type: "START_VEHICLES"; payload: { tripIds: string[] } }
  | { type: "PAUSE_VEHICLE"; payload: { tripId: string } }
  | { type: "TOGGLE_TRAFFIC_JAM"; payload: { tripId: string; enabled?: boolean } }
  | { type: "TRIGGER_LOW_FUEL"; payload: { tripId: string } }
  | { type: "REFUEL_FULL"; payload: { tripId: string } }
  | { type: "RESTART_VEHICLE"; payload: { tripId: string } }
  | { type: "SET_TIME_SCALE"; payload: { timeScale: TimeScale } }
  | { type: "SET_AUTO_LOOP"; payload: { autoLoop: boolean } }
  | { type: "SET_AUTO_SCHEDULE"; payload: { autoSchedule: boolean } }
  | { type: "SET_DATA_SOURCE_MODE"; payload: { dataSourceMode: DataSourceMode } }
  | { type: "SET_SIMULATED_TIME"; payload: { epochMs: number } }
  | { type: "JUMP_RUSH_HOUR"; payload: { period: RushHourPreset } }
  | { type: "REQUEST_SNAPSHOT" };

export interface WorkerPingBatch {
  emittedAtIso: string;
  snapshot: FleetSnapshot;
  pings: TelemetryPingPayload[];
}

export type WorkerOutMessage =
  | {
      type: "STATE_UPDATE";
      payload: FleetSnapshot;
    }
  | {
      type: "PING_TICK";
      payload: WorkerPingBatch;
    };

