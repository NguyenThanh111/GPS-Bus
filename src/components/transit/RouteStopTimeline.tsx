"use client";

import {
  AlertTriangle,
  ArrowLeft,
  Bus,
  Clock,
  Fuel,
  GraduationCap,
  Layers,
  LocateFixed,
  MapPin,
  Navigation,
  Pause,
  Play,
  TrainFront,
} from "lucide-react";
import { useMemo } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buildRouteKey } from "@/data/thuduc-stops";
import { calculateEtaToStop } from "@/engine/eta";
import { indexPolyline } from "@/engine/polyline";
import { buildFallbackRouteGeometry } from "@/lib/osrm";
import {
  formatDistanceVi,
  formatEtaVi,
  isVehicleCongested,
  isVehicleLowFuel,
  isVehicleOutOfFuel,
} from "@/lib/routePlanner";
import type {
  FleetSnapshotRoute,
  StopKind,
  TripStop,
  VehicleSimState,
} from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

const DEFAULT_TIMELINE_SPEED_KMH = 38.0;

export interface RouteStopTimelineProps {
  route: FleetSnapshotRoute;
  vehicle: VehicleSimState | null;
  geometry?: RouteGeometry | null;
  avgSpeedKmh?: number;
  simulatedEpochMs: number;
  selectedStopLocationId?: string | null;
  followedTripId?: string | null;
  focusedTripId?: string | null;
  dark?: boolean;
  onBack?: () => void;
  onSelectStop?: (stop: TripStop) => void;
  onToggleFollow?: (tripId: string) => void;
  onStartFixedTrip?: (tripId: string) => void;
  onPauseVehicle?: (tripId: string) => void;
  onExitFocusMode?: () => void;
}

function StopKindIcon({ kind }: { kind: StopKind }) {
  switch (kind) {
    case "CAMPUS":
      return (
        <GraduationCap
          className="h-3.5 w-3.5 text-fpt-orange"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    case "METRO_STATION":
      return (
        <TrainFront
          className="h-3.5 w-3.5 text-fpt-orange"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
    default:
      return (
        <MapPin
          className="h-3.5 w-3.5 text-fpt-orange"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      );
  }
}

function getStopKindLabel(kind: StopKind): string {
  switch (kind) {
    case "CAMPUS":
      return "Campus FPTU";
    case "METRO_STATION":
      return "Ga Metro";
    default:
      return "Điểm đón";
  }
}

export function RouteStopTimeline({
  route,
  vehicle,
  geometry,
  avgSpeedKmh,
  simulatedEpochMs,
  selectedStopLocationId = null,
  followedTripId = null,
  focusedTripId = null,
  dark = false,
  onBack,
  onSelectStop,
  onToggleFollow,
  onStartFixedTrip,
  onPauseVehicle,
  onExitFocusMode,
}: RouteStopTimelineProps) {
  const sortedStops = useMemo(() => {
    const ordered = [...route.stops].sort((a, b) => a.stopOrder - b.stopOrder);
    if (geometry && geometry.stopDistancesKm.length === ordered.length) {
      return ordered.map((stop, idx) => ({
        ...stop,
        distanceFromStartKm: geometry.stopDistancesKm[idx],
      }));
    }
    return ordered;
  }, [route.stops, geometry]);

  const indexed = useMemo(() => {
    const resolved =
      geometry && geometry.coordinates.length >= 2
        ? geometry
        : buildFallbackRouteGeometry(buildRouteKey(sortedStops), sortedStops);
    return resolved.coordinates.length >= 2
      ? indexPolyline(resolved.coordinates)
      : null;
  }, [geometry, sortedStops]);

  const totalDistanceKm = useMemo(() => {
    if (vehicle && vehicle.totalDistanceKm > 0) return vehicle.totalDistanceKm;
    if (indexed && indexed.totalDistanceKm > 0) return indexed.totalDistanceKm;
    const last = sortedStops[sortedStops.length - 1];
    return last ? last.distanceFromStartKm : 0;
  }, [vehicle, indexed, sortedStops]);

  const stopEtas = useMemo(() => {
    const map = new Map<number, number | null>();
    if (!vehicle || !indexed) return map;

    const effectiveAvgSpeed =
      typeof avgSpeedKmh === "number" &&
      Number.isFinite(avgSpeedKmh) &&
      avgSpeedKmh > 0
        ? avgSpeedKmh
        : vehicle.speedKmh >= 12
          ? vehicle.speedKmh
          : DEFAULT_TIMELINE_SPEED_KMH;

    for (const stop of sortedStops) {
      const etaSec = calculateEtaToStop({
        indexed,
        stops: sortedStops,
        targetStop: stop,
        progressKm: vehicle.progressKm,
        currentStopOrder: vehicle.currentStopOrder,
        status: vehicle.status,
        remainingDwellSec: vehicle.remainingDwellSec,
        fuelLevelPct: vehicle.fuelLevelPct,
        avgSpeedKmh: effectiveAvgSpeed,
        manualTrafficJam: vehicle.manualTrafficJam,
        simulatedEpochMs,
      });
      map.set(stop.stopOrder, etaSec);
    }
    return map;
  }, [vehicle, indexed, avgSpeedKmh, sortedStops, simulatedEpochMs]);

  const outOfFuel = vehicle ? isVehicleOutOfFuel(vehicle) : false;
  const lowFuel = vehicle ? isVehicleLowFuel(vehicle) : false;
  const congested = vehicle ? isVehicleCongested(vehicle) : false;
  const isFollowing = Boolean(vehicle && followedTripId === vehicle.tripId);
  const isFocused = Boolean(vehicle && focusedTripId === vehicle.tripId);
  const isVehicleRunning = Boolean(
    vehicle && (vehicle.status === "RUNNING" || vehicle.status === "DWELLING"),
  );

  return (
    <div className="flex h-full flex-col">
      {onBack ? (
        <div
          className={`border-b pb-2.5 ${
            dark ? "border-glass-border" : "border-whisper-border"
          }`}
        >
          <Button
            variant="ghost"
            size="sm"
            dark={dark}
            onClick={onBack}
            className="-ml-2 justify-start"
          >
            <ArrowLeft
              className="h-4 w-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Danh sách tuyến
          </Button>
        </div>
      ) : null}

      <div
        className={`border-b py-3 ${
          dark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Badge
              variant="orange"
              dark={dark}
              className="font-mono tabular-nums"
            >
              {route.routeCode}
            </Badge>
            <span
              className={`font-mono text-xs tabular-nums ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              {sortedStops.length} trạm · {formatDistanceVi(totalDistanceKm)}
            </span>
          </div>
          {vehicle && onToggleFollow ? (
            <Button
              variant={isFollowing ? "primary" : "secondary"}
              size="sm"
              dark={dark}
              onClick={() => onToggleFollow(vehicle.tripId)}
            >
              {isFollowing ? (
                <LocateFixed
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Navigation
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              {isFollowing ? "Đang bám" : "Bám xe"}
            </Button>
          ) : null}
        </div>

        <h3 className="mt-1.5 text-sm font-bold leading-snug">
          {route.routeName}
        </h3>

        {vehicle ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <Badge
              variant={
                outOfFuel || congested
                  ? "critical"
                  : vehicle.status === "RUNNING"
                    ? "live"
                    : vehicle.status === "PAUSED" ||
                        vehicle.status === "DWELLING"
                      ? "warning"
                      : "neutral"
              }
              dark={dark}
              className="font-mono tabular-nums"
            >
              <Bus className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
              <span className="max-w-28 truncate">{vehicle.vehicleCode}</span>
            </Badge>

            <span
              className={`font-mono text-xs tabular-nums ${
                dark ? "text-slate-300" : "text-muted-slate"
              }`}
            >
              {vehicle.speedKmh.toFixed(1)} km/h
            </span>

            <span
              className={`font-mono text-xs tabular-nums ${
                outOfFuel || lowFuel
                  ? "font-semibold text-status-critical"
                  : dark
                    ? "text-slate-300"
                    : "text-muted-slate"
              }`}
            >
              <Fuel
                className="mr-0.5 inline h-3 w-3 align-[-2px]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              {outOfFuel
                ? "Hết xăng (0%)"
                : `${vehicle.fuelLevelPct.toFixed(1)}%`}
            </span>

            {congested ? (
              <Badge variant="critical" dark={dark}>
                <AlertTriangle
                  className="h-3 w-3"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                Kẹt xe
              </Badge>
            ) : null}
          </div>
        ) : (
          <p
            className={`mt-2 text-xs ${
              dark ? "text-slate-400" : "text-caption-slate"
            }`}
          >
            Chưa có xe đang vận hành trên tuyến này.
          </p>
        )}

        {vehicle && onStartFixedTrip ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {isFocused && isVehicleRunning && onPauseVehicle ? (
              <Button
                variant="secondary"
                size="sm"
                dark={dark}
                onClick={() => onPauseVehicle(vehicle.tripId)}
                className="flex-1"
              >
                <Pause
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Tạm dừng</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                dark={dark}
                disabled={outOfFuel}
                onClick={() => onStartFixedTrip(vehicle.tripId)}
                className="flex-1"
              >
                <Play
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span>
                  {isFocused && vehicle.status === "PAUSED"
                    ? "Tiếp tục hành trình"
                    : "Bắt đầu hành trình"}
                </span>
              </Button>
            )}

            {isFocused && onExitFocusMode ? (
              <Button
                variant="ghost"
                size="sm"
                dark={dark}
                onClick={onExitFocusMode}
                title="Hiện lại tất cả các tuyến và xe trên bản đồ"
                className={`border ${dark ? "border-glass-border" : "border-whisper-border"}`}
              >
                <Layers
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Tất cả</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <ol className="flex-1 overflow-y-auto py-3">
        {sortedStops.map((stop, index) => {
          const isLast = index === sortedStops.length - 1;
          const nextStop = !isLast ? sortedStops[index + 1] : null;
          const isSelectedStop = selectedStopLocationId === stop.locationId;
          const isActiveVehicle =
            vehicle !== null &&
            vehicle.status !== "IDLE" &&
            vehicle.status !== "COMPLETED";

          const isPassed =
            vehicle !== null &&
            (vehicle.status === "COMPLETED" ||
              (isActiveVehicle && stop.stopOrder < vehicle.currentStopOrder));

          const isDwellingHere =
            isActiveVehicle &&
            vehicle.status === "DWELLING" &&
            stop.stopOrder === vehicle.currentStopOrder;

          const isNextTargetStop =
            isActiveVehicle &&
            vehicle.status !== "DWELLING" &&
            stop.stopOrder === vehicle.currentStopOrder;

          // Highlight the connector line right before the vehicle's current target stop
          const isBusInNextSegment =
            isActiveVehicle &&
            vehicle.status !== "DWELLING" &&
            nextStop !== null &&
            nextStop.stopOrder === vehicle.currentStopOrder;

          const etaSec = stopEtas.get(stop.stopOrder) ?? null;
          const remainingKm =
            vehicle &&
            isActiveVehicle &&
            stop.stopOrder >= vehicle.currentStopOrder
              ? Math.max(0, stop.distanceFromStartKm - vehicle.progressKm)
              : null;

          return (
            <li
              key={`${stop.locationId}-${stop.stopOrder}`}
              className="relative flex gap-3"
            >
              <div className="flex w-7 shrink-0 flex-col items-center">
                <span
                  className={`z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 font-mono text-xs font-bold tabular-nums transition-colors ${
                    isDwellingHere || isNextTargetStop || isSelectedStop
                      ? "border-fpt-orange bg-fpt-orange text-white"
                      : isPassed
                        ? dark
                          ? "border-slate-600 bg-slate-800 text-slate-400"
                          : "border-slate-300 bg-slate-100 text-slate-500"
                        : dark
                          ? "border-slate-500 bg-fpt-navy text-slate-100"
                          : "border-fpt-navy/35 bg-surface text-fpt-navy"
                  }`}
                >
                  {stop.stopOrder}
                </span>

                {!isLast ? (
                  <span
                    aria-hidden="true"
                    className={`my-0.5 w-0.5 flex-1 min-h-8 ${
                      isBusInNextSegment
                        ? "bg-fpt-orange"
                        : isPassed
                          ? dark
                            ? "bg-slate-700"
                            : "bg-slate-200"
                          : dark
                            ? "bg-slate-600"
                            : "bg-slate-300"
                    }`}
                  />
                ) : null}
              </div>

              <div className="min-w-0 flex-1 pb-3">
                <button
                  type="button"
                  onClick={() => onSelectStop?.(stop)}
                  className={`flex min-h-[44px] w-full cursor-pointer items-start justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
                    isSelectedStop
                      ? "border-fpt-orange bg-fpt-orange-tint"
                      : dark
                        ? "border-transparent hover:border-glass-border hover:bg-slate-800/70"
                        : "border-transparent hover:border-whisper-border hover:bg-slate-100/80"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <StopKindIcon kind={stop.kind} />
                      <span
                        className={`truncate text-sm font-semibold leading-5 ${
                          isPassed
                            ? dark
                              ? "text-slate-400"
                              : "text-caption-slate"
                            : ""
                        }`}
                      >
                        {stop.name}
                      </span>
                    </div>

                    <div
                      className={`mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] ${
                        dark ? "text-slate-400" : "text-caption-slate"
                      }`}
                    >
                      <span>{getStopKindLabel(stop.kind)}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {formatDistanceVi(stop.distanceFromStartKm)}
                      </span>
                      {remainingKm !== null && !isDwellingHere ? (
                        <>
                          <span>·</span>
                          <span className="font-mono tabular-nums">
                            Cách {formatDistanceVi(remainingKm)}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    {isDwellingHere ? (
                      <Badge
                        variant="warning"
                        dark={dark}
                        className="font-mono tabular-nums"
                      >
                        <Clock
                          className="h-3 w-3"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        {vehicle && vehicle.remainingDwellSec > 0
                          ? `Dừng ${Math.ceil(vehicle.remainingDwellSec)}s`
                          : "Đang dừng"}
                      </Badge>
                    ) : etaSec !== null ? (
                      <span
                        className={`font-mono text-xs font-bold tabular-nums ${
                          congested ? "text-status-critical" : "text-fpt-orange"
                        }`}
                      >
                        {formatEtaVi(etaSec)}
                      </span>
                    ) : isPassed ? (
                      <span
                        className={`text-[11px] ${
                          dark ? "text-slate-500" : "text-caption-slate"
                        }`}
                      >
                        Đã qua
                      </span>
                    ) : null}
                  </div>
                </button>

                {isBusInNextSegment && vehicle ? (
                  <div
                    className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                      outOfFuel
                        ? "bg-[#dc2626]/12 text-status-critical"
                        : vehicle.status === "PAUSED"
                          ? "bg-[#d97706]/12 text-status-warning"
                          : "bg-fpt-orange-tint text-fpt-orange"
                    }`}
                  >
                    {outOfFuel ? (
                      <Fuel
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : (
                      <Bus
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    )}
                    <span className="font-mono tabular-nums">
                      {outOfFuel
                        ? `Xe ${vehicle.vehicleCode} hết xăng (0%) trước trạm #${nextStop?.stopOrder}`
                        : vehicle.status === "PAUSED"
                          ? `Xe ${vehicle.vehicleCode} đang tạm dừng trước trạm #${nextStop?.stopOrder}`
                          : `Xe ${vehicle.vehicleCode} đang chạy tới trạm #${nextStop?.stopOrder}`}
                    </span>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
