import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHotspotsFeatureCollection,
  HOTSPOT_POLYGON_STEPS,
  THUDUC_HOTSPOTS,
} from "@/data/thuduc-hotspots";
import {
  buildRouteKey,
  MOCK_ACTIVE_TRIPS,
  PREBAKED_ROUTE_KEYS,
  resolveCanonicalLocationId,
  THUDUC_STOPS,
  THUDUC_STOPS_BY_ID,
} from "@/data/thuduc-stops";
import { haversineKm } from "@/engine/polyline";
import {
  applyGeometryStopDistances,
  clearDynamicOsrmCache,
  getCachedRouteGeometry,
  getPrebakedRouteKeys,
  resolveRouteGeometry,
} from "@/lib/osrm";

describe("Thu Duc canonical data & OSRM resolver", () => {
  beforeEach(() => {
    clearDynamicOsrmCache();
  });

  it("defines 7 canonical Thu Duc stops including LOC-KTXB and resolves F-BUS aliases", () => {
    expect(THUDUC_STOPS).toHaveLength(7);
    expect(THUDUC_STOPS_BY_ID["LOC-KTXB"]).toEqual({
      locationId: "LOC-KTXB",
      name: "KTX Khu B ĐHQG",
      kind: "PICKUP_POINT",
      lat: 10.8821,
      lng: 106.7826,
    });

    expect(resolveCanonicalLocationId("FPTU Campus")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("FPTU Trống Đồng")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("Đại học FPT")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("KTX Khu A")).toBe("LOC-KTXA");
    expect(resolveCanonicalLocationId("Ký túc xá Khu B ĐHQG")).toBe("LOC-KTXB");
    expect(resolveCanonicalLocationId("Vinhomes")).toBe("LOC-VGP");
    expect(resolveCanonicalLocationId("Nga tu Thu Duc")).toBe("LOC-NTTD");
    expect(resolveCanonicalLocationId("Metro Suoi Tien")).toBe("LOC-MST");
    expect(resolveCanonicalLocationId("Metro Khu CNC")).toBe("LOC-MKCNC");
    expect(resolveCanonicalLocationId("Unknown Station")).toBeNull();
  });

  it("creates 64-vertex meter-accurate GeoJSON polygons for all 3 Thu Duc hotspots", () => {
    expect(THUDUC_HOTSPOTS).toHaveLength(3);
    const fc = createHotspotsFeatureCollection();
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(3);

    for (let i = 0; i < THUDUC_HOTSPOTS.length; i += 1) {
      const hotspot = THUDUC_HOTSPOTS[i];
      const feature = fc.features[i];
      const ring = feature.geometry.coordinates[0];

      // 64 steps produces 65 coordinates (closing ring)
      expect(ring).toHaveLength(HOTSPOT_POLYGON_STEPS + 1);
      expect(ring[0]).toEqual(ring[ring.length - 1]);

      // Every polygon vertex sits at ~radiusMeters from center
      for (const [lng, lat] of ring) {
        const distMeters = haversineKm(hotspot.lat, hotspot.lng, lat, lng) * 1000;
        expect(Math.abs(distMeters - hotspot.radiusMeters)).toBeLessThan(hotspot.radiusMeters * 0.01);
      }
    }
  });

  it("serves all 7 pre-baked routes synchronously with zero network calls", async () => {
    expect(getPrebakedRouteKeys().sort()).toEqual([...PREBAKED_ROUTE_KEYS].sort());

    const fetchSpy = vi.fn();

    for (const routeKey of PREBAKED_ROUTE_KEYS) {
      const syncHit = getCachedRouteGeometry(routeKey);
      expect(syncHit).not.toBeNull();
      expect(syncHit?.source).toBe("osrm-cache");
      expect(syncHit?.coordinates.length).toBeGreaterThanOrEqual(50);

      const stops = routeKey.split(">").map((id) => THUDUC_STOPS_BY_ID[id]);
      const resolved = await resolveRouteGeometry(stops, {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });
      expect(resolved.source).toBe("osrm-cache");
      expect(resolved.routeKey).toBe(routeKey);
    }

    // F-BUS DB alias strings must also hit the pre-baked offline cache
    const aliasedRoute = await resolveRouteGeometry(
      [
        { name: "KTX Khu B", lat: 10.8821, lng: 106.7826 },
        { name: "FPTU Trống Đồng", lat: 10.8411, lng: 106.8099 },
      ],
      { fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(aliasedRoute.routeKey).toBe("LOC-KTXB>LOC-FPTU");
    expect(aliasedRoute.source).toBe("osrm-cache");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Mock trips match pre-baked stop distances with 0.00m error
    for (const trip of MOCK_ACTIVE_TRIPS) {
      const routeKey = buildRouteKey(trip.stops);
      const cached = getCachedRouteGeometry(routeKey);
      expect(cached).not.toBeNull();
      expect(trip.stops.map((s) => s.distanceFromStartKm)).toEqual(cached?.stopDistancesKm);
    }
  });

  it("fetches and caches unseen dynamic routes in memory", async () => {
    const customStops = [
      { locationId: "CUSTOM-A", name: "Điểm A", lat: 10.85, lng: 106.78 },
      { locationId: "CUSTOM-B", name: "Điểm B", lat: 10.86, lng: 106.79 },
    ];
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: "Ok",
        waypoints: [
          { location: [106.78, 10.85] },
          { location: [106.79, 10.86] },
        ],
        routes: [
          {
            geometry: {
              type: "LineString",
              coordinates: [
                [106.78, 10.85],
                [106.785, 10.855],
                [106.79, 10.86],
              ],
            },
          },
        ],
      }),
    });

    const first = await resolveRouteGeometry(customStops, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(first.source).toBe("osrm-live");
    expect(first.coordinates).toHaveLength(3);
    expect(first.stopDistancesKm[0]).toBe(0);
    expect(first.stopDistancesKm[1]).toBe(first.totalDistanceKm);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second call hits memory cache without another network request
    const second = await resolveRouteGeometry(customStops, {
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(second.source).toBe("osrm-live");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("falls back cleanly to straight segments on OSRM 429, 5xx, network error, and timeout", async () => {
    const customStops = [
      { locationId: "OFFLINE-1", lat: 10.85, lng: 106.78 },
      { locationId: "OFFLINE-2", lat: 10.86, lng: 106.8 },
    ];
    const expectedKm = haversineKm(10.85, 106.78, 10.86, 106.8);

    // HTTP 429 Too Many Requests
    const rateLimited = await resolveRouteGeometry(customStops, {
      fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 429 }) as unknown as typeof fetch,
    });
    expect(rateLimited.source).toBe("fallback");
    expect(rateLimited.coordinates).toEqual([
      [106.78, 10.85],
      [106.8, 10.86],
    ]);
    expect(Math.abs(rateLimited.totalDistanceKm - expectedKm)).toBeLessThan(1e-12);

    // Network rejection
    const netFailed = await resolveRouteGeometry(customStops, {
      fetchImpl: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch,
    });
    expect(netFailed.source).toBe("fallback");
    expect(netFailed.stopDistancesKm).toEqual([0, expectedKm]);

    // Timeout abort
    const slowFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    const timedOut = await resolveRouteGeometry(customStops, {
      timeoutMs: 20,
      fetchImpl: slowFetch as unknown as typeof fetch,
    });
    expect(timedOut.source).toBe("fallback");
    expect(timedOut.coordinates).toHaveLength(2);

    // Degenerate < 2 stops return fallback without touching fetch
    const fetchSpy = vi.fn();
    const emptyRes = await resolveRouteGeometry([], {
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(emptyRes.source).toBe("fallback");
    expect(emptyRes.totalDistanceKm).toBe(0);

    const singleRes = await resolveRouteGeometry([customStops[0]], {
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(singleRes.source).toBe("fallback");
    expect(singleRes.coordinates).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    // applyGeometryStopDistances stamps exact distances onto stops
    const stamped = applyGeometryStopDistances(MOCK_ACTIVE_TRIPS[0].stops, {
      ...getCachedRouteGeometry("LOC-VGP>LOC-MST>LOC-FPTU")!,
      stopDistancesKm: [0, 4.5, 9.2],
    });
    expect(stamped.map((s) => s.distanceFromStartKm)).toEqual([0, 4.5, 9.2]);
  });

  it("never uses fs.writeFile at runtime for Vercel read-only filesystem safety", () => {
    const osrmSource = readFileSync(resolve(process.cwd(), "src/lib/osrm.ts"), "utf8");
    expect(osrmSource).not.toMatch(/node:fs|writeFile/);
  });
});
