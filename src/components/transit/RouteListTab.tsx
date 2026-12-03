"use client";

import { AlertTriangle, Bus, ChevronRight, Fuel, MapPin, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { RouteStopTimeline } from "@/components/transit/RouteStopTimeline";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { RouteListSkeleton } from "@/components/ui/Skeleton";
import { buildRouteKey } from "@/data/thuduc-stops";
import {
  filterRoutes,
  isThuDucRoute,
  isVehicleCongested,
  isVehicleOutOfFuel,
  type RouteRegionFilter,
} from "@/lib/routePlanner";
import type {
  FleetSnapshotRoute,
  TripStop,
  VehicleSimState,
} from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export interface RouteListTabProps {
  routes: readonly FleetSnapshotRoute[];
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  tripAvgSpeedKmhById?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  simulatedEpochMs: number;
  selectedTripId: string | null;
  selectedStopLocationId?: string | null;
  followedTripId?: string | null;
  focusedTripId?: string | null;
  isLoading?: boolean;
  dark?: boolean;
  onSelectRoute: (tripId: string | null) => void;
  onSelectStop?: (stop: TripStop) => void;
  onToggleFollow?: (tripId: string) => void;
  onStartFixedTrip?: (tripId: string) => void;
  onPauseVehicle?: (tripId: string) => void;
  onExitFocusMode?: () => void;
}

function getGeometry(
  geometries: RouteListTabProps["routeGeometries"],
  tripId: string,
  routeKey: string,
): RouteGeometry | null {
  if (!geometries) return null;
  if (geometries instanceof Map) {
    return geometries.get(tripId) ?? geometries.get(routeKey) ?? null;
  }
  const rec = geometries as Readonly<Record<string, RouteGeometry>>;
  return rec[tripId] ?? rec[routeKey] ?? null;
}

function getAvgSpeed(
  byId: RouteListTabProps["tripAvgSpeedKmhById"],
  tripId: string,
): number | undefined {
  if (!byId) return undefined;
  return byId instanceof Map
    ? byId.get(tripId)
    : (byId as Readonly<Record<string, number>>)[tripId];
}

export function RouteListTab({
  routes,
  vehicles,
  routeGeometries,
  tripAvgSpeedKmhById,
  simulatedEpochMs,
  selectedTripId,
  selectedStopLocationId = null,
  followedTripId = null,
  focusedTripId = null,
  isLoading = false,
  dark = false,
  onSelectRoute,
  onSelectStop,
  onToggleFollow,
  onStartFixedTrip,
  onPauseVehicle,
  onExitFocusMode,
}: RouteListTabProps) {
  const [query, setQuery] = useState("");
  const [region, setRegion] = useState<RouteRegionFilter>("ALL");

  const vehicleByTripId = useMemo(() => {
    const map = new Map<string, VehicleSimState>();
    for (const vehicle of vehicles) {
      map.set(vehicle.tripId, vehicle);
    }
    return map;
  }, [vehicles]);

  const selectedRoute = useMemo(
    () =>
      selectedTripId
        ? routes.find((route) => route.tripId === selectedTripId) ?? null
        : null,
    [routes, selectedTripId],
  );

  const thuDucCount = useMemo(
    () => routes.filter((route) => isThuDucRoute(route)).length,
    [routes],
  );

  const filteredRoutes = useMemo(
    () => filterRoutes(routes, { query, region }),
    [routes, query, region],
  );

  if (selectedRoute) {
    const routeKey = buildRouteKey(selectedRoute.stops);
    return (
      <RouteStopTimeline
        route={selectedRoute}
        vehicle={vehicleByTripId.get(selectedRoute.tripId) ?? null}
        geometry={getGeometry(routeGeometries, selectedRoute.tripId, routeKey)}
        avgSpeedKmh={getAvgSpeed(tripAvgSpeedKmhById, selectedRoute.tripId)}
        simulatedEpochMs={simulatedEpochMs}
        selectedStopLocationId={selectedStopLocationId}
        followedTripId={followedTripId}
        focusedTripId={focusedTripId}
        dark={dark}
        onBack={() => onSelectRoute(null)}
        onSelectStop={onSelectStop}
        onToggleFollow={onToggleFollow}
        onStartFixedTrip={onStartFixedTrip}
        onPauseVehicle={onPauseVehicle}
        onExitFocusMode={onExitFocusMode}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2.5 pb-3">
        <div>
          <label
            htmlFor="gps-bus-route-search"
            className={`mb-1 block text-xs font-semibold ${
              dark ? "text-slate-300" : "text-muted-slate"
            }`}
          >
            Tìm theo mã tuyến, tên tuyến hoặc trạm dừng
          </label>
          <div className="relative flex items-center">
            <Search
              className={`pointer-events-none absolute left-3 h-4 w-4 ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              id="gps-bus-route-search"
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Ví dụ: TD-01, Metro Suối Tiên, Vinhomes..."
              className={`min-h-[44px] w-full rounded-xl border py-2 pl-9 pr-11 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
                dark
                  ? "border-glass-border bg-slate-900/70 text-slate-50 placeholder:text-slate-400"
                  : "border-whisper-border bg-surface text-fpt-navy placeholder:text-caption-slate"
              }`}
            />
            {query ? (
              <button
                type="button"
                aria-label="Xóa từ khóa tìm kiếm"
                onClick={() => setQuery("")}
                className={`absolute right-0.5 flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
                  dark
                    ? "text-slate-400 hover:text-slate-100"
                    : "text-caption-slate hover:text-fpt-navy"
                }`}
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2" role="group" aria-label="Lọc khu vực tuyến">
          <button
            type="button"
            aria-pressed={region === "ALL"}
            onClick={() => setRegion("ALL")}
            className={`inline-flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
              region === "ALL"
                ? "border-fpt-orange bg-fpt-orange text-white"
                : dark
                  ? "border-glass-border bg-slate-800/60 text-slate-200 hover:bg-slate-800"
                  : "border-whisper-border bg-surface text-fpt-navy hover:bg-slate-100"
            }`}
          >
            <span>Tất cả</span>
            <span className="font-mono tabular-nums opacity-85">({routes.length})</span>
          </button>

          <button
            type="button"
            aria-pressed={region === "THU_DUC"}
            onClick={() => setRegion("THU_DUC")}
            className={`inline-flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fpt-orange ${
              region === "THU_DUC"
                ? "border-fpt-orange bg-fpt-orange text-white"
                : dark
                  ? "border-glass-border bg-slate-800/60 text-slate-200 hover:bg-slate-800"
                  : "border-whisper-border bg-surface text-fpt-navy hover:bg-slate-100"
            }`}
          >
            <span>Thủ Đức</span>
            <span className="font-mono tabular-nums opacity-85">({thuDucCount})</span>
          </button>
        </div>
      </div>

      <div
        className={`flex-1 overflow-y-auto border-t ${
          dark ? "border-glass-border" : "border-whisper-border"
        }`}
      >
        {isLoading ? (
          <RouteListSkeleton rows={4} dark={dark} />
        ) : filteredRoutes.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm font-semibold">Không tìm thấy tuyến phù hợp</p>
            <p
              className={`mx-auto mt-1 max-w-[36ch] text-xs leading-relaxed ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              Thử đổi từ khóa tên trạm hoặc chuyển bộ lọc sang Tất cả để xem toàn mạng lưới F-BUS.
            </p>
            {(query || region !== "ALL") ? (
              <div className="mt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  dark={dark}
                  onClick={() => {
                    setQuery("");
                    setRegion("ALL");
                  }}
                >
                  Xóa bộ lọc
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <ul
            className={`divide-y ${
              dark ? "divide-glass-border" : "divide-whisper-border"
            }`}
          >
            {filteredRoutes.map((route) => {
              const vehicle = vehicleByTripId.get(route.tripId) ?? null;
              const firstStop = route.stops[0];
              const lastStop = route.stops[route.stops.length - 1];
              const outOfFuel = vehicle ? isVehicleOutOfFuel(vehicle) : false;
              const congested = vehicle ? isVehicleCongested(vehicle) : false;

              return (
                <li key={route.tripId}>
                  <button
                    type="button"
                    onClick={() => onSelectRoute(route.tripId)}
                    className={`group flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2.5 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
                      dark ? "hover:bg-slate-800/55" : "hover:bg-slate-100/75"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant="orange"
                          dark={dark}
                          className="font-mono tabular-nums"
                        >
                          {route.routeCode}
                        </Badge>

                        {vehicle ? (
                          outOfFuel ? (
                            <Badge variant="critical" dark={dark}>
                              <Fuel className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                              Hết xăng (0%)
                            </Badge>
                          ) : congested ? (
                            <Badge variant="critical" dark={dark} className="font-mono tabular-nums">
                              <AlertTriangle className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                              {vehicle.speedKmh.toFixed(1)} km/h
                            </Badge>
                          ) : vehicle.status === "RUNNING" ? (
                            <Badge variant="live" dark={dark} className="font-mono tabular-nums">
                              <Bus className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                              <span className="max-w-20 truncate">{vehicle.vehicleCode}</span>
                              <span>· {vehicle.speedKmh.toFixed(1)} km/h</span>
                            </Badge>
                          ) : vehicle.status === "DWELLING" ? (
                            <Badge variant="warning" dark={dark}>
                              Dừng trạm
                            </Badge>
                          ) : vehicle.status === "PAUSED" ? (
                            <Badge variant="warning" dark={dark}>
                              Tạm dừng
                            </Badge>
                          ) : (
                            <Badge variant="neutral" dark={dark}>
                              Chờ xuất bến
                            </Badge>
                          )
                        ) : null}
                      </div>

                      <p className="mt-1.5 truncate text-sm font-semibold leading-5">
                        {route.routeName}
                      </p>

                      {firstStop && lastStop ? (
                        <p
                          className={`mt-1 flex items-center gap-1 text-xs ${
                            dark ? "text-slate-400" : "text-caption-slate"
                          }`}
                        >
                          <MapPin
                            className="h-3.5 w-3.5 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {firstStop.name} → {lastStop.name}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums">
                            ({route.stops.length})
                          </span>
                        </p>
                      ) : null}
                    </div>

                    <ChevronRight
                      className={`h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5 ${
                        dark ? "text-slate-400" : "text-caption-slate"
                      }`}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
