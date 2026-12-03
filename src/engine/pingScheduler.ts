import type {
  DataSourceMode,
  TelemetryPingLogEntry,
} from "@/types/simulator";
import type {
  ActiveTrip,
  FleetVehicleCatalogItem,
  TelemetryPingPayload,
} from "@/types/telemetry";

export const PING_CADENCE_MS = 2000;
export const ACTIVE_TRIPS_REFRESH_MS = 30000;
export const CLIENT_PING_TIMEOUT_MS = 7500;
export const CLIENT_ACTIVE_TRIPS_TIMEOUT_MS = 9000;
export const AUTH_CIRCUIT_BREAKER_THRESHOLD = 5;
export const MAX_TELEMETRY_LOG_ENTRIES = 20;

export interface ActiveTripsSyncPayload {
  trips: ActiveTrip[];
  allTrips: ActiveTrip[];
  vehicles?: FleetVehicleCatalogItem[];
  fetchedAtIso: string;
}

export interface PingSchedulerStatus {
  mode: DataSourceMode;
  modeEpoch: number;
  pausedByAuthBreaker: boolean;
  consecutiveAuthFailures: number;
  inFlightTripIds: string[];
  lastError: string | null;
}

export interface PingDispatchResult {
  tripId: string;
  skipped: boolean;
  reason?: "mock-mode" | "in-flight" | "auth-paused" | "stale-epoch";
  entry?: TelemetryPingLogEntry;
}

export interface ActiveTripsRefreshResult {
  ok: boolean;
  discardedAsStale?: boolean;
  preservedFleet?: boolean;
  httpStatus: number | null;
  error?: string;
  data?: ActiveTripsSyncPayload;
}

export interface PingSchedulerOptions {
  initialMode?: DataSourceMode;
  fbusBaseUrl?: string;
  telemetryKey?: string;
  pingEndpoint?: string;
  activeTripsEndpoint?: string;
  pingCadenceMs?: number;
  activeTripsRefreshMs?: number;
  pingTimeoutMs?: number;
  activeTripsTimeoutMs?: number;
  authFailureThreshold?: number;
  maxLogEntries?: number;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  getPayloads?: () => TelemetryPingPayload[];
  onLog?: (entry: TelemetryPingLogEntry, logs: readonly TelemetryPingLogEntry[]) => void;
  onStatusChange?: (status: PingSchedulerStatus) => void;
  onTripsSynced?: (payload: ActiveTripsSyncPayload) => void;
  onSyncError?: (error: string, httpStatus: number | null) => void;
}

function isAuthFailureStatus(status: number | null): boolean {
  return status === 401 || status === 403;
}

// ponytail: single stateful scheduler handles 2s ping cadence, 30s active-trips sync, inFlight locks, circuit breaker, and modeEpoch
export class PingScheduler {
  private readonly pingEndpoint: string;
  private readonly activeTripsEndpoint: string;
  private readonly pingCadenceMs: number;
  private readonly activeTripsRefreshMs: number;
  private readonly pingTimeoutMs: number;
  private readonly activeTripsTimeoutMs: number;
  private readonly authFailureThreshold: number;
  private readonly maxLogEntries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private readonly getPayloads?: () => TelemetryPingPayload[];
  private readonly onLog?: (
    entry: TelemetryPingLogEntry,
    logs: readonly TelemetryPingLogEntry[],
  ) => void;
  private readonly onStatusChange?: (status: PingSchedulerStatus) => void;
  private readonly onTripsSynced?: (payload: ActiveTripsSyncPayload) => void;
  private readonly onSyncError?: (error: string, httpStatus: number | null) => void;

  private mode: DataSourceMode;
  private modeEpoch = 0;
  private fbusBaseUrl: string;
  private telemetryKey: string;
  private consecutiveAuthFailures = 0;
  private pausedByAuthBreaker = false;
  private lastError: string | null = null;

  private readonly inFlightByTrip = new Map<string, number>();
  private readonly pingControllers = new Map<string, AbortController>();
  private activeTripsInFlight = false;
  private activeTripsController: AbortController | null = null;
  private requestSeq = 0;
  private logSeq = 0;
  private logs: TelemetryPingLogEntry[] = [];
  private lastKnownTrips: ActiveTripsSyncPayload | null = null;

  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: PingSchedulerOptions = {}) {
    this.mode = options.initialMode ?? "MOCK";
    this.fbusBaseUrl = options.fbusBaseUrl?.trim() ?? "";
    this.telemetryKey = options.telemetryKey?.trim() ?? "";
    this.pingEndpoint = options.pingEndpoint ?? "/api/fbus/ping";
    this.activeTripsEndpoint = options.activeTripsEndpoint ?? "/api/fbus/active-trips";
    this.pingCadenceMs = options.pingCadenceMs ?? PING_CADENCE_MS;
    this.activeTripsRefreshMs = options.activeTripsRefreshMs ?? ACTIVE_TRIPS_REFRESH_MS;
    this.pingTimeoutMs = options.pingTimeoutMs ?? CLIENT_PING_TIMEOUT_MS;
    this.activeTripsTimeoutMs = options.activeTripsTimeoutMs ?? CLIENT_ACTIVE_TRIPS_TIMEOUT_MS;
    this.authFailureThreshold =
      options.authFailureThreshold ?? AUTH_CIRCUIT_BREAKER_THRESHOLD;
    this.maxLogEntries = options.maxLogEntries ?? MAX_TELEMETRY_LOG_ENTRIES;
    this.fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.getPayloads = options.getPayloads;
    this.onLog = options.onLog;
    this.onStatusChange = options.onStatusChange;
    this.onTripsSynced = options.onTripsSynced;
    this.onSyncError = options.onSyncError;
  }

  public getMode(): DataSourceMode {
    return this.mode;
  }

  public getModeEpoch(): number {
    return this.modeEpoch;
  }

  public getLogs(): readonly TelemetryPingLogEntry[] {
    return this.logs;
  }

  public getLastKnownTrips(): ActiveTripsSyncPayload | null {
    return this.lastKnownTrips;
  }

  public getStatus(): PingSchedulerStatus {
    return {
      mode: this.mode,
      modeEpoch: this.modeEpoch,
      pausedByAuthBreaker: this.pausedByAuthBreaker,
      consecutiveAuthFailures: this.consecutiveAuthFailures,
      inFlightTripIds: Array.from(this.inFlightByTrip.keys()),
      lastError: this.lastError,
    };
  }

  public setMode(nextMode: DataSourceMode): number {
    if (this.mode === nextMode) return this.modeEpoch;
    this.mode = nextMode;
    this.modeEpoch += 1;
    this.abortAllInFlight();
    this.inFlightByTrip.clear();
    this.activeTripsInFlight = false;
    this.lastError = null;
    if (nextMode === "MOCK") {
      this.consecutiveAuthFailures = 0;
      this.pausedByAuthBreaker = false;
    }
    this.emitStatus();
    return this.modeEpoch;
  }

  public updateCredentials(credentials: {
    fbusBaseUrl?: string;
    telemetryKey?: string;
  }): void {
    if (credentials.fbusBaseUrl !== undefined) {
      this.fbusBaseUrl = credentials.fbusBaseUrl.trim();
    }
    if (credentials.telemetryKey !== undefined) {
      this.telemetryKey = credentials.telemetryKey.trim();
    }
    // Invalidate & abort requests dispatched under previous credentials so late 401s cannot poison the new session
    this.modeEpoch += 1;
    this.abortAllInFlight();
    this.inFlightByTrip.clear();
    this.activeTripsInFlight = false;
    this.resetAuthCircuitBreaker();
  }

  public resetAuthCircuitBreaker(): void {
    this.consecutiveAuthFailures = 0;
    this.pausedByAuthBreaker = false;
    this.lastError = null;
    this.emitStatus();
  }

  // Starts fixed 2s real-time ping loop (completely decoupled from simulation timeScale)
  public start(): void {
    if (this.pingTimer === null && this.getPayloads) {
      this.pingTimer = setInterval(() => {
        if (this.mode !== "LIVE" || this.pausedByAuthBreaker) return;
        const payloads = this.getPayloads?.() ?? [];
        if (payloads.length > 0) {
          void this.dispatchBatch(payloads);
        }
      }, this.pingCadenceMs);
    }

    if (this.refreshTimer === null) {
      this.refreshTimer = setInterval(() => {
        if (this.mode === "LIVE" && !this.pausedByAuthBreaker) {
          void this.refreshActiveTrips();
        }
      }, this.activeTripsRefreshMs);
    }
  }

  public stop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  public dispose(): void {
    this.stop();
    this.modeEpoch += 1;
    this.abortAllInFlight();
    this.inFlightByTrip.clear();
    this.activeTripsInFlight = false;
  }

  public async dispatchBatch(
    payloads: readonly TelemetryPingPayload[],
  ): Promise<PingDispatchResult[]> {
    if (this.mode !== "LIVE") {
      return payloads.map((p) => ({
        tripId: p.tripId,
        skipped: true,
        reason: "mock-mode",
      }));
    }

    if (this.pausedByAuthBreaker) {
      return payloads.map((p) => ({
        tripId: p.tripId,
        skipped: true,
        reason: "auth-paused",
      }));
    }

    return Promise.all(payloads.map((payload) => this.dispatchSinglePing(payload)));
  }

  public async dispatchSinglePing(
    payload: TelemetryPingPayload,
  ): Promise<PingDispatchResult> {
    if (this.mode !== "LIVE") {
      return { tripId: payload.tripId, skipped: true, reason: "mock-mode" };
    }

    if (this.pausedByAuthBreaker) {
      return { tripId: payload.tripId, skipped: true, reason: "auth-paused" };
    }

    // Per-trip inFlight lock: never queue or pile up retries while previous ping is still pending
    if (this.inFlightByTrip.has(payload.tripId)) {
      return { tripId: payload.tripId, skipped: true, reason: "in-flight" };
    }

    const epoch = this.modeEpoch;
    const reqId = (this.requestSeq += 1);
    const controller = new AbortController();
    this.inFlightByTrip.set(payload.tripId, reqId);
    this.pingControllers.set(payload.tripId, controller);
    const startedAtMs = this.nowMs();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Ping timeout", "TimeoutError"));
    }, this.pingTimeoutMs);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.fbusBaseUrl) {
      headers["X-Fbus-Base-Url"] = this.fbusBaseUrl;
    }
    if (this.telemetryKey) {
      headers["X-Telemetry-Key"] = this.telemetryKey;
    }

    let httpStatus: number | null = null;
    let ok = false;
    let errorMessage: string | undefined;

    try {
      const response = await this.fetchImpl(this.pingEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
        cache: "no-store",
      });

      httpStatus = response.status;
      ok = response.ok;

      // Always drain body and surface BFF upstreamStatus (e.g. 204 No Content) when available
      const rawText = await response.text().catch(() => "");
      if (rawText.trim().length > 0) {
        try {
          const parsed = JSON.parse(rawText) as { error?: unknown; upstreamStatus?: unknown };
          if (typeof parsed.upstreamStatus === "number") {
            httpStatus = parsed.upstreamStatus;
          }
          if (!ok && typeof parsed.error === "string" && parsed.error.trim().length > 0) {
            errorMessage = parsed.error;
          }
        } catch {
          // Keep generic HTTP status/error below
        }
      }
      if (!ok) {
        errorMessage ??= `HTTP ${httpStatus}`;
      }
    } catch (error) {
      ok = false;
      httpStatus = null;
      const isTimeout =
        timedOut ||
        (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
      errorMessage = isTimeout ? "Timeout (>3s)" : "Lỗi kết nối mạng";
    } finally {
      clearTimeout(timeoutId);
      if (this.inFlightByTrip.get(payload.tripId) === reqId) {
        this.inFlightByTrip.delete(payload.tripId);
      }
      if (this.pingControllers.get(payload.tripId) === controller) {
        this.pingControllers.delete(payload.tripId);
      }
    }

    // Discard late responses after a Mock <-> Live switch
    if (epoch !== this.modeEpoch) {
      return { tripId: payload.tripId, skipped: true, reason: "stale-epoch" };
    }

    const finishedAtMs = this.nowMs();
    const latencyMs = Math.max(0, finishedAtMs - startedAtMs);

    if (ok) {
      this.consecutiveAuthFailures = 0;
      this.lastError = null;
    } else if (isAuthFailureStatus(httpStatus)) {
      this.consecutiveAuthFailures += 1;
      this.lastError =
        errorMessage ?? `Lỗi xác thực HTTP ${httpStatus} (kiểm tra X-Telemetry-Key).`;
      if (this.consecutiveAuthFailures >= this.authFailureThreshold) {
        this.pausedByAuthBreaker = true;
      }
    } else {
      this.lastError = errorMessage ?? "Bắn ping thất bại.";
    }

    const entry: TelemetryPingLogEntry = {
      id: `ping-${(this.logSeq += 1)}`,
      timestampIso: new Date(finishedAtMs).toISOString(),
      tripId: payload.tripId,
      vehicleCode: payload.vehicleCode,
      httpStatus,
      latencyMs,
      ok,
      ...(errorMessage ? { error: errorMessage } : {}),
    };

    this.logs = [entry, ...this.logs].slice(0, this.maxLogEntries);
    this.onLog?.(entry, this.logs);
    this.emitStatus();

    return { tripId: payload.tripId, skipped: false, entry };
  }

  public async refreshActiveTrips(): Promise<ActiveTripsRefreshResult> {
    if (this.mode !== "LIVE") {
      return { ok: false, discardedAsStale: true, httpStatus: null };
    }

    if (this.activeTripsInFlight) {
      return {
        ok: false,
        preservedFleet: true,
        httpStatus: null,
        error: "Đang đồng bộ danh sách chuyến.",
      };
    }

    const epoch = this.modeEpoch;
    const controller = new AbortController();
    this.activeTripsInFlight = true;
    this.activeTripsController = controller;
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("Active trips timeout", "TimeoutError"));
    }, this.activeTripsTimeoutMs);

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (this.fbusBaseUrl) {
      headers["X-Fbus-Base-Url"] = this.fbusBaseUrl;
    }
    if (this.telemetryKey) {
      headers["X-Telemetry-Key"] = this.telemetryKey;
    }

    try {
      const response = await this.fetchImpl(this.activeTripsEndpoint, {
        method: "GET",
        headers,
        signal: controller.signal,
        cache: "no-store",
      });

      const httpStatus = response.status;
      const rawText = await response.text().catch(() => "");

      if (epoch !== this.modeEpoch) {
        return { ok: false, discardedAsStale: true, httpStatus };
      }

      if (!response.ok) {
        let errorMessage = `Lỗi đồng bộ active-trips (HTTP ${httpStatus}).`;
        if (rawText.trim().length > 0) {
          try {
            const parsedErr = JSON.parse(rawText) as { error?: unknown };
            if (typeof parsedErr.error === "string" && parsedErr.error.trim()) {
              errorMessage = parsedErr.error;
            }
          } catch {
            // Keep default message
          }
        }

        if (isAuthFailureStatus(httpStatus)) {
          this.consecutiveAuthFailures += 1;
          if (this.consecutiveAuthFailures >= this.authFailureThreshold) {
            this.pausedByAuthBreaker = true;
          }
        }
        this.lastError = errorMessage;
        this.onSyncError?.(errorMessage, httpStatus);
        this.emitStatus();

        // Preserve active fleet on 401/403/5xx failure (never wipe running fleet)
        return {
          ok: false,
          preservedFleet: true,
          httpStatus,
          error: errorMessage,
        };
      }

      const rawParsed: unknown = JSON.parse(rawText);
      const parsed =
        rawParsed && typeof rawParsed === "object" && !Array.isArray(rawParsed)
          ? (rawParsed as Partial<ActiveTripsSyncPayload>)
          : null;
      if (!parsed || !Array.isArray(parsed.trips)) {
        const errorMessage = "Dữ liệu active-trips không hợp lệ (giữ nguyên đoàn xe hiện tại).";
        this.lastError = errorMessage;
        this.onSyncError?.(errorMessage, httpStatus);
        this.emitStatus();
        return {
          ok: false,
          preservedFleet: true,
          httpStatus,
          error: errorMessage,
        };
      }

      const trips = parsed.trips;
      const allTrips = Array.isArray(parsed.allTrips) ? parsed.allTrips : trips;
      const vehicles = Array.isArray(parsed.vehicles) ? parsed.vehicles : [];
      const fetchedAtIso =
        typeof parsed.fetchedAtIso === "string"
          ? parsed.fetchedAtIso
          : new Date(this.nowMs()).toISOString();

      const synced: ActiveTripsSyncPayload = { trips, allTrips, vehicles, fetchedAtIso };
      this.lastKnownTrips = synced;
      this.consecutiveAuthFailures = 0;
      this.pausedByAuthBreaker = false;
      this.lastError = null;
      this.onTripsSynced?.(synced);
      this.emitStatus();

      return { ok: true, httpStatus, data: synced };
    } catch (error) {
      if (epoch !== this.modeEpoch) {
        return { ok: false, discardedAsStale: true, httpStatus: null };
      }

      const isTimeout =
        timedOut ||
        (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"));
      const errorMessage = isTimeout
        ? "Hết thời gian chờ khi tải active-trips (giữ nguyên đoàn xe hiện tại)."
        : "Mất kết nối tới F-BUS active-trips (giữ nguyên đoàn xe hiện tại).";
      this.lastError = errorMessage;
      this.onSyncError?.(errorMessage, null);
      this.emitStatus();

      return {
        ok: false,
        preservedFleet: true,
        httpStatus: null,
        error: errorMessage,
      };
    } finally {
      clearTimeout(timeoutId);
      if (this.activeTripsController === controller) {
        this.activeTripsController = null;
      }
      if (epoch === this.modeEpoch) {
        this.activeTripsInFlight = false;
      }
    }
  }

  private abortAllInFlight(): void {
    for (const controller of this.pingControllers.values()) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors
      }
    }
    this.pingControllers.clear();
    if (this.activeTripsController) {
      try {
        this.activeTripsController.abort();
      } catch {
        // Ignore abort errors
      }
      this.activeTripsController = null;
    }
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }
}
