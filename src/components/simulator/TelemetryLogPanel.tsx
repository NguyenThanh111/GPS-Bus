"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Radio,
  RefreshCw,
  Server,
  Settings2,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { PingSchedulerStatus } from "@/engine/pingScheduler";
import { shouldAutoOpenApiConfig, summarizeTelemetryLogs } from "@/lib/studioFilters";
import { formatUtc7Time } from "@/lib/timezone";
import type { DataSourceMode, TelemetryPingLogEntry } from "@/types/simulator";

export interface TelemetryLogPanelProps {
  dataSourceMode: DataSourceMode;
  fbusBaseUrl: string;
  telemetryKey: string;
  schedulerStatus: PingSchedulerStatus;
  logs: readonly TelemetryPingLogEntry[];
  isLoadingLive: boolean;
  liveError?: string | null;
  liveFetchedAtIso: string | null;
  dark?: boolean;
  onModeChange: (mode: DataSourceMode) => void;
  onUpdateCredentials: (credentials: { fbusBaseUrl: string; telemetryKey: string }) => void;
  onRefreshLiveTrips: () => Promise<void>;
  onResumeFromAuthBreaker: () => void;
}

export function TelemetryLogPanel({
  dataSourceMode,
  fbusBaseUrl,
  telemetryKey,
  schedulerStatus,
  logs,
  isLoadingLive,
  liveError = null,
  liveFetchedAtIso,
  dark = false,
  onModeChange,
  onUpdateCredentials,
  onRefreshLiveTrips,
  onResumeFromAuthBreaker,
}: TelemetryLogPanelProps) {
  const [draftBaseUrl, setDraftBaseUrl] = useState(fbusBaseUrl);
  const [draftKey, setDraftKey] = useState(telemetryKey);
  const [showKey, setShowKey] = useState(false);

  const autoOpen = shouldAutoOpenApiConfig({
    pausedByAuthBreaker: schedulerStatus.pausedByAuthBreaker,
    liveError,
    fbusBaseUrl,
    telemetryKey,
  });

  const [configOpen, setConfigOpen] = useState<boolean>(autoOpen);

  useEffect(() => {
    setDraftBaseUrl(fbusBaseUrl);
  }, [fbusBaseUrl]);

  useEffect(() => {
    setDraftKey(telemetryKey);
  }, [telemetryKey]);

  // Auto-open API override drawer whenever an auth breaker, live error, or custom override activates
  useEffect(() => {
    if (autoOpen) {
      setConfigOpen(true);
    }
  }, [autoOpen]);

  const handleSubmitCredentials = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onUpdateCredentials({
      fbusBaseUrl: draftBaseUrl.trim(),
      telemetryKey: draftKey.trim(),
    });
  };

  const fetchedTimeLabel = liveFetchedAtIso
    ? formatUtc7Time(Date.parse(liveFetchedAtIso), true)
    : null;

  const hasCustomOverride =
    fbusBaseUrl.trim().length > 0 || telemetryKey.trim().length > 0;

  const logSummary = useMemo(() => summarizeTelemetryLogs(logs), [logs]);

  const dividerClass = dark ? "border-glass-border" : "border-whisper-border";
  const mutedTextClass = dark ? "text-slate-300" : "text-muted-slate";
  const subtleTextClass = dark ? "text-slate-400" : "text-caption-slate";
  const criticalTextClass = dark ? "text-[#fca5a5]" : "text-[#b91c1c]";

  const inputClassName = `min-h-[44px] w-full rounded-xl border px-3 py-2 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
    dark
      ? "border-glass-border bg-slate-900/75 text-slate-50 placeholder:text-slate-400"
      : "border-whisper-border bg-surface text-fpt-navy placeholder:text-caption-slate"
  }`;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* Top Connection Bar */}
      <div className={`shrink-0 space-y-2 border-b px-3.5 py-2.5 ${dividerClass}`}>
        <div
          role="group"
          aria-label="Chuyển đổi chế độ Mock và Live"
          className={`grid grid-cols-2 gap-1 rounded-xl border p-0.5 ${
            dark
              ? "border-glass-border bg-slate-900/65"
              : "border-whisper-border bg-slate-100/80"
          }`}
        >
          <button
            type="button"
            aria-pressed={dataSourceMode === "MOCK"}
            onClick={() => onModeChange("MOCK")}
            className={`min-h-[44px] cursor-pointer rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
              dataSourceMode === "MOCK"
                ? "bg-fpt-orange text-white"
                : dark
                  ? "text-slate-300 hover:bg-slate-800/70 hover:text-slate-50"
                  : "text-muted-slate hover:bg-surface hover:text-fpt-navy"
            }`}
          >
            Mock Thủ Đức
          </button>
          <button
            type="button"
            aria-pressed={dataSourceMode === "LIVE"}
            onClick={() => onModeChange("LIVE")}
            className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
              dataSourceMode === "LIVE"
                ? "bg-status-live text-white"
                : dark
                  ? "text-slate-300 hover:bg-slate-800/70 hover:text-slate-50"
                  : "text-muted-slate hover:bg-surface hover:text-fpt-navy"
            }`}
          >
            <Radio className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>Live F-BUS</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            dark={dark}
            disabled={dataSourceMode !== "LIVE" || isLoadingLive}
            onClick={() => void onRefreshLiveTrips()}
            className="flex-1"
          >
            <RefreshCw className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">
              {isLoadingLive ? "Đang tải..." : "Làm mới chuyến"}
            </span>
          </Button>

          <Button
            variant={configOpen ? "secondary" : "ghost"}
            size="sm"
            dark={dark}
            aria-expanded={configOpen}
            aria-controls="gps-bus-api-config-drawer"
            onClick={() => setConfigOpen((prev) => !prev)}
            className={`flex-1 border ${
              configOpen
                ? dark
                  ? "border-fpt-orange/40"
                  : "border-fpt-orange/35 bg-fpt-orange-tint/60"
                : dividerClass
            }`}
          >
            <Settings2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">Cấu hình API</span>
            {hasCustomOverride ? (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-fpt-orange"
              />
            ) : null}
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
                configOpen ? "rotate-180" : ""
              }`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </Button>
        </div>

        {fetchedTimeLabel ? (
          <p className={`font-mono text-[11px] tabular-nums ${subtleTextClass}`}>
            Đồng bộ gần nhất: {fetchedTimeLabel} UTC+7 (tự động mỗi 60s)
          </p>
        ) : null}
      </div>

      {/* Alert Banners */}
      {schedulerStatus.pausedByAuthBreaker ? (
        <div
          role="alert"
          className={`shrink-0 border-b px-3.5 py-2.5 text-xs ${
            dark
              ? "border-[#dc2626]/40 bg-[#dc2626]/16"
              : "border-[#dc2626]/25 bg-[#dc2626]/8"
          }`}
        >
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className={`font-semibold ${criticalTextClass}`}>
                Tạm dừng bắn Telemetry sau 5 lỗi xác thực (401/403)
              </p>
              <p className={`mt-1 leading-relaxed ${mutedTextClass}`}>
                Kiểm tra lại khóa <span className="font-mono">X-Telemetry-Key</span> bên
                dưới rồi bấm áp dụng hoặc tiếp tục để khôi phục luồng ping 2 giây.
              </p>
              <div className="mt-2">
                <Button
                  variant="primary"
                  size="sm"
                  dark={dark}
                  onClick={onResumeFromAuthBreaker}
                >
                  Tiếp tục bắn ping
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {dataSourceMode === "LIVE" && liveError && !schedulerStatus.pausedByAuthBreaker ? (
        <div
          role="alert"
          className={`shrink-0 border-b px-3.5 py-2.5 text-xs leading-relaxed ${
            dark
              ? "border-[#dc2626]/35 bg-[#dc2626]/14"
              : "border-[#dc2626]/25 bg-[#dc2626]/8"
          }`}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className={`font-semibold ${criticalTextClass}`}>
                Lỗi đồng bộ active-trips từ F-BUS
              </p>
              <p className={`mt-1 ${mutedTextClass}`}>{liveError}</p>
              <div className="mt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  dark={dark}
                  onClick={() => onModeChange("MOCK")}
                >
                  Quay về Mock Thủ Đức
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Collapsible API Override Drawer */}
      {configOpen ? (
        <form
          id="gps-bus-api-config-drawer"
          onSubmit={handleSubmitCredentials}
          className={`shrink-0 space-y-2.5 border-b px-3.5 py-3 ${dividerClass} ${
            dark ? "bg-slate-900/40" : "bg-slate-50/80"
          }`}
        >
          <div>
            <label
              htmlFor="gps-bus-fbus-base-url"
              className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${mutedTextClass}`}
            >
              <Server className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>Base URL F-BUS (tùy chọn ghi đè)</span>
            </label>
            <input
              id="gps-bus-fbus-base-url"
              type="url"
              value={draftBaseUrl}
              onChange={(event) => setDraftBaseUrl(event.target.value)}
              placeholder="https://fbus-shuttle-reservation.onrender.com"
              className={inputClassName}
            />
            <p className={`mt-1 text-[11px] ${subtleTextClass}`}>
              Để trống sẽ dùng <span className="font-mono">FBUS_API_BASE_URL</span> mặc định
              trên server.
            </p>
          </div>

          <div>
            <label
              htmlFor="gps-bus-telemetry-key"
              className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${mutedTextClass}`}
            >
              <KeyRound className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>X-Telemetry-Key (tùy chọn ghi đè)</span>
            </label>
            <div className="relative flex items-center">
              <input
                id="gps-bus-telemetry-key"
                type={showKey ? "text" : "password"}
                value={draftKey}
                onChange={(event) => setDraftKey(event.target.value)}
                placeholder="Mặc định dùng khóa cấu hình server"
                autoComplete="off"
                className={`${inputClassName} pr-12`}
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                aria-label={showKey ? "Ẩn khóa X-Telemetry-Key" : "Hiện khóa X-Telemetry-Key"}
                className={`absolute right-0.5 flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
                  dark
                    ? "text-slate-400 hover:text-slate-100"
                    : "text-caption-slate hover:text-fpt-navy"
                }`}
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <Button variant="primary" size="sm" dark={dark} type="submit" className="w-full">
            Áp dụng cấu hình
          </Button>
        </form>
      ) : null}

      {/* Prominent Real-Time /ping Stream */}
      <div className="flex min-h-[220px] flex-1 flex-col px-3.5 py-2.5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold">Nhật ký /ping</span>
            <span className={`font-mono text-[11px] tabular-nums ${subtleTextClass}`}>
              {logs.length}/20
            </span>
          </div>

          {logSummary.total > 0 ? (
            <Badge
              variant={
                logSummary.errorCount > 0
                  ? "critical"
                  : logSummary.slowCount > 0
                    ? "warning"
                    : "live"
              }
              dark={dark}
              className="px-2 py-0 font-mono text-[10px] leading-5 tabular-nums"
            >
              {logSummary.okCount}/{logSummary.total} OK
              {logSummary.avgLatencyMs !== null ? ` · ${logSummary.avgLatencyMs} ms` : ""}
            </Badge>
          ) : null}
        </div>

        {logs.length === 0 ? (
          <div
            className={`border-t pt-3 text-xs leading-relaxed ${dividerClass} ${mutedTextClass}`}
          >
            {dataSourceMode === "MOCK"
              ? "Đang ở chế độ Mock Thủ Đức — không gửi HTTP /ping ra F-BUS Backend. Gạt sang Live F-BUS và bấm Chạy để quan sát gói tin."
              : "Chưa có gói tin /ping nào được gửi. Bấm Chạy tất cả hoặc Cụm Thủ Đức để bắt đầu bắn telemetry mỗi 2 giây."}
          </div>
        ) : (
          <ul
            className={`min-h-0 flex-1 divide-y overflow-y-auto ${
              dark ? "divide-glass-border" : "divide-whisper-border"
            }`}
          >
            {logs.map((entry) => {
              const tsMs = Date.parse(entry.timestampIso);
              const timeText = Number.isFinite(tsMs) ? formatUtc7Time(tsMs, true) : "--:--:--";
              const isSlow = entry.latencyMs >= 3000;
              const statusVariant = entry.ok
                ? isSlow
                  ? "warning"
                  : "live"
                : entry.httpStatus === null
                  ? "warning"
                  : "critical";

              return (
                <li
                  key={entry.id}
                  className="py-2 pr-1 font-mono text-[11px] tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                      {entry.ok ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0 text-status-live"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      ) : (
                        <AlertTriangle
                          className="h-3.5 w-3.5 shrink-0 text-status-critical"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      )}
                      <span className={`shrink-0 ${subtleTextClass}`}>{timeText}</span>
                      <span className="shrink-0 font-semibold">Xe {entry.vehicleCode}</span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant={statusVariant} dark={dark} className="px-2 py-0 text-[10px]">
                        {entry.httpStatus !== null ? `HTTP ${entry.httpStatus}` : "TIMEOUT"}
                      </Badge>
                      <span
                        className={`w-12 text-right ${
                          isSlow
                            ? dark
                              ? "font-semibold text-[#fbbf24]"
                              : "font-semibold text-[#b45309]"
                            : mutedTextClass
                        }`}
                      >
                        {Math.round(entry.latencyMs)} ms
                      </span>
                    </div>
                  </div>
                  {entry.error ? (
                    <p
                      className={`mt-0.5 truncate pl-5 font-sans text-[11px] ${
                        dark ? "text-[#f87171]" : "text-[#b91c1c]"
                      }`}
                      title={entry.error}
                    >
                      {entry.error}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
