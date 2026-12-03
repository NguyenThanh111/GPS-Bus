"use client";

import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Bus,
  Clock,
  GraduationCap,
  MapPin,
  TrainFront,
  X,
} from "lucide-react";
import * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMapContext } from "@/components/map/MapCanvas";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  computeStopIncomingEtas,
  formatDistanceVi,
  formatEtaVi,
  type ComputeStopIncomingEtasInput,
  type StopIncomingEtaItem,
} from "@/lib/routePlanner";
import type {
  FleetSnapshotRoute,
  StopKind,
  VehicleSimState,
} from "@/types/telemetry";
import type { CanonicalStop, RouteGeometry } from "@/types/transit";

export { computeStopIncomingEtas };
export type { ComputeStopIncomingEtasInput, StopIncomingEtaItem };

function StopKindIcon({ kind }: { kind: StopKind }) {
  switch (kind) {
    case "CAMPUS":
      return <GraduationCap className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />;
    case "METRO_STATION":
      return <TrainFront className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />;
    default:
      return <MapPin className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />;
  }
}

function getStopKindLabelVi(kind: StopKind): string {
  switch (kind) {
    case "CAMPUS":
      return "Campus FPTU";
    case "METRO_STATION":
      return "Ga Metro";
    default:
      return "Điểm đón";
  }
}

export interface StopEtaPopupProps {
  stop: CanonicalStop | null;
  routes: readonly FleetSnapshotRoute[];
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  tripAvgSpeedKmhById?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  simulatedEpochMs: number;
  onClose: () => void;
  onPlanFromStop?: (stop: CanonicalStop) => void;
  onPlanToStop?: (stop: CanonicalStop) => void;
  onSelectVehicle?: (tripId: string) => void;
}

export function StopEtaPopup({
  stop,
  routes,
  vehicles,
  routeGeometries,
  tripAvgSpeedKmhById,
  simulatedEpochMs,
  onClose,
  onPlanFromStop,
  onPlanToStop,
  onSelectVehicle,
}: StopEtaPopupProps) {
  const { map, theme } = useMapContext();
  const isDark = theme === "dark";
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [popupContainer, setPopupContainer] = useState<HTMLDivElement | null>(null);

  const stopLocationId = stop?.locationId ?? null;
  const stopLat = stop?.lat ?? null;
  const stopLng = stop?.lng ?? null;

  useEffect(() => {
    if (!map || !stopLocationId || stopLat === null || stopLng === null) {
      popupRef.current?.remove();
      popupRef.current = null;
      setPopupContainer(null);
      return;
    }

    const container = document.createElement("div");
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 16,
      maxWidth: "340px",
      className: `gps-bus-map-popup ${isDark ? "gps-bus-map-popup-dark" : ""}`.trim(),
    })
      .setLngLat([stopLng, stopLat])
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
  }, [map, stopLocationId, stopLat, stopLng, isDark]);

  const incomingVehicles = useMemo(() => {
    if (!stop) return [];
    return computeStopIncomingEtas({
      targetStop: stop,
      routes,
      vehicles,
      routeGeometries,
      tripAvgSpeedKmhById,
      simulatedEpochMs,
    });
  }, [stop, routes, vehicles, routeGeometries, tripAvgSpeedKmhById, simulatedEpochMs]);

  if (!stop || !popupContainer) {
    return null;
  }

  return createPortal(
    <div
      className={`w-[320px] max-w-[calc(100vw-32px)] rounded-2xl border p-3.5 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.22)] ${
        isDark
          ? "border-glass-border bg-fpt-navy text-slate-50"
          : "border-whisper-border bg-surface text-fpt-navy"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StopKindIcon kind={stop.kind} />
            <span
              className={`text-[11px] font-semibold uppercase tracking-wide ${
                isDark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              {getStopKindLabelVi(stop.kind)}
            </span>
          </div>
          <h3 className="mt-0.5 text-sm font-bold leading-snug">{stop.name}</h3>
        </div>

        <Button
          variant="ghost"
          size="icon"
          dark={isDark}
          aria-label="Đóng bảng giờ xe đến trạm"
          onClick={onClose}
          className="-mr-1.5 -mt-1.5 shrink-0"
        >
          <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>

      <div
        className={`mt-2.5 border-t pt-2.5 ${
          isDark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className={`font-semibold ${isDark ? "text-slate-300" : "text-muted-slate"}`}>
            Xe sắp tới trạm
          </span>
          <span
            className={`font-mono text-[11px] tabular-nums ${
              isDark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            {incomingVehicles.length} chuyến
          </span>
        </div>

        {incomingVehicles.length === 0 ? (
          <p
            className={`rounded-xl border px-3 py-2.5 text-xs leading-relaxed ${
              isDark
                ? "border-glass-border bg-slate-800/50 text-slate-300"
                : "border-whisper-border bg-canvas text-muted-slate"
            }`}
          >
            Chưa có xe đang tiến tới trạm này. Các chuyến có thể đã đi qua, tạm dừng hoặc hết nhiên liệu.
          </p>
        ) : (
          <ul
            className={`max-h-48 divide-y overflow-y-auto ${
              isDark ? "divide-glass-border" : "divide-whisper-border"
            }`}
          >
            {incomingVehicles.map((item) => (
              <li key={item.tripId} className="py-2 first:pt-0 last:pb-0">
                <button
                  type="button"
                  onClick={() => onSelectVehicle?.(item.tripId)}
                  className={`flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
                    isDark ? "hover:bg-slate-800/70" : "hover:bg-slate-100/80"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="orange" dark={isDark} className="font-mono tabular-nums">
                        {item.routeCode}
                      </Badge>
                      <span
                        className="max-w-28 truncate font-mono text-xs font-semibold tabular-nums"
                        title={item.vehicleCode}
                      >
                        <Bus
                          className="mr-1 inline h-3 w-3 align-[-2px]"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        {item.vehicleCode}
                      </span>
                    </div>
                    <div
                      className={`mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums ${
                        isDark ? "text-slate-400" : "text-caption-slate"
                      }`}
                    >
                      <span>{item.speedKmh.toFixed(1)} km/h</span>
                      <span>·</span>
                      <span>Còn {formatDistanceVi(item.remainingDistanceKm)}</span>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div
                      className={`font-mono text-sm font-bold tabular-nums ${
                        item.isCongested ? "text-status-critical" : "text-fpt-orange"
                      }`}
                    >
                      {formatEtaVi(item.etaSec)}
                    </div>
                    {item.isCongested ? (
                      <span className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-semibold text-status-critical">
                        <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                        Kẹt xe
                      </span>
                    ) : item.status === "DWELLING" && item.remainingDwellSec > 0 ? (
                      <span className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold tabular-nums text-status-warning">
                        <Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                        Dừng {Math.ceil(item.remainingDwellSec)}s
                      </span>
                    ) : item.status === "PAUSED" ? (
                      <span className="mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-semibold text-status-warning">
                        Tạm dừng
                      </span>
                    ) : null}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {(onPlanFromStop || onPlanToStop) ? (
        <div
          className={`mt-3 grid grid-cols-2 gap-2 border-t pt-3 ${
            isDark ? "border-glass-border" : "border-whisper-border"
          }`}
        >
          {onPlanFromStop ? (
            <Button
              variant="secondary"
              size="sm"
              dark={isDark}
              onClick={() => onPlanFromStop(stop)}
            >
              <ArrowUpFromLine className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Đi từ đây
            </Button>
          ) : null}
          {onPlanToStop ? (
            <Button
              variant="primary"
              size="sm"
              dark={isDark}
              onClick={() => onPlanToStop(stop)}
            >
              <ArrowDownToLine className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Đến đây
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>,
    popupContainer,
  );
}
