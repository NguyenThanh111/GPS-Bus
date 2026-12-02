"use client";

import { useEffect, useRef, useState } from "react";
import { haversineKm } from "@/engine/polyline";
import type { VehicleSimState } from "@/types/telemetry";

export const DEFAULT_INTERPOLATION_MS = 100;
export const MIN_INTERPOLATION_MS = 60;
export const MAX_INTERPOLATION_MS = 2100;
export const MAX_INTERPOLATION_JUMP_KM = 1.5;

export interface VehiclePose {
  lat: number;
  lng: number;
  headingDeg: number;
  progressKm: number;
}

export interface VehicleInterpolationTrack {
  from: VehiclePose;
  to: VehiclePose;
  state: VehicleSimState;
  startMs: number;
  durationMs: number;
  lastReceivedMs: number;
  snapped: boolean;
}

export interface InterpolatedVehicle extends VehicleSimState {
  snapped: boolean;
}

export interface UseInterpolatedVehiclesOptions {
  /**
   * Optional 60fps imperative frame callback (used by BusMarkerLayer to update
   * MapLibre Marker positions without 60fps React reconciliation).
   */
  onFrame?: (vehicles: readonly InterpolatedVehicle[]) => void;
  /** Set false when consuming exclusively via `onFrame` to avoid React re-renders. */
  emitReactState?: boolean;
}

export function normalizeAngle360(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const normalized = ((deg % 360) + 360) % 360;
  return normalized === 0 ? 0 : normalized;
}

// Signed shortest angular delta in [-180, 180)
export function shortestAngleDeltaDeg(currentDeg: number, targetDeg: number): number {
  if (!Number.isFinite(currentDeg) || !Number.isFinite(targetDeg)) return 0;
  const delta = ((((targetDeg - currentDeg) % 360) + 540) % 360) - 180;
  return delta === 0 ? 0 : delta;
}

export function interpolateHeadingDeg(
  currentDeg: number,
  targetDeg: number,
  alpha: number,
): number {
  const t = !Number.isFinite(alpha) ? 1 : Math.max(0, Math.min(1, alpha));
  const delta = shortestAngleDeltaDeg(currentDeg, targetDeg);
  return normalizeAngle360(currentDeg + delta * t);
}

export function shouldSnapVehicle(
  prev: VehiclePose,
  next: Pick<VehicleSimState, "lat" | "lng" | "progressKm">,
  maxJumpKm = MAX_INTERPOLATION_JUMP_KM,
): boolean {
  if (
    !Number.isFinite(prev.lat) ||
    !Number.isFinite(prev.lng) ||
    !Number.isFinite(next.lat) ||
    !Number.isFinite(next.lng)
  ) {
    return true;
  }

  // Instant 1-frame snap on Auto-Loop wrap or route restart (never glide backward)
  if (Number.isFinite(prev.progressKm) && Number.isFinite(next.progressKm)) {
    if (next.progressKm < prev.progressKm) {
      return true;
    }
  }

  const jumpKm = haversineKm(prev.lat, prev.lng, next.lat, next.lng);
  return jumpKm > maxJumpKm;
}

function sampleTrackPoseAt(
  track: VehicleInterpolationTrack,
  nowMs: number,
  reducedMotion: boolean,
): { lat: number; lng: number; headingDeg: number; active: boolean } {
  if (reducedMotion || track.snapped || track.durationMs <= 0) {
    return {
      lat: track.to.lat,
      lng: track.to.lng,
      headingDeg: normalizeAngle360(track.to.headingDeg),
      active: false,
    };
  }

  const elapsed = nowMs - track.startMs;
  if (elapsed >= track.durationMs) {
    return {
      lat: track.to.lat,
      lng: track.to.lng,
      headingDeg: normalizeAngle360(track.to.headingDeg),
      active: false,
    };
  }

  const alpha = elapsed <= 0 ? 0 : elapsed / track.durationMs;
  return {
    lat: track.from.lat + (track.to.lat - track.from.lat) * alpha,
    lng: track.from.lng + (track.to.lng - track.from.lng) * alpha,
    headingDeg: interpolateHeadingDeg(track.from.headingDeg, track.to.headingDeg, alpha),
    active: true,
  };
}

function toPose(vehicle: VehicleSimState): VehiclePose {
  return {
    lat: vehicle.lat,
    lng: vehicle.lng,
    headingDeg: normalizeAngle360(vehicle.headingDeg),
    progressKm: vehicle.progressKm,
  };
}

// ponytail: adaptive interval window handles both 20Hz local worker and 2s /embed polling
export function syncVehicleInterpolationTracks(
  tracks: Map<string, VehicleInterpolationTrack>,
  vehicles: readonly VehicleSimState[],
  nowMs: number,
  reducedMotion: boolean,
): void {
  const activeIds = new Set<string>();

  for (let i = 0; i < vehicles.length; i += 1) {
    const next = vehicles[i];
    activeIds.add(next.tripId);

    const existing = tracks.get(next.tripId);
    const nextPose = toPose(next);

    if (!existing) {
      tracks.set(next.tripId, {
        from: nextPose,
        to: nextPose,
        state: next,
        startMs: nowMs,
        durationMs: 0,
        lastReceivedMs: nowMs,
        snapped: true,
      });
      continue;
    }

    if (reducedMotion || shouldSnapVehicle(existing.to, next)) {
      tracks.set(next.tripId, {
        from: nextPose,
        to: nextPose,
        state: next,
        startMs: nowMs,
        durationMs: 0,
        lastReceivedMs: nowMs,
        snapped: true,
      });
      continue;
    }

    const poseUnchanged =
      nextPose.lat === existing.to.lat &&
      nextPose.lng === existing.to.lng &&
      nextPose.headingDeg === existing.to.headingDeg &&
      nextPose.progressKm === existing.to.progressKm;

    if (poseUnchanged) {
      existing.state = next;
      // Keep cadence timestamp fresh during DWELLING/PAUSED so resume does not balloon durationMs to 2100ms
      existing.lastReceivedMs = nowMs;
      continue;
    }

    const currentSample = sampleTrackPoseAt(existing, nowMs, false);
    const observedIntervalMs = nowMs - existing.lastReceivedMs;
    const durationMs =
      observedIntervalMs > 0
        ? Math.max(MIN_INTERPOLATION_MS, Math.min(MAX_INTERPOLATION_MS, observedIntervalMs))
        : DEFAULT_INTERPOLATION_MS;

    tracks.set(next.tripId, {
      from: {
        lat: currentSample.lat,
        lng: currentSample.lng,
        headingDeg: currentSample.headingDeg,
        progressKm: existing.to.progressKm,
      },
      to: nextPose,
      state: next,
      startMs: nowMs,
      durationMs,
      lastReceivedMs: nowMs,
      snapped: false,
    });
  }

  for (const tripId of tracks.keys()) {
    if (!activeIds.has(tripId)) {
      tracks.delete(tripId);
    }
  }
}

export function sampleInterpolatedVehicles(
  tracks: ReadonlyMap<string, VehicleInterpolationTrack>,
  orderedTripIds: readonly string[],
  nowMs: number,
  reducedMotion: boolean,
): { vehicles: InterpolatedVehicle[]; hasActiveAnimation: boolean } {
  const result: InterpolatedVehicle[] = [];
  let hasActiveAnimation = false;

  for (let i = 0; i < orderedTripIds.length; i += 1) {
    const track = tracks.get(orderedTripIds[i]);
    if (!track) continue;

    const sampled = sampleTrackPoseAt(track, nowMs, reducedMotion);
    if (sampled.active) {
      hasActiveAnimation = true;
    }

    result.push({
      ...track.state,
      lat: sampled.lat,
      lng: sampled.lng,
      headingDeg: sampled.headingDeg,
      snapped: track.snapped,
    });
  }

  return { vehicles: result, hasActiveAnimation };
}

function readPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useInterpolatedVehicles(
  vehicles: readonly VehicleSimState[],
  options: UseInterpolatedVehiclesOptions = {},
): InterpolatedVehicle[] {
  const { onFrame, emitReactState = !onFrame } = options;
  const tracksRef = useRef<Map<string, VehicleInterpolationTrack>>(new Map());
  const orderedIdsRef = useRef<string[]>([]);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const [reducedMotion, setReducedMotion] = useState<boolean>(readPrefersReducedMotion);
  const [rendered, setRendered] = useState<InterpolatedVehicle[]>(() =>
    vehicles.map((vehicle) => ({ ...vehicle, snapped: true })),
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handleChange = () => setReducedMotion(media.matches);
    handleChange();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    orderedIdsRef.current = vehicles.map((vehicle) => vehicle.tripId);
    syncVehicleInterpolationTracks(tracksRef.current, vehicles, nowMs, reducedMotion);

    let rafId: number | null = null;

    const emitFrame = (frameNowMs: number): boolean => {
      const { vehicles: sampled, hasActiveAnimation } = sampleInterpolatedVehicles(
        tracksRef.current,
        orderedIdsRef.current,
        frameNowMs,
        reducedMotion,
      );
      onFrameRef.current?.(sampled);
      if (emitReactState) {
        setRendered(sampled);
      }
      return hasActiveAnimation;
    };

    const stillAnimating = emitFrame(nowMs);
    if (!stillAnimating || reducedMotion || typeof window === "undefined") {
      return;
    }

    const tick = (frameNowMs: number) => {
      const keepRunning = emitFrame(frameNowMs);
      if (keepRunning) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [vehicles, reducedMotion, emitReactState]);

  return rendered;
}
