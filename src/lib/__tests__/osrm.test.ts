import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHotspotsFeatureCollection,
  HOTSPOT_POLYGON_STEPS,
  THUDUC_HOTSPOTS,
} from "@/data/thuduc-hotspots";
import {
  ALL_CANONICAL_STOPS_BY_ID,
  buildRouteKey,
  MOCK_ACTIVE_TRIPS,
  MOCK_OUTBOUND_ROUTES,
  PREBAKED_ROUTE_KEYS,
  resolveCanonicalLocationId,
  THUDUC_STOPS,
  THUDUC_STOPS_BY_ID,
} from "@/data/thuduc-stops";
import { haversineKm, indexPolyline, samplePolylineAtKm } from "@/engine/polyline";
import {
  applyGeometryStopDistances,
  buildFallbackRouteGeometry,
  clearDynamicOsrmCache,
  getCachedRouteGeometry,
  getPrebakedRouteKeys,
  resolveAlignedStopCoord,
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
    expect(resolveCanonicalLocationId("FPTU Campus (Khu Công Nghệ Cao)")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("FPTU Trống Đồng")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("Sảnh Trống Đồng")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("Đại học FPT")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("Đại học FPT TP.HCM")).toBe("LOC-FPTU");
    expect(resolveCanonicalLocationId("KTX Khu A")).toBe("LOC-KTXA");
    expect(resolveCanonicalLocationId("KTX Khu A ĐHQG HCM")).toBe("LOC-KTXA");
    expect(resolveCanonicalLocationId("Ký túc xá Khu B ĐHQG")).toBe("LOC-KTXB");
    expect(resolveCanonicalLocationId("Vinhomes")).toBe("LOC-VGP");
    expect(resolveCanonicalLocationId("Nga tu Thu Duc")).toBe("LOC-NTTD");
    expect(resolveCanonicalLocationId("Metro Suoi Tien")).toBe("LOC-MST");
    expect(resolveCanonicalLocationId("Metro Khu CNC")).toBe("LOC-MKCNC");
    expect(resolveCanonicalLocationId("Unknown Station")).toBeNull();

    // Non-finite lat/lng must not produce "NaN,..." keys
    expect(buildRouteKey([{ lat: Number.NaN, lng: 106.8, name: "Fallback Name" }])).toBe(
      "Fallback Name",
    );
    expect(buildRouteKey([{ lat: Number.POSITIVE_INFINITY, lng: 106.8 }])).toBe("UNKNOWN");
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

  it("serves all 31 pre-baked Thu Duc & F-BUS routes synchronously with zero network calls", async () => {
    expect(PREBAKED_ROUTE_KEYS).toHaveLength(31);
    expect(getPrebakedRouteKeys().sort()).toEqual([...PREBAKED_ROUTE_KEYS].sort());

    const fetchSpy = vi.fn();

    for (const routeKey of PREBAKED_ROUTE_KEYS) {
      const syncHit = getCachedRouteGeometry(routeKey);
      expect(syncHit).not.toBeNull();
      expect(syncHit?.source).toBe("osrm-cache");
      expect(syncHit?.coordinates.length).toBeGreaterThanOrEqual(50);

      const stops = routeKey.split(">").map((id) => ALL_CANONICAL_STOPS_BY_ID[id]);
      expect(stops.every(Boolean)).toBe(true);
      const resolved = await resolveRouteGeometry(stops, {
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });
      expect(resolved.source).toBe("osrm-cache");
      expect(resolved.routeKey).toBe(routeKey);
    }

    // F-BUS DB alias strings (including HCMC/Binh Duong corridors) must hit offline cache
    const aliasedRoute = await resolveRouteGeometry(
      [
        { name: "KTX Khu B", lat: 10.8822, lng: 106.7825 },
        { name: "FPTU Trống Đồng", lat: 10.8411, lng: 106.8099 },
      ],
      { fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(aliasedRoute.routeKey).toBe("LOC-KTXB>LOC-FPTU");
    expect(aliasedRoute.source).toBe("osrm-cache");

    const fb06Route = await resolveRouteGeometry(
      [
        { name: "SC VivoCity Quận 7", lat: 10.7294, lng: 106.7035 },
        { name: "Lotte Mart Quận 7", lat: 10.7408, lng: 106.7019 },
        { name: "Chân Cầu Phú Mỹ (Quận 7)", lat: 10.7469, lng: 106.7438 },
        { name: "Ngã tư MK (Xa lộ Hà Nội)", lat: 10.8286, lng: 106.7623 },
        { name: "FPTU Campus", lat: 10.8411, lng: 106.8099 },
      ],
      { fetchImpl: fetchSpy as unknown as typeof fetch },
    );
    expect(fb06Route.routeKey).toBe("LOC-VIVO>LOC-LOTTE7>LOC-CPM>LOC-MK>LOC-FPTU");
    expect(fb06Route.source).toBe("osrm-cache");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Mock inbound & outbound trips match pre-baked stop distances with 0.00m error
    for (const trip of [...MOCK_ACTIVE_TRIPS, ...MOCK_OUTBOUND_ROUTES]) {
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

  it("handles browser localStorage persistence, corrupted payloads, and QuotaExceededError safely", async () => {
    const store = new Map<string, string>();
    let throwOnSet = false;

    const fakeStorage = {
      get length() {
        return store.size;
      },
      key(index: number) {
        return Array.from(store.keys())[index] ?? null;
      },
      getItem(key: string) {
        return store.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        if (throwOnSet) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        store.set(key, value);
      },
      removeItem(key: string) {
        store.delete(key);
      },
    };

    const originalWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: fakeStorage },
      configurable: true,
      writable: true,
    });

    try {
      store.set("unrelated:key", "keep-me");
      const stops = [
        { locationId: "LS-A", lat: 10.85, lng: 106.78 },
        { locationId: "LS-B", lat: 10.86, lng: 106.79 },
      ];
      const validFetch = vi.fn().mockResolvedValue({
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

      // Persists live route to localStorage
      const first = await resolveRouteGeometry(stops, {
        fetchImpl: validFetch as unknown as typeof fetch,
      });
      expect(first.source).toBe("osrm-live");
      expect(store.has("gps-bus:osrm:v1:LS-A>LS-B")).toBe(true);

      // Clear only memory? Use clearDynamicOsrmCache and re-seed localStorage to verify read path
      const persistedPayload = store.get("gps-bus:osrm:v1:LS-A>LS-B")!;
      clearDynamicOsrmCache();
      expect(store.has("gps-bus:osrm:v1:LS-A>LS-B")).toBe(false);
      expect(store.get("unrelated:key")).toBe("keep-me");

      store.set("gps-bus:osrm:v1:LS-A>LS-B", persistedPayload);
      const fromStorage = getCachedRouteGeometry("LS-A>LS-B");
      expect(fromStorage?.source).toBe("osrm-live");
      expect(fromStorage?.coordinates).toHaveLength(3);

      // Rejects invalid JSON, null totalDistanceKm, out-of-bounds vertex index, and non-finite coords
      clearDynamicOsrmCache();
      const corruptPayloads = [
        "{not-json",
        JSON.stringify({
          routeKey: "LS-A>LS-B",
          coordinates: [
            [106.78, 10.85],
            [106.79, 10.86],
          ],
          stopVertexIndices: [0, 1],
          stopDistancesKm: [0, 1],
          totalDistanceKm: null,
          source: "osrm-live",
        }),
        JSON.stringify({
          routeKey: "LS-A>LS-B",
          coordinates: [
            [106.78, 10.85],
            [106.79, 10.86],
          ],
          stopVertexIndices: [0, 99],
          stopDistancesKm: [0, 1],
          totalDistanceKm: 1,
          source: "osrm-live",
        }),
        JSON.stringify({
          routeKey: "LS-A>LS-B",
          coordinates: [
            [null, 10.85],
            [106.79, 10.86],
          ],
          stopVertexIndices: [0, 1],
          stopDistancesKm: [0, 1],
          totalDistanceKm: 1,
          source: "osrm-live",
        }),
      ];

      for (const payload of corruptPayloads) {
        store.set("gps-bus:osrm:v1:LS-A>LS-B", payload);
        expect(getCachedRouteGeometry("LS-A>LS-B")).toBeNull();
      }

      // QuotaExceededError on write never throws or breaks route resolution
      clearDynamicOsrmCache();
      throwOnSet = true;
      const quotaRes = await resolveRouteGeometry(stops, {
        fetchImpl: validFetch as unknown as typeof fetch,
      });
      expect(quotaRes.source).toBe("osrm-live");
      expect(quotaRes.coordinates).toHaveLength(3);
    } finally {
      clearDynamicOsrmCache();
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          value: originalWindow,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  it("falls back on malformed OSRM coordinates and aligns out-and-back routes via OSRM legs", async () => {
    const malformedStops = [
      { locationId: "BAD-1", lat: 10.85, lng: 106.78 },
      { locationId: "BAD-2", lat: 10.86, lng: 106.79 },
    ];
    const malformedRes = await resolveRouteGeometry(malformedStops, {
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: "Ok",
          routes: [
            {
              geometry: {
                type: "LineString",
                coordinates: [
                  [Number.NaN, 10.85],
                  [106.79, 10.86],
                ],
              },
            },
          ],
        }),
      }) as unknown as typeof fetch,
    });
    expect(malformedRes.source).toBe("fallback");

    // Out-and-back route passing intermediate stop B twice; OSRM legs indicate B is on pass #2
    const loopStops = [
      { locationId: "LOOP-A", lat: 10.85, lng: 106.78 },
      { locationId: "LOOP-B", lat: 10.85, lng: 106.79 },
      { locationId: "LOOP-C", lat: 10.86, lng: 106.79 },
    ];
    const loopRes = await resolveRouteGeometry(loopStops, {
      fetchImpl: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: "Ok",
          waypoints: [
            { location: [106.78, 10.85] },
            { location: [106.79, 10.85] },
            { location: [106.79, 10.86] },
          ],
          routes: [
            {
              legs: [{ distance: 3280 }, { distance: 1110 }],
              geometry: {
                type: "LineString",
                coordinates: [
                  [106.78, 10.85],
                  [106.79, 10.85],
                  [106.8, 10.85],
                  [106.79, 10.85],
                  [106.79, 10.86],
                ],
              },
            },
          ],
        }),
      }) as unknown as typeof fetch,
    });
    expect(loopRes.source).toBe("osrm-live");
    expect(loopRes.stopVertexIndices).toEqual([0, 3, 4]);
    expect(loopRes.stopDistancesKm[1]).toBeGreaterThan(3.0);
  });

  it("snaps rendered stop coordinates onto the aligned road point for resolved OSRM geometries and keeps raw coords on fallback", () => {
    const trip1 = MOCK_ACTIVE_TRIPS[0];
    const geom1 = getCachedRouteGeometry(buildRouteKey(trip1.stops));
    expect(geom1).not.toBeNull();

    // Every stop on all 3 MOCK_ACTIVE_TRIPS snaps to 0.00m of its road polyline dwell point
    for (const trip of MOCK_ACTIVE_TRIPS) {
      const geom = getCachedRouteGeometry(buildRouteKey(trip.stops));
      expect(geom).not.toBeNull();
      const indexed = indexPolyline(geom!.coordinates);
      for (let i = 0; i < trip.stops.length; i += 1) {
        const stop = trip.stops[i];
        const aligned = resolveAlignedStopCoord(stop, i, geom);
        const expected = samplePolylineAtKm(indexed, geom!.stopDistancesKm[i]);
        expect(
          haversineKm(aligned.lat, aligned.lng, expected.lat, expected.lng) * 1000,
        ).toBeLessThan(0.01);
      }
    }

    // LOC-VGP (stop 0 on TD-01) visibly corrects off-street offset (> 20m) onto the road polyline
    const vgpStop = trip1.stops[0];
    const alignedVgp = resolveAlignedStopCoord(vgpStop, 0, geom1);
    expect(haversineKm(alignedVgp.lat, alignedVgp.lng, vgpStop.lat, vgpStop.lng) * 1000).toBeGreaterThan(20);

    // Fallback geometry preserves raw coordinates untouched
    const fallbackGeom = buildFallbackRouteGeometry("fallback-key", trip1.stops);
    const fallbackVgp = resolveAlignedStopCoord(vgpStop, 0, fallbackGeom);
    expect(fallbackVgp).toEqual({ lat: vgpStop.lat, lng: vgpStop.lng });

    // Pre-baked cached geometries return referentially stable objects so WeakMap polyline caches hit
    const key1 = buildRouteKey(trip1.stops);
    expect(getCachedRouteGeometry(key1)).toBe(getCachedRouteGeometry(key1));
  });
});
