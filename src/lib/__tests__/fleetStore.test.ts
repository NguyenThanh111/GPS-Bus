import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getFleetStateRoute, POST as postFleetStateRoute } from "@/app/api/fleet/state/route";
import {
  ACTIVE_PUSH_INTERVAL_MS,
  BROADCAST_FRESHNESS_WINDOW_MS,
  createFleetSyncController,
  FLEET_POLL_INTERVAL_MS,
  guardMonotonicHttpSnapshot,
  IDLE_HEARTBEAT_INTERVAL_MS,
  type BroadcastChannelLike,
} from "@/hooks/useFleetEmbedSync";
import {
  clearMemoryFleetSnapshot,
  FLEET_SNAPSHOT_REDIS_KEY,
  FLEET_SNAPSHOT_TTL_SEC,
  readFleetSnapshot,
  WRITER_LEASE_MS,
  writeFleetSnapshot,
  type FleetRedisClient,
} from "@/lib/fleetStore";
import type { FleetSnapshot, VehicleRunStatus } from "@/types/telemetry";

function makeSnapshot(options: {
  writerId?: string;
  status?: VehicleRunStatus;
  updatedAtIso?: string;
} = {}): FleetSnapshot {
  const status = options.status ?? "RUNNING";
  return {
    ...(options.writerId ? { writerId: options.writerId } : {}),
    simulatedTimeIso: "2026-12-03T00:15:00.000Z",
    timeScale: 1,
    isRushHour: true,
    dataSourceMode: "MOCK",
    routes: [
      {
        tripId: "mock-trip-td-01",
        routeCode: "TD-01",
        routeName: "Vinhomes – Suối Tiên – FPTU",
        stops: [],
      },
    ],
    vehicles: [
      {
        tripId: "mock-trip-td-01",
        vehicleCode: "01",
        routeCode: "TD-01",
        routeName: "Vinhomes – Suối Tiên – FPTU",
        lat: 10.8428,
        lng: 106.8396,
        speedKmh: status === "RUNNING" ? 40 : 0,
        fuelLevelPct: 92.5,
        currentStopOrder: 2,
        headingDeg: 180,
        nextStopName: "Ga Metro Suối Tiên",
        status,
        remainingDwellSec: status === "DWELLING" ? 4 : 0,
        progressKm: 1.2,
        totalDistanceKm: 14.6,
        manualTrafficJam: false,
        inRushHourHotspotId: null,
        lowFuelWarning: false,
        etaToNextStopSec: status === "RUNNING" ? 240 : null,
        updatedAtMs: 1_700_000_000_000,
      },
    ],
    updatedAtIso: options.updatedAtIso ?? "2026-12-03T00:15:00.000Z",
  };
}

describe("fleetStore, /api/fleet/state & useFleetEmbedSync", () => {
  beforeEach(() => {
    clearMemoryFleetSnapshot();
  });

  afterEach(() => {
    clearMemoryFleetSnapshot();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("writes & reads via Upstash Redis with EX 60 TTL and respects 60s expiry", async () => {
    const store = new Map<string, unknown>();
    const setSpy = vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
      return "OK";
    });
    const getSpy = vi.fn(async <T,>(key: string): Promise<T | null> => {
      return (store.get(key) as T | undefined) ?? null;
    });
    const fakeRedis: FleetRedisClient = { get: getSpy, set: setSpy };

    const t0 = 1_700_000_000_000;
    const writeRes = await writeFleetSnapshot(makeSnapshot({ writerId: "tab-A" }), {
      redisClient: fakeRedis,
      nowMs: t0,
    });
    expect(writeRes.ok).toBe(true);
    if (writeRes.ok) {
      expect(writeRes.storage).toBe("redis");
      expect(writeRes.degraded).toBe(false);
    }
    expect(setSpy).toHaveBeenCalledWith(
      FLEET_SNAPSHOT_REDIS_KEY,
      expect.objectContaining({ writerId: "tab-A", leaseUpdatedAtMs: t0 }),
      { ex: FLEET_SNAPSHOT_TTL_SEC },
    );

    const readFresh = await readFleetSnapshot({ redisClient: fakeRedis, nowMs: t0 + 30_000 });
    expect(readFresh.storage).toBe("redis");
    expect(readFresh.snapshot?.writerId).toBe("tab-A");

    // After 60s TTL, snapshot expires
    const readExpired = await readFleetSnapshot({
      redisClient: fakeRedis,
      nowMs: t0 + FLEET_SNAPSHOT_TTL_SEC * 1000 + 1,
    });
    expect(readExpired.snapshot).toBeNull();
  });

  it("falls back automatically to globalThis RAM on Upstash failure or >1500ms timeout without throwing", async () => {
    // 1) Immediate Upstash auth/quota error
    const failingRedis: FleetRedisClient = {
      get: vi.fn().mockRejectedValue(new Error("WRONGPASS invalid token")),
      set: vi.fn().mockRejectedValue(new Error("ERR max daily request limit exceeded")),
    };

    const t0 = 1_700_000_000_000;
    const writeRes = await writeFleetSnapshot(makeSnapshot({ writerId: "tab-fallback" }), {
      redisClient: failingRedis,
      nowMs: t0,
    });
    expect(writeRes.ok).toBe(true);
    if (writeRes.ok) {
      expect(writeRes.storage).toBe("memory");
      expect(writeRes.degraded).toBe(true);
    }

    const readRes = await readFleetSnapshot({ redisClient: failingRedis, nowMs: t0 + 1000 });
    expect(readRes.storage).toBe("memory");
    expect(readRes.degraded).toBe(true);
    expect(readRes.snapshot?.writerId).toBe("tab-fallback");

    // 2) Hanging Upstash client exceeds timeout -> cleanly falls back to RAM
    const hangingRedis: FleetRedisClient = {
      get: vi.fn(() => new Promise(() => {})),
      set: vi.fn(() => new Promise(() => {})),
    };
    const timedOutRead = await readFleetSnapshot({
      redisClient: hangingRedis,
      timeoutMs: 25,
      nowMs: t0 + 2000,
    });
    expect(timedOutRead.storage).toBe("memory");
    expect(timedOutRead.degraded).toBe(true);
    expect(timedOutRead.snapshot?.writerId).toBe("tab-fallback");

    // 3) Hanging Upstash on writeFleetSnapshot falls back in ONE timeout window without calling redis.set
    const hangingSetSpy = vi.fn(() => new Promise(() => {}));
    const hangingWriteRedis: FleetRedisClient = {
      get: vi.fn(() => new Promise(() => {})),
      set: hangingSetSpy,
    };
    const timedOutWrite = await writeFleetSnapshot(makeSnapshot({ writerId: "tab-fallback" }), {
      redisClient: hangingWriteRedis,
      timeoutMs: 25,
      nowMs: t0 + 3000,
    });
    expect(timedOutWrite.ok).toBe(true);
    if (timedOutWrite.ok) {
      expect(timedOutWrite.storage).toBe("memory");
      expect(timedOutWrite.degraded).toBe(true);
    }
    expect(hangingSetSpy).not.toHaveBeenCalled();
  });

  it("enforces 6s writerId lease arbitration: 409 conflict, renewal, expiry, idle->active upgrade, and forceTakeover", async () => {
    const t0 = 1_700_000_000_000;

    // Writer A acquires active lease
    const a1 = await writeFleetSnapshot(makeSnapshot({ writerId: "tab-A", status: "RUNNING" }), {
      redisClient: null,
      nowMs: t0,
    });
    expect(a1.ok).toBe(true);

    // Writer A renews within 6s -> allowed
    const a2 = await writeFleetSnapshot(makeSnapshot({ writerId: "tab-A", status: "RUNNING" }), {
      redisClient: null,
      nowMs: t0 + 2000,
    });
    expect(a2.ok).toBe(true);

    // Competing Writer B within 6s active window -> 409 { activeWriter: true }
    const bConflict = await writeFleetSnapshot(
      makeSnapshot({ writerId: "tab-B", status: "IDLE" }),
      { redisClient: null, nowMs: t0 + 4000 },
    );
    expect(bConflict.ok).toBe(false);
    if (!bConflict.ok) {
      expect(bConflict.status).toBe(409);
      expect(bConflict.activeWriter).toBe(true);
      expect(bConflict.currentWriterId).toBe("tab-A");
    }

    // Competing Writer B with forceTakeover: true -> succeeds immediately
    const bTakeover = await writeFleetSnapshot(
      makeSnapshot({ writerId: "tab-B", status: "IDLE" }),
      { redisClient: null, nowMs: t0 + 4500, forceTakeover: true },
    );
    expect(bTakeover.ok).toBe(true);

    // Writer B now holds an ALL-IDLE snapshot; Writer C with another ALL-IDLE snapshot is still rejected (409)
    const cIdleBlocked = await writeFleetSnapshot(
      makeSnapshot({ writerId: "tab-C", status: "IDLE" }),
      { redisClient: null, nowMs: t0 + 5000 },
    );
    expect(cIdleBlocked.ok).toBe(false);

    // Writer C upgrading the ALL-IDLE snapshot with a RUNNING snapshot -> succeeds without forceTakeover!
    const cUpgrade = await writeFleetSnapshot(
      makeSnapshot({ writerId: "tab-C", status: "RUNNING" }),
      { redisClient: null, nowMs: t0 + 5200 },
    );
    expect(cUpgrade.ok).toBe(true);

    // After 6s lease window expires, Writer D takes over cleanly without forceTakeover
    const dAfterExpiry = await writeFleetSnapshot(
      makeSnapshot({ writerId: "tab-D", status: "IDLE" }),
      { redisClient: null, nowMs: t0 + 5200 + WRITER_LEASE_MS + 10 },
    );
    expect(dAfterExpiry.ok).toBe(true);
  });

  it("serves GET/POST /api/fleet/state with Cache-Control: no-store, 400 validation, and 409 lease conflict", async () => {
    // Malformed POST -> 400 (and invalid ISO timestamps -> 400)
    const badRes = await postFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invalid: true }),
      }),
    );
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("Cache-Control")).toBe("no-store");

    const badDateRes = await postFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshot: {
            ...makeSnapshot({ writerId: "tab-bad-date" }),
            simulatedTimeIso: "not-a-date",
          },
        }),
      }),
    );
    expect(badDateRes.status).toBe(400);

    // Valid POST from tab-1 -> 200
    const okRes = await postFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot: makeSnapshot({ writerId: "tab-1", status: "RUNNING" }) }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("no-store");

    // GET returns stored snapshot with Cache-Control: no-store
    const getRes = await getFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state"),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Cache-Control")).toBe("no-store");
    const getBody = await getRes.json();
    expect(getBody.snapshot.writerId).toBe("tab-1");

    // Competing tab-2 POST -> 409 { activeWriter: true }
    const conflictRes = await postFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot: makeSnapshot({ writerId: "tab-2", status: "IDLE" }) }),
      }),
    );
    expect(conflictRes.status).toBe(409);
    const conflictBody = await conflictRes.json();
    expect(conflictBody.activeWriter).toBe(true);

    // Takeover POST -> 200
    const takeoverRes = await postFleetStateRoute(
      new NextRequest("http://localhost:3001/api/fleet/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          snapshot: makeSnapshot({ writerId: "tab-2", status: "IDLE" }),
          forceTakeover: true,
        }),
      }),
    );
    expect(takeoverRes.status).toBe(200);
  });

  it("coordinates BroadcastChannel freshness (<1500ms skip), hidden visibility pause, and 45s idle writer heartbeat", async () => {
    vi.useFakeTimers();

    // 1) Reader mode: BroadcastChannel freshness + visibilityState pause
    let now = 10_000;
    let visibility: "visible" | "hidden" = "visible";
    let readerChannel: BroadcastChannelLike | null = null;

    const readerFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ snapshot: makeSnapshot({ writerId: "http-source" }) }),
          { status: 200 },
        ),
      ),
    );

    const reader = createFleetSyncController({
      role: "reader",
      fetchImpl: readerFetch as unknown as typeof fetch,
      nowMs: () => now,
      getVisibilityState: () => visibility,
      createChannel: () => {
        readerChannel = {
          postMessage: vi.fn(),
          close: vi.fn(),
          onmessage: null,
        };
        return readerChannel;
      },
    });

    reader.start();
    // Initial immediate HTTP poll ran on mount
    await vi.advanceTimersByTimeAsync(1);
    expect(readerFetch).toHaveBeenCalledTimes(1);
    expect(reader.getState().transport).toBe("http");

    // BroadcastChannel frame arrives -> switches to broadcast and skips HTTP poll while <1500ms fresh
    now += 1000;
    readerChannel!.onmessage?.({
      data: { type: "FLEET_SNAPSHOT", snapshot: makeSnapshot({ writerId: "bc-source" }) },
    });
    expect(reader.getState().transport).toBe("broadcast");
    expect(reader.getState().snapshot?.writerId).toBe("bc-source");

    // 1000ms after broadcast (< 1500ms) -> pollNow skips HTTP
    now += 1000;
    const skippedFresh = await reader.pollNow();
    expect(skippedFresh).toBe(false);
    expect(readerFetch).toHaveBeenCalledTimes(1);

    // 1500ms after broadcast -> HTTP poll resumes cleanly
    now += BROADCAST_FRESHNESS_WINDOW_MS;
    const resumedHttp = await reader.pollNow();
    expect(resumedHttp).toBe(true);
    expect(readerFetch).toHaveBeenCalledTimes(2);

    // Hidden tab pauses scheduled 2s HTTP polls completely
    visibility = "hidden";
    now += FLEET_POLL_INTERVAL_MS * 3;
    await vi.advanceTimersByTimeAsync(FLEET_POLL_INTERVAL_MS * 3);
    expect(readerFetch).toHaveBeenCalledTimes(2);

    reader.dispose();

    // 2) Writer mode: 45s stationary heartbeat, 2s active push, 409 conflict & takeOverWriter
    let writerNow = 50_000;
    let nextStatus = 200;
    const bcPostSpy = vi.fn();
    const writerFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify(nextStatus === 409 ? { ok: false, activeWriter: true } : { ok: true }),
          { status: nextStatus },
        ),
      ),
    );

    const writer = createFleetSyncController({
      role: "writer",
      writerId: "studio-1",
      fetchImpl: writerFetch as unknown as typeof fetch,
      nowMs: () => writerNow,
      createChannel: () => ({
        postMessage: bcPostSpy,
        close: vi.fn(),
        onmessage: null,
      }),
    });
    writer.start();

    // First stationary publish pushes immediately
    await writer.publishSnapshot(makeSnapshot({ status: "IDLE" }));
    expect(writerFetch).toHaveBeenCalledTimes(1);
    expect(bcPostSpy).toHaveBeenCalledTimes(1);

    // Stationary publish after 10s (<45s) broadcasts locally but skips HTTP POST
    writerNow += 10_000;
    await writer.publishSnapshot(makeSnapshot({ status: "IDLE" }));
    expect(writerFetch).toHaveBeenCalledTimes(1);
    expect(bcPostSpy).toHaveBeenCalledTimes(2);

    // Stationary publish at 45s heartbeat pushes HTTP POST
    writerNow += IDLE_HEARTBEAT_INTERVAL_MS - 10_000;
    await writer.publishSnapshot(makeSnapshot({ status: "IDLE" }));
    expect(writerFetch).toHaveBeenCalledTimes(2);

    // Transition from IDLE -> RUNNING pushes immediately even 500ms later
    writerNow += 500;
    await writer.publishSnapshot(makeSnapshot({ status: "RUNNING" }));
    expect(writerFetch).toHaveBeenCalledTimes(3);

    // Subsequent RUNNING publish at +1000ms (<2s) skipped, at +2000ms pushed
    writerNow += 1000;
    await writer.publishSnapshot(makeSnapshot({ status: "RUNNING" }));
    expect(writerFetch).toHaveBeenCalledTimes(3);

    writerNow += ACTIVE_PUSH_INTERVAL_MS - 1000;
    nextStatus = 409;
    await writer.publishSnapshot(makeSnapshot({ status: "RUNNING" }));
    expect(writerFetch).toHaveBeenCalledTimes(4);
    expect(writer.getState().activeWriterConflict).toBe(true);

    // While in conflict, normal pushes neither hammer server NOR poison same-origin BroadcastChannel
    const bcCountAtConflict = bcPostSpy.mock.calls.length;
    writerNow += ACTIVE_PUSH_INTERVAL_MS;
    await writer.publishSnapshot(makeSnapshot({ status: "RUNNING" }));
    expect(writerFetch).toHaveBeenCalledTimes(4);
    expect(bcPostSpy).toHaveBeenCalledTimes(bcCountAtConflict);

    // Explicit takeOverWriter sends forceTakeover: true, clears conflict, and resumes BroadcastChannel
    nextStatus = 200;
    const tookOver = await writer.takeOverWriter();
    expect(tookOver).toBe(true);
    expect(writer.getState().activeWriterConflict).toBe(false);
    expect(writerFetch).toHaveBeenCalledTimes(5);
    expect(bcPostSpy).toHaveBeenCalledTimes(bcCountAtConflict + 1);
    const lastBody = JSON.parse(String(writerFetch.mock.calls[4][1]?.body)) as {
      forceTakeover: boolean;
    };
    expect(lastBody.forceTakeover).toBe(true);

    writer.dispose();
  });

  it("prevents stale HTTP polls from overwriting newer BroadcastChannel frames, aborts hung requests, and lets takeOverWriter supersede an in-flight push", async () => {
    // 1) Stale HTTP poll must NOT overwrite a newer BroadcastChannel frame
    let now = 20_000;
    let resolveSlowPoll!: (res: Response) => void;
    let readerChannel: BroadcastChannelLike | null = null;
    const slowPollFetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveSlowPoll = resolve;
        }),
    );

    const reader = createFleetSyncController({
      role: "reader",
      fetchImpl: slowPollFetch as unknown as typeof fetch,
      nowMs: () => now,
      createChannel: () => {
        readerChannel = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
        return readerChannel;
      },
    });
    reader.start();

    // While initial HTTP poll is still pending, a newer BroadcastChannel frame arrives
    now += 150;
    readerChannel!.onmessage?.({
      data: { type: "FLEET_SNAPSHOT", snapshot: makeSnapshot({ writerId: "newer-bc" }) },
    });
    expect(reader.getState().snapshot?.writerId).toBe("newer-bc");

    // Malformed BroadcastChannel payload without vehicles/routes is safely ignored
    readerChannel!.onmessage?.({
      data: { type: "FLEET_SNAPSHOT", snapshot: { bogus: true } },
    });
    expect(reader.getState().snapshot?.writerId).toBe("newer-bc");

    // Slow HTTP poll from t=20000 finally resolves -> must be discarded!
    resolveSlowPoll(
      new Response(JSON.stringify({ snapshot: makeSnapshot({ writerId: "stale-http" }) }), {
        status: 200,
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(reader.getState().snapshot?.writerId).toBe("newer-bc");
    expect(reader.getState().transport).toBe("broadcast");
    reader.dispose();

    // 2) Hung push aborts via requestTimeoutMs AND explicit takeOverWriter supersedes an in-flight regular push
    let abortedFirstPush = false;
    let pushCall = 0;
    const writerFetch = vi.fn((_url: string, init?: RequestInit) => {
      pushCall += 1;
      if (pushCall === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            abortedFirstPush = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const writer = createFleetSyncController({
      role: "writer",
      writerId: "studio-takeover",
      requestTimeoutMs: 5000,
      fetchImpl: writerFetch as unknown as typeof fetch,
      createChannel: () => null,
    });
    writer.start();

    const firstPending = writer.publishSnapshot(makeSnapshot({ status: "RUNNING" }));
    const takeoverSuccess = await writer.takeOverWriter(makeSnapshot({ status: "RUNNING" }));
    await firstPending;

    expect(abortedFirstPush).toBe(true);
    expect(takeoverSuccess).toBe(true);
    expect(writerFetch).toHaveBeenCalledTimes(2);
    writer.dispose();
  });

  it("blocks stale backward HTTP snapshots from rewinding buses while still allowing genuine Auto-Loop wraps", () => {
    const forward = makeSnapshot({ status: "RUNNING" });
    forward.vehicles[0].progressKm = 2.4;
    forward.vehicles[0].lat = 10.844;
    forward.vehicles[0].lng = 106.812;
    forward.vehicles[0].headingDeg = 90;

    // Stale Lambda response arrives 120m behind forward pose
    const staleBackward = makeSnapshot({ status: "RUNNING" });
    staleBackward.vehicles[0].progressKm = 2.28;
    staleBackward.vehicles[0].lat = 10.844;
    staleBackward.vehicles[0].lng = 106.8109;
    staleBackward.vehicles[0].headingDeg = 90;

    const guarded = guardMonotonicHttpSnapshot(forward, staleBackward);
    expect(guarded.vehicles[0].progressKm).toBe(2.4);
    expect(guarded.vehicles[0].lng).toBe(106.812);

    // Genuine Auto-Loop wrap from near-terminal (14.2/14.6 km) back to 0.0 km MUST be allowed
    const nearEnd = makeSnapshot({ status: "RUNNING" });
    nearEnd.vehicles[0].progressKm = 14.2;
    nearEnd.vehicles[0].totalDistanceKm = 14.6;

    const wrapped = makeSnapshot({ status: "RUNNING" });
    wrapped.vehicles[0].progressKm = 0.05;
    wrapped.vehicles[0].lat = 10.84;
    wrapped.vehicles[0].lng = 106.8;

    const guardedWrap = guardMonotonicHttpSnapshot(nearEnd, wrapped);
    expect(guardedWrap.vehicles[0].progressKm).toBe(0.05);
    expect(guardedWrap.vehicles[0].lat).toBe(10.84);
  });
});
