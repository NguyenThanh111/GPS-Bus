"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  haversineKm,
  indexPolyline,
  projectPointOntoPolylineKm,
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import {
  computeVisualBusSpacingMeters,
  separateOverlappingVehicles,
} from "@/lib/vehicleSpacing";
import type { VehicleSimState } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export const DEFAULT_INTERPOLATION_MS = 100;
export const MIN_INTERPOLATION_MS = 60;
export const MAX_INTERPOLATION_MS = 2800;
export const MAX_INTERPOLATION_JUMP_KM = 1.5;
const POLYLINE_ALIGNMENT_TOLERANCE_KM = 0.05; // 50m guard against mismatched fallback/OSRM arc-length spaces

const indexedPolylineCache = new WeakMap<RouteGeometry, IndexedPolyline>();
const scratchPolylineSample: PolylineSample = {
  lat: 0,
  lng: 0,
  headingDeg: 0,
  clampedKm: 0,
};

function getIndexedPolylineForTrip(
  tripId: string,
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
): IndexedPolyline | null {
  const geometry = routeGeometries?.get(tripId);
  if (!geometry || geometry.coordinates.length < 2) return null;

  let indexed = indexedPolylineCache.get(geometry);
  if (!indexed) {
    try {
      indexed = indexPolyline(geometry.coordinates);
      indexedPolylineCache.set(geometry, indexed);
    } catch {
      return null;
    }
  }
  return indexed;
}

function hasGeometryUpgradedOrSwitched(
  prev: RouteGeometry | null | undefined,
  next: RouteGeometry | null | undefined,
): boolean {
  if (!prev || !next || prev === next) return false;
  return prev.routeKey !== next.routeKey || prev.source !== next.source;
}

function isPoseAlignedToPolyline(
  pose: Pick<VehiclePose, "lat" | "lng" | "progressKm">,
  indexed: IndexedPolyline,
): boolean {
  if (!Number.isFinite(pose.progressKm) || pose.progressKm < 0) return false;
  if (pose.progressKm > indexed.totalDistanceKm + POLYLINE_ALIGNMENT_TOLERANCE_KM) {
    return false;
  }
  samplePolylineAtKm(indexed, pose.progressKm, scratchPolylineSample);
  return (
    haversineKm(scratchPolylineSample.lat, scratchPolylineSample.lng, pose.lat, pose.lng) <=
    POLYLINE_ALIGNMENT_TOLERANCE_KM
  );
}

function isTrackAlignedToPolyline(
  track: VehicleInterpolationTrack,
  indexed: IndexedPolyline,
): boolean {
  if (
    !Number.isFinite(track.from.progressKm) ||
    !Number.isFinite(track.to.progressKm) ||
    track.to.progressKm < track.from.progressKm
  ) {
    return false;
  }

  return (
    isPoseAlignedToPolyline(track.to, indexed) &&
    isPoseAlignedToPolyline(track.from, indexed)
  );
}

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
  geometry: RouteGeometry | null;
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
  /**
   * Optional resolved route geometries keyed by `tripId`. When available, 60fps
   * interpolation advances along `IndexedPolyline` (`progressKm`) instead of
   * linearly interpolating `(lat, lng)` so vehicles stay locked to road curves/U-turns.
   */
  routeGeometries?: ReadonlyMap<string, RouteGeometry>;
  /** When false, disables the internal rAF loop (used when subscribed to a shared VehicleMotionChannel). */
  enabled?: boolean;
}

export interface VehicleMotionChannel {
  subscribe: (listener: (vehicles: readonly InterpolatedVehicle[]) => void) => () => void;
  getLatest: () => readonly InterpolatedVehicle[];
  /** Re-applies zoom-aware visual queue separation to the latest frame (e.g. during map zoom). */
  reemitLatest: () => void;
}

export interface UseVehicleMotionChannelOptions {
  /** Returns current map zoom so visual 3D bus queue spacing matches Bus3DLayer zoom scale. */
  getZoom?: () => number;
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
  indexed: IndexedPolyline | null = null,
): { lat: number; lng: number; headingDeg: number; progressKm: number; active: boolean } {
  if (reducedMotion || track.snapped || track.durationMs <= 0) {
    return {
      lat: track.to.lat,
      lng: track.to.lng,
      headingDeg: normalizeAngle360(track.to.headingDeg),
      progressKm: track.to.progressKm,
      active: false,
    };
  }

  const elapsed = nowMs - track.startMs;
  if (elapsed >= track.durationMs) {
    return {
      lat: track.to.lat,
      lng: track.to.lng,
      headingDeg: normalizeAngle360(track.to.headingDeg),
      progressKm: track.to.progressKm,
      active: false,
    };
  }

  const alpha = elapsed <= 0 ? 0 : elapsed / track.durationMs;
  const hasFiniteProgress =
    Number.isFinite(track.from.progressKm) && Number.isFinite(track.to.progressKm);
  const lerpedKm = hasFiniteProgress
    ? track.from.progressKm + (track.to.progressKm - track.from.progressKm) * alpha
    : track.to.progressKm;

  if (indexed && isTrackAlignedToPolyline(track, indexed)) {
    samplePolylineAtKm(indexed, lerpedKm, scratchPolylineSample);
    return {
      lat: scratchPolylineSample.lat,
      lng: scratchPolylineSample.lng,
      headingDeg: normalizeAngle360(scratchPolylineSample.headingDeg),
      progressKm: lerpedKm,
      active: true,
    };
  }

  return {
    lat: track.from.lat + (track.to.lat - track.from.lat) * alpha,
    lng: track.from.lng + (track.to.lng - track.from.lng) * alpha,
    headingDeg: interpolateHeadingDeg(track.from.headingDeg, track.to.headingDeg, alpha),
    progressKm: lerpedKm,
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
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
): void {
  const activeIds = new Set<string>();

  for (let i = 0; i < vehicles.length; i += 1) {
    const next = vehicles[i];
    activeIds.add(next.tripId);

    const existing = tracks.get(next.tripId);
    const nextPose = toPose(next);
    const candidateGeometry = routeGeometries?.get(next.tripId) ?? null;
    const indexed = getIndexedPolylineForTrip(next.tripId, routeGeometries);

    // If raw live GPS (lat, lng) lies directly on the OSRM polyline (<50m) but its progressKm
    // was estimated from stop-to-stop Haversine distances, project progressKm onto the OSRM
    // polyline FIRST so consecutive live polls compare in the same OSRM arc-length space and
    // glide smoothly at 60fps instead of snapping on every poll.
    if (indexed && !isPoseAlignedToPolyline(nextPose, indexed)) {
      const projected = projectPointOntoPolylineKm(
        indexed,
        nextPose.lat,
        nextPose.lng,
        existing?.to.progressKm,
      );
      if (projected.distanceKm <= POLYLINE_ALIGNMENT_TOLERANCE_KM) {
        nextPose.progressKm = projected.progressKm;
      }
    }

    const alignedGeometry =
      candidateGeometry && indexed && isPoseAlignedToPolyline(nextPose, indexed)
        ? candidateGeometry
        : null;

    if (!existing) {
      tracks.set(next.tripId, {
        from: nextPose,
        to: nextPose,
        state: next,
        geometry: alignedGeometry,
        startMs: nowMs,
        durationMs: 0,
        lastReceivedMs: nowMs,
        snapped: true,
      });
      continue;
    }

    // Ignore tiny backward GPS/projection jitter (<50m) so live buses never twitch backward
    const backwardJitterKm = existing.to.progressKm - nextPose.progressKm;
    if (
      !reducedMotion &&
      Number.isFinite(backwardJitterKm) &&
      backwardJitterKm > 0 &&
      backwardJitterKm < POLYLINE_ALIGNMENT_TOLERANCE_KM
    ) {
      existing.state = next;
      existing.lastReceivedMs = nowMs;
      continue;
    }

    const geometryUpgraded = hasGeometryUpgradedOrSwitched(existing.geometry, alignedGeometry);
    const snapped = shouldSnapVehicle(existing.to, nextPose);
    if (reducedMotion || geometryUpgraded || snapped) {
      tracks.set(next.tripId, {
        from: nextPose,
        to: nextPose,
        state: next,
        geometry: alignedGeometry ?? existing.geometry,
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
      if (alignedGeometry) {
        existing.geometry = alignedGeometry;
      }
      // Keep cadence timestamp fresh during DWELLING/PAUSED so resume does not balloon durationMs to 2100ms
      existing.lastReceivedMs = nowMs;
      continue;
    }

    const currentSample = sampleTrackPoseAt(existing, nowMs, false, indexed);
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
        progressKm: currentSample.progressKm,
      },
      to: nextPose,
      state: next,
      geometry: alignedGeometry ?? existing.geometry,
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
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
): { vehicles: InterpolatedVehicle[]; hasActiveAnimation: boolean } {
  const result: InterpolatedVehicle[] = [];
  let hasActiveAnimation = false;

  for (let i = 0; i < orderedTripIds.length; i += 1) {
    const tripId = orderedTripIds[i];
    const track = tracks.get(tripId);
    if (!track) continue;

    const indexed = getIndexedPolylineForTrip(tripId, routeGeometries);
    const sampled = sampleTrackPoseAt(track, nowMs, reducedMotion, indexed);
    if (sampled.active) {
      hasActiveAnimation = true;
    }

    result.push({
      ...track.state,
      lat: sampled.lat,
      lng: sampled.lng,
      headingDeg: sampled.headingDeg,
      progressKm: sampled.progressKm,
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
  const { onFrame, emitReactState = !onFrame, routeGeometries, enabled = true } = options;
  const tracksRef = useRef<Map<string, VehicleInterpolationTrack>>(new Map());
  const orderedIdsRef = useRef<string[]>([]);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const routeGeometriesRef = useRef(routeGeometries);
  routeGeometriesRef.current = routeGeometries;

  const [reducedMotion, setReducedMotion] = useState<boolean>(readPrefersReducedMotion);
  const [rendered, setRendered] = useState<InterpolatedVehicle[]>(() =>
    vehicles.map((vehicle) => ({ ...vehicle, snapped: true })),
  );

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handleChange = () => setReducedMotion(media.matches);
    handleChange();
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    orderedIdsRef.current = vehicles.map((vehicle) => vehicle.tripId);
    syncVehicleInterpolationTracks(
      tracksRef.current,
      vehicles,
      nowMs,
      reducedMotion,
      routeGeometriesRef.current,
    );

    let rafId: number | null = null;

    const emitFrame = (frameNowMs: number): boolean => {
      const { vehicles: sampled, hasActiveAnimation } = sampleInterpolatedVehicles(
        tracksRef.current,
        orderedIdsRef.current,
        frameNowMs,
        reducedMotion,
        routeGeometriesRef.current,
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
  }, [vehicles, reducedMotion, emitReactState, enabled]);

  return rendered;
}

/**
 * Runs a single shared 60fps interpolation loop for all map layers (Bus3DLayer + BusMarkerLayer)
 * with zoom-aware road-locked queue separation so 3D coaches, DOM pills, and the 3D chase camera
 * advance in lockstep on the exact same rAF frame without visual bus overlap.
 */
export function useVehicleMotionChannel(
  vehicles: readonly VehicleSimState[],
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
  options: UseVehicleMotionChannelOptions = {},
): VehicleMotionChannel {
  const listenersRef = useRef<Set<(frame: readonly InterpolatedVehicle[]) => void>>(new Set());
  const rawLatestRef = useRef<readonly InterpolatedVehicle[]>([]);
  const separatedLatestRef = useRef<readonly InterpolatedVehicle[]>([]);
  const routeGeometriesRef = useRef(routeGeometries);
  routeGeometriesRef.current = routeGeometries;
  const getZoomRef = useRef(options.getZoom);
  getZoomRef.current = options.getZoom;

  const emitSeparated = useRef((rawFrame: readonly InterpolatedVehicle[]) => {
    const zoom = getZoomRef.current?.() ?? 16.5;
    const separated = separateOverlappingVehicles(rawFrame, {
      routeGeometries: routeGeometriesRef.current,
      minSpacingMeters: computeVisualBusSpacingMeters(zoom),
    });
    separatedLatestRef.current = separated;
    for (const listener of listenersRef.current) {
      listener(separated);
    }
  }).current;

  const handleFrame = useRef((frame: readonly InterpolatedVehicle[]) => {
    rawLatestRef.current = frame;
    emitSeparated(frame);
  }).current;

  useInterpolatedVehicles(vehicles, {
    onFrame: handleFrame,
    emitReactState: false,
    routeGeometries,
  });

  return useMemo<VehicleMotionChannel>(
    () => ({
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        if (separatedLatestRef.current.length > 0) {
          listener(separatedLatestRef.current);
        }
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      getLatest: () => separatedLatestRef.current,
      reemitLatest: () => {
        if (rawLatestRef.current.length > 0) {
          emitSeparated(rawLatestRef.current);
        }
      },
    }),
    [emitSeparated],
  );
}
