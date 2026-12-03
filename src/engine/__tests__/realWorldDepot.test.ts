import { describe, expect, it } from "vitest";
import { buildRouteKey, THUDUC_STOPS_BY_ID } from "@/data/thuduc-stops";
import {
  buildRealWorldTripTimeline,
  computeFptuDepotBayPose,
  evaluateRealWorldPhase,
  FPTU_STAGING_BUFFER_SEC,
  pickRealWorldTripForVehicle,
} from "@/engine/depot";
import {
  APPROACHING_DESTINATION_METERS,
  computePassengerStopMetrics,
} from "@/engine/eta";
import { SimulationEngine } from "@/engine/physics";
import { indexPolyline } from "@/engine/polyline";
import {
  buildStandbyTripsForUnassignedVehicles,
  normalizeActiveTripsResponse,
} from "@/lib/fbusNormalizer";
import { buildFallbackRouteGeometry } from "@/lib/osrm";
import type { ActiveTrip, FleetVehicleCatalogItem } from "@/types/telemetry";

function makeInTrip(departureIso: string, overrides: Partial<ActiveTrip> = {}): ActiveTrip {
  const ktxb = THUDUC_STOPS_BY_ID["LOC-KTXB"];
  const fptu = THUDUC_STOPS_BY_ID["LOC-FPTU"];
  return {
    tripId: "in-trip-01",
    routeCode: "FB-01-IN",
    routeName: "KTX Khu B -> FPTU Campus",
    vehicleCode: "01",
    avgSpeedKmh: 36,
    fuelCostPerKm: 4200,
    fuelLevelPct: 60,
    departureTime: departureIso,
    stops: [
      { ...ktxb, stopOrder: 1, distanceFromStartKm: 0 },
      { ...fptu, stopOrder: 2, distanceFromStartKm: 6.0 },
    ],
    ...overrides,
  };
}

function makeOutTrip(departureIso: string, overrides: Partial<ActiveTrip> = {}): ActiveTrip {
  const fptu = THUDUC_STOPS_BY_ID["LOC-FPTU"];
  const vgp = THUDUC_STOPS_BY_ID["LOC-VGP"];
  return {
    tripId: "out-trip-02",
    routeCode: "FB-02-OUT",
    routeName: "FPTU Campus -> Vinhomes Grand Park",
    vehicleCode: "02",
    avgSpeedKmh: 36,
    fuelCostPerKm: 3200,
    fuelLevelPct: 55,
    departureTime: departureIso,
    stops: [
      { ...fptu, stopOrder: 1, distanceFromStartKm: 0 },
      { ...vgp, stopOrder: 2, distanceFromStartKm: 5.4 },
    ],
    ...overrides,
  };
}

describe("Real-world FPTU depot, pre-departure staging, auto-refuel & standby fleet", () => {
  it("arranges 20 vehicles into distinct non-overlapping FPTU depot parking bays", () => {
    const keys = new Set<string>();
    for (let i = 0; i < 20; i += 1) {
      const bay = computeFptuDepotBayPose(i);
      const coordKey = `${bay.lat.toFixed(6)},${bay.lng.toFixed(6)}`;
      expect(keys.has(coordKey)).toBe(false);
      keys.add(coordKey);
    }
    expect(keys.size).toBe(20);
  });

  it("stages IN trips early from FPTU depot, waits 3 min at origin, and departs at exact departureTime", () => {
    const depIso = "2026-12-03T02:00:00.000Z"; // 09:00:00 UTC+7
    const depMs = Date.parse(depIso);
    const trip = makeInTrip(depIso);

    const timeline = buildRealWorldTripTimeline({
      departureTimeIso: depIso,
      firstStop: trip.stops[0],
      forwardDistanceKm: 6.0,
      returnDistanceKm: 6.0,
      avgSpeedKmh: 36,
      stopCount: 2,
    });
    expect(timeline).not.toBeNull();
    if (!timeline) return;

    // 6km @ 36km/h = 600s deadhead + 180s staging buffer = 780s before departure
    expect(timeline.startsAtFptu).toBe(false);
    expect(timeline.deadheadTravelSec).toBe(600);
    expect(timeline.stagingArriveMs).toBe(depMs - FPTU_STAGING_BUFFER_SEC * 1000);
    expect(timeline.deadheadStartMs).toBe(depMs - 780 * 1000);

    expect(evaluateRealWorldPhase(timeline, depMs - 900 * 1000).phase).toBe("DEPOT_IDLE");
    expect(evaluateRealWorldPhase(timeline, depMs - 500 * 1000).phase).toBe("DEADHEAD_TO_ORIGIN");
    expect(evaluateRealWorldPhase(timeline, depMs - 60 * 1000).phase).toBe("STAGING_AT_ORIGIN");
    expect(evaluateRealWorldPhase(timeline, depMs + 60 * 1000).phase).toBe("IN_SERVICE");
  });

  it("creates standby FPTU depot vehicles for unassigned DB vehicles and excludes them from /ping", () => {
    const depIso = "2026-12-03T05:00:00.000Z";
    const catalog: FleetVehicleCatalogItem[] = [
      {
        id: "v1",
        vehicleCode: "01",
        licensePlate: "51B-201.01",
        capacity: 45,
        avgSpeedKmh: 36,
        fuelCostPerKm: 4200,
        fuelLevelPct: 95,
      },
      {
        id: "v19",
        vehicleCode: "19",
        licensePlate: "51B-209.19",
        capacity: 45,
        avgSpeedKmh: 36,
        fuelCostPerKm: 4200,
        fuelLevelPct: 100,
      },
      {
        id: "v20",
        vehicleCode: "20",
        licensePlate: "51B-209.20",
        capacity: 29,
        avgSpeedKmh: 40,
        fuelCostPerKm: 3200,
        fuelLevelPct: 100,
      },
    ];

    const normalized = normalizeActiveTripsResponse({
      trips: [makeInTrip(depIso)],
      vehicles: catalog,
    });
    expect(normalized.vehicles).toHaveLength(3);

    const standbyTrips = buildStandbyTripsForUnassignedVehicles(
      normalized.vehicles,
      new Set(["01"]),
      depIso,
    );
    expect(standbyTrips.map((t) => t.vehicleCode)).toEqual(["19", "20"]);
    expect(standbyTrips.every((t) => t.isStandby)).toBe(true);

    const nowMs = Date.parse("2026-12-03T02:00:00.000Z");
    const engine = new SimulationEngine({
      realWorldMode: true,
      initialSimulatedEpochMs: nowMs,
      enableSpeedVariation: false,
    });

    const allInputs = [...normalized.trips, ...standbyTrips].map((trip) => ({
      trip,
      geometry: buildFallbackRouteGeometry(buildRouteKey(trip.stops), trip.stops),
    }));
    engine.syncActiveTrips(allInputs, { dataSourceMode: "LIVE", nowMs });

    const veh19 = engine.getVehicleState("standby-vehicle-19");
    expect(veh19?.dispatchPhase).toBe("STANDBY_DEPOT");
    expect(veh19?.isStandby).toBe(true);
    expect(veh19?.speedKmh).toBe(0);

    // Standby buses must never emit telemetry pings
    const pings = engine.getActivePingPayloads();
    expect(pings.some((p) => p.tripId.startsWith("standby-vehicle-"))).toBe(false);
  });

  it("auto-refuels to 100% when parked at FPTU depot and picks next upcoming real-world trip", () => {
    const t1 = makeOutTrip("2026-12-03T02:00:00.000Z", { tripId: "trip-0900", fuelLevelPct: 14 });
    const t2 = makeOutTrip("2026-12-03T05:00:00.000Z", { tripId: "trip-1200", fuelLevelPct: 14 });

    const pickedEarly = pickRealWorldTripForVehicle([t1, t2], Date.parse("2026-12-03T01:30:00.000Z"));
    expect(pickedEarly?.tripId).toBe("trip-0900");

    const pickedLater = pickRealWorldTripForVehicle([t1, t2], Date.parse("2026-12-03T04:00:00.000Z"));
    expect(pickedLater?.tripId).toBe("trip-1200");

    const engine = new SimulationEngine({
      realWorldMode: true,
      initialSimulatedEpochMs: Date.parse("2026-12-03T01:00:00.000Z"),
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips(
      [
        {
          trip: t1,
          geometry: buildFallbackRouteGeometry(buildRouteKey(t1.stops), t1.stops),
        },
      ],
      { dataSourceMode: "LIVE", nowMs: Date.parse("2026-12-03T01:00:00.000Z") },
    );

    const parked = engine.getVehicleState("trip-0900");
    expect(parked?.dispatchPhase).toBe("DEPOT_IDLE");
    expect(parked?.fuelLevelPct).toBe(100);
  });

  it("computes pre-departure waiting ETA, <= 500m approaching alert, and arrival state for passengers", () => {
    const trip = makeOutTrip("2026-12-03T02:00:00.000Z");
    const geom = buildFallbackRouteGeometry(buildRouteKey(trip.stops), trip.stops);
    const indexed = indexPolyline(geom.coordinates);
    const stops = [
      { ...trip.stops[0], distanceFromStartKm: 0 },
      { ...trip.stops[1], distanceFromStartKm: indexed.totalDistanceKm },
    ];

    // 1. Pre-departure staging at origin (120s left)
    const waiting = computePassengerStopMetrics({
      indexed,
      stops,
      vehicleLat: stops[0].lat,
      vehicleLng: stops[0].lng,
      progressKm: 0,
      currentStopOrder: 1,
      status: "IDLE",
      dispatchPhase: "STAGING_AT_ORIGIN",
      remainingDwellSec: 0,
      fuelLevelPct: 100,
      avgSpeedKmh: 36,
      manualTrafficJam: false,
      simulatedEpochMs: Date.parse("2026-12-03T01:58:00.000Z"),
      secondsUntilDeparture: 120,
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(waiting.etaToBoardSec).toBe(120);
    expect(waiting.isApproachingAlight).toBe(false);
    expect(waiting.hasArrivedAtAlight).toBe(false);

    // 2. Riding 350m away from destination (<= 500m triggers approaching alert)
    const approaching = computePassengerStopMetrics({
      indexed,
      stops,
      vehicleLat: stops[1].lat - 0.003,
      vehicleLng: stops[1].lng,
      progressKm: Math.max(0, indexed.totalDistanceKm - 0.35),
      currentStopOrder: 2,
      status: "RUNNING",
      dispatchPhase: "IN_SERVICE",
      remainingDwellSec: 0,
      fuelLevelPct: 92,
      avgSpeedKmh: 36,
      manualTrafficJam: false,
      simulatedEpochMs: Date.parse("2026-12-03T02:08:00.000Z"),
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(approaching.distanceToAlightMeters).toBeLessThanOrEqual(APPROACHING_DESTINATION_METERS);
    expect(approaching.isApproachingAlight).toBe(true);
    expect(approaching.hasArrivedAtAlight).toBe(false);

    // 3. Arrived at destination (dwelling at stop 2)
    const arrived = computePassengerStopMetrics({
      indexed,
      stops,
      vehicleLat: stops[1].lat,
      vehicleLng: stops[1].lng,
      progressKm: indexed.totalDistanceKm,
      currentStopOrder: 2,
      status: "DWELLING",
      dispatchPhase: "IN_SERVICE",
      remainingDwellSec: 8,
      fuelLevelPct: 90,
      avgSpeedKmh: 36,
      manualTrafficJam: false,
      simulatedEpochMs: Date.parse("2026-12-03T02:10:00.000Z"),
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(arrived.hasArrivedAtAlight).toBe(true);
    expect(arrived.isApproachingAlight).toBe(false);
  });
});
