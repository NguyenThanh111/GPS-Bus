"use client";

import { Box, Layers, LocateFixed, Navigation, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import type * as maplibregl from "maplibre-gl";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  EmbedHudCard,
  filterEmbedVehicles,
} from "@/components/embed/EmbedHudCard";
import { EmbedRouteOverlayLayer } from "@/components/embed/EmbedRouteOverlayLayer";
import { PostMessageBridge } from "@/components/embed/PostMessageBridge";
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
import { StopLayer, type MapStopRenderItem } from "@/components/map/StopLayer";
import { TrafficLightLayer } from "@/components/map/TrafficLightLayer";
import { Button } from "@/components/ui/Button";
import { GlassPanel } from "@/components/ui/GlassPanel";
import { Skeleton } from "@/components/ui/Skeleton";
import { buildRouteKey } from "@/data/thuduc-stops";
import { computePassengerStopMetrics } from "@/engine/eta";
import { indexPolyline, projectPointOntoPolylineKm } from "@/engine/polyline";
import { useFleetEmbedSync } from "@/hooks/useFleetEmbedSync";
import { useVehicleMotionChannel } from "@/hooks/useInterpolatedVehicles";
import {
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_ROUTE_SELECTED_TYPE,
  EMBED_STOP_SELECTED_TYPE,
  isAllowedParentOrigin,
  parseEmbedRouteSyncMessage,
  type EmbedPassengerProgressPayload,
  type EmbedRouteSyncPayload,
} from "@/lib/embedProtocol";
import {
  applyGeometryStopDistances,
  buildFallbackRouteGeometry,
  buildReversedRouteGeometry,
  getCachedRouteGeometry,
  resolveAlignedStopCoord,
  resolveRouteGeometry,
} from "@/lib/osrm";
import { normalizePlannerStopId } from "@/lib/routePlanner";
import type { RouteGeometry } from "@/types/transit";

const EMBED_FIT_PADDING: MapPaddingLayout = {
  sidebarOpen: false,
  dockExpanded: false,
  isMobile: true,
};

function parseThemeParam(raw: string | null): MapTheme {
  return raw?.trim().toLowerCase() === "dark" ? "dark" : "light";
}

function parseViewModeParam(raw: string | null): MapViewMode {
  return raw?.trim().toLowerCase() === "2d" ? "2d" : "3d";
}

function parseFollowParam(raw: string | null, hasFilter: boolean): boolean {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return hasFilter;
}

function EmbedLoadingSkeleton() {
  return (
    <main className="relative h-[100dvh] w-full overflow-hidden bg-canvas">
      <div className="fixed left-3 top-3 z-20 w-[280px] max-w-[calc(100vw-24px)]">
        <GlassPanel className="space-y-2.5 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-5 w-16 rounded-full" />
            <Skeleton className="h-4 w-12 rounded-full" />
          </div>
          <Skeleton className="h-4 w-4/5" />
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
          <Skeleton className="h-4 w-3/4" />
        </GlassPanel>
      </div>

      <div className="fixed bottom-4 right-4 z-20">
        <GlassPanel className="p-1.5">
          <Skeleton className="h-11 w-32 rounded-xl" />
        </GlassPanel>
      </div>
    </main>
  );
}

function parsePositiveIntParam(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

function EmbedContent() {
  const searchParams = useSearchParams();

  const tripIdParam = searchParams.get("tripId")?.trim() || null;
  const vehicleCodeParam = searchParams.get("vehicleCode")?.trim() || null;
  const preferLive = searchParams.get("source")?.trim().toLowerCase() === "live";
  const boardStopParam = parsePositiveIntParam(searchParams.get("boardStop"));
  const alightStopParam = parsePositiveIntParam(searchParams.get("alightStop"));
  const ticketStatusParam = searchParams.get("ticketStatus")?.trim().toUpperCase() || null;
  const theme = parseThemeParam(searchParams.get("theme"));
  const initialViewMode = parseViewModeParam(searchParams.get("view"));
  const dark = theme === "dark";
  const hasUrlFilter = Boolean(tripIdParam || vehicleCodeParam);
  const initialFollow = parseFollowParam(searchParams.get("follow"), hasUrlFilter);

  const [viewMode, setViewMode] = useState<MapViewMode>(initialViewMode);
  const [ignoreFilter, setIgnoreFilter] = useState(false);
  const [followEnabled, setFollowEnabled] = useState(initialFollow);
  const [activeIndex, setActiveIndex] = useState(0);
  const [mapZoom, setMapZoom] = useState<number>(initialFollow ? 15.2 : 12.6);
  const [syncedRoute, setSyncedRoute] = useState<EmbedRouteSyncPayload | null>(null);
  const [dynamicGeometries, setDynamicGeometries] = useState<
    Readonly<Record<string, RouteGeometry>>
  >({});

  const stableRoutesRef = useRef<{ sig: string; routes: NonNullable<typeof rawSnapshot>["routes"] }>({
    sig: "",
    routes: [],
  });

  const mapRef = useRef<maplibregl.Map | null>(null);
  const chaseControlsRef = useRef<ChaseCameraControls | null>(null);
  const is3D = viewMode === "3d";

  const resolvingKeysRef = useRef<Set<string>>(new Set());
  const dynamicGeometriesRef = useRef<Readonly<Record<string, RouteGeometry>>>(dynamicGeometries);
  dynamicGeometriesRef.current = dynamicGeometries;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reset local filter override / follow when query params change
  useEffect(() => {
    setIgnoreFilter(false);
    setFollowEnabled(initialFollow);
    setViewMode(initialViewMode);
    setActiveIndex(0);
  }, [tripIdParam, vehicleCodeParam, initialFollow, initialViewMode]);

  // Listen for F-BUS parent route sync (Dijkstra Nhanh nhất / Rẻ nhất + passenger segment)
  useEffect(() => {
    const handleMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== window.location.origin && !isAllowedParentOrigin(event.origin)) {
        return;
      }
      const parsed = parseEmbedRouteSyncMessage(event.data);
      if (!parsed) return;
      setSyncedRoute(parsed.legs.length > 0 ? parsed : null);
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const { snapshot: rawSnapshot, pollNow } = useFleetEmbedSync({
    role: "reader",
    endpoint: preferLive ? "/api/fleet/state?source=live" : "/api/fleet/state",
    pollIntervalMs: 1500,
    disableBroadcastChannel: preferLive,
  });

  // When parent explicitly requests LIVE F-BUS data, ignore same-browser MOCK BroadcastChannel ticks
  const snapshot =
    preferLive && rawSnapshot?.dataSourceMode === "MOCK" ? null : rawSnapshot;

  // Resolve unseen route geometries asynchronously without cancelling in-flight fetches on every 400ms/2s snapshot tick
  useEffect(() => {
    const routes = snapshot?.routes;
    if (!routes || routes.length === 0) return;

    for (const route of routes) {
      if (route.stops.length < 2) continue;
      const routeKey = buildRouteKey(route.stops);
      if (getCachedRouteGeometry(routeKey)) continue;
      if (dynamicGeometriesRef.current[routeKey] || resolvingKeysRef.current.has(routeKey)) {
        continue;
      }

      resolvingKeysRef.current.add(routeKey);
      void resolveRouteGeometry(route.stops)
        .then((resolved) => {
          if (!isMountedRef.current || resolved.source === "fallback") return;
          setDynamicGeometries((prev) =>
            prev[routeKey] === resolved
              ? prev
              : {
                  ...prev,
                  [routeKey]: resolved,
                },
          );
        })
        .finally(() => {
          resolvingKeysRef.current.delete(routeKey);
        });
    }
  }, [snapshot?.routes]);

  const allVehicles = useMemo(() => snapshot?.vehicles ?? [], [snapshot]);
  const allRoutes = useMemo(() => {
    const incoming = snapshot?.routes ?? [];
    const sig = incoming
      .map(
        (r) =>
          `${r.tripId}:${r.routeCode}:${r.stops.length}:${r.stops[0]?.locationId ?? ""}:${r.stops[r.stops.length - 1]?.locationId ?? ""}`,
      )
      .join("|");
    if (sig === stableRoutesRef.current.sig) {
      return stableRoutesRef.current.routes;
    }
    stableRoutesRef.current = { sig, routes: incoming };
    return incoming;
  }, [snapshot?.routes]);

  const filteredVehicles = useMemo(() => {
    if (!hasUrlFilter || ignoreFilter) {
      return allVehicles;
    }
    return filterEmbedVehicles(allVehicles, {
      tripId: tripIdParam,
      vehicleCode: vehicleCodeParam,
    });
  }, [allVehicles, hasUrlFilter, ignoreFilter, tripIdParam, vehicleCodeParam]);

  const filterMismatch = useMemo(() => {
    if (!snapshot || !hasUrlFilter || ignoreFilter || filteredVehicles.length > 0) {
      return null;
    }
    return {
      tripId: tripIdParam,
      vehicleCode: vehicleCodeParam,
      availableCount: allVehicles.length,
    };
  }, [
    snapshot,
    hasUrlFilter,
    ignoreFilter,
    filteredVehicles.length,
    tripIdParam,
    vehicleCodeParam,
    allVehicles.length,
  ]);

  const safeIndex =
    filteredVehicles.length > 0
      ? ((activeIndex % filteredVehicles.length) + filteredVehicles.length) %
        filteredVehicles.length
      : 0;
  const primaryVehicle = filteredVehicles[safeIndex] ?? null;
  const primaryTripId = primaryVehicle?.tripId ?? null;

  const visibleRoutes = useMemo(() => {
    if (!hasUrlFilter || ignoreFilter) {
      return allRoutes;
    }
    const visibleTripIds = new Set(filteredVehicles.map((v) => v.tripId));
    return allRoutes.filter((route) => visibleTripIds.has(route.tripId));
  }, [allRoutes, filteredVehicles, hasUrlFilter, ignoreFilter]);

  const routeGeometriesByTripId = useMemo<ReadonlyMap<string, RouteGeometry>>(() => {
    const map = new Map<string, RouteGeometry>();
    for (const route of visibleRoutes) {
      if (route.stops.length < 2) continue;
      const routeKey = buildRouteKey(route.stops);
      const cached = getCachedRouteGeometry(routeKey) ?? dynamicGeometries[routeKey];
      let geom = cached;
      if (!geom) {
        const reverseKey = buildRouteKey([...route.stops].reverse());
        const oppositeGeom = getCachedRouteGeometry(reverseKey) ?? dynamicGeometries[reverseKey];
        geom = oppositeGeom
          ? buildReversedRouteGeometry(oppositeGeom, route.stops)
          : buildFallbackRouteGeometry(routeKey, route.stops);
      }
      if (geom.coordinates.length >= 2) {
        map.set(route.tripId, geom);
      }
    }
    return map;
  }, [visibleRoutes, dynamicGeometries]);

  const mapRoutes = useMemo<MapRouteRenderItem[]>(() => {
    const items: MapRouteRenderItem[] = [];
    for (const route of visibleRoutes) {
      const geom = routeGeometriesByTripId.get(route.tripId);
      if (geom && geom.coordinates.length >= 2) {
        items.push({
          tripId: route.tripId,
          routeCode: route.routeCode,
          routeName: route.routeName,
          coordinates: geom.coordinates,
        });
      }
    }
    return items;
  }, [visibleRoutes, routeGeometriesByTripId]);

  const mapStops = useMemo<MapStopRenderItem[]>(() => {
    const byKey = new Map<string, MapStopRenderItem>();
    const alignedKeys = new Set<string>();

    for (const route of visibleRoutes) {
      const geom = routeGeometriesByTripId.get(route.tripId);
      const isAligned = Boolean(geom && geom.source !== "fallback" && geom.coordinates.length >= 2);
      for (let i = 0; i < route.stops.length; i += 1) {
        const stop = route.stops[i];
        const key = normalizePlannerStopId(stop.locationId, stop.name);
        if (!key) continue;
        if (byKey.has(key) && (!isAligned || alignedKeys.has(key))) continue;
        if (isAligned) {
          alignedKeys.add(key);
        }
        const coord = isAligned
          ? resolveAlignedStopCoord(stop, i, geom)
          : { lat: stop.lat, lng: stop.lng };
        byKey.set(key, {
          locationId: key,
          name: stop.name,
          kind: stop.kind,
          lat: coord.lat,
          lng: coord.lng,
          stopOrder: null,
          isSelected: false,
          isOnSelectedRoute: false,
        });
      }
    }

    const primaryRoute = primaryTripId
      ? visibleRoutes.find((r) => r.tripId === primaryTripId) ?? null
      : null;

    if (primaryRoute) {
      const primaryGeom = routeGeometriesByTripId.get(primaryRoute.tripId);
      const hasPrimaryAlignedGeom = Boolean(
        primaryGeom && primaryGeom.source !== "fallback" && primaryGeom.coordinates.length >= 2,
      );
      for (let i = 0; i < primaryRoute.stops.length; i += 1) {
        const stop = primaryRoute.stops[i];
        const key = normalizePlannerStopId(stop.locationId, stop.name);
        if (!key) continue;
        const existing = byKey.get(key);
        const coord = hasPrimaryAlignedGeom
          ? resolveAlignedStopCoord(stop, i, primaryGeom)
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
          isSelected: false,
          isOnSelectedRoute: true,
        });
      }
    }

    return Array.from(byKey.values());
  }, [visibleRoutes, primaryTripId, routeGeometriesByTripId]);

  const emitRouteSelectedToParent = useCallback(
    (tripId: string) => {
      if (typeof window === "undefined" || window.parent === window) return;
      const route = visibleRoutes.find((r) => r.tripId === tripId);
      const vehicle = filteredVehicles.find((v) => v.tripId === tripId);
      if (!route || route.stops.length < 2) return;
      const firstStop = route.stops[0];
      const lastStop = route.stops[route.stops.length - 1];
      try {
        window.parent.postMessage(
          {
            source: EMBED_POSTMESSAGE_SOURCE,
            type: EMBED_ROUTE_SELECTED_TYPE,
            tripId: route.tripId,
            routeCode: route.routeCode,
            vehicleCode: vehicle?.vehicleCode ?? "",
            originName: firstStop.name,
            originLat: firstStop.lat,
            originLng: firstStop.lng,
            destName: lastStop.name,
            destLat: lastStop.lat,
            destLng: lastStop.lng,
          },
          "*",
        );
      } catch {
        // Ignore postMessage restriction errors
      }
    },
    [visibleRoutes, filteredVehicles],
  );

  const handleSelectVehicleOnMap = useCallback(
    (tripId: string | null) => {
      if (!tripId) return;
      const idx = filteredVehicles.findIndex((v) => v.tripId === tripId);
      if (idx >= 0) {
        setActiveIndex(idx);
      }
      emitRouteSelectedToParent(tripId);
    },
    [filteredVehicles, emitRouteSelectedToParent],
  );

  const handleSelectRouteOnMap = useCallback(
    (tripId: string) => {
      const idx = filteredVehicles.findIndex((v) => v.tripId === tripId);
      if (idx >= 0) {
        setActiveIndex(idx);
      }
      emitRouteSelectedToParent(tripId);
    },
    [filteredVehicles, emitRouteSelectedToParent],
  );

  const handleShowAllFleet = useCallback(() => {
    setIgnoreFilter(true);
    setActiveIndex(0);
  }, []);

  const handlePrevVehicle = useCallback(() => {
    if (filteredVehicles.length <= 1) return;
    setActiveIndex((prev) => (prev - 1 + filteredVehicles.length) % filteredVehicles.length);
  }, [filteredVehicles.length]);

  const handleNextVehicle = useCallback(() => {
    if (filteredVehicles.length <= 1) return;
    setActiveIndex((prev) => (prev + 1) % filteredVehicles.length);
  }, [filteredVehicles.length]);

  const simulatedEpochMs = useMemo(() => {
    const parsed = snapshot ? Date.parse(snapshot.simulatedTimeIso) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  }, [snapshot]);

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
          if (!followEnabled || !primaryVehicle) {
            map.easeTo({
              pitch: 32,
              zoom: Math.max(map.getZoom(), 14.4),
              duration: reducedMotion ? 0 : 450,
            });
          }
        } else {
          map.easeTo({
            pitch: 0,
            bearing: 0,
            duration: reducedMotion ? 0 : 400,
          });
        }
      }
      return next;
    });
  }, [followEnabled, primaryVehicle]);

  const handleSelectStopOnEmbed = useCallback(
    (locationId: string, name: string, lat: number, lng: number) => {
      if (typeof window === "undefined" || window.parent === window) return;
      try {
        window.parent.postMessage(
          {
            source: EMBED_POSTMESSAGE_SOURCE,
            type: EMBED_STOP_SELECTED_TYPE,
            locationId,
            name,
            lat,
            lng,
          },
          "*",
        );
      } catch {
        // Ignore postMessage restriction errors
      }
    },
    [],
  );

  // When parent syncs a Dijkstra option carrying focusTripId / focusVehicleCode, select that bus smoothly without reloading iframe
  useEffect(() => {
    const fTripId = syncedRoute?.focusTripId;
    const fVeh = syncedRoute?.focusVehicleCode?.toLowerCase();
    if (!fTripId && !fVeh) return;
    let idx = fTripId ? filteredVehicles.findIndex((v) => v.tripId === fTripId) : -1;
    if (idx < 0 && fVeh) {
      idx = filteredVehicles.findIndex((v) => v.vehicleCode.trim().toLowerCase() === fVeh);
    }
    if (idx >= 0) {
      setActiveIndex(idx);
    }
  }, [syncedRoute?.focusTripId, syncedRoute?.focusVehicleCode, filteredVehicles]);

  const effectiveBoardStop = syncedRoute?.boardingStopOrder ?? boardStopParam;
  const effectiveAlightStop = syncedRoute?.alightingStopOrder ?? alightStopParam;
  const effectiveTicketStatus = syncedRoute?.ticketStatus ?? ticketStatusParam;

  const primaryRouteForOverlay = useMemo(
    () => (primaryTripId ? visibleRoutes.find((r) => r.tripId === primaryTripId) ?? null : null),
    [primaryTripId, visibleRoutes],
  );

  const alightingStopName = useMemo(() => {
    if (syncedRoute && syncedRoute.legs.length > 0) {
      return syncedRoute.legs[syncedRoute.legs.length - 1]?.toName || null;
    }
    if (primaryRouteForOverlay && effectiveAlightStop != null) {
      return (
        primaryRouteForOverlay.stops.find((s) => s.stopOrder === effectiveAlightStop)?.name ??
        null
      );
    }
    return null;
  }, [syncedRoute, primaryRouteForOverlay, effectiveAlightStop]);

  const stopsRemainingToAlight = useMemo(() => {
    if (!primaryVehicle || effectiveAlightStop == null) return null;
    return effectiveAlightStop - primaryVehicle.currentStopOrder;
  }, [primaryVehicle, effectiveAlightStop]);

  const passengerProgress = useMemo<EmbedPassengerProgressPayload | null>(() => {
    if (!primaryVehicle) return null;
    const geom = routeGeometriesByTripId.get(primaryVehicle.tripId);
    const indexed =
      geom && geom.coordinates.length >= 2 ? indexPolyline(geom.coordinates) : null;
    const rawStops = primaryRouteForOverlay?.stops ?? [];
    const stops =
      geom && geom.stopDistancesKm.length === rawStops.length
        ? applyGeometryStopDistances(rawStops, geom)
        : rawStops;

    let effectiveProgressKm = primaryVehicle.progressKm;
    if (
      indexed &&
      primaryVehicle.status !== "COMPLETED" &&
      Math.abs(primaryVehicle.totalDistanceKm - indexed.totalDistanceKm) > 0.05
    ) {
      const projected = projectPointOntoPolylineKm(
        indexed,
        primaryVehicle.lat,
        primaryVehicle.lng,
      );
      if (projected.distanceKm <= 0.15) {
        effectiveProgressKm = projected.progressKm;
      }
    }

    const metrics = computePassengerStopMetrics({
      indexed,
      stops,
      vehicleLat: primaryVehicle.lat,
      vehicleLng: primaryVehicle.lng,
      progressKm: effectiveProgressKm,
      currentStopOrder: primaryVehicle.currentStopOrder,
      status: primaryVehicle.status,
      dispatchPhase: primaryVehicle.dispatchPhase,
      speedKmh: primaryVehicle.speedKmh,
      remainingDwellSec: primaryVehicle.remainingDwellSec,
      fuelLevelPct: primaryVehicle.fuelLevelPct,
      avgSpeedKmh: primaryVehicle.speedKmh > 12 ? primaryVehicle.speedKmh : 38,
      manualTrafficJam: primaryVehicle.manualTrafficJam,
      simulatedEpochMs: simulatedEpochMs > 0 ? simulatedEpochMs : Date.now(),
      secondsUntilDeparture: primaryVehicle.secondsUntilDeparture,
      boardStopOrder: effectiveBoardStop,
      alightStopOrder: effectiveAlightStop,
    });
    return {
      ...metrics,
      tripId: primaryVehicle.tripId,
      vehicleCode: primaryVehicle.vehicleCode,
      routeCode: primaryVehicle.routeCode,
      status: primaryVehicle.status,
      speedKmh: primaryVehicle.speedKmh,
      fuelLevelPct: primaryVehicle.fuelLevelPct,
      currentStopOrder: primaryVehicle.currentStopOrder,
      departureTimeIso: primaryVehicle.departureTimeIso ?? null,
    };
  }, [
    primaryVehicle,
    routeGeometriesByTripId,
    primaryRouteForOverlay,
    simulatedEpochMs,
    effectiveBoardStop,
    effectiveAlightStop,
  ]);

  const motionChannel = useVehicleMotionChannel(filteredVehicles, routeGeometriesByTripId);

  return (
    <main className="relative h-[100dvh] w-full overflow-hidden">
      <MapCanvas
        theme={theme}
        initialCenter={[106.7985, 10.848]}
        initialZoom={initialFollow ? 15.2 : 12.6}
        initialPitch={initialViewMode === "3d" ? (initialFollow ? 48 : 20) : 0}
        showNavigationControl={false}
        onMapReady={handleMapReady}
      >
        <Buildings3DLayer enabled={is3D} />

        <RoutePolylineLayer
          routes={mapRoutes}
          selectedTripId={primaryTripId}
          vehicles={filteredVehicles}
          isRushHour={snapshot?.isRushHour ?? false}
          paddingLayout={EMBED_FIT_PADDING}
          disableAutoFit={followEnabled || Boolean(syncedRoute && syncedRoute.legs.length > 0)}
          onSelectRoute={handleSelectRouteOnMap}
        />

        <EmbedRouteOverlayLayer
          syncedRoute={syncedRoute}
          primaryRoute={primaryRouteForOverlay}
          boardStopOrder={effectiveBoardStop}
          alightStopOrder={effectiveAlightStop}
          followEnabled={followEnabled}
          onSelectStop={handleSelectStopOnEmbed}
        />

        <StopLayer
          stops={mapStops}
          onSelectStop={(stop) =>
            handleSelectStopOnEmbed(stop.locationId, stop.name, stop.lat, stop.lng)
          }
        />

        <Bus3DLayer
          enabled={is3D}
          vehicles={filteredVehicles}
          routeGeometries={routeGeometriesByTripId}
          selectedTripId={primaryTripId}
          followedTripId={followEnabled ? primaryTripId : null}
          motionChannel={motionChannel}
        />

        <TrafficLightLayer
          simulatedEpochMs={simulatedEpochMs}
          enabled={followEnabled || mapZoom >= 15.8}
          localClockTick
        />

        <BusMarkerLayer
          vehicles={filteredVehicles}
          routeGeometries={routeGeometriesByTripId}
          selectedTripId={primaryTripId}
          followedTripId={followEnabled ? primaryTripId : null}
          onSelectVehicle={handleSelectVehicleOnMap}
          onCancelFollow={() => setFollowEnabled(false)}
          showPopupOnClick={false}
          hide2DBusBody={is3D}
          chaseCamera3D={is3D}
          motionChannel={motionChannel}
          chaseControlsRef={chaseControlsRef}
        />
      </MapCanvas>

      <EmbedHudCard
        vehicle={primaryVehicle}
        totalVisibleVehicles={filteredVehicles.length}
        activeVehicleIndex={safeIndex}
        dataSourceMode={snapshot?.dataSourceMode ?? (preferLive ? "LIVE" : "MOCK")}
        isRushHour={snapshot?.isRushHour ?? false}
        theme={theme}
        isWaiting={snapshot === null}
        ticketStatus={effectiveTicketStatus}
        routeBadgeLabel={syncedRoute?.badge ?? syncedRoute?.optionLabel ?? null}
        alightingStopName={alightingStopName}
        stopsRemainingToAlight={stopsRemainingToAlight}
        filterMismatch={filterMismatch}
        onShowAllFleet={handleShowAllFleet}
        onRefresh={() => void pollNow()}
        onPrevVehicle={handlePrevVehicle}
        onNextVehicle={handleNextVehicle}
      />

      <div className="pointer-events-auto fixed bottom-2.5 right-2.5 z-20 flex items-center gap-1.5">
        {followEnabled && is3D && primaryVehicle ? (
          <GlassPanel dark={dark} className="flex items-center gap-0.5 p-0.5">
            <Button
              variant="ghost"
              size="sm"
              dark={dark}
              aria-label="Xoay 180 độ quanh xe"
              title="Xoay 180 độ quanh xe (hoặc giữ chuột phải / Ctrl + kéo để xoay 360 độ)"
              onClick={() => chaseControlsRef.current?.flipOrbit180()}
              className="px-2 font-mono tabular-nums"
            >
              <RotateCw className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.85} aria-hidden="true" />
              <span>180°</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              dark={dark}
              aria-label="Phóng sát vào xe"
              title="Phóng sát vào xe"
              onClick={() => chaseControlsRef.current?.adjustZoom(1.0)}
              className="px-1.5"
            >
              <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              dark={dark}
              aria-label="Thu nhỏ ra xa"
              title="Thu nhỏ ra xa"
              onClick={() => chaseControlsRef.current?.adjustZoom(-1.0)}
              className="px-1.5"
            >
              <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
            </Button>
          </GlassPanel>
        ) : null}

        <GlassPanel dark={dark} className="p-0.5">
          <Button
            variant={is3D ? "primary" : "ghost"}
            size="sm"
            dark={dark}
            aria-pressed={is3D}
            aria-label={is3D ? "Chuyển bản đồ sang 2D" : "Chuyển bản đồ sang 3D"}
            onClick={handleToggleViewMode}
            className="font-mono tabular-nums"
          >
            {is3D ? (
              <Box className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Layers className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{is3D ? "3D" : "2D"}</span>
          </Button>
        </GlassPanel>

        <GlassPanel dark={dark} className="p-0.5">
          <Button
            variant={followEnabled && primaryVehicle ? "primary" : "ghost"}
            size="sm"
            dark={dark}
            disabled={!primaryVehicle}
            aria-pressed={followEnabled && Boolean(primaryVehicle)}
            onClick={() => setFollowEnabled((prev) => !prev)}
          >
            {followEnabled && primaryVehicle ? (
              <LocateFixed className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Navigation className="h-3.5 w-3.5 text-fpt-orange" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {followEnabled && primaryVehicle
                ? "Đang theo xe"
                : "Theo xe"}
            </span>
          </Button>
        </GlassPanel>
      </div>

      <PostMessageBridge
        vehicles={filteredVehicles}
        passengerProgress={passengerProgress}
      />
    </main>
  );
}

export default function EmbedPage() {
  return (
    <Suspense fallback={<EmbedLoadingSkeleton />}>
      <EmbedContent />
    </Suspense>
  );
}
