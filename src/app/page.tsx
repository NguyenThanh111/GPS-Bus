"use client";

import { Layers, LocateFixed, Navigation, Pause, Play, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import type * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Buildings3DLayer } from "@/components/map/Buildings3DLayer";
import { Bus3DLayer } from "@/components/map/Bus3DLayer";
import {
  BusMarkerLayer,
  type ChaseCameraControls,
} from "@/components/map/BusMarkerLayer";
import {
  MapCanvas,
  type MapPaddingLayout,
  type MapTheme,
  type MapViewMode,
} from "@/components/map/MapCanvas";
import {
  RoutePolylineLayer,
  type MapRouteRenderItem,
} from "@/components/map/RoutePolylineLayer";
import { StopEtaPopup } from "@/components/map/StopEtaPopup";
import { StopLayer, type MapStopRenderItem } from "@/components/map/StopLayer";
import { TrafficLightLayer } from "@/components/map/TrafficLightLayer";
import { SimulatedClockBar } from "@/components/simulator/SimulatedClockBar";
import {
  SimulatorDock,
  type SimulatorDockTab,
} from "@/components/simulator/SimulatorDock";
import {
  TransitSidebar,
  type TransitSidebarTab,
} from "@/components/transit/TransitSidebar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { buildRouteKey, THUDUC_STOPS } from "@/data/thuduc-stops";
import { useVehicleMotionChannel } from "@/hooks/useInterpolatedVehicles";
import { useSimulationController } from "@/hooks/useSimulationController";
import {
  buildFallbackRouteGeometry,
  getCachedRouteGeometry,
  resolveAlignedStopCoord,
} from "@/lib/osrm";
import { normalizePlannerStopId } from "@/lib/routePlanner";
import type { TripStop } from "@/types/telemetry";
import type { CanonicalStop } from "@/types/transit";

export default function HomePage() {
  const sim = useSimulationController();

  const [theme, setTheme] = useState<MapTheme>("light");
  const [viewMode, setViewMode] = useState<MapViewMode>("3d");
  const [isMobile, setIsMobile] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<TransitSidebarTab>("routes");
  const [dockExpanded, setDockExpanded] = useState(false);
  const [dockTab, setDockTab] = useState<SimulatorDockTab>("fleet");
  const [mapZoom, setMapZoom] = useState<number>(14.2);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const chaseControlsRef = useRef<ChaseCameraControls | null>(null);
  const is3D = viewMode === "3d";

  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [selectedBusTripId, setSelectedBusTripId] = useState<string | null>(null);
  const [followedTripId, setFollowedTripId] = useState<string | null>(null);
  const [focusedTripId, setFocusedTripId] = useState<string | null>(null);
  const pendingSwitchedTripIdRef = useRef<string | null>(null);
  const [fitSelectedTrigger, setFitSelectedTrigger] = useState(0);

  const [selectedStop, setSelectedStop] = useState<CanonicalStop | null>(null);
  const [originLocationId, setOriginLocationId] = useState("");
  const [destinationLocationId, setDestinationLocationId] = useState("");

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(max-width: 767px)");
    const syncViewport = () => {
      setIsMobile(media.matches);
      if (media.matches) {
        setSidebarOpen(false);
      }
    };
    syncViewport();
    media.addEventListener("change", syncViewport);
    return () => media.removeEventListener("change", syncViewport);
  }, []);

  const simulatedEpochMs = useMemo(() => {
    const parsed = Date.parse(sim.snapshot.simulatedTimeIso);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [sim.snapshot.simulatedTimeIso]);

  // Clear pending trip switch guard & single-trip focus whenever mode changes
  useEffect(() => {
    pendingSwitchedTripIdRef.current = null;
    setFocusedTripId(null);
  }, [sim.dataSourceMode]);

  // Clear stale bus selection / follow / focus state when fleet changes (e.g. Mock <-> Live or trip switch)
  useEffect(() => {
    const activeIds = new Set(sim.snapshot.vehicles.map((v) => v.tripId));
    const pendingTripId = pendingSwitchedTripIdRef.current;
    if (pendingTripId && activeIds.has(pendingTripId)) {
      pendingSwitchedTripIdRef.current = null;
    }

    if (
      selectedBusTripId &&
      selectedBusTripId !== pendingSwitchedTripIdRef.current &&
      !activeIds.has(selectedBusTripId)
    ) {
      setSelectedBusTripId(null);
    }
    if (
      followedTripId &&
      followedTripId !== pendingSwitchedTripIdRef.current &&
      !activeIds.has(followedTripId)
    ) {
      setFollowedTripId(null);
    }
    if (
      focusedTripId &&
      focusedTripId !== pendingSwitchedTripIdRef.current &&
      !activeIds.has(focusedTripId)
    ) {
      setFocusedTripId(null);
    }
  }, [sim.snapshot.vehicles, selectedBusTripId, followedTripId, focusedTripId]);

  // Detect when the user clicked a matched outbound/preview route in RoutePlannerTab
  const selectedPreviewRoute = useMemo(() => {
    if (!selectedTripId) return null;
    const isActiveRoute = sim.snapshot.routes.some((r) => r.tripId === selectedTripId);
    if (isActiveRoute) return null;
    return sim.plannerRoutes.find((r) => r.tripId === selectedTripId) ?? null;
  }, [selectedTripId, sim.snapshot.routes, sim.plannerRoutes]);

  const { ensureRouteGeometry } = sim;

  useEffect(() => {
    if (selectedPreviewRoute) {
      ensureRouteGeometry({
        tripId: selectedPreviewRoute.tripId,
        stops: [...selectedPreviewRoute.stops],
      });
    }
  }, [selectedPreviewRoute, ensureRouteGeometry]);

  // Build route polylines for MapLibre (active fleet routes + selected outbound preview route if any)
  const mapRoutes = useMemo<MapRouteRenderItem[]>(() => {
    const list: MapRouteRenderItem[] = [];
    const seenIds = new Set<string>();

    const appendRoute = (route: {
      tripId: string;
      routeCode: string;
      routeName: string;
      stops: readonly TripStop[];
    }) => {
      if (seenIds.has(route.tripId) || route.stops.length < 2) return;
      seenIds.add(route.tripId);

      const routeKey = buildRouteKey(route.stops);
      const geom =
        sim.routeGeometries.get(route.tripId) ??
        sim.routeGeometries.get(routeKey) ??
        getCachedRouteGeometry(routeKey) ??
        buildFallbackRouteGeometry(routeKey, route.stops);

      if (geom.coordinates.length >= 2) {
        list.push({
          tripId: route.tripId,
          routeCode: route.routeCode,
          routeName: route.routeName,
          coordinates: geom.coordinates,
        });
      }
    };

    for (const route of sim.snapshot.routes) {
      appendRoute(route);
    }
    if (selectedPreviewRoute) {
      appendRoute(selectedPreviewRoute);
    }

    return list;
  }, [sim.snapshot.routes, selectedPreviewRoute, sim.routeGeometries]);

  // Build deduplicated stop markers snapped to aligned road points on resolved route polylines
  const mapStops = useMemo<MapStopRenderItem[]>(() => {
    const byKey = new Map<string, MapStopRenderItem>();
    const alignedKeys = new Set<string>();
    const selectedStopKey = selectedStop
      ? normalizePlannerStopId(selectedStop.locationId, selectedStop.name)
      : null;

    const lookupRouteGeometry = (tripId: string, stops: readonly TripStop[]) => {
      const routeKey = buildRouteKey(stops);
      return (
        sim.routeGeometries.get(tripId) ??
        sim.routeGeometries.get(routeKey) ??
        getCachedRouteGeometry(routeKey)
      );
    };

    const upsertStop = (
      stop: CanonicalStop,
      coord: { lat: number; lng: number },
      isAligned: boolean,
    ) => {
      const key = normalizePlannerStopId(stop.locationId, stop.name);
      if (!key) return;
      if (byKey.has(key) && (!isAligned || alignedKeys.has(key))) return;
      if (isAligned) {
        alignedKeys.add(key);
      }
      byKey.set(key, {
        locationId: key,
        name: stop.name,
        kind: stop.kind,
        lat: coord.lat,
        lng: coord.lng,
        stopOrder: null,
        isSelected: selectedStopKey !== null && selectedStopKey === key,
        isOnSelectedRoute: false,
      });
    };

    for (const route of sim.snapshot.routes) {
      const geom = lookupRouteGeometry(route.tripId, route.stops);
      const isAligned = Boolean(geom && geom.source !== "fallback" && geom.coordinates.length >= 2);
      for (let i = 0; i < route.stops.length; i += 1) {
        const stop = route.stops[i];
        const coord = isAligned
          ? resolveAlignedStopCoord(stop, i, geom)
          : { lat: stop.lat, lng: stop.lng };
        upsertStop(stop, coord, isAligned);
      }
    }

    if (sim.dataSourceMode === "MOCK") {
      for (const stop of THUDUC_STOPS) {
        upsertStop(stop, { lat: stop.lat, lng: stop.lng }, false);
      }
    }

    const activeSelectedRoute =
      (selectedTripId
        ? sim.snapshot.routes.find((r) => r.tripId === selectedTripId)
        : null) ?? selectedPreviewRoute;

    if (activeSelectedRoute) {
      const selectedGeom = lookupRouteGeometry(
        activeSelectedRoute.tripId,
        activeSelectedRoute.stops,
      );
      const hasSelectedAlignedGeom = Boolean(
        selectedGeom && selectedGeom.source !== "fallback" && selectedGeom.coordinates.length >= 2,
      );

      for (let i = 0; i < activeSelectedRoute.stops.length; i += 1) {
        const stop = activeSelectedRoute.stops[i];
        const key = normalizePlannerStopId(stop.locationId, stop.name);
        if (!key) continue;
        const existing = byKey.get(key);
        const coord = hasSelectedAlignedGeom
          ? resolveAlignedStopCoord(stop, i, selectedGeom)
          : existing
            ? { lat: existing.lat, lng: existing.lng }
            : { lat: stop.lat, lng: stop.lng };

        byKey.set(key, {
          locationId: key,
          name: stop.name,
          kind: stop.kind,
          lat: coord.lat,
          lng: coord.lng,
          stopOrder: stop.stopOrder,
          isSelected: selectedStopKey !== null && selectedStopKey === key,
          isOnSelectedRoute: true,
        });
      }
    }

    return Array.from(byKey.values());
  }, [
    sim.dataSourceMode,
    sim.snapshot.routes,
    sim.routeGeometries,
    selectedTripId,
    selectedPreviewRoute,
    selectedStop,
  ]);

  const alignedSelectedStop = useMemo<CanonicalStop | null>(() => {
    if (!selectedStop) return null;
    const match = mapStops.find((stop) => stop.locationId === selectedStop.locationId);
    if (!match) return selectedStop;
    return {
      ...selectedStop,
      lat: match.lat,
      lng: match.lng,
    };
  }, [selectedStop, mapStops]);

  const focusedVehicle = useMemo(
    () =>
      focusedTripId
        ? sim.snapshot.vehicles.find((v) => v.tripId === focusedTripId) ?? null
        : null,
    [focusedTripId, sim.snapshot.vehicles],
  );
  const activeFocusedTripId = focusedVehicle?.tripId ?? null;

  const displayedVehicles = useMemo(
    () =>
      activeFocusedTripId
        ? sim.snapshot.vehicles.filter((v) => v.tripId === activeFocusedTripId)
        : sim.snapshot.vehicles,
    [activeFocusedTripId, sim.snapshot.vehicles],
  );

  const displayedMapRoutes = useMemo(
    () =>
      activeFocusedTripId
        ? mapRoutes.filter((r) => r.tripId === activeFocusedTripId)
        : mapRoutes,
    [activeFocusedTripId, mapRoutes],
  );

  const displayedMapStops = useMemo(() => {
    if (!activeFocusedTripId) return mapStops;
    const focusedRoute = sim.snapshot.routes.find((r) => r.tripId === activeFocusedTripId);
    if (!focusedRoute) return mapStops;
    const focusedStopKeys = new Set(
      focusedRoute.stops
        .map((stop) => normalizePlannerStopId(stop.locationId, stop.name))
        .filter((key) => key.length > 0),
    );
    return mapStops.filter((stop) => focusedStopKeys.has(stop.locationId));
  }, [activeFocusedTripId, mapStops, sim.snapshot.routes]);

  const paddingLayout = useMemo<MapPaddingLayout>(
    () => ({
      sidebarOpen,
      dockExpanded,
      isMobile,
    }),
    [sidebarOpen, dockExpanded, isMobile],
  );

  const handleSelectRoute = useCallback(
    (tripId: string | null) => {
      setSelectedTripId(tripId);
      setSelectedStop(null);
      if (tripId) {
        if (focusedTripId && focusedTripId !== tripId) {
          setFocusedTripId(null);
          setFollowedTripId(null);
        }
        setFitSelectedTrigger((count) => count + 1);
      } else {
        setSelectedBusTripId(null);
      }
    },
    [focusedTripId],
  );

  const { startOnlyVehicle, startAll: simStartAll, startThuDucCluster: simStartThuDucCluster } =
    sim;

  const handleStartFixedTrip = useCallback(
    (tripId: string) => {
      setFocusedTripId(tripId);
      setSelectedTripId(tripId);
      setSelectedBusTripId(null);
      setSelectedStop(null);
      setViewMode("3d");
      setFollowedTripId(tripId);
      if (isMobile) {
        setSidebarOpen(false);
        setDockExpanded(false);
      }
      startOnlyVehicle(tripId);
    },
    [isMobile, startOnlyVehicle],
  );

  const handleExitFocusMode = useCallback(() => {
    setFocusedTripId(null);
    setFollowedTripId(null);
  }, []);

  const handleStartAll = useCallback(() => {
    setFocusedTripId(null);
    simStartAll();
  }, [simStartAll]);

  const handleStartThuDucCluster = useCallback(() => {
    setFocusedTripId(null);
    simStartThuDucCluster();
  }, [simStartThuDucCluster]);

  const handleSelectVehicleOnMap = useCallback((tripId: string | null) => {
    setSelectedBusTripId(tripId);
    if (tripId) {
      setSelectedTripId(tripId);
      setSelectedStop(null);
    }
  }, []);

  const handleFocusVehicleFromDock = useCallback((tripId: string) => {
    setSelectedTripId(tripId);
    setSelectedBusTripId(tripId);
    setSelectedStop(null);
    setFitSelectedTrigger((count) => count + 1);
  }, []);

  const handleToggleFollow = useCallback((tripId: string) => {
    setFollowedTripId((prev) => {
      const next = prev === tripId ? null : tripId;
      if (next) {
        setSelectedTripId(next);
      }
      return next;
    });
  }, []);

  const handleSelectStop = useCallback(
    (stop: Pick<CanonicalStop, "locationId" | "name" | "kind" | "lat" | "lng">) => {
      setSelectedBusTripId(null);
      setSelectedStop({
        locationId: normalizePlannerStopId(stop.locationId, stop.name),
        name: stop.name,
        kind: stop.kind,
        lat: stop.lat,
        lng: stop.lng,
      });
    },
    [],
  );

  const handlePlanFromStop = useCallback((stop: CanonicalStop) => {
    setOriginLocationId(normalizePlannerStopId(stop.locationId, stop.name));
    setSidebarTab("planner");
    setSidebarOpen(true);
    setSelectedStop(null);
  }, []);

  const handlePlanToStop = useCallback((stop: CanonicalStop) => {
    setDestinationLocationId(normalizePlannerStopId(stop.locationId, stop.name));
    setSidebarTab("planner");
    setSidebarOpen(true);
    setSelectedStop(null);
  }, []);

  const handleBackgroundClick = useCallback(() => {
    setSelectedStop(null);
    setSelectedBusTripId(null);
  }, []);

  const handleModePillClick = useCallback(() => {
    setDockExpanded(true);
    setDockTab("telemetry");
  }, []);

  const handleSidebarOpenChange = useCallback(
    (nextOpen: boolean) => {
      setSidebarOpen(nextOpen);
      if (nextOpen && isMobile) {
        setDockExpanded(false);
      }
    },
    [isMobile],
  );

  const handleDockExpandedChange = useCallback(
    (nextExpanded: boolean) => {
      setDockExpanded(nextExpanded);
      if (nextExpanded && isMobile) {
        setSidebarOpen(false);
      }
    },
    [isMobile],
  );

  const { selectVehicleTrip } = sim;

  const handleSelectScheduledTrip = useCallback(
    (vehicleCode: string, nextTripId: string) => {
      const currentVehicle = sim.snapshot.vehicles.find(
        (v) => v.vehicleCode === vehicleCode,
      );
      pendingSwitchedTripIdRef.current = nextTripId;
      selectVehicleTrip(vehicleCode, nextTripId);
      if (currentVehicle && selectedTripId === currentVehicle.tripId) {
        setSelectedTripId(nextTripId);
        setFitSelectedTrigger((count) => count + 1);
      }
      if (currentVehicle && selectedBusTripId === currentVehicle.tripId) {
        setSelectedBusTripId(nextTripId);
      }
      if (currentVehicle && followedTripId === currentVehicle.tripId) {
        setFollowedTripId(nextTripId);
      }
      if (currentVehicle && focusedTripId === currentVehicle.tripId) {
        setFocusedTripId(nextTripId);
      }
    },
    [
      sim.snapshot.vehicles,
      selectVehicleTrip,
      selectedTripId,
      selectedBusTripId,
      followedTripId,
      focusedTripId,
    ],
  );

  const handleMapReady = useCallback((map: maplibregl.Map) => {
    mapRef.current = map;
    setMapZoom(map.getZoom());
    map.on("zoomend", () => {
      setMapZoom(map.getZoom());
    });
  }, []);

  const handleToggleViewMode = useCallback(() => {
    setViewMode((prev) => {
      const next: MapViewMode = prev === "3d" ? "2d" : "3d";
      const map = mapRef.current;
      if (map) {
        const reducedMotion =
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (next === "3d") {
          if (!followedTripId) {
            map.easeTo({
              pitch: 54,
              zoom: Math.max(map.getZoom(), 15.2),
              duration: reducedMotion ? 0 : 650,
            });
          }
        } else {
          map.easeTo({
            pitch: 0,
            bearing: 0,
            duration: reducedMotion ? 0 : 500,
          });
        }
      }
      return next;
    });
  }, [followedTripId]);

  const motionChannel = useVehicleMotionChannel(displayedVehicles, sim.routeGeometries);

  return (
    <main className="gps-bus-workspace relative h-[100dvh] w-full overflow-hidden">
      <MapCanvas
        theme={theme}
        initialCenter={[106.7985, 10.8515]}
        initialZoom={14.2}
        initialPitch={48}
        showNavigationControl
        controlPosition="top-right"
        onMapReady={handleMapReady}
        onBackgroundClick={handleBackgroundClick}
      >
        <Buildings3DLayer enabled={is3D} />

        <RoutePolylineLayer
          routes={displayedMapRoutes}
          selectedTripId={activeFocusedTripId ?? selectedTripId}
          vehicles={displayedVehicles}
          isRushHour={sim.snapshot.isRushHour}
          paddingLayout={paddingLayout}
          fitSelectedTrigger={fitSelectedTrigger}
          disableAutoFit={followedTripId !== null && followedTripId === (activeFocusedTripId ?? selectedTripId)}
          onSelectRoute={handleSelectRoute}
        />

        <StopLayer stops={displayedMapStops} onSelectStop={handleSelectStop} />

        <Bus3DLayer
          enabled={is3D}
          vehicles={displayedVehicles}
          routeGeometries={sim.routeGeometries}
          selectedTripId={selectedBusTripId}
          followedTripId={followedTripId}
          motionChannel={motionChannel}
        />

        <TrafficLightLayer
          simulatedEpochMs={simulatedEpochMs}
          enabled={followedTripId !== null || mapZoom >= 14.8}
        />

        <BusMarkerLayer
          vehicles={displayedVehicles}
          routeGeometries={sim.routeGeometries}
          selectedTripId={selectedBusTripId}
          followedTripId={followedTripId}
          onSelectVehicle={handleSelectVehicleOnMap}
          onToggleFollow={handleToggleFollow}
          onCancelFollow={() => setFollowedTripId(null)}
          onRefuelVehicle={sim.refuelFull}
          showPopupOnClick
          hide2DBusBody={is3D}
          chaseCamera3D={is3D}
          motionChannel={motionChannel}
          chaseControlsRef={chaseControlsRef}
        />

        <StopEtaPopup
          stop={alignedSelectedStop}
          routes={sim.snapshot.routes}
          vehicles={sim.snapshot.vehicles}
          routeGeometries={sim.routeGeometries}
          tripAvgSpeedKmhById={sim.tripAvgSpeedKmhById}
          simulatedEpochMs={simulatedEpochMs}
          onClose={() => setSelectedStop(null)}
          onPlanFromStop={handlePlanFromStop}
          onPlanToStop={handlePlanToStop}
          onSelectVehicle={handleFocusVehicleFromDock}
        />
      </MapCanvas>

      <SimulatedClockBar
        simulatedEpochMs={simulatedEpochMs}
        timeScale={sim.timeScale}
        dataSourceMode={sim.dataSourceMode}
        pausedByAuthBreaker={sim.schedulerStatus.pausedByAuthBreaker}
        theme={theme}
        viewMode={viewMode}
        sidebarOpen={sidebarOpen}
        onTimeScaleChange={sim.setTimeScale}
        onToggleTheme={() => setTheme((prev) => (prev === "light" ? "dark" : "light"))}
        onToggleViewMode={handleToggleViewMode}
        onToggleSidebar={() => handleSidebarOpenChange(!sidebarOpen)}
        onModePillClick={handleModePillClick}
      />

      <TransitSidebar
        routes={sim.snapshot.routes}
        plannerRoutes={sim.plannerRoutes}
        vehicles={sim.snapshot.vehicles}
        routeGeometries={sim.routeGeometries}
        tripAvgSpeedKmhById={sim.tripAvgSpeedKmhById}
        simulatedEpochMs={simulatedEpochMs}
        selectedTripId={selectedTripId}
        selectedStopLocationId={selectedStop?.locationId ?? null}
        followedTripId={followedTripId}
        focusedTripId={activeFocusedTripId}
        isLoading={sim.isLoadingLive && sim.snapshot.routes.length === 0}
        theme={theme}
        isOpen={sidebarOpen}
        onOpenChange={handleSidebarOpenChange}
        activeTab={sidebarTab}
        onTabChange={setSidebarTab}
        originLocationId={originLocationId}
        destinationLocationId={destinationLocationId}
        onOriginChange={setOriginLocationId}
        onDestinationChange={setDestinationLocationId}
        onSelectRoute={handleSelectRoute}
        onSelectStop={handleSelectStop}
        onToggleFollow={handleToggleFollow}
        onStartFixedTrip={handleStartFixedTrip}
        onPauseVehicle={sim.pauseVehicle}
        onExitFocusMode={handleExitFocusMode}
      />

      {focusedVehicle && (!isMobile || (!sidebarOpen && !dockExpanded)) ? (
        <div className="pointer-events-auto fixed bottom-16 left-1/2 z-20 max-w-[calc(100vw-24px)] -translate-x-1/2 sm:bottom-4">
          <GlassPanel
            dark={theme === "dark"}
            className={`flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 ${
              theme === "dark" ? "text-slate-50" : "bg-white/95 text-fpt-navy"
            }`}
          >
            <div className="flex items-center gap-1.5 px-1">
              <Badge variant="orange" dark={theme === "dark"} className="font-mono tabular-nums">
                {focusedVehicle.routeCode}
              </Badge>
              <span className="font-mono text-xs font-bold tabular-nums">
                Xe {focusedVehicle.vehicleCode}
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  theme === "dark" ? "text-slate-300" : "text-muted-slate"
                }`}
              >
                {focusedVehicle.speedKmh.toFixed(1)} km/h
              </span>
            </div>

            <span
              aria-hidden="true"
              className={`hidden h-5 w-px sm:inline-block ${
                theme === "dark" ? "bg-glass-border" : "bg-whisper-border"
              }`}
            />

            {focusedVehicle.status === "RUNNING" || focusedVehicle.status === "DWELLING" ? (
              <Button
                variant="secondary"
                size="sm"
                dark={theme === "dark"}
                onClick={() => sim.pauseVehicle(focusedVehicle.tripId)}
              >
                <Pause className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>Tạm dừng</span>
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                dark={theme === "dark"}
                onClick={() => handleStartFixedTrip(focusedVehicle.tripId)}
              >
                <Play className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                <span>Tiếp tục</span>
              </Button>
            )}

            <Button
              variant={followedTripId === focusedVehicle.tripId && is3D ? "primary" : "secondary"}
              size="sm"
              dark={theme === "dark"}
              aria-pressed={followedTripId === focusedVehicle.tripId && is3D}
              onClick={() => {
                if (followedTripId === focusedVehicle.tripId && is3D) {
                  setFollowedTripId(null);
                } else {
                  setViewMode("3d");
                  setFollowedTripId(focusedVehicle.tripId);
                }
              }}
            >
              {followedTripId === focusedVehicle.tripId && is3D ? (
                <LocateFixed className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Navigation className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {followedTripId === focusedVehicle.tripId && is3D
                  ? "Đang theo xe 3D"
                  : "Góc nhìn theo xe"}
              </span>
            </Button>

            {followedTripId === focusedVehicle.tripId && is3D ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  dark={theme === "dark"}
                  aria-label="Xoay 180 độ quanh xe"
                  title="Xoay 180 độ quanh xe (hoặc giữ chuột phải / Ctrl + kéo để xoay 360 độ)"
                  onClick={() => chaseControlsRef.current?.flipOrbit180()}
                  className="font-mono tabular-nums"
                >
                  <RotateCw className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.85} aria-hidden="true" />
                  <span>180°</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  dark={theme === "dark"}
                  aria-label="Phóng sát vào xe"
                  title="Phóng sát vào xe"
                  onClick={() => chaseControlsRef.current?.adjustZoom(1.0)}
                >
                  <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  dark={theme === "dark"}
                  aria-label="Thu nhỏ ra xa"
                  title="Thu nhỏ ra xa"
                  onClick={() => chaseControlsRef.current?.adjustZoom(-1.0)}
                >
                  <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                </Button>
              </>
            ) : null}

            <Button
              variant="ghost"
              size="sm"
              dark={theme === "dark"}
              onClick={handleExitFocusMode}
              title="Hiện lại tất cả các tuyến và xe trên bản đồ"
            >
              <Layers className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Tất cả tuyến</span>
            </Button>
          </GlassPanel>
        </div>
      ) : null}

      <SimulatorDock
        theme={theme}
        expanded={dockExpanded}
        onExpandedChange={handleDockExpandedChange}
        activeTab={dockTab}
        onActiveTabChange={setDockTab}
        vehicles={sim.snapshot.vehicles}
        dataSourceMode={sim.dataSourceMode}
        autoLoop={sim.autoLoop}
        autoSchedule={sim.autoSchedule}
        isLoadingLive={sim.isLoadingLive}
        liveError={sim.liveError}
        liveFetchedAtIso={sim.liveFetchedAtIso}
        thuDucTripCount={sim.thuDucTripIds.length}
        thuDucTripIds={sim.thuDucTripIds}
        liveTripsByVehicleCode={sim.liveTripsByVehicleCode}
        telemetryLogs={sim.telemetryLogs}
        schedulerStatus={sim.schedulerStatus}
        fbusBaseUrl={sim.fbusBaseUrl}
        telemetryKey={sim.telemetryKey}
        activeWriterConflict={sim.activeWriterConflict}
        selectedTripId={selectedTripId}
        followedTripId={followedTripId}
        onStartAll={handleStartAll}
        onStartThuDucCluster={handleStartThuDucCluster}
        onPauseAll={sim.pauseAll}
        onRestartAll={sim.restartAll}
        onJumpRushHour={sim.jumpToRushHour}
        onAutoLoopChange={sim.setAutoLoop}
        onAutoScheduleChange={sim.setAutoSchedule}
        onModeChange={sim.setDataSourceMode}
        onStartVehicle={handleStartFixedTrip}
        onPauseVehicle={sim.pauseVehicle}
        onRestartVehicle={sim.restartVehicle}
        onToggleTrafficJam={sim.toggleTrafficJam}
        onTriggerLowFuel={sim.triggerLowFuel}
        onRefuelFull={sim.refuelFull}
        onFocusVehicle={handleFocusVehicleFromDock}
        onToggleFollow={handleToggleFollow}
        onSelectScheduledTrip={handleSelectScheduledTrip}
        onUpdateCredentials={sim.updateCredentials}
        onRefreshLiveTrips={sim.refreshLiveTrips}
        onResumeFromAuthBreaker={sim.resumeFromAuthBreaker}
        onTakeOverWriter={sim.takeOverWriter}
      />
    </main>
  );
}
