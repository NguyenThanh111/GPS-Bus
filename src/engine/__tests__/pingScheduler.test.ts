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

    // Tick 1: starts trip-A (hangs >2s) and trip-B (resolves immediately)
    const tick1 = scheduler.dispatchBatch([makePing("trip-A", "01"), makePing("trip-B", "02")]);
    // Yield a macrotask so trip-B's Response.text() body drain settles while trip-A stays in-flight
    await new Promise((resolve) => setTimeout(resolve, 0));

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

  it("aborts hung fetches via client timeout, discards stale 401 after updateCredentials, preserves fleet on malformed 200, pauses 30s refresh under auth breaker, and surfaces upstreamStatus 204", async () => {
    // 1) Client-side abort timeout releases inFlight lock on hung TCP connections
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const timeoutScheduler = new PingScheduler({
      initialMode: "LIVE",
      pingTimeoutMs: 25,
      activeTripsTimeoutMs: 25,
      fetchImpl: hangingFetch as unknown as typeof fetch,
    });

    const hungPing = await timeoutScheduler.dispatchSinglePing(makePing("trip-hung", "01"));
    expect(hungPing.skipped).toBe(false);
    expect(hungPing.entry?.ok).toBe(false);
    expect(hungPing.entry?.error).toContain("Timeout");
    expect(timeoutScheduler.getStatus().inFlightTripIds).toEqual([]);

    const hungTrips = await timeoutScheduler.refreshActiveTrips();
    expect(hungTrips.ok).toBe(false);
    expect(hungTrips.preservedFleet).toBe(true);

    // 2) updateCredentials invalidates & aborts stale in-flight 401 so it never poisons the new key
    let resolveOldPing!: (res: Response) => void;
    let oldSignalAborted = false;
    const credFetch = vi.fn((_url: string, init?: RequestInit) => {
      init?.signal?.addEventListener("abort", () => {
        oldSignalAborted = true;
      });
      return new Promise<Response>((resolve) => {
        resolveOldPing = resolve;
      });
    });

    const credScheduler = new PingScheduler({
      initialMode: "LIVE",
      telemetryKey: "old-bad-key",
      fetchImpl: credFetch as unknown as typeof fetch,
    });

    const oldPingPromise = credScheduler.dispatchSinglePing(makePing("trip-cred", "01"));
    credScheduler.updateCredentials({ telemetryKey: "fresh-valid-key" });
    expect(oldSignalAborted).toBe(true);

    resolveOldPing(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    const oldResult = await oldPingPromise;
    expect(oldResult).toEqual({
      tripId: "trip-cred",
      skipped: true,
      reason: "stale-epoch",
    });
    expect(credScheduler.getStatus().consecutiveAuthFailures).toBe(0);
    expect(credScheduler.getStatus().lastError).toBeNull();

    // 3) Malformed HTTP 200 JSON missing `trips` array preserves active fleet instead of wiping to []
    const syncedHistory: number[] = [];
    let reqIdx = 0;
    const malformedFetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("ping")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, upstreamStatus: 204, data: null }), {
            status: 200,
          }),
        );
      }
      reqIdx += 1;
      if (reqIdx === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              trips: [{ tripId: "live-1", vehicleCode: "01" }],
              allTrips: [{ tripId: "live-1", vehicleCode: "01" }],
              fetchedAtIso: "2026-12-03T00:00:00Z",
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ message: "unexpected proxy body" }), { status: 200 }),
      );
    });

    const malformedScheduler = new PingScheduler({
      initialMode: "LIVE",
      fetchImpl: malformedFetch as unknown as typeof fetch,
      onTripsSynced: (payload) => syncedHistory.push(payload.trips.length),
    });

    const initialSync = await malformedScheduler.refreshActiveTrips();
    expect(initialSync.ok).toBe(true);
    expect(syncedHistory).toEqual([1]);

    const bad200 = await malformedScheduler.refreshActiveTrips();
    expect(bad200.ok).toBe(false);
    expect(bad200.preservedFleet).toBe(true);
    expect(malformedScheduler.getLastKnownTrips()?.trips).toHaveLength(1);
    expect(syncedHistory).toEqual([1]);

    // 4) BFF upstreamStatus 204 is surfaced accurately in ping log entries
    const ok204 = await malformedScheduler.dispatchSinglePing(makePing("live-1", "01"));
    expect(ok204.entry?.ok).toBe(true);
    expect(ok204.entry?.httpStatus).toBe(204);

    // 5) Background active-trips refresh timer pauses while auth breaker is tripped
    vi.useFakeTimers();
    const auth401Fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Invalid key" }), { status: 401 }),
    );
    const breakerScheduler = new PingScheduler({
      initialMode: "LIVE",
      activeTripsRefreshMs: 5000,
      fetchImpl: auth401Fetch as unknown as typeof fetch,
    });
    for (let i = 0; i < AUTH_CIRCUIT_BREAKER_THRESHOLD; i += 1) {
      await breakerScheduler.dispatchSinglePing(makePing("trip-breaker"));
    }
    expect(breakerScheduler.getStatus().pausedByAuthBreaker).toBe(true);
    breakerScheduler.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(auth401Fetch).toHaveBeenCalledTimes(AUTH_CIRCUIT_BREAKER_THRESHOLD);
    breakerScheduler.dispose();
  });
});
