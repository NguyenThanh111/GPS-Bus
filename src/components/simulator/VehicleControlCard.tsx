"use client";

import {
  AlertTriangle,
  ChevronDown,
  Crosshair,
  Fuel,
  LocateFixed,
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
  isExpanded?: boolean;
  dark?: boolean;
  onToggleExpand?: (tripId: string) => void;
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

function formatCountdownVi(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return `${mins}p`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hours}g${rem}p` : `${hours}g`;
}

function getStatusBadge(vehicle: VehicleSimState): {
  label: string;
  variant: "live" | "warning" | "critical" | "neutral";
} {
  if (vehicle.dispatchPhase === "STANDBY_DEPOT" || vehicle.isStandby) {
    return { label: "Dự phòng · Bãi FPTU", variant: "neutral" };
  }
  if (isVehicleOutOfFuel(vehicle)) {
    return { label: "Hết xăng (0%)", variant: "critical" };
  }
  if (vehicle.dispatchPhase === "DEADHEAD_TO_ORIGIN") {
    return { label: "Đang ra trạm đón", variant: "warning" };
  }
  if (vehicle.dispatchPhase === "STAGING_AT_ORIGIN") {
    const cd = formatCountdownVi(vehicle.secondsUntilDeparture);
    return {
      label: cd ? `Chờ tại trạm (${cd})` : "Chờ xuất bến tại trạm",
      variant: "warning",
    };
  }
  if (vehicle.dispatchPhase === "RETURNING_TO_DEPOT" || vehicle.returningToDepot) {
    return { label: "Đang về bãi FPTU", variant: "warning" };
  }
  if (vehicle.dispatchPhase === "DEPOT_IDLE") {
    return {
      label: vehicle.nextDepartureTimeLabel
        ? `Bãi FPTU · Chờ ${vehicle.nextDepartureTimeLabel}`
        : "Tại bãi FPTU",
      variant: "neutral",
    };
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
            : "Dừng trạm",
        variant: "warning",
      };
    case "PAUSED":
      return { label: "Tạm dừng", variant: "warning" };
    case "COMPLETED":
      return { label: "Hoàn thành", variant: "neutral" };
    default:
      return {
        label: vehicle.nextDepartureTimeLabel
          ? `Chờ ${vehicle.nextDepartureTimeLabel}`
          : "Tại bãi FPTU",
        variant: "neutral",
      };
  }
}

export function VehicleControlCard({
  vehicle,
  dataSourceMode,
  scheduledTrips = [],
  isSelected = false,
  isFollowed = false,
  isExpanded = true,
  dark = false,
  onToggleExpand,
  onFocusVehicle,
  onToggleFollow,
  onSelectScheduledTrip,
}: VehicleControlCardProps) {
  const outOfFuel = isVehicleOutOfFuel(vehicle);
  const lowFuel = isVehicleLowFuel(vehicle);
  const congested = isVehicleCongested(vehicle);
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

  const etaText = formatEtaVi(vehicle.etaToNextStopSec);
  const nextStopLabel = vehicle.nextStopName ?? "Điểm cuối";
  const dividerClass = dark ? "border-glass-border" : "border-whisper-border";
  const mutedTextClass = dark ? "text-slate-300" : "text-muted-slate";
  const subtleTextClass = dark ? "text-slate-400" : "text-caption-slate";
  const criticalTextClass = dark ? "text-[#f87171]" : "text-[#b91c1c]";
  const accentTextClass = dark ? "text-[#fb923c]" : "text-[#c2410c]";

  const handleRowTrigger = () => {
    const willExpand = !isExpanded;
    onToggleExpand?.(vehicle.tripId);
    if (willExpand) {
      onFocusVehicle?.(vehicle.tripId);
    }
  };

  return (
    <div
      data-vehicle-trip-id={vehicle.tripId}
      data-expanded={isExpanded ? "true" : "false"}
      className={`relative px-3.5 py-2 transition-colors ${
        isExpanded
          ? dark
            ? "bg-slate-800/35"
            : "bg-slate-50/90"
          : isSelected
            ? dark
              ? "bg-fpt-orange/8"
              : "bg-fpt-orange-tint/60"
            : ""
      }`}
    >
      {/* Subtle 2px left selection/active indicator */}
      {isSelected || isExpanded ? (
        <span
          aria-hidden="true"
          className={`absolute inset-y-2 left-0 w-0.5 rounded-r-full ${
            isSelected ? "bg-fpt-orange" : dark ? "bg-slate-500/70" : "bg-slate-300"
          }`}
        />
      ) : null}

      {/* Always-visible compact instrument row (ZERO nested bordered boxes) */}
      <div className="relative">
        <button
          type="button"
          onClick={handleRowTrigger}
          aria-expanded={isExpanded}
          aria-controls={`vehicle-drawer-${vehicle.tripId}`}
          className="group block min-h-[44px] w-full cursor-pointer rounded-lg py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange"
        >
          {/* Line 1: Route badge + Vehicle code + Status badge (leaves space on right for 44x44 actions) */}
          <div
            className={`flex min-h-[36px] flex-wrap items-center gap-1.5 ${
              outOfFuel
                ? onToggleExpand
                  ? "pr-[144px]"
                  : "pr-[98px]"
                : onToggleExpand
                  ? "pr-[92px]"
                  : "pr-[48px]"
            }`}
          >
            <Badge
              variant="orange"
              dark={dark}
              className="px-2 py-0 font-mono text-[11px] leading-5 tabular-nums"
            >
              {vehicle.routeCode}
            </Badge>
            <span
              className={`max-w-24 truncate font-mono text-xs font-bold tabular-nums ${
                dark ? "text-slate-50" : "text-fpt-navy"
              }`}
              title={`Xe ${vehicle.vehicleCode}`}
            >
              Xe {vehicle.vehicleCode}
            </span>
            <Badge
              variant={statusMeta.variant}
              dark={dark}
              className="px-2 py-0 text-[11px] leading-5"
            >
              {outOfFuel ? (
                <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              ) : congested ? (
                <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              ) : null}
              {statusMeta.label}
            </Badge>
            {isFollowed ? (
              <span
                className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${accentTextClass}`}
                title="Đang bám theo xe này"
              >
                <LocateFixed className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              </span>
            ) : null}
          </div>

          {/* Line 2: Full-width inline monospace telemetry strip (speed · 40px fuel bar + % · stop + ETA) */}
          <div
            className={`mt-1.5 flex items-center gap-1.5 font-mono text-[11px] leading-4 tabular-nums ${mutedTextClass}`}
          >
            <span
              className={`shrink-0 font-semibold ${
                congested
                  ? criticalTextClass
                  : dark
                    ? "text-slate-100"
                    : "text-fpt-navy"
              }`}
            >
              {vehicle.speedKmh.toFixed(1)} km/h
            </span>

            <span aria-hidden="true" className={subtleTextClass}>
              ·
            </span>

            <span className="inline-flex shrink-0 items-center gap-1">
              <span
                className={`inline-block h-1.5 w-10 overflow-hidden rounded-full ${
                  dark ? "bg-slate-700" : "bg-slate-200"
                }`}
                role="progressbar"
                aria-label={`Mức nhiên liệu xe ${vehicle.vehicleCode}`}
                aria-valuenow={Math.round(clampedFuel)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span
                  className={`block h-full w-full origin-left rounded-full transition-transform duration-200 ${fuelBarColor}`}
                  style={{ transform: `scaleX(${clampedFuel / 100})` }}
                />
              </span>
              <span
                className={`font-semibold ${
                  outOfFuel || lowFuel ? criticalTextClass : ""
                }`}
              >
                {vehicle.fuelLevelPct.toFixed(1)}%
              </span>
            </span>

            <span aria-hidden="true" className={subtleTextClass}>
              ·
            </span>

            <span
              className="min-w-0 truncate"
              title={`Trạm #${vehicle.currentStopOrder} · ${nextStopLabel} (${etaText})`}
            >
              Trạm #{vehicle.currentStopOrder} · {nextStopLabel}
            </span>
            {etaText !== "--" ? (
              <span className={`shrink-0 font-semibold ${accentTextClass}`}>
                ({etaText.replace(" phút", "p")})
              </span>
            ) : null}
          </div>
        </button>

        {/* Right direct 44x44 expand control (read-only real-world monitor) */}
        <div className="absolute right-0 top-0 flex shrink-0 items-center gap-0.5">
          {onToggleExpand ? (
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={() => onToggleExpand(vehicle.tripId)}
              aria-expanded={isExpanded}
              aria-controls={`vehicle-drawer-${vehicle.tripId}`}
              aria-label={
                isExpanded
                  ? `Thu gọn thông tin xe ${vehicle.vehicleCode}`
                  : `Mở rộng thông tin xe ${vehicle.vehicleCode}`
              }
              title={isExpanded ? "Thu gọn" : "Xem chi tiết"}
            >
              <ChevronDown
                className={`h-4 w-4 transition-transform duration-200 ${
                  isExpanded ? "rotate-180" : ""
                }`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Expandable per-vehicle camera & schedule drawer (read-only) */}
      {isExpanded ? (
        <div
          id={`vehicle-drawer-${vehicle.tripId}`}
          className={`mt-2 space-y-2.5 border-t pt-2.5 ${dividerClass}`}
        >
          {/* Full route name & schedule / next stop summary */}
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <div className="min-w-0">
              <p className={`truncate font-medium ${mutedTextClass}`} title={vehicle.routeName}>
                {vehicle.routeName}
              </p>
              {vehicle.nextDepartureTimeLabel && !vehicle.isStandby ? (
                <p className={`mt-0.5 font-mono text-[11px] tabular-nums ${subtleTextClass}`}>
                  Giờ xuất bến: {vehicle.nextDepartureTimeLabel} UTC+7
                </p>
              ) : null}
            </div>
            <span className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${accentTextClass}`}>
              {etaText}
            </span>
          </div>

          {/* Inline camera row: Focus on map + Follow Bus */}
          {onFocusVehicle || onToggleFollow ? (
            <div className="grid grid-cols-2 gap-1.5">
              {onFocusVehicle ? (
                <Button
                  variant="ghost"
                  size="sm"
                  dark={dark}
                  onClick={() => onFocusVehicle(vehicle.tripId)}
                  className={`border ${dividerClass}`}
                >
                  <Crosshair className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">Xem trên bản đồ</span>
                </Button>
              ) : null}

              {onToggleFollow ? (
                <Button
                  variant={isFollowed ? "primary" : "ghost"}
                  size="sm"
                  dark={dark}
                  aria-pressed={isFollowed}
                  onClick={() => onToggleFollow(vehicle.tripId)}
                  className={isFollowed ? "" : `border ${dividerClass}`}
                >
                  <LocateFixed className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">
                    {isFollowed ? "Đang theo xe 3D" : "Góc nhìn theo xe"}
                  </span>
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* Compact LIVE scheduled trip switcher when multiple trips share vehicleCode */}
          {showTripSwitcher ? (
            <div className={`border-t pt-2 ${dividerClass}`}>
              <label
                htmlFor={`trip-switch-${vehicle.vehicleCode}`}
                className={`mb-1 block text-[11px] font-semibold ${subtleTextClass}`}
              >
                Chuyến lịch trình Xe {vehicle.vehicleCode} ({scheduledTrips.length} chuyến)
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
        </div>
      ) : null}
    </div>
  );
}
