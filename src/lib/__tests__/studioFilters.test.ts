import { describe, expect, it } from "vitest";
import {
  computeStudioFleetCounts,
  filterStudioVehicles,
  isVehicleRunning,
  resolveExpandedVehicleTripId,
  shouldAutoOpenApiConfig,
  shouldSyncAccordionToSelectedTrip,
  summarizeTelemetryLogs,
} from "@/lib/studioFilters";
import type { TelemetryPingLogEntry } from "@/types/simulator";
import type { VehicleSimState } from "@/types/telemetry";

function makeVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  return {
    tripId: "trip-1",
    vehicleCode: "01",
    routeCode: "TD-01",
    routeName: "KTX Khu B – FPTU",
    lat: 10.845,
    lng: 106.825,
    speedKmh: 40,
    fuelLevelPct: 88,
    currentStopOrder: 1,
    headingDeg: 90,
    nextStopName: "FPTU Campus",
    status: "IDLE",
    remainingDwellSec: 0,
    progressKm: 0,
    totalDistanceKm: 8,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 180,
    updatedAtMs: 1_764_746_100_000,
    ...overrides,
  };
}

function makeLog(overrides: Partial<TelemetryPingLogEntry> = {}): TelemetryPingLogEntry {
  return {
    id: "log-1",
    timestampIso: "2026-12-03T07:15:02.000Z",
    tripId: "trip-1",
    vehicleCode: "01",
    httpStatus: 200,
    latencyMs: 140,
    ok: true,
    ...overrides,
  };
}

describe("Studio filter & state helpers", () => {
  const fleet = [
    makeVehicle({ tripId: "td-1", vehicleCode: "01", routeCode: "FB-01-IN", status: "RUNNING" }),
    makeVehicle({ tripId: "td-2", vehicleCode: "02", routeCode: "FB-02-IN", status: "DWELLING" }),
    makeVehicle({
      tripId: "other-1",
      vehicleCode: "09",
      routeCode: "FB-09-IN",
      status: "PAUSED",
      fuelLevelPct: 0,
    }),
    makeVehicle({ tripId: "other-2", vehicleCode: "10", routeCode: "FB-10-OUT", status: "IDLE" }),
  ];
  const thuDucSet = new Set(["td-1", "td-2"]);

  it("identifies running and dwelling vehicles as active", () => {
    expect(isVehicleRunning({ status: "RUNNING" })).toBe(true);
    expect(isVehicleRunning({ status: "DWELLING" })).toBe(true);
    expect(isVehicleRunning({ status: "PAUSED" })).toBe(false);
    expect(isVehicleRunning({ status: "IDLE" })).toBe(false);
    expect(isVehicleRunning({ status: "COMPLETED" })).toBe(false);
  });

  it("filters fleet by ALL, THU_DUC, and RUNNING accurately", () => {
    expect(filterStudioVehicles(fleet, "ALL", thuDucSet).map((v) => v.tripId)).toEqual([
      "td-1",
      "td-2",
      "other-1",
      "other-2",
    ]);
    expect(filterStudioVehicles(fleet, "THU_DUC", thuDucSet).map((v) => v.tripId)).toEqual([
      "td-1",
      "td-2",
    ]);
    expect(filterStudioVehicles(fleet, "RUNNING", thuDucSet).map((v) => v.tripId)).toEqual([
      "td-1",
      "td-2",
    ]);
    // Fallback to routeCode heuristic when thuDucTripIds set is omitted
    expect(filterStudioVehicles(fleet, "THU_DUC").map((v) => v.tripId)).toEqual([
      "td-1",
      "td-2",
    ]);
  });

  it("computes accurate fleet counts including empty fleet edge case", () => {
    expect(computeStudioFleetCounts(fleet, thuDucSet)).toEqual({
      total: 4,
      running: 2,
      thuDuc: 2,
      outOfFuel: 1,
    });
    expect(computeStudioFleetCounts([], thuDucSet)).toEqual({
      total: 0,
      running: 0,
      thuDuc: 0,
      outOfFuel: 0,
    });
  });

  it("resolves single-open accordion tripId cleanly across selection, refresh, and manual collapse", () => {
    expect(resolveExpandedVehicleTripId([], "td-1")).toBeNull();
    expect(resolveExpandedVehicleTripId(fleet, null)).toBe("td-1");
    expect(resolveExpandedVehicleTripId(fleet, null, { userCollapsed: true })).toBeNull();
    expect(
      resolveExpandedVehicleTripId(fleet, "td-1", { preferredTripId: "other-1" }),
    ).toBe("other-1");
    expect(
      resolveExpandedVehicleTripId(fleet, "stale-trip-id", { userCollapsed: false }),
    ).toBe("td-1");
    expect(resolveExpandedVehicleTripId(fleet, "td-2")).toBe("td-2");
  });

  it("syncs accordion to selectedTripId only when selection changes and never re-opens on fleet ticks", () => {
    // First time selectedTripId becomes td-2 -> sync
    expect(
      shouldSyncAccordionToSelectedTrip({
        selectedTripId: "td-2",
        lastSyncedSelectedTripId: null,
        availableVehicles: fleet,
      }),
    ).toBe(true);

    // Subsequent worker tick with same selectedTripId -> MUST NOT re-sync (prevents snap-back)
    expect(
      shouldSyncAccordionToSelectedTrip({
        selectedTripId: "td-2",
        lastSyncedSelectedTripId: "td-2",
        availableVehicles: [...fleet],
      }),
    ).toBe(false);

    // Selecting a different vehicle -> sync again
    expect(
      shouldSyncAccordionToSelectedTrip({
        selectedTripId: "other-1",
        lastSyncedSelectedTripId: "td-2",
        availableVehicles: fleet,
      }),
    ).toBe(true);

    // Null or missing tripId -> never sync
    expect(
      shouldSyncAccordionToSelectedTrip({
        selectedTripId: null,
        lastSyncedSelectedTripId: "td-2",
        availableVehicles: fleet,
      }),
    ).toBe(false);
    expect(
      shouldSyncAccordionToSelectedTrip({
        selectedTripId: "not-in-visible-list",
        lastSyncedSelectedTripId: null,
        availableVehicles: fleet,
      }),
    ).toBe(false);
  });

  it("summarizes real telemetry logs without inventing numbers on empty lists", () => {
    expect(summarizeTelemetryLogs([])).toEqual({
      total: 0,
      okCount: 0,
      errorCount: 0,
      slowCount: 0,
      avgLatencyMs: null,
    });

    const summary = summarizeTelemetryLogs([
      makeLog({ id: "1", ok: true, latencyMs: 120 }),
      makeLog({ id: "2", ok: true, latencyMs: 3200 }),
      makeLog({ id: "3", ok: false, httpStatus: 401, latencyMs: 280 }),
    ]);

    expect(summary).toEqual({
      total: 3,
      okCount: 2,
      errorCount: 1,
      slowCount: 1,
      avgLatencyMs: 1200,
    });
  });

  it("auto-opens API config drawer only on auth breaker, live error, or non-empty overrides", () => {
    expect(
      shouldAutoOpenApiConfig({
        pausedByAuthBreaker: false,
        liveError: null,
        fbusBaseUrl: "",
        telemetryKey: "   ",
      }),
    ).toBe(false);

    expect(
      shouldAutoOpenApiConfig({
        pausedByAuthBreaker: true,
        liveError: null,
        fbusBaseUrl: "",
        telemetryKey: "",
      }),
    ).toBe(true);

    expect(
      shouldAutoOpenApiConfig({
        pausedByAuthBreaker: false,
        liveError: "HTTP 502",
        fbusBaseUrl: "",
        telemetryKey: "",
      }),
    ).toBe(true);

    expect(
      shouldAutoOpenApiConfig({
        pausedByAuthBreaker: false,
        liveError: null,
        fbusBaseUrl: "https://example.com",
        telemetryKey: "",
      }),
    ).toBe(true);

    expect(
      shouldAutoOpenApiConfig({
        pausedByAuthBreaker: false,
        liveError: null,
        fbusBaseUrl: "",
        telemetryKey: "secret-key",
      }),
    ).toBe(true);
  });
});
