import { SimulationEngine, type SimulationEngineOptions } from "@/engine/physics";
import type { WorkerInMessage, WorkerOutMessage } from "@/types/simulator";

export const SIM_TICK_MS = 50; // 20Hz simulation loop
export const PING_INTERVAL_MS = 2000; // Fixed 2s real-time snapshot/ping cadence (decoupled from timeScale)

export interface SimWorkerRuntimeOptions extends SimulationEngineOptions {
  perfNow?: () => number;
  wallNow?: () => number;
  simTickMs?: number;
  pingIntervalMs?: number;
}

export interface SimWorkerRuntime {
  engine: SimulationEngine;
  start: () => void;
  dispose: () => void;
  handleMessage: (message: WorkerInMessage) => void;
  tickNow: () => void;
  emitPingNow: () => void;
}

export function createSimWorkerRuntime(
  postMessage: (message: WorkerOutMessage) => void,
  options: SimWorkerRuntimeOptions = {},
): SimWorkerRuntime {
  const perfNow = options.perfNow ?? (() => performance.now());
  const wallNow = options.wallNow ?? (() => Date.now());
  const simTickMs = options.simTickMs ?? SIM_TICK_MS;
  const pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;

  const engine = new SimulationEngine(options);
  let lastPerfMs = perfNow();
  let simTimer: ReturnType<typeof setInterval> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const emitStateUpdate = (nowMs: number) => {
    postMessage({
      type: "STATE_UPDATE",
      payload: engine.getSnapshot(nowMs),
    });
  };

  const tickNow = () => {
    const nowPerfMs = perfNow();
    const rawDtSec = (nowPerfMs - lastPerfMs) / 1000;
    lastPerfMs = nowPerfMs;

    const nowMs = wallNow();
    const snapshot = engine.step(rawDtSec, nowMs);
    postMessage({
      type: "STATE_UPDATE",
      payload: snapshot,
    });
  };

  const emitPingNow = () => {
    const nowMs = wallNow();
    const snapshot = engine.getSnapshot(nowMs);
    const pings = engine.getActivePingPayloads();
    postMessage({
      type: "PING_TICK",
      payload: {
        emittedAtIso: new Date(nowMs).toISOString(),
        snapshot,
        pings,
      },
    });
  };

  const handleMessage = (message: WorkerInMessage) => {
    const nowMs = wallNow();
    switch (message.type) {
      case "SYNC_ACTIVE_TRIPS":
        engine.syncActiveTrips(message.payload.trips, {
          dataSourceMode: message.payload.dataSourceMode,
          nowMs,
        });
        emitStateUpdate(nowMs);
        break;
      case "START_ALL":
        engine.startAll(nowMs);
        emitStateUpdate(nowMs);
        break;
      case "PAUSE_ALL":
        engine.pauseAll(nowMs);
        emitStateUpdate(nowMs);
        break;
      case "RESTART_ALL":
        engine.restartAll({ nowMs });
        emitStateUpdate(nowMs);
        break;
      case "START_VEHICLE":
        engine.startVehicle(message.payload.tripId, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "START_ONLY_VEHICLE":
        engine.startOnlyVehicle(message.payload.tripId, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "START_VEHICLES":
        for (const tripId of message.payload.tripIds) {
          engine.startVehicle(tripId, nowMs);
        }
        emitStateUpdate(nowMs);
        break;
      case "PAUSE_VEHICLE":
        engine.pauseVehicle(message.payload.tripId, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "TOGGLE_TRAFFIC_JAM":
        engine.toggleTrafficJam(message.payload.tripId, message.payload.enabled, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "TRIGGER_LOW_FUEL":
        engine.triggerLowFuel(message.payload.tripId, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "REFUEL_FULL":
        engine.refuelFull(message.payload.tripId, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "RESTART_VEHICLE":
        engine.restartVehicle(message.payload.tripId, { nowMs });
        emitStateUpdate(nowMs);
        break;
      case "SET_TIME_SCALE":
        engine.setTimeScale(message.payload.timeScale);
        emitStateUpdate(nowMs);
        break;
      case "SET_AUTO_LOOP":
        engine.setAutoLoop(message.payload.autoLoop);
        emitStateUpdate(nowMs);
        break;
      case "SET_AUTO_SCHEDULE":
        engine.setAutoSchedule(message.payload.autoSchedule, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "SET_DATA_SOURCE_MODE":
        engine.setDataSourceMode(message.payload.dataSourceMode);
        emitStateUpdate(nowMs);
        break;
      case "SET_SIMULATED_TIME":
        // Clock jumps only update simulatedEpochMs; never inflate lastPerfMs/dtRealSec
        engine.setSimulatedEpochMs(message.payload.epochMs, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "JUMP_RUSH_HOUR":
        engine.jumpToRushHour(message.payload.period, nowMs);
        emitStateUpdate(nowMs);
        break;
      case "REQUEST_SNAPSHOT":
        emitStateUpdate(nowMs);
        break;
    }
  };

  const start = () => {
    if (simTimer !== null) return;
    lastPerfMs = perfNow();
    simTimer = setInterval(tickNow, simTickMs);
    pingTimer = setInterval(emitPingNow, pingIntervalMs);
  };

  const dispose = () => {
    if (simTimer !== null) {
      clearInterval(simTimer);
      simTimer = null;
    }
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  return {
    engine,
    start,
    dispose,
    handleMessage,
    tickNow,
    emitPingNow,
  };
}

// ponytail: local Worker scope guard avoids adding webworker lib globally to Next.js tsconfig
interface DedicatedWorkerGlobalLike {
  postMessage: (message: WorkerOutMessage) => void;
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<WorkerInMessage>) => void,
  ) => void;
}

// ponytail: check self.document rather than window-type checks, which Next.js client DefinePlugin statically folds to false and dead-code-eliminates the worker bundle
const isDedicatedWorkerScope =
  typeof self !== "undefined" &&
  typeof (self as unknown as { document?: unknown }).document === "undefined" &&
  typeof (self as unknown as Partial<DedicatedWorkerGlobalLike>).postMessage === "function";

if (isDedicatedWorkerScope) {
  const workerSelf = self as unknown as DedicatedWorkerGlobalLike;
  const runtime = createSimWorkerRuntime((message) => workerSelf.postMessage(message), {
    enableTrafficLights: true,
    autoSchedule: true,
    realWorldMode: true,
    autoLoop: false,
    timeScale: 1,
  });
  workerSelf.addEventListener("message", (event) => {
    if (event?.data && typeof event.data === "object" && "type" in event.data) {
      runtime.handleMessage(event.data);
    }
  });
  runtime.start();
}
