"use client";

import {
  AlertTriangle,
  Compass,
  Fuel,
  Gauge,
  LocateFixed,
  Navigation,
  X,
} from "lucide-react";
import * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { useMapContext } from "@/components/map/MapCanvas";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  normalizeAngle360,
  shortestAngleDeltaDeg,
  useInterpolatedVehicles,
  type InterpolatedVehicle,
  type VehicleMotionChannel,
} from "@/hooks/useInterpolatedVehicles";
import {
  CHASE_CAMERA_MAX_PITCH_DEG,
  CHASE_CAMERA_MAX_ZOOM,
  CHASE_CAMERA_MIN_ZOOM,
  CHASE_CAMERA_PITCH_DEG,
  CHASE_CAMERA_ZOOM,
  stepChaseCameraRig,
  type ChaseCameraPose,
  type ChaseCameraState,
} from "@/lib/chaseCamera";
import {
  formatEtaVi,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
} from "@/lib/routePlanner";
import type { VehicleSimState } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export { isVehicleCongested, isVehicleLowFuel, isVehicleOutOfFuel };

export interface ChaseCameraControls {
  flipOrbit180: () => void;
  adjustZoom: (delta: number) => void;
  resetView: () => void;
}

export interface BusMarkerLayerProps {
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry>;
  selectedTripId?: string | null;
  followedTripId?: string | null;
  onSelectVehicle?: (tripId: string | null) => void;
  onToggleFollow?: (tripId: string) => void;
  onCancelFollow?: () => void;
  onRefuelVehicle?: (tripId: string) => void;
  showPopupOnClick?: boolean;
  hide2DBusBody?: boolean;
  /** When true and `followedTripId` is set, locks a 3D third-person chase camera behind the bus tail. */
  chaseCamera3D?: boolean;
  /** Optional shared 60fps motion channel to stay phase-locked with Bus3DLayer in a single rAF loop. */
  motionChannel?: VehicleMotionChannel;
  /** Optional imperative handle for quick 180-degree orbit / close-zoom buttons while following. */
  chaseControlsRef?: MutableRefObject<ChaseCameraControls | null>;
}

interface MarkerHandle {
  marker: maplibregl.Marker;
  rootEl: HTMLButtonElement;
  badgeStackEl: HTMLSpanElement;
  rotatorEl: HTMLDivElement;
  svgBodyPath: SVGPathElement;
  svgRingCircle: SVGCircleElement;
  codePillEl: HTMLSpanElement;
  outOfFuelBadgeEl: HTMLSpanElement;
  headingDeg: number;
  lastLat: number;
  lastLng: number;
  lastScreenHeading: number;
  lastAppearanceKey: string;
}

function readMapCameraPose(map: maplibregl.Map): ChaseCameraPose {
  const center = map.getCenter();
  return {
    center: [center.lng, center.lat],
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    zoom: map.getZoom(),
  };
}

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getMarkerPalette(
  vehicle: VehicleSimState,
  isSelected: boolean,
  isFollowed: boolean,
  isDark: boolean,
): {
  discFill: string;
  bodyFill: string;
  bodyStroke: string;
  ringStroke: string;
  ringOpacity: string;
  ringWidth: string;
  pillBg: string;
  pillText: string;
  pillBorder: string;
} {
  const outOfFuel = isVehicleOutOfFuel(vehicle);
  const lowFuel = isVehicleLowFuel(vehicle);
  const congested = isVehicleCongested(vehicle);
  const discFill = isDark ? "#0f172a" : "#ffffff";
  const bodyStroke = isDark ? "#0b1120" : "#ffffff";

  if (outOfFuel) {
    return {
      discFill,
      bodyFill: "#dc2626",
      bodyStroke,
      ringStroke: "#dc2626",
      ringOpacity: "1",
      ringWidth: "2.4",
      pillBg: "#dc2626",
      pillText: "#ffffff",
      pillBorder: "#ffffff",
    };
  }

  if (congested || lowFuel) {
    return {
      discFill,
      bodyFill: "#f37021",
      bodyStroke,
      ringStroke: "#dc2626",
      ringOpacity: "1",
      ringWidth: "2.4",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#fca5a5" : "#dc2626",
      pillBorder: "#dc2626",
    };
  }

  if (vehicle.status === "PAUSED" || vehicle.status === "DWELLING") {
    return {
      discFill,
      bodyFill: "#d97706",
      bodyStroke,
      ringStroke: isSelected || isFollowed ? "#f37021" : "#d97706",
      ringOpacity: isSelected || isFollowed ? "1" : "0.85",
      ringWidth: isSelected || isFollowed ? "2.4" : "2",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#f8fafc" : "#0f172a",
      pillBorder: isSelected || isFollowed ? "#f37021" : "#d97706",
    };
  }

  if (vehicle.status === "IDLE" || vehicle.status === "COMPLETED") {
    return {
      discFill,
      bodyFill: "#64748b",
      bodyStroke,
      ringStroke: isSelected || isFollowed ? "#f37021" : "#64748b",
      ringOpacity: isSelected || isFollowed ? "0.95" : "0.55",
      ringWidth: isSelected || isFollowed ? "2.4" : "1.8",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#cbd5e1" : "#475569",
      pillBorder: isSelected || isFollowed ? "#f37021" : "#94a3b8",
    };
  }

  return {
    discFill,
    bodyFill: "#f37021",
    bodyStroke,
    ringStroke: isSelected || isFollowed ? "#f37021" : isDark ? "#f8fafc" : "#0f172a",
    ringOpacity: isSelected || isFollowed ? "1" : isDark ? "0.65" : "0.24",
    ringWidth: isSelected || isFollowed ? "2.4" : "1.8",
    pillBg: isSelected || isFollowed ? "#f37021" : isDark ? "#0f172a" : "#ffffff",
    pillText: isSelected || isFollowed ? "#ffffff" : isDark ? "#f8fafc" : "#0f172a",
    pillBorder: isSelected || isFollowed ? "#ffffff" : "#f37021",
  };
}

function createBusMarkerDom(
  tripId: string,
  onClick: (id: string) => void,
): Omit<
  MarkerHandle,
  "marker" | "headingDeg" | "lastLat" | "lastLng" | "lastScreenHeading" | "lastAppearanceKey"
> {
  // CRITICAL: Outer rootEl is owned by MapLibre translate().
  // NEVER apply relative/static/sticky/fixed or transform/transition-transform to rootEl.
  const rootEl = document.createElement("button");
  rootEl.type = "button";
  rootEl.dataset.busMarker = "true";
  rootEl.dataset.tripId = tripId;
  rootEl.style.position = "absolute";
  rootEl.style.top = "0";
  rootEl.style.left = "0";
  rootEl.style.width = "44px";
  rootEl.style.height = "44px";
  rootEl.className =
    "group block h-11 w-11 cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange";
  rootEl.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick(tripId);
  });

  // Inner positioning wrapper isolates local anchoring & flex centering from MapLibre's root box
  const innerEl = document.createElement("span");
  innerEl.className = "relative flex h-11 w-11 items-center justify-center";

  // Floating horizontal 0deg badge stack positioned above the bus so the bus SVG stays centered on the road polyline
  const badgeStackEl = document.createElement("span");
  badgeStackEl.className =
    "pointer-events-none absolute bottom-full left-1/2 mb-0.5 flex -translate-x-1/2 flex-col items-center gap-0.5";

  // Horizontal out-of-fuel label shown strictly when fuel === 0%
  const outOfFuelBadgeEl = document.createElement("span");
  outOfFuelBadgeEl.className =
    "hidden whitespace-nowrap rounded-full bg-[#dc2626] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white shadow-sm";
  outOfFuelBadgeEl.textContent = "Hết xăng (0%)";
  badgeStackEl.appendChild(outOfFuelBadgeEl);

  // Horizontal vehicleCode pill (strictly 0deg regardless of bus heading or map rotation)
  const codePillEl = document.createElement("span");
  codePillEl.className =
    "block max-w-28 truncate rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold leading-none tracking-tight tabular-nums";
  badgeStackEl.appendChild(codePillEl);

  innerEl.appendChild(badgeStackEl);

  // Inner rotator ONLY rotates the directional bus SVG around its exact (18, 18) geometric center
  const rotatorEl = document.createElement("div");
  rotatorEl.className = "pointer-events-none flex h-9 w-9 items-center justify-center";

  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("width", "36");
  svg.setAttribute("height", "36");
  svg.setAttribute("aria-hidden", "true");

  // Swiss cartographic contrast puck centered strictly at (18, 18) for clean separation over #f37021 tracks
  const svgRingCircle = document.createElementNS(svgNs, "circle");
  svgRingCircle.setAttribute("cx", "18");
  svgRingCircle.setAttribute("cy", "18");
  svgRingCircle.setAttribute("r", "14.5");
  svgRingCircle.setAttribute("fill", "#ffffff");
  svgRingCircle.setAttribute("stroke", "#0f172a");
  svgRingCircle.setAttribute("stroke-opacity", "0.24");
  svgRingCircle.setAttribute("stroke-width", "1.8");
  svg.appendChild(svgRingCircle);

  // Top-down directional shuttle hull pointing North (0deg), geometrically centered at (18, 18) (y: 6..30, x: 12.5..23.5)
  const svgBodyPath = document.createElementNS(svgNs, "path");
  svgBodyPath.setAttribute(
    "d",
    "M18 6 L23.5 11.8 L23.5 27.2 C23.5 28.75 22.25 30 20.7 30 L15.3 30 C13.75 30 12.5 28.75 12.5 27.2 L12.5 11.8 Z",
  );
  svgBodyPath.setAttribute("fill", "#f37021");
  svgBodyPath.setAttribute("stroke", "#ffffff");
  svgBodyPath.setAttribute("stroke-width", "1.2");
  svgBodyPath.setAttribute("stroke-linejoin", "round");
  svg.appendChild(svgBodyPath);

  // Panoramic windshield & directional nose cue
  const windshield = document.createElementNS(svgNs, "path");
  windshield.setAttribute("d", "M14.3 13 L21.7 13 L20.8 17.4 L15.2 17.4 Z");
  windshield.setAttribute("fill", "#0f172a");
  windshield.setAttribute("fill-opacity", "0.82");
  svg.appendChild(windshield);

  const rearBar = document.createElementNS(svgNs, "rect");
  rearBar.setAttribute("x", "14.6");
  rearBar.setAttribute("y", "25.2");
  rearBar.setAttribute("width", "6.8");
  rearBar.setAttribute("height", "2.2");
  rearBar.setAttribute("rx", "1.1");
  rearBar.setAttribute("fill", "#ffffff");
  rearBar.setAttribute("fill-opacity", "0.45");
  svg.appendChild(rearBar);

  const noseChevron = document.createElementNS(svgNs, "path");
  noseChevron.setAttribute("d", "M15.8 10.7 L18 8.1 L20.2 10.7");
  noseChevron.setAttribute("fill", "none");
  noseChevron.setAttribute("stroke", "#ffffff");
  noseChevron.setAttribute("stroke-width", "1.6");
  noseChevron.setAttribute("stroke-linecap", "round");
  noseChevron.setAttribute("stroke-linejoin", "round");
  svg.appendChild(noseChevron);

  rotatorEl.appendChild(svg);
  innerEl.appendChild(rotatorEl);
  rootEl.appendChild(innerEl);

  return {
    rootEl,
    badgeStackEl,
    rotatorEl,
    svgBodyPath,
    svgRingCircle,
    codePillEl,
    outOfFuelBadgeEl,
  };
}

function getVehicleStatusLabelVi(vehicle: VehicleSimState): {
  label: string;
  variant: "live" | "warning" | "critical" | "neutral";
  showSeparateCongestionBadge: boolean;
} {
  const congested = isVehicleCongested(vehicle);
  if (isVehicleOutOfFuel(vehicle)) {
    return { label: "Hết xăng (0%)", variant: "critical", showSeparateCongestionBadge: false };
  }
  switch (vehicle.status) {
    case "RUNNING":
      if (congested) {
        return { label: "Đang kẹt xe", variant: "critical", showSeparateCongestionBadge: false };
      }
      return { label: "Đang chạy", variant: "live", showSeparateCongestionBadge: false };
    case "DWELLING":
      return {
        label:
          vehicle.remainingDwellSec > 0
            ? `Dừng trạm (${Math.ceil(vehicle.remainingDwellSec)}s)`
            : "Đang dừng trạm",
        variant: "warning",
        showSeparateCongestionBadge: congested,
      };
    case "PAUSED":
      return {
        label: "Tạm dừng",
        variant: "warning",
        showSeparateCongestionBadge: congested,
      };
    case "COMPLETED":
      return { label: "Hoàn thành", variant: "neutral", showSeparateCongestionBadge: false };
    default:
      return { label: "Chờ xuất bến", variant: "neutral", showSeparateCongestionBadge: false };
  }
}

export function BusMarkerLayer({
  vehicles,
  routeGeometries,
  selectedTripId,
  followedTripId = null,
  onSelectVehicle,
  onToggleFollow,
  onCancelFollow,
  onRefuelVehicle,
  showPopupOnClick = true,
  hide2DBusBody = false,
  chaseCamera3D = false,
  motionChannel,
  chaseControlsRef,
}: BusMarkerLayerProps) {
  const { map, theme } = useMapContext();
  const isDark = theme === "dark";

  const [internalSelectedTripId, setInternalSelectedTripId] = useState<string | null>(null);
  const activeSelectedTripId =
    selectedTripId !== undefined ? selectedTripId : internalSelectedTripId;

  const markersRef = useRef<Map<string, MarkerHandle>>(new Map());
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [popupContainer, setPopupContainer] = useState<HTMLDivElement | null>(null);
  const chaseStateRef = useRef<ChaseCameraState | null>(null);
  const userOrbitOffsetRef = useRef<number>(0);
  const userPitchRef = useRef<number>(CHASE_CAMERA_PITCH_DEG);
  const userZoomRef = useRef<number>(CHASE_CAMERA_ZOOM);
  const isUserAdjustingCameraRef = useRef<boolean>(false);
  const blendRafRef = useRef<number | null>(null);
  const latestFollowedPoseRef = useRef<{
    tripId: string;
    lat: number;
    lng: number;
    headingDeg: number;
    snapped: boolean;
  } | null>(null);

  const selectedTripIdRef = useRef(activeSelectedTripId);
  selectedTripIdRef.current = activeSelectedTripId;
  const followedTripIdRef = useRef(followedTripId);
  followedTripIdRef.current = followedTripId;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const hide2DBusBodyRef = useRef(hide2DBusBody);
  hide2DBusBodyRef.current = hide2DBusBody;
  const chaseCamera3DRef = useRef(chaseCamera3D);
  chaseCamera3DRef.current = chaseCamera3D;
  const isControlledSelectionRef = useRef(selectedTripId !== undefined);
  isControlledSelectionRef.current = selectedTripId !== undefined;
  const onSelectVehicleRef = useRef(onSelectVehicle);
  onSelectVehicleRef.current = onSelectVehicle;
  const onCancelFollowRef = useRef(onCancelFollow);
  onCancelFollowRef.current = onCancelFollow;

  const handleMarkerClick = useCallback((tripId: string) => {
    if (!isControlledSelectionRef.current) {
      setInternalSelectedTripId(tripId);
    }
    onSelectVehicleRef.current?.(tripId);
  }, []);

  const applyMarkerAppearance = useCallback(
    (handle: MarkerHandle, vehicle: VehicleSimState) => {
      const isSelected = selectedTripIdRef.current === vehicle.tripId;
      const isFollowed = followedTripIdRef.current === vehicle.tripId;
      const hideBody = hide2DBusBodyRef.current;
      const chase = chaseCamera3DRef.current;
      const outOfFuel = isVehicleOutOfFuel(vehicle);
      const lowFuel = isVehicleLowFuel(vehicle);
      const congested = isVehicleCongested(vehicle);
      const appearanceKey = `${vehicle.vehicleCode}|${vehicle.routeCode}|${vehicle.status}|${isSelected ? 1 : 0}|${isFollowed ? 1 : 0}|${isDarkRef.current ? 1 : 0}|${hideBody ? 1 : 0}|${chase ? 1 : 0}|${outOfFuel ? 1 : 0}|${lowFuel ? 1 : 0}|${congested ? 1 : 0}`;
      if (handle.lastAppearanceKey === appearanceKey) {
        return;
      }
      handle.lastAppearanceKey = appearanceKey;

      const palette = getMarkerPalette(vehicle, isSelected, isFollowed, isDarkRef.current);

      handle.rootEl.dataset.vehicleCode = vehicle.vehicleCode;
      handle.rootEl.setAttribute(
        "aria-label",
        `Xe ${vehicle.vehicleCode} tuyến ${vehicle.routeCode}`,
      );
      handle.rootEl.style.zIndex = isSelected || isFollowed ? "20" : "10";

      handle.codePillEl.textContent = vehicle.vehicleCode;
      handle.codePillEl.title = vehicle.vehicleCode;
      handle.codePillEl.style.backgroundColor = palette.pillBg;
      handle.codePillEl.style.color = palette.pillText;
      handle.codePillEl.style.borderColor = palette.pillBorder;

      if (outOfFuel) {
        handle.outOfFuelBadgeEl.classList.remove("hidden");
      } else {
        handle.outOfFuelBadgeEl.classList.add("hidden");
      }

      handle.rotatorEl.style.display = hideBody ? "none" : "flex";
      handle.badgeStackEl.style.marginBottom = hideBody
        ? isFollowed && chase
          ? "44px"
          : "22px"
        : "2px";

      if (!hideBody) {
        handle.svgBodyPath.setAttribute("fill", palette.bodyFill);
        handle.svgBodyPath.setAttribute("stroke", palette.bodyStroke);
        handle.svgRingCircle.setAttribute("fill", palette.discFill);
        handle.svgRingCircle.setAttribute("stroke", palette.ringStroke);
        handle.svgRingCircle.setAttribute("stroke-opacity", palette.ringOpacity);
        handle.svgRingCircle.setAttribute("stroke-width", palette.ringWidth);
      }
    },
    [],
  );

  const applyChaseCameraFrame = useCallback(
    (
      mapInstance: maplibregl.Map,
      pose: {
        tripId: string;
        lat: number;
        lng: number;
        headingDeg: number;
        snapped: boolean;
      },
      nowMs: number,
    ): boolean => {
      if (isUserAdjustingCameraRef.current) {
        return false;
      }

      const prev = chaseStateRef.current;
      if (prev && prev.tripId === pose.tripId && nowMs - prev.lastFrameMs < 1) {
        return prev.entryFrom !== null && prev.entryDurationMs > 0;
      }

      const result = stepChaseCameraRig(prev, {
        tripId: pose.tripId,
        lat: pose.lat,
        lng: pose.lng,
        headingDeg: pose.headingDeg,
        snapped: pose.snapped,
        nowMs,
        reducedMotion: readReducedMotion(),
        currentCamera: readMapCameraPose(mapInstance),
        orbitBearingOffsetDeg: userOrbitOffsetRef.current,
        targetPitchDeg: userPitchRef.current,
        targetZoom: userZoomRef.current,
      });
      chaseStateRef.current = result.state;
      mapInstance.jumpTo({
        center: result.camera.center,
        bearing: result.camera.bearing,
        pitch: result.camera.pitch,
        zoom: result.camera.zoom,
      });
      return result.isBlendingEntry;
    },
    [],
  );

  const runChaseCameraBlend = useCallback(
    (durationMs: number) => {
      if (!map || !followedTripIdRef.current || !chaseCamera3DRef.current) return;
      const activePose = latestFollowedPoseRef.current;
      if (!activePose || activePose.tripId !== followedTripIdRef.current) return;

      if (blendRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(blendRafRef.current);
        blendRafRef.current = null;
      }

      const startNowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const prev = chaseStateRef.current;
      const currentCamera = readMapCameraPose(map);
      chaseStateRef.current = {
        tripId: activePose.tripId,
        smoothedBearingDeg: prev?.smoothedBearingDeg ?? normalizeAngle360(activePose.headingDeg),
        lastLat: activePose.lat,
        lastLng: activePose.lng,
        lastFrameMs: startNowMs - 16,
        entryStartMs: startNowMs,
        entryDurationMs: readReducedMotion() ? 0 : durationMs,
        entryFrom: readReducedMotion() ? null : currentCamera,
      };

      const stillBlending = applyChaseCameraFrame(map, activePose, startNowMs);
      if (!stillBlending || typeof window === "undefined") return;

      const stepBlend = (frameNowMs: number) => {
        if (
          isUserAdjustingCameraRef.current ||
          !followedTripIdRef.current ||
          !chaseCamera3DRef.current
        ) {
          blendRafRef.current = null;
          return;
        }
        const latest = latestFollowedPoseRef.current;
        if (!latest || latest.tripId !== followedTripIdRef.current) {
          blendRafRef.current = null;
          return;
        }
        const keepBlending = applyChaseCameraFrame(map, latest, frameNowMs);
        if (keepBlending) {
          blendRafRef.current = window.requestAnimationFrame(stepBlend);
        } else {
          blendRafRef.current = null;
        }
      };

      blendRafRef.current = window.requestAnimationFrame(stepBlend);
    },
    [map, applyChaseCameraFrame],
  );

  // Expose quick interactive orbit / zoom controls to parent HUD while following
  useEffect(() => {
    if (!chaseControlsRef) return;
    chaseControlsRef.current = {
      flipOrbit180: () => {
        const current = userOrbitOffsetRef.current;
        const next = Math.abs(shortestAngleDeltaDeg(current, 180)) < 45 ? 0 : 180;
        userOrbitOffsetRef.current = next;
        runChaseCameraBlend(480);
      },
      adjustZoom: (delta: number) => {
        userZoomRef.current = Math.max(
          CHASE_CAMERA_MIN_ZOOM,
          Math.min(CHASE_CAMERA_MAX_ZOOM, userZoomRef.current + delta),
        );
        runChaseCameraBlend(260);
      },
      resetView: () => {
        userOrbitOffsetRef.current = 0;
        userPitchRef.current = CHASE_CAMERA_PITCH_DEG;
        userZoomRef.current = CHASE_CAMERA_ZOOM;
        runChaseCameraBlend(420);
      },
    };
    return () => {
      chaseControlsRef.current = null;
    };
  }, [chaseControlsRef, runChaseCameraBlend]);

  // Imperative 60fps rAF frame handler: zero React reconciliation while gliding,
  // with viewport culling + delta checks to avoid redundant DOM writes for stationary or offscreen buses.
  const handleInterpolatedFrame = useCallback(
    (interpolated: readonly InterpolatedVehicle[]) => {
      if (!map) return;

      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const hideBody = hide2DBusBodyRef.current;
      const mapBearing = hideBody ? 0 : map.getBearing();
      const viewBounds = map.getBounds();
      const padDeg = 0.012;
      const minLng = viewBounds.getWest() - padDeg;
      const maxLng = viewBounds.getEast() + padDeg;
      const minLat = viewBounds.getSouth() - padDeg;
      const maxLat = viewBounds.getNorth() + padDeg;

      for (let i = 0; i < interpolated.length; i += 1) {
        const vehicle = interpolated[i];
        const isFollowed = followedTripIdRef.current === vehicle.tripId;
        const isSelected = selectedTripIdRef.current === vehicle.tripId;
        const inViewport =
          isFollowed ||
          isSelected ||
          (vehicle.lng >= minLng &&
            vehicle.lng <= maxLng &&
            vehicle.lat >= minLat &&
            vehicle.lat <= maxLat);

        const handle = markersRef.current.get(vehicle.tripId);
        if (handle) {
          handle.headingDeg = vehicle.headingDeg;
          if (inViewport || vehicle.snapped) {
            if (
              Math.abs(handle.lastLat - vehicle.lat) > 1e-6 ||
              Math.abs(handle.lastLng - vehicle.lng) > 1e-6
            ) {
              handle.lastLat = vehicle.lat;
              handle.lastLng = vehicle.lng;
              handle.marker.setLngLat([vehicle.lng, vehicle.lat]);
            }
            if (!hideBody) {
              const screenHeading = normalizeAngle360(vehicle.headingDeg - mapBearing);
              if (Math.abs(handle.lastScreenHeading - screenHeading) >= 0.35) {
                handle.lastScreenHeading = screenHeading;
                handle.rotatorEl.style.transform = `rotate(${screenHeading.toFixed(1)}deg)`;
              }
            }
          }
        }

        if (isFollowed) {
          const pose = {
            tripId: vehicle.tripId,
            lat: vehicle.lat,
            lng: vehicle.lng,
            headingDeg: vehicle.headingDeg,
            snapped: vehicle.snapped,
          };
          latestFollowedPoseRef.current = pose;

          if (chaseCamera3DRef.current) {
            applyChaseCameraFrame(map, pose, nowMs);
          } else {
            chaseStateRef.current = null;
            map.jumpTo({ center: [vehicle.lng, vehicle.lat] });
          }
        }

        if (popupRef.current && isSelected) {
          popupRef.current.setLngLat([vehicle.lng, vehicle.lat]);
        }
      }
    },
    [map, applyChaseCameraFrame],
  );

  // Sync MapLibre Marker lifecycles BEFORE useInterpolatedVehicles so initial synchronous onFrame always finds newly added markers
  useEffect(() => {
    if (!map) return;

    const currentIds = new Set<string>();
    const mapBearing = map.getBearing();
    for (const vehicle of vehicles) {
      currentIds.add(vehicle.tripId);
      let handle = markersRef.current.get(vehicle.tripId);
      if (!handle) {
        const dom = createBusMarkerDom(vehicle.tripId, handleMarkerClick);
        const marker = new maplibregl.Marker({
          element: dom.rootEl,
          anchor: "center",
        })
          .setLngLat([vehicle.lng, vehicle.lat])
          .addTo(map);
        const initialScreenHeading = normalizeAngle360(vehicle.headingDeg - mapBearing);
        if (!hide2DBusBodyRef.current) {
          dom.rotatorEl.style.transform = `rotate(${initialScreenHeading.toFixed(1)}deg)`;
        }
        handle = {
          ...dom,
          marker,
          headingDeg: vehicle.headingDeg,
          lastLat: vehicle.lat,
          lastLng: vehicle.lng,
          lastScreenHeading: initialScreenHeading,
          lastAppearanceKey: "",
        };
        markersRef.current.set(vehicle.tripId, handle);
      }
      applyMarkerAppearance(handle, vehicle);
    }

    for (const [tripId, handle] of markersRef.current.entries()) {
      if (!currentIds.has(tripId)) {
        handle.marker.remove();
        markersRef.current.delete(tripId);
      }
    }
  }, [
    map,
    vehicles,
    activeSelectedTripId,
    followedTripId,
    isDark,
    hide2DBusBody,
    chaseCamera3D,
    handleMarkerClick,
    applyMarkerAppearance,
  ]);

  useEffect(() => {
    if (!motionChannel) return;
    return motionChannel.subscribe(handleInterpolatedFrame);
  }, [motionChannel, handleInterpolatedFrame]);

  // Drive 60fps polyline-locked interpolation via pure hook when no shared motionChannel is supplied
  useInterpolatedVehicles(vehicles, {
    onFrame: handleInterpolatedFrame,
    emitReactState: false,
    routeGeometries,
    enabled: !motionChannel,
  });

  // Keep directional bus nose aligned to street geometry when user rotates map via compass (2D mode only)
  useEffect(() => {
    if (!map) return;

    const handleMapRotate = () => {
      if (hide2DBusBodyRef.current) return;
      const bearing = map.getBearing();
      for (const handle of markersRef.current.values()) {
        const screenHeading = normalizeAngle360(handle.headingDeg - bearing);
        if (Math.abs(handle.lastScreenHeading - screenHeading) >= 0.35) {
          handle.lastScreenHeading = screenHeading;
          handle.rotatorEl.style.transform = `rotate(${screenHeading.toFixed(1)}deg)`;
        }
      }
    };

    const handleMoveEnd = () => {
      const latest = motionChannel?.getLatest();
      if (!latest || latest.length === 0) return;
      handleInterpolatedFrame(latest);
    };

    map.on("rotate", handleMapRotate);
    map.on("moveend", handleMoveEnd);
    return () => {
      map.off("rotate", handleMapRotate);
      map.off("moveend", handleMoveEnd);
    };
  }, [map, motionChannel, handleInterpolatedFrame]);

  // Clean up all markers when MapCanvas unmounts
  useEffect(() => {
    const markers = markersRef.current;
    return () => {
      for (const handle of markers.values()) {
        handle.marker.remove();
      }
      markers.clear();
    };
  }, [map]);

  // Keep Follow Bus active during user zoom, 360° orbit (right-click / Ctrl+drag / 2-finger rotate), and pitch;
  // ONLY left-click panning away (`dragstart`) cancels Follow Bus.
  useEffect(() => {
    if (!map || !followedTripId) return;

    const captureUserOrbitCamera = () => {
      const busHeading =
        chaseStateRef.current?.smoothedBearingDeg ??
        latestFollowedPoseRef.current?.headingDeg ??
        0;
      userZoomRef.current = Math.max(
        CHASE_CAMERA_MIN_ZOOM,
        Math.min(CHASE_CAMERA_MAX_ZOOM, map.getZoom()),
      );
      userPitchRef.current = Math.max(
        0,
        Math.min(CHASE_CAMERA_MAX_PITCH_DEG, map.getPitch()),
      );
      userOrbitOffsetRef.current = shortestAngleDeltaDeg(busHeading, map.getBearing());
    };

    const handlePanAway = (event: { originalEvent?: Event }) => {
      if (Boolean(event.originalEvent)) {
        isUserAdjustingCameraRef.current = false;
        chaseStateRef.current = null;
        onCancelFollowRef.current?.();
      }
    };

    const handleUserOrbitOrZoomStart = (event: { originalEvent?: Event }) => {
      if (!Boolean(event.originalEvent)) return;
      isUserAdjustingCameraRef.current = true;
      if (blendRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(blendRafRef.current);
        blendRafRef.current = null;
      }
      if (chaseStateRef.current) {
        chaseStateRef.current = {
          ...chaseStateRef.current,
          entryFrom: null,
          entryDurationMs: 0,
        };
      }
    };

    const handleUserOrbitOrZoomMove = (event: { originalEvent?: Event }) => {
      if (Boolean(event.originalEvent) || isUserAdjustingCameraRef.current) {
        captureUserOrbitCamera();
      }
    };

    const handleUserOrbitOrZoomEnd = () => {
      if (!isUserAdjustingCameraRef.current) return;
      captureUserOrbitCamera();
      isUserAdjustingCameraRef.current = false;
      const latest = latestFollowedPoseRef.current;
      if (latest && latest.tripId === followedTripIdRef.current && chaseCamera3DRef.current) {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        applyChaseCameraFrame(map, latest, nowMs);
      }
    };

    map.on("dragstart", handlePanAway);
    map.on("zoomstart", handleUserOrbitOrZoomStart);
    map.on("rotatestart", handleUserOrbitOrZoomStart);
    map.on("pitchstart", handleUserOrbitOrZoomStart);
    map.on("zoom", handleUserOrbitOrZoomMove);
    map.on("rotate", handleUserOrbitOrZoomMove);
    map.on("pitch", handleUserOrbitOrZoomMove);
    map.on("zoomend", handleUserOrbitOrZoomEnd);
    map.on("rotateend", handleUserOrbitOrZoomEnd);
    map.on("pitchend", handleUserOrbitOrZoomEnd);

    return () => {
      isUserAdjustingCameraRef.current = false;
      map.off("dragstart", handlePanAway);
      map.off("zoomstart", handleUserOrbitOrZoomStart);
      map.off("rotatestart", handleUserOrbitOrZoomStart);
      map.off("pitchstart", handleUserOrbitOrZoomStart);
      map.off("zoom", handleUserOrbitOrZoomMove);
      map.off("rotate", handleUserOrbitOrZoomMove);
      map.off("pitch", handleUserOrbitOrZoomMove);
      map.off("zoomend", handleUserOrbitOrZoomEnd);
      map.off("rotateend", handleUserOrbitOrZoomEnd);
      map.off("pitchend", handleUserOrbitOrZoomEnd);
    };
  }, [map, followedTripId, applyChaseCameraFrame]);

  const hasFollowedVehicle = Boolean(
    followedTripId && vehicles.some((vehicle) => vehicle.tripId === followedTripId),
  );

  // Engage camera immediately when user activates Follow Bus or switches 2D -> 3D (including smooth live-target entry glide behind tail)
  useEffect(() => {
    if (!map || !followedTripId || !hasFollowedVehicle) {
      chaseStateRef.current = null;
      latestFollowedPoseRef.current = null;
      userOrbitOffsetRef.current = 0;
      userPitchRef.current = CHASE_CAMERA_PITCH_DEG;
      userZoomRef.current = CHASE_CAMERA_ZOOM;
      isUserAdjustingCameraRef.current = false;
      if (blendRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(blendRafRef.current);
        blendRafRef.current = null;
      }
      return;
    }

    // Fresh default behind-the-tail angle whenever switching to a newly followed bus
    userOrbitOffsetRef.current = 0;
    userPitchRef.current = CHASE_CAMERA_PITCH_DEG;
    userZoomRef.current = CHASE_CAMERA_ZOOM;
    isUserAdjustingCameraRef.current = false;

    const target = vehicles.find((vehicle) => vehicle.tripId === followedTripId);
    if (!target) return;

    const seedPose =
      latestFollowedPoseRef.current && latestFollowedPoseRef.current.tripId === followedTripId
        ? latestFollowedPoseRef.current
        : {
            tripId: target.tripId,
            lat: target.lat,
            lng: target.lng,
            headingDeg: target.headingDeg,
            snapped: false,
          };
    latestFollowedPoseRef.current = seedPose;

    if (!chaseCamera3D) {
      chaseStateRef.current = null;
      map.jumpTo({ center: [seedPose.lng, seedPose.lat] });
      return;
    }

    // Reset rig so it glides smoothly from the current overview camera down behind the bus tail
    chaseStateRef.current = null;
    const startNowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    let stillBlending = applyChaseCameraFrame(map, seedPose, startNowMs);
    if (!stillBlending || typeof window === "undefined") {
      return;
    }

    let rafId: number | null = null;
    const stepEntryGlide = (frameNowMs: number) => {
      if (followedTripIdRef.current !== followedTripId || !chaseCamera3DRef.current) {
        rafId = null;
        return;
      }
      const activePose = latestFollowedPoseRef.current;
      if (!activePose || activePose.tripId !== followedTripId) {
        rafId = null;
        return;
      }
      stillBlending = applyChaseCameraFrame(map, activePose, frameNowMs);
      if (stillBlending) {
        rafId = window.requestAnimationFrame(stepEntryGlide);
      } else {
        rafId = null;
      }
    };

    rafId = window.requestAnimationFrame(stepEntryGlide);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
    // Only trigger entry glide when followedTripId, target availability, or chaseCamera3D changes; ongoing 60fps chase happens inside handleInterpolatedFrame
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, followedTripId, hasFollowedVehicle, chaseCamera3D, applyChaseCameraFrame]);

  const selectedVehicle = useMemo(
    () =>
      showPopupOnClick && activeSelectedTripId
        ? vehicles.find((vehicle) => vehicle.tripId === activeSelectedTripId) ?? null
        : null,
    [showPopupOnClick, activeSelectedTripId, vehicles],
  );

  // Manage MapLibre Popup portal for selected vehicle status
  useEffect(() => {
    if (!map || !selectedVehicle) {
      popupRef.current?.remove();
      popupRef.current = null;
      setPopupContainer(null);
      return;
    }

    const container = document.createElement("div");
    // Directional offset clears the floating vehicleCode pill above the marker without widening side/bottom anchors
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: {
        center: [0, 0],
        top: [0, 22],
        "top-left": [0, 22],
        "top-right": [0, 22],
        bottom: [0, -46],
        "bottom-left": [0, -46],
        "bottom-right": [0, -46],
        left: [22, 0],
        right: [-22, 0],
      },
      maxWidth: "320px",
      className: `gps-bus-map-popup ${isDark ? "gps-bus-map-popup-dark" : ""}`.trim(),
    })
      .setLngLat([selectedVehicle.lng, selectedVehicle.lat])
      .setDOMContent(container)
      .addTo(map);

    popupRef.current = popup;
    setPopupContainer(container);

    return () => {
      popup.remove();
      if (popupRef.current === popup) {
        popupRef.current = null;
      }
      setPopupContainer(null);
    };
    // Re-create popup only when the selected tripId or map/theme changes; coordinates follow smoothly via setLngLat
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, selectedVehicle?.tripId, isDark]);

  if (!selectedVehicle || !popupContainer) {
    return null;
  }

  const statusMeta = getVehicleStatusLabelVi(selectedVehicle);
  const outOfFuel = isVehicleOutOfFuel(selectedVehicle);
  const lowFuel = isVehicleLowFuel(selectedVehicle);
  const isFollowing = followedTripId === selectedVehicle.tripId;

  const handleClosePopup = () => {
    if (selectedTripId === undefined) {
      setInternalSelectedTripId(null);
    }
    onSelectVehicle?.(null);
  };

  return createPortal(
    <div
      className={`w-[292px] rounded-2xl border p-3.5 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.22)] ${
        isDark
          ? "border-glass-border bg-fpt-navy text-slate-50"
          : "border-whisper-border bg-surface text-fpt-navy"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="orange" dark={isDark} className="font-mono tabular-nums">
              {selectedVehicle.routeCode}
            </Badge>
            <span
              className="max-w-36 truncate font-mono text-xs font-semibold tabular-nums"
              title={selectedVehicle.vehicleCode}
            >
              Xe {selectedVehicle.vehicleCode}
            </span>
          </div>
          <p
            className={`mt-1 line-clamp-1 text-xs ${
              isDark ? "text-slate-300" : "text-muted-slate"
            }`}
          >
            {selectedVehicle.routeName}
          </p>
        </div>

        <Button
          variant="ghost"
          size="icon"
          dark={isDark}
          aria-label="Đóng thông tin xe"
          onClick={handleClosePopup}
          className="-mr-1.5 -mt-1.5"
        >
          <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Badge variant={statusMeta.variant} dark={isDark}>
          {outOfFuel ? (
            <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
          ) : statusMeta.variant === "critical" ? (
            <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
          ) : null}
          {statusMeta.label}
        </Badge>

        {statusMeta.showSeparateCongestionBadge ? (
          <Badge variant="critical" dark={isDark}>
            <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Đang kẹt xe
          </Badge>
        ) : null}

        {lowFuel ? (
          <Badge variant="critical" dark={isDark}>
            <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Sắp hết xăng
          </Badge>
        ) : null}
      </div>

      <dl
        className={`mt-3 grid grid-cols-3 gap-2 border-y py-2.5 text-xs ${
          isDark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        <div>
          <dt
            className={`flex items-center gap-1 text-[11px] ${
              isDark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            <Gauge className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Vận tốc
          </dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold tabular-nums">
            {selectedVehicle.speedKmh.toFixed(1)} km/h
          </dd>
        </div>

        <div>
          <dt
            className={`flex items-center gap-1 text-[11px] ${
              isDark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Nhiên liệu
          </dt>
          <dd
            className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
              outOfFuel || lowFuel ? "text-status-critical" : ""
            }`}
          >
            {selectedVehicle.fuelLevelPct.toFixed(1)}%
          </dd>
        </div>

        <div>
          <dt
            className={`flex items-center gap-1 text-[11px] ${
              isDark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            <Compass className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            Hướng
          </dt>
          <dd className="mt-0.5 font-mono text-xs font-semibold tabular-nums">
            {Math.round(normalizeAngle360(selectedVehicle.headingDeg)) % 360}°
          </dd>
        </div>
      </dl>

      <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
        <div className="min-w-0">
          <span className={isDark ? "text-slate-400" : "text-caption-slate"}>
            Trạm kế tiếp:{" "}
          </span>
          <span className="font-semibold">
            {selectedVehicle.nextStopName ?? "Điểm cuối"}
          </span>
        </div>
        <span className="shrink-0 font-mono font-semibold tabular-nums text-fpt-orange">
          {formatEtaVi(selectedVehicle.etaToNextStopSec)}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {onToggleFollow ? (
          <Button
            variant={isFollowing ? "primary" : "secondary"}
            size="sm"
            dark={isDark}
            className="flex-1"
            onClick={() => onToggleFollow(selectedVehicle.tripId)}
          >
            {isFollowing ? (
              <LocateFixed className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Navigation className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            )}
            {isFollowing
              ? chaseCamera3D
                ? "Đang theo xe 3D"
                : "Đang theo dõi"
              : chaseCamera3D
                ? "Góc nhìn theo xe"
                : "Theo dõi xe"}
          </Button>
        ) : null}

        {outOfFuel && onRefuelVehicle ? (
          <Button
            variant="danger"
            size="sm"
            dark={isDark}
            className="flex-1"
            onClick={() => onRefuelVehicle(selectedVehicle.tripId)}
          >
            <Fuel className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            Đổ đầy 100%
          </Button>
        ) : null}
      </div>
    </div>,
    popupContainer,
  );
}
