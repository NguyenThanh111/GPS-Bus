"use client";

import {
  AlertTriangle,
  Box,
  Bus,
  Clock,
  Layers,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Sun,
} from "lucide-react";
import type { MapTheme, MapViewMode } from "@/components/map/MapCanvas";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { getRushHourLabelVi, getRushHourPeriod } from "@/engine/rushHour";
import { formatUtc7Time } from "@/lib/timezone";
import type { DataSourceMode, TimeScale } from "@/types/simulator";

export interface SimulatedClockBarProps {
  simulatedEpochMs: number;
  timeScale: TimeScale;
  dataSourceMode: DataSourceMode;
  pausedByAuthBreaker?: boolean;
  theme: MapTheme;
  viewMode: MapViewMode;
  sidebarOpen: boolean;
  onTimeScaleChange: (scale: TimeScale) => void;
  onToggleTheme: () => void;
  onToggleViewMode: () => void;
  onToggleSidebar: () => void;
  onModePillClick?: () => void;
}

const TIME_SCALES: readonly TimeScale[] = [1, 5, 10];

export function SimulatedClockBar({
  simulatedEpochMs,
  timeScale,
  dataSourceMode,
  pausedByAuthBreaker = false,
  theme,
  viewMode,
  sidebarOpen,
  onTimeScaleChange,
  onToggleTheme,
  onToggleViewMode,
  onToggleSidebar,
  onModePillClick,
}: SimulatedClockBarProps) {
  const dark = theme === "dark";
  const is3D = viewMode === "3d";
  const rushPeriod = getRushHourPeriod(simulatedEpochMs);
  const rushActive = rushPeriod !== "NONE";
  const formattedClock = formatUtc7Time(simulatedEpochMs, true);

  return (
    <header className="pointer-events-none fixed inset-x-3 top-3 z-30 flex justify-center">
      <GlassPanel
        dark={dark}
        className="pointer-events-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 px-2.5 py-1.5"
      >
        {/* Left: Sidebar toggle + App mark */}
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            dark={dark}
            onClick={onToggleSidebar}
            aria-label={sidebarOpen ? "Thu gọn bảng tra cứu tuyến" : "Mở bảng tra cứu tuyến"}
            title={sidebarOpen ? "Thu gọn bảng tra cứu tuyến" : "Mở bảng tra cứu tuyến"}
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <PanelLeftOpen className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
            )}
          </Button>

          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-fpt-orange text-white">
              <Bus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold leading-tight">
                GPS-Bus
              </p>
              <p
                className={`hidden truncate text-[11px] leading-tight sm:block ${
                  dark ? "text-slate-400" : "text-caption-slate"
                }`}
              >
                F-BUS Thủ Đức
              </p>
            </div>
          </div>
        </div>

        {/* Center: Unified UTC+7 Clock + Rush-Hour Instrument Capsule */}
        <div
          className={`inline-flex min-h-[44px] max-w-full items-center rounded-xl border px-3 transition-colors ${
            rushActive
              ? dark
                ? "border-[#dc2626]/40 bg-slate-900/75 text-slate-50"
                : "border-[#dc2626]/30 bg-surface/95 text-fpt-navy"
              : dark
                ? "border-glass-border bg-slate-900/60 text-slate-50"
                : "border-whisper-border bg-surface/90 text-fpt-navy"
          }`}
        >
          <div className="flex shrink-0 items-center gap-1.5">
            <Clock
              className={`h-4 w-4 shrink-0 ${
                rushActive ? "text-status-critical" : "text-fpt-orange"
              }`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="font-mono text-sm font-semibold tabular-nums">
              {formattedClock}
            </span>
            <span
              className={`hidden font-mono text-[11px] tabular-nums sm:inline ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              UTC+7
            </span>
          </div>

          <span
            aria-hidden="true"
            className={`mx-2.5 h-4 w-px shrink-0 ${
              rushActive
                ? dark
                  ? "bg-[#dc2626]/45"
                  : "bg-[#dc2626]/25"
                : dark
                  ? "bg-glass-border"
                  : "bg-whisper-border"
            }`}
          />

          <div
            className={`flex min-w-0 items-center gap-1.5 text-xs font-semibold ${
              rushActive
                ? dark
                  ? "text-[#f87171]"
                  : "text-[#b91c1c]"
                : dark
                  ? "text-slate-300"
                  : "text-muted-slate"
            }`}
          >
            {rushActive ? (
              <AlertTriangle
                className="h-3.5 w-3.5 shrink-0 text-status-critical"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-live"
              />
            )}
            <span className="truncate whitespace-nowrap">
              {getRushHourLabelVi(rushPeriod)}
            </span>
          </div>
        </div>

        {/* Right: 1x/5x/10x selector, Mock/Live indicator, Light/Dark toggle */}
        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label="Tốc độ tua mô phỏng"
            className={`inline-flex items-center rounded-xl border p-0.5 ${
              dark
                ? "border-glass-border bg-slate-900/60"
                : "border-whisper-border bg-slate-100/80"
            }`}
          >
            {TIME_SCALES.map((scale) => {
              const active = timeScale === scale;
              return (
                <button
                  key={scale}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onTimeScaleChange(scale)}
                  className={`min-h-[44px] min-w-[44px] cursor-pointer rounded-lg px-2 font-mono text-xs font-semibold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
                    active
                      ? "bg-fpt-orange text-white"
                      : dark
                        ? "text-slate-300 hover:bg-slate-800/80 hover:text-slate-50"
                        : "text-muted-slate hover:bg-surface hover:text-fpt-navy"
                  }`}
                >
                  {scale}x
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onModePillClick}
            aria-label={`Nguồn dữ liệu hiện tại: ${
              dataSourceMode === "LIVE" ? "Live F-BUS API" : "Mock Thủ Đức"
            }`}
            className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
              dataSourceMode === "LIVE"
                ? pausedByAuthBreaker
                  ? dark
                    ? "border-[#dc2626]/40 bg-[#dc2626]/20 text-[#fca5a5]"
                    : "border-[#dc2626]/30 bg-[#dc2626]/12 text-[#b91c1c]"
                  : dark
                    ? "border-[#16a34a]/40 bg-[#16a34a]/20 text-[#4ade80]"
                    : "border-[#16a34a]/30 bg-[#16a34a]/12 text-[#15803d]"
                : dark
                  ? "border-glass-border bg-slate-800/75 text-slate-200 hover:bg-slate-800"
                  : "border-whisper-border bg-surface text-fpt-navy hover:bg-slate-100"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${
                dataSourceMode === "LIVE"
                  ? pausedByAuthBreaker
                    ? "bg-status-critical"
                    : "gps-bus-live-pulse bg-status-live"
                  : "bg-fpt-orange"
              }`}
            />
            <Radio className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>{dataSourceMode === "LIVE" ? "Live" : "Mock"}</span>
          </button>

          <button
            type="button"
            onClick={onToggleViewMode}
            aria-pressed={is3D}
            aria-label={
              is3D
                ? "Đang xem bản đồ 3D — bấm để chuyển về chế độ 2D"
                : "Đang xem bản đồ 2D — bấm để chuyển sang chế độ 3D"
            }
            title={is3D ? "Chuyển sang bản đồ 2D" : "Chuyển sang bản đồ 3D"}
            className={`inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 font-mono text-xs font-semibold tabular-nums transition-colors active:translate-y-[1px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
              is3D
                ? "border-fpt-orange bg-fpt-orange text-white hover:bg-fpt-orange-hover"
                : dark
                  ? "border-glass-border bg-slate-800/75 text-slate-200 hover:bg-slate-800"
                  : "border-whisper-border bg-surface text-fpt-navy hover:bg-slate-100"
            }`}
          >
            {is3D ? (
              <Box className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Layers className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{is3D ? "3D" : "2D"}</span>
          </button>

          <Button
            variant="ghost"
            size="icon"
            dark={dark}
            onClick={onToggleTheme}
            aria-label={dark ? "Chuyển sang giao diện Sáng" : "Chuyển sang chế độ Dark Radar"}
            title={dark ? "Giao diện Sáng" : "Dark Radar"}
          >
            {dark ? (
              <Sun className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </Button>
        </div>
      </GlassPanel>
    </header>
  );
}
