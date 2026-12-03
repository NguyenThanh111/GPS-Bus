"use client";

import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  Clock,
  ExternalLink,
  Route as RouteIcon,
} from "lucide-react";
import { useMemo } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { getRushHourLabelVi, getRushHourPeriod } from "@/engine/rushHour";
import {
  buildFbusTripsUrl,
  collectPlannerStops,
  formatDistanceVi,
  formatEtaVi,
  normalizePlannerStopId,
  planDirectRoutes,
  type RoutePlannerRouteInput,
} from "@/lib/routePlanner";
import type { RouteGeometry } from "@/types/transit";

export interface RoutePlannerTabProps {
  routes: readonly RoutePlannerRouteInput[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  simulatedEpochMs: number;
  originLocationId: string;
  destinationLocationId: string;
  onOriginChange: (locationId: string) => void;
  onDestinationChange: (locationId: string) => void;
  onSwapStops: () => void;
  onSelectRoute?: (tripId: string) => void;
  fbusWebUrl?: string | null;
  dark?: boolean;
}

export function RoutePlannerTab({
  routes,
  routeGeometries,
  simulatedEpochMs,
  originLocationId,
  destinationLocationId,
  onOriginChange,
  onDestinationChange,
  onSwapStops,
  onSelectRoute,
  fbusWebUrl,
  dark = false,
}: RoutePlannerTabProps) {
  const selectableStops = useMemo(() => collectPlannerStops(routes), [routes]);
  const normalizedOrigin = useMemo(
    () => normalizePlannerStopId(originLocationId),
    [originLocationId],
  );
  const normalizedDestination = useMemo(
    () => normalizePlannerStopId(destinationLocationId),
    [destinationLocationId],
  );

  const rushHourPeriod = useMemo(
    () => getRushHourPeriod(simulatedEpochMs),
    [simulatedEpochMs],
  );
  const rushHourActive = rushHourPeriod !== "NONE";

  const planResult = useMemo(
    () =>
      planDirectRoutes({
        originLocationId: normalizedOrigin,
        destinationLocationId: normalizedDestination,
        routes,
        routeGeometries,
        simulatedEpochMs,
      }),
    [normalizedOrigin, normalizedDestination, routes, routeGeometries, simulatedEpochMs],
  );

  const tripsBookingUrl = useMemo(
    () => buildFbusTripsUrl(fbusWebUrl ?? process.env.NEXT_PUBLIC_FBUS_WEB_URL),
    [fbusWebUrl],
  );

  const selectClassName = `min-h-[44px] w-full rounded-xl border px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
    dark
      ? "border-glass-border bg-fpt-navy text-slate-50 [color-scheme:dark]"
      : "border-whisper-border bg-surface text-fpt-navy [color-scheme:light]"
  }`;
  const optionClassName = dark ? "bg-fpt-navy text-slate-50" : "bg-surface text-fpt-navy";

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-3 pb-3">
        <div>
          <label
            htmlFor="gps-bus-planner-origin"
            className={`mb-1 block text-xs font-semibold ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
          >
            Trạm đi
          </label>
          <select
            id="gps-bus-planner-origin"
            value={normalizedOrigin}
            onChange={(event) => onOriginChange(event.target.value)}
            className={selectClassName}
          >
            <option value="" className={optionClassName}>
              Chọn trạm xuất phát
            </option>
            {selectableStops.map((stop) => (
              <option
                key={stop.locationId}
                value={stop.locationId}
                disabled={
                  normalizedDestination !== "" &&
                  stop.locationId === normalizedDestination &&
                  stop.locationId !== normalizedOrigin
                }
                className={optionClassName}
              >
                {stop.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-end">
          <Button
            variant="secondary"
            size="sm"
            dark={dark}
            onClick={onSwapStops}
            disabled={!normalizedOrigin && !normalizedDestination}
          >
            <ArrowUpDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            Đảo chiều
          </Button>
        </div>

        <div>
          <label
            htmlFor="gps-bus-planner-destination"
            className={`mb-1 block text-xs font-semibold ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
          >
            Trạm đến
          </label>
          <select
            id="gps-bus-planner-destination"
            value={normalizedDestination}
            onChange={(event) => onDestinationChange(event.target.value)}
            className={selectClassName}
          >
            <option value="" className={optionClassName}>
              Chọn trạm cần đến
            </option>
            {selectableStops.map((stop) => (
              <option
                key={stop.locationId}
                value={stop.locationId}
                disabled={
                  normalizedOrigin !== "" &&
                  stop.locationId === normalizedOrigin &&
                  stop.locationId !== normalizedDestination
                }
                className={optionClassName}
              >
                {stop.name}
              </option>
            ))}
          </select>
        </div>

        {planResult.status === "SAME_STOP" ? (
          <p
            role="alert"
            className="rounded-xl border border-[#dc2626]/25 bg-[#dc2626]/10 px-3 py-2 text-xs font-medium text-status-critical"
          >
            Trạm đi và trạm đến không được trùng nhau. Vui lòng chọn hai trạm khác nhau.
          </p>
        ) : null}

        {rushHourActive ? (
          <div
            className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs leading-relaxed ${
              dark
                ? "border-[#dc2626]/35 bg-[#dc2626]/15 text-red-200"
                : "border-[#dc2626]/25 bg-[#dc2626]/10 text-[#991b1b]"
            }`}
          >
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-critical"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">
                Cảnh báo {getRushHourLabelVi(rushHourPeriod)} tại TP. Thủ Đức
              </p>
              <p className="mt-0.5 opacity-90">
                Các tuyến qua điểm nóng ùn tắc đã được cộng thêm thời gian kẹt xe dự kiến.
              </p>
            </div>
          </div>
        ) : null}
      </div>

      <div
        className={`flex-1 overflow-y-auto border-t pt-3 ${
          dark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        {planResult.status === "INCOMPLETE" ? (
          <div
            className={`rounded-xl border p-4 text-xs leading-relaxed ${
              dark
                ? "border-glass-border bg-slate-800/45 text-slate-300"
                : "border-whisper-border bg-canvas text-muted-slate"
            }`}
          >
            <p className="font-semibold">Chọn trạm đi và trạm đến để tra lộ trình</p>
            <p className="mt-1">
              Bạn cũng có thể bấm trực tiếp vào bất kỳ trạm dừng nào trên bản đồ và chọn{" "}
              <span className="font-semibold">Đi từ đây</span> hoặc{" "}
              <span className="font-semibold">Đến đây</span>.
            </p>
          </div>
        ) : planResult.status === "SAME_STOP" ? null : planResult.status === "NO_MATCH" ? (
          <div
            className={`rounded-xl border p-4 text-xs leading-relaxed ${
              dark
                ? "border-glass-border bg-slate-800/45 text-slate-300"
                : "border-whisper-border bg-canvas text-muted-slate"
            }`}
          >
            <p className="text-sm font-semibold">
              Chưa có tuyến trực tiếp cho cặp trạm này
            </p>
            <p className="mt-1">
              Hiện không có tuyến xe buýt nào đi thẳng theo chiều đã chọn. Bạn có thể đảo chiều
              trạm hoặc chọn trung chuyển tại Ga Metro / FPTU Campus.
            </p>
            <div className="mt-3">
              <Button variant="secondary" size="sm" dark={dark} onClick={onSwapStops}>
                <ArrowUpDown className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                Thử đảo chiều đi và đến
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className={dark ? "text-slate-300" : "text-muted-slate"}>
                Tuyến đi thẳng phù hợp
              </span>
              <span className="font-mono font-semibold tabular-nums text-fpt-orange">
                {planResult.matches.length} tuyến
              </span>
            </div>

            <ul
              className={`divide-y ${
                dark ? "divide-glass-border" : "divide-whisper-border"
              }`}
            >
              {planResult.matches.map((match) => (
                <li key={`${match.tripId}-${match.fromStopOrder}-${match.toStopOrder}`} className="py-3 first:pt-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant="orange"
                          dark={dark}
                          className="font-mono tabular-nums"
                        >
                          {match.routeCode}
                        </Badge>
                        {match.hasRushHourDelay ? (
                          <Badge variant="critical" dark={dark}>
                            <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                            Ảnh hưởng cao điểm
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-1 text-sm font-semibold leading-5">
                        {match.routeName}
                      </p>
                    </div>

                    <div className="shrink-0 text-right">
                      <div
                        className={`font-mono text-sm font-bold tabular-nums ${
                          match.hasRushHourDelay ? "text-status-critical" : "text-fpt-orange"
                        }`}
                      >
                        {formatEtaVi(match.estimatedDurationSec)}
                      </div>
                      <div
                        className={`font-mono text-[11px] tabular-nums ${
                          dark ? "text-slate-400" : "text-caption-slate"
                        }`}
                      >
                        {formatDistanceVi(match.distanceKm)}
                      </div>
                    </div>
                  </div>

                  <div
                    className={`mt-2 flex flex-wrap items-center gap-1.5 text-xs ${
                      dark ? "text-slate-300" : "text-muted-slate"
                    }`}
                  >
                    <span className="truncate font-medium">{match.fromStopName}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate font-medium">{match.toStopName}</span>
                  </div>

                  <div
                    className={`mt-1 flex items-center gap-2 text-[11px] ${
                      dark ? "text-slate-400" : "text-caption-slate"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                      <RouteIcon className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      Trạm #{match.fromStopOrder} → #{match.toStopOrder}
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                      <Clock className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      {match.intermediateStopCount === 0
                        ? "Đi thẳng không dừng giữa chặng"
                        : `${match.intermediateStopCount} trạm trung gian`}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {onSelectRoute ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        dark={dark}
                        onClick={() => onSelectRoute(match.tripId)}
                      >
                        Xem trên bản đồ
                      </Button>
                    ) : null}

                    <a
                      href={tripsBookingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-fpt-orange bg-fpt-orange px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-fpt-orange-hover active:translate-y-[1px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange"
                    >
                      <span>Đặt chỗ trên F-BUS</span>
                      <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
