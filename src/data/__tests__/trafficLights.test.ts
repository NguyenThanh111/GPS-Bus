import { describe, expect, it } from "vitest";
import {
  DEFAULT_GREEN_SEC,
  DEFAULT_RED_SEC,
  DEFAULT_YELLOW_SEC,
  getTrafficLightPhase,
  THUDUC_TRAFFIC_LIGHTS,
  type TrafficLight,
} from "@/data/thuduc-traffic-lights";
import { SimulationEngine } from "@/engine/physics";
import type { WorkerTripInput } from "@/types/simulator";

function makeStraightRoadTrip(): WorkerTripInput {
  // ~1.11km straight north-bound road from lat 10.8400 to 10.8500 along lng 106.8085
  return {
    trip: {
      tripId: "tl-test-trip",
      routeCode: "TL-01",
      routeName: "Test Corridor",
      vehicleCode: "01",
      avgSpeedKmh: 36, // 10 m/s
      fuelCostPerKm: 0.8,
      fuelLevelPct: 90,
      departureTime: "2026-12-03T00:00:00.000Z",
      stops: [
        {
          stopOrder: 1,
          locationId: "S1",
          name: "Start",
          kind: "PICKUP_POINT",
          lat: 10.84,
          lng: 106.8085,
          distanceFromStartKm: 0,
        },
        {
          stopOrder: 2,
          locationId: "S2",
          name: "End",
          kind: "CAMPUS",
          lat: 10.85,
          lng: 106.8085,
          distanceFromStartKm: 1.11195,
        },
      ],
    },
    geometry: {
      routeKey: "S1>S2",
      source: "osrm",
      coordinates: [
        [106.8085, 10.84],
        [106.8085, 10.85],
      ],
      stopDistancesKm: [0, 1.11195],
      totalDistanceKm: 1.11195,
    },
  };
}

describe("TP. Thu Duc traffic lights data & deterministic phase cycle", () => {
  it("defines 6 unique Thu Duc corridor intersections with staggered offsets", () => {
    expect(THUDUC_TRAFFIC_LIGHTS).toHaveLength(6);
    const ids = new Set(THUDUC_TRAFFIC_LIGHTS.map((l) => l.id));
    expect(ids.size).toBe(6);

    const offsets = new Set(THUDUC_TRAFFIC_LIGHTS.map((l) => l.phaseOffsetSec));
    expect(offsets.size).toBe(6);

    for (const light of THUDUC_TRAFFIC_LIGHTS) {
      expect(light.lat).toBeGreaterThan(10.83);
      expect(light.lat).toBeLessThan(10.88);
      expect(light.lng).toBeGreaterThan(106.76);
      expect(light.lng).toBeLessThan(106.84);
    }
  });

  it("cycles deterministically GREEN -> YELLOW -> RED -> GREEN with exact remaining countdown", () => {
    const light: TrafficLight = {
      id: "TL-TEST",
      name: "Test Junction",
      lat: 10.845,
      lng: 106.8085,
      greenSec: DEFAULT_GREEN_SEC, // 24s
      yellowSec: DEFAULT_YELLOW_SEC, // 4s
      redSec: DEFAULT_RED_SEC, // 20s
      phaseOffsetSec: 0,
    };

    expect(getTrafficLightPhase(light, 0)).toEqual({
      phase: "GREEN",
      remainingSec: 24,
      cycleSec: 48,
    });
    expect(getTrafficLightPhase(light, 23_500)).toEqual({
      phase: "GREEN",
      remainingSec: 1,
      cycleSec: 48,
    });
    expect(getTrafficLightPhase(light, 24_000)).toEqual({
      phase: "YELLOW",
      remainingSec: 4,
      cycleSec: 48,
    });
    expect(getTrafficLightPhase(light, 27_900)).toEqual({
      phase: "YELLOW",
      remainingSec: 1,
      cycleSec: 48,
    });
    expect(getTrafficLightPhase(light, 28_000)).toEqual({
      phase: "RED",
      remainingSec: 20,
      cycleSec: 48,
    });
    expect(getTrafficLightPhase(light, 47_200)).toEqual({
      phase: "RED",
      remainingSec: 1,
      cycleSec: 48,
    });
    // Full 48s wrap returns cleanly to GREEN 24s
    expect(getTrafficLightPhase(light, 48_000)).toEqual({
      phase: "GREEN",
      remainingSec: 24,
      cycleSec: 48,
    });
  });

  it("applies staggered phaseOffsetSec and handles negative/non-finite timestamps safely", () => {
    const lightA = THUDUC_TRAFFIC_LIGHTS[0];
    const lightB = THUDUC_TRAFFIC_LIGHTS[3];
    const stateA = getTrafficLightPhase(lightA, 0);
    const stateB = getTrafficLightPhase(lightB, 0);

    expect(stateA.phase).toBe("GREEN");
    expect(stateB.phase).toBe("RED");

    const negState = getTrafficLightPhase(lightA, -5000);
    expect(negState.phase).toBe("RED");
    expect(negState.remainingSec).toBe(5);

    const nanState = getTrafficLightPhase(lightA, Number.NaN);
    expect(nanState.phase).toBe("GREEN");
  });
});

describe("SimulationEngine traffic light physics integration", () => {
  it("halts a RUNNING bus at a RED light ahead and resumes automatically on GREEN", () => {
    // Light placed ~111m ahead of start along the straight corridor (lat 10.8410)
    // With phaseOffsetSec = 28, t = 0s starts right at the beginning of RED (20s duration)
    const redAtStartLight: TrafficLight = {
      id: "TL-MID",
      name: "Midway Junction",
      lat: 10.841,
      lng: 106.8085,
      greenSec: 24,
      yellowSec: 4,
      redSec: 20,
      phaseOffsetSec: 28,
    };

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: 0,
      timeScale: 1,
      enableSpeedVariation: false,
      enableTrafficLights: true,
      trafficLights: [redAtStartLight],
      hotspots: [],
    });

    engine.syncActiveTrips([makeStraightRoadTrip()]);
    engine.startVehicle("tl-test-trip");

    // Step 15 seconds at 10 m/s (would travel 150m without red light, past the 111m junction)
    for (let i = 0; i < 60; i += 1) {
      engine.step(0.25);
    }

    const stoppedState = engine.getVehicleState("tl-test-trip");
    expect(stoppedState).not.toBeNull();
    expect(stoppedState?.status).toBe("RUNNING");
    expect(stoppedState?.speedKmh).toBe(0);
    // Bus must be waiting cleanly BEFORE the 111m junction (within 30m stop zone)
    expect(stoppedState!.progressKm).toBeGreaterThan(0.08);
    expect(stoppedState!.progressKm).toBeLessThan(0.112);

    const heldProgressKm = stoppedState!.progressKm;

    // Advance 2 more seconds (still RED at t = 17s; RED lasts until t = 20s)
    for (let i = 0; i < 8; i += 1) {
      engine.step(0.25);
    }
    expect(engine.getVehicleState("tl-test-trip")?.progressKm).toBeCloseTo(heldProgressKm, 6);
    expect(engine.getVehicleState("tl-test-trip")?.speedKmh).toBe(0);

    // Advance 6 more seconds (crosses t = 20s -> GREEN -> bus resumes & passes junction!)
    for (let i = 0; i < 24; i += 1) {
      engine.step(0.25);
    }

    const resumedState = engine.getVehicleState("tl-test-trip");
    expect(resumedState?.speedKmh).toBeGreaterThan(30);
    expect(resumedState!.progressKm).toBeGreaterThan(0.12);
  });

  it("clamps a fast 10x speed tick at the stop bar instead of jumping through a RED light", () => {
    const redLight: TrafficLight = {
      id: "TL-FAST",
      name: "Fast Approach Junction",
      lat: 10.8408, // ~89m ahead
      lng: 106.8085,
      greenSec: 24,
      yellowSec: 4,
      redSec: 20,
      phaseOffsetSec: 28, // RED at t = 0..20s
    };

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: 0,
      timeScale: 10,
      enableSpeedVariation: false,
      enableTrafficLights: true,
      trafficLights: [redLight],
      hotspots: [],
    });

    engine.syncActiveTrips([makeStraightRoadTrip()]);
    engine.startVehicle("tl-test-trip");

    // 4 ticks of 0.25s at 10x = 10s simulated = 100m candidate travel (would jump past 89m!)
    for (let i = 0; i < 4; i += 1) {
      engine.step(0.25);
    }

    const state = engine.getVehicleState("tl-test-trip");
    expect(state?.speedKmh).toBe(0);
    expect(state!.progressKm).toBeLessThan(0.089);
  });

  it("keeps existing default physics unaffected when enableTrafficLights is omitted/false", () => {
    const redLight: TrafficLight = {
      id: "TL-DISABLED",
      name: "Ignored Junction",
      lat: 10.8408,
      lng: 106.8085,
      greenSec: 24,
      yellowSec: 4,
      redSec: 20,
      phaseOffsetSec: 28,
    };

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: 0,
      timeScale: 1,
      enableSpeedVariation: false,
      trafficLights: [redLight],
      hotspots: [],
    });

    engine.syncActiveTrips([makeStraightRoadTrip()]);
    engine.startVehicle("tl-test-trip");

    for (let i = 0; i < 60; i += 1) {
      engine.step(0.25);
    }

    const state = engine.getVehicleState("tl-test-trip");
    expect(state?.speedKmh).toBeGreaterThan(30);
    expect(state!.progressKm).toBeGreaterThan(0.14);
  });
  it("does not halt a bus that has already passed the intersection when the light turns RED", () => {
    // Light is GREEN for t = 0..24s, YELLOW 24..28s, RED 28..48s
    const greenThenRedLight: TrafficLight = {
      id: "TL-PASSED",
      name: "Passed Junction",
      lat: 10.841, // ~111m ahead
      lng: 106.8085,
      greenSec: 24,
      yellowSec: 4,
      redSec: 20,
      phaseOffsetSec: 0,
    };

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: 0,
      timeScale: 1,
      enableSpeedVariation: false,
      enableTrafficLights: true,
      trafficLights: [greenThenRedLight],
      hotspots: [],
    });

    engine.syncActiveTrips([makeStraightRoadTrip()]);
    engine.startVehicle("tl-test-trip");

    // Advance 20s (200m traveled, well past 111m junction while GREEN)
    for (let i = 0; i < 80; i += 1) {
      engine.step(0.25);
    }
    expect(engine.getVehicleState("tl-test-trip")!.progressKm).toBeGreaterThan(0.18);

    // Jump clock directly into RED phase and continue stepping
    engine.setSimulatedEpochMs(32_000);
    const beforeKm = engine.getVehicleState("tl-test-trip")!.progressKm;
    for (let i = 0; i < 8; i += 1) {
      engine.step(0.25);
    }
    const afterState = engine.getVehicleState("tl-test-trip");
    expect(afterState?.speedKmh).toBeGreaterThan(30);
    expect(afterState!.progressKm).toBeGreaterThan(beforeKm + 0.015);
  });
});
