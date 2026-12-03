import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as getActiveTripsRoute } from "@/app/api/fbus/active-trips/route";
import { POST as postPingRoute } from "@/app/api/fbus/ping/route";
import {
  deduplicateTripsByVehicle,
  normalizeActiveTripsResponse,
  resolveFbusRequestTarget,
  validateFbusBaseUrl,
  validateTelemetryPingPayload,
} from "@/lib/fbusNormalizer";
import type { ActiveTrip } from "@/types/telemetry";

function makeTrip(overrides: Partial<ActiveTrip>): ActiveTrip {
  return {
    tripId: "trip-1",
    routeCode: "FB-01-IN",
    routeName: "Làng ĐH -> FPTU",
    vehicleCode: "01",
    avgSpeedKmh: 36,
    fuelCostPerKm: 4200,
    fuelLevelPct: 92,
    departureTime: "2026-12-03T00:00:00Z",
    stops: [
      {
        stopOrder: 1,
        locationId: "LOC-KTXA",
        name: "KTX Khu A",
        kind: "PICKUP_POINT",
        lat: 10.8783,
        lng: 106.8069,
        distanceFromStartKm: 0,
      },
      {
        stopOrder: 2,
        locationId: "LOC-FPTU",
        name: "FPTU Campus",
        kind: "CAMPUS",
        lat: 10.8411,
        lng: 106.8099,
        distanceFromStartKm: 8.9,
      },
    ],
    ...overrides,
  };
}

describe("fbusNormalizer & BFF routes", () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.FBUS_API_BASE_URL;
  const originalTelemetryKey = process.env.FBUS_TELEMETRY_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) {
      delete process.env.FBUS_API_BASE_URL;
    } else {
      process.env.FBUS_API_BASE_URL = originalBaseUrl;
    }
    if (originalTelemetryKey === undefined) {
      delete process.env.FBUS_TELEMETRY_KEY;
    } else {
      process.env.FBUS_TELEMETRY_KEY = originalTelemetryKey;
    }
    vi.restoreAllMocks();
  });

  it("enforces strict SSRF allowlist with new URL(), rejecting userinfo, non-http(s), metadata IPs, and prod localhost", () => {
    // Allowed targets
    expect(
      validateFbusBaseUrl("https://fbus-shuttle-reservation.onrender.com/", {
        nodeEnv: "production",
      }),
    ).toEqual({
      ok: true,
      baseUrl: "https://fbus-shuttle-reservation.onrender.com",
      usesDefaultBaseUrl: true,
    });

    expect(
      validateFbusBaseUrl("https://preview-fbus.vercel.app", {
        configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
        nodeEnv: "production",
      }),
    ).toEqual({
      ok: true,
      baseUrl: "https://preview-fbus.vercel.app",
      usesDefaultBaseUrl: false,
    });

    expect(
      validateFbusBaseUrl("http://localhost:8080/", {
        configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
        nodeEnv: "development",
      }),
    ).toEqual({
      ok: true,
      baseUrl: "http://localhost:8080",
      usesDefaultBaseUrl: false,
    });

    expect(
      validateFbusBaseUrl("http://127.0.0.1:8080", {
        configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
        nodeEnv: "test",
      }).ok,
    ).toBe(true);

    // Explicitly configured FBUS_API_BASE_URL is allowed even on a custom corporate domain
    expect(
      validateFbusBaseUrl("https://api.fbus.internal", {
        configuredBaseUrl: "https://api.fbus.internal/",
        nodeEnv: "production",
      }),
    ).toEqual({
      ok: true,
      baseUrl: "https://api.fbus.internal",
      usesDefaultBaseUrl: true,
    });

    // Disallowed targets
    const blocked = [
      // Localhost blocked in production when not configured
      { url: "http://localhost:8080", env: "production" },
      { url: "http://127.0.0.1:8080", env: "production" },
      // Userinfo @ smuggling
      { url: "https://user:pass@fbus.onrender.com", env: "development" },
      { url: "https://fbus.onrender.com@evil.com", env: "development" },
      // Query/hash suffix tricks
      { url: "https://evil.com?.onrender.com", env: "development" },
      { url: "https://evil.com#.vercel.app", env: "development" },
      // Non-HTTPS on hosted domains
      { url: "http://fbus.onrender.com", env: "development" },
      { url: "http://fbus.vercel.app", env: "development" },
      // Non-subdomain / lookalike suffixes & malformed labels
      { url: "https://onrender.com", env: "development" },
      { url: "https://evil-onrender.com", env: "development" },
      { url: "https://foo..onrender.com", env: "development" },
      { url: "https://localhost:8080", env: "development" },
      // Metadata & internal private IPs
      { url: "http://169.254.169.254/latest/meta-data", env: "development" },
      { url: "http://10.0.0.5:8080", env: "development" },
      { url: "http://[::1]:8080", env: "development" },
      // Non-http(s) schemes
      { url: "file:///etc/passwd", env: "development" },
      { url: "ftp://fbus.onrender.com", env: "development" },
      { url: "not-a-url", env: "development" },
    ];

    for (const item of blocked) {
      const res = validateFbusBaseUrl(item.url, {
        configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
        nodeEnv: item.env,
      });
      expect(res.ok, `Expected ${item.url} (${item.env}) to be blocked`).toBe(false);
    }
  });

  it("NEVER leaks server FBUS_TELEMETRY_KEY to custom override baseUrls", () => {
    const defaultTarget = resolveFbusRequestTarget({
      configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
      serverTelemetryKey: "prod-secret-key",
      nodeEnv: "production",
    });
    expect(defaultTarget).toEqual({
      ok: true,
      baseUrl: "https://fbus-shuttle-reservation.onrender.com",
      telemetryKey: "prod-secret-key",
      usesDefaultBaseUrl: true,
    });

    // Custom override baseUrl WITHOUT caller key -> empty key (NEVER attaches server secret!)
    const customWithoutKey = resolveFbusRequestTarget({
      overrideBaseUrl: "https://attacker-collector.onrender.com",
      configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
      serverTelemetryKey: "prod-secret-key",
      nodeEnv: "production",
    });
    expect(customWithoutKey).toEqual({
      ok: true,
      baseUrl: "https://attacker-collector.onrender.com",
      telemetryKey: "",
      usesDefaultBaseUrl: false,
    });

    // Custom override baseUrl WITH explicit caller key -> uses caller key only
    const customWithKey = resolveFbusRequestTarget({
      overrideBaseUrl: "https://staging-fbus.onrender.com",
      overrideTelemetryKey: "staging-key",
      configuredBaseUrl: "https://fbus-shuttle-reservation.onrender.com",
      serverTelemetryKey: "prod-secret-key",
      nodeEnv: "production",
    });
    expect(customWithKey).toEqual({
      ok: true,
      baseUrl: "https://staging-fbus.onrender.com",
      telemetryKey: "staging-key",
      usesDefaultBaseUrl: false,
    });
  });

  it("normalizes flexible upstream shapes ({ trips }, { data }, [...]), id ?? tripId, aliases, and raw VNĐ fuelCostPerKm", () => {
    const rawTrip = {
      id: "legacy-id-01", // Uses id instead of tripId
      routeCode: "FB-02-IN",
      routeName: "Vinhomes -> FPTU",
      vehicleCode: "04",
      avgSpeedKmh: 40,
      fuelCostPerKm: 3200, // Raw VNĐ/km must stay untouched on ActiveTrip
      fuelLevelPct: 88,
      departureTime: "2026-12-03T00:00:00Z",
      // Intentionally omits generatedAt & estimatedOffsetMins
      stops: [
        { stopOrder: 2, locationId: "uuid-fptu", name: "FPTU Campus", lat: 10.8411, lng: 106.8099 },
        { stopOrder: 1, locationId: "uuid-vgp", name: "Vinhomes Grand Park", lat: 10.8428, lng: 106.8396 },
      ],
    };

    const fromTrips = normalizeActiveTripsResponse({ trips: [rawTrip] });
    const fromData = normalizeActiveTripsResponse({ data: [rawTrip] });
    const fromNested = normalizeActiveTripsResponse({ data: { trips: [rawTrip] } });
    const fromArray = normalizeActiveTripsResponse([rawTrip]);

    for (const res of [fromTrips, fromData, fromNested, fromArray]) {
      expect(res.allTrips).toHaveLength(1);
      expect(res.trips).toHaveLength(1);
      const trip = res.trips[0];
      expect(trip.tripId).toBe("legacy-id-01");
      expect(trip.fuelCostPerKm).toBe(3200);
      // Stops sorted by stopOrder and canonicalized to LOC-* IDs
      expect(trip.stops.map((s) => s.stopOrder)).toEqual([1, 2]);
      expect(trip.stops.map((s) => s.locationId)).toEqual(["LOC-VGP", "LOC-FPTU"]);
      expect(trip.stops[1].kind).toBe("CAMPUS");
    }

    // Filters out malformed trips (<2 stops, invalid lat/lng, missing tripId)
    const malformed = normalizeActiveTripsResponse({
      trips: [
        { tripId: "", stops: [] },
        { tripId: "single-stop", stops: [{ stopOrder: 1, name: "A", lat: 10.8, lng: 106.8 }] },
        {
          tripId: "bad-coords",
          stops: [
            { stopOrder: 1, name: "A", lat: 999, lng: 106.8 },
            { stopOrder: 2, name: "B", lat: 10.8, lng: 106.8 },
          ],
        },
      ],
    });
    expect(malformed.trips).toHaveLength(0);
    expect(malformed.allTrips).toHaveLength(0);
  });

  it("deduplicates 48h schedule trips per vehicleCode closest to now, preferring FB-* over LEGACY on tie", () => {
    const nowMs = Date.parse("2026-12-03T00:00:00Z");
    const allTrips: ActiveTrip[] = [
      // Vehicle 01: LEGACY and FB-01-IN tied at exact nowMs -> FB-01-IN must win
      makeTrip({
        tripId: "v01-legacy-now",
        vehicleCode: "01",
        routeCode: "LEGACY",
        departureTime: "2026-12-03T00:00:00Z",
      }),
      makeTrip({
        tripId: "v01-fb-now",
        vehicleCode: "01",
        routeCode: "FB-01-IN",
        departureTime: "2026-12-03T00:00:00Z",
      }),
      makeTrip({
        tripId: "v01-fb-later",
        vehicleCode: "01",
        routeCode: "FB-01-OUT",
        departureTime: "2026-12-03T10:00:00Z",
      }),
      // Vehicle 02: past 20m beats future 90m (closest to now)
      makeTrip({
        tripId: "v02-past-20m",
        vehicleCode: "02",
        routeCode: "FB-02-IN",
        departureTime: "2026-12-02T23:40:00Z",
      }),
      makeTrip({
        tripId: "v02-future-90m",
        vehicleCode: "02",
        routeCode: "FB-02-OUT",
        departureTime: "2026-12-03T01:30:00Z",
      }),
      // Vehicle 10 sorted numerically after 02
      makeTrip({
        tripId: "v10-only",
        vehicleCode: "10",
        routeCode: "FB-04-IN",
        departureTime: "2026-12-03T00:30:00Z",
      }),
    ];

    const deduped = deduplicateTripsByVehicle(allTrips, nowMs);
    expect(deduped.map((t) => `${t.vehicleCode}:${t.tripId}`)).toEqual([
      "01:v01-fb-now",
      "02:v02-past-20m",
      "10:v10-only",
    ]);
  });

  it("validates all 8 TelemetryPingPayload fields while permitting 0.0 for speed, fuel, and heading", () => {
    const zeroValid = validateTelemetryPingPayload({
      tripId: "trip-zero",
      vehicleCode: "01",
      lat: 10.8411,
      lng: 106.8099,
      speedKmh: 0,
      fuelLevelPct: 0,
      currentStopOrder: 1,
      headingDeg: 0,
      extraFieldIgnored: "strip-me",
    });

    expect(zeroValid.ok).toBe(true);
    if (zeroValid.ok) {
      expect(Object.keys(zeroValid.payload).sort()).toEqual([
        "currentStopOrder",
        "fuelLevelPct",
        "headingDeg",
        "lat",
        "lng",
        "speedKmh",
        "tripId",
        "vehicleCode",
      ]);
      expect(zeroValid.payload.speedKmh).toBe(0);
      expect(zeroValid.payload.fuelLevelPct).toBe(0);
      expect(zeroValid.payload.headingDeg).toBe(0);
    }

    const invalidCases = [
      null,
      { tripId: "", vehicleCode: "01", lat: 10, lng: 106, speedKmh: 0, fuelLevelPct: 0, currentStopOrder: 1, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 95, lng: 106, speedKmh: 0, fuelLevelPct: 0, currentStopOrder: 1, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 10, lng: 106, speedKmh: -1, fuelLevelPct: 0, currentStopOrder: 1, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 10, lng: 106, speedKmh: 10, fuelLevelPct: 101, currentStopOrder: 1, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 10, lng: 106, speedKmh: 10, fuelLevelPct: 50, currentStopOrder: 0, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 10, lng: 106, speedKmh: 10, fuelLevelPct: 50, currentStopOrder: 1.5, headingDeg: 0 },
      { tripId: "t1", vehicleCode: "01", lat: 10, lng: 106, speedKmh: 10, fuelLevelPct: 50, currentStopOrder: 1, headingDeg: 360 },
      { tripId: "t1", vehicleCode: "01", lat: Number.NaN, lng: 106, speedKmh: 10, fuelLevelPct: 50, currentStopOrder: 1, headingDeg: 90 },
    ];

    for (const c of invalidCases) {
      expect(validateTelemetryPingPayload(c).ok).toBe(false);
    }
  });

  it("handles BFF Route Handlers: 204 empty ping body, SSRF 400, credential isolation, 401/403 pass-through, and 504 timeout", async () => {
    process.env.FBUS_API_BASE_URL = "https://fbus-shuttle-reservation.onrender.com";
    process.env.FBUS_TELEMETRY_KEY = "server-secret-key";

    // 1) POST /api/fbus/ping handles 204 No Content empty body cleanly
    const mockFetch204 = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = mockFetch204 as unknown as typeof fetch;

    const pingReq = new NextRequest("http://localhost:3001/api/fbus/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tripId: "trip-1",
        vehicleCode: "01",
        lat: 10.8411,
        lng: 106.8099,
        speedKmh: 0,
        fuelLevelPct: 0,
        currentStopOrder: 1,
        headingDeg: 0,
      }),
    });

    const pingRes = await postPingRoute(pingReq);
    expect(pingRes.status).toBe(200);
    expect(pingRes.headers.get("Cache-Control")).toBe("no-store");
    const pingBody = await pingRes.json();
    expect(pingBody.ok).toBe(true);
    expect(pingBody.upstreamStatus).toBe(204);
    expect(pingBody.data).toBeNull();
    // Attached server secret when calling default baseUrl
    const [, firstCallInit] = mockFetch204.mock.calls[0];
    expect((firstCallInit.headers as Record<string, string>)["X-Telemetry-Key"]).toBe(
      "server-secret-key",
    );

    // 2) Custom override baseUrl NEVER receives server FBUS_TELEMETRY_KEY
    const customPingReq = new NextRequest("http://localhost:3001/api/fbus/ping", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Fbus-Base-Url": "https://other-app.onrender.com",
      },
      body: JSON.stringify({
        tripId: "trip-1",
        vehicleCode: "01",
        lat: 10.8411,
        lng: 106.8099,
        speedKmh: 30,
        fuelLevelPct: 80,
        currentStopOrder: 2,
        headingDeg: 90,
      }),
    });
    const customPingRes = await postPingRoute(customPingReq);
    expect(customPingRes.status).toBe(200);
    const [, secondCallInit] = mockFetch204.mock.calls[1];
    expect(
      (secondCallInit.headers as Record<string, string>)["X-Telemetry-Key"],
    ).toBeUndefined();

    // 3) SSRF blocked baseUrl returns 400 without calling upstream fetch
    const ssrfReq = new NextRequest(
      "http://localhost:3001/api/fbus/active-trips?baseUrl=http://169.254.169.254",
    );
    const ssrfRes = await getActiveTripsRoute(ssrfReq);
    expect(ssrfRes.status).toBe(400);
    expect(mockFetch204).toHaveBeenCalledTimes(2);

    // 4) Upstream 401 passes through as 401
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }),
    ) as unknown as typeof fetch;
    const unauthRes = await getActiveTripsRoute(
      new NextRequest("http://localhost:3001/api/fbus/active-trips"),
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Cache-Control")).toBe("no-store");

    // 5) Timeout returns 504
    const timeoutErr = new DOMException("Timed out", "TimeoutError");
    globalThis.fetch = vi.fn().mockRejectedValue(timeoutErr) as unknown as typeof fetch;
    const timeoutRes = await postPingRoute(
      new NextRequest("http://localhost:3001/api/fbus/ping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tripId: "trip-1",
          vehicleCode: "01",
          lat: 10.8411,
          lng: 106.8099,
          speedKmh: 30,
          fuelLevelPct: 80,
          currentStopOrder: 2,
          headingDeg: 90,
        }),
      }),
    );
    expect(timeoutRes.status).toBe(504);

    // 6) Blank FBUS_API_BASE_URL="" falls back to default Render URL instead of failing 400
    process.env.FBUS_API_BASE_URL = "   ";
    const blankEnvTarget = resolveFbusRequestTarget({ nodeEnv: "production" });
    expect(blankEnvTarget.ok).toBe(true);
    if (blankEnvTarget.ok) {
      expect(blankEnvTarget.baseUrl).toBe("https://fbus-shuttle-reservation.onrender.com");
      expect(blankEnvTarget.usesDefaultBaseUrl).toBe(true);
    }

    // 7) CRLF in override telemetry key is rejected cleanly
    const crlfKeyTarget = resolveFbusRequestTarget({
      overrideTelemetryKey: "bad\r\nX-Injected: 1",
    });
    expect(crlfKeyTarget.ok).toBe(false);

    // 8) SSRF 3xx redirect bypass is blocked with redirect: "manual" on both BFF routes
    process.env.FBUS_API_BASE_URL = "https://fbus-shuttle-reservation.onrender.com";
    const redirectFetch = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      }),
    );
    globalThis.fetch = redirectFetch as unknown as typeof fetch;

    const redirectTripsRes = await getActiveTripsRoute(
      new NextRequest("http://localhost:3001/api/fbus/active-trips", {
        headers: { "X-Fbus-Base-Url": "https://evil-redirector.onrender.com" },
      }),
    );
    expect(redirectTripsRes.status).toBe(502);
    expect(redirectTripsRes.headers.get("Cache-Control")).toBe("no-store");
    expect(redirectFetch.mock.calls[0][1]?.redirect).toBe("manual");

    const redirectPingRes = await postPingRoute(
      new NextRequest("http://localhost:3001/api/fbus/ping", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Fbus-Base-Url": "https://evil-redirector.onrender.com",
        },
        body: JSON.stringify({
          tripId: "trip-1",
          vehicleCode: "01",
          lat: 10.8411,
          lng: 106.8099,
          speedKmh: 30,
          fuelLevelPct: 80,
          currentStopOrder: 1,
          headingDeg: 90,
        }),
      }),
    );
    expect(redirectPingRes.status).toBe(502);
    expect(redirectPingRes.headers.get("Cache-Control")).toBe("no-store");
    expect(redirectFetch.mock.calls[1][1]?.redirect).toBe("manual");
  });
});
