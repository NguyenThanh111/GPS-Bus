"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Bus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Fuel,
  Gauge,
  MapPin,
  Radio,
  RefreshCw,
} from "lucide-react";
import type { MapTheme } from "@/components/map/MapCanvas";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { filterEmbedVehicles, type EmbedFilterCriteria } from "@/lib/embedProtocol";
import {
  formatEtaVi,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
} from "@/lib/routePlanner";
import type { DataSourceMode } from "@/types/simulator";
import type { VehicleSimState } from "@/types/telemetry";

export { filterEmbedVehicles };
export type { EmbedFilterCriteria };

export interface EmbedHudCardProps {
  vehicle: VehicleSimState | null;
  totalVisibleVehicles: number;
  activeVehicleIndex: number;
  dataSourceMode?: DataSourceMode;
  isRushHour?: boolean;
  theme?: MapTheme;
  isWaiting?: boolean;
  ticketStatus?: string | null;
  routeBadgeLabel?: string | null;
  alightingStopName?: string | null;
  stopsRemainingToAlight?: number | null;
  defaultExpanded?: boolean;
  filterMismatch?: {
    tripId: string | null;
    vehicleCode: string | null;
    availableCount: number;
  } | null;
  onShowAllFleet?: () => void;
  onRefresh?: () => void;
  onPrevVehicle?: () => void;
  onNextVehicle?: () => void;
}

function getEmbedStatusMeta(vehicle: VehicleSimState): {
  label: string;
  variant: "live" | "warning" | "critical" | "neutral";
  dotColor: string;
} {
  if (vehicle.dispatchPhase === "STANDBY_DEPOT" || vehicle.isStandby) {
    return { label: "Dự phòng · Bãi FPTU", variant: "neutral", dotColor: "bg-slate-400" };
  }
  if (isVehicleOutOfFuel(vehicle)) {
    return { label: "Hết xăng (0%)", variant: "critical", dotColor: "bg-status-critical" };
  }
  if (vehicle.dispatchPhase === "DEADHEAD_TO_ORIGIN") {
    return { label: "Đang ra trạm đón", variant: "warning", dotColor: "bg-status-warning" };
  }
  if (vehicle.dispatchPhase === "STAGING_AT_ORIGIN") {
    const mins =
      vehicle.secondsUntilDeparture != null && vehicle.secondsUntilDeparture > 0
        ? Math.ceil(vehicle.secondsUntilDeparture / 60)
        : 0;
    return {
      label: mins > 0 ? `Chờ tại trạm (${mins}p)` : "Sẵn sàng xuất bến",
      variant: "warning",
      dotColor: "bg-status-warning",
    };
  }
  if (vehicle.dispatchPhase === "RETURNING_TO_DEPOT" || vehicle.returningToDepot) {
    return { label: "Đang về bãi FPTU", variant: "warning", dotColor: "bg-status-warning" };
  }
  if (vehicle.dispatchPhase === "DEPOT_IDLE") {
    return {
      label: vehicle.nextDepartureTimeLabel
        ? `Tại bãi FPTU · ${vehicle.nextDepartureTimeLabel}`
        : "Tại bãi FPTU",
      variant: "neutral",
      dotColor: "bg-slate-400",
    };
  }
  switch (vehicle.status) {
    case "RUNNING":
      return isVehicleCongested(vehicle)
        ? { label: "Đang kẹt xe", variant: "critical", dotColor: "bg-status-critical" }
        : { label: "Đang chạy", variant: "live", dotColor: "bg-status-live" };
    case "DWELLING":
      return {
        label:
          vehicle.remainingDwellSec > 0
            ? `Dừng trạm (${Math.ceil(vehicle.remainingDwellSec)}s)`
            : "Đang dừng trạm",
        variant: "warning",
        dotColor: "bg-status-warning",
      };
    case "PAUSED":
      return { label: "Tạm dừng", variant: "warning", dotColor: "bg-status-warning" };
    case "COMPLETED":
      return { label: "Hoàn thành", variant: "neutral", dotColor: "bg-slate-400" };
    default:
      return {
        label: vehicle.nextDepartureTimeLabel
          ? `Chờ ${vehicle.nextDepartureTimeLabel}`
          : "Chờ xuất bến",
        variant: "neutral",
        dotColor: "bg-slate-400",
      };
  }
}

export function EmbedHudCard({
  vehicle,
  totalVisibleVehicles,
  activeVehicleIndex,
  dataSourceMode = "MOCK",
  isRushHour = false,
  theme = "light",
  isWaiting = false,
  ticketStatus = null,
  routeBadgeLabel = null,
  alightingStopName = null,
  stopsRemainingToAlight = null,
  defaultExpanded = false,
  filterMismatch = null,
  onShowAllFleet,
  onRefresh,
  onPrevVehicle,
  onNextVehicle,
}: EmbedHudCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const dark = theme === "dark";

  if (filterMismatch) {
    const filterSummary = [
      filterMismatch.vehicleCode ? `Xe ${filterMismatch.vehicleCode}` : null,
      filterMismatch.tripId ? `Chuyến ${filterMismatch.tripId.slice(0, 8)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <aside
        aria-label="Thông báo bộ lọc xe nhúng"
        className="pointer-events-auto fixed left-2.5 top-2.5 z-20 max-w-[calc(100vw-20px)]"
      >
        <GlassPanel dark={dark} className="flex flex-wrap items-center gap-2 px-3 py-2">
          <AlertTriangle
            className="h-3.5 w-3.5 shrink-0 text-status-warning"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="text-xs font-semibold">
            Chưa khớp <span className="font-mono">{filterSummary}</span>
          </span>
          {onShowAllFleet ? (
            <Button variant="primary" size="sm" dark={dark} onClick={onShowAllFleet}>
              <Bus className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              Xem cả đoàn ({filterMismatch.availableCount})
            </Button>
          ) : null}
        </GlassPanel>
      </aside>
    );
  }

  if (isWaiting || !vehicle) {
    return (
      <aside
        aria-label="Đang đồng bộ trạng thái xe F-BUS"
        className="pointer-events-auto fixed left-2.5 top-2.5 z-20 max-w-[calc(100vw-20px)]"
      >
        <GlassPanel dark={dark} className="flex items-center gap-2 px-3 py-2">
          <Radio
            className="h-3.5 w-3.5 shrink-0 animate-pulse text-fpt-orange"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span className="text-xs font-semibold">Đang đồng bộ tín hiệu F-BUS...</span>
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Làm mới trạng thái đoàn xe"
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                dark ? "hover:bg-slate-800" : "hover:bg-slate-100"
              }`}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
        </GlassPanel>
      </aside>
    );
  }

  const outOfFuel = isVehicleOutOfFuel(vehicle);
  const lowFuel = isVehicleLowFuel(vehicle);
  const congested = isVehicleCongested(vehicle);
  const statusMeta = getEmbedStatusMeta(vehicle);
  const clampedFuel = Math.max(0, Math.min(100, vehicle.fuelLevelPct));
  const fuelBarColor =
    outOfFuel || lowFuel
      ? "bg-status-critical"
      : clampedFuel < 35
        ? "bg-status-warning"
        : "bg-status-live";

  // Compact single-line HUD pill by default so >90% of the 3D map remains unobstructed
  if (!expanded) {
    return (
      <aside
        aria-label={`Thanh tóm tắt Xe ${vehicle.vehicleCode}`}
        className="pointer-events-auto fixed left-2.5 top-2.5 z-20 max-w-[calc(100vw-20px)]"
      >
        <GlassPanel dark={dark} className="flex items-center gap-1.5 px-2.5 py-1.5">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            aria-label="Mở rộng thông tin chi tiết xe"
            className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotColor}`}
              aria-hidden="true"
            />
            <span className="shrink-0 rounded-md bg-fpt-orange/12 px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums text-fpt-orange">
              {vehicle.routeCode}
            </span>
            <span className="truncate font-mono text-xs font-bold tabular-nums">
              Xe {vehicle.vehicleCode}
            </span>
            <span
              className={`hidden font-mono text-[11px] font-semibold tabular-nums sm:inline ${
                congested
                  ? "text-status-critical"
                  : dark
                    ? "text-slate-300"
                    : "text-muted-slate"
              }`}
            >
              · {Math.round(vehicle.speedKmh)} km/h
            </span>
            {ticketStatus === "BOARDED" ? (
              <span className="shrink-0 rounded-full bg-[#16a34a]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#16a34a]">
                Đã lên xe
              </span>
            ) : routeBadgeLabel ? (
              <span className="shrink-0 rounded-full bg-fpt-orange/15 px-1.5 py-0.5 text-[10px] font-bold text-fpt-orange">
                {routeBadgeLabel}
              </span>
            ) : null}
          </button>

          {totalVisibleVehicles > 1 && onPrevVehicle && onNextVehicle ? (
            <div
              className={`ml-0.5 flex shrink-0 items-center border-l pl-1 ${
                dark ? "border-glass-border" : "border-whisper-border"
              }`}
            >
              <button
                type="button"
                onClick={onPrevVehicle}
                aria-label="Xem xe trước"
                className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                  dark ? "hover:bg-slate-800" : "hover:bg-slate-100"
                }`}
              >
                <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
              <span
                className={`px-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  dark ? "text-slate-300" : "text-muted-slate"
                }`}
              >
                {activeVehicleIndex + 1}/{totalVisibleVehicles}
              </span>
              <button
                type="button"
                onClick={onNextVehicle}
                aria-label="Xem xe tiếp theo"
                className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                  dark ? "hover:bg-slate-800" : "hover:bg-slate-100"
                }`}
              >
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-label="Mở rộng thẻ thông tin xe"
            title="Xem chi tiết xe"
            className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg transition ${
              dark
                ? "text-slate-300 hover:bg-slate-800"
                : "text-muted-slate hover:bg-slate-100"
            }`}
          >
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        </GlassPanel>
      </aside>
    );
  }

  return (
    <aside
      aria-label={`Thông tin thời gian thực Xe ${vehicle.vehicleCode}`}
      className="pointer-events-auto fixed left-2.5 top-2.5 z-20 w-[264px] max-w-[calc(100vw-20px)]"
    >
      <GlassPanel dark={dark} className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="orange" dark={dark} className="font-mono tabular-nums">
                {vehicle.routeCode}
              </Badge>
              <span className="truncate font-mono text-xs font-bold tabular-nums">
                Xe {vehicle.vehicleCode}
              </span>
            </div>
            <p
              className={`mt-1 line-clamp-1 text-[11px] ${
                dark ? "text-slate-300" : "text-muted-slate"
              }`}
              title={vehicle.routeName}
            >
              {vehicle.routeName}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <span
              className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                dataSourceMode === "LIVE"
                  ? dark
                    ? "border-[#16a34a]/40 bg-[#16a34a]/20 text-[#4ade80]"
                    : "border-[#16a34a]/30 bg-[#16a34a]/12 text-[#16a34a]"
                  : dark
                    ? "border-glass-border bg-slate-800/80 text-slate-300"
                    : "border-whisper-border bg-slate-100 text-muted-slate"
              }`}
            >
              {dataSourceMode}
            </span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              aria-expanded={true}
              aria-label="Thu gọn thẻ thông tin xe"
              title="Thu gọn để xem rõ bản đồ"
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                dark
                  ? "text-slate-300 hover:bg-slate-800"
                  : "text-muted-slate hover:bg-slate-100"
              }`}
            >
              <ChevronUp className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge variant={statusMeta.variant} dark={dark}>
            {outOfFuel ? (
              <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            ) : congested ? (
              <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            ) : null}
            {statusMeta.label}
          </Badge>
          {ticketStatus === "BOARDED" ? (
            <Badge variant="live" dark={dark}>
              Đã lên xe
            </Badge>
          ) : ticketStatus === "CONFIRMED" ? (
            <Badge variant="neutral" dark={dark}>
              Đã đặt chỗ
            </Badge>
          ) : null}
          {routeBadgeLabel ? (
            <Badge variant="orange" dark={dark}>
              {routeBadgeLabel}
            </Badge>
          ) : null}
          {isRushHour ? (
            <Badge variant="critical" dark={dark}>
              Cao điểm
            </Badge>
          ) : null}
        </div>

        {/* Speed & Fuel */}
        <div
          className={`mt-2 grid grid-cols-2 gap-2 border-y py-2 text-xs ${
            dark ? "border-glass-border" : "border-whisper-border"
          }`}
        >
          <div>
            <p
              className={`flex items-center gap-1 text-[11px] ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              <Gauge className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              <span>Tốc độ</span>
            </p>
            <p
              className={`mt-0.5 font-mono text-xs font-bold tabular-nums ${
                congested ? "text-status-critical" : ""
              }`}
            >
              {vehicle.speedKmh.toFixed(1)} km/h
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between text-[11px]">
              <span
                className={`flex items-center gap-1 ${
                  dark ? "text-slate-400" : "text-caption-slate"
                }`}
              >
                <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                <span>Xăng</span>
              </span>
              <span
                className={`font-mono font-bold tabular-nums ${
                  outOfFuel || lowFuel ? "text-status-critical" : ""
                }`}
              >
                {vehicle.fuelLevelPct.toFixed(0)}%
              </span>
            </div>
            <div
              className={`mt-1.5 h-1.5 w-full overflow-hidden rounded-full ${
                dark ? "bg-slate-800" : "bg-slate-200"
              }`}
            >
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-200 ${fuelBarColor}`}
                style={{ transform: `scaleX(${clampedFuel / 100})` }}
              />
            </div>
          </div>
        </div>

        {/* Next stop & ETA */}
        <div className="mt-2 flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5">
            <MapPin
              className="h-3.5 w-3.5 shrink-0 text-fpt-orange"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="truncate font-medium" title={vehicle.nextStopName ?? "Điểm cuối"}>
              {vehicle.nextStopName ?? "Điểm cuối"}
            </span>
          </div>
          <span className="shrink-0 font-mono font-bold tabular-nums text-fpt-orange">
            {formatEtaVi(vehicle.etaToNextStopSec)}
          </span>
        </div>

        {alightingStopName ? (
          <div
            className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-[11px] ${
              stopsRemainingToAlight !== null && stopsRemainingToAlight <= 1
                ? dark
                  ? "border-[#f37021]/50 bg-[#f37021]/20 text-[#fdba74]"
                  : "border-[#f37021]/40 bg-[#f37021]/10 text-[#c2410c]"
                : dark
                  ? "border-glass-border bg-slate-800/60 text-slate-200"
                  : "border-whisper-border bg-slate-50 text-slate-700"
            }`}
          >
            <span className="truncate font-semibold" title={alightingStopName}>
              Xuống: {alightingStopName}
            </span>
            {stopsRemainingToAlight !== null ? (
              <span className="shrink-0 font-mono font-bold tabular-nums">
                {stopsRemainingToAlight <= 0
                  ? "Đã tới trạm"
                  : stopsRemainingToAlight === 1
                    ? "Sắp tới (1 trạm)"
                    : `Còn ${stopsRemainingToAlight} trạm`}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Multi-vehicle pager when showing full fleet */}
        {totalVisibleVehicles > 1 && onPrevVehicle && onNextVehicle ? (
          <div
            className={`mt-2 flex items-center justify-between border-t pt-1.5 ${
              dark ? "border-glass-border" : "border-whisper-border"
            }`}
          >
            <button
              type="button"
              onClick={onPrevVehicle}
              aria-label="Xem xe trước"
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                dark ? "hover:bg-slate-800" : "hover:bg-slate-100"
              }`}
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                dark ? "text-slate-300" : "text-muted-slate"
              }`}
            >
              Xe {activeVehicleIndex + 1} / {totalVisibleVehicles}
            </span>
            <button
              type="button"
              onClick={onNextVehicle}
              aria-label="Xem xe tiếp theo"
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition ${
                dark ? "hover:bg-slate-800" : "hover:bg-slate-100"
              }`}
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </GlassPanel>
    </aside>
  );
}
