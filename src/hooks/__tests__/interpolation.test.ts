import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { haversineKm, indexPolyline, samplePolylineAtKm } from "@/engine/polyline";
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
import type { LngLatTuple, RouteGeometry } from "@/types/transit";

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

  describe("polyline-locked curve & U-turn interpolation", () => {
    function makeGeometry(coordinates: LngLatTuple[]): RouteGeometry {
      const indexed = indexPolyline(coordinates);
      return {
        routeKey: "test-route",
        coordinates,
        stopVertexIndices: [0, coordinates.length - 1],
        stopDistancesKm: [0, indexed.totalDistanceKm],
        totalDistanceKm: indexed.totalDistanceKm,
        source: "osrm-cache",
      };
    }

    function distanceToPolylineMeters(
      lat: number,
      lng: number,
      coordinates: readonly LngLatTuple[],
    ): number {
      const cosLat = Math.cos((lat * Math.PI) / 180);
      let minMeters = Infinity;
      for (let i = 0; i < coordinates.length - 1; i += 1) {
        const [lngA, latA] = coordinates[i];
        const [lngB, latB] = coordinates[i + 1];
        const ax = lngA * cosLat;
        const ay = latA;
        const bx = lngB * cosLat;
        const by = latB;
        const px = lng * cosLat;
        const py = lat;
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
        const projLat = latA + (latB - latA) * t;
        const projLng = lngA + (lngB - lngA) * t;
        const meters = haversineKm(lat, lng, projLat, projLng) * 1000;
        if (meters < minMeters) minMeters = meters;
      }
      return minMeters;
    }

    it("stays 0.00m on a sharp 90° corner instead of cutting diagonally across buildings", () => {
      // ~330m East then ~330m North
      const coords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.811, 10.84],
        [106.811, 10.843],
      ];
      const geom = makeGeometry(coords);
      const indexed = indexPolyline(coords);
      const geometries = new Map<string, RouteGeometry>([["trip-1", geom]]);

      const p0 = samplePolylineAtKm(indexed, 0.05);
      const p1 = samplePolylineAtKm(indexed, indexed.totalDistanceKm - 0.05);

      const tracks = new Map<string, VehicleInterpolationTrack>();
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p0.lat, lng: p0.lng, headingDeg: p0.headingDeg, progressKm: 0.05 })],
        1000,
        false,
        geometries,
      );
      syncVehicleInterpolationTracks(
        tracks,
        [
          makeVehicle({
            lat: p1.lat,
            lng: p1.lng,
            headingDeg: p1.headingDeg,
            progressKm: indexed.totalDistanceKm - 0.05,
          }),
        ],
        2000,
        false,
        geometries,
      );

      // Verify linear fallback WOULD cut >100m off-road at midpoint
      const linearMid = sampleInterpolatedVehicles(tracks, ["trip-1"], 2500, false).vehicles[0];
      expect(distanceToPolylineMeters(linearMid.lat, linearMid.lng, coords)).toBeGreaterThan(100);

      // Verify polyline-locked interpolation stays 0.00m on-road across every frame
      for (const frac of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const sampled = sampleInterpolatedVehicles(
          tracks,
          ["trip-1"],
          2000 + 1000 * frac,
          false,
          geometries,
        ).vehicles[0];
        const expectedKm = 0.05 + (indexed.totalDistanceKm - 0.1) * frac;
        const expected = samplePolylineAtKm(indexed, expectedKm);

        expect(distanceToPolylineMeters(sampled.lat, sampled.lng, coords)).toBeLessThan(0.01);
        expect(haversineKm(sampled.lat, sampled.lng, expected.lat, expected.lng) * 1000).toBeLessThan(
          0.01,
        );
        expect(sampled.headingDeg).toBe(expected.headingDeg);
      }
    });

    it("follows a 180° U-turn along the road without crossing the median", () => {
      // 220m East -> 44m North U-turn -> 220m West
      const coords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.81, 10.84],
        [106.81, 10.8404],
        [106.808, 10.8404],
      ];
      const geom = makeGeometry(coords);
      const indexed = indexPolyline(coords);
      const geometries = new Map<string, RouteGeometry>([["trip-1", geom]]);

      const startKm = 0.04;
      const endKm = indexed.totalDistanceKm - 0.04;
      const p0 = samplePolylineAtKm(indexed, startKm);
      const p1 = samplePolylineAtKm(indexed, endKm);

      const tracks = new Map<string, VehicleInterpolationTrack>();
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p0.lat, lng: p0.lng, headingDeg: p0.headingDeg, progressKm: startKm })],
        1000,
        false,
        geometries,
      );
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p1.lat, lng: p1.lng, headingDeg: p1.headingDeg, progressKm: endKm })],
        2000,
        false,
        geometries,
      );

      // Midpoint at 50% MUST sit on the East turnaround apex (lng ~ 106.810), NOT cut straight across at lng ~ 106.8084
      const mid = sampleInterpolatedVehicles(tracks, ["trip-1"], 2500, false, geometries).vehicles[0];
      expect(distanceToPolylineMeters(mid.lat, mid.lng, coords)).toBeLessThan(0.01);
      expect(mid.lng).toBeCloseTo(106.81, 4);

      for (let step = 1; step < 10; step += 1) {
        const sampled = sampleInterpolatedVehicles(
          tracks,
          ["trip-1"],
          2000 + step * 100,
          false,
          geometries,
        ).vehicles[0];
        expect(distanceToPolylineMeters(sampled.lat, sampled.lng, coords)).toBeLessThan(0.01);
      }
    });

    it("preserves continuous progressKm when a new tick arrives mid-flight", () => {
      const coords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.812, 10.84],
      ];
      const geom = makeGeometry(coords);
      const indexed = indexPolyline(coords);
      const geometries = new Map<string, RouteGeometry>([["trip-1", geom]]);

      const tracks = new Map<string, VehicleInterpolationTrack>();
      const p0 = samplePolylineAtKm(indexed, 0.05);
      const p1 = samplePolylineAtKm(indexed, 0.25);
      const p2 = samplePolylineAtKm(indexed, 0.4);

      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p0.lat, lng: p0.lng, headingDeg: p0.headingDeg, progressKm: 0.05 })],
        1000,
        false,
        geometries,
      );
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p1.lat, lng: p1.lng, headingDeg: p1.headingDeg, progressKm: 0.25 })],
        1200,
        false,
        geometries,
      );
      // New tick arrives halfway (100ms into 200ms glide -> currently at 0.15km, must NOT jump to 0.25km)
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p2.lat, lng: p2.lng, headingDeg: p2.headingDeg, progressKm: 0.4 })],
        1300,
        false,
        geometries,
      );

      const track = tracks.get("trip-1");
      expect(track?.from.progressKm).toBeCloseTo(0.15, 6);
      const rightAfterSync = sampleInterpolatedVehicles(tracks, ["trip-1"], 1300, false, geometries)
        .vehicles[0];
      expect(rightAfterSync.progressKm).toBeCloseTo(0.15, 6);
    });

    it("falls back to linear interpolation without clamping to terminal when geometry length disagrees with snapshot progressKm (/embed fallback vs writer OSRM)", () => {
      // Short 2-point fallback polyline (~220m total) while writer broadcasts OSRM poses at progressKm 0.80 -> 0.90 km
      const fallbackCoords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.81, 10.84],
      ];
      const fallbackGeom: RouteGeometry = {
        ...makeGeometry(fallbackCoords),
        source: "fallback",
      };
      const geometries = new Map<string, RouteGeometry>([["trip-1", fallbackGeom]]);

      // Writer OSRM poses along a different curve further north
      const v0 = makeVehicle({ lat: 10.845, lng: 106.812, headingDeg: 90, progressKm: 0.8 });
      const v1 = makeVehicle({ lat: 10.845, lng: 106.813, headingDeg: 90, progressKm: 0.9 });

      const tracks = new Map<string, VehicleInterpolationTrack>();
      syncVehicleInterpolationTracks(tracks, [v0], 1000, false, geometries);
      syncVehicleInterpolationTracks(tracks, [v1], 2000, false, geometries);

      const mid = sampleInterpolatedVehicles(tracks, ["trip-1"], 2500, false, geometries).vehicles[0];
      // Must linearly interpolate near (10.845, 106.8125), NEVER clamp onto fallback terminal (10.84, 106.81)
      expect(mid.lat).toBeCloseTo(10.845, 5);
      expect(mid.lng).toBeCloseTo(106.8125, 5);
    });

    it("handles mid-glide fallback -> osrm-live geometry upgrades without pre-worker teleports or redundant animation", () => {
      const fallbackCoords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.814, 10.84],
      ];
      const osrmCoords: LngLatTuple[] = [
        [106.808, 10.842],
        [106.811, 10.842],
        [106.811, 10.845],
        [106.814, 10.845],
      ];
      const fallbackGeom: RouteGeometry = {
        ...makeGeometry(fallbackCoords),
        routeKey: "A>B",
        source: "fallback",
      };
      const osrmGeom: RouteGeometry = {
        ...makeGeometry(osrmCoords),
        routeKey: "A>B",
        source: "osrm-live",
      };
      const fallbackIndexed = indexPolyline(fallbackCoords);
      const osrmIndexed = indexPolyline(osrmCoords);

      const fallbackMap = new Map<string, RouteGeometry>([["trip-1", fallbackGeom]]);
      const osrmMap = new Map<string, RouteGeometry>([["trip-1", osrmGeom]]);

      const tracks = new Map<string, VehicleInterpolationTrack>();
      const f0 = samplePolylineAtKm(fallbackIndexed, 0.1);
      const f1 = samplePolylineAtKm(fallbackIndexed, 0.2);

      // 1. Gliding on fallback
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: f0.lat, lng: f0.lng, headingDeg: f0.headingDeg, progressKm: 0.1 })],
        1000,
        false,
        fallbackMap,
      );
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: f1.lat, lng: f1.lng, headingDeg: f1.headingDeg, progressKm: 0.2 })],
        1200,
        false,
        fallbackMap,
      );

      // 2. React merges osrm-live BEFORE worker replies: rAF must stay near lat=10.840 (fallback), NOT teleport to lat=10.842 (OSRM)
      const beforeWorkerReply = sampleInterpolatedVehicles(tracks, ["trip-1"], 1300, false, osrmMap)
        .vehicles[0];
      expect(beforeWorkerReply.lat).toBeCloseTo(10.84, 5);

      // 3. An in-flight fallback tick from worker arrives after osrmMap merged: still stays on fallback without premature snap
      const f2 = samplePolylineAtKm(fallbackIndexed, 0.25);
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: f2.lat, lng: f2.lng, headingDeg: f2.headingDeg, progressKm: 0.25 })],
        1300,
        false,
        osrmMap,
      );
      expect(tracks.get("trip-1")?.snapped).toBe(false);

      // 4. Worker replies with upgraded osrm-live pose at same/next progressKm -> snaps cleanly in 1 frame
      const o0 = samplePolylineAtKm(osrmIndexed, 0.25);
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: o0.lat, lng: o0.lng, headingDeg: o0.headingDeg, progressKm: 0.25 })],
        1350,
        false,
        osrmMap,
      );
      const afterUpgrade = sampleInterpolatedVehicles(tracks, ["trip-1"], 1350, false, osrmMap);
      expect(afterUpgrade.hasActiveAnimation).toBe(false);
      expect(afterUpgrade.vehicles[0].snapped).toBe(true);
      expect(afterUpgrade.vehicles[0].lat).toBeCloseTo(o0.lat, 6);
      expect(afterUpgrade.vehicles[0].lng).toBeCloseTo(o0.lng, 6);

      // 5. Subsequent OSRM tick glides 0.00m locked onto the OSRM road
      const o1 = samplePolylineAtKm(osrmIndexed, 0.6);
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: o1.lat, lng: o1.lng, headingDeg: o1.headingDeg, progressKm: 0.6 })],
        1550,
        false,
        osrmMap,
      );
      const osrmMid = sampleInterpolatedVehicles(tracks, ["trip-1"], 1650, false, osrmMap).vehicles[0];
      expect(distanceToPolylineMeters(osrmMid.lat, osrmMid.lng, osrmCoords)).toBeLessThan(0.01);
    });

    it("glides smoothly without snapping when live backend polls provide underestimated Haversine progressKm along an OSRM curve", () => {
      // Curved L-shaped OSRM road (~660m total) where straight-line stop distance is shorter than OSRM arc length
      const coords: LngLatTuple[] = [
        [106.808, 10.84],
        [106.811, 10.84],
        [106.811, 10.843],
      ];
      const geom = makeGeometry(coords);
      const indexed = indexPolyline(coords);
      const geometries = new Map<string, RouteGeometry>([["trip-1", geom]]);

      const p1 = samplePolylineAtKm(indexed, 0.45);
      const p2 = samplePolylineAtKm(indexed, 0.55);

      const tracks = new Map<string, VehicleInterpolationTrack>();
      // Backend reports underestimated Haversine progressKm (0.25 -> 0.30) while real (lat, lng) lies on the OSRM curve at 0.45 -> 0.55
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p1.lat, lng: p1.lng, headingDeg: p1.headingDeg, progressKm: 0.25 })],
        1000,
        false,
        geometries,
      );
      syncVehicleInterpolationTracks(
        tracks,
        [makeVehicle({ lat: p2.lat, lng: p2.lng, headingDeg: p2.headingDeg, progressKm: 0.3 })],
        2500,
        false,
        geometries,
      );

      // Must smoothly interpolate (NOT snap every poll!) and stay 0.00m locked onto the road
      const mid = sampleInterpolatedVehicles(tracks, ["trip-1"], 3250, false, geometries);
      expect(mid.hasActiveAnimation).toBe(true);
      expect(mid.vehicles[0].snapped).toBe(false);
      expect(distanceToPolylineMeters(mid.vehicles[0].lat, mid.vehicles[0].lng, coords)).toBeLessThan(0.01);
      expect(mid.vehicles[0].progressKm).toBeCloseTo(0.5, 2);
    });
  });

  describe("MapLibre marker positioning guardrails", () => {
    it("enforces position: absolute; top: 0; left: 0 on .maplibregl-marker inside @layer components", () => {
      const globalsCss = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
      const componentsBlockIdx = globalsCss.indexOf("@layer components");
      expect(componentsBlockIdx).toBeGreaterThanOrEqual(0);
      const afterComponents = globalsCss.slice(componentsBlockIdx);
      expect(afterComponents).toMatch(
        /\.maplibregl-marker[\s\S]*?\{[\s\S]*?position:\s*absolute;[\s\S]*?top:\s*0;[\s\S]*?left:\s*0;/,
      );
    });

    it("never puts relative/fixed/sticky/static/transform/transition-transform on BusMarkerLayer rootEl", () => {
      const busMarkerSrc = readFileSync(
        resolve(process.cwd(), "src/components/map/BusMarkerLayer.tsx"),
        "utf8",
      );
      const classMatch = busMarkerSrc.match(/rootEl\.className\s*=\s*([\s\S]*?);/);
      expect(classMatch).not.toBeNull();
      const rootClassLiteral = classMatch?.[1] ?? "";
      expect(rootClassLiteral).not.toMatch(/\b(relative|fixed|sticky|static|transform|transition-transform)\b/);
      expect(busMarkerSrc).toMatch(/rootEl\.style\.position\s*=\s*"absolute"/);
      expect(busMarkerSrc).toMatch(/rootEl\.style\.top\s*=\s*"0"/);
      expect(busMarkerSrc).toMatch(/rootEl\.style\.left\s*=\s*"0"/);
    });
  });
});
