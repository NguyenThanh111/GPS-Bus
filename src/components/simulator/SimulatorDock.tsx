"use client";

import {
  Activity,
  AlertTriangle,
  Bus,
  ChevronDown,
  Clock,
  MapPin,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { useMemo } from "react";
import { TelemetryLogPanel } from "@/components/simulator/TelemetryLogPanel";
import { VehicleControlCard } from "@/components/simulator/VehicleControlCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { RouteListSkeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import type { PingSchedulerStatus } from "@/engine/pingScheduler";
import type {
  DataSourceMode,
  RushHourPreset,
  TelemetryPingLogEntry,
} from "@/types/simulator";
import type { ActiveTrip, VehicleSimState } from "@/types/telemetry";

export type SimulatorDockTab = "fleet" | "telemetry";

export interface SimulatorDockProps {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  activeTab: SimulatorDockTab;
  onActiveTabChange: (tab: SimulatorDockTab) => void;
  vehicles: readonly VehicleSimState[];
  dataSourceMode: DataSourceMode;
  autoLoop: boolean;
  isLoadingLive: boolean;
  liveError: string | null;
  liveFetchedAtIso: string | null;
  thuDucTripCount: number;
  liveTripsByVehicleCode: Readonly<Record<string, readonly ActiveTrip[]>>;
  telemetryLogs: readonly TelemetryPingLogEntry[];
  schedulerStatus: PingSchedulerStatus;
  fbusBaseUrl: string;
  telemetryKey: string;
  activeWriterConflict: boolean;
  selectedTripId: string | null;
  followedTripId: string | null;
  onStartAll: () => void;
  onStartThuDucCluster: () => void;
  onPauseAll: () => void;
  onRestartAll: () => void;
  onJumpRushHour: (period: RushHourPreset) => void;
  onAutoLoopChange: (enabled: boolean) => void;
  onModeChange: (mode: DataSourceMode) => void;
  onStartVehicle: (tripId: string) => void;
  onPauseVehicle: (tripId: string) => void;
  onRestartVehicle: (tripId: string) => void;
  onToggleTrafficJam: (tripId: string) => void;
  onTriggerLowFuel: (tripId: string) => void;
  onRefuelFull: (tripId: string) => void;
  onFocusVehicle: (tripId: string) => void;
  onToggleFollow: (tripId: string) => void;
  onSelectScheduledTrip: (vehicleCode: string, tripId: string) => void;
  onUpdateCredentials: (credentials: { fbusBaseUrl: string; telemetryKey: string }) => void;
  onRefreshLiveTrips: () => Promise<void>;
  onResumeFromAuthBreaker: () => void;
  onTakeOverWriter: () => Promise<void>;
}

export function SimulatorDock({
  expanded,
  onExpandedChange,
  activeTab,
  onActiveTabChange,
  vehicles,
  dataSourceMode,
  autoLoop,
  isLoadingLive,
  liveError,
  liveFetchedAtIso,
  thuDucTripCount,
  liveTripsByVehicleCode,
  telemetryLogs,
  schedulerStatus,
  fbusBaseUrl,
  telemetryKey,
  activeWriterConflict,
  selectedTripId,
  followedTripId,
  onStartAll,
  onStartThuDucCluster,
  onPauseAll,
  onRestartAll,
  onJumpRushHour,
  onAutoLoopChange,
  onModeChange,
  onStartVehicle,
  onPauseVehicle,
  onRestartVehicle,
  onToggleTrafficJam,
  onTriggerLowFuel,
  onRefuelFull,
  onFocusVehicle,
  onToggleFollow,
  onSelectScheduledTrip,
  onUpdateCredentials,
  onRefreshLiveTrips,
  onResumeFromAuthBreaker,
  onTakeOverWriter,
}: SimulatorDockProps) {
  const runningCount = useMemo(
    () =>
      vehicles.filter((v) => v.status === "RUNNING" || v.status === "DWELLING").length,
    [vehicles],
  );

  // Collapsed state: minimal translucent pill so `/` looks 100% like a clean MultiGo passenger map
  if (!expanded) {
    return (
      <div className="pointer-events-auto fixed bottom-4 right-4 z-20">
        <GlassPanel dark className="flex items-center gap-1 p-1">
          <Button
            variant="ghost"
            size="md"
            dark
            onClick={() => onExpandedChange(true)}
            aria-label="Mở rộng Simulator Studio"
            className="gap-2.5 px-3.5"
          >
            <SlidersHorizontal
              className="h-4 w-4 text-fpt-orange"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>Mở rộng Studio</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-800/90 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-200">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  activeWriterConflict || schedulerStatus.pausedByAuthBreaker
                    ? "bg-status-critical"
                    : dataSourceMode === "LIVE"
                      ? "gps-bus-live-pulse bg-status-live"
                      : "bg-fpt-orange"
                }`}
              />
              {runningCount}/{vehicles.length} · {dataSourceMode === "LIVE" ? "Live" : "Mock"}
            </span>
          </Button>
        </GlassPanel>
      </div>
    );
  }

  const showLiveEmptyBanner =
    dataSourceMode === "LIVE" && !isLoadingLive && (Boolean(liveError) || vehicles.length === 0);

  return (
    <section
      aria-label="Bảng điều khiển Simulator Studio"
      className="pointer-events-auto fixed inset-x-3 bottom-3 z-[25] flex max-h-[72dvh] flex-col overflow-x-hidden lg:inset-x-auto lg:bottom-4 lg:right-4 lg:max-h-[calc(100dvh-6.25rem)] lg:w-[416px]"
    >
      <GlassPanel dark className="flex h-full flex-col overflow-hidden text-slate-50">
        {/* Dock header */}
        <div className="flex items-center justify-between gap-2 border-b border-glass-border px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <SlidersHorizontal
                className="h-4 w-4 shrink-0 text-fpt-orange"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <h2 className="truncate text-[15px] font-bold leading-5">
                Simulator Studio
              </h2>
              <Badge
                variant={dataSourceMode === "LIVE" ? "live" : "orange"}
                dark
                className="px-2 py-0 text-[10px]"
              >
                {dataSourceMode === "LIVE" ? "LIVE" : "MOCK"}
              </Badge>
            </div>
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
              {runningCount}/{vehicles.length} xe đang chạy · Cụm Thủ Đức: {thuDucTripCount}
            </p>
          </div>

          <Button
            variant="ghost"
            size="sm"
            dark
            onClick={() => onExpandedChange(false)}
            aria-label="Thu gọn Simulator Studio"
          >
            <ChevronDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Thu gọn</span>
          </Button>
        </div>

        {/* 409 Active writer conflict takeover banner */}
        {activeWriterConflict ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d97706]/35 bg-[#d97706]/18 px-3.5 py-2.5 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2 text-[#fde68a]">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <p className="leading-snug">
                Một tab/thiết bị Studio khác đang giữ quyền phát trạng thái lên{" "}
                <span className="font-mono">/embed</span> (HTTP 409).
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              dark
              onClick={() => void onTakeOverWriter()}
            >
              Chiếm quyền phát Live
            </Button>
          </div>
        ) : null}

        {/* Auth breaker notice surfaced across tabs */}
        {schedulerStatus.pausedByAuthBreaker && activeTab !== "telemetry" ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dc2626]/35 bg-[#dc2626]/18 px-3.5 py-2 text-xs text-[#fca5a5]"
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0 text-status-critical" strokeWidth={1.75} aria-hidden="true" />
              <span>Đã dừng bắn /ping sau 5 lỗi 401/403</span>
            </div>
            <Button
              variant="danger"
              size="sm"
              dark
              onClick={() => onActiveTabChange("telemetry")}
            >
              Kiểm tra khóa
            </Button>
          </div>
        ) : null}

        {/* Fleet global controls + Rush Hour quick jumps + Auto-Loop */}
        <div className="space-y-2.5 border-b border-glass-border px-3.5 py-3">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant="primary"
              size="sm"
              dark
              onClick={onStartAll}
              disabled={vehicles.length === 0}
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Chạy tất cả
            </Button>
            <Button
              variant="secondary"
              size="sm"
              dark
              onClick={onStartThuDucCluster}
              disabled={thuDucTripCount === 0}
            >
              <MapPin className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
              <span>
                Chạy cụm Thủ Đức{" "}
                <span className="font-mono tabular-nums opacity-85">
                  ({thuDucTripCount})
                </span>
              </span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              dark
              onClick={onPauseAll}
              disabled={vehicles.length === 0}
            >
              <Pause className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Tạm dừng
            </Button>
            <Button
              variant="secondary"
              size="sm"
              dark
              onClick={onRestartAll}
              disabled={vehicles.length === 0}
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              Chạy lại
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              dark
              onClick={() => onJumpRushHour("MORNING")}
              className="flex-1 font-mono tabular-nums"
            >
              <Clock className="h-3.5 w-3.5 text-status-critical" strokeWidth={1.75} aria-hidden="true" />
              07:15 Sáng
            </Button>
            <Button
              variant="secondary"
              size="sm"
              dark
              onClick={() => onJumpRushHour("EVENING")}
              className="flex-1 font-mono tabular-nums"
            >
              <Clock className="h-3.5 w-3.5 text-status-critical" strokeWidth={1.75} aria-hidden="true" />
              17:30 Chiều
            </Button>
          </div>

          <Switch
            id="gps-bus-auto-loop"
            checked={autoLoop}
            onCheckedChange={onAutoLoopChange}
            label="Auto-Loop cuối tuyến"
            description="Tự quay vòng bến đầu sau 10s dừng (chỉ khi còn xăng)"
            dark
          />
        </div>

        {/* Sub-tabs: Fleet vs Telemetry */}
        <div
          role="tablist"
          aria-label="Khu vực điều khiển Studio"
          className="grid grid-cols-2 border-b border-glass-border px-2 pt-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "fleet"}
            onClick={() => onActiveTabChange("fleet")}
            className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
              activeTab === "fleet"
                ? "text-fpt-orange"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Bus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Đoàn xe</span>
            <span className="font-mono text-[11px] tabular-nums opacity-85">
              ({vehicles.length})
            </span>
            {activeTab === "fleet" ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-fpt-orange"
              />
            ) : null}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "telemetry"}
            onClick={() => onActiveTabChange("telemetry")}
            className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
              activeTab === "telemetry"
                ? "text-fpt-orange"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Activity className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Telemetry</span>
            <span className="font-mono text-[11px] tabular-nums opacity-85">
              ({telemetryLogs.length})
            </span>
            {activeTab === "telemetry" ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-fpt-orange"
              />
            ) : null}
          </button>
        </div>

        {/* Tab content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
          {activeTab === "fleet" ? (
            <>
              {/* LIVE empty or error banner with 1-click fallback to Mock Thu Duc */}
              {showLiveEmptyBanner ? (
                <div
                  role="status"
                  className="mb-3 rounded-xl border border-[#dc2626]/35 bg-[#dc2626]/12 p-3 text-xs leading-relaxed"
                >
                  <div className="flex items-start gap-2">
                    <Radio
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-100">
                        {liveError
                          ? "Không thể đồng bộ chuyến Live từ F-BUS"
                          : "F-BUS chưa có chuyến active-trips"}
                      </p>
                      <p className="mt-1 text-slate-300">
                        {liveError ??
                          "Backend F-BUS trả về danh sách rỗng. Bạn có thể làm mới hoặc quay về bộ 3 tuyến Mock Thủ Đức ngay lập tức."}
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          dark
                          onClick={() => onModeChange("MOCK")}
                        >
                          Quay về Mock Thủ Đức
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          dark
                          onClick={() => void onRefreshLiveTrips()}
                        >
                          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                          Làm mới chuyến
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {isLoadingLive && vehicles.length === 0 ? (
                <RouteListSkeleton rows={3} dark />
              ) : vehicles.length > 0 ? (
                <div className="divide-y divide-glass-border">
                  {vehicles.map((vehicle) => (
                    <VehicleControlCard
                      key={vehicle.tripId}
                      vehicle={vehicle}
                      dataSourceMode={dataSourceMode}
                      scheduledTrips={liveTripsByVehicleCode[vehicle.vehicleCode]}
                      isSelected={selectedTripId === vehicle.tripId}
                      isFollowed={followedTripId === vehicle.tripId}
                      dark
                      onStart={onStartVehicle}
                      onPause={onPauseVehicle}
                      onRestart={onRestartVehicle}
                      onToggleTrafficJam={onToggleTrafficJam}
                      onTriggerLowFuel={onTriggerLowFuel}
                      onRefuelFull={onRefuelFull}
                      onFocusVehicle={onFocusVehicle}
                      onToggleFollow={onToggleFollow}
                      onSelectScheduledTrip={onSelectScheduledTrip}
                    />
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <TelemetryLogPanel
              dataSourceMode={dataSourceMode}
              fbusBaseUrl={fbusBaseUrl}
              telemetryKey={telemetryKey}
              schedulerStatus={schedulerStatus}
              logs={telemetryLogs}
              isLoadingLive={isLoadingLive}
              liveError={liveError}
              liveFetchedAtIso={liveFetchedAtIso}
              dark
              onModeChange={onModeChange}
              onUpdateCredentials={onUpdateCredentials}
              onRefreshLiveTrips={onRefreshLiveTrips}
              onResumeFromAuthBreaker={onResumeFromAuthBreaker}
            />
          )}
        </div>
      </GlassPanel>
    </section>
  );
}
