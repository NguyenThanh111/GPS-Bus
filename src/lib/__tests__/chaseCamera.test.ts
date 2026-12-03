import { describe, expect, it } from "vitest";
import { haversineKm } from "@/engine/polyline";
import {
  CHASE_CAMERA_PITCH_DEG,
  CHASE_CAMERA_ZOOM,
  CHASE_LOOK_AHEAD_METERS,
  dampAngleDeg,
  projectAheadLngLat,
  stepChaseCameraRig,
  type ChaseCameraPose,
} from "@/lib/chaseCamera";

const OVERVIEW_CAMERA: ChaseCameraPose = {
  center: [106.7985, 10.8515],
  bearing: 0,
  pitch: 48,
  zoom: 14.2,
};

describe("3D Chase Camera math & rig (src/lib/chaseCamera.ts)", () => {
  it("projects look-ahead coordinates accurately along cardinal bearings", () => {
    const baseLat = 10.8411;
    const baseLng = 106.8099;

    const [northLng, northLat] = projectAheadLngLat(baseLat, baseLng, 0, 30);
    expect(northLng).toBeCloseTo(baseLng, 7);
    expect(northLat).toBeGreaterThan(baseLat);
    expect(haversineKm(baseLat, baseLng, northLat, northLng) * 1000).toBeCloseTo(30, 0);

    const [eastLng, eastLat] = projectAheadLngLat(baseLat, baseLng, 90, 30);
    expect(eastLat).toBeCloseTo(baseLat, 7);
    expect(eastLng).toBeGreaterThan(baseLng);
    expect(haversineKm(baseLat, baseLng, eastLat, eastLng) * 1000).toBeCloseTo(30, 0);

    const [southLng, southLat] = projectAheadLngLat(baseLat, baseLng, 180, 30);
    expect(southLng).toBeCloseTo(baseLng, 7);
    expect(southLat).toBeLessThan(baseLat);

    const [westLng, westLat] = projectAheadLngLat(baseLat, baseLng, 270, 30);
    expect(westLat).toBeCloseTo(baseLat, 7);
    expect(westLng).toBeLessThan(baseLng);
  });

  it("damps bearing along the shortest angular arc across 360/0 wrap-around", () => {
    const cw = dampAngleDeg(350, 10, 0.1, 5.2);
    // Should move clockwise through 0deg, never backward through 180deg
    expect(cw > 350 || cw < 10).toBe(true);

    const ccw = dampAngleDeg(10, 350, 0.1, 5.2);
    // Should move counter-clockwise through 0deg
    expect(ccw < 10 || ccw > 350).toBe(true);

    // Zero dt preserves current angle
    expect(dampAngleDeg(123, 250, 0, 5.2)).toBe(123);
  });

  it("glides smoothly from overview to behind-the-tail live target and settles at steady pose", () => {
    const start = stepChaseCameraRig(null, {
      tripId: "mock-trip-td-01",
      lat: 10.8411,
      lng: 106.8099,
      headingDeg: 90,
      nowMs: 1000,
      reducedMotion: false,
      currentCamera: OVERVIEW_CAMERA,
      entryDurationMs: 1000,
    });

    expect(start.isBlendingEntry).toBe(true);
    expect(start.camera.zoom).toBe(OVERVIEW_CAMERA.zoom);
    expect(start.camera.pitch).toBe(OVERVIEW_CAMERA.pitch);

    // Mid-glide while bus has already moved east
    const mid = stepChaseCameraRig(start.state, {
      tripId: "mock-trip-td-01",
      lat: 10.8411,
      lng: 106.8104,
      headingDeg: 90,
      nowMs: 1500,
      reducedMotion: false,
      currentCamera: start.camera,
      entryDurationMs: 1000,
    });

    expect(mid.isBlendingEntry).toBe(true);
    expect(mid.camera.zoom).toBeGreaterThan(OVERVIEW_CAMERA.zoom);
    expect(mid.camera.zoom).toBeLessThan(CHASE_CAMERA_ZOOM);
    expect(mid.camera.pitch).toBeGreaterThan(OVERVIEW_CAMERA.pitch);
    expect(mid.camera.pitch).toBeLessThan(CHASE_CAMERA_PITCH_DEG);
    expect(mid.camera.bearing).toBeGreaterThan(0);
    expect(mid.camera.bearing).toBeLessThan(90);

    // Completed glide lands seamlessly behind the live moving bus tail
    const settled = stepChaseCameraRig(mid.state, {
      tripId: "mock-trip-td-01",
      lat: 10.8411,
      lng: 106.8109,
      headingDeg: 90,
      nowMs: 2050,
      reducedMotion: false,
      currentCamera: mid.camera,
      entryDurationMs: 1000,
    });

    expect(settled.isBlendingEntry).toBe(false);
    expect(settled.camera.zoom).toBe(CHASE_CAMERA_ZOOM);
    expect(settled.camera.pitch).toBe(CHASE_CAMERA_PITCH_DEG);
    expect(settled.camera.bearing).toBeCloseTo(90, 5);
    const expectedCenter = projectAheadLngLat(10.8411, 106.8109, 90, CHASE_LOOK_AHEAD_METERS);
    expect(settled.camera.center[0]).toBeCloseTo(expectedCenter[0], 7);
    expect(settled.camera.center[1]).toBeCloseTo(expectedCenter[1], 7);
  });

  it("snaps immediately when reducedMotion is enabled", () => {
    const result = stepChaseCameraRig(null, {
      tripId: "mock-trip-td-02",
      lat: 10.85,
      lng: 106.8,
      headingDeg: 180,
      nowMs: 500,
      reducedMotion: true,
      currentCamera: OVERVIEW_CAMERA,
    });

    expect(result.isBlendingEntry).toBe(false);
    expect(result.camera.pitch).toBe(CHASE_CAMERA_PITCH_DEG);
    expect(result.camera.zoom).toBe(CHASE_CAMERA_ZOOM);
    expect(result.camera.bearing).toBe(180);
  });

  it("snaps bearing immediately on Auto-Loop wrap or large teleport", () => {
    const settled = stepChaseCameraRig(null, {
      tripId: "mock-trip-td-01",
      lat: 10.8411,
      lng: 106.8099,
      headingDeg: 45,
      nowMs: 1000,
      reducedMotion: true,
      currentCamera: OVERVIEW_CAMERA,
    });

    const wrapped = stepChaseCameraRig(settled.state, {
      tripId: "mock-trip-td-01",
      lat: 10.875,
      lng: 106.79,
      headingDeg: 215,
      snapped: true,
      nowMs: 1016,
      reducedMotion: false,
      currentCamera: settled.camera,
    });

    expect(wrapped.camera.bearing).toBe(215);
  });

  it("supports 180-degree orbit around the bus and close-up zoom while centering on the coach", () => {
    const frontView = stepChaseCameraRig(null, {
      tripId: "mock-trip-td-01",
      lat: 10.8411,
      lng: 106.8099,
      headingDeg: 90,
      orbitBearingOffsetDeg: 180,
      targetZoom: 19.8,
      targetPitchDeg: 70,
      nowMs: 1000,
      reducedMotion: true,
      currentCamera: OVERVIEW_CAMERA,
    });

    // 90° bus heading + 180° orbit offset = 270° camera bearing (looking straight at front bumper)
    expect(frontView.camera.bearing).toBeCloseTo(270, 5);
    expect(frontView.camera.zoom).toBeCloseTo(19.8, 5);
    expect(frontView.camera.pitch).toBeCloseTo(70, 5);
    // Look-ahead collapses to 0 at 180° orbit / close zoom so the bus stays dead-center
    expect(frontView.camera.center[0]).toBeCloseTo(106.8099, 7);
    expect(frontView.camera.center[1]).toBeCloseTo(10.8411, 7);
  });
});
