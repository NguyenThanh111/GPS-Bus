"use client";

import {
  AlertTriangle,
  ChevronDown,
  Crosshair,
  Fuel,
  LocateFixed,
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

function getStatusBadge(vehicle: VehicleSimState): {
  label: string;
  variant: "live" | "warning" | "critical" | "neutral";
} {
  if (isVehicleOutOfFuel(vehicle)) {
    return { label: "Hết xăng (0%)", variant: "critical" };
  }
  if (vehicle.returningToDepot) {
    return { label: "Đang về bến", variant: "warning" };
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
          : "Chờ xuất bến",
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

        {/* Right direct 44x44 controls */}
        <div className="absolute right-0 top-0 flex shrink-0 items-center gap-0.5">
          {outOfFuel ? (
            <Button
              variant="danger"
              size="sm"
              dark={dark}
              onClick={() => onRefuelFull(vehicle.tripId)}
              aria-label={`Đổ đầy 100% xăng cho xe ${vehicle.vehicleCode}`}
              className="px-2.5 font-mono text-[11px] tabular-nums"
            >
              <Fuel className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>Đổ 100%</span>
            </Button>
          ) : isActive ? (
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={() => onPause(vehicle.tripId)}
              aria-label={`Tạm dừng xe ${vehicle.vehicleCode}`}
              title={`Tạm dừng xe ${vehicle.vehicleCode}`}
            >
              <Pause className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={() => onStart(vehicle.tripId)}
              aria-label={`Chạy xe ${vehicle.vehicleCode}`}
              title={`Chạy xe ${vehicle.vehicleCode}`}
              className={
                dark
                  ? "text-[#fb923c] hover:text-fpt-orange"
                  : "text-[#c2410c] hover:text-fpt-orange-hover"
              }
            >
              <Play className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </Button>
          )}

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
                  ? `Thu gọn điều khiển xe ${vehicle.vehicleCode}`
                  : `Mở rộng điều khiển xe ${vehicle.vehicleCode}`
              }
              title={isExpanded ? "Thu gọn" : "Mở rộng điều khiển"}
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

      {/* Collapsed out-of-fuel 1-line alert bar so 0% halt is impossible to miss */}
      {outOfFuel && !isExpanded ? (
        <div
          role="alert"
          className={`mt-1.5 flex items-center justify-between gap-2 border-t pt-1.5 text-xs ${
            dark ? "border-[#dc2626]/35" : "border-[#dc2626]/25"
          }`}
        >
          <span className={`flex min-w-0 items-center gap-1.5 font-semibold ${criticalTextClass}`}>
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">Hết xăng (0%) — Xe đã dừng hẳn</span>
          </span>
          <Button
            variant="primary"
            size="sm"
            dark={dark}
            onClick={() => onRefuelFull(vehicle.tripId)}
            className="shrink-0"
          >
            <Fuel className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Đổ đầy 100%
          </Button>
        </div>
      ) : null}

      {/* Expandable per-vehicle action drawer */}
      {isExpanded ? (
        <div
          id={`vehicle-drawer-${vehicle.tripId}`}
          className={`mt-2 space-y-2.5 border-t pt-2.5 ${dividerClass}`}
        >
          {/* Full route name & schedule window / next stop summary */}
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <div className="min-w-0">
              <p className={`truncate font-medium ${mutedTextClass}`} title={vehicle.routeName}>
                {vehicle.routeName}
              </p>
              {vehicle.scheduledWindowLabel ? (
                <p className={`mt-0.5 font-mono text-[11px] tabular-nums ${subtleTextClass}`}>
                  Khung giờ: {vehicle.scheduledWindowLabel} UTC+7
                </p>
              ) : null}
            </div>
            <span className={`shrink-0 font-mono text-[11px] font-semibold tabular-nums ${accentTextClass}`}>
              {etaText}
            </span>
          </div>

          {/* Out-of-fuel halt notice inside drawer (primary recovery CTA highlighted in grid below) */}
          {outOfFuel ? (
            <div
              role="alert"
              className={`flex items-center gap-1.5 border-y py-1.5 text-xs font-semibold ${
                dark
                  ? "border-[#dc2626]/40 bg-[#dc2626]/12 -mx-3.5 px-3.5"
                  : "border-[#dc2626]/25 bg-[#dc2626]/8 -mx-3.5 px-3.5"
              } ${criticalTextClass}`}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>Hết xăng (0%) — Xe đã dừng hẳn. Bấm Đổ đầy 100% để khôi phục.</span>
            </div>
          ) : null}

          {/* Tight 4-button incident & reset grid */}
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant={vehicle.manualTrafficJam ? "danger" : "secondary"}
              size="sm"
              dark={dark}
              aria-pressed={vehicle.manualTrafficJam}
              onClick={() => onToggleTrafficJam(vehicle.tripId)}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">
                {vehicle.manualTrafficJam ? "Hết kẹt xe" : "Kẹt xe"}
              </span>
            </Button>

            <Button
              variant="danger"
              size="sm"
              dark={dark}
              onClick={() => onTriggerLowFuel(vehicle.tripId)}
            >
              <Fuel className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">Sắp hết xăng (10%)</span>
            </Button>

            <Button
              variant={outOfFuel ? "primary" : "secondary"}
              size="sm"
              dark={dark}
              onClick={() => onRefuelFull(vehicle.tripId)}
            >
              <Fuel
                className={`h-3.5 w-3.5 shrink-0 ${
                  outOfFuel
                    ? "text-white"
                    : dark
                      ? "text-[#4ade80]"
                      : "text-[#15803d]"
                }`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="truncate">Đổ đầy 100%</span>
            </Button>

            <Button
              variant="secondary"
              size="sm"
              dark={dark}
              onClick={() => onRestart(vehicle.tripId)}
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">Chạy lại</span>
            </Button>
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
                    {isFollowed ? "Đang bám" : "Bám theo xe"}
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
