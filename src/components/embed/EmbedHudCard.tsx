"use client";

import {
  AlertTriangle,
  Bus,
  ChevronLeft,
  ChevronRight,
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
import { Skeleton } from "@/components/ui/Skeleton";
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
  filterMismatch = null,
  onShowAllFleet,
  onRefresh,
  onPrevVehicle,
  onNextVehicle,
}: EmbedHudCardProps) {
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
        className="pointer-events-auto fixed left-3 top-3 z-20 w-[280px] max-w-[calc(100vw-24px)]"
      >
        <GlassPanel dark={dark} className="p-3.5">
          <div className="flex items-start gap-2">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-snug">
                Không tìm thấy xe theo bộ lọc
              </p>
              <p
                className={`mt-1 text-xs leading-relaxed ${
                  dark ? "text-slate-300" : "text-muted-slate"
                }`}
              >
                Bộ lọc <span className="font-mono font-semibold">{filterSummary}</span> chưa
                khớp trong đoàn xe hiện tại ({filterMismatch.availableCount} xe đang hoạt
                động).
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-col gap-2">
            {onShowAllFleet ? (
              <Button variant="primary" size="sm" dark={dark} onClick={onShowAllFleet}>
                <Bus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Xem toàn đoàn xe
              </Button>
            ) : null}
          </div>
        </GlassPanel>
      </aside>
    );
  }

  if (isWaiting || !vehicle) {
    return (
      <aside
        aria-label="Đang đồng bộ trạng thái xe F-BUS"
        className="pointer-events-auto fixed left-3 top-3 z-20 w-[280px] max-w-[calc(100vw-24px)]"
      >
        <GlassPanel dark={dark} className="p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <Radio className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
              Đang chờ tín hiệu F-BUS
            </span>
            {onRefresh ? (
              <Button
                variant="ghost"
                size="icon"
                dark={dark}
                onClick={onRefresh}
                aria-label="Làm mới trạng thái đoàn xe"
                className="-mr-1.5 -my-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
          <div className="mt-2.5 space-y-2">
            <Skeleton dark={dark} className="h-4 w-3/4" />
            <div className="grid grid-cols-2 gap-2">
              <Skeleton dark={dark} className="h-10 w-full" />
              <Skeleton dark={dark} className="h-10 w-full" />
            </div>
            <Skeleton dark={dark} className="h-3.5 w-5/6" />
          </div>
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

  return (
    <aside
      aria-label={`Thông tin thời gian thực Xe ${vehicle.vehicleCode}`}
      className="pointer-events-auto fixed left-3 top-3 z-20 w-[280px] max-w-[calc(100vw-24px)]"
    >
      <GlassPanel dark={dark} className="p-3.5">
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
              className={`mt-1 line-clamp-1 text-xs ${
                dark ? "text-slate-300" : "text-muted-slate"
              }`}
              title={vehicle.routeName}
            >
              {vehicle.routeName}
            </p>
          </div>

          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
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
          className={`mt-2.5 grid grid-cols-2 gap-2 border-y py-2.5 text-xs ${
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
              className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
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
                {vehicle.fuelLevelPct.toFixed(1)}%
              </span>
            </div>
            <div
              className={`mt-1.5 h-2 w-full overflow-hidden rounded-full ${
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
        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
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
            className={`mt-2 flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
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
            className={`mt-2.5 flex items-center justify-between border-t pt-2 ${
              dark ? "border-glass-border" : "border-whisper-border"
            }`}
          >
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={onPrevVehicle}
              aria-label="Xem xe trước"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                dark ? "text-slate-300" : "text-muted-slate"
              }`}
            >
              Xe {activeVehicleIndex + 1} / {totalVisibleVehicles}
            </span>
            <Button
              variant="ghost"
              size="icon"
              dark={dark}
              onClick={onNextVehicle}
              aria-label="Xem xe tiếp theo"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </GlassPanel>
    </aside>
  );
}
