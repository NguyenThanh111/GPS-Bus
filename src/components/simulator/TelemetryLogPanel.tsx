"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import type { PingSchedulerStatus } from "@/engine/pingScheduler";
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
  dark = true,
  onModeChange,
  onUpdateCredentials,
  onRefreshLiveTrips,
  onResumeFromAuthBreaker,
}: TelemetryLogPanelProps) {
  const [draftBaseUrl, setDraftBaseUrl] = useState(fbusBaseUrl);
  const [draftKey, setDraftKey] = useState(telemetryKey);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    setDraftBaseUrl(fbusBaseUrl);
  }, [fbusBaseUrl]);

  useEffect(() => {
    setDraftKey(telemetryKey);
  }, [telemetryKey]);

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

  const inputClassName = `min-h-[44px] w-full rounded-xl border px-3 py-2 font-mono text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
    dark
      ? "border-glass-border bg-slate-900/75 text-slate-50 placeholder:text-slate-400"
      : "border-whisper-border bg-surface text-fpt-navy placeholder:text-caption-slate"
  }`;

  return (
    <div className="space-y-4 py-1">
      {/* Hot Mock <-> Live mode switch */}
      <div>
        <p
          className={`mb-1.5 text-xs font-semibold ${
            dark ? "text-slate-300" : "text-muted-slate"
          }`}
        >
          Chế độ nguồn dữ liệu (gạt nóng)
        </p>
        <div
          role="group"
          aria-label="Chuyển đổi chế độ Mock và Live"
          className={`grid grid-cols-2 gap-1.5 rounded-xl border p-1 ${
            dark
              ? "border-glass-border bg-slate-900/65"
              : "border-whisper-border bg-canvas"
          }`}
        >
          <button
            type="button"
            aria-pressed={dataSourceMode === "MOCK"}
            onClick={() => onModeChange("MOCK")}
            className={`min-h-[44px] cursor-pointer rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
              dataSourceMode === "MOCK"
                ? "bg-fpt-orange text-white"
                : dark
                  ? "text-slate-300 hover:bg-slate-800/70"
                  : "text-muted-slate hover:bg-surface"
            }`}
          >
            Mock Thủ Đức
          </button>
          <button
            type="button"
            aria-pressed={dataSourceMode === "LIVE"}
            onClick={() => onModeChange("LIVE")}
            className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fpt-orange ${
              dataSourceMode === "LIVE"
                ? "bg-status-live text-white"
                : dark
                  ? "text-slate-300 hover:bg-slate-800/70"
                  : "text-muted-slate hover:bg-surface"
            }`}
          >
            <Radio className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>Live F-BUS</span>
          </button>
        </div>
      </div>

      {/* 5x 401/403 Auth circuit breaker banner */}
      {schedulerStatus.pausedByAuthBreaker ? (
        <div
          role="alert"
          className="rounded-xl border border-[#dc2626]/40 bg-[#dc2626]/15 p-3 text-xs"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert
              className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p
                className={`font-semibold ${
                  dark ? "text-[#fca5a5]" : "text-status-critical"
                }`}
              >
                Tạm dừng bắn Telemetry sau 5 lỗi xác thực (401/403)
              </p>
              <p
                className={`mt-1 leading-relaxed ${
                  dark ? "text-red-200/90" : "text-[#991b1b]"
                }`}
              >
                Kiểm tra lại khóa <span className="font-mono">X-Telemetry-Key</span> bên
                dưới rồi bấm áp dụng hoặc tiếp tục để khôi phục luồng ping 2 giây.
              </p>
              <div className="mt-2.5">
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

      {/* Inline active-trips sync error banner when operator is on Telemetry tab */}
      {dataSourceMode === "LIVE" && liveError && !schedulerStatus.pausedByAuthBreaker ? (
        <div
          role="alert"
          className="rounded-xl border border-[#dc2626]/35 bg-[#dc2626]/12 p-3 text-xs leading-relaxed"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className={`font-semibold ${dark ? "text-[#fca5a5]" : "text-status-critical"}`}>
                Lỗi đồng bộ active-trips từ F-BUS
              </p>
              <p className={`mt-1 ${dark ? "text-slate-200" : "text-[#991b1b]"}`}>
                {liveError}
              </p>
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

      {/* Runtime Base URL & X-Telemetry-Key override form */}
      <form
        onSubmit={handleSubmitCredentials}
        className={`space-y-3 border-t pt-3 ${
          dark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        <div>
          <label
            htmlFor="gps-bus-fbus-base-url"
            className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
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
          <p
            className={`mt-1 text-[11px] ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            Để trống sẽ dùng <span className="font-mono">FBUS_API_BASE_URL</span> mặc định
            trên server.
          </p>
        </div>

        <div>
          <label
            htmlFor="gps-bus-telemetry-key"
            className={`mb-1 flex items-center gap-1.5 text-xs font-semibold ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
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

        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" dark={dark} type="submit" className="flex-1">
            Áp dụng cấu hình
          </Button>
          <Button
            variant="secondary"
            size="sm"
            dark={dark}
            disabled={dataSourceMode !== "LIVE" || isLoadingLive}
            onClick={() => void onRefreshLiveTrips()}
            className="flex-1"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            {isLoadingLive ? "Đang tải..." : "Làm mới chuyến"}
          </Button>
        </div>

        {fetchedTimeLabel ? (
          <p
            className={`font-mono text-[11px] tabular-nums ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            Đồng bộ active-trips gần nhất: {fetchedTimeLabel} UTC+7 (tự động mỗi 60s)
          </p>
        ) : null}
      </form>

      {/* 20-entry real-time ping log */}
      <div
        className={`border-t pt-3 ${
          dark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        <div className="mb-2 flex items-center justify-between gap-2 text-xs">
          <span className="font-semibold">Nhật ký /ping thời gian thực</span>
          <span
            className={`font-mono text-[11px] tabular-nums ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            {logs.length}/20 gói tin
          </span>
        </div>

        {logs.length === 0 ? (
          <div
            className={`rounded-xl border p-3 text-xs leading-relaxed ${
              dark
                ? "border-glass-border bg-slate-900/50 text-slate-300"
                : "border-whisper-border bg-canvas text-muted-slate"
            }`}
          >
            {dataSourceMode === "MOCK"
              ? "Đang ở chế độ Mock Thủ Đức — không gửi HTTP /ping ra F-BUS Backend. Gạt sang Live F-BUS và bấm Chạy để quan sát gói tin."
              : "Chưa có gói tin /ping nào được gửi. Bấm Chạy tất cả hoặc Chạy cụm Thủ Đức để bắt đầu bắn telemetry mỗi 2 giây."}
          </div>
        ) : (
          <ul
            className={`max-h-56 divide-y overflow-y-auto ${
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
                  className="flex items-center justify-between gap-2 py-2 font-mono text-[11px] tabular-nums"
                >
                  <div className="flex min-w-0 items-center gap-2">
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
                    <span className={dark ? "text-slate-400" : "text-caption-slate"}>
                      {timeText}
                    </span>
                    <span className="truncate font-semibold">Xe {entry.vehicleCode}</span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {entry.error ? (
                      <span
                        className="max-w-28 truncate font-sans text-[11px] text-status-critical"
                        title={entry.error}
                      >
                        {entry.error}
                      </span>
                    ) : null}
                    <Badge variant={statusVariant} dark={dark} className="px-2 py-0 text-[10px]">
                      {entry.httpStatus !== null ? `HTTP ${entry.httpStatus}` : "TIMEOUT"}
                    </Badge>
                    <span
                      className={`w-14 text-right ${
                        isSlow
                          ? "font-semibold text-status-warning"
                          : dark
                            ? "text-slate-300"
                            : "text-muted-slate"
                      }`}
                    >
                      {Math.round(entry.latencyMs)} ms
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
