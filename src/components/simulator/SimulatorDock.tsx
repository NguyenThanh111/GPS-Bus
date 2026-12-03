"use client";

import {
  Activity,
  AlertTriangle,
  Bus,
  ChevronDown,
  Clock,
  Radio,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MapTheme } from "@/components/map/MapCanvas";
import { TelemetryLogPanel } from "@/components/simulator/TelemetryLogPanel";
import { VehicleControlCard } from "@/components/simulator/VehicleControlCard";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { RouteListSkeleton } from "@/components/ui/Skeleton";
import type { PingSchedulerStatus } from "@/engine/pingScheduler";
import {
  computeStudioFleetCounts,
  filterStudioVehicles,
  resolveExpandedVehicleTripId,
  shouldSyncAccordionToSelectedTrip,
  type StudioFleetFilter,
} from "@/lib/studioFilters";
import type {
  DataSourceMode,
  RushHourPreset,
  TelemetryPingLogEntry,
} from "@/types/simulator";
import type { ActiveTrip, VehicleSimState } from "@/types/telemetry";

export type SimulatorDockTab = "fleet" | "telemetry";

export interface SimulatorDockProps {
  theme?: MapTheme;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  activeTab: SimulatorDockTab;
  onActiveTabChange: (tab: SimulatorDockTab) => void;
  vehicles: readonly VehicleSimState[];
  dataSourceMode: DataSourceMode;
  autoLoop: boolean;
  autoSchedule?: boolean;
  isLoadingLive: boolean;
  liveError: string | null;
  liveFetchedAtIso: string | null;
  thuDucTripCount: number;
  thuDucTripIds?: readonly string[];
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
  onAutoScheduleChange?: (enabled: boolean) => void;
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
  theme = "light",
  expanded,
  onExpandedChange,
  activeTab,
  onActiveTabChange,
  vehicles,
  dataSourceMode,
  isLoadingLive,
  liveError,
  liveFetchedAtIso,
  thuDucTripIds,
  liveTripsByVehicleCode,
  telemetryLogs,
  schedulerStatus,
  fbusBaseUrl,
  telemetryKey,
  activeWriterConflict,
  selectedTripId,
  followedTripId,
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
  const isDark = theme === "dark";

  const thuDucTripIdSet = useMemo(
    () => (thuDucTripIds ? new Set(thuDucTripIds) : undefined),
    [thuDucTripIds],
  );

  const fleetCounts = useMemo(
    () => computeStudioFleetCounts(vehicles, thuDucTripIdSet),
    [vehicles, thuDucTripIdSet],
  );
  const runningCount = fleetCounts.running;

  const [fleetFilter, setFleetFilter] = useState<StudioFleetFilter>("ALL");
  const showFleetFilters = vehicles.length > 4;

  // Reset filter when returning to a small fleet (e.g. Live -> Mock)
  useEffect(() => {
    if (!showFleetFilters && fleetFilter !== "ALL") {
      setFleetFilter("ALL");
    }
  }, [showFleetFilters, fleetFilter]);

  const visibleVehicles = useMemo(
    () =>
      showFleetFilters
        ? filterStudioVehicles(vehicles, fleetFilter, thuDucTripIdSet)
        : vehicles,
    [vehicles, showFleetFilters, fleetFilter, thuDucTripIdSet],
  );

  // Single-open accordion state: defaults to first vehicle, auto-syncs only when selectedTripId changes
  const userCollapsedRef = useRef(false);
  const lastSyncedSelectedTripIdRef = useRef<string | null>(null);
  const pendingExpandedTripIdRef = useRef<string | null>(null);
  const [expandedVehicleTripId, setExpandedVehicleTripId] = useState<string | null>(
    () => vehicles[0]?.tripId ?? null,
  );

  useEffect(() => {
    if (!selectedTripId) {
      lastSyncedSelectedTripIdRef.current = null;
      return;
    }
    if (
      shouldSyncAccordionToSelectedTrip({
        selectedTripId,
        lastSyncedSelectedTripId: lastSyncedSelectedTripIdRef.current,
        availableVehicles: visibleVehicles,
      })
    ) {
      lastSyncedSelectedTripIdRef.current = selectedTripId;
      userCollapsedRef.current = false;
      setExpandedVehicleTripId(selectedTripId);
    }
  }, [selectedTripId, visibleVehicles]);

  useEffect(() => {
    const pendingTripId = pendingExpandedTripIdRef.current;
    if (pendingTripId && visibleVehicles.some((vehicle) => vehicle.tripId === pendingTripId)) {
      pendingExpandedTripIdRef.current = null;
      userCollapsedRef.current = false;
      setExpandedVehicleTripId(pendingTripId);
      return;
    }

    setExpandedVehicleTripId((prev) =>
      resolveExpandedVehicleTripId(visibleVehicles, prev, {
        userCollapsed: userCollapsedRef.current,
      }),
    );
  }, [visibleVehicles]);

  const handleToggleVehicleExpand = (tripId: string) => {
    pendingExpandedTripIdRef.current = null;
    setExpandedVehicleTripId((prev) => {
      if (prev === tripId) {
        userCollapsedRef.current = true;
        return null;
      }
      userCollapsedRef.current = false;
      return tripId;
    });
  };

  const handleSelectScheduledTripInDock = (vehicleCode: string, nextTripId: string) => {
    pendingExpandedTripIdRef.current = nextTripId;
    userCollapsedRef.current = false;
    onSelectScheduledTrip(vehicleCode, nextTripId);
  };

  const dividerClass = isDark ? "border-glass-border" : "border-whisper-border";
  const panelSurfaceClass = isDark
    ? "text-slate-50"
    : "bg-white/92 text-fpt-navy";
  const activeTabTextClass = isDark ? "text-[#fb923c]" : "text-[#c2410c]";
  const inactiveTabTextClass = isDark
    ? "text-slate-400 hover:text-slate-100"
    : "text-muted-slate hover:text-fpt-navy";

  // Collapsed bottom-right pill: Real-world Fleet Monitor expand trigger (read-only)
  if (!expanded) {
    return (
      <div className="pointer-events-auto fixed bottom-3 right-3 z-20 sm:bottom-4 sm:right-4">
        <GlassPanel
          dark={isDark}
          className={`flex items-center gap-0.5 p-1 ${panelSurfaceClass}`}
        >
          <Button
            variant="ghost"
            size="md"
            dark={isDark}
            onClick={() => onExpandedChange(true)}
            aria-label="Mở rộng bảng Giám sát đoàn xe"
            className="gap-1.5 px-2.5 sm:gap-2 sm:px-3"
          >
            <Bus
              className="h-4 w-4 shrink-0 text-fpt-orange"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="hidden text-sm font-semibold sm:inline">Giám sát</span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                isDark
                  ? "border-glass-border bg-slate-800/90 text-slate-200"
                  : "border-whisper-border bg-slate-100/90 text-fpt-navy"
              }`}
            >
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
              <span>
                {runningCount}/{vehicles.length}
                <span className="hidden sm:inline">
                  {" "}
                  · {dataSourceMode === "LIVE" ? "Live" : "Mock"}
                </span>
              </span>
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
      aria-label="Bảng điều khiển Studio Điều Độ"
      className="pointer-events-auto fixed inset-x-3 bottom-3 z-[25] flex max-h-[calc(100dvh-12.75rem)] flex-col overflow-x-hidden lg:inset-x-auto lg:bottom-4 lg:right-4 lg:max-h-[calc(100dvh-6.25rem)] lg:w-[416px]"
    >
      <GlassPanel
        dark={isDark}
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${panelSurfaceClass}`}
      >
        {/* Single-row Expanded Fleet Monitor Header */}
        <div
          className={`flex items-center justify-between gap-1.5 border-b px-2.5 py-1.5 ${dividerClass}`}
        >
          <div className="flex min-w-0 items-center gap-1.5 pl-0.5 sm:pl-1">
            <Bus
              className="h-4 w-4 shrink-0 text-fpt-orange"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <h2 className="truncate text-[13px] font-bold leading-5 sm:text-[14px]">
              Giám sát đoàn xe
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {/* Inline Mock | Live segmented switch */}
            <div
              role="group"
              aria-label="Chuyển đổi chế độ Mock và Live"
              className={`inline-flex items-center rounded-xl border p-0.5 ${
                isDark
                  ? "border-glass-border bg-slate-900/70"
                  : "border-whisper-border bg-slate-100/90"
              }`}
            >
              <button
                type="button"
                aria-pressed={dataSourceMode === "MOCK"}
                onClick={() => onModeChange("MOCK")}
                className={`min-h-[44px] min-w-[44px] cursor-pointer rounded-lg px-2 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
                  dataSourceMode === "MOCK"
                    ? "bg-fpt-orange text-white"
                    : isDark
                      ? "text-slate-300 hover:text-slate-50"
                      : "text-muted-slate hover:text-fpt-navy"
                }`}
              >
                Mock
              </button>
              <button
                type="button"
                aria-pressed={dataSourceMode === "LIVE"}
                onClick={() => onModeChange("LIVE")}
                className={`min-h-[44px] min-w-[44px] cursor-pointer rounded-lg px-2 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
                  dataSourceMode === "LIVE"
                    ? "bg-status-live text-white"
                    : isDark
                      ? "text-slate-300 hover:text-slate-50"
                      : "text-muted-slate hover:text-fpt-navy"
                }`}
              >
                Live
              </button>
            </div>

            {/* Collapse button */}
            <Button
              variant="ghost"
              size="icon"
              dark={isDark}
              onClick={() => onExpandedChange(false)}
              aria-label="Thu gọn bảng Giám sát đoàn xe"
              title="Thu gọn"
            >
              <ChevronDown className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* 409 Active writer conflict takeover banner */}
        {activeWriterConflict ? (
          <div
            role="alert"
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-xs ${
              isDark
                ? "border-[#d97706]/35 bg-[#d97706]/18 text-[#fde68a]"
                : "border-[#d97706]/30 bg-[#d97706]/10 text-[#92400e]"
            }`}
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <p className="leading-snug">
                Một tab/thiết bị Studio khác đang giữ quyền phát lên{" "}
                <span className="font-mono">/embed</span> (HTTP 409).
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              dark={isDark}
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
            className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-xs ${
              isDark
                ? "border-[#dc2626]/35 bg-[#dc2626]/18 text-[#fca5a5]"
                : "border-[#dc2626]/25 bg-[#dc2626]/8 text-[#b91c1c]"
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert
                className="h-4 w-4 shrink-0 text-status-critical"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Đã dừng bắn /ping sau 5 lỗi 401/403</span>
            </div>
            <Button
              variant="danger"
              size="sm"
              dark={isDark}
              onClick={() => onActiveTabChange("telemetry")}
            >
              Kiểm tra khóa
            </Button>
          </div>
        ) : null}

        {/* Hairline sub-tabs anchored directly below header */}
        <div
          role="tablist"
          aria-label="Khu vực điều khiển Studio"
          className={`grid grid-cols-2 border-b px-2 ${dividerClass}`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "fleet"}
            onClick={() => onActiveTabChange("fleet")}
            className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
              activeTab === "fleet" ? activeTabTextClass : inactiveTabTextClass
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
              activeTab === "telemetry" ? activeTabTextClass : inactiveTabTextClass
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

        {/* Tab body */}
        {activeTab === "fleet" ? (
          <>
            {/* Read-only Real-World Fleet Summary & Filter Strip */}
            <div className={`space-y-1.5 border-b px-3 py-2 ${dividerClass}`}>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    isDark ? "text-slate-200" : "text-fpt-navy"
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
                  <span>Vận hành tự động theo lịch DB · Tự nạp xăng tại FPTU</span>
                </span>
              </div>

              {/* Live Fleet filter pills when > 4 vehicles */}
              {showFleetFilters ? (
                <div
                  role="group"
                  aria-label="Lọc danh sách đoàn xe"
                  className={`grid grid-cols-3 gap-1 rounded-xl border p-0.5 ${
                    isDark
                      ? "border-glass-border bg-slate-900/60"
                      : "border-whisper-border bg-slate-100/80"
                  }`}
                >
                  {(
                    [
                      { id: "ALL", label: "Tất cả", count: fleetCounts.total },
                      { id: "THU_DUC", label: "Thủ Đức", count: fleetCounts.thuDuc },
                      { id: "RUNNING", label: "Đang chạy", count: fleetCounts.running },
                    ] as const
                  ).map((item) => {
                    const active = fleetFilter === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setFleetFilter(item.id)}
                        className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
                          active
                            ? "bg-fpt-orange text-white"
                            : isDark
                              ? "text-slate-300 hover:bg-slate-800/70 hover:text-slate-50"
                              : "text-muted-slate hover:bg-surface hover:text-fpt-navy"
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                        <span className="font-mono text-[10px] tabular-nums opacity-85">
                          ({item.count})
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {/* Scrollable fleet accordion list */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {/* LIVE empty or error banner with 1-click fallback to Mock Thu Duc */}
              {showLiveEmptyBanner ? (
                <div
                  role="status"
                  className={`border-b px-3.5 py-3 text-xs leading-relaxed ${
                    isDark
                      ? "border-[#dc2626]/35 bg-[#dc2626]/12"
                      : "border-[#dc2626]/25 bg-[#dc2626]/8"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <Radio
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">
                        {liveError
                          ? "Không thể đồng bộ chuyến Live từ F-BUS"
                          : "F-BUS chưa có chuyến active-trips"}
                      </p>
                      <p
                        className={`mt-1 ${
                          isDark ? "text-slate-300" : "text-muted-slate"
                        }`}
                      >
                        {liveError ??
                          "Backend F-BUS trả về danh sách rỗng. Bạn có thể làm mới hoặc quay về bộ 3 tuyến Mock Thủ Đức ngay lập tức."}
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <Button
                          variant="primary"
                          size="sm"
                          dark={isDark}
                          onClick={() => onModeChange("MOCK")}
                        >
                          Quay về Mock Thủ Đức
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          dark={isDark}
                          onClick={() => void onRefreshLiveTrips()}
                        >
                          <RefreshCw
                            className="h-3.5 w-3.5"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          Làm mới chuyến
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {isLoadingLive && vehicles.length === 0 ? (
                <div className="px-3.5 py-2">
                  <RouteListSkeleton rows={3} dark={isDark} />
                </div>
              ) : visibleVehicles.length > 0 ? (
                <div
                  className={`divide-y ${
                    isDark ? "divide-glass-border" : "divide-whisper-border"
                  }`}
                >
                  {visibleVehicles.map((vehicle) => (
                    <VehicleControlCard
                      key={vehicle.tripId}
                      vehicle={vehicle}
                      dataSourceMode={dataSourceMode}
                      scheduledTrips={liveTripsByVehicleCode[vehicle.vehicleCode]}
                      isSelected={selectedTripId === vehicle.tripId}
                      isFollowed={followedTripId === vehicle.tripId}
                      isExpanded={expandedVehicleTripId === vehicle.tripId}
                      dark={isDark}
                      onToggleExpand={handleToggleVehicleExpand}
                      onStart={onStartVehicle}
                      onPause={onPauseVehicle}
                      onRestart={onRestartVehicle}
                      onToggleTrafficJam={onToggleTrafficJam}
                      onTriggerLowFuel={onTriggerLowFuel}
                      onRefuelFull={onRefuelFull}
                      onFocusVehicle={onFocusVehicle}
                      onToggleFollow={onToggleFollow}
                      onSelectScheduledTrip={handleSelectScheduledTripInDock}
                    />
                  ))}
                </div>
              ) : vehicles.length > 0 ? (
                <div className="px-3.5 py-5 text-center text-xs">
                  <p className={isDark ? "text-slate-300" : "text-muted-slate"}>
                    Không có xe nào khớp bộ lọc hiện tại.
                  </p>
                  <div className="mt-2.5 flex justify-center">
                    <Button
                      variant="secondary"
                      size="sm"
                      dark={isDark}
                      onClick={() => setFleetFilter("ALL")}
                    >
                      Hiện tất cả xe ({vehicles.length})
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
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
            dark={isDark}
            onModeChange={onModeChange}
            onUpdateCredentials={onUpdateCredentials}
            onRefreshLiveTrips={onRefreshLiveTrips}
            onResumeFromAuthBreaker={onResumeFromAuthBreaker}
          />
        )}
      </GlassPanel>
    </section>
  );
}
