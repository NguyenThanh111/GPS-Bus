export type TimeScale = 1 | 5 | 10;

export type DataSourceMode = "MOCK" | "LIVE";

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
