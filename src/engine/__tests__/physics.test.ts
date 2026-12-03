import { afterEach, describe, expect, it, vi } from "vitest";
import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  buildRouteKey,
  MOCK_ACTIVE_TRIPS,
  THUDUC_STOPS_BY_ID,
} from "@/data/thuduc-stops";
import { calculateEtaToStop, calculateSegmentTravelSec } from "@/engine/eta";
import {
  buildReturnRouteCode,
  buildReturnRouteName,
  clampDtRealSec,
  CONGESTED_SPEED_CAP_KMH,
  CONGESTION_FUEL_MULTIPLIER,
  formatFuelPct,
  INTERMEDIATE_DWELL_SEC,
  MAX_DT_REAL_SEC,
  resolveFuelBurnPctPerKm,
  SimulationEngine,
  TERMINAL_DWELL_SEC,
} from "@/engine/physics";
import {
  haversineKm,
  indexPolyline,
  samplePolylineAtKm,
} from "@/engine/polyline";
import {
  buildScheduleWindowsFromDepartures,
  pickScheduledTripForVehicle,
} from "@/engine/schedule";
import { createSimWorkerRuntime } from "@/engine/sim.worker";
import { getCachedRouteGeometry } from "@/lib/osrm";
import { formatUtc7Time } from "@/lib/timezone";
import type { WorkerOutMessage, WorkerTripInput } from "@/types/simulator";
import type { ActiveTrip, TrafficHotspot } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

function utc7(year: number, month: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, month - 1, day, hour - 7, minute, 0, 0);
}

function loadMockTripInput(index: number): WorkerTripInput {
  const trip = MOCK_ACTIVE_TRIPS[index];
  const routeKey = buildRouteKey(trip.stops);
  const geometry = getCachedRouteGeometry(routeKey);
  if (!geometry) {
    throw new Error(`Missing cached geometry for ${routeKey}`);
  }
  return { trip, geometry };
}

function loadAllMockTripInputs(): WorkerTripInput[] {
  return MOCK_ACTIVE_TRIPS.map((_, idx) => loadMockTripInput(idx));
}

describe("physics engine & ETA", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("decouples 1x/5x/10x timeScale from reported speedKmh while scaling distance and clock", () => {
    const td01 = loadMockTripInput(0);
    const startEpoch = utc7(2026, 12, 3, 10, 0); // Off-peak

    const runAtScale = (timeScale: 1 | 5 | 10) => {
      const engine = new SimulationEngine({
        initialSimulatedEpochMs: startEpoch,
        timeScale,
        enableSpeedVariation: false,
      });
      engine.syncActiveTrips([td01]);
      engine.startVehicle(td01.trip.tripId);

      // 20 ticks of 0.05s real time = 1.0s real time
      for (let i = 0; i < 20; i += 1) {
        engine.step(0.05);
      }

      return {
        state: engine.getVehicleState(td01.trip.tripId)!,
        elapsedSimSec: (engine.getSimulatedEpochMs() - startEpoch) / 1000,
      };
    };

    const s1 = runAtScale(1);
    const s5 = runAtScale(5);
    const s10 = runAtScale(10);

    expect(s1.elapsedSimSec).toBeCloseTo(1, 6);
    expect(s5.elapsedSimSec).toBeCloseTo(5, 6);
    expect(s10.elapsedSimSec).toBeCloseTo(10, 6);

    // Distance scales strictly by 5x and 10x
    expect(s5.state.progressKm / s1.state.progressKm).toBeCloseTo(5, 5);
    expect(s10.state.progressKm / s1.state.progressKm).toBeCloseTo(10, 5);

    // Reported speedKmh NEVER inflates to 200 or 400 km/h
    expect(s1.state.speedKmh).toBe(40);
    expect(s5.state.speedKmh).toBe(40);
    expect(s10.state.speedKmh).toBe(40);
  });

  it("triggers 1D Arc-Length Crossing dwell reliably at 10x even for ~70m off-road stops (LOC-VGP & LOC-KTXA)", () => {
    // Reversed TD-01 geometry so LOC-VGP (~63.7m off road) is the terminal stop,
    // and reversed TD-02 geometry so LOC-KTXA (~69.8m off road) is the terminal stop.
    const td01 = loadMockTripInput(0);
    const td02 = loadMockTripInput(1);

    const vgpStop = THUDUC_STOPS_BY_ID["LOC-VGP"];
    const ktxaStop = THUDUC_STOPS_BY_ID["LOC-KTXA"];

    // Verify both stops truly sit > 60m away from the road polyline (where a 30m 2D check would fail)
    const vgpRoadPt = td01.geometry.coordinates[0];
    const ktxaRoadPt = td02.geometry.coordinates[0];
    expect(haversineKm(vgpStop.lat, vgpStop.lng, vgpRoadPt[1], vgpRoadPt[0]) * 1000).toBeGreaterThan(60);
    expect(haversineKm(ktxaStop.lat, ktxaStop.lng, ktxaRoadPt[1], ktxaRoadPt[0]) * 1000).toBeGreaterThan(60);

    // Build a route that crosses LOC-VGP as an intermediate stop and ends at LOC-KTXA
    const revTd01Coords = [...td01.geometry.coordinates].reverse();
    const indexedRev = indexPolyline(revTd01Coords);
    const midKm = indexedRev.totalDistanceKm * 0.5;

    const offRoadTrip: ActiveTrip = {
      tripId: "trip-offroad-test",
      routeCode: "TD-OFF",
      routeName: "FPTU – Vinhomes – KTX Khu A",
      vehicleCode: "99",
      avgSpeedKmh: 45.0,
      fuelCostPerKm: 0.5,
      fuelLevelPct: 100.0,
      departureTime: "2026-12-03T00:00:00.000Z",
      stops: [
        { ...THUDUC_STOPS_BY_ID["LOC-FPTU"], stopOrder: 1, distanceFromStartKm: 0 },
        { ...vgpStop, stopOrder: 2, distanceFromStartKm: midKm },
        { ...ktxaStop, stopOrder: 3, distanceFromStartKm: indexedRev.totalDistanceKm },
      ],
    };

    const geometry: RouteGeometry = {
      routeKey: "OFFROAD-TEST",
      coordinates: revTd01Coords,
      stopVertexIndices: [0, Math.floor(revTd01Coords.length / 2), revTd01Coords.length - 1],
      stopDistancesKm: [0, midKm, indexedRev.totalDistanceKm],
      totalDistanceKm: indexedRev.totalDistanceKm,
      source: "osrm-cache",
    };

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: false,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([{ trip: offRoadTrip, geometry }]);
    engine.startVehicle(offRoadTrip.tripId);

    let dwelledAtVgp = false;
    let dwelledAtKtxa = false;

    // Step with max clamped 0.25s real ticks at 10x (2.5s sim per tick)
    for (let i = 0; i < 800; i += 1) {
      engine.step(0.25);
      const st = engine.getVehicleState(offRoadTrip.tripId)!;
      if (st.status === "DWELLING" && st.currentStopOrder === 2) {
        dwelledAtVgp = true;
        expect(st.progressKm).toBeCloseTo(midKm, 9);
        expect(st.speedKmh).toBe(0);
      }
      if (st.status === "DWELLING" && st.currentStopOrder === 3) {
        dwelledAtKtxa = true;
        expect(st.progressKm).toBeCloseTo(indexedRev.totalDistanceKm, 9);
        expect(st.speedKmh).toBe(0);
      }
      if (st.status === "COMPLETED") break;
    }

    expect(dwelledAtVgp).toBe(true);
    expect(dwelledAtKtxa).toBe(true);
    expect(engine.getVehicleState(offRoadTrip.tripId)!.status).toBe("COMPLETED");
  });

  it("enforces exact 5s intermediate dwell, 10s terminal dwell, Auto-Loop ON/OFF, and stable terminal headingDeg", () => {
    const td03 = loadMockTripInput(2); // 3 stops: NTTD -> MKCNC (2.512 km) -> FPTU (6.015 km)
    const indexed = indexPolyline(td03.geometry.coordinates);
    const expectedTerminalHeading = samplePolylineAtKm(indexed, indexed.totalDistanceKm).headingDeg;

    const runFullTrip = (autoLoop: boolean) => {
      const engine = new SimulationEngine({
        initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
        timeScale: 1,
        autoLoop,
        enableSpeedVariation: false,
      });
      engine.syncActiveTrips([td03]);
      engine.startVehicle(td03.trip.tripId);

      // Advance at 10x until hitting intermediate stop 2
      engine.setTimeScale(10);
      let st = engine.getVehicleState(td03.trip.tripId)!;
      for (let i = 0; i < 400 && st.status !== "DWELLING"; i += 1) {
        engine.step(0.1);
        st = engine.getVehicleState(td03.trip.tripId)!;
      }

      expect(st.status).toBe("DWELLING");
      expect(st.currentStopOrder).toBe(2);
      expect(st.remainingDwellSec).toBe(INTERMEDIATE_DWELL_SEC);
      expect(st.speedKmh).toBe(0);

      // Count down 5s at 1x using 20Hz (0.05s) ticks to verify zero float subtraction drift
      engine.setTimeScale(1);
      for (let i = 0; i < 99; i += 1) {
        engine.step(0.05);
      }
      st = engine.getVehicleState(td03.trip.tripId)!;
      expect(st.status).toBe("DWELLING");
      expect(st.remainingDwellSec).toBeGreaterThan(0);

      // 100th 0.05s tick completes 5.0s dwell
      engine.step(0.05);
      st = engine.getVehicleState(td03.trip.tripId)!;
      expect(st.status).toBe("RUNNING");
      expect(st.currentStopOrder).toBe(3);
      expect(st.remainingDwellSec).toBe(0);

      // Advance at 10x until terminal stop 3
      engine.setTimeScale(10);
      for (let i = 0; i < 600 && st.status !== "DWELLING"; i += 1) {
        engine.step(0.1);
        st = engine.getVehicleState(td03.trip.tripId)!;
      }

      expect(st.status).toBe("DWELLING");
      expect(st.currentStopOrder).toBe(3);
      expect(st.remainingDwellSec).toBe(TERMINAL_DWELL_SEC);
      expect(st.headingDeg).toBe(expectedTerminalHeading);
      expect(Number.isInteger(st.headingDeg)).toBe(true);
      expect(st.headingDeg).toBeGreaterThanOrEqual(0);
      expect(st.headingDeg).toBeLessThan(360);
      expect(Object.is(st.headingDeg, -0)).toBe(false);

      // Count down 10s at 1x (200 ticks * 0.05s)
      engine.setTimeScale(1);
      for (let i = 0; i < 199; i += 1) {
        engine.step(0.05);
      }
      expect(engine.getVehicleState(td03.trip.tripId)!.status).toBe("DWELLING");

      engine.step(0.05);
      return { engine, finalState: engine.getVehicleState(td03.trip.tripId)! };
    };

    // Auto-Loop ON: resets cleanly to stop 1 heading to stop 2
    const loopOn = runFullTrip(true);
    expect(loopOn.finalState.status).toBe("RUNNING");
    expect(loopOn.finalState.progressKm).toBe(0);
    expect(loopOn.finalState.currentStopOrder).toBe(2);
    expect(loopOn.finalState.remainingDwellSec).toBe(0);

    // Auto-Loop OFF: transitions to COMPLETED, emits 1 final COMPLETED ping, then excluded from active pings
    const loopOff = runFullTrip(false);
    expect(loopOff.finalState.status).toBe("COMPLETED");
    expect(loopOff.finalState.speedKmh).toBe(0);
    expect(loopOff.finalState.etaToNextStopSec).toBeNull();
    expect(loopOff.finalState.headingDeg).toBe(expectedTerminalHeading);
    const finalTerminalPings = loopOff.engine.getActivePingPayloads();
    expect(finalTerminalPings).toHaveLength(1);
    expect(finalTerminalPings[0].status).toBe("COMPLETED");
    expect(finalTerminalPings[0].speedKmh).toBe(0);
    expect(loopOff.engine.getActivePingPayloads()).toHaveLength(0);
  });

  it("clamps 5s background tab spikes to 0.25s and never teleports on clock jumps", () => {
    expect(clampDtRealSec(5.0)).toBe(MAX_DT_REAL_SEC);
    expect(clampDtRealSec(-1.0)).toBe(0);
    expect(clampDtRealSec(Number.NaN)).toBe(0);

    const td01 = loadMockTripInput(0);
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([td01]);
    engine.startVehicle(td01.trip.tripId);

    // Jump simulated clock forward by 7.5 hours -> progressKm must stay 0!
    engine.jumpToEveningRushHour();
    expect(formatUtc7Time(engine.getSimulatedEpochMs())).toBe("17:30");
    expect(engine.getVehicleState(td01.trip.tripId)!.progressKm).toBe(0);

    // Simulate a 5s background tab spike -> clamped to 0.25s real * 10x = 2.5s sim
    engine.step(5.0);
    const afterSpike = engine.getVehicleState(td01.trip.tripId)!;
    const expectedKm = (40 / 3600) * (MAX_DT_REAL_SEC * 10);
    expect(afterSpike.progressKm).toBeCloseTo(expectedKm, 6);
    expect(afterSpike.progressKm).toBeLessThan(0.05);
  });

  it("applies automatic rush-hour hotspot slowdown and independent per-vehicle incident controls", () => {
    const allTrips = loadAllMockTripInputs();
    // TD-03 starts right inside HS-NTTD (Ngã tư Thủ Đức, congestedSpeedKmh = 7.5)
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 1,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips(allTrips);
    engine.startAll();

    // Off-peak: TD-03 runs at full 42.0 km/h
    expect(engine.getVehicleState("mock-trip-td-03")!.speedKmh).toBe(42);
    expect(engine.getVehicleState("mock-trip-td-03")!.inRushHourHotspotId).toBeNull();

    // Jump to 07:15 (Morning Rush Hour): TD-03 drops immediately to HS-NTTD 7.5 km/h
    engine.jumpToMorningRushHour();
    expect(engine.getVehicleState("mock-trip-td-03")!.inRushHourHotspotId).toBe("HS-NTTD");
    expect(engine.getVehicleState("mock-trip-td-03")!.speedKmh).toBe(7.5);
    // TD-01 starts at Vinhomes (outside hotspot radius) so stays 40 km/h
    expect(engine.getVehicleState("mock-trip-td-01")!.inRushHourHotspotId).toBeNull();
    expect(engine.getVehicleState("mock-trip-td-01")!.speedKmh).toBe(40);

    // Toggle manual traffic jam on TD-01 only -> drops to 8.0 km/h without affecting TD-02
    engine.toggleTrafficJam("mock-trip-td-01");
    expect(engine.getVehicleState("mock-trip-td-01")!.speedKmh).toBe(8);
    expect(engine.getVehicleState("mock-trip-td-02")!.speedKmh).toBe(38);

    // Trigger low fuel on TD-02 only -> 10.0% with lowFuelWarning = true
    engine.triggerLowFuel("mock-trip-td-02");
    expect(engine.getVehicleState("mock-trip-td-02")!.fuelLevelPct).toBe(10);
    expect(engine.getVehicleState("mock-trip-td-02")!.lowFuelWarning).toBe(true);
    expect(engine.getVehicleState("mock-trip-td-01")!.lowFuelWarning).toBe(false);

    // Refuel full on TD-02 -> 100.0%, lowFuelWarning = false
    engine.refuelFull("mock-trip-td-02");
    expect(engine.getVehicleState("mock-trip-td-02")!.fuelLevelPct).toBe(100);
    expect(engine.getVehicleState("mock-trip-td-02")!.lowFuelWarning).toBe(false);

    // Move clock to 08:30 (half-open end of morning rush) -> TD-03 recovers immediately to 42 km/h
    engine.setSimulatedEpochMs(utc7(2026, 12, 3, 8, 30));
    expect(engine.getVehicleState("mock-trip-td-03")!.inRushHourHotspotId).toBeNull();
    expect(engine.getVehicleState("mock-trip-td-03")!.speedKmh).toBe(42);
  });

  it("maintains float64 micro-tick fuel precision, 1.3x congestion burn, and near-zero 0.04 -> 0.1 formatting", () => {
    expect(formatFuelPct(0)).toBe(0);
    expect(formatFuelPct(-0.5)).toBe(0);
    expect(formatFuelPct(0.04)).toBe(0.1);
    expect(formatFuelPct(0.0001)).toBe(0.1);
    expect(formatFuelPct(0.06)).toBe(0.1);
    expect(formatFuelPct(10.0)).toBe(10);
    expect(formatFuelPct(99.96)).toBe(100);
    expect(formatFuelPct(105)).toBe(100);

    const td01 = loadMockTripInput(0);
    const runBurn = (jammed: boolean) => {
      const engine = new SimulationEngine({
        initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
        timeScale: 1,
        enableSpeedVariation: false,
      });
      engine.syncActiveTrips([td01]);
      engine.startVehicle(td01.trip.tripId);
      if (jammed) engine.toggleTrafficJam(td01.trip.tripId, true);

      // 1000 micro-ticks of 0.05s = 50s sim time
      for (let i = 0; i < 1000; i += 1) {
        engine.step(0.05);
      }

      const st = engine.getVehicleState(td01.trip.tripId)!;
      const internalFuel = engine.getInternalFuelLevelPct(td01.trip.tripId)!;
      return { progressKm: st.progressKm, burned: td01.trip.fuelLevelPct - internalFuel };
    };

    const freeFlow = runBurn(false);
    const jammed = runBurn(true);

    // Exact analytical float64 match with zero 20Hz rounding drift
    expect(freeFlow.burned).toBeCloseTo(freeFlow.progressKm * 0.8 * 1.0, 10);
    expect(jammed.burned).toBeCloseTo(jammed.progressKm * 0.8 * CONGESTION_FUEL_MULTIPLIER, 10);

    // Verify 0.04% internal fuel serializes as 0.1% and bus still moves until truly 0
    const nearEmptyTrip: ActiveTrip = {
      ...td01.trip,
      tripId: "trip-near-empty",
      fuelLevelPct: 0.04,
    };
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 1,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([{ trip: nearEmptyTrip, geometry: td01.geometry }]);
    engine.startVehicle(nearEmptyTrip.tripId);

    const beforeTick = engine.getVehicleState(nearEmptyTrip.tripId)!;
    expect(beforeTick.fuelLevelPct).toBe(0.1);
    expect(beforeTick.speedKmh).toBe(40);
  });

  it("halts at 0% fuel during Auto-Loop (mid-route & terminal) and recovers on REFUEL_FULL / RESTART_VEHICLE", () => {
    const td03 = loadMockTripInput(2); // totalDistanceKm ~ 6.015 km, fuelCostPerKm = 0.8 -> full trip burns ~4.812%

    // Case 1: Mid-route fuel exhaustion with Auto-Loop = ON
    const midEmptyTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-mid-empty",
      fuelLevelPct: 1.0, // Enough for 1.25 km (< first intermediate stop at 2.512 km)
    };
    const midEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: true,
      enableSpeedVariation: false,
    });
    midEngine.syncActiveTrips([{ trip: midEmptyTrip, geometry: td03.geometry }]);
    midEngine.startVehicle(midEmptyTrip.tripId);

    for (let i = 0; i < 100; i += 1) {
      midEngine.step(0.25);
    }

    const haltedMid = midEngine.getVehicleState(midEmptyTrip.tripId)!;
    expect(haltedMid.fuelLevelPct).toBe(0);
    expect(haltedMid.speedKmh).toBe(0);
    expect(haltedMid.etaToNextStopSec).toBeNull();
    expect(haltedMid.status).toBe("RUNNING");
    expect(haltedMid.progressKm).toBeCloseTo(1.25, 5);

    // Additional ticks must NOT auto-refuel or move the halted bus
    midEngine.step(0.25);
    expect(midEngine.getVehicleState(midEmptyTrip.tripId)!.progressKm).toBeCloseTo(1.25, 5);

    // REFUEL_FULL unblocks and immediately resumes movement
    midEngine.refuelFull(midEmptyTrip.tripId);
    expect(midEngine.getVehicleState(midEmptyTrip.tripId)!.fuelLevelPct).toBe(100);
    expect(midEngine.getVehicleState(midEmptyTrip.tripId)!.speedKmh).toBe(42);
    midEngine.step(0.25);
    expect(midEngine.getVehicleState(midEmptyTrip.tripId)!.progressKm).toBeGreaterThan(1.25);

    // Case 2: Fuel exhaustion right at terminal stop with Auto-Loop = ON
    const exactTripFuel = td03.geometry.totalDistanceKm * td03.trip.fuelCostPerKm;
    const terminalEmptyTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-terminal-empty",
      fuelLevelPct: exactTripFuel, // Hits 0.0% precisely at terminal stop arrival
    };
    const termEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: true,
      enableSpeedVariation: false,
    });
    termEngine.syncActiveTrips([{ trip: terminalEmptyTrip, geometry: td03.geometry }]);
    termEngine.startVehicle(terminalEmptyTrip.tripId);

    // Drive through intermediate dwell and terminal dwell
    for (let i = 0; i < 500; i += 1) {
      termEngine.step(0.25);
    }

    // Must have exited DWELLING halted at terminal (NOT looped on 0% fuel!)
    const haltedTerminal = termEngine.getVehicleState(terminalEmptyTrip.tripId)!;
    expect(haltedTerminal.status).toBe("RUNNING");
    expect(haltedTerminal.fuelLevelPct).toBe(0);
    expect(haltedTerminal.speedKmh).toBe(0);
    expect(haltedTerminal.progressKm).toBeCloseTo(td03.geometry.totalDistanceKm, 6);
    expect(haltedTerminal.currentStopOrder).toBe(3);

    // REFUEL_FULL while halted at terminal with Auto-Loop = ON immediately loops to stop 1
    termEngine.refuelFull(terminalEmptyTrip.tripId);
    const afterRefuel = termEngine.getVehicleState(terminalEmptyTrip.tripId)!;
    expect(afterRefuel.fuelLevelPct).toBe(100);
    expect(afterRefuel.progressKm).toBe(0);
    expect(afterRefuel.currentStopOrder).toBe(2);
    expect(afterRefuel.status).toBe("RUNNING");
    expect(afterRefuel.speedKmh).toBe(42);

    // RESTART_VEHICLE restores initial trip fuel and resets to stop 1
    termEngine.step(0.25);
    termEngine.triggerLowFuel(terminalEmptyTrip.tripId);
    termEngine.restartVehicle(terminalEmptyTrip.tripId);
    const afterRestart = termEngine.getVehicleState(terminalEmptyTrip.tripId)!;
    expect(afterRestart.progressKm).toBe(0);
    expect(afterRestart.currentStopOrder).toBe(2);
    expect(afterRestart.status).toBe("RUNNING");
    expect(termEngine.getInternalFuelLevelPct(terminalEmptyTrip.tripId)).toBeCloseTo(
      exactTripFuel,
      6,
    );
  });

  it("preserves all dynamic fields (10% fuel, remainingDwellSec, progressKm, manualTrafficJam) across SYNC_ACTIVE_TRIPS", () => {
    const [td01, td02, td03] = loadAllMockTripInputs();
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([td01, td02]);
    engine.startAll();

    // Drive TD-02 until it enters DWELLING at stop 2
    for (let i = 0; i < 400; i += 1) {
      engine.step(0.1);
      if (engine.getVehicleState(td02.trip.tripId)!.status === "DWELLING") break;
    }

    // Mutate dynamic state on TD-01 and TD-02
    engine.triggerLowFuel(td02.trip.tripId);
    engine.toggleTrafficJam(td02.trip.tripId, true);
    engine.setTimeScale(1);
    engine.step(1.5); // Clamped to 0.25s -> remainingDwellSec = 4.75s

    const beforeSync = engine.getVehicleState(td02.trip.tripId)!;
    expect(beforeSync.status).toBe("DWELLING");
    expect(beforeSync.remainingDwellSec).toBeCloseTo(4.75, 2);
    expect(beforeSync.fuelLevelPct).toBe(10);
    expect(beforeSync.manualTrafficJam).toBe(true);

    // Simulate 30s live refresh: TD-02 stays (with backend DB initial fuel 86%), TD-01 removed, TD-03 added
    engine.syncActiveTrips([td02, td03], { dataSourceMode: "LIVE" });

    const afterSync = engine.getVehicleState(td02.trip.tripId)!;
    expect(afterSync.status).toBe("DWELLING");
    expect(afterSync.remainingDwellSec).toBeCloseTo(4.75, 2);
    expect(afterSync.progressKm).toBe(beforeSync.progressKm);
    expect(afterSync.currentStopOrder).toBe(beforeSync.currentStopOrder);
    expect(afterSync.fuelLevelPct).toBe(10);
    expect(afterSync.manualTrafficJam).toBe(true);

    expect(engine.getVehicleState(td01.trip.tripId)).toBeNull();
    const added = engine.getVehicleState(td03.trip.tripId)!;
    expect(added.status).toBe("IDLE");
    expect(added.progressKm).toBe(0);
    expect(added.currentStopOrder).toBe(1);
  });

  it("calculates congestion-aware 100m-segment ETA with +5s intermediate stops and +remainingDwellSec", () => {
    const td01 = loadMockTripInput(0); // Passes through HS-VGP-NX & HS-XLHN-ST
    const indexed = indexPolyline(td01.geometry.coordinates);
    const stops = td01.trip.stops;
    const stop2 = stops[1];
    const stop3 = stops[2];

    const offPeak = utc7(2026, 12, 3, 10, 0);
    const rushHour = utc7(2026, 12, 3, 7, 15);

    // Null when IDLE, COMPLETED, fuel <= 0, or already-passed stop
    expect(
      calculateEtaToStop({
        indexed,
        stops,
        targetStop: stop2,
        progressKm: 0,
        currentStopOrder: 1,
        status: "IDLE",
        remainingDwellSec: 0,
        fuelLevelPct: 95,
        avgSpeedKmh: 40,
        manualTrafficJam: false,
        simulatedEpochMs: offPeak,
      }),
    ).toBeNull();

    expect(
      calculateEtaToStop({
        indexed,
        stops,
        targetStop: stop2,
        progressKm: 1,
        currentStopOrder: 2,
        status: "RUNNING",
        remainingDwellSec: 0,
        fuelLevelPct: 0,
        avgSpeedKmh: 40,
        manualTrafficJam: false,
        simulatedEpochMs: offPeak,
      }),
    ).toBeNull();

    expect(
      calculateEtaToStop({
        indexed,
        stops,
        targetStop: stops[0],
        progressKm: 1,
        currentStopOrder: 2,
        status: "RUNNING",
        remainingDwellSec: 0,
        fuelLevelPct: 90,
        avgSpeedKmh: 40,
        manualTrafficJam: false,
        simulatedEpochMs: offPeak,
      }),
    ).toBeNull();

    // Off-peak vs rush-hour hotspot ETA inflation
    const etaOffPeak = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: 0,
      currentStopOrder: 2,
      status: "RUNNING",
      remainingDwellSec: 0,
      fuelLevelPct: 95,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: offPeak,
      hotspots: THUDUC_HOTSPOTS,
    })!;

    const etaRushHour = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: 0,
      currentStopOrder: 2,
      status: "RUNNING",
      remainingDwellSec: 0,
      fuelLevelPct: 95,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: rushHour,
      hotspots: THUDUC_HOTSPOTS,
    })!;

    const etaManualJam = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: 0,
      currentStopOrder: 2,
      status: "RUNNING",
      remainingDwellSec: 0,
      fuelLevelPct: 95,
      avgSpeedKmh: 40,
      manualTrafficJam: true,
      simulatedEpochMs: offPeak,
      hotspots: THUDUC_HOTSPOTS,
    })!;

    // Analytical off-peak ETA = (totalDistanceKm / 40) * 3600 + 5s (stop 2 intermediate)
    expect(etaOffPeak).toBe(Math.round((indexed.totalDistanceKm / 40) * 3600 + 5));
    expect(etaRushHour).toBeGreaterThan(etaOffPeak + 60);
    expect(etaManualJam).toBe(Math.round((indexed.totalDistanceKm / 8) * 3600 + 5));

    // While DWELLING at stop 2, ETA to stop 2 is 0 and ETA to stop 3 includes exact remainingDwellSec
    const etaAtCurrentStop = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop2,
      progressKm: stop2.distanceFromStartKm,
      currentStopOrder: 2,
      status: "DWELLING",
      remainingDwellSec: 4,
      fuelLevelPct: 90,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: offPeak,
    });
    expect(etaAtCurrentStop).toBe(0);

    const etaDwellingToNext = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: stop2.distanceFromStartKm,
      currentStopOrder: 2,
      status: "DWELLING",
      remainingDwellSec: 4,
      fuelLevelPct: 90,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: offPeak,
    })!;

    const etaDepartedToNext = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: stop2.distanceFromStartKm,
      currentStopOrder: 3,
      status: "RUNNING",
      remainingDwellSec: 0,
      fuelLevelPct: 90,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: offPeak,
    })!;

    expect(etaDwellingToNext - etaDepartedToNext).toBe(4);

    // Custom single-hotspot verification
    const customHotspots: TrafficHotspot[] = [];
    const etaNoHotspots = calculateEtaToStop({
      indexed,
      stops,
      targetStop: stop3,
      progressKm: 0,
      currentStopOrder: 2,
      status: "RUNNING",
      remainingDwellSec: 0,
      fuelLevelPct: 95,
      avgSpeedKmh: 40,
      manualTrafficJam: false,
      simulatedEpochMs: rushHour,
      hotspots: customHotspots,
    });
    expect(etaNoHotspots).toBe(etaOffPeak);
  });

  it("runs sim.worker runtime at 20Hz with fixed 2s real-time PING_TICK decoupled from 10x timeScale", () => {
    vi.useFakeTimers();

    const outbound: WorkerOutMessage[] = [];
    let mockPerfMs = 1000;
    let mockWallMs = utc7(2026, 12, 3, 10, 0);

    const runtime = createSimWorkerRuntime((msg) => outbound.push(msg), {
      initialSimulatedEpochMs: mockWallMs,
      timeScale: 10,
      enableSpeedVariation: false,
      perfNow: () => mockPerfMs,
      wallNow: () => mockWallMs,
    });

    runtime.handleMessage({
      type: "SYNC_ACTIVE_TRIPS",
      payload: { trips: loadAllMockTripInputs(), dataSourceMode: "MOCK" },
    });
    // Start only TD-01 and TD-02; leave TD-03 IDLE
    runtime.handleMessage({ type: "START_VEHICLE", payload: { tripId: "mock-trip-td-01" } });
    runtime.handleMessage({ type: "START_VEHICLE", payload: { tripId: "mock-trip-td-02" } });

    runtime.start();

    // Advance 6 seconds of real time in 50ms steps (120 sim ticks, 3 ping ticks)
    for (let i = 0; i < 120; i += 1) {
      mockPerfMs += 50;
      mockWallMs += 50;
      vi.advanceTimersByTime(50);
    }

    const pingTicks = outbound.filter((m) => m.type === "PING_TICK");
    // Must be exactly 3 real-time 2s pings (NOT 30 pings at 10x timeScale!)
    expect(pingTicks).toHaveLength(3);

    const lastPingBatch = pingTicks[pingTicks.length - 1];
    if (lastPingBatch.type === "PING_TICK") {
      // Only RUNNING/DWELLING buses are pinged (TD-01 & TD-02); TD-03 is IDLE
      expect(lastPingBatch.payload.pings).toHaveLength(2);
      expect(lastPingBatch.payload.snapshot.vehicles).toHaveLength(3);
      expect(lastPingBatch.payload.snapshot.routes).toHaveLength(3);

      // 8 core TelemetryPingPayload fields + 5 extended state/OSRM progress fields
      const payloadKeys = Object.keys(lastPingBatch.payload.pings[0]).sort();
      expect(payloadKeys).toEqual([
        "currentStopOrder",
        "dispatchPhase",
        "fuelLevelPct",
        "headingDeg",
        "lat",
        "lng",
        "progressKm",
        "remainingDwellSec",
        "speedKmh",
        "status",
        "totalDistanceKm",
        "tripId",
        "vehicleCode",
      ]);
    }

    // Jump to 07:15 inside worker -> must NOT inflate dtRealSec on next tick
    const progressBeforeJump = runtime.engine.getVehicleState("mock-trip-td-01")!.progressKm;
    runtime.handleMessage({ type: "JUMP_RUSH_HOUR", payload: { period: "MORNING" } });
    expect(runtime.engine.getVehicleState("mock-trip-td-01")!.progressKm).toBe(
      progressBeforeJump,
    );
    expect(formatUtc7Time(runtime.engine.getSimulatedEpochMs())).toBe("07:15");

    // Simulate a 5s background spike in perfNow -> clamped to 0.25s real
    const progressBeforeSpike = runtime.engine.getVehicleState("mock-trip-td-01")!.progressKm;
    mockPerfMs += 5000;
    mockWallMs += 5000;
    runtime.tickNow();
    const deltaAfterSpike =
      runtime.engine.getVehicleState("mock-trip-td-01")!.progressKm - progressBeforeSpike;
    expect(deltaAfterSpike).toBeLessThan(0.05);

    runtime.dispose();
  });

  it("keeps default sinusoidal speed variation bounded and preserves dwell state across pause/resume", () => {
    const td03 = loadMockTripInput(2); // Starts inside HS-NTTD (7.5 km/h), free flow 42 km/h
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 1,
      // Default enableSpeedVariation: true
    });
    engine.syncActiveTrips([td03]);

    // IDLE must strictly report 0 km/h
    expect(engine.getVehicleState(td03.trip.tripId)!.speedKmh).toBe(0);

    engine.startVehicle(td03.trip.tripId);
    for (let i = 0; i < 40; i += 1) {
      engine.step(0.25);
      const speed = engine.getVehicleState(td03.trip.tripId)!.speedKmh;
      expect(speed).toBeGreaterThanOrEqual(40.0);
      expect(speed).toBeLessThanOrEqual(44.0);
    }

    // Manual traffic jam stays strictly bounded around 8.0 km/h (and <= 12 km/h)
    engine.toggleTrafficJam(td03.trip.tripId, true);
    for (let i = 0; i < 20; i += 1) {
      engine.step(0.25);
      const speed = engine.getVehicleState(td03.trip.tripId)!.speedKmh;
      expect(speed).toBeGreaterThanOrEqual(7.3);
      expect(speed).toBeLessThanOrEqual(8.7);
    }
    engine.toggleTrafficJam(td03.trip.tripId, false);

    // Advance to stop 2 dwell, then pause mid-dwell and resume
    engine.setTimeScale(10);
    for (let i = 0; i < 400; i += 1) {
      engine.step(0.1);
      if (engine.getVehicleState(td03.trip.tripId)!.status === "DWELLING") break;
    }
    engine.setTimeScale(1);
    engine.step(0.25); // 4.75s remaining
    expect(engine.getVehicleState(td03.trip.tripId)!.status).toBe("DWELLING");

    engine.pauseVehicle(td03.trip.tripId);
    expect(engine.getVehicleState(td03.trip.tripId)!.status).toBe("PAUSED");
    expect(engine.getVehicleState(td03.trip.tripId)!.speedKmh).toBe(0);
    engine.step(0.25); // Must not count down while paused

    engine.startVehicle(td03.trip.tripId);
    const resumed = engine.getVehicleState(td03.trip.tripId)!;
    expect(resumed.status).toBe("DWELLING");
    expect(resumed.remainingDwellSec).toBeCloseTo(4.75, 2);
    expect(resumed.speedKmh).toBe(0);
  });

  it("preserves nextStopName and frozen ETA when paused mid-dwell at intermediate and terminal stops", () => {
    const td03 = loadMockTripInput(2); // 3 stops: NTTD -> MKCNC -> FPTU
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: false,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([td03]);
    engine.startVehicle(td03.trip.tripId);

    // Reach intermediate stop 2 dwell
    for (let i = 0; i < 400; i += 1) {
      engine.step(0.1);
      if (engine.getVehicleState(td03.trip.tripId)!.status === "DWELLING") break;
    }
    engine.setTimeScale(1);
    engine.step(0.25); // 4.75s remaining

    const beforePauseMid = engine.getVehicleState(td03.trip.tripId)!;
    expect(beforePauseMid.status).toBe("DWELLING");
    expect(beforePauseMid.nextStopName).toBe(td03.trip.stops[2].name);
    expect(beforePauseMid.etaToNextStopSec).toBeGreaterThan(60);

    engine.pauseVehicle(td03.trip.tripId);
    const pausedMid = engine.getVehicleState(td03.trip.tripId)!;
    expect(pausedMid.status).toBe("PAUSED");
    expect(pausedMid.speedKmh).toBe(0);
    expect(pausedMid.remainingDwellSec).toBe(0);
    expect(pausedMid.nextStopName).toBe(td03.trip.stops[2].name);
    expect(pausedMid.etaToNextStopSec).toBe(beforePauseMid.etaToNextStopSec);

    // Resume and drive to terminal stop 3 dwell
    engine.startVehicle(td03.trip.tripId);
    engine.setTimeScale(10);
    for (let i = 0; i < 600; i += 1) {
      engine.step(0.1);
      const st = engine.getVehicleState(td03.trip.tripId)!;
      if (st.status === "DWELLING" && st.currentStopOrder === 3) break;
    }

    const beforePauseTerm = engine.getVehicleState(td03.trip.tripId)!;
    expect(beforePauseTerm.status).toBe("DWELLING");
    expect(beforePauseTerm.nextStopName).toBeNull();
    expect(beforePauseTerm.etaToNextStopSec).toBeNull();

    engine.pauseVehicle(td03.trip.tripId);
    const pausedTerm = engine.getVehicleState(td03.trip.tripId)!;
    expect(pausedTerm.status).toBe("PAUSED");
    expect(pausedTerm.nextStopName).toBeNull();
    expect(pausedTerm.etaToNextStopSec).toBeNull();
  });

  it("never soft-locks on <28m closely spaced stops, coincident stops, mismatched stopDistancesKm, or shifted SYNC_ACTIVE_TRIPS", () => {
    const td03 = loadMockTripInput(2);
    const indexed = indexPolyline(td03.geometry.coordinates);
    const totalKm = indexed.totalDistanceKm;

    // 1) Closely spaced (<28m at 10x) AND coincident terminal stops (stop 3 & 4 both at totalKm)
    const denseTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-dense-coincident",
      fuelLevelPct: 100,
      stops: [
        { ...td03.trip.stops[0], stopOrder: 1, distanceFromStartKm: 0 },
        { ...td03.trip.stops[1], stopOrder: 2, distanceFromStartKm: 1.0 },
        { ...td03.trip.stops[1], stopOrder: 3, locationId: "LOC-NEAR", name: "Trạm sát kề", distanceFromStartKm: 1.015 },
        { ...td03.trip.stops[2], stopOrder: 4, locationId: "LOC-TERM-A", name: "Cổng trước FPTU", distanceFromStartKm: totalKm },
        { ...td03.trip.stops[2], stopOrder: 5, locationId: "LOC-TERM-B", name: "Bến cuối FPTU", distanceFromStartKm: totalKm },
      ],
    };
    const denseGeometry: RouteGeometry = {
      ...td03.geometry,
      stopVertexIndices: [0, 10, 11, td03.geometry.coordinates.length - 1, td03.geometry.coordinates.length - 1],
      stopDistancesKm: [0, 1.0, 1.015, totalKm, totalKm],
    };

    const denseEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: false,
      enableSpeedVariation: false,
    });
    denseEngine.syncActiveTrips([{ trip: denseTrip, geometry: denseGeometry }]);
    denseEngine.startVehicle(denseTrip.tripId);

    const dwelledOrders = new Set<number>();
    let terminalDwellSeen = false;
    for (let i = 0; i < 600; i += 1) {
      denseEngine.step(0.25);
      const st = denseEngine.getVehicleState(denseTrip.tripId)!;
      if (st.status === "DWELLING") {
        dwelledOrders.add(st.currentStopOrder);
        if (st.currentStopOrder === 5 && st.remainingDwellSec === TERMINAL_DWELL_SEC) {
          terminalDwellSeen = true;
        }
      }
      if (st.status === "COMPLETED") break;
    }

    expect(Array.from(dwelledOrders).sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
    expect(terminalDwellSeen).toBe(true);
    expect(denseEngine.getVehicleState(denseTrip.tripId)!.status).toBe("COMPLETED");

    // 2) Mismatched geometry.stopDistancesKm length + unaligned raw stop distances (> totalKm)
    const mismatchedTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-mismatched",
      fuelLevelPct: 100,
      stops: td03.trip.stops.map((s, idx) => ({
        ...s,
        distanceFromStartKm: idx === 2 ? totalKm + 5 : 0, // Bogus out-of-bounds raw distances
      })),
    };
    const mismatchedGeometry: RouteGeometry = {
      ...td03.geometry,
      stopVertexIndices: [0, td03.geometry.coordinates.length - 1],
      stopDistancesKm: [0, totalKm], // Length 2 != 3 stops
    };

    const mismatchEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: false,
      enableSpeedVariation: false,
    });
    mismatchEngine.syncActiveTrips([{ trip: mismatchedTrip, geometry: mismatchedGeometry }]);
    mismatchEngine.startVehicle(mismatchedTrip.tripId);

    for (let i = 0; i < 600; i += 1) {
      mismatchEngine.step(0.25);
      if (mismatchEngine.getVehicleState(mismatchedTrip.tripId)!.status === "COMPLETED") break;
    }
    expect(mismatchEngine.getVehicleState(mismatchedTrip.tripId)!.status).toBe("COMPLETED");

    // 3) SYNC_ACTIVE_TRIPS shifts target stop distance behind running vehicle progressKm
    const shiftEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: false,
      enableSpeedVariation: false,
    });
    shiftEngine.syncActiveTrips([td03]);
    shiftEngine.startVehicle(td03.trip.tripId);

    // Advance bus to ~2.0 km (still heading to stop 2 at ~2.51 km)
    for (let i = 0; i < 70; i += 1) {
      shiftEngine.step(0.25);
    }
    expect(shiftEngine.getVehicleState(td03.trip.tripId)!.progressKm).toBeGreaterThan(1.8);
    expect(shiftEngine.getVehicleState(td03.trip.tripId)!.currentStopOrder).toBe(2);

    // Refresh geometry where stop 2 now lies at 1.2 km (< current progressKm)
    const shiftedGeometry: RouteGeometry = {
      ...td03.geometry,
      stopDistancesKm: [0, 1.2, totalKm],
    };
    shiftEngine.syncActiveTrips([{ trip: td03.trip, geometry: shiftedGeometry }]);
    expect(shiftEngine.getVehicleState(td03.trip.tripId)!.currentStopOrder).toBe(3);

    for (let i = 0; i < 600; i += 1) {
      shiftEngine.step(0.25);
      if (shiftEngine.getVehicleState(td03.trip.tripId)!.status === "COMPLETED") break;
    }
    expect(shiftEngine.getVehicleState(td03.trip.tripId)!.status).toBe("COMPLETED");
  });

  it("handles Auto-Loop ON->OFF and PAUSE->REFUEL->START while halted at terminal with 0% fuel, and guards NaN ETA inputs", () => {
    const td03 = loadMockTripInput(2);
    const exactTripFuel = td03.geometry.totalDistanceKm * td03.trip.fuelCostPerKm;
    const termEmptyTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-term-toggle",
      fuelLevelPct: exactTripFuel,
    };

    const driveToHaltedTerminal = () => {
      const engine = new SimulationEngine({
        initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
        timeScale: 10,
        autoLoop: true,
        enableSpeedVariation: false,
      });
      engine.syncActiveTrips([{ trip: termEmptyTrip, geometry: td03.geometry }]);
      engine.startVehicle(termEmptyTrip.tripId);
      let sawZeroFuelTerminalDwell = false;
      for (let i = 0; i < 500; i += 1) {
        engine.step(0.25);
        const st = engine.getVehicleState(termEmptyTrip.tripId)!;
        if (st.status === "DWELLING" && st.currentStopOrder === 3 && st.fuelLevelPct === 0) {
          sawZeroFuelTerminalDwell = true;
        }
      }
      expect(sawZeroFuelTerminalDwell).toBe(true);
      const halted = engine.getVehicleState(termEmptyTrip.tripId)!;
      expect(halted.status).toBe("RUNNING");
      expect(halted.fuelLevelPct).toBe(0);
      expect(halted.speedKmh).toBe(0);
      expect(halted.nextStopName).toBeNull();
      return engine;
    };

    // Case A: Toggle Auto-Loop OFF while halted at terminal, then REFUEL_FULL -> transitions to COMPLETED
    const toggleEngine = driveToHaltedTerminal();
    toggleEngine.setAutoLoop(false);
    toggleEngine.refuelFull(termEmptyTrip.tripId);
    const completed = toggleEngine.getVehicleState(termEmptyTrip.tripId)!;
    expect(completed.status).toBe("COMPLETED");
    expect(completed.fuelLevelPct).toBe(100);
    expect(completed.speedKmh).toBe(0);

    // Case B: Pause while halted at terminal -> REFUEL_FULL -> START immediately loops to stop 1
    const pauseEngine = driveToHaltedTerminal();
    pauseEngine.pauseVehicle(termEmptyTrip.tripId);
    pauseEngine.refuelFull(termEmptyTrip.tripId);
    expect(pauseEngine.getVehicleState(termEmptyTrip.tripId)!.status).toBe("PAUSED");
    pauseEngine.startVehicle(termEmptyTrip.tripId);
    const looped = pauseEngine.getVehicleState(termEmptyTrip.tripId)!;
    expect(looped.status).toBe("RUNNING");
    expect(looped.progressKm).toBe(0);
    expect(looped.currentStopOrder).toBe(2);
    expect(looped.fuelLevelPct).toBe(100);

    // Case C: Non-finite fromKm / toKm never produce NaN in ETA calculation
    const indexed = indexPolyline(td03.geometry.coordinates);
    expect(calculateSegmentTravelSec(indexed, Number.NaN, 5, 40)).toBe(0);
    expect(calculateSegmentTravelSec(indexed, 0, Number.POSITIVE_INFINITY, 40)).toBe(0);
    expect(
      calculateEtaToStop({
        indexed,
        stops: td03.trip.stops,
        targetStop: td03.trip.stops[1],
        progressKm: Number.NaN,
        currentStopOrder: 2,
        status: "RUNNING",
        remainingDwellSec: 0,
        fuelLevelPct: 90,
        avgSpeedKmh: 40,
        manualTrafficJam: false,
        simulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      }),
    ).toBe(0);
  });

  it("normalizes F-BUS VNĐ/km fuelCostPerKm (4200/3200/2200) while preserving mock %/km and raw ActiveTrip field", () => {
    expect(resolveFuelBurnPctPerKm(4200)).toBeCloseTo(0.8, 6);
    expect(resolveFuelBurnPctPerKm(3500)).toBeCloseTo((3500 / 4200) * 0.8, 6);
    expect(resolveFuelBurnPctPerKm(3200)).toBeCloseTo((3200 / 4200) * 0.8, 6);
    expect(resolveFuelBurnPctPerKm(2200)).toBeCloseTo((2200 / 4200) * 0.8, 6);
    // Clamps extreme VNĐ/km values into [0.2, 2.5]
    expect(resolveFuelBurnPctPerKm(500)).toBe(0.2);
    expect(resolveFuelBurnPctPerKm(50000)).toBe(2.5);
    // Preserves direct %/km values (<= 20) and falls back to 0.8 on non-positive / NaN
    expect(resolveFuelBurnPctPerKm(0.8)).toBe(0.8);
    expect(resolveFuelBurnPctPerKm(1.5)).toBe(1.5);
    expect(resolveFuelBurnPctPerKm(20)).toBe(20);
    expect(resolveFuelBurnPctPerKm(0)).toBe(0.8);
    expect(resolveFuelBurnPctPerKm(-100)).toBe(0.8);
    expect(resolveFuelBurnPctPerKm(Number.NaN)).toBe(0.8);

    const td01 = loadMockTripInput(0);
    const runWithCost = (fuelCostPerKm: number) => {
      const trip: ActiveTrip = {
        ...td01.trip,
        tripId: `trip-vnd-${fuelCostPerKm}`,
        fuelCostPerKm,
        fuelLevelPct: 90.0,
      };
      const engine = new SimulationEngine({
        initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
        timeScale: 1,
        enableSpeedVariation: false,
      });
      engine.syncActiveTrips([{ trip, geometry: td01.geometry }]);
      engine.startVehicle(trip.tripId);
      for (let i = 0; i < 360; i += 1) {
        engine.step(0.25); // 90s @ 40km/h = 1.0 km
      }
      return {
        trip,
        progressKm: engine.getVehicleState(trip.tripId)!.progressKm,
        burned: 90.0 - engine.getInternalFuelLevelPct(trip.tripId)!,
      };
    };

    const bigBus = runWithCost(4200);
    const smallBus = runWithCost(2200);
    expect(bigBus.progressKm).toBeCloseTo(1.0, 5);
    expect(bigBus.burned).toBeCloseTo(0.8, 5);
    expect(bigBus.trip.fuelCostPerKm).toBe(4200); // Raw VNĐ/km preserved untouched
    expect(smallBus.burned).toBeCloseTo((2200 / 4200) * 0.8, 5);
    expect(smallBus.trip.fuelCostPerKm).toBe(2200);
  });

  it("enforces strict < 15.0% lowFuelWarning and clamps jammed/hotspot speeds <= 11.5 km/h (< 12.0 km/h)", () => {
    const td03 = loadMockTripInput(2);

    // 15.0% -> false, 14.9% -> true (strict < 15.0 matching F-BUS lowFuelAlert)
    const exact15Trip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-fuel-15-0",
      fuelLevelPct: 15.0,
    };
    const below15Trip: ActiveTrip = {
      ...td03.trip,
      tripId: "trip-fuel-14-9",
      fuelLevelPct: 14.9,
    };

    const fuelEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      enableSpeedVariation: false,
    });
    fuelEngine.syncActiveTrips([
      { trip: exact15Trip, geometry: td03.geometry },
      { trip: below15Trip, geometry: td03.geometry },
    ]);

    expect(fuelEngine.getVehicleState("trip-fuel-15-0")!.fuelLevelPct).toBe(15);
    expect(fuelEngine.getVehicleState("trip-fuel-15-0")!.lowFuelWarning).toBe(false);
    expect(fuelEngine.getVehicleState("trip-fuel-14-9")!.fuelLevelPct).toBe(14.9);
    expect(fuelEngine.getVehicleState("trip-fuel-14-9")!.lowFuelWarning).toBe(true);

    // High-threshold hotspot (11.8 km/h) with sinusoidal variation must stay <= 11.5 (< 12.0)
    const borderlineHotspot: TrafficHotspot = {
      id: "HS-BORDERLINE",
      name: "Borderline Jam",
      lat: td03.trip.stops[0].lat,
      lng: td03.trip.stops[0].lng,
      radiusMeters: 2000,
      congestedSpeedKmh: 11.8,
    };
    const jamEngine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 7, 15), // Morning rush hour
      hotspots: [borderlineHotspot],
      enableSpeedVariation: true,
    });
    jamEngine.syncActiveTrips([td03]);
    jamEngine.startVehicle(td03.trip.tripId);

    for (let i = 0; i < 80; i += 1) {
      jamEngine.step(0.25);
      const st = jamEngine.getVehicleState(td03.trip.tripId)!;
      expect(st.speedKmh).toBeLessThanOrEqual(CONGESTED_SPEED_CAP_KMH);
      expect(st.speedKmh).toBeLessThan(12.0);
    }
  });

  it("reverses direction for true round-trip Auto-Loop (forward -> return -> forward) and preserves return leg across syncActiveTrips", () => {
    const td03 = loadMockTripInput(2); // NTTD -> MKCNC -> FPTU
    const returnKey = "LOC-FPTU>LOC-MKCNC>LOC-NTTD";
    const returnGeometry = getCachedRouteGeometry(returnKey);
    expect(returnGeometry).not.toBeNull();

    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 10, 0),
      timeScale: 10,
      autoLoop: true,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([{ ...td03, returnGeometry: returnGeometry! }]);
    engine.startVehicle(td03.trip.tripId);

    // Step until the bus completes the forward leg and flips to TD-03-OUT
    let enteredReturnLeg = false;
    for (let i = 0; i < 600; i += 1) {
      engine.step(0.25);
      const st = engine.getVehicleState(td03.trip.tripId)!;
      if (st.routeCode === "TD-03-OUT") {
        enteredReturnLeg = true;
        // Must start return leg at FPTU (not teleported back to NTTD)
        expect(st.progressKm).toBe(0);
        expect(st.currentStopOrder).toBe(2);
        expect(st.nextStopName).toBe(THUDUC_STOPS_BY_ID["LOC-MKCNC"].name);
        expect(
          haversineKm(
            st.lat,
            st.lng,
            THUDUC_STOPS_BY_ID["LOC-FPTU"].lat,
            THUDUC_STOPS_BY_ID["LOC-FPTU"].lng,
          ),
        ).toBeLessThan(0.2);
        break;
      }
    }
    expect(enteredReturnLeg).toBe(true);

    // Advance mid-way along the return leg, then simulate a 60s LIVE syncActiveTrips refresh
    engine.step(0.25);
    engine.step(0.25);
    const midReturnBeforeSync = engine.getVehicleState(td03.trip.tripId)!;
    expect(midReturnBeforeSync.progressKm).toBeGreaterThan(0);
    expect(midReturnBeforeSync.routeCode).toBe("TD-03-OUT");

    engine.syncActiveTrips([{ ...td03, returnGeometry: returnGeometry! }]);
    const midReturnAfterSync = engine.getVehicleState(td03.trip.tripId)!;
    expect(midReturnAfterSync.routeCode).toBe("TD-03-OUT");
    expect(midReturnAfterSync.progressKm).toBeCloseTo(midReturnBeforeSync.progressKm, 6);
    expect(engine.getSnapshot().routes[0]?.stops.map((s) => s.locationId)).toEqual([
      "LOC-FPTU",
      "LOC-MKCNC",
      "LOC-NTTD",
    ]);

    // Continue stepping until the bus completes the return leg and flips back to forward TD-03
    let returnedToForwardLeg = false;
    for (let i = 0; i < 600; i += 1) {
      engine.step(0.25);
      const st = engine.getVehicleState(td03.trip.tripId)!;
      if (st.routeCode === "TD-03") {
        returnedToForwardLeg = true;
        expect(st.progressKm).toBe(0);
        expect(st.currentStopOrder).toBe(2);
        expect(
          haversineKm(
            st.lat,
            st.lng,
            THUDUC_STOPS_BY_ID["LOC-NTTD"].lat,
            THUDUC_STOPS_BY_ID["LOC-NTTD"].lng,
          ),
        ).toBeLessThan(0.2);
        break;
      }
    }
    expect(returnedToForwardLeg).toBe(true);

    // Flip to return leg again, then verify restartVehicle resets back to forward leg
    for (let i = 0; i < 600; i += 1) {
      engine.step(0.25);
      if (engine.getVehicleState(td03.trip.tripId)!.routeCode === "TD-03-OUT") break;
    }
    expect(engine.getVehicleState(td03.trip.tripId)!.routeCode).toBe("TD-03-OUT");

    engine.restartVehicle(td03.trip.tripId);
    const restarted = engine.getVehicleState(td03.trip.tripId)!;
    expect(restarted.routeCode).toBe("TD-03");
    expect(restarted.progressKm).toBe(0);
    expect(restarted.currentStopOrder).toBe(2);
    expect(engine.getSnapshot().routes[0]?.stops.map((s) => s.locationId)).toEqual([
      "LOC-NTTD",
      "LOC-MKCNC",
      "LOC-FPTU",
    ]);
  });

  it("derives clean return routeCode and routeName variants for IN/OUT, TD-*, and LEGACY routes", () => {
    expect(buildReturnRouteCode("FB-01-IN")).toBe("FB-01-OUT");
    expect(buildReturnRouteCode("FB-01-OUT")).toBe("FB-01-IN");
    expect(buildReturnRouteCode("FB-01E-IN")).toBe("FB-01E-OUT");
    expect(buildReturnRouteCode("TD-02")).toBe("TD-02-OUT");
    expect(buildReturnRouteCode("LEGACY")).toBe("LEGACY");

    const stops = MOCK_ACTIVE_TRIPS[0].stops;
    const reversed = [...stops].reverse();
    expect(buildReturnRouteName("Vinhomes Grand Park – Suối Tiên – FPTU", reversed)).toBe(
      "FPTU – Suối Tiên – Vinhomes Grand Park",
    );
    expect(buildReturnRouteName("KTX Khu B → FPTU", reversed)).toBe("FPTU → KTX Khu B");
  });

  it("auto-dispatches buses on DB departure time and automatically returns to origin depot after the operating window", () => {
    const td03 = loadMockTripInput(2); // NTTD -> MKCNC -> FPTU
    const returnGeometry = getCachedRouteGeometry("LOC-FPTU>LOC-MKCNC>LOC-NTTD")!;
    const departureIso = new Date(utc7(2026, 12, 3, 19, 30)).toISOString();
    const scheduledTrip: ActiveTrip = {
      ...td03.trip,
      tripId: "scheduled-td-03",
      departureTime: departureIso,
    };

    // Start 1 minute BEFORE scheduled departure (19:29 UTC+7)
    const engine = new SimulationEngine({
      initialSimulatedEpochMs: utc7(2026, 12, 3, 19, 29),
      timeScale: 10,
      autoLoop: true,
      autoSchedule: true,
      enableSpeedVariation: false,
    });
    engine.syncActiveTrips([
      {
        trip: scheduledTrip,
        geometry: td03.geometry,
        returnGeometry,
        scheduleWindowsUtc7: buildScheduleWindowsFromDepartures([departureIso], 45),
      },
    ]);

    // 1. Before 19:30 -> waits IDLE at origin depot (NTTD) with nextDepartureTimeLabel "19:30"
    const beforeDep = engine.getVehicleState(scheduledTrip.tripId)!;
    expect(beforeDep.status).toBe("IDLE");
    expect(beforeDep.progressKm).toBe(0);
    expect(beforeDep.nextDepartureTimeLabel).toBe("19:30");
    expect(beforeDep.returningToDepot).toBe(false);

    // 2. Step 70 simulated seconds (28 ticks * 0.25s * 10x) -> crosses 19:30 -> auto-starts WITHOUT startVehicle()!
    for (let i = 0; i < 28; i += 1) {
      engine.step(0.25);
    }
    const afterDep = engine.getVehicleState(scheduledTrip.tripId)!;
    expect(afterDep.status).toBe("RUNNING");
    expect(afterDep.progressKm).toBeGreaterThan(0);
    expect(afterDep.returningToDepot).toBe(false);
    expect(afterDep.scheduledWindowLabel).toBe("19:30–20:15");

    // 3. Advance clock past the operating window (20:16 UTC+7) while bus is mid-route
    engine.setSimulatedEpochMs(utc7(2026, 12, 3, 20, 16));
    const returningState = engine.getVehicleState(scheduledTrip.tripId)!;
    expect(returningState.status).toBe("RUNNING");
    expect(returningState.returningToDepot).toBe(true);
    expect(returningState.routeCode).toBe("TD-03-OUT");
    expect(returningState.nextStopName).toBe(THUDUC_STOPS_BY_ID["LOC-NTTD"].name);

    // 4. Step until the bus finishes driving back to its original departure depot (NTTD) and parks
    let parkedAtDepot = false;
    for (let i = 0; i < 400; i += 1) {
      engine.step(0.25);
      const st = engine.getVehicleState(scheduledTrip.tripId)!;
      if (st.status === "IDLE") {
        parkedAtDepot = true;
        expect(st.returningToDepot).toBe(false);
        expect(st.routeCode).toBe("TD-03");
        expect(st.progressKm).toBe(0);
        expect(
          haversineKm(
            st.lat,
            st.lng,
            THUDUC_STOPS_BY_ID["LOC-NTTD"].lat,
            THUDUC_STOPS_BY_ID["LOC-NTTD"].lng,
          ),
        ).toBeLessThan(0.2);
        break;
      }
    }
    expect(parkedAtDepot).toBe(true);
  });

  it("picks the currently active DB trip slot for a vehicle at simulated time", () => {
    const base = MOCK_ACTIVE_TRIPS[0];
    const morningTrip: ActiveTrip = {
      ...base,
      tripId: "trip-morning",
      routeCode: "FB-05-IN",
      departureTime: new Date(utc7(2026, 12, 4, 6, 45)).toISOString(),
    };
    const eveningTrip: ActiveTrip = {
      ...base,
      tripId: "trip-evening",
      routeCode: "FB-05-OUT",
      departureTime: new Date(utc7(2026, 12, 3, 19, 35)).toISOString(),
    };

    expect(
      pickScheduledTripForVehicle([morningTrip, eveningTrip], utc7(2026, 12, 3, 7, 15))?.tripId,
    ).toBe("trip-morning");
    expect(
      pickScheduledTripForVehicle([morningTrip, eveningTrip], utc7(2026, 12, 3, 19, 45))?.tripId,
    ).toBe("trip-evening");
  });
});
