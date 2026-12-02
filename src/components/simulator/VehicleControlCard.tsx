"use client";

import {
  AlertTriangle,
  Crosshair,
  Fuel,
  Gauge,
  LocateFixed,
  MapPin,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  formatEtaVi,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
} from "@/lib/routePlanner";
import { formatUtc7Time } from "@/lib/timezone";
import type { DataSourceMode } from "@/types/simulator";
import type { ActiveTrip, VehicleSimState } from "@/types/telemetry";

export interface VehicleControlCardProps {
  vehicle: VehicleSimState;
  dataSourceMode: DataSourceMode;
  scheduledTrips?: readonly ActiveTrip[];
  isSelected?: boolean;
  isFollowed?: boolean;
  dark?: boolean;
  onStart: (tripId: string) => void;
  onPause: (tripId: string) => void;
  onRestart: (tripId: string) => void;
  onToggleTrafficJam: (tripId: string) => void;
  onTriggerLowFuel: (tripId: string) => void;
  onRefuelFull: (tripId: string) => void;
  onFocusVehicle?: (tripId: string) => void;
  onToggleFollow?: (tripId: string) => void;
  onSelectScheduledTrip?: (vehicleCode: string, tripId: string) => void;
}

function getStatusBadge(vehicle: VehicleSimState): {
  label: string;
  variant: "live" | "warning" | "critical" | "neutral";
} {
  if (isVehicleOutOfFuel(vehicle)) {
    return { label: "Hết xăng (0%)", variant: "critical" };
  }
  switch (vehicle.status) {
    case "RUNNING":
      return isVehicleCongested(vehicle)
        ? { label: "Đang kẹt xe", variant: "critical" }
        : { label: "Đang chạy", variant: "live" };
    case "DWELLING":
      return {
        label:
          vehicle.remainingDwellSec > 0
            ? `Dừng trạm (${Math.ceil(vehicle.remainingDwellSec)}s)`
            : "Đang dừng trạm",
        variant: "warning",
      };
    case "PAUSED":
      return { label: "Tạm dừng", variant: "warning" };
    case "COMPLETED":
      return { label: "Hoàn thành", variant: "neutral" };
    default:
      return { label: "Chờ xuất bến", variant: "neutral" };
  }
}

export function VehicleControlCard({
  vehicle,
  dataSourceMode,
  scheduledTrips = [],
  isSelected = false,
  isFollowed = false,
  dark = true,
  onStart,
  onPause,
  onRestart,
  onToggleTrafficJam,
  onTriggerLowFuel,
  onRefuelFull,
  onFocusVehicle,
  onToggleFollow,
  onSelectScheduledTrip,
}: VehicleControlCardProps) {
  const outOfFuel = isVehicleOutOfFuel(vehicle);
  const lowFuel = isVehicleLowFuel(vehicle);
  const congested = isVehicleCongested(vehicle);
  const isActive = vehicle.status === "RUNNING" || vehicle.status === "DWELLING";
  const statusMeta = getStatusBadge(vehicle);
  const clampedFuel = Math.max(0, Math.min(100, vehicle.fuelLevelPct));

  const fuelBarColor =
    outOfFuel || lowFuel
      ? "bg-status-critical"
      : clampedFuel < 35
        ? "bg-status-warning"
        : "bg-status-live";

  const showTripSwitcher =
    dataSourceMode === "LIVE" && scheduledTrips.length > 1 && Boolean(onSelectScheduledTrip);

  return (
    <div
      className={`py-3.5 first:pt-1 last:pb-1 ${
        isSelected
          ? dark
            ? "bg-fpt-orange/10 -mx-3 px-3 rounded-xl"
            : "bg-fpt-orange-tint -mx-3 px-3 rounded-xl"
          : ""
      }`}
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="orange" dark={dark} className="font-mono tabular-nums">
              {vehicle.routeCode}
            </Badge>
            <span
              className="max-w-28 truncate font-mono text-xs font-semibold tabular-nums"
              title={vehicle.vehicleCode}
            >
              Xe {vehicle.vehicleCode}
            </span>
            <Badge variant={statusMeta.variant} dark={dark}>
              {outOfFuel ? (
                <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              ) : congested ? (
                <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              ) : null}
              {statusMeta.label}
            </Badge>
          </div>
          <p
            className={`mt-1 truncate text-xs ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
            title={vehicle.routeName}
          >
            {vehicle.routeName}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onFocusVehicle ? (
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={() => onFocusVehicle(vehicle.tripId)}
              aria-label={`Chọn xe ${vehicle.vehicleCode} trên bản đồ`}
              title="Chọn trên bản đồ"
            >
              <Crosshair className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : null}
          {onToggleFollow ? (
            <Button
              variant={isFollowed ? "primary" : "ghost"}
              size="icon"
              dark={dark}
              onClick={() => onToggleFollow(vehicle.tripId)}
              aria-label={
                isFollowed
                  ? `Hủy bám theo xe ${vehicle.vehicleCode}`
                  : `Bám theo xe ${vehicle.vehicleCode}`
              }
              title={isFollowed ? "Đang bám theo" : "Bám theo xe"}
            >
              <LocateFixed className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Live telemetry metrics: speed, fuel bar, stop order & next stop */}
      <div className="mt-2.5 grid grid-cols-2 gap-2.5 text-xs">
        <div
          className={`rounded-xl border px-2.5 py-2 ${
            dark
              ? "border-glass-border bg-slate-900/50"
              : "border-whisper-border bg-canvas"
          }`}
        >
          <div
            className={`flex items-center gap-1 text-[11px] ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            <Gauge className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            <span>Tốc độ</span>
          </div>
          <p
            className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
              congested ? "text-status-critical" : ""
            }`}
          >
            {vehicle.speedKmh.toFixed(1)} km/h
          </p>
        </div>

        <div
          className={`rounded-xl border px-2.5 py-2 ${
            dark
              ? "border-glass-border bg-slate-900/50"
              : "border-whisper-border bg-canvas"
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-[11px]">
            <span
              className={`flex items-center gap-1 ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              <span>Nhiên liệu</span>
            </span>
            <span
              className={`font-mono font-semibold tabular-nums ${
                outOfFuel || lowFuel ? "text-status-critical" : ""
              }`}
            >
              {vehicle.fuelLevelPct.toFixed(1)}%
            </span>
          </div>
          <div
            className={`mt-1.5 h-2 w-full overflow-hidden rounded-full ${
              dark ? "bg-slate-800" : "bg-slate-200"
            }`}
            role="progressbar"
            aria-label={`Mức nhiên liệu xe ${vehicle.vehicleCode}`}
            aria-valuenow={Math.round(clampedFuel)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`h-full w-full origin-left rounded-full transition-transform duration-200 ${fuelBarColor}`}
              style={{ transform: `scaleX(${clampedFuel / 100})` }}
            />
          </div>
        </div>
      </div>

      <div
        className={`mt-2 flex items-center justify-between gap-2 text-xs ${
          dark ? "text-slate-300" : "text-muted-slate"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
          <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums">
            Trạm #{vehicle.currentStopOrder}
          </span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{vehicle.nextStopName ?? "Điểm cuối"}</span>
        </div>
        <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-fpt-orange">
          {formatEtaVi(vehicle.etaToNextStopSec)}
        </span>
      </div>

      {/* Scheduled trip switcher in LIVE mode when multiple trips share this vehicleCode */}
      {showTripSwitcher ? (
        <div className="mt-2.5">
          <label
            htmlFor={`trip-switch-${vehicle.vehicleCode}`}
            className={`mb-1 block text-[11px] font-semibold ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            Chuyến lịch trình của Xe {vehicle.vehicleCode} ({scheduledTrips.length} chuyến)
          </label>
          <select
            id={`trip-switch-${vehicle.vehicleCode}`}
            value={vehicle.tripId}
            onChange={(event) =>
              onSelectScheduledTrip?.(vehicle.vehicleCode, event.target.value)
            }
            className={`min-h-[44px] w-full rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
              dark
                ? "border-glass-border bg-fpt-navy text-slate-50 [color-scheme:dark]"
                : "border-whisper-border bg-surface text-fpt-navy [color-scheme:light]"
            }`}
          >
            {scheduledTrips.map((trip) => {
              const depMs = Date.parse(trip.departureTime);
              const depLabel = Number.isFinite(depMs)
                ? `${formatUtc7Time(depMs, false)} UTC+7`
                : "";
              return (
                <option
                  key={trip.tripId}
                  value={trip.tripId}
                  className={dark ? "bg-fpt-navy text-slate-50" : "bg-surface text-fpt-navy"}
                >
                  {trip.routeCode}
                  {depLabel ? ` · ${depLabel}` : ""} — {trip.routeName}
                </option>
              );
            })}
          </select>
        </div>
      ) : null}

      {/* Prominent out-of-fuel halt alert + 1-click recovery */}
      {outOfFuel ? (
        <div
          role="alert"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dc2626]/40 bg-[#dc2626]/15 px-3 py-2"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#fca5a5]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-status-critical" strokeWidth={1.75} aria-hidden="true" />
            <span className={dark ? "text-[#fca5a5]" : "text-status-critical"}>
              Hết xăng (0%) — Xe đã dừng hẳn
            </span>
          </div>
          <Button
            variant="primary"
            size="sm"
            dark={dark}
            onClick={() => onRefuelFull(vehicle.tripId)}
          >
            <Fuel className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Đổ đầy 100%
          </Button>
        </div>
      ) : null}

      {/* Per-vehicle simulation & incident controls */}
      <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {isActive ? (
          <Button
            variant="secondary"
            size="sm"
            dark={dark}
            onClick={() => onPause(vehicle.tripId)}
          >
            <Pause className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Tạm dừng
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            dark={dark}
            onClick={() => onStart(vehicle.tripId)}
            disabled={outOfFuel}
          >
            <Play className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Chạy
          </Button>
        )}

        <Button
          variant="secondary"
          size="sm"
          dark={dark}
          onClick={() => onRestart(vehicle.tripId)}
        >
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Chạy lại
        </Button>

        <Button
          variant={vehicle.manualTrafficJam ? "danger" : "secondary"}
          size="sm"
          dark={dark}
          aria-pressed={vehicle.manualTrafficJam}
          onClick={() => onToggleTrafficJam(vehicle.tripId)}
        >
          <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          {vehicle.manualTrafficJam ? "Hết kẹt xe" : "Kẹt xe"}
        </Button>

        <Button
          variant="danger"
          size="sm"
          dark={dark}
          onClick={() => onTriggerLowFuel(vehicle.tripId)}
        >
          <Fuel className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          Sắp hết xăng (10%)
        </Button>

        <Button
          variant="secondary"
          size="sm"
          dark={dark}
          className="col-span-1 sm:col-span-2"
          onClick={() => onRefuelFull(vehicle.tripId)}
        >
          <Fuel className="h-3.5 w-3.5 text-status-live" strokeWidth={1.75} aria-hidden="true" />
          Đổ đầy 100%
        </Button>
      </div>
    </div>
  );
}
