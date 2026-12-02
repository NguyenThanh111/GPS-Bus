import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_CIRCUIT_BREAKER_THRESHOLD,
  PING_CADENCE_MS,
  PingScheduler,
} from "@/engine/pingScheduler";
import type { TelemetryPingPayload } from "@/types/telemetry";

function makePing(tripId: string, vehicleCode = "01"): TelemetryPingPayload {
  return {
    tripId,
    vehicleCode,
    lat: 10.8411,
    lng: 106.8099,
    speedKmh: 36.0,
    fuelLevelPct: 85.0,
    currentStopOrder: 2,
    headingDeg: 180,
  };
}

describe("PingScheduler resilience", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("enforces fixed 2s real-time cadence regardless of simulation timeScale", async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const scheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetchMock as unknown as typeof fetch,
      getPayloads: () => [makePing("trip-1", "01")],
    });

    scheduler.start();

    // Advance 6.5s real time -> exactly 3 ping dispatches (2s, 4s, 6s)
    await vi.advanceTimersByTimeAsync(PING_CADENCE_MS * 3 + 500);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    scheduler.dispose();
  });

  it("enforces per-trip inFlight lock with zero retry pile-up while allowing other trips to proceed", async () => {
    let resolveSlowA!: (res: Response) => void;
    const slowPromiseA = new Promise<Response>((resolve) => {
      resolveSlowA = resolve;
    });

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as TelemetryPingPayload;
      if (parsed.tripId === "trip-A") {
        return slowPromiseA;
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const scheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Tick 1: starts trip-A (hangs >2s) and trip-B (resolves immediately on microtask)
    const tick1 = scheduler.dispatchBatch([makePing("trip-A", "01"), makePing("trip-B", "02")]);
    await Promise.resolve();
    await Promise.resolve();

    // Tick 2 while trip-A is STILL in-flight and trip-B already settled: trip-A skipped, trip-B dispatches normally
    const tick2Results = await scheduler.dispatchBatch([
      makePing("trip-A", "01"),
      makePing("trip-B", "02"),
    ]);

    expect(tick2Results[0]).toEqual({
      tripId: "trip-A",
      skipped: true,
      reason: "in-flight",
    });
    expect(tick2Results[1].skipped).toBe(false);
    // Total fetch calls: 1 for trip-A + 2 for trip-B = 3 (ZERO pile-up for trip-A!)
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Release slow trip-A request
    resolveSlowA(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await tick1;

    // Tick 3: trip-A lock is now released and dispatches cleanly
    const tick3 = await scheduler.dispatchSinglePing(makePing("trip-A", "01"));
    expect(tick3.skipped).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("auto-pauses after 5 consecutive 401/403 responses and resumes after credential update", async () => {
    let returnUnauthorized = true;
    const fetchMock = vi.fn().mockImplementation(() => {
      if (returnUnauthorized) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Invalid key" }), { status: 401 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    const scheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 4 consecutive 401/403 failures -> still active
    for (let i = 0; i < AUTH_CIRCUIT_BREAKER_THRESHOLD - 1; i += 1) {
      await scheduler.dispatchSinglePing(makePing("trip-auth"));
      expect(scheduler.getStatus().pausedByAuthBreaker).toBe(false);
    }

    // 5th consecutive failure -> circuit breaker trips
    await scheduler.dispatchSinglePing(makePing("trip-auth"));
    expect(scheduler.getStatus().pausedByAuthBreaker).toBe(true);
    expect(scheduler.getStatus().consecutiveAuthFailures).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // Subsequent pings are blocked without calling fetch
    const blocked = await scheduler.dispatchSinglePing(makePing("trip-auth"));
    expect(blocked).toEqual({
      tripId: "trip-auth",
      skipped: true,
      reason: "auth-paused",
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // Updating credentials resets breaker and resumes pings cleanly
    returnUnauthorized = false;
    scheduler.updateCredentials({ telemetryKey: "fixed-telemetry-key" });
    expect(scheduler.getStatus().pausedByAuthBreaker).toBe(false);
    expect(scheduler.getStatus().consecutiveAuthFailures).toBe(0);

    const recovered = await scheduler.dispatchSinglePing(makePing("trip-auth"));
    expect(recovered.skipped).toBe(false);
    expect(recovered.entry?.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // Verify 500 server errors do NOT trip the 401/403 auth circuit breaker
    const fetch500 = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Server error" }), { status: 500 }),
    );
    const serverErrScheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetch500 as unknown as typeof fetch,
    });
    for (let i = 0; i < 6; i += 1) {
      await serverErrScheduler.dispatchSinglePing(makePing("trip-500"));
    }
    expect(serverErrScheduler.getStatus().pausedByAuthBreaker).toBe(false);
    expect(serverErrScheduler.getStatus().consecutiveAuthFailures).toBe(0);
  });

  it("discards stale in-flight /ping and /active-trips responses via modeEpoch on Mock <-> Live switches", async () => {
    let resolveStalePing!: (res: Response) => void;
    let resolveStaleTrips!: (res: Response) => void;

    const fetchMock = vi.fn((url: string) => {
      if (url.includes("active-trips")) {
        return new Promise<Response>((resolve) => {
          resolveStaleTrips = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveStalePing = resolve;
      });
    });

    const syncedCalls: unknown[] = [];
    const loggedEntries: unknown[] = [];

    const scheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetchMock as unknown as typeof fetch,
      onTripsSynced: (payload) => syncedCalls.push(payload),
      onLog: (entry) => loggedEntries.push(entry),
    });

    const pendingPing = scheduler.dispatchSinglePing(makePing("trip-stale"));
    const pendingTrips = scheduler.refreshActiveTrips();

    // Operator hot-switches LIVE -> MOCK while both requests are still in-flight
    const newEpoch = scheduler.setMode("MOCK");
    expect(newEpoch).toBe(1);

    // Stale responses now arrive late (including a 401 that must NOT mutate state)
    resolveStalePing(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    resolveStaleTrips(
      new Response(
        JSON.stringify({
          trips: [{ tripId: "stale-live-trip" }],
          allTrips: [{ tripId: "stale-live-trip" }],
          fetchedAtIso: "2026-12-03T00:00:00Z",
        }),
        { status: 200 },
      ),
    );

    const pingResult = await pendingPing;
    const tripsResult = await pendingTrips;

    expect(pingResult).toEqual({
      tripId: "trip-stale",
      skipped: true,
      reason: "stale-epoch",
    });
    expect(tripsResult.discardedAsStale).toBe(true);
    expect(syncedCalls).toHaveLength(0);
    expect(loggedEntries).toHaveLength(0);
    expect(scheduler.getStatus().consecutiveAuthFailures).toBe(0);
  });

  it("preserves active fleet when background active-trips refresh fails (5xx or timeout)", async () => {
    const syncedHistory: number[] = [];
    const syncErrors: Array<{ error: string; status: number | null }> = [];
    let callCount = 0;

    const fetchMock = vi.fn().mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              trips: [{ tripId: "live-trip-1", vehicleCode: "01" }],
              allTrips: [{ tripId: "live-trip-1", vehicleCode: "01" }],
              fetchedAtIso: "2026-12-03T00:00:00Z",
            }),
            { status: 200 },
          ),
        );
      }
      if (callCount === 2) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Backend 503" }), { status: 503 }),
        );
      }
      return Promise.reject(new DOMException("Timed out", "TimeoutError"));
    });

    const scheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: fetchMock as unknown as typeof fetch,
      onTripsSynced: (payload) => syncedHistory.push(payload.trips.length),
      onSyncError: (error, status) => syncErrors.push({ error, status }),
    });

    // Initial sync populates fleet
    const first = await scheduler.refreshActiveTrips();
    expect(first.ok).toBe(true);
    expect(scheduler.getLastKnownTrips()?.trips).toHaveLength(1);
    expect(syncedHistory).toEqual([1]);

    // 503 failure -> preserves fleet, does NOT invoke onTripsSynced([])
    const second = await scheduler.refreshActiveTrips();
    expect(second.ok).toBe(false);
    expect(second.preservedFleet).toBe(true);
    expect(scheduler.getLastKnownTrips()?.trips).toHaveLength(1);
    expect(syncedHistory).toEqual([1]);

    // Timeout failure -> preserves fleet
    const third = await scheduler.refreshActiveTrips();
    expect(third.ok).toBe(false);
    expect(third.preservedFleet).toBe(true);
    expect(scheduler.getLastKnownTrips()?.trips).toHaveLength(1);
    expect(syncedHistory).toEqual([1]);
    expect(syncErrors).toHaveLength(2);
  });
});
