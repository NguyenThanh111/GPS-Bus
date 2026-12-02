import { describe, expect, it } from "vitest";
import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import { buildRouteKey, MOCK_ACTIVE_TRIPS } from "@/data/thuduc-stops";
import { haversineKm, indexPolyline } from "@/engine/polyline";
import { getCachedRouteGeometry } from "@/lib/osrm";
import {
  buildCongestedRouteFeatures,
  computeHotspotKmIntervals,
  mergeKmIntervals,
  slicePolylineSegment,
  VEHICLE_JAM_AHEAD_KM,
  VEHICLE_JAM_BEHIND_KM,
  type CongestedRouteInput,
} from "@/lib/routeCongestion";
import type { TrafficHotspot, VehicleRunStatus, VehicleSimState } from "@/types/telemetry";
import type { LngLatTuple } from "@/types/transit";

function createTestVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  return {
    tripId: "mock-trip-td-01",
    routeCode: "TD-01",
    routeName: "Vinhomes Grand Park – Suối Tiên – FPTU",
    vehicleCode: "01",
    lat: 10.8428,
    lng: 106.8396,
    speedKmh: 38,
    fuelLevelPct: 90,
    currentStopOrder: 1,
    headingDeg: 0,
    nextStopName: "Ga Metro Suối Tiên",
    status: "RUNNING",
    remainingDwellSec: 0,
    progressKm: 2.0,
    totalDistanceKm: 10.0,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 180,
    updatedAtMs: 1_700_000_000_000,
    ...overrides,
  };
}

function loadMockRoutes(): CongestedRouteInput[] {
  return MOCK_ACTIVE_TRIPS.map((trip) => {
    const geom = getCachedRouteGeometry(buildRouteKey(trip.stops));
    if (!geom) {
      throw new Error(`Missing prebaked geometry for ${trip.routeCode}`);
    }
    return {
      tripId: trip.tripId,
      coordinates: geom.coordinates,
    };
  });
}

describe("routeCongestion", () => {
  describe("slicePolylineSegment", () => {
    it("preserves exact interior curve vertices without chord-cutting", () => {
      // L-shaped road: East ~1.1km then North ~1.1km (sharp 90-degree corner at vertex 1)
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.81, 10.85],
        [106.81, 10.86],
      ];
      const indexed = indexPolyline(coords);
      const cornerKm = indexed.cumKm[1];

      const sliced = slicePolylineSegment(indexed, cornerKm * 0.5, cornerKm + 0.5);
      expect(sliced.length).toBe(3);

      // Start point lies midway along first leg (lat = 10.85, lng ~ 106.805)
      expect(sliced[0][1]).toBeCloseTo(10.85, 6);
      expect(sliced[0][0]).toBeCloseTo(106.805, 5);

      // Exact corner vertex is preserved verbatim
      expect(sliced[1]).toEqual([106.81, 10.85]);

      // End point lies along second leg (lng = 106.81, lat > 10.85)
      expect(sliced[2][0]).toBeCloseTo(106.81, 6);
      expect(sliced[2][1]).toBeGreaterThan(10.854);
    });

    it("clamps out-of-range km bounds and avoids duplicate vertices when landing on exact vertices", () => {
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.805, 10.85],
        [106.81, 10.85],
      ];
      const indexed = indexPolyline(coords);

      const full = slicePolylineSegment(indexed, -5, indexed.totalDistanceKm + 10);
      expect(full).toEqual(coords);

      const exactSub = slicePolylineSegment(indexed, indexed.cumKm[1], indexed.cumKm[2]);
      expect(exactSub).toEqual([coords[1], coords[2]]);
    });

    it("returns empty array for sub-5m slices, inverted ranges, or invalid inputs", () => {
      const indexed = indexPolyline([
        [106.8, 10.85],
        [106.81, 10.85],
      ]);

      expect(slicePolylineSegment(indexed, 0.2, 0.204)).toEqual([]);
      expect(slicePolylineSegment(indexed, 0.5, 0.2)).toEqual([]);
      expect(slicePolylineSegment(indexed, Number.NaN, 0.5)).toEqual([]);
      expect(slicePolylineSegment(indexed, 0.1, Number.POSITIVE_INFINITY)).toEqual([]);
      expect(slicePolylineSegment(indexPolyline([[106.8, 10.85]]), 0, 1)).toEqual([]);
    });
  });

  describe("mergeKmIntervals", () => {
    it("sorts, merges overlapping intervals, and fuses gaps <= 0.02 km", () => {
      const merged = mergeKmIntervals([
        { startKm: 3.0, endKm: 3.5 },
        { startKm: 1.0, endKm: 1.4 },
        { startKm: 1.42, endKm: 1.8 }, // exact 0.02km gap -> merges
        { startKm: 1.2, endKm: 1.5 }, // overlapping -> merges
        { startKm: 1.85, endKm: 2.1 }, // 0.05km gap -> stays separate
        { startKm: 4.0, endKm: 4.0 }, // zero-length -> dropped
        { startKm: 5.0, endKm: 4.5 }, // inverted -> dropped
        { startKm: Number.NaN, endKm: 2.0 }, // invalid -> dropped
      ]);

      expect(merged).toEqual([
        { startKm: 1.0, endKm: 1.8 },
        { startKm: 1.85, endKm: 2.1 },
        { startKm: 3.0, endKm: 3.5 },
      ]);
    });

    it("returns empty array when no valid intervals exist", () => {
      expect(mergeKmIntervals([])).toEqual([]);
      expect(mergeKmIntervals([{ startKm: 2, endKm: 1 }])).toEqual([]);
    });
  });

  describe("computeHotspotKmIntervals", () => {
    it("detects rush-hour hotspot intersections on real TD-01, TD-02, TD-03 polylines and memoizes via WeakMap", () => {
      const routes = loadMockRoutes();
      expect(routes).toHaveLength(3);

      for (const route of routes) {
        const indexed = indexPolyline(route.coordinates);
        const first = computeHotspotKmIntervals(indexed, THUDUC_HOTSPOTS);
        const second = computeHotspotKmIntervals(indexed, THUDUC_HOTSPOTS);

        // Memoized WeakMap hit returns exact same array reference
        expect(second).toBe(first);
        expect(first.length).toBeGreaterThan(0);

        // Every sliced segment midpoint must lie inside at least one Thu Duc hotspot
        for (const interval of first) {
          expect(interval.endKm).toBeGreaterThan(interval.startKm);
          const sliced = slicePolylineSegment(indexed, interval.startKm, interval.endKm);
          expect(sliced.length).toBeGreaterThanOrEqual(2);
          const midPt = sliced[Math.floor(sliced.length / 2)];
          const insideAny = THUDUC_HOTSPOTS.some(
            (h) => haversineKm(midPt[1], midPt[0], h.lat, h.lng) * 1000 <= h.radiusMeters + 15,
          );
          expect(insideAny).toBe(true);
        }
      }
    });

    it("handles routes starting inside, ending inside, or completely outside hotspots", () => {
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.82, 10.85], // ~2.18 km East
      ];
      const indexed = indexPolyline(coords);

      const startHotspot: TrafficHotspot[] = [
        { id: "HS-START", name: "Start", lat: 10.85, lng: 106.8, radiusMeters: 400, congestedSpeedKmh: 8 },
      ];
      const startIntervals = computeHotspotKmIntervals(indexed, startHotspot);
      expect(startIntervals).toHaveLength(1);
      expect(startIntervals[0].startKm).toBe(0);
      expect(startIntervals[0].endKm).toBeCloseTo(0.4, 1);

      const endHotspot: TrafficHotspot[] = [
        { id: "HS-END", name: "End", lat: 10.85, lng: 106.82, radiusMeters: 400, congestedSpeedKmh: 8 },
      ];
      const endIntervals = computeHotspotKmIntervals(indexed, endHotspot);
      expect(endIntervals).toHaveLength(1);
      expect(endIntervals[0].startKm).toBeCloseTo(indexed.totalDistanceKm - 0.4, 1);
      expect(endIntervals[0].endKm).toBeCloseTo(indexed.totalDistanceKm, 6);

      const farHotspot: TrafficHotspot[] = [
        { id: "HS-FAR", name: "Far", lat: 11.0, lng: 107.0, radiusMeters: 500, congestedSpeedKmh: 8 },
      ];
      expect(computeHotspotKmIntervals(indexed, farHotspot)).toEqual([]);
      expect(computeHotspotKmIntervals(indexed, [])).toEqual([]);
    });

    it("ignores zero, negative, or non-finite hotspot radii/coordinates and freezes cached intervals", () => {
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.82, 10.85],
      ];
      const indexed = indexPolyline(coords);

      const invalidHotspots: TrafficHotspot[] = [
        { id: "HS-ZERO", name: "Zero", lat: 10.85, lng: 106.8, radiusMeters: 0, congestedSpeedKmh: 8 },
        { id: "HS-NEG", name: "Neg", lat: 10.85, lng: 106.81, radiusMeters: -100, congestedSpeedKmh: 8 },
        { id: "HS-NAN", name: "NaN", lat: Number.NaN, lng: 106.8, radiusMeters: 500, congestedSpeedKmh: 8 },
      ];
      const invalidResult = computeHotspotKmIntervals(indexed, invalidHotspots);
      expect(invalidResult).toEqual([]);
      expect(Object.isFrozen(invalidResult)).toBe(true);

      const validHotspot: TrafficHotspot[] = [
        { id: "HS-OK", name: "Ok", lat: 10.85, lng: 106.81, radiusMeters: 300, congestedSpeedKmh: 8 },
      ];
      const cached = computeHotspotKmIntervals(indexed, validHotspot);
      expect(cached).toHaveLength(1);
      expect(Object.isFrozen(cached)).toBe(true);
      expect(Object.isFrozen(cached[0])).toBe(true);
    });
  });

  describe("buildCongestedRouteFeatures", () => {
    it("emits 0 features in free-flow outside rush hour", () => {
      const routes = loadMockRoutes();
      const vehicles = [
        createTestVehicle({ tripId: "mock-trip-td-01", status: "RUNNING", speedKmh: 38 }),
        createTestVehicle({ tripId: "mock-trip-td-02", status: "IDLE", speedKmh: 0 }),
      ];

      const fc = buildCongestedRouteFeatures({
        routes,
        vehicles,
        isRushHour: false,
        selectedTripId: "mock-trip-td-01",
      });

      expect(fc.type).toBe("FeatureCollection");
      expect(fc.features).toEqual([]);
    });

    it("highlights manual Kẹt xe outside rush hour for IDLE, PAUSED, DWELLING, RUNNING and excludes COMPLETED", () => {
      const routes = loadMockRoutes();
      const td01 = routes[0];
      const td01Indexed = indexPolyline(td01.coordinates);

      const activeStatuses: VehicleRunStatus[] = ["IDLE", "PAUSED", "DWELLING", "RUNNING"];
      for (const status of activeStatuses) {
        const progressKm = status === "IDLE" ? 0 : 2.5;
        const fc = buildCongestedRouteFeatures({
          routes: [td01],
          vehicles: [
            createTestVehicle({
              tripId: td01.tripId,
              status,
              speedKmh: status === "RUNNING" ? 8 : 0,
              progressKm,
              manualTrafficJam: true,
            }),
          ],
          isRushHour: false,
          selectedTripId: td01.tripId,
        });

        expect(fc.features).toHaveLength(1);
        expect(fc.features[0].properties).toEqual({
          tripId: td01.tripId,
          isSelected: true,
        });

        const segIndexed = indexPolyline(fc.features[0].geometry.coordinates as LngLatTuple[]);
        const expectedLen =
          Math.min(td01Indexed.totalDistanceKm, progressKm + VEHICLE_JAM_AHEAD_KM) -
          Math.max(0, progressKm - VEHICLE_JAM_BEHIND_KM);
        expect(segIndexed.totalDistanceKm).toBeCloseTo(expectedLen, 2);
      }

      // COMPLETED vehicle must NOT paint a congested segment even if manualTrafficJam stayed true
      const completedFc = buildCongestedRouteFeatures({
        routes: [td01],
        vehicles: [
          createTestVehicle({
            tripId: td01.tripId,
            status: "COMPLETED",
            speedKmh: 0,
            progressKm: td01Indexed.totalDistanceKm,
            manualTrafficJam: true,
          }),
        ],
        isRushHour: false,
        selectedTripId: td01.tripId,
      });

      expect(completedFc.features).toEqual([]);
    });

    it("combines and merges rush-hour hotspots across TD-01..03 and sets isSelected correctly", () => {
      const routes = loadMockRoutes();
      const fc = buildCongestedRouteFeatures({
        routes,
        vehicles: [],
        isRushHour: true,
        hotspots: THUDUC_HOTSPOTS,
        selectedTripId: "mock-trip-td-02",
      });

      const tripIds = new Set(fc.features.map((f) => f.properties.tripId));
      expect(tripIds.has("mock-trip-td-01")).toBe(true);
      expect(tripIds.has("mock-trip-td-02")).toBe(true);
      expect(tripIds.has("mock-trip-td-03")).toBe(true);

      for (const feature of fc.features) {
        expect(feature.geometry.type).toBe("LineString");
        expect(feature.geometry.coordinates.length).toBeGreaterThanOrEqual(2);
        expect(feature.properties.isSelected).toBe(
          feature.properties.tripId === "mock-trip-td-02",
        );
      }
    });

    it("merges overlapping hotspot and vehicle jam intervals on the same route without duplicating geometry", () => {
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.83, 10.85], // ~3.28 km East
      ];
      const hotspot: TrafficHotspot[] = [
        {
          id: "HS-MID",
          name: "Mid",
          lat: 10.85,
          lng: 106.815,
          radiusMeters: 500,
          congestedSpeedKmh: 8,
        },
      ];

      const fc = buildCongestedRouteFeatures({
        routes: [{ tripId: "trip-merge", coordinates: coords }],
        vehicles: [
          createTestVehicle({
            tripId: "trip-merge",
            status: "RUNNING",
            progressKm: 1.8, // overlaps [1.14..2.14] hotspot and extends to 2.40
            manualTrafficJam: true,
          }),
        ],
        isRushHour: true,
        hotspots: hotspot,
        selectedTripId: "trip-merge",
      });

      expect(fc.features).toHaveLength(1);
      const segLen = indexPolyline(fc.features[0].geometry.coordinates as LngLatTuple[]).totalDistanceKm;
      expect(segLen).toBeGreaterThan(1.2);
    });

    it("highlights slow RUNNING vehicle (< 12 km/h) outside rush hour, but ignores out-of-fuel vehicles without manual jam", () => {
      const routes = loadMockRoutes();
      const td01 = routes[0];

      const slowFc = buildCongestedRouteFeatures({
        routes: [td01],
        vehicles: [
          createTestVehicle({
            tripId: td01.tripId,
            status: "RUNNING",
            speedKmh: 9.5,
            progressKm: 1.5,
            manualTrafficJam: false,
          }),
        ],
        isRushHour: false,
      });
      expect(slowFc.features).toHaveLength(1);

      const outOfFuelFc = buildCongestedRouteFeatures({
        routes: [td01],
        vehicles: [
          createTestVehicle({
            tripId: td01.tripId,
            status: "RUNNING",
            speedKmh: 0,
            fuelLevelPct: 0,
            progressKm: 1.5,
            manualTrafficJam: false,
          }),
        ],
        isRushHour: false,
      });
      expect(outOfFuelFc.features).toEqual([]);
    });

    it("rescales vehicle jam position when fallback straight-line polyline is shorter than vehicle OSRM totalDistanceKm", () => {
      // Fallback straight-line corridor ~3.28 km East while vehicle OSRM totalDistanceKm is 10 km
      const fallbackCoords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.83, 10.85],
      ];
      const fallbackIndexed = indexPolyline(fallbackCoords);

      // Bus is at 50% of its 10 km OSRM route -> progressKm = 5.0 (> 3.28 km fallback length!),
      // physically located midway along the corridor at lng = 106.815, lat = 10.85
      const fc = buildCongestedRouteFeatures({
        routes: [{ tripId: "trip-fallback", coordinates: fallbackCoords }],
        vehicles: [
          createTestVehicle({
            tripId: "trip-fallback",
            lat: 10.85,
            lng: 106.815,
            progressKm: 5.0,
            totalDistanceKm: 10.0,
            status: "RUNNING",
            manualTrafficJam: true,
          }),
        ],
        isRushHour: false,
        selectedTripId: "trip-fallback",
      });

      expect(fc.features).toHaveLength(1);
      const segCoords = fc.features[0].geometry.coordinates as LngLatTuple[];
      const midSegCoord = segCoords[Math.floor(segCoords.length / 2)];
      // Without rescaling, clampedProgress would pin the jam to the eastern terminal (~106.83).
      // With rescaling, the jam stays centered around the bus's midway corridor position (~106.815..106.82).
      expect(midSegCoord[0]).toBeGreaterThan(106.813);
      expect(midSegCoord[0]).toBeLessThan(106.822);
      expect(indexPolyline(segCoords).totalDistanceKm).toBeCloseTo(
        Math.min(fallbackIndexed.totalDistanceKm, fallbackIndexed.totalDistanceKm * 0.5 + VEHICLE_JAM_AHEAD_KM) -
          Math.max(0, fallbackIndexed.totalDistanceKm * 0.5 - VEHICLE_JAM_BEHIND_KM),
        2,
      );
    });

    it("handles multiple congested vehicles on the same tripId (merges nearby, keeps distant separate) and skips malformed coordinates", () => {
      const coords: LngLatTuple[] = [
        [106.8, 10.85],
        [106.85, 10.85], // ~5.46 km East
      ];

      const fc = buildCongestedRouteFeatures({
        routes: [
          { tripId: "trip-multi", coordinates: coords },
          {
            tripId: "trip-bad",
            coordinates: [
              [Number.NaN, 10.85],
              [106.81, 10.85],
            ],
          },
        ],
        vehicles: [
          createTestVehicle({ tripId: "trip-multi", progressKm: 0.5, totalDistanceKm: 5.46, manualTrafficJam: true }),
          createTestVehicle({ tripId: "trip-multi", progressKm: 0.9, totalDistanceKm: 5.46, manualTrafficJam: true }), // overlaps first
          createTestVehicle({ tripId: "trip-multi", progressKm: 4.0, totalDistanceKm: 5.46, manualTrafficJam: true }), // separate
          createTestVehicle({ tripId: "trip-bad", progressKm: 0.5, manualTrafficJam: true }),
        ],
        isRushHour: false,
      });

      expect(fc.features).toHaveLength(2);
      expect(fc.features.every((f) => f.properties.tripId === "trip-multi")).toBe(true);
    });
  });
});
