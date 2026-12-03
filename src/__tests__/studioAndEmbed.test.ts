import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createSimWorkerRuntime } from "@/engine/sim.worker";
import {
  buildEmbedTelemetryMessage,
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_POSTMESSAGE_TYPE,
  filterEmbedVehicles,
} from "@/lib/embedProtocol";
import { buildFleetSnapshotFromFbusPayload } from "@/lib/fbusLiveFallback";
import { buildRouteKey, MOCK_ACTIVE_TRIPS, THUDUC_STOPS_BY_ID } from "@/data/thuduc-stops";
import {
  getThuDucTripIds,
  groupTripsByVehicleCode,
  resolveSelectedLiveTrips,
} from "@/hooks/useSimulationController";
import { buildFallbackRouteGeometry } from "@/lib/osrm";
import type { WorkerOutMessage } from "@/types/simulator";
import type { ActiveTrip, VehicleSimState } from "@/types/telemetry";

function makeVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  return {
    tripId: "trip-uuid-1",
    vehicleCode: "01",
    routeCode: "FB-01-IN",
    routeName: "KTX Khu B – FPTU",
    lat: 10.845,
    lng: 106.825,
    speedKmh: 42.0,
    fuelLevelPct: 88.5,
    currentStopOrder: 2,
    headingDeg: 270,
    nextStopName: "FPTU Campus (Khu CNC)",
    status: "RUNNING",
    remainingDwellSec: 0,
    progressKm: 2.4,
    totalDistanceKm: 8.5,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 195,
    updatedAtMs: 1_764_746_102_000,
    ...overrides,
  };
}

function makeTrip(overrides: Partial<ActiveTrip> = {}): ActiveTrip {
  const vgp = THUDUC_STOPS_BY_ID["LOC-VGP"];
  const fptu = THUDUC_STOPS_BY_ID["LOC-FPTU"];
  return {
    tripId: "live-trip-1",
    routeCode: "FB-02-IN",
    routeName: "Vinhomes – FPTU",
    vehicleCode: "01",
    avgSpeedKmh: 38,
    fuelCostPerKm: 3200,
    fuelLevelPct: 92,
    departureTime: "2026-12-03T01:00:00.000Z",
    stops: [
      { ...vgp, stopOrder: 1, distanceFromStartKm: 0 },
      { ...fptu, stopOrder: 2, distanceFromStartKm: 5.2 },
    ],
    ...overrides,
  };
}

describe("Studio LIVE trip selection & Thu Duc cluster helpers", () => {
  it("resolves live trip overrides per vehicleCode while falling back safely on stale IDs", () => {
    const trip1a = makeTrip({ tripId: "t-01-a", vehicleCode: "01", routeCode: "FB-01-IN" });
    const trip1b = makeTrip({ tripId: "t-01-b", vehicleCode: "01", routeCode: "FB-01-OUT" });
    const trip2a = makeTrip({ tripId: "t-02-a", vehicleCode: "02", routeCode: "FB-02-IN" });

    const primary = [trip1a, trip2a];
    const all = [trip1a, trip1b, trip2a];

    const overridden = resolveSelectedLiveTrips(primary, all, {
      "01": "t-01-b",
      "02": "missing-trip-id",
    });
    expect(overridden.map((t) => t.tripId)).toEqual(["t-01-b", "t-02-a"]);

    // Reject cross-vehicle mismatch override
    const crossMismatch = resolveSelectedLiveTrips(primary, all, {
      "01": "t-02-a",
    });
    expect(crossMismatch.map((t) => t.tripId)).toEqual(["t-01-a", "t-02-a"]);
  });

  it("groups all scheduled trips by vehicleCode", () => {
    const grouped = groupTripsByVehicleCode([
      makeTrip({ tripId: "a", vehicleCode: "01" }),
      makeTrip({ tripId: "b", vehicleCode: "01" }),
      makeTrip({ tripId: "c", vehicleCode: "02" }),
    ]);

    expect(grouped["01"]?.map((t) => t.tripId)).toEqual(["a", "b"]);
    expect(grouped["02"]?.map((t) => t.tripId)).toEqual(["c"]);
  });

  it("identifies only Thu Duc cluster routes for Chạy cụm Thủ Đức", () => {
    const routes = [
      ...MOCK_ACTIVE_TRIPS,
      makeTrip({ tripId: "fb-01", routeCode: "FB-01-IN" }),
      makeTrip({ tripId: "fb-01e", routeCode: "FB-01E-IN" }),
      makeTrip({ tripId: "fb-04", routeCode: "FB-04-OUT" }),
      makeTrip({ tripId: "fb-05", routeCode: "FB-05-IN" }),
      makeTrip({ tripId: "fb-09", routeCode: "FB-09-OUT" }),
    ];

    expect(getThuDucTripIds(routes)).toEqual([
      "mock-trip-td-01",
      "mock-trip-td-02",
      "mock-trip-td-03",
      "fb-01",
      "fb-01e",
      "fb-04",
    ]);
  });

  it("starts a cluster atomically via START_VEHICLES with a single STATE_UPDATE", () => {
    const emitted: WorkerOutMessage[] = [];
    const runtime = createSimWorkerRuntime((msg) => emitted.push(msg), {
      initialSimulatedEpochMs: Date.parse("2026-12-03T02:00:00.000Z"),
    });

    const tripA = makeTrip({ tripId: "td-1", vehicleCode: "01", routeCode: "FB-01-IN" });
    const tripB = makeTrip({ tripId: "td-2", vehicleCode: "02", routeCode: "FB-02-IN" });
    const tripOther = makeTrip({ tripId: "other-1", vehicleCode: "09", routeCode: "FB-09-IN" });

    runtime.handleMessage({
      type: "SYNC_ACTIVE_TRIPS",
      payload: {
        dataSourceMode: "LIVE",
        trips: [tripA, tripB, tripOther].map((trip) => ({
          trip,
          geometry: buildFallbackRouteGeometry(buildRouteKey(trip.stops), trip.stops),
        })),
      },
    });
    emitted.length = 0;

    runtime.handleMessage({
      type: "START_VEHICLES",
      payload: { tripIds: ["td-1", "td-2"] },
    });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("STATE_UPDATE");
    if (emitted[0]?.type === "STATE_UPDATE") {
      const statusById = Object.fromEntries(
        emitted[0].payload.vehicles.map((v) => [v.tripId, v.status]),
      );
      expect(statusById).toEqual({
        "td-1": "RUNNING",
        "td-2": "RUNNING",
        "other-1": "IDLE",
      });
    }
    runtime.dispose();
  });

  it("focuses and starts a single fixed trip atomically via START_ONLY_VEHICLE while pausing others", () => {
    const emitted: WorkerOutMessage[] = [];
    const runtime = createSimWorkerRuntime((msg) => emitted.push(msg), {
      initialSimulatedEpochMs: Date.parse("2026-12-03T02:00:00.000Z"),
    });

    const tripA = makeTrip({ tripId: "td-1", vehicleCode: "01", routeCode: "FB-01-IN" });
    const tripB = makeTrip({ tripId: "td-2", vehicleCode: "02", routeCode: "FB-02-IN" });

    runtime.handleMessage({
      type: "SYNC_ACTIVE_TRIPS",
      payload: {
        dataSourceMode: "LIVE",
        trips: [tripA, tripB].map((trip) => ({
          trip,
          geometry: buildFallbackRouteGeometry(buildRouteKey(trip.stops), trip.stops),
        })),
      },
    });
    runtime.handleMessage({ type: "START_ALL" });
    emitted.length = 0;

    runtime.handleMessage({
      type: "START_ONLY_VEHICLE",
      payload: { tripId: "td-2" },
    });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.type).toBe("STATE_UPDATE");
    if (emitted[0]?.type === "STATE_UPDATE") {
      const statusById = Object.fromEntries(
        emitted[0].payload.vehicles.map((v) => [v.tripId, v.status]),
      );
      expect(statusById).toEqual({
        "td-1": "PAUSED",
        "td-2": "RUNNING",
      });
    }
    runtime.dispose();
  });

  it("guards sim.worker.ts against Next.js client DefinePlugin typeof-window dead-code elimination", () => {
    const workerSrc = readFileSync(
      resolve(process.cwd(), "src/engine/sim.worker.ts"),
      "utf8",
    );
    expect(workerSrc).not.toMatch(/typeof\s+window\s*===\s*["']undefined["']/);
  });
});

describe("/embed filtering & postMessage bridge schema (Phần C.2)", () => {
  const fleet = [
    makeVehicle({ tripId: "uuid-1", vehicleCode: "01" }),
    makeVehicle({ tripId: "uuid-2", vehicleCode: "02" }),
    makeVehicle({ tripId: "uuid-3", vehicleCode: "Xe-03" }),
  ];

  it("filters vehicles by tripId, vehicleCode (case-insensitive), or both", () => {
    expect(filterEmbedVehicles(fleet, {}).map((v) => v.tripId)).toEqual([
      "uuid-1",
      "uuid-2",
      "uuid-3",
    ]);
    expect(filterEmbedVehicles(fleet, { tripId: "uuid-2" }).map((v) => v.vehicleCode)).toEqual([
      "02",
    ]);
    expect(
      filterEmbedVehicles(fleet, { vehicleCode: " xe-03 " }).map((v) => v.tripId),
    ).toEqual(["uuid-3"]);
    expect(
      filterEmbedVehicles(fleet, { tripId: "uuid-1", vehicleCode: "02" }),
    ).toEqual([]);
    // Cross-DB fallback: when tripId does not exist in this fleet at all, match deterministic vehicleCode
    expect(
      filterEmbedVehicles(fleet, { tripId: "local-only-uuid", vehicleCode: "02" }).map(
        (v) => v.tripId,
      ),
    ).toEqual(["uuid-2"]);
  });

  it("builds a valid LIVE FleetSnapshot fallback directly from F-BUS live-fleet payload", () => {
    const nowMs = Date.parse("2026-12-03T01:05:00.000Z");
    const vgp = THUDUC_STOPS_BY_ID["LOC-VGP"];
    const fptu = THUDUC_STOPS_BY_ID["LOC-FPTU"];

    const snapshot = buildFleetSnapshotFromFbusPayload(
      {
        trips: [
          {
            tripId: "fbus-live-1",
            routeCode: "FB-02-IN",
            routeName: "Vinhomes Grand Park → FPTU",
            vehicleCode: "FPT-02",
            avgSpeedKmh: 38,
            fuelCostPerKm: 3200,
            lat: 10.842,
            lng: 106.825,
            speedKmh: 32,
            fuelLevelPct: 76,
            currentStopOrder: 1,
            headingDeg: 265,
            hasLiveTelemetry: true,
            departureTime: "2026-12-03T01:00:00.000Z",
            stops: [
              { ...vgp, stopOrder: 1, distanceFromStartKm: 0 },
              { ...fptu, stopOrder: 2, distanceFromStartKm: 4.5 },
            ],
          },
        ],
      },
      nowMs,
    );

    expect(snapshot).not.toBeNull();
    expect(snapshot?.dataSourceMode).toBe("LIVE");
    expect(snapshot?.routes).toHaveLength(1);
    expect(snapshot?.vehicles).toHaveLength(1);
    expect(snapshot?.vehicles[0]).toMatchObject({
      tripId: "fbus-live-1",
      vehicleCode: "FPT-02",
      status: "RUNNING",
      speedKmh: 32,
      fuelLevelPct: 76,
      headingDeg: 265,
      nextStopName: fptu.name,
    });
  });

  it("serializes GPS_BUS_TELEMETRY_UPDATE matching docs/ba/03-spec.md Phần C.2 exactly", () => {
    const v = makeVehicle({
      tripId: "uuid-1",
      vehicleCode: "01",
      lat: 10.845,
      lng: 106.825,
      speedKmh: 42.0,
      fuelLevelPct: 88.5,
      currentStopOrder: 2,
      headingDeg: 270,
      etaToNextStopSec: 195,
    });

    const msg = buildEmbedTelemetryMessage([v], "2026-12-03T07:15:02.000Z");

    expect(msg).toEqual({
      source: EMBED_POSTMESSAGE_SOURCE,
      type: EMBED_POSTMESSAGE_TYPE,
      timestamp: "2026-12-03T07:15:02.000Z",
      vehicles: [
        {
          tripId: "uuid-1",
          vehicleCode: "01",
          lat: 10.845,
          lng: 106.825,
          speedKmh: 42.0,
          fuelLevelPct: 88.5,
          currentStopOrder: 2,
          headingDeg: 270,
          etaToNextStopSec: 195,
        },
      ],
    });
    expect(Object.keys(msg.vehicles[0])).toHaveLength(9);
  });
});
