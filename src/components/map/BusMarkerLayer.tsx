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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMapContext } from "@/components/map/MapCanvas";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  normalizeAngle360,
  useInterpolatedVehicles,
  type InterpolatedVehicle,
} from "@/hooks/useInterpolatedVehicles";
import {
  formatEtaVi,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
} from "@/lib/routePlanner";
import type { VehicleSimState } from "@/types/telemetry";

export { isVehicleCongested, isVehicleLowFuel, isVehicleOutOfFuel };

export interface BusMarkerLayerProps {
  vehicles: readonly VehicleSimState[];
  selectedTripId?: string | null;
  followedTripId?: string | null;
  onSelectVehicle?: (tripId: string | null) => void;
  onToggleFollow?: (tripId: string) => void;
  onCancelFollow?: () => void;
  onRefuelVehicle?: (tripId: string) => void;
  showPopupOnClick?: boolean;
}

interface MarkerHandle {
  marker: maplibregl.Marker;
  rootEl: HTMLButtonElement;
  rotatorEl: HTMLDivElement;
  svgBodyPath: SVGPathElement;
  svgRingCircle: SVGCircleElement;
  codePillEl: HTMLSpanElement;
  outOfFuelBadgeEl: HTMLSpanElement;
}

function getMarkerPalette(
  vehicle: VehicleSimState,
  isSelected: boolean,
  isFollowed: boolean,
  isDark: boolean,
): {
  bodyFill: string;
  ringStroke: string;
  ringOpacity: string;
  pillBg: string;
  pillText: string;
  pillBorder: string;
} {
  const outOfFuel = isVehicleOutOfFuel(vehicle);
  const lowFuel = isVehicleLowFuel(vehicle);
  const congested = isVehicleCongested(vehicle);

  if (outOfFuel) {
    return {
      bodyFill: "#dc2626",
      ringStroke: "#dc2626",
      ringOpacity: "0.95",
      pillBg: "#dc2626",
      pillText: "#ffffff",
      pillBorder: "#ffffff",
    };
  }

  if (congested || lowFuel) {
    return {
      bodyFill: "#f37021",
      ringStroke: "#dc2626",
      ringOpacity: "0.95",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#fca5a5" : "#dc2626",
      pillBorder: "#dc2626",
    };
  }

  if (vehicle.status === "PAUSED" || vehicle.status === "DWELLING") {
    return {
      bodyFill: "#d97706",
      ringStroke: isSelected || isFollowed ? "#f37021" : "#d97706",
      ringOpacity: isSelected || isFollowed ? "0.95" : "0.7",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#f8fafc" : "#0f172a",
      pillBorder: isSelected || isFollowed ? "#f37021" : "#d97706",
    };
  }

  if (vehicle.status === "IDLE" || vehicle.status === "COMPLETED") {
    return {
      bodyFill: "#64748b",
      ringStroke: isSelected || isFollowed ? "#f37021" : "#64748b",
      ringOpacity: isSelected || isFollowed ? "0.9" : "0.45",
      pillBg: isDark ? "#0f172a" : "#ffffff",
      pillText: isDark ? "#cbd5e1" : "#475569",
      pillBorder: isSelected || isFollowed ? "#f37021" : "#94a3b8",
    };
  }

  return {
    bodyFill: "#f37021",
    ringStroke: isSelected || isFollowed ? "#f37021" : "#ffffff",
    ringOpacity: isSelected || isFollowed ? "0.95" : "0.9",
    pillBg: isSelected || isFollowed ? "#f37021" : isDark ? "#0f172a" : "#ffffff",
    pillText: isSelected || isFollowed ? "#ffffff" : isDark ? "#f8fafc" : "#0f172a",
    pillBorder: isSelected || isFollowed ? "#ffffff" : "#f37021",
  };
}

function createBusMarkerDom(tripId: string, onClick: (id: string) => void): Omit<MarkerHandle, "marker"> {
  // CRITICAL: Outer rootEl is owned by MapLibre translate(). NEVER set transform/transition-transform on rootEl.
  const rootEl = document.createElement("button");
  rootEl.type = "button";
  rootEl.className =
    "group relative flex h-11 w-11 cursor-pointer items-center justify-center border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange";
  rootEl.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick(tripId);
  });

  // Floating horizontal 0deg badge stack positioned above the bus so the bus SVG stays centered on the road polyline
  const badgeStackEl = document.createElement("span");
  badgeStackEl.className =
    "pointer-events-none absolute bottom-full mb-0.5 flex flex-col items-center gap-0.5";

  // Horizontal out-of-fuel label shown strictly when fuel === 0%
  const outOfFuelBadgeEl = document.createElement("span");
  outOfFuelBadgeEl.className =
    "hidden whitespace-nowrap rounded-full bg-[#dc2626] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white shadow-sm";
  outOfFuelBadgeEl.textContent = "Hết xăng (0%)";
  badgeStackEl.appendChild(outOfFuelBadgeEl);

  // Horizontal vehicleCode pill (strictly 0deg regardless of bus heading)
  const codePillEl = document.createElement("span");
  codePillEl.className =
    "block max-w-28 truncate rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold leading-none tabular-nums shadow-sm";
  badgeStackEl.appendChild(codePillEl);

  rootEl.appendChild(badgeStackEl);

  // Inner rotator ONLY rotates the directional bus SVG
  const rotatorEl = document.createElement("div");
  rotatorEl.className = "pointer-events-none flex h-9 w-9 items-center justify-center";
  rotatorEl.style.willChange = "transform";

  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("width", "36");
  svg.setAttribute("height", "36");
  svg.setAttribute("aria-hidden", "true");

  const svgRingCircle = document.createElementNS(svgNs, "circle");
  svgRingCircle.setAttribute("cx", "18");
  svgRingCircle.setAttribute("cy", "18");
  svgRingCircle.setAttribute("r", "15");
  svgRingCircle.setAttribute("fill", "rgba(15, 23, 42, 0.14)");
  svgRingCircle.setAttribute("stroke", "#ffffff");
  svgRingCircle.setAttribute("stroke-width", "2.5");
  svg.appendChild(svgRingCircle);

  // Directional top-down shuttle body pointing North (0deg)
  const svgBodyPath = document.createElementNS(svgNs, "path");
  svgBodyPath.setAttribute(
    "d",
    "M18 5 L24 12 L24 27 C24 28.65 22.65 30 21 30 L15 30 C13.35 30 12 28.65 12 27 L12 12 Z",
  );
  svgBodyPath.setAttribute("fill", "#f37021");
  svgBodyPath.setAttribute("stroke", "#ffffff");
  svgBodyPath.setAttribute("stroke-width", "1.6");
  svgBodyPath.setAttribute("stroke-linejoin", "round");
  svg.appendChild(svgBodyPath);

  // Windshield & directional nose cue
  const windshield = document.createElementNS(svgNs, "path");
  windshield.setAttribute("d", "M14.5 13 L21.5 13 L20.5 17.5 L15.5 17.5 Z");
  windshield.setAttribute("fill", "#0f172a");
  windshield.setAttribute("fill-opacity", "0.78");
  svg.appendChild(windshield);

  const noseChevron = document.createElementNS(svgNs, "path");
  noseChevron.setAttribute("d", "M15.5 10.5 L18 7.5 L20.5 10.5");
  noseChevron.setAttribute("fill", "none");
  noseChevron.setAttribute("stroke", "#ffffff");
  noseChevron.setAttribute("stroke-width", "1.6");
  noseChevron.setAttribute("stroke-linecap", "round");
  noseChevron.setAttribute("stroke-linejoin", "round");
  svg.appendChild(noseChevron);

  rotatorEl.appendChild(svg);
  rootEl.appendChild(rotatorEl);

  return {
    rootEl,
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
  selectedTripId,
  followedTripId = null,
  onSelectVehicle,
  onToggleFollow,
  onCancelFollow,
  onRefuelVehicle,
  showPopupOnClick = true,
}: BusMarkerLayerProps) {
  const { map, theme } = useMapContext();
  const isDark = theme === "dark";

  const [internalSelectedTripId, setInternalSelectedTripId] = useState<string | null>(null);
  const activeSelectedTripId =
    selectedTripId !== undefined ? selectedTripId : internalSelectedTripId;

  const markersRef = useRef<Map<string, MarkerHandle>>(new Map());
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [popupContainer, setPopupContainer] = useState<HTMLDivElement | null>(null);

  const selectedTripIdRef = useRef(activeSelectedTripId);
  selectedTripIdRef.current = activeSelectedTripId;
  const followedTripIdRef = useRef(followedTripId);
  followedTripIdRef.current = followedTripId;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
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
      const palette = getMarkerPalette(vehicle, isSelected, isFollowed, isDarkRef.current);

      handle.rootEl.setAttribute(
        "aria-label",
        `Xe ${vehicle.vehicleCode} tuyến ${vehicle.routeCode}, tốc độ ${vehicle.speedKmh.toFixed(1)} km/h`,
      );
      handle.rootEl.style.zIndex = isSelected || isFollowed ? "20" : "10";

      handle.codePillEl.textContent = vehicle.vehicleCode;
      handle.codePillEl.title = vehicle.vehicleCode;
      handle.codePillEl.style.backgroundColor = palette.pillBg;
      handle.codePillEl.style.color = palette.pillText;
      handle.codePillEl.style.borderColor = palette.pillBorder;

      if (isVehicleOutOfFuel(vehicle)) {
        handle.outOfFuelBadgeEl.classList.remove("hidden");
      } else {
        handle.outOfFuelBadgeEl.classList.add("hidden");
      }

      handle.svgBodyPath.setAttribute("fill", palette.bodyFill);
      handle.svgRingCircle.setAttribute("stroke", palette.ringStroke);
      handle.svgRingCircle.setAttribute("stroke-opacity", palette.ringOpacity);
    },
    [],
  );

  // Imperative 60fps rAF frame handler: zero React reconciliation while gliding
  const handleInterpolatedFrame = useCallback(
    (interpolated: readonly InterpolatedVehicle[]) => {
      if (!map) return;

      for (let i = 0; i < interpolated.length; i += 1) {
        const vehicle = interpolated[i];
        const handle = markersRef.current.get(vehicle.tripId);
        if (handle) {
          handle.marker.setLngLat([vehicle.lng, vehicle.lat]);
          handle.rotatorEl.style.transform = `rotate(${vehicle.headingDeg.toFixed(2)}deg)`;
        }

        if (followedTripIdRef.current === vehicle.tripId) {
          map.jumpTo({ center: [vehicle.lng, vehicle.lat] });
        }

        if (popupRef.current && selectedTripIdRef.current === vehicle.tripId) {
          popupRef.current.setLngLat([vehicle.lng, vehicle.lat]);
        }
      }
    },
    [map],
  );

  // Drive 60fps interpolation via pure hook
  useInterpolatedVehicles(vehicles, {
    onFrame: handleInterpolatedFrame,
    emitReactState: false,
  });

  // Sync MapLibre Marker lifecycles and visual status badges whenever fleet/selection/theme changes
  useEffect(() => {
    if (!map) return;

    const currentIds = new Set<string>();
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
        dom.rotatorEl.style.transform = `rotate(${vehicle.headingDeg.toFixed(2)}deg)`;
        handle = { ...dom, marker };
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
  }, [map, vehicles, activeSelectedTripId, followedTripId, isDark, handleMarkerClick, applyMarkerAppearance]);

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

  // Auto-cancel Follow Bus ONLY when user manually drags or zooms (Boolean(e.originalEvent) === true)
  useEffect(() => {
    if (!map || !followedTripId) return;

    const handleUserMapInteraction = (event: { originalEvent?: Event }) => {
      if (Boolean(event.originalEvent)) {
        onCancelFollowRef.current?.();
      }
    };

    map.on("dragstart", handleUserMapInteraction);
    map.on("zoomstart", handleUserMapInteraction);

    return () => {
      map.off("dragstart", handleUserMapInteraction);
      map.off("zoomstart", handleUserMapInteraction);
    };
  }, [map, followedTripId]);

  // Center immediately when user activates Follow Bus (even if bus is currently paused/dwelling)
  useEffect(() => {
    if (!map || !followedTripId) return;
    const target = vehicles.find((vehicle) => vehicle.tripId === followedTripId);
    if (!target) return;
    map.jumpTo({ center: [target.lng, target.lat] });
    // Only jump immediately on followedTripId change; ongoing updates happen inside handleInterpolatedFrame
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, followedTripId]);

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
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 26,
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
            {isFollowing ? "Đang bám theo" : "Bám theo xe"}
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
