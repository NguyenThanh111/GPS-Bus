"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FleetSnapshot, VehicleSimState } from "@/types/telemetry";

const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const MAX_STALE_REWIND_KM = 0.8;

/**
 * Prevents out-of-order / stale serverless HTTP polls from snapping buses backward and
 * replaying an already-watched road segment, while still permitting genuine Auto-Loop wraps
 * (near end-of-route -> start-of-route) and manual restarts.
 */
export function guardMonotonicHttpSnapshot(
  prevSnapshot: FleetSnapshot | null,
  incomingSnapshot: FleetSnapshot,
): FleetSnapshot {
  if (
    !prevSnapshot ||
    prevSnapshot.dataSourceMode !== incomingSnapshot.dataSourceMode ||
    prevSnapshot.vehicles.length === 0 ||
    incomingSnapshot.vehicles.length === 0
  ) {
    return incomingSnapshot;
  }

  const prevByTripId = new Map<string, VehicleSimState>();
  for (let i = 0; i < prevSnapshot.vehicles.length; i += 1) {
    const v = prevSnapshot.vehicles[i];
    prevByTripId.set(v.tripId, v);
  }

  let anyClamped = false;
  const nextVehicles = incomingSnapshot.vehicles.map((next) => {
    const prev = prevByTripId.get(next.tripId);
    if (!prev) return next;

    // Allow genuine Auto-Loop wrap (near terminal -> back to km 0) or manual reset to IDLE
    const isGenuineLoopWrap =
      next.progressKm <= 0.25 &&
      prev.totalDistanceKm > 0.5 &&
      prev.progressKm >= prev.totalDistanceKm * 0.6;
    const isManualReset = next.status === "IDLE" && prev.status !== "IDLE";
    if (isGenuineLoopWrap || isManualReset) {
      return next;
    }

    const backKm = prev.progressKm - next.progressKm;
    const dNorthM = (next.lat - prev.lat) * METERS_PER_DEG_LAT;
    const cosLat = Math.max(0.1, Math.cos(prev.lat * DEG_TO_RAD));
    const dEastM = (next.lng - prev.lng) * METERS_PER_DEG_LAT * cosLat;
    const distM = Math.hypot(dEastM, dNorthM);
    const headingRad = prev.headingDeg * DEG_TO_RAD;
    const longitudinalM =
      dEastM * Math.sin(headingRad) + dNorthM * Math.cos(headingRad);

    const progressRewound = backKm > 0.002 && backKm < MAX_STALE_REWIND_KM;
    const spatiallyRewound =
      distM > 2 && distM < MAX_STALE_REWIND_KM * 1000 && longitudinalM < -2;

    if (progressRewound || spatiallyRewound) {
      anyClamped = true;
      return {
        ...next,
        lat: prev.lat,
        lng: prev.lng,
        headingDeg: prev.headingDeg,
        progressKm: prev.progressKm,
        currentStopOrder: prev.currentStopOrder,
        nextStopName: prev.nextStopName,
        etaToNextStopSec: prev.etaToNextStopSec,
      };
    }

    return next;
  });

  if (!anyClamped) {
    return incomingSnapshot;
  }

  return {
    ...incomingSnapshot,
    vehicles: nextVehicles,
  };
}

export const FLEET_BROADCAST_CHANNEL = "gps-bus-fleet";
export const FLEET_POLL_INTERVAL_MS = 2000;
export const BROADCAST_FRESHNESS_WINDOW_MS = 1500;
export const ACTIVE_PUSH_INTERVAL_MS = 2000;
export const IDLE_HEARTBEAT_INTERVAL_MS = 45000;
export const FLEET_REQUEST_TIMEOUT_MS = 4000;

export type FleetSyncRole = "reader" | "writer";
export type FleetSyncTransport = "idle" | "broadcast" | "http";

export interface FleetSyncState {
  snapshot: FleetSnapshot | null;
  transport: FleetSyncTransport;
  activeWriterConflict: boolean;
  lastSyncedAtMs: number | null;
  writerId: string;
}

export interface PublishSnapshotOptions {
  forceTakeover?: boolean;
  immediate?: boolean;
}

export interface UseFleetEmbedSyncOptions {
  role: FleetSyncRole;
  enabled?: boolean;
  endpoint?: string;
  pollIntervalMs?: number;
  activePushIntervalMs?: number;
  idleHeartbeatIntervalMs?: number;
  broadcastFreshnessMs?: number;
  requestTimeoutMs?: number;
  disableBroadcastChannel?: boolean;
}

export interface UseFleetEmbedSyncResult extends FleetSyncState {
  publishSnapshot: (
    snapshot: FleetSnapshot,
    options?: PublishSnapshotOptions,
  ) => Promise<void>;
  takeOverWriter: (snapshot?: FleetSnapshot | null) => Promise<void>;
  pollNow: () => Promise<void>;
}

export function isFleetStationary(snapshot: FleetSnapshot): boolean {
  if (!Array.isArray(snapshot.vehicles) || snapshot.vehicles.length === 0) {
    return true;
  }
  return snapshot.vehicles.every(
    (vehicle) => vehicle.status !== "RUNNING" && vehicle.status !== "DWELLING",
  );
}

export function shouldSkipHttpPoll(params: {
  visibilityState?: string;
  nowMs: number;
  lastBroadcastAtMs: number | null;
  broadcastFreshnessMs?: number;
}): boolean {
  if (params.visibilityState === "hidden") {
    return true;
  }
  if (params.lastBroadcastAtMs === null) {
    return false;
  }
  const freshnessWindow = params.broadcastFreshnessMs ?? BROADCAST_FRESHNESS_WINDOW_MS;
  return params.nowMs - params.lastBroadcastAtMs < freshnessWindow;
}

export function shouldPushSnapshotToServer(params: {
  nowMs: number;
  lastPushAtMs: number | null;
  lastPushWasStationary: boolean | null;
  isStationary: boolean;
  activeWriterConflict: boolean;
  forceTakeover?: boolean;
  immediate?: boolean;
  activePushIntervalMs?: number;
  idleHeartbeatIntervalMs?: number;
}): boolean {
  if (params.forceTakeover) return true;
  if (params.activeWriterConflict) return false;
  if (params.immediate || params.lastPushAtMs === null) return true;

  // Push immediately whenever fleet transitions between stationary and active
  if (
    params.lastPushWasStationary !== null &&
    params.lastPushWasStationary !== params.isStationary
  ) {
    return true;
  }

  const minIntervalMs = params.isStationary
    ? (params.idleHeartbeatIntervalMs ?? IDLE_HEARTBEAT_INTERVAL_MS)
    : (params.activePushIntervalMs ?? ACTIVE_PUSH_INTERVAL_MS);

  return params.nowMs - params.lastPushAtMs >= minIntervalMs;
}

function generateWriterId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `studio-${crypto.randomUUID()}`;
  }
  return `studio-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isBroadcastFleetMessage(
  data: unknown,
): data is { type: "FLEET_SNAPSHOT"; snapshot: FleetSnapshot } {
  if (!data || typeof data !== "object") return false;
  const candidate = data as { type?: unknown; snapshot?: unknown };
  if (
    candidate.type !== "FLEET_SNAPSHOT" ||
    !candidate.snapshot ||
    typeof candidate.snapshot !== "object"
  ) {
    return false;
  }
  const snap = candidate.snapshot as Partial<FleetSnapshot>;
  return Array.isArray(snap.vehicles) && Array.isArray(snap.routes);
}

export interface FleetSyncControllerOptions {
  role: FleetSyncRole;
  writerId?: string;
  endpoint?: string;
  pollIntervalMs?: number;
  activePushIntervalMs?: number;
  idleHeartbeatIntervalMs?: number;
  broadcastFreshnessMs?: number;
  requestTimeoutMs?: number;
  disableBroadcastChannel?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  getVisibilityState?: () => string;
  createChannel?: (name: string) => BroadcastChannelLike | null;
  onStateChange?: (state: FleetSyncState) => void;
}

export interface BroadcastChannelLike {
  postMessage: (message: unknown) => void;
  close: () => void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface FleetSyncController {
  start: () => void;
  dispose: () => void;
  pollNow: () => Promise<boolean>;
  publishSnapshot: (
    snapshot: FleetSnapshot,
    options?: PublishSnapshotOptions,
  ) => Promise<boolean>;
  takeOverWriter: (snapshot?: FleetSnapshot | null) => Promise<boolean>;
  getState: () => FleetSyncState;
}

function defaultCreateChannel(name: string): BroadcastChannelLike | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    const native = new BroadcastChannel(name);
    let currentHandler: ((event: { data: unknown }) => void) | null = null;
    return {
      postMessage: (message) => native.postMessage(message),
      close: () => native.close(),
      get onmessage() {
        return currentHandler;
      },
      set onmessage(handler: ((event: { data: unknown }) => void) | null) {
        currentHandler = handler;
        native.onmessage = handler ? (event) => handler({ data: event.data }) : null;
      },
    };
  } catch {
    return null;
  }
}

// ponytail: framework-free controller backs both useFleetEmbedSync hook and Node Vitest unit tests
export function createFleetSyncController(
  options: FleetSyncControllerOptions,
): FleetSyncController {
  const endpoint = options.endpoint ?? "/api/fleet/state";
  const pollIntervalMs = options.pollIntervalMs ?? FLEET_POLL_INTERVAL_MS;
  const activePushIntervalMs = options.activePushIntervalMs ?? ACTIVE_PUSH_INTERVAL_MS;
  const idleHeartbeatIntervalMs =
    options.idleHeartbeatIntervalMs ?? IDLE_HEARTBEAT_INTERVAL_MS;
  const broadcastFreshnessMs =
    options.broadcastFreshnessMs ?? BROADCAST_FRESHNESS_WINDOW_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? FLEET_REQUEST_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const nowMs = options.nowMs ?? (() => Date.now());
  const getVisibilityState =
    options.getVisibilityState ??
    (() => (typeof document !== "undefined" ? document.visibilityState : "visible"));
  const createChannel = options.createChannel ?? defaultCreateChannel;

  let state: FleetSyncState = {
    snapshot: null,
    transport: "idle",
    activeWriterConflict: false,
    lastSyncedAtMs: null,
    writerId: options.writerId ?? generateWriterId(),
  };

  let channel: BroadcastChannelLike | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let lastBroadcastAtMs: number | null = null;
  let lastPushAtMs: number | null = null;
  let lastPushWasStationary: boolean | null = null;
  let pollInFlight = false;
  let pushInFlight = false;
  let pushSeq = 0;
  let pollController: AbortController | null = null;
  let pushController: AbortController | null = null;
  let disposed = false;

  const updateState = (patch: Partial<FleetSyncState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    options.onStateChange?.(state);
  };

  const broadcastSnapshot = (taggedSnapshot: FleetSnapshot) => {
    if (!channel) return;
    try {
      channel.postMessage({
        type: "FLEET_SNAPSHOT",
        snapshot: taggedSnapshot,
      });
    } catch {
      // Ignore cross-origin / closed channel errors
    }
  };

  const pollNow = async (): Promise<boolean> => {
    if (disposed || options.role !== "reader" || pollInFlight) return false;

    const pollStartedAtMs = nowMs();
    if (
      shouldSkipHttpPoll({
        visibilityState: getVisibilityState(),
        nowMs: pollStartedAtMs,
        lastBroadcastAtMs,
        broadcastFreshnessMs,
      })
    ) {
      return false;
    }

    pollInFlight = true;
    const controller = new AbortController();
    pollController = controller;
    const timeoutId = setTimeout(() => {
      controller.abort(new DOMException("Fleet poll timeout", "TimeoutError"));
    }, requestTimeoutMs);

    try {
      const response = await fetchImpl(endpoint, {
        method: "GET",
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok || disposed) return false;

      const body = (await response.json()) as { snapshot?: FleetSnapshot | null };
      if (disposed) return false;
      // Never let a slower in-flight HTTP response overwrite a newer BroadcastChannel frame
      if (lastBroadcastAtMs !== null && lastBroadcastAtMs >= pollStartedAtMs) {
        return false;
      }

      if (body.snapshot) {
        const monotonicSnapshot = guardMonotonicHttpSnapshot(state.snapshot, body.snapshot);
        updateState({
          snapshot: monotonicSnapshot,
          transport: "http",
          lastSyncedAtMs: nowMs(),
        });
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
      if (pollController === controller) {
        pollController = null;
      }
      pollInFlight = false;
    }
  };

  const publishSnapshot = async (
    snapshot: FleetSnapshot,
    publishOptions: PublishSnapshotOptions = {},
  ): Promise<boolean> => {
    if (disposed || options.role !== "writer") return false;

    const taggedSnapshot: FleetSnapshot = {
      ...snapshot,
      writerId: state.writerId,
    };

    const currentNowMs = nowMs();
    const isForceTakeover = publishOptions.forceTakeover === true;
    updateState({ snapshot: taggedSnapshot });

    // Only emit on same-origin BroadcastChannel when we are NOT a conflicted passive tab
    if (!state.activeWriterConflict) {
      broadcastSnapshot(taggedSnapshot);
    }

    const stationary = isFleetStationary(taggedSnapshot);
    const shouldPush = shouldPushSnapshotToServer({
      nowMs: currentNowMs,
      lastPushAtMs,
      lastPushWasStationary,
      isStationary: stationary,
      activeWriterConflict: state.activeWriterConflict,
      forceTakeover: isForceTakeover,
      immediate: publishOptions.immediate,
      activePushIntervalMs,
      idleHeartbeatIntervalMs,
    });

    if (!shouldPush) {
      return false;
    }

    if (pushInFlight) {
      if (!isForceTakeover) {
        return false;
      }
      // Supersede any pending non-takeover push so explicit operator takeover is never dropped
      try {
        pushController?.abort();
      } catch {
        // Ignore abort errors
      }
    }

    const myPushSeq = (pushSeq += 1);
    pushInFlight = true;
    const controller = new AbortController();
    pushController = controller;
    const timeoutId = setTimeout(() => {
      controller.abort(new DOMException("Fleet push timeout", "TimeoutError"));
    }, requestTimeoutMs);

    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshot: taggedSnapshot,
          forceTakeover: isForceTakeover,
        }),
        signal: controller.signal,
        cache: "no-store",
      });

      if (disposed || pushSeq !== myPushSeq) return false;

      if (response.status === 409) {
        updateState({ activeWriterConflict: true });
        return false;
      }

      if (response.ok) {
        const hadConflict = state.activeWriterConflict;
        lastPushAtMs = nowMs();
        lastPushWasStationary = stationary;
        updateState({
          activeWriterConflict: false,
          transport: "http",
          lastSyncedAtMs: lastPushAtMs,
        });
        if (hadConflict) {
          broadcastSnapshot(taggedSnapshot);
        }
        return true;
      }

      return false;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
      if (pushController === controller) {
        pushController = null;
      }
      if (pushSeq === myPushSeq) {
        pushInFlight = false;
      }
    }
  };

  const takeOverWriter = async (
    snapshot?: FleetSnapshot | null,
  ): Promise<boolean> => {
    const targetSnapshot = snapshot ?? state.snapshot;
    if (!targetSnapshot) return false;
    return publishSnapshot(targetSnapshot, { forceTakeover: true, immediate: true });
  };

  const handleVisibilityChange = () => {
    if (options.role === "reader" && getVisibilityState() === "visible") {
      void pollNow();
    }
  };

  const start = () => {
    if (disposed) return;

    channel = options.disableBroadcastChannel ? null : createChannel(FLEET_BROADCAST_CHANNEL);
    if (channel && options.role === "reader") {
      channel.onmessage = (event) => {
        if (disposed || !isBroadcastFleetMessage(event.data)) return;
        const receivedAt = nowMs();
        lastBroadcastAtMs = receivedAt;
        updateState({
          snapshot: event.data.snapshot,
          transport: "broadcast",
          lastSyncedAtMs: receivedAt,
        });
      };
    }

    if (options.role === "reader") {
      void pollNow();
      pollTimer = setInterval(() => {
        void pollNow();
      }, pollIntervalMs);

      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", handleVisibilityChange);
      }
    }
  };

  const dispose = () => {
    disposed = true;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    try {
      pollController?.abort();
    } catch {
      // Ignore abort errors
    }
    pollController = null;
    try {
      pushController?.abort();
    } catch {
      // Ignore abort errors
    }
    pushController = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (channel) {
      try {
        channel.onmessage = null;
        channel.close();
      } catch {
        // Ignore close errors
      }
      channel = null;
    }
  };

  return {
    start,
    dispose,
    pollNow,
    publishSnapshot,
    takeOverWriter,
    getState: () => state,
  };
}

export function useFleetEmbedSync(
  options: UseFleetEmbedSyncOptions,
): UseFleetEmbedSyncResult {
  const {
    role,
    enabled = true,
    endpoint,
    pollIntervalMs,
    activePushIntervalMs,
    idleHeartbeatIntervalMs,
    broadcastFreshnessMs,
    requestTimeoutMs,
    disableBroadcastChannel = false,
  } = options;

  const [writerId] = useState<string>(() => generateWriterId());
  const controllerRef = useRef<FleetSyncController | null>(null);

  const [state, setState] = useState<FleetSyncState>(() => ({
    snapshot: null,
    transport: "idle",
    activeWriterConflict: false,
    lastSyncedAtMs: null,
    writerId,
  }));

  useEffect(() => {
    if (!enabled) return;

    const controller = createFleetSyncController({
      role,
      writerId,
      endpoint,
      pollIntervalMs,
      activePushIntervalMs,
      idleHeartbeatIntervalMs,
      broadcastFreshnessMs,
      requestTimeoutMs,
      disableBroadcastChannel,
      onStateChange: (nextState) => setState(nextState),
    });

    controllerRef.current = controller;
    controller.start();

    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [
    role,
    enabled,
    writerId,
    endpoint,
    pollIntervalMs,
    activePushIntervalMs,
    idleHeartbeatIntervalMs,
    broadcastFreshnessMs,
    requestTimeoutMs,
    disableBroadcastChannel,
  ]);

  const publishSnapshot = useCallback(
    async (snapshot: FleetSnapshot, publishOptions?: PublishSnapshotOptions) => {
      await controllerRef.current?.publishSnapshot(snapshot, publishOptions);
    },
    [],
  );

  const takeOverWriter = useCallback(async (snapshot?: FleetSnapshot | null) => {
    await controllerRef.current?.takeOverWriter(snapshot);
  }, []);

  const pollNow = useCallback(async () => {
    await controllerRef.current?.pollNow();
  }, []);

  return {
    ...state,
    publishSnapshot,
    takeOverWriter,
    pollNow,
  };
}
