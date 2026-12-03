import { describe, expect, it } from "vitest";
import {
  ALL_CANONICAL_STOPS_BY_ID,
  buildRouteKey,
  MOCK_ACTIVE_TRIPS,
  MOCK_OUTBOUND_ROUTES,
} from "@/data/thuduc-stops";
import { getCachedRouteGeometry } from "@/lib/osrm";
import {
  buildFbusTripsUrl,
  collectPlannerStops,
  computeStopIncomingEtas,
  DEFAULT_FBUS_WEB_URL,
  filterRoutes,
  isThuDucRoute,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
  planDirectRoutes,
  type RoutePlannerRouteInput,
} from "@/lib/routePlanner";
import { setUtc7TimeOfDay } from "@/lib/timezone";
import type { VehicleSimState } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

function buildCachedGeometriesMap(
  routes: readonly RoutePlannerRouteInput[],
): Map<string, RouteGeometry> {
  const map = new Map<string, RouteGeometry>();
  for (const route of routes) {
    const key = buildRouteKey(route.stops);
    const geom = getCachedRouteGeometry(key);
    if (geom) {
      map.set(route.tripId, geom);
      map.set(key, geom);
    }
  }
  return map;
}

function makeVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  const trip = MOCK_ACTIVE_TRIPS[0];
  return {
    tripId: trip.tripId,
    routeCode: trip.routeCode,
    routeName: trip.routeName,
    vehicleCode: trip.vehicleCode,
    lat: trip.stops[0].lat,
    lng: trip.stops[0].lng,
    speedKmh: 40,
    fuelLevelPct: 85,
    currentStopOrder: 2,
    headingDeg: 270,
    nextStopName: trip.stops[1].name,
    status: "RUNNING",
    remainingDwellSec: 0,
    progressKm: 1.0,
    totalDistanceKm: trip.stops[trip.stops.length - 1].distanceFromStartKm,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 240,
    updatedAtMs: 0,
    ...overrides,
  };
}

const BASE_DAY_UTC_MS = Date.UTC(2026, 11, 3, 0, 0, 0);
const OFF_PEAK_EPOCH_MS = setUtc7TimeOfDay(BASE_DAY_UTC_MS, 10, 0, 0);
const RUSH_HOUR_EPOCH_MS = setUtc7TimeOfDay(BASE_DAY_UTC_MS, 7, 15, 0);

describe("routePlanner", () => {
  describe("planDirectRoutes", () => {
    const bidirectionalRoutes = [...MOCK_ACTIVE_TRIPS, ...MOCK_OUTBOUND_ROUTES];
    const geometries = buildCachedGeometriesMap(bidirectionalRoutes);

    it("matches inbound IN routes where origin.stopOrder < destination.stopOrder", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-VGP",
        destinationLocationId: "LOC-FPTU",
        routes: bidirectionalRoutes,
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(result.status).toBe("OK");
      expect(result.isRushHour).toBe(false);
      expect(result.matches.map((m) => m.routeCode)).toEqual(["TD-01"]);
      expect(result.matches[0].fromStopOrder).toBe(1);
      expect(result.matches[0].toStopOrder).toBe(3);
      expect(result.matches[0].intermediateStopCount).toBe(1);
      expect(result.matches[0].distanceKm).toBeGreaterThan(0);
      expect(result.matches[0].estimatedDurationSec).toBeGreaterThan(0);
    });

    it("matches outbound OUT routes in reverse direction (FPTU -> pickup point)", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-FPTU",
        destinationLocationId: "LOC-VGP",
        routes: bidirectionalRoutes,
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(result.status).toBe("OK");
      expect(result.matches.map((m) => m.routeCode)).toEqual(["TD-01-OUT"]);
      expect(result.matches[0].fromStopOrder).toBe(1);
      expect(result.matches[0].toStopOrder).toBe(3);
    });

    it("rejects identical origin and destination (origin === destination)", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-FPTU",
        destinationLocationId: "LOC-FPTU",
        routes: bidirectionalRoutes,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(result.status).toBe("SAME_STOP");
      expect(result.matches).toEqual([]);
    });

    it("returns INCOMPLETE when either stop is empty", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-VGP",
        destinationLocationId: "",
        routes: bidirectionalRoutes,
      });

      expect(result.status).toBe("INCOMPLETE");
      expect(result.matches).toEqual([]);
    });

    it("returns NO_MATCH for reverse pair when only inbound routes are supplied", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-FPTU",
        destinationLocationId: "LOC-VGP",
        routes: MOCK_ACTIVE_TRIPS,
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(result.status).toBe("NO_MATCH");
      expect(result.matches).toEqual([]);
    });

    it("inflates duration and flags hasRushHourDelay during UTC+7 rush hour", () => {
      const offPeak = planDirectRoutes({
        originLocationId: "LOC-NTTD",
        destinationLocationId: "LOC-FPTU",
        routes: bidirectionalRoutes,
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });
      const rushHour = planDirectRoutes({
        originLocationId: "LOC-NTTD",
        destinationLocationId: "LOC-FPTU",
        routes: bidirectionalRoutes,
        routeGeometries: geometries,
        simulatedEpochMs: RUSH_HOUR_EPOCH_MS,
      });

      expect(offPeak.status).toBe("OK");
      expect(rushHour.status).toBe("OK");
      expect(rushHour.isRushHour).toBe(true);
      expect(rushHour.matches[0].estimatedDurationSec).toBeGreaterThan(
        offPeak.matches[0].estimatedDurationSec,
      );
      expect(rushHour.matches[0].hasRushHourDelay).toBe(true);
    });

    it("collects unique deduplicated planner stops across bidirectional routes", () => {
      const stops = collectPlannerStops(bidirectionalRoutes);
      const ids = stops.map((s) => s.locationId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain("LOC-FPTU");
      expect(ids).toContain("LOC-VGP");
    });
  });

  describe("isThuDucRoute & filterRoutes", () => {
    const sampleRoutes: RoutePlannerRouteInput[] = [
      ...MOCK_ACTIVE_TRIPS,
      {
        tripId: "fb-01-in",
        routeCode: "FB-01-IN",
        routeName: "KTX Khu B – FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXB"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 6 },
        ],
      },
      {
        tripId: "fb-01e-out",
        routeCode: "FB-01E-OUT",
        routeName: "FPTU – KTX Khu A (Express)",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXA"], stopOrder: 2, distanceFromStartKm: 5 },
        ],
      },
      {
        tripId: "fb-04-in",
        routeCode: "FB-04-IN",
        routeName: "Ga Metro Khu CNC – FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-MKCNC"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 3 },
        ],
      },
      {
        tripId: "legacy-td",
        routeCode: "LEGACY",
        routeName: "KTX Khu A → FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXA"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 5 },
        ],
      },
      {
        tripId: "fb-05-in",
        routeCode: "FB-05-IN",
        routeName: "Quận 1 – Hàng Xanh – FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-CV239"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 18 },
        ],
      },
      {
        tripId: "fb-07-in",
        routeCode: "FB-07-IN",
        routeName: "Gò Vấp – Gigamall – FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-N5CC"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 16 },
        ],
      },
      {
        tripId: "legacy-non-td",
        routeCode: "LEGACY",
        routeName: "Quận 7 – FPTU",
        stops: [
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-VIVO"], stopOrder: 1, distanceFromStartKm: 0 },
          { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 20 },
        ],
      },
    ];

    it("filters Thủ Đức routes accurately (TD-*, FB-01..04, Thu Duc LEGACY)", () => {
      const thuDuc = filterRoutes(sampleRoutes, { region: "THU_DUC" });
      const codes = thuDuc.map((r) => r.tripId);

      expect(codes).toContain("mock-trip-td-01");
      expect(codes).toContain("fb-01-in");
      expect(codes).toContain("fb-01e-out");
      expect(codes).toContain("fb-04-in");
      expect(codes).toContain("legacy-td");

      expect(codes).not.toContain("fb-05-in");
      expect(codes).not.toContain("fb-07-in");
      expect(codes).not.toContain("legacy-non-td");
      expect(isThuDucRoute({ routeCode: "FB-05-IN", stops: [] })).toBe(false);
      expect(isThuDucRoute({ routeCode: "LEGACY", stops: [] })).toBe(false);
    });

    it("canonicalizes raw F-BUS stop IDs in collectPlannerStops so StopEtaPopup stays synced", () => {
      const stops = collectPlannerStops([
        {
          tripId: "live-raw",
          routeCode: "FB-01-IN",
          routeName: "KTX Khu A -> FPTU",
          stops: [
            {
              stopOrder: 1,
              locationId: "raw-ktxa-uuid",
              name: "KTX Khu A ĐHQG",
              kind: "PICKUP_POINT",
              lat: 10.8783,
              lng: 106.8069,
              distanceFromStartKm: 0,
            },
            {
              stopOrder: 2,
              locationId: "raw-fptu-uuid",
              name: "FPTU Campus (Khu CNC)",
              kind: "CAMPUS",
              lat: 10.8411,
              lng: 106.8099,
              distanceFromStartKm: 5.1,
            },
          ],
        },
      ]);

      expect(stops.map((s) => s.locationId).sort()).toEqual(["LOC-FPTU", "LOC-KTXA"]);
    });

    it("keeps distinct LEGACY corridors with identical stopOrder spans instead of falsely deduplicating", () => {
      const result = planDirectRoutes({
        originLocationId: "LOC-KTXA",
        destinationLocationId: "LOC-FPTU",
        routes: [
          {
            tripId: "legacy-direct",
            routeCode: "LEGACY",
            routeName: "KTX A → FPTU (Direct)",
            stops: [
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXA"], stopOrder: 1, distanceFromStartKm: 0 },
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 5.5 },
            ],
          },
          {
            tripId: "legacy-via-mst",
            routeCode: "LEGACY",
            routeName: "KTX A → Suối Tiên → FPTU",
            stops: [
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXA"], stopOrder: 1, distanceFromStartKm: 0 },
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-MST"], stopOrder: 2, distanceFromStartKm: 2.1 },
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 3, distanceFromStartKm: 6.2 },
            ],
          },
          {
            tripId: "legacy-direct-dup",
            routeCode: "LEGACY",
            routeName: "KTX A → FPTU (Direct 2)",
            stops: [
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-KTXA"], stopOrder: 1, distanceFromStartKm: 0 },
              { ...ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"], stopOrder: 2, distanceFromStartKm: 5.5 },
            ],
          },
        ],
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(result.status).toBe("OK");
      expect(result.matches.map((m) => m.tripId)).toEqual(["legacy-direct", "legacy-via-mst"]);
    });

    it("supports diacritic-insensitive Vietnamese search across code, route name, and stop names", () => {
      const byStop = filterRoutes(sampleRoutes, { query: "nga tu thu duc" });
      expect(byStop.map((r) => r.routeCode)).toEqual(["TD-03"]);

      const byCode = filterRoutes(sampleRoutes, { query: "fb-01e" });
      expect(byCode.map((r) => r.routeCode)).toEqual(["FB-01E-OUT"]);

      const byMetro = filterRoutes(sampleRoutes, { query: "suoi tien", region: "THU_DUC" });
      expect(byMetro.map((r) => r.routeCode)).toEqual(["TD-01", "TD-02"]);
    });
  });

  describe("buildFbusTripsUrl", () => {
    it("appends /trips safely with or without trailing slash", () => {
      expect(buildFbusTripsUrl("https://fbus-shuttle-reservation.vercel.app")).toBe(
        "https://fbus-shuttle-reservation.vercel.app/trips",
      );
      expect(buildFbusTripsUrl("https://fbus-shuttle-reservation.vercel.app/")).toBe(
        "https://fbus-shuttle-reservation.vercel.app/trips",
      );
      expect(buildFbusTripsUrl("http://localhost:3000/dashboard/")).toBe(
        "http://localhost:3000/trips",
      );
    });

    it("falls back safely on empty, invalid, non-http, or credential-bearing URLs", () => {
      const expectedFallback = `${DEFAULT_FBUS_WEB_URL}/trips`;

      expect(buildFbusTripsUrl(undefined)).toBe(expectedFallback);
      expect(buildFbusTripsUrl("")).toBe(expectedFallback);
      expect(buildFbusTripsUrl("   ")).toBe(expectedFallback);
      expect(buildFbusTripsUrl("not-a-valid-url")).toBe(expectedFallback);
      expect(buildFbusTripsUrl("javascript:alert(1)")).toBe(expectedFallback);
      expect(buildFbusTripsUrl("https://user:pass@fbus.example.com")).toBe(expectedFallback);
    });
  });

  describe("computeStopIncomingEtas", () => {
    const geometries = buildCachedGeometriesMap(MOCK_ACTIVE_TRIPS);

    it("excludes IDLE, COMPLETED, and 0% fuel vehicles and sorts active vehicles by dynamic ETA", () => {
      const fptuStop = ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"];
      const td01 = MOCK_ACTIVE_TRIPS[0];
      const td02 = MOCK_ACTIVE_TRIPS[1];
      const td03 = MOCK_ACTIVE_TRIPS[2];

      const vRunningClose = makeVehicle({
        tripId: td03.tripId,
        routeCode: td03.routeCode,
        routeName: td03.routeName,
        vehicleCode: "03",
        currentStopOrder: 3,
        progressKm: td03.stops[2].distanceFromStartKm - 1.0,
        status: "RUNNING",
        fuelLevelPct: 70,
      });

      const vDwellingFar = makeVehicle({
        tripId: td01.tripId,
        routeCode: td01.routeCode,
        routeName: td01.routeName,
        vehicleCode: "01",
        currentStopOrder: 2,
        progressKm: td01.stops[1].distanceFromStartKm,
        status: "DWELLING",
        remainingDwellSec: 4.5,
        fuelLevelPct: 80,
      });

      const vOutOfFuel = makeVehicle({
        tripId: td02.tripId,
        routeCode: td02.routeCode,
        routeName: td02.routeName,
        vehicleCode: "02",
        currentStopOrder: 3,
        progressKm: td02.stops[2].distanceFromStartKm - 0.5,
        status: "RUNNING",
        fuelLevelPct: 0,
      });

      const vIdle = makeVehicle({
        tripId: "idle-trip",
        routeCode: "TD-01",
        vehicleCode: "99",
        status: "IDLE",
        fuelLevelPct: 100,
      });

      const vCompleted = makeVehicle({
        tripId: "done-trip",
        routeCode: "TD-01",
        vehicleCode: "98",
        status: "COMPLETED",
        fuelLevelPct: 50,
      });

      const routes = [
        ...MOCK_ACTIVE_TRIPS,
        { tripId: "idle-trip", routeCode: "TD-01", routeName: td01.routeName, stops: td01.stops },
        { tripId: "done-trip", routeCode: "TD-01", routeName: td01.routeName, stops: td01.stops },
      ];

      const results = computeStopIncomingEtas({
        targetStop: fptuStop,
        routes,
        vehicles: [vDwellingFar, vOutOfFuel, vIdle, vCompleted, vRunningClose],
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(results.map((r) => r.vehicleCode)).toEqual(["03", "01"]);
      expect(results[0].etaSec).toBeLessThan(results[1].etaSec);
      expect(results[1].remainingDwellSec).toBe(4.5);
    });

    it("handles unsorted stops and un-aligned distanceFromStartKm (0) by aligning to RouteGeometry", () => {
      const td01 = MOCK_ACTIVE_TRIPS[0];
      const fptuStop = ALL_CANONICAL_STOPS_BY_ID["LOC-FPTU"];
      const unalignedStops = [...td01.stops]
        .reverse()
        .map((stop) => ({ ...stop, distanceFromStartKm: 0 }));

      const vehicle = makeVehicle({
        tripId: td01.tripId,
        currentStopOrder: 2,
        progressKm: 1.0,
        status: "RUNNING",
        fuelLevelPct: 80,
      });

      const results = computeStopIncomingEtas({
        targetStop: fptuStop,
        routes: [
          {
            tripId: td01.tripId,
            routeCode: td01.routeCode,
            routeName: td01.routeName,
            stops: unalignedStops,
          },
        ],
        vehicles: [vehicle],
        routeGeometries: geometries,
        simulatedEpochMs: OFF_PEAK_EPOCH_MS,
      });

      expect(results).toHaveLength(1);
      expect(results[0].remainingDistanceKm).toBeGreaterThan(1);
      expect(results[0].etaSec).toBeGreaterThan(60);
    });
  });

  describe("vehicle status classification helpers", () => {
    it("does not flag IDLE, COMPLETED, or 0% fuel vehicles as congested even inside a hotspot", () => {
      const idleInHotspot = makeVehicle({
        status: "IDLE",
        speedKmh: 0,
        inRushHourHotspotId: "HS-NTTD",
        fuelLevelPct: 80,
      });
      const completedInHotspot = makeVehicle({
        status: "COMPLETED",
        speedKmh: 0,
        inRushHourHotspotId: "HS-NTTD",
        fuelLevelPct: 80,
      });
      const outOfFuel = makeVehicle({
        status: "RUNNING",
        speedKmh: 0,
        fuelLevelPct: 0,
        lowFuelWarning: true,
      });
      const runningSlow = makeVehicle({
        status: "RUNNING",
        speedKmh: 9.5,
        fuelLevelPct: 12,
        lowFuelWarning: true,
      });

      expect(isVehicleCongested(idleInHotspot)).toBe(false);
      expect(isVehicleCongested(completedInHotspot)).toBe(false);
      expect(isVehicleCongested(outOfFuel)).toBe(false);
      expect(isVehicleOutOfFuel(outOfFuel)).toBe(true);
      expect(isVehicleLowFuel(outOfFuel)).toBe(false);

      expect(isVehicleCongested(runningSlow)).toBe(true);
      expect(isVehicleLowFuel(runningSlow)).toBe(true);
      expect(isVehicleOutOfFuel(runningSlow)).toBe(false);
    });
  });
});
