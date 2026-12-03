"use client";

import {
  Compass,
  PanelLeftClose,
  PanelLeftOpen,
  Route as RouteIcon,
} from "lucide-react";
import { useState } from "react";
import type { MapTheme } from "@/components/map/MapCanvas";
import { RouteListTab } from "@/components/transit/RouteListTab";
import { RoutePlannerTab } from "@/components/transit/RoutePlannerTab";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import type { RoutePlannerRouteInput } from "@/lib/routePlanner";
import type {
  FleetSnapshotRoute,
  TripStop,
  VehicleSimState,
} from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export type TransitSidebarTab = "routes" | "planner";

export interface TransitSidebarProps {
  routes: readonly FleetSnapshotRoute[];
  /** Optional expanded route list for planner (e.g. active routes + outbound reverse routes). */
  plannerRoutes?: readonly RoutePlannerRouteInput[];
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry> | Readonly<Record<string, RouteGeometry>>;
  tripAvgSpeedKmhById?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  simulatedEpochMs: number;
  selectedTripId: string | null;
  selectedStopLocationId?: string | null;
  followedTripId?: string | null;
  focusedTripId?: string | null;
  isLoading?: boolean;
  theme?: MapTheme;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  activeTab?: TransitSidebarTab;
  onTabChange?: (tab: TransitSidebarTab) => void;
  originLocationId?: string;
  destinationLocationId?: string;
  onOriginChange?: (locationId: string) => void;
  onDestinationChange?: (locationId: string) => void;
  onSelectRoute: (tripId: string | null) => void;
  onSelectStop?: (stop: TripStop) => void;
  onToggleFollow?: (tripId: string) => void;
  onStartFixedTrip?: (tripId: string) => void;
  onPauseVehicle?: (tripId: string) => void;
  onExitFocusMode?: () => void;
  fbusWebUrl?: string | null;
}

export function TransitSidebar({
  routes,
  plannerRoutes,
  vehicles,
  routeGeometries,
  tripAvgSpeedKmhById,
  simulatedEpochMs,
  selectedTripId,
  selectedStopLocationId = null,
  followedTripId = null,
  focusedTripId = null,
  isLoading = false,
  theme = "light",
  isOpen,
  onOpenChange,
  activeTab,
  onTabChange,
  originLocationId,
  destinationLocationId,
  onOriginChange,
  onDestinationChange,
  onSelectRoute,
  onSelectStop,
  onToggleFollow,
  onStartFixedTrip,
  onPauseVehicle,
  onExitFocusMode,
  fbusWebUrl,
}: TransitSidebarProps) {
  const dark = theme === "dark";

  const [internalOpen, setInternalOpen] = useState(true);
  const [internalTab, setInternalTab] = useState<TransitSidebarTab>("routes");
  const [internalOrigin, setInternalOrigin] = useState("");
  const [internalDestination, setInternalDestination] = useState("");

  const open = isOpen !== undefined ? isOpen : internalOpen;
  const tab = activeTab !== undefined ? activeTab : internalTab;
  const origin = originLocationId !== undefined ? originLocationId : internalOrigin;
  const destination =
    destinationLocationId !== undefined ? destinationLocationId : internalDestination;

  const setOpen = (next: boolean) => {
    if (isOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const setTab = (next: TransitSidebarTab) => {
    if (activeTab === undefined) setInternalTab(next);
    onTabChange?.(next);
  };

  const setOrigin = (next: string) => {
    if (originLocationId === undefined) setInternalOrigin(next);
    onOriginChange?.(next);
  };

  const setDestination = (next: string) => {
    if (destinationLocationId === undefined) setInternalDestination(next);
    onDestinationChange?.(next);
  };

  const handleSwapStops = () => {
    const prevOrigin = origin;
    const prevDest = destination;
    setOrigin(prevDest);
    setDestination(prevOrigin);
  };

  if (!open) {
    return (
      <div className="pointer-events-auto fixed bottom-4 left-4 z-20 lg:bottom-auto lg:top-20">
        <GlassPanel dark={dark} className="p-1">
          <Button
            variant="ghost"
            size="md"
            dark={dark}
            onClick={() => setOpen(true)}
            aria-label="Mở bảng tra cứu tuyến và tìm lộ trình"
          >
            <PanelLeftOpen className="h-4 w-4 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
            <span>Tra cứu tuyến</span>
          </Button>
        </GlassPanel>
      </div>
    );
  }

  return (
    <aside
      aria-label="Tra cứu tuyến và tìm lộ trình F-BUS"
      className="pointer-events-auto fixed inset-x-3 bottom-3 z-20 flex max-h-[62dvh] flex-col overflow-x-hidden lg:inset-x-auto lg:bottom-6 lg:left-4 lg:top-20 lg:max-h-none lg:w-[360px]"
    >
      <GlassPanel
        dark={dark}
        className={`flex h-full flex-col overflow-hidden ${
          dark ? "bg-fpt-navy/90 text-slate-50" : "bg-surface/95 text-fpt-navy"
        }`}
      >
        <div
          className={`flex items-center justify-between gap-2 border-b px-3.5 py-2.5 ${
            dark ? "border-glass-border" : "border-whisper-border"
          }`}
        >
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold leading-5">Mạng lưới F-BUS</h2>
            <p
              className={`font-mono text-[11px] tabular-nums ${
                dark ? "text-slate-400" : "text-caption-slate"
              }`}
            >
              {routes.length} tuyến · {vehicles.length} xe đang theo dõi
            </p>
          </div>

          <Button
            variant="ghost"
            size="icon"
            dark={dark}
            aria-label="Thu gọn bảng tra cứu tuyến"
            onClick={() => setOpen(false)}
          >
            <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </div>

        <div
          role="tablist"
          aria-label="Chế độ tra cứu"
          className={`grid grid-cols-2 border-b px-2 pt-1 ${
            dark ? "border-glass-border" : "border-whisper-border"
          }`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "routes"}
            onClick={() => setTab("routes")}
            className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
              tab === "routes"
                ? "text-fpt-orange"
                : dark
                  ? "text-slate-400 hover:text-slate-100"
                  : "text-caption-slate hover:text-fpt-navy"
            }`}
          >
            <RouteIcon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Tra cứu tuyến</span>
            {tab === "routes" ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-fpt-orange"
              />
            ) : null}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === "planner"}
            onClick={() => setTab("planner")}
            className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fpt-orange ${
              tab === "planner"
                ? "text-fpt-orange"
                : dark
                  ? "text-slate-400 hover:text-slate-100"
                  : "text-caption-slate hover:text-fpt-navy"
            }`}
          >
            <Compass className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            <span>Tìm lộ trình</span>
            {tab === "planner" ? (
              <span
                aria-hidden="true"
                className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-fpt-orange"
              />
            ) : null}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden px-3.5 pt-3">
          {tab === "routes" ? (
            <RouteListTab
              routes={routes}
              vehicles={vehicles}
              routeGeometries={routeGeometries}
              tripAvgSpeedKmhById={tripAvgSpeedKmhById}
              simulatedEpochMs={simulatedEpochMs}
              selectedTripId={selectedTripId}
              selectedStopLocationId={selectedStopLocationId}
              followedTripId={followedTripId}
              focusedTripId={focusedTripId}
              isLoading={isLoading}
              dark={dark}
              onSelectRoute={onSelectRoute}
              onSelectStop={onSelectStop}
              onToggleFollow={onToggleFollow}
              onStartFixedTrip={onStartFixedTrip}
              onPauseVehicle={onPauseVehicle}
              onExitFocusMode={onExitFocusMode}
            />
          ) : (
            <RoutePlannerTab
              routes={plannerRoutes ?? routes}
              routeGeometries={routeGeometries}
              simulatedEpochMs={simulatedEpochMs}
              originLocationId={origin}
              destinationLocationId={destination}
              onOriginChange={setOrigin}
              onDestinationChange={setDestination}
              onSwapStops={handleSwapStops}
              onSelectRoute={(tripId) => {
                onSelectRoute(tripId);
              }}
              fbusWebUrl={fbusWebUrl}
              dark={dark}
            />
          )}
        </div>
      </GlassPanel>
    </aside>
  );
}
