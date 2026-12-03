import { Redis } from "@upstash/redis";
import type { FleetSnapshot } from "@/types/telemetry";

export const FLEET_SNAPSHOT_REDIS_KEY = "gps-bus:fleet:snapshot";
export const FLEET_SNAPSHOT_TTL_SEC = 60;
export const WRITER_LEASE_MS = 6000;
export const UPSTASH_TIMEOUT_MS = 1500;

export interface FleetRedisClient {
  get: <T>(key: string) => Promise<T | null>;
  set: (key: string, value: unknown, opts?: { ex: number }) => Promise<unknown>;
}

export interface StoredFleetRecord {
  snapshot: FleetSnapshot;
  writerId: string | null;
  leaseUpdatedAtMs: number;
}

export type FleetStorageBackend = "redis" | "memory" | "fbus-live";

export interface ReadFleetSnapshotResult {
  snapshot: FleetSnapshot | null;
  storage: FleetStorageBackend;
  degraded: boolean;
}

export type WriteFleetSnapshotResult =
  | {
      ok: true;
      status: 200;
      storage: FleetStorageBackend;
      degraded: boolean;
      persisted?: boolean;
      snapshot: FleetSnapshot;
    }
  | {
      ok: false;
      status: 409;
      activeWriter: true;
      currentWriterId: string | null;
      leaseExpiresInMs: number;
      storage: FleetStorageBackend;
    };

export interface FleetStoreOptions {
  redisClient?: FleetRedisClient | null;
  timeoutMs?: number;
  nowMs?: number;
  nodeEnv?: string;
}

export interface WriteFleetOptions extends FleetStoreOptions {
  forceTakeover?: boolean;
}

declare global {
  var __gpsBusFleetSnapshot: StoredFleetRecord | undefined;
}

let cachedRedisClient: Redis | null = null;
let cachedRedisSignature = "";

function getDefaultRedisClient(): FleetRedisClient | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";
  if (!url || !token) return null;

  const signature = `${url}|${token}`;
  if (cachedRedisClient && cachedRedisSignature === signature) {
    return cachedRedisClient;
  }

  try {
    cachedRedisClient = new Redis({ url, token });
    cachedRedisSignature = signature;
    return cachedRedisClient;
  } catch {
    return null;
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Upstash Redis timeout after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function isSnapshotAllIdle(snapshot: FleetSnapshot): boolean {
  if (!Array.isArray(snapshot.vehicles) || snapshot.vehicles.length === 0) {
    return true;
  }
  return snapshot.vehicles.every(
    (v) => v.status !== "RUNNING" && v.status !== "DWELLING",
  );
}

export function validateFleetSnapshotPayload(
  raw: unknown,
): { ok: true; snapshot: FleetSnapshot } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "FleetSnapshot phải là JSON object." };
  }

  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.simulatedTimeIso !== "string" ||
    !obj.simulatedTimeIso.trim() ||
    !Number.isFinite(Date.parse(obj.simulatedTimeIso))
  ) {
    return { ok: false, error: "Thiếu simulatedTimeIso hợp lệ." };
  }
  if (obj.timeScale !== 1 && obj.timeScale !== 5 && obj.timeScale !== 10) {
    return { ok: false, error: "Trường timeScale phải là 1, 5 hoặc 10." };
  }
  if (typeof obj.isRushHour !== "boolean") {
    return { ok: false, error: "Trường isRushHour phải là boolean." };
  }
  if (obj.dataSourceMode !== "MOCK" && obj.dataSourceMode !== "LIVE") {
    return { ok: false, error: "Trường dataSourceMode phải là MOCK hoặc LIVE." };
  }
  if (!Array.isArray(obj.routes)) {
    return { ok: false, error: "Trường routes phải là mảng." };
  }
  if (!Array.isArray(obj.vehicles)) {
    return { ok: false, error: "Trường vehicles phải là mảng." };
  }
  if (
    typeof obj.updatedAtIso !== "string" ||
    !obj.updatedAtIso.trim() ||
    !Number.isFinite(Date.parse(obj.updatedAtIso))
  ) {
    return { ok: false, error: "Thiếu updatedAtIso hợp lệ." };
  }
  if (obj.writerId !== undefined && typeof obj.writerId !== "string") {
    return { ok: false, error: "Trường writerId phải là chuỗi nếu được truyền." };
  }

  const writerId =
    typeof obj.writerId === "string" && obj.writerId.trim().length > 0
      ? obj.writerId.trim()
      : undefined;

  return {
    ok: true,
    snapshot: {
      ...(writerId ? { writerId } : {}),
      simulatedTimeIso: obj.simulatedTimeIso,
      timeScale: obj.timeScale,
      isRushHour: obj.isRushHour,
      dataSourceMode: obj.dataSourceMode,
      routes: obj.routes as FleetSnapshot["routes"],
      vehicles: obj.vehicles as FleetSnapshot["vehicles"],
      updatedAtIso: obj.updatedAtIso,
    },
  };
}

function parseStoredRecord(raw: unknown): StoredFleetRecord | null {
  let candidate: unknown = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }

  const obj = candidate as Record<string, unknown>;
  if ("snapshot" in obj && typeof obj.leaseUpdatedAtMs === "number") {
    const valid = validateFleetSnapshotPayload(obj.snapshot);
    if (!valid.ok) return null;
    return {
      snapshot: valid.snapshot,
      writerId:
        typeof obj.writerId === "string" && obj.writerId.trim().length > 0
          ? obj.writerId.trim()
          : (valid.snapshot.writerId ?? null),
      leaseUpdatedAtMs: obj.leaseUpdatedAtMs,
    };
  }

  // Backward-compatible direct FleetSnapshot record if stored without wrapper
  const direct = validateFleetSnapshotPayload(obj);
  if (!direct.ok) return null;
  const parsedUpdated = Date.parse(direct.snapshot.updatedAtIso);
  return {
    snapshot: direct.snapshot,
    writerId: direct.snapshot.writerId ?? null,
    leaseUpdatedAtMs: Number.isFinite(parsedUpdated) ? parsedUpdated : 0,
  };
}

function isRecordExpired(record: StoredFleetRecord, nowMs: number): boolean {
  return nowMs - record.leaseUpdatedAtMs >= FLEET_SNAPSHOT_TTL_SEC * 1000;
}

function readMemoryRecord(nowMs: number): StoredFleetRecord | null {
  const rec = globalThis.__gpsBusFleetSnapshot;
  if (!rec) return null;
  if (isRecordExpired(rec, nowMs)) {
    globalThis.__gpsBusFleetSnapshot = undefined;
    return null;
  }
  return rec;
}

export function clearMemoryFleetSnapshot(): void {
  globalThis.__gpsBusFleetSnapshot = undefined;
}

function isMemoryStorageAllowed(nodeEnv?: string): boolean {
  const env = (nodeEnv ?? process.env.NODE_ENV ?? "development").trim().toLowerCase();
  return env !== "production";
}

async function readCurrentRecord(
  redis: FleetRedisClient | null,
  timeoutMs: number,
  nowMs: number,
  allowMemory: boolean,
): Promise<{
  record: StoredFleetRecord | null;
  storage: FleetStorageBackend;
  degraded: boolean;
}> {
  if (redis) {
    try {
      const raw = await withTimeout(
        redis.get<unknown>(FLEET_SNAPSHOT_REDIS_KEY),
        timeoutMs,
      );
      const parsed = parseStoredRecord(raw);
      if (parsed && !isRecordExpired(parsed, nowMs)) {
        if (allowMemory) {
          globalThis.__gpsBusFleetSnapshot = parsed;
        }
        return { record: parsed, storage: "redis", degraded: false };
      }
      return { record: null, storage: "redis", degraded: false };
    } catch {
      if (!allowMemory) {
        return {
          record: null,
          storage: "fbus-live",
          degraded: true,
        };
      }
      // Local dev fallback to RAM on bad token, quota exceeded, timeout, or network outage
      return {
        record: readMemoryRecord(nowMs),
        storage: "memory",
        degraded: true,
      };
    }
  }

  if (!allowMemory) {
    // Production without Upstash Redis: never use per-Lambda RAM; callers read shared F-BUS DB state
    return {
      record: null,
      storage: "fbus-live",
      degraded: false,
    };
  }

  return {
    record: readMemoryRecord(nowMs),
    storage: "memory",
    degraded: false,
  };
}

export async function readFleetSnapshot(
  options: FleetStoreOptions = {},
): Promise<ReadFleetSnapshotResult> {
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? UPSTASH_TIMEOUT_MS;
  const allowMemory = isMemoryStorageAllowed(options.nodeEnv);
  const redis =
    options.redisClient !== undefined ? options.redisClient : getDefaultRedisClient();

  const { record, storage, degraded } = await readCurrentRecord(
    redis,
    timeoutMs,
    nowMs,
    allowMemory,
  );
  return {
    snapshot: record?.snapshot ?? null,
    storage,
    degraded,
  };
}

// ponytail: direct read-compare-write lease check without Lua scripts (sufficient for 2s demo cadence + 6s lease window)
export async function writeFleetSnapshot(
  snapshot: FleetSnapshot,
  options: WriteFleetOptions = {},
): Promise<WriteFleetSnapshotResult> {
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? UPSTASH_TIMEOUT_MS;
  const forceTakeover = options.forceTakeover === true;
  const allowMemory = isMemoryStorageAllowed(options.nodeEnv);
  const redis =
    options.redisClient !== undefined ? options.redisClient : getDefaultRedisClient();

  const incomingWriterId = snapshot.writerId?.trim() || null;
  const stampedSnapshot: FleetSnapshot = {
    ...snapshot,
    ...(incomingWriterId ? { writerId: incomingWriterId } : {}),
    updatedAtIso: new Date(nowMs).toISOString(),
  };

  if (!redis && !allowMemory) {
    // Production without Upstash Redis: never persist to ephemeral Lambda RAM
    // (live telemetry is persisted to shared F-BUS PostgreSQL via /api/fbus/ping)
    return {
      ok: true,
      status: 200,
      storage: "fbus-live",
      degraded: false,
      persisted: false,
      snapshot: stampedSnapshot,
    };
  }

  const current = await readCurrentRecord(redis, timeoutMs, nowMs, allowMemory);
  const existing = current.record;

  if (existing && !forceTakeover) {
    const leaseAgeMs = Math.max(0, nowMs - existing.leaseUpdatedAtMs);
    const leaseActive = leaseAgeMs < WRITER_LEASE_MS;
    const differentWriter =
      existing.writerId !== null && existing.writerId !== incomingWriterId;
    const upgradingAllIdleSnapshot =
      isSnapshotAllIdle(existing.snapshot) && !isSnapshotAllIdle(snapshot);

    if (leaseActive && differentWriter && !upgradingAllIdleSnapshot) {
      return {
        ok: false,
        status: 409,
        activeWriter: true,
        currentWriterId: existing.writerId,
        leaseExpiresInMs: Math.max(0, WRITER_LEASE_MS - leaseAgeMs),
        storage: current.storage,
      };
    }
  }

  const nextRecord: StoredFleetRecord = {
    snapshot: stampedSnapshot,
    writerId: incomingWriterId,
    leaseUpdatedAtMs: nowMs,
  };

  if (allowMemory) {
    // Update in-process RAM mirror in non-production environments only
    globalThis.__gpsBusFleetSnapshot = nextRecord;
  }

  if (redis) {
    // If the preceding read in this same request already degraded (timeout/auth/quota), avoid doubling latency
    if (current.degraded) {
      return {
        ok: true,
        status: 200,
        storage: allowMemory ? "memory" : "fbus-live",
        degraded: true,
        persisted: allowMemory,
        snapshot: stampedSnapshot,
      };
    }

    try {
      await withTimeout(
        redis.set(FLEET_SNAPSHOT_REDIS_KEY, nextRecord, { ex: FLEET_SNAPSHOT_TTL_SEC }),
        timeoutMs,
      );
      return {
        ok: true,
        status: 200,
        storage: "redis",
        degraded: false,
        persisted: true,
        snapshot: stampedSnapshot,
      };
    } catch {
      return {
        ok: true,
        status: 200,
        storage: allowMemory ? "memory" : "fbus-live",
        degraded: true,
        persisted: allowMemory,
        snapshot: stampedSnapshot,
      };
    }
  }

  return {
    ok: true,
    status: 200,
    storage: "memory",
    degraded: false,
    persisted: true,
    snapshot: stampedSnapshot,
  };
}
