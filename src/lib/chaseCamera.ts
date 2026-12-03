import { haversineKm } from "@/engine/polyline";
import { normalizeAngle360, shortestAngleDeltaDeg } from "@/hooks/useInterpolatedVehicles";

// Mid-range GPS/3D behind-the-tail chase camera preset
export const CHASE_CAMERA_PITCH_DEG = 65;
export const CHASE_CAMERA_ZOOM = 17.8;
export const CHASE_CAMERA_MIN_ZOOM = 14.0;
export const CHASE_CAMERA_MAX_ZOOM = 20.2;
export const CHASE_CAMERA_MAX_PITCH_DEG = 74;
export const CHASE_LOOK_AHEAD_METERS = 30;
export const CHASE_BEARING_DAMPING_PER_SEC = 5.2;
export const CHASE_ENTRY_DURATION_MS = 950;
export const CHASE_SNAP_RESET_DISTANCE_KM = 0.5;

const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;

export interface ChaseCameraPose {
  center: [number, number];
  bearing: number;
  pitch: number;
  zoom: number;
}

export interface ChaseCameraState {
  tripId: string;
  smoothedBearingDeg: number;
  lastLat: number;
  lastLng: number;
  lastFrameMs: number;
  entryStartMs: number;
  entryDurationMs: number;
  entryFrom: ChaseCameraPose | null;
}

export interface ChaseCameraStepInput {
  tripId: string;
  lat: number;
  lng: number;
  headingDeg: number;
  snapped?: boolean;
  nowMs: number;
  reducedMotion: boolean;
  currentCamera: ChaseCameraPose;
  lookAheadMeters?: number;
  targetPitchDeg?: number;
  targetZoom?: number;
  /** User orbit angle relative to the bus heading (0 = behind tail, 180 = looking at front bumper). */
  orbitBearingOffsetDeg?: number;
  bearingDampingPerSec?: number;
  entryDurationMs?: number;
}

export interface ChaseCameraStepResult {
  state: ChaseCameraState;
  camera: ChaseCameraPose;
  isBlendingEntry: boolean;
}

/**
 * Projects a geographic coordinate forward along a compass heading (0deg = North,
 * 90deg = East) by `distanceMeters`. Shifting the MapLibre camera target ahead of
 * the bus places the 3D vehicle comfortably in the lower-center third of the viewport
 * while the camera rides behind the bus tail looking forward down the road.
 */
export function projectAheadLngLat(
  lat: number,
  lng: number,
  headingDeg: number,
  distanceMeters: number,
): [number, number] {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Number.isFinite(headingDeg) ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters === 0
  ) {
    return [lng, lat];
  }

  const headingRad = normalizeAngle360(headingDeg) * DEG_TO_RAD;
  const dNorthMeters = distanceMeters * Math.cos(headingRad);
  const dEastMeters = distanceMeters * Math.sin(headingRad);

  const dLat = dNorthMeters / METERS_PER_DEG_LAT;
  const cosLat = Math.max(0.1, Math.cos(lat * DEG_TO_RAD));
  const dLng = dEastMeters / (METERS_PER_DEG_LAT * cosLat);

  return [lng + dLng, lat + dLat];
}

/**
 * Frame-rate-independent exponential shortest-angle damping in degrees [0, 360).
 */
export function dampAngleDeg(
  currentDeg: number,
  targetDeg: number,
  dtSec: number,
  dampingPerSec = CHASE_BEARING_DAMPING_PER_SEC,
): number {
  const safeTarget = normalizeAngle360(targetDeg);
  if (!Number.isFinite(currentDeg)) return safeTarget;
  if (!Number.isFinite(dtSec) || dtSec <= 0) return normalizeAngle360(currentDeg);
  if (!Number.isFinite(dampingPerSec) || dampingPerSec <= 0) return safeTarget;

  const alpha = 1 - Math.exp(-dampingPerSec * dtSec);
  const delta = shortestAngleDeltaDeg(currentDeg, safeTarget);
  return normalizeAngle360(currentDeg + delta * alpha);
}

/**
 * Smooth cubic ease-out curve for the initial camera glide behind the bus tail.
 */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

/**
 * Computes the steady-state 3D chase camera pose directly behind the bus tail.
 */
export function computeSteadyChasePose(params: {
  lat: number;
  lng: number;
  bearingDeg: number;
  lookAheadMeters?: number;
  pitchDeg?: number;
  zoom?: number;
}): ChaseCameraPose {
  const bearing = normalizeAngle360(params.bearingDeg);
  const lookAheadMeters = params.lookAheadMeters ?? CHASE_LOOK_AHEAD_METERS;
  const pitch = params.pitchDeg ?? CHASE_CAMERA_PITCH_DEG;
  const zoom = params.zoom ?? CHASE_CAMERA_ZOOM;

  return {
    center: projectAheadLngLat(params.lat, params.lng, bearing, lookAheadMeters),
    bearing,
    pitch,
    zoom,
  };
}

/**
 * Scales look-ahead distance down to 0 when orbiting away from behind-the-tail (e.g. 90°/180°)
 * or zooming tightly up to the coach so the 3D bus remains centered in the viewport.
 */
function computeEffectiveLookAheadMeters(
  baseLookAheadMeters: number,
  orbitOffsetDeg: number,
  zoom: number,
): number {
  const orbitFactor = Math.max(0, Math.cos(orbitOffsetDeg * DEG_TO_RAD));
  const closeZoomFactor =
    zoom <= 18.4 ? 1 : Math.max(0, Math.min(1, (19.6 - zoom) / 1.2));
  return baseLookAheadMeters * orbitFactor * closeZoomFactor;
}

/**
 * Advances the 3D chase camera rig by one frame. Handles:
 * 1. Smooth live-target entry glide from the current overview camera down behind the tail
 *    (even while the bus is already moving, so there is zero landing discontinuity).
 * 2. Exponential shortest-angle bearing damping around road curves and turns.
 * 3. Free 360-degree user orbit & close-up zoom while staying locked onto the moving bus.
 * 4. Instant snap reset on Auto-Loop wrap or large coordinate jumps.
 */
export function stepChaseCameraRig(
  prev: ChaseCameraState | null,
  input: ChaseCameraStepInput,
): ChaseCameraStepResult {
  const targetHeading = normalizeAngle360(input.headingDeg);
  const baseLookAheadMeters = input.lookAheadMeters ?? CHASE_LOOK_AHEAD_METERS;
  const targetPitchDeg = Math.max(
    0,
    Math.min(CHASE_CAMERA_MAX_PITCH_DEG, input.targetPitchDeg ?? CHASE_CAMERA_PITCH_DEG),
  );
  const targetZoom = Math.max(
    CHASE_CAMERA_MIN_ZOOM,
    Math.min(CHASE_CAMERA_MAX_ZOOM, input.targetZoom ?? CHASE_CAMERA_ZOOM),
  );
  const orbitOffsetDeg =
    typeof input.orbitBearingOffsetDeg === "number" && Number.isFinite(input.orbitBearingOffsetDeg)
      ? input.orbitBearingOffsetDeg
      : 0;
  const lookAheadMeters = computeEffectiveLookAheadMeters(
    baseLookAheadMeters,
    orbitOffsetDeg,
    targetZoom,
  );
  const bearingDamping = input.bearingDampingPerSec ?? CHASE_BEARING_DAMPING_PER_SEC;
  const entryDurationMs = input.reducedMotion
    ? 0
    : (input.entryDurationMs ?? CHASE_ENTRY_DURATION_MS);

  const isNewTarget = !prev || prev.tripId !== input.tripId;
  if (isNewTarget) {
    const steadyPose = computeSteadyChasePose({
      lat: input.lat,
      lng: input.lng,
      bearingDeg: normalizeAngle360(targetHeading + orbitOffsetDeg),
      lookAheadMeters,
      pitchDeg: targetPitchDeg,
      zoom: targetZoom,
    });

    if (entryDurationMs <= 0) {
      return {
        state: {
          tripId: input.tripId,
          smoothedBearingDeg: targetHeading,
          lastLat: input.lat,
          lastLng: input.lng,
          lastFrameMs: input.nowMs,
          entryStartMs: input.nowMs,
          entryDurationMs: 0,
          entryFrom: null,
        },
        camera: steadyPose,
        isBlendingEntry: false,
      };
    }

    const entryFrom: ChaseCameraPose = {
      center: [input.currentCamera.center[0], input.currentCamera.center[1]],
      bearing: normalizeAngle360(input.currentCamera.bearing),
      pitch: input.currentCamera.pitch,
      zoom: input.currentCamera.zoom,
    };

    return {
      state: {
        tripId: input.tripId,
        smoothedBearingDeg: targetHeading,
        lastLat: input.lat,
        lastLng: input.lng,
        lastFrameMs: input.nowMs,
        entryStartMs: input.nowMs,
        entryDurationMs,
        entryFrom,
      },
      camera: entryFrom,
      isBlendingEntry: true,
    };
  }

  const dtSec = Math.max(0, Math.min(0.1, (input.nowMs - prev.lastFrameMs) / 1000));
  const jumpKm = haversineKm(prev.lastLat, prev.lastLng, input.lat, input.lng);
  const shouldSnapBearing =
    Boolean(input.snapped) ||
    input.reducedMotion ||
    jumpKm > CHASE_SNAP_RESET_DISTANCE_KM;

  const nextSmoothedBearing = shouldSnapBearing
    ? targetHeading
    : dampAngleDeg(prev.smoothedBearingDeg, targetHeading, dtSec, bearingDamping);

  const steadyPose = computeSteadyChasePose({
    lat: input.lat,
    lng: input.lng,
    bearingDeg: normalizeAngle360(nextSmoothedBearing + orbitOffsetDeg),
    lookAheadMeters,
    pitchDeg: targetPitchDeg,
    zoom: targetZoom,
  });

  if (prev.entryFrom && prev.entryDurationMs > 0) {
    const elapsedMs = input.nowMs - prev.entryStartMs;
    if (elapsedMs < prev.entryDurationMs) {
      const progress = easeOutCubic(elapsedMs / prev.entryDurationMs);
      const from = prev.entryFrom;
      const bearingDelta = shortestAngleDeltaDeg(from.bearing, steadyPose.bearing);
      const blendedCamera: ChaseCameraPose = {
        center: [
          from.center[0] + (steadyPose.center[0] - from.center[0]) * progress,
          from.center[1] + (steadyPose.center[1] - from.center[1]) * progress,
        ],
        bearing: normalizeAngle360(from.bearing + bearingDelta * progress),
        pitch: from.pitch + (steadyPose.pitch - from.pitch) * progress,
        zoom: from.zoom + (steadyPose.zoom - from.zoom) * progress,
      };

      return {
        state: {
          ...prev,
          smoothedBearingDeg: nextSmoothedBearing,
          lastLat: input.lat,
          lastLng: input.lng,
          lastFrameMs: input.nowMs,
        },
        camera: blendedCamera,
        isBlendingEntry: true,
      };
    }
  }

  return {
    state: {
      ...prev,
      smoothedBearingDeg: nextSmoothedBearing,
      lastLat: input.lat,
      lastLng: input.lng,
      lastFrameMs: input.nowMs,
      entryFrom: null,
      entryDurationMs: 0,
    },
    camera: steadyPose,
    isBlendingEntry: false,
  };
}
