import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildRouteKey, THUDUC_STOPS_BY_ID } from "@/data/thuduc-stops";
import { computePassengerStopMetrics } from "@/engine/eta";
import { SimulationEngine, TERMINAL_DWELL_SEC } from "@/engine/physics";
import { indexPolyline } from "@/engine/polyline";
import { createFleetSyncController } from "@/hooks/useFleetEmbedSync";
import { resolveScheduledLiveTripsAtEpoch } from "@/hooks/useSimulationController";
import { buildFleetSnapshotFromFbusPayload, STALE_TELEMETRY_MS } from "@/lib/fbusLiveFallback";
import {
  clearMemoryFleetSnapshot,
  readFleetSnapshot,
  writeFleetSnapshot,
} from "@/lib/fleetStore";
import { applyGeometryStopDistances, getCachedRouteGeometry } from "@/lib/osrm";
import type { ActiveTrip, FleetSnapshot, VehicleSimState } from "@/types/telemetry";

function makeFb04InTrip(tripId: string, departureIso: string): ActiveTrip {
  const mkcnc = THUDUC_STOPS_BY_ID["LOC-MKCNC"];
  const fptu = THUDUC_STOPS_BY_ID["LOC-FPTU"];
  return {
    tripId,
    routeCode: "FB-04-IN",
    routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
    vehicleCode: "17",
    avgSpeedKmh: 44.6,
    fuelCostPerKm: 2800,
    fuelLevelPct: 84,
    departureTime: departureIso,
    stops: [
      { ...mkcnc, stopOrder: 1, distanceFromStartKm: 0 },
      // DB declares 3.5 km even though real OSRM polyline via FPTU roundabout is ~4.0875 km
      { ...fptu, stopOrder: 2, distanceFromStartKm: 3.5 },
    ],
  };
}

describe("Live GPS <-> F-BUS protocol, OSRM arrival, staleness & production storage", () => {
  beforeEach(() => {
    clearMemoryFleetSnapshot();
  });

  it("projects Xe 17 (FB-04-IN) onto full 4.09km OSRM polyline and never triggers premature arrival before roundabout", () => {
    const nowMs = Date.parse("2026-12-03T15:05:00.000Z");
    const geom = getCachedRouteGeometry("LOC-MKCNC>LOC-FPTU");
    expect(geom).not.toBeNull();
    if (!geom) return;
    expect(geom.totalDistanceKm).toBeGreaterThan(4.0);

    const payload = {
      trips: [
        {
          tripId: "xe17-fb04-in",
          routeCode: "FB-04-IN",
          routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
          vehicleCode: "17",
          avgSpeedKmh: 44.6,
          fuelCostPerKm: 2800,
          lat: 10.839765,
          lng: 106.810522,
          speedKmh: 44.6,
          fuelLevelPct: 82,
          currentStopOrder: 2,
          headingDeg: 112,
          hasLiveTelemetry: true,
          departureTime: "2026-12-03T15:00:00.000Z",
          telemetryUpdatedAt: new Date(nowMs - 2000).toISOString(),
          stops: [
            {
              stopOrder: 1,
              locationId: "LOC-MKCNC",
              name: "Ga Metro Khu CNC",
              kind: "METRO_STATION",
              lat: 10.855,
              lng: 106.7897,
              distanceFromStartKm: 0,
            },
            {
              stopOrder: 2,
              locationId: "LOC-FPTU",
              name: "FPTU Campus",
              kind: "CAMPUS",
              lat: 10.8411,
              lng: 106.8099,
              distanceFromStartKm: 3.5, // shorter DB distance
            },
          ],
        },
      ],
    };

    const snap = buildFleetSnapshotFromFbusPayload(payload, nowMs);
    expect(snap).not.toBeNull();
    if (!snap) return;

    const xe17 = snap.vehicles[0];
    expect(xe17.totalDistanceKm).toBeCloseTo(geom.totalDistanceKm, 2);
    expect(xe17.progressKm).toBeCloseTo(3.49, 1);
    expect(xe17.progressKm).toBeLessThan(xe17.totalDistanceKm - 0.5);
    expect(xe17.status).toBe("RUNNING");
    expect(xe17.etaToNextStopSec).not.toBeNull();
    expect(xe17.etaToNextStopSec!).toBeGreaterThan(35);

    const indexed = indexPolyline(geom.coordinates);
    const alignedStops = applyGeometryStopDistances(snap.routes[0].stops, geom);

    // Still moving ~598m along OSRM roundabout -> MUST NOT have arrived
    const midRoundabout = computePassengerStopMetrics({
      indexed,
      stops: alignedStops,
      vehicleLat: xe17.lat,
      vehicleLng: xe17.lng,
      progressKm: xe17.progressKm,
      currentStopOrder: xe17.currentStopOrder,
      status: xe17.status,
      dispatchPhase: xe17.dispatchPhase,
      speedKmh: xe17.speedKmh,
      remainingDwellSec: 0,
      fuelLevelPct: xe17.fuelLevelPct,
      avgSpeedKmh: 44.6,
      manualTrafficJam: false,
      simulatedEpochMs: nowMs,
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(midRoundabout.hasArrivedAtAlight).toBe(false);
    expect(midRoundabout.distanceToAlightMeters!).toBeGreaterThan(500);

    // Moving at 30m before terminal -> approaching, STILL not arrived while speedKmh > 0
    const movingClose = computePassengerStopMetrics({
      indexed,
      stops: alignedStops,
      vehicleLat: alignedStops[1].lat,
      vehicleLng: alignedStops[1].lng,
      progressKm: geom.totalDistanceKm - 0.03,
      currentStopOrder: 2,
      status: "RUNNING",
      dispatchPhase: "IN_SERVICE",
      speedKmh: 28,
      remainingDwellSec: 0,
      fuelLevelPct: 80,
      avgSpeedKmh: 44.6,
      manualTrafficJam: false,
      simulatedEpochMs: nowMs,
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(movingClose.isApproachingAlight).toBe(true);
    expect(movingClose.hasArrivedAtAlight).toBe(false);

    // Stopped at terminal (DWELLING / speedKmh = 0) -> arrived!
    const stoppedAtTerminal = computePassengerStopMetrics({
      indexed,
      stops: alignedStops,
      vehicleLat: alignedStops[1].lat,
      vehicleLng: alignedStops[1].lng,
      progressKm: geom.totalDistanceKm,
      currentStopOrder: 2,
      status: "DWELLING",
      dispatchPhase: "IN_SERVICE",
      speedKmh: 0,
      remainingDwellSec: 8,
      fuelLevelPct: 80,
      avgSpeedKmh: 44.6,
      manualTrafficJam: false,
      simulatedEpochMs: nowMs,
      boardStopOrder: 1,
      alightStopOrder: 2,
    });
    expect(stoppedAtTerminal.hasArrivedAtAlight).toBe(true);
  });

  it("drives Xe 17 to 100% of OSRM polyline, emits final COMPLETED speed=0 ping, and locks rollover until finished", () => {
    const depIso = "2026-12-03T15:00:00.000Z";
    const depMs = Date.parse(depIso);
    const geom = getCachedRouteGeometry("LOC-MKCNC>LOC-FPTU")!;
    const trip1 = makeFb04InTrip("xe17-slot-1", depIso);
    const trip2 = makeFb04InTrip("xe17-slot-2", "2026-12-03T15:30:00.000Z");

    // Start near 3.49km (past DB 3.5km duration!) and verify rollover stays locked on trip1
    const nowPastDbDurationMs = depMs + 310_000; // > 3.5km/44.6kmh = 282s
    const activeRunningXe17: VehicleSimState = {
      tripId: trip1.tripId,
      vehicleCode: "17",
      routeCode: "FB-04-IN",
      routeName: trip1.routeName,
      lat: 10.839765,
      lng: 106.810522,
      speedKmh: 44.6,
      fuelLevelPct: 82,
      currentStopOrder: 2,
      headingDeg: 112,
      nextStopName: "FPTU Campus",
      status: "RUNNING",
      dispatchPhase: "IN_SERVICE",
      remainingDwellSec: 0,
      progressKm: 3.49,
      totalDistanceKm: geom.totalDistanceKm,
      manualTrafficJam: false,
      inRushHourHotspotId: null,
      lowFuelWarning: false,
      etaToNextStopSec: 48,
      updatedAtMs: nowPastDbDurationMs,
    };

    const lockedSelection = resolveScheduledLiveTripsAtEpoch(
      [trip1],
      [trip1, trip2],
      [],
      {},
      nowPastDbDurationMs,
      true,
      { activeVehicles: [activeRunningXe17] },
    );
    expect(lockedSelection[0].tripId).toBe(trip1.tripId);

    // Run SimulationEngine to end of OSRM polyline + terminal dwell
    const engine = new SimulationEngine({
      realWorldMode: true,
      initialSimulatedEpochMs: depMs,
      enableSpeedVariation: false,
      enableTrafficLights: false,
    });
    engine.syncActiveTrips(
      [
        {
          trip: { ...trip1, stops: applyGeometryStopDistances(trip1.stops, geom) },
          geometry: geom,
        },
      ],
      { dataSourceMode: "LIVE", nowMs: depMs },
    );

    // Step in 0.25s increments until bus completes the full 4.0875km + 10s dwell
    let tMs = depMs;
    let reachedDwellAtEnd = false;
    let sawCompletedTerminalPing = false;
    for (let step = 0; step < 2000; step += 1) {
      tMs += 250;
      engine.step(0.25, tMs);
      const st = engine.getVehicleState(trip1.tripId)!;
      if (st.status === "DWELLING") {
        expect(st.progressKm).toBeCloseTo(geom.totalDistanceKm, 4);
        expect(st.speedKmh).toBe(0);
        reachedDwellAtEnd = true;
      }
      if (reachedDwellAtEnd && st.dispatchPhase === "DEPOT_IDLE") {
        const pings = engine.getActivePingPayloads();
        const completedPing = pings.find((p) => p.tripId === trip1.tripId);
        expect(completedPing).toBeDefined();
        expect(completedPing?.status).toBe("COMPLETED");
        expect(completedPing?.speedKmh).toBe(0);
        expect(completedPing?.progressKm).toBeCloseTo(geom.totalDistanceKm, 4);
        expect(completedPing?.totalDistanceKm).toBeCloseTo(geom.totalDistanceKm, 4);
        sawCompletedTerminalPing = true;
        break;
      }
    }
    expect(reachedDwellAtEnd).toBe(true);
    expect(sawCompletedTerminalPing).toBe(true);
    expect(TERMINAL_DWELL_SEC).toBe(10);
  });

  it("clears stale >90s telemetry to IDLE and keeps OSRM ETA non-null when stopped briefly at red light", () => {
    const nowMs = Date.parse("2026-12-03T15:10:00.000Z");
    const geom = getCachedRouteGeometry("LOC-MKCNC>LOC-FPTU")!;
    const midPt = geom.coordinates[Math.floor(geom.coordinates.length / 2)];

    const payload = {
      trips: [
        // Xe 02: stale > 90s with speed 0 -> must downgrade to IDLE, never stuck RUNNING
        {
          tripId: "xe02-stale",
          routeCode: "FB-04-IN",
          routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
          vehicleCode: "02",
          avgSpeedKmh: 38,
          fuelCostPerKm: 3200,
          lat: midPt[1],
          lng: midPt[0],
          speedKmh: 0,
          fuelLevelPct: 80,
          currentStopOrder: 2,
          headingDeg: 90,
          hasLiveTelemetry: true,
          status: "RUNNING",
          dispatchPhase: "IN_SERVICE",
          departureTime: "2026-12-03T15:00:00.000Z",
          telemetryUpdatedAt: new Date(nowMs - STALE_TELEMETRY_MS - 15_000).toISOString(),
          stops: [
            {
              stopOrder: 1,
              locationId: "LOC-MKCNC",
              name: "Ga Metro Khu CNC",
              kind: "METRO_STATION",
              lat: 10.855,
              lng: 106.7897,
              distanceFromStartKm: 0,
            },
            {
              stopOrder: 2,
              locationId: "LOC-FPTU",
              name: "FPTU Campus",
              kind: "CAMPUS",
              lat: 10.8411,
              lng: 106.8099,
              distanceFromStartKm: 3.5,
            },
          ],
        },
        // Xe 03: fresh RUNNING at red light (speedKmh = 0) -> ETA stays non-null via avgSpeedKmh
        {
          tripId: "xe03-redlight",
          routeCode: "FB-04-IN",
          routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
          vehicleCode: "03",
          avgSpeedKmh: 38,
          fuelCostPerKm: 3200,
          lat: midPt[1],
          lng: midPt[0],
          speedKmh: 0,
          fuelLevelPct: 75,
          currentStopOrder: 2,
          headingDeg: 90,
          hasLiveTelemetry: true,
          status: "RUNNING",
          dispatchPhase: "IN_SERVICE",
          departureTime: "2026-12-03T15:00:00.000Z",
          telemetryUpdatedAt: new Date(nowMs - 2000).toISOString(),
          stops: [
            {
              stopOrder: 1,
              locationId: "LOC-MKCNC",
              name: "Ga Metro Khu CNC",
              kind: "METRO_STATION",
              lat: 10.855,
              lng: 106.7897,
              distanceFromStartKm: 0,
            },
            {
              stopOrder: 2,
              locationId: "LOC-FPTU",
              name: "FPTU Campus",
              kind: "CAMPUS",
              lat: 10.8411,
              lng: 106.8099,
              distanceFromStartKm: 3.5,
            },
          ],
        },
      ],
    };

    const snap = buildFleetSnapshotFromFbusPayload(payload, nowMs)!;
    const xe02 = snap.vehicles.find((v) => v.vehicleCode === "02")!;
    const xe03 = snap.vehicles.find((v) => v.vehicleCode === "03")!;

    expect(xe02.status).toBe("IDLE");
    expect(xe02.dispatchPhase).toBe("DEPOT_IDLE");
    expect(xe02.speedKmh).toBe(0);
    expect(xe02.lat).toBeCloseTo(10.8411, 4);
    expect(xe02.lng).toBeCloseTo(106.8099, 4);

    expect(xe03.status).toBe("RUNNING");
    expect(xe03.speedKmh).toBe(0);
    expect(xe03.etaToNextStopSec).not.toBeNull();
    expect(xe03.etaToNextStopSec!).toBeGreaterThan(0);
  });

  it("preserves FPTU Campus depot coordinates when F-BUS backend returns DEPOT_IDLE for IN routes (Xe 17 FB-04-IN)", () => {
    const nowMs = Date.parse("2026-12-03T16:21:43.000Z");
    const payload = {
      trips: [
        {
          tripId: "xe17-depot-idle",
          routeCode: "FB-04-IN",
          routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
          vehicleCode: "17",
          avgSpeedKmh: 44.6,
          fuelCostPerKm: 2800,
          lat: 10.8411,
          lng: 106.8099,
          speedKmh: null,
          fuelLevelPct: 90,
          currentStopOrder: 1,
          headingDeg: 0,
          hasLiveTelemetry: false,
          status: "IDLE",
          dispatchPhase: "DEPOT_IDLE",
          departureTime: "2026-12-03T23:55:00.000Z",
          telemetryUpdatedAt: null,
          stops: [
            {
              stopOrder: 1,
              locationId: "LOC-MKCNC",
              name: "Ga Metro Khu CNC",
              kind: "METRO_STATION",
              lat: 10.8589894,
              lng: 106.7888364,
              distanceFromStartKm: 0,
            },
            {
              stopOrder: 2,
              locationId: "LOC-FPTU",
              name: "FPTU Campus",
              kind: "CAMPUS",
              lat: 10.8411,
              lng: 106.8099,
              distanceFromStartKm: 3.5,
            },
          ],
        },
      ],
    };

    const snap = buildFleetSnapshotFromFbusPayload(payload, nowMs)!;
    const xe17 = snap.vehicles[0];
    expect(xe17.status).toBe("IDLE");
    expect(xe17.dispatchPhase).toBe("DEPOT_IDLE");
    expect(xe17.lat).toBeCloseTo(10.8411, 4);
    expect(xe17.lng).toBeCloseTo(106.8099, 4);
  });

  it("never uses memory storage on production when Redis is not configured", async () => {
    const sampleSnapshot: FleetSnapshot = {
      writerId: "studio-1",
      simulatedTimeIso: "2026-12-03T15:00:00.000Z",
      timeScale: 1,
      isRushHour: false,
      dataSourceMode: "LIVE",
      routes: [],
      vehicles: [],
      updatedAtIso: "2026-12-03T15:00:00.000Z",
    };

    const writeRes = await writeFleetSnapshot(sampleSnapshot, {
      nodeEnv: "production",
      redisClient: null,
    });
    expect(writeRes.ok).toBe(true);
    if (writeRes.ok) {
      expect(writeRes.storage).toBe("fbus-live");
      expect(writeRes.persisted).toBe(false);
    }

    const readRes = await readFleetSnapshot({
      nodeEnv: "production",
      redisClient: null,
    });
    expect(readRes.storage).toBe("fbus-live");
    expect(readRes.snapshot).toBeNull();
  });

  it("disables BroadcastChannel when /embed?source=live reader runs in strict shared-state mode", async () => {
    const createChannel = vi.fn(() => null);
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ snapshot: null, storage: "fbus-live" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const controller = createFleetSyncController({
      role: "reader",
      endpoint: "/api/fleet/state?source=live",
      disableBroadcastChannel: true,
      createChannel,
      fetchImpl,
      pollIntervalMs: 60_000,
    });

    controller.start();
    await new Promise((r) => setTimeout(r, 10));
    controller.dispose();

    expect(createChannel).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/fleet/state?source=live",
      expect.objectContaining({ method: "GET" }),
    );
    expect(buildRouteKey([THUDUC_STOPS_BY_ID["LOC-MKCNC"], THUDUC_STOPS_BY_ID["LOC-FPTU"]])).toBe(
      "LOC-MKCNC>LOC-FPTU",
    );
  });

  it("includes spare Xe 19 and Xe 20 as STANDBY_DEPOT when unassigned and immediately runs them when assigned a trip", () => {
    const nowMs = Date.parse("2026-12-03T15:02:00.000Z");
    const catalog = [
      {
        id: "v17",
        vehicleCode: "17",
        licensePlate: "51B-203.17",
        capacity: 16,
        avgSpeedKmh: 44.6,
        fuelCostPerKm: 2800,
        fuelLevelPct: 90,
      },
      {
        id: "v19",
        vehicleCode: "19",
        licensePlate: "51B-203.19",
        capacity: 45,
        avgSpeedKmh: 38,
        fuelCostPerKm: 4200,
        fuelLevelPct: 98,
      },
      {
        id: "v20",
        vehicleCode: "20",
        licensePlate: "51B-203.20",
        capacity: 29,
        avgSpeedKmh: 40,
        fuelCostPerKm: 3200,
        fuelLevelPct: 98,
      },
    ];

    // 1. Unassigned Xe 19 & 20 -> appear as STANDBY_DEPOT parked at FPTU Campus bays
    const standbySnap = buildFleetSnapshotFromFbusPayload(
      {
        trips: [
          {
            tripId: "xe17-t1",
            routeCode: "FB-04-IN",
            routeName: "Feeder Ga Metro Khu CNC -> FPTU Campus",
            vehicleCode: "17",
            avgSpeedKmh: 44.6,
            fuelCostPerKm: 2800,
            lat: 10.8411,
            lng: 106.8099,
            hasLiveTelemetry: false,
            status: "IDLE",
            dispatchPhase: "DEPOT_IDLE",
            departureTime: "2026-12-03T18:00:00.000Z",
            stops: makeFb04InTrip("xe17-t1", "2026-12-03T18:00:00.000Z").stops,
          },
        ],
        vehicles: catalog,
      },
      nowMs,
    )!;

    expect(standbySnap.vehicles.map((v) => v.vehicleCode)).toEqual(["17", "19", "20"]);
    const xe19Standby = standbySnap.vehicles.find((v) => v.vehicleCode === "19")!;
    const xe20Standby = standbySnap.vehicles.find((v) => v.vehicleCode === "20")!;
    expect(xe19Standby.dispatchPhase).toBe("STANDBY_DEPOT");
    expect(xe19Standby.isStandby).toBe(true);
    expect(xe20Standby.dispatchPhase).toBe("STANDBY_DEPOT");
    expect(xe20Standby.isStandby).toBe(true);

    // 2. As soon as Admin dispatches Xe 19 to a live backup trip -> leaves STANDBY_DEPOT & starts running + pinging
    const xe19Trip: ActiveTrip = {
      ...makeFb04InTrip("xe19-backup-trip", "2026-12-03T15:00:00.000Z"),
      vehicleCode: "19",
      avgSpeedKmh: 38,
    };
    const geom = getCachedRouteGeometry("LOC-MKCNC>LOC-FPTU")!;

    const scheduledWithBackup = resolveScheduledLiveTripsAtEpoch(
      [xe19Trip],
      [xe19Trip],
      catalog,
      {},
      nowMs,
      true,
      { activeVehicles: [xe19Standby] },
    );
    expect(scheduledWithBackup.find((t) => t.vehicleCode === "19")?.tripId).toBe(
      "xe19-backup-trip",
    );
    expect(scheduledWithBackup.find((t) => t.vehicleCode === "19")?.isStandby).toBeFalsy();
    expect(scheduledWithBackup.find((t) => t.vehicleCode === "20")?.isStandby).toBe(true);

    const engine = new SimulationEngine({
      realWorldMode: true,
      initialSimulatedEpochMs: nowMs,
      enableSpeedVariation: false,
      enableTrafficLights: false,
    });
    engine.syncActiveTrips(
      [
        {
          trip: { ...xe19Trip, stops: applyGeometryStopDistances(xe19Trip.stops, geom) },
          geometry: geom,
        },
      ],
      { dataSourceMode: "LIVE", nowMs },
    );
    const xe19Live = engine.getVehicleState("xe19-backup-trip")!;
    expect(xe19Live.status).toBe("RUNNING");
    expect(xe19Live.dispatchPhase).toBe("IN_SERVICE");
    expect(xe19Live.isStandby).toBe(false);
    expect(xe19Live.speedKmh).toBeGreaterThan(30);
    expect(engine.getActivePingPayloads().some((p) => p.tripId === "xe19-backup-trip")).toBe(true);
  });
});
