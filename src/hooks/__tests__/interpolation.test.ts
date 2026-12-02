import { describe, expect, it } from "vitest";
import {
  interpolateHeadingDeg,
  MIN_INTERPOLATION_MS,
  normalizeAngle360,
  sampleInterpolatedVehicles,
  shortestAngleDeltaDeg,
  shouldSnapVehicle,
  syncVehicleInterpolationTracks,
  type VehicleInterpolationTrack,
} from "@/hooks/useInterpolatedVehicles";
import type { VehicleSimState } from "@/types/telemetry";

function makeVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  return {
    tripId: "trip-1",
    vehicleCode: "01",
    routeCode: "TD-01",
    routeName: "Vinhomes Grand Park – Suối Tiên – FPTU",
    lat: 10.8428,
    lng: 106.8396,
    speedKmh: 40,
    fuelLevelPct: 90,
    currentStopOrder: 2,
    headingDeg: 0,
    nextStopName: "Ga Metro Suối Tiên",
    status: "RUNNING",
    remainingDwellSec: 0,
    progressKm: 1.0,
    totalDistanceKm: 10.0,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 180,
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe("useInterpolatedVehicles pure helpers", () => {
  describe("shortestAngleDeltaDeg & interpolateHeadingDeg", () => {
    it("wraps shortest path clockwise across 0° (359° -> 1°)", () => {
      expect(shortestAngleDeltaDeg(359, 1)).toBe(2);
      expect(interpolateHeadingDeg(359, 1, 0)).toBe(359);
      expect(interpolateHeadingDeg(359, 1, 0.5)).toBe(0);
      expect(interpolateHeadingDeg(359, 1, 1)).toBe(1);
    });

    it("wraps shortest path counter-clockwise across 0° (1° -> 359°)", () => {
      expect(shortestAngleDeltaDeg(1, 359)).toBe(-2);
      expect(interpolateHeadingDeg(1, 359, 0.5)).toBe(0);
      expect(interpolateHeadingDeg(1, 359, 1)).toBe(359);
    });

    it("interpolates wider North wrap-arounds without spinning 330° the long way", () => {
      expect(shortestAngleDeltaDeg(350, 20)).toBe(30);
      expect(interpolateHeadingDeg(350, 20, 0.5)).toBe(5);

      expect(shortestAngleDeltaDeg(10, 340)).toBe(-30);
      expect(interpolateHeadingDeg(10, 340, 0.5)).toBe(355);
    });

    it("handles identical angles, 180° turns, and out-of-range alpha/non-finite inputs safely", () => {
      expect(shortestAngleDeltaDeg(90, 90)).toBe(0);
      expect(Math.abs(shortestAngleDeltaDeg(0, 180))).toBe(180);
      expect(interpolateHeadingDeg(45, 135, -0.5)).toBe(45);
      expect(interpolateHeadingDeg(45, 135, 1.5)).toBe(135);
      expect(interpolateHeadingDeg(45, 135, Number.NaN)).toBe(135);
      expect(normalizeAngle360(-90)).toBe(270);
      expect(normalizeAngle360(Number.NaN)).toBe(0);
      expect(shortestAngleDeltaDeg(Number.NaN, 90)).toBe(0);
    });
  });

  describe("shouldSnapVehicle & track lifecycle", () => {
    it("snaps immediately when nextProgressKm < prevProgressKm (Auto-Loop wrap)", () => {
      const prev = {
        lat: 10.8411,
        lng: 106.8099,
        headingDeg: 180,
        progressKm: 9.8,
      };
      const next = makeVehicle({
        lat: 10.8428,
        lng: 106.8396,
        headingDeg: 315,
        progressKm: 0,
      });

      expect(shouldSnapVehicle(prev, next)).toBe(true);
    });

    it("snaps immediately on abnormal spatial jump even when progressKm increases", () => {
      const prev = {
        lat: 10.8428,
        lng: 106.8396,
        headingDeg: 90,
        progressKm: 1.0,
      };
      // ~3.3 km away from Vinhomes Grand Park -> FPTU
      const next = makeVehicle({
        lat: 10.8411,
        lng: 106.8099,
        headingDeg: 90,
        progressKm: 1.5,
      });

      expect(shouldSnapVehicle(prev, next)).toBe(true);
    });

    it("does NOT snap on normal forward progression", () => {
      const prev = {
        lat: 10.8428,
        lng: 106.8396,
        headingDeg: 359,
        progressKm: 1.0,
      };
      const next = makeVehicle({
        lat: 10.8432,
        lng: 106.8392,
        headingDeg: 1,
        progressKm: 1.06,
      });

      expect(shouldSnapVehicle(prev, next)).toBe(false);
    });

    it("interpolates smoothly mid-frame and snaps cleanly on Auto-Loop reset", () => {
      const tracks = new Map<string, VehicleInterpolationTrack>();
      const v0 = makeVehicle({
        lat: 10.842,
        lng: 106.839,
        headingDeg: 359,
        progressKm: 2.0,
      });

      syncVehicleInterpolationTracks(tracks, [v0], 1000, false);
      const initial = sampleInterpolatedVehicles(tracks, ["trip-1"], 1000, false);
      expect(initial.hasActiveAnimation).toBe(false);
      expect(initial.vehicles[0].snapped).toBe(true);

      // Normal step 100ms later (~100m forward)
      const v1 = makeVehicle({
        lat: 10.843,
        lng: 106.838,
        headingDeg: 1,
        progressKm: 2.15,
      });
      syncVehicleInterpolationTracks(tracks, [v1], 1100, false);

      const mid = sampleInterpolatedVehicles(tracks, ["trip-1"], 1150, false);
      expect(mid.hasActiveAnimation).toBe(true);
      expect(mid.vehicles[0].snapped).toBe(false);
      expect(mid.vehicles[0].lat).toBeCloseTo(10.8425, 6);
      expect(mid.vehicles[0].lng).toBeCloseTo(106.8385, 6);
      expect(mid.vehicles[0].headingDeg).toBeCloseTo(0, 6);

      // Auto-Loop wrap: progressKm drops from 2.15 -> 0
      const vLoop = makeVehicle({
        lat: 10.8428,
        lng: 106.8396,
        headingDeg: 270,
        progressKm: 0,
      });
      syncVehicleInterpolationTracks(tracks, [vLoop], 1200, false);

      const afterLoop = sampleInterpolatedVehicles(tracks, ["trip-1"], 1200, false);
      expect(afterLoop.hasActiveAnimation).toBe(false);
      expect(afterLoop.vehicles[0].snapped).toBe(true);
      expect(afterLoop.vehicles[0].lat).toBe(10.8428);
      expect(afterLoop.vehicles[0].lng).toBe(106.8396);
      expect(afterLoop.vehicles[0].headingDeg).toBe(270);
    });

    it("honors prefers-reduced-motion by snapping immediately without active animation", () => {
      const tracks = new Map<string, VehicleInterpolationTrack>();
      const v0 = makeVehicle({ lat: 10.842, lng: 106.839, headingDeg: 10, progressKm: 1.0 });
      const v1 = makeVehicle({ lat: 10.843, lng: 106.838, headingDeg: 30, progressKm: 1.1 });

      syncVehicleInterpolationTracks(tracks, [v0], 1000, true);
      syncVehicleInterpolationTracks(tracks, [v1], 1100, true);

      const sampled = sampleInterpolatedVehicles(tracks, ["trip-1"], 1120, true);
      expect(sampled.hasActiveAnimation).toBe(false);
      expect(sampled.vehicles[0].snapped).toBe(true);
      expect(sampled.vehicles[0].lat).toBe(10.843);
      expect(sampled.vehicles[0].headingDeg).toBe(30);
    });

    it("preserves in-flight animation when an identical pose arrives with updated telemetry metadata", () => {
      const tracks = new Map<string, VehicleInterpolationTrack>();
      const v0 = makeVehicle({ lat: 10.842, lng: 106.839, headingDeg: 10, progressKm: 1.0, fuelLevelPct: 90 });
      const v1 = makeVehicle({ lat: 10.843, lng: 106.838, headingDeg: 20, progressKm: 1.1, fuelLevelPct: 89.5 });
      const v1Meta = makeVehicle({ lat: 10.843, lng: 106.838, headingDeg: 20, progressKm: 1.1, fuelLevelPct: 89.2 });

      syncVehicleInterpolationTracks(tracks, [v0], 1000, false);
      syncVehicleInterpolationTracks(tracks, [v1], 1200, false);
      // Re-sync same pose 20ms later with updated fuel
      syncVehicleInterpolationTracks(tracks, [v1Meta], 1220, false);

      const mid = sampleInterpolatedVehicles(tracks, ["trip-1"], 1300, false);
      expect(mid.hasActiveAnimation).toBe(true);
      expect(mid.vehicles[0].fuelLevelPct).toBe(89.2);
      expect(mid.vehicles[0].lat).toBeCloseTo(10.8425, 6);
    });

    it("keeps crisp 20Hz interpolation duration when resuming after a long DWELLING/PAUSED hold", () => {
      const tracks = new Map<string, VehicleInterpolationTrack>();
      const dwelling = makeVehicle({
        lat: 10.8669,
        lng: 106.8027,
        headingDeg: 270,
        progressKm: 4.0,
        status: "DWELLING",
        remainingDwellSec: 5,
      });

      syncVehicleInterpolationTracks(tracks, [dwelling], 1000, false);
      // Simulate 5 seconds of identical-pose 20Hz ticks (last tick at 6000ms)
      syncVehicleInterpolationTracks(tracks, [{ ...dwelling, remainingDwellSec: 2.5 }], 3500, false);
      syncVehicleInterpolationTracks(tracks, [{ ...dwelling, remainingDwellSec: 0.05 }], 6000, false);

      // Vehicle resumes moving 50ms later
      const resumed = makeVehicle({
        lat: 10.8668,
        lng: 106.8021,
        headingDeg: 268,
        progressKm: 4.05,
        status: "RUNNING",
        remainingDwellSec: 0,
      });
      syncVehicleInterpolationTracks(tracks, [resumed], 6050, false);

      const track = tracks.get("trip-1");
      expect(track).toBeDefined();
      expect(track?.durationMs).toBe(MIN_INTERPOLATION_MS);
    });

    it("prunes tracks for vehicles removed from the fleet snapshot", () => {
      const tracks = new Map<string, VehicleInterpolationTrack>();
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ tripId: "trip-1" }), makeVehicle({ tripId: "trip-2" })],
        1000,
        false,
      );
      expect(tracks.size).toBe(2);

      syncVehicleInterpolationTracks(tracks, [makeVehicle({ tripId: "trip-1" })], 1100, false);
      expect(tracks.size).toBe(1);
      expect(tracks.has("trip-2")).toBe(false);
    });
  });
});
