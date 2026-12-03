"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { useMapContext } from "@/components/map/MapCanvas";
import type { EmbedRouteCoord, EmbedRouteSyncPayload } from "@/lib/embedProtocol";
import type { FleetSnapshotRoute } from "@/types/telemetry";

const SYNC_FULL_SOURCE_ID = "gps-bus-sync-full-source";
const SYNC_ACTIVE_SOURCE_ID = "gps-bus-sync-active-source";
const SYNC_WALK_SOURCE_ID = "gps-bus-sync-walk-source";
const SYNC_FULL_LAYER_ID = "gps-bus-sync-full-layer";
const SYNC_ACTIVE_CASING_LAYER_ID = "gps-bus-sync-active-casing";
const SYNC_ACTIVE_LAYER_ID = "gps-bus-sync-active-layer";
const SYNC_WALK_LAYER_ID = "gps-bus-sync-walk-layer";

interface LineFeature {
  type: "Feature";
  properties: { color: string };
  geometry: { type: "LineString"; coordinates: [number, number][] };
}

interface LineFeatureCollection {
  type: "FeatureCollection";
  features: LineFeature[];
}

const EMPTY_FC: LineFeatureCollection = { type: "FeatureCollection", features: [] };
const osrmCache = new Map<string, [number, number][]>();

async function fetchOsrmLngLat(
  profile: "driving" | "foot",
  points: readonly EmbedRouteCoord[],
): Promise<[number, number][]> {
  const fallback: [number, number][] = points.map((p) => [p.lng, p.lat]);
  if (points.length < 2) return fallback;

  const coordStr = points.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(";");
  const key = `${profile}:${coordStr}`;
  const cached = osrmCache.get(key);
  if (cached) return cached;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://router.project-osrm.org/route/v1/${profile}/${coordStr}?overview=full&geometries=geojson`,
      { signal: controller.signal },
    );
    window.clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = (await res.json()) as {
      routes?: { geometry?: { coordinates?: [number, number][] } }[];
    };
    const coords = data.routes?.[0]?.geometry?.coordinates;
    if (!coords || coords.length < 2) return fallback;
    osrmCache.set(key, coords);
    return coords;
  } catch {
    return fallback;
  }
}

function createEndpointPillEl(label: string, bg: string): HTMLDivElement {
  const root = document.createElement("div");
  root.style.pointerEvents = "none";
  const inner = document.createElement("span");
  inner.style.cssText = `display:inline-flex;align-items:center;padding:3px 9px;border-radius:9999px;background:${bg};color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 8px rgba(15,23,42,0.28);white-space:nowrap;`;
  inner.textContent = label;
  root.appendChild(inner);
  return root;
}

function createSyncedStopDotEl(color: string, active: boolean, title: string): HTMLDivElement {
  const root = document.createElement("div");
  root.title = title;
  root.style.cursor = "pointer";
  const size = active ? 12 : 9;
  const opacity = active ? 1 : 0.6;
  const inner = document.createElement("span");
  inner.style.cssText = `display:block;width:${size}px;height:${size}px;border-radius:9999px;background:#fff;border:2.5px solid ${color};opacity:${opacity};box-shadow:0 1px 4px rgba(15,23,42,0.28);`;
  root.appendChild(inner);
  return root;
}

function ensureOverlayLayers(map: maplibregl.Map): void {
  if (!map.getSource(SYNC_FULL_SOURCE_ID)) {
    map.addSource(SYNC_FULL_SOURCE_ID, { type: "geojson", data: EMPTY_FC });
  }
  if (!map.getSource(SYNC_ACTIVE_SOURCE_ID)) {
    map.addSource(SYNC_ACTIVE_SOURCE_ID, { type: "geojson", data: EMPTY_FC });
  }
  if (!map.getSource(SYNC_WALK_SOURCE_ID)) {
    map.addSource(SYNC_WALK_SOURCE_ID, { type: "geojson", data: EMPTY_FC });
  }

  if (!map.getLayer(SYNC_FULL_LAYER_ID)) {
    map.addLayer({
      id: SYNC_FULL_LAYER_ID,
      type: "line",
      source: SYNC_FULL_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 4.5,
        "line-opacity": 0.34,
      },
    });
  }

  if (!map.getLayer(SYNC_ACTIVE_CASING_LAYER_ID)) {
    map.addLayer({
      id: SYNC_ACTIVE_CASING_LAYER_ID,
      type: "line",
      source: SYNC_ACTIVE_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": 9,
        "line-opacity": 0.92,
      },
    });
  }

  if (!map.getLayer(SYNC_ACTIVE_LAYER_ID)) {
    map.addLayer({
      id: SYNC_ACTIVE_LAYER_ID,
      type: "line",
      source: SYNC_ACTIVE_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 6,
        "line-opacity": 0.98,
      },
    });
  }

  if (!map.getLayer(SYNC_WALK_LAYER_ID)) {
    map.addLayer({
      id: SYNC_WALK_LAYER_ID,
      type: "line",
      source: SYNC_WALK_SOURCE_ID,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#64748B",
        "line-width": 4,
        "line-opacity": 0.92,
        "line-dasharray": [1.5, 1.8],
      },
    });
  }
}

export interface EmbedRouteOverlayLayerProps {
  syncedRoute: EmbedRouteSyncPayload | null;
  primaryRoute: FleetSnapshotRoute | null;
  boardStopOrder: number | null;
  alightStopOrder: number | null;
  followEnabled: boolean;
  onSelectStop?: (locationId: string, name: string, lat: number, lng: number) => void;
}

export function EmbedRouteOverlayLayer({
  syncedRoute,
  primaryRoute,
  boardStopOrder,
  alightStopOrder,
  followEnabled,
  onSelectStop,
}: EmbedRouteOverlayLayerProps) {
  const { map, styleReady, styleVersion } = useMapContext();
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const onSelectStopRef = useRef(onSelectStop);
  onSelectStopRef.current = onSelectStop;

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;
    ensureOverlayLayers(map);

    let cancelled = false;

    const clearOverlay = () => {
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      (map.getSource(SYNC_FULL_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(
        EMPTY_FC,
      );
      (map.getSource(SYNC_ACTIVE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(
        EMPTY_FC,
      );
      (map.getSource(SYNC_WALK_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(
        EMPTY_FC,
      );
    };

    clearOverlay();

    const fitPointsIfAllowed = (coords: [number, number][]) => {
      if (followEnabled || coords.length < 2) return;
      const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
      for (const c of coords) bounds.extend(c);
      map.fitBounds(bounds, { padding: 64, maxZoom: 15.2, duration: 500 });
    };

    async function renderSyncedDijkstra(targetMap: maplibregl.Map, routeSync: EmbedRouteSyncPayload) {
      const resolved = await Promise.all(
        routeSync.legs.map(async (leg) => {
          const isMetro = leg.mode === "METRO";
          const profile = leg.mode === "WALK" ? "foot" : "driving";
          const activeCoords: [number, number][] =
            leg.path.length < 2
              ? []
              : isMetro
                ? leg.path.map((p) => [p.lng, p.lat] as [number, number])
                : await fetchOsrmLngLat(profile, leg.path);
          const fullCoords: [number, number][] =
            !leg.fullRoutePath || leg.fullRoutePath.length < 2
              ? []
              : isMetro
                ? leg.fullRoutePath.map((p) => [p.lng, p.lat] as [number, number])
                : await fetchOsrmLngLat("driving", leg.fullRoutePath);
          return { leg, activeCoords, fullCoords };
        }),
      );

      if (cancelled) return;

      const fullFeatures: LineFeature[] = [];
      const activeFeatures: LineFeature[] = [];
      const walkFeatures: LineFeature[] = [];
      const fitPoints: [number, number][] = [];

      for (const { leg, activeCoords, fullCoords } of resolved) {
        const isWalk = leg.mode === "WALK";
        const isMetro = leg.mode === "METRO";
        const color = isWalk ? "#64748B" : isMetro ? "#0891B2" : "#2563EB";

        if (fullCoords.length >= 2) {
          fitPoints.push(...fullCoords);
          fullFeatures.push({
            type: "Feature",
            properties: { color },
            geometry: { type: "LineString", coordinates: fullCoords },
          });
        }
        if (activeCoords.length >= 2) {
          fitPoints.push(...activeCoords);
          const feature: LineFeature = {
            type: "Feature",
            properties: { color },
            geometry: { type: "LineString", coordinates: activeCoords },
          };
          if (isWalk) walkFeatures.push(feature);
          else activeFeatures.push(feature);
        }

        const bOrder = leg.boardingStopOrder ?? -1;
        const aOrder = leg.alightingStopOrder ?? -1;
        const minO = Math.min(bOrder, aOrder);
        const maxO = Math.max(bOrder, aOrder);

        for (const stop of leg.fullRouteStops ?? []) {
          const onActive = bOrder > 0 && aOrder > 0 && stop.stopOrder >= minO && stop.stopOrder <= maxO;
          const dotEl = createSyncedStopDotEl(color, onActive, `${stop.name} · Bấm để chọn trạm lên`);
          dotEl.addEventListener("click", (ev) => {
            ev.stopPropagation();
            onSelectStopRef.current?.(stop.locationId, stop.name, stop.lat, stop.lng);
          });
          markersRef.current.push(
            new maplibregl.Marker({ element: dotEl, anchor: "center" })
              .setLngLat([stop.lng, stop.lat])
              .addTo(targetMap),
          );
        }
      }

      (targetMap.getSource(SYNC_FULL_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: fullFeatures,
      });
      (targetMap.getSource(SYNC_ACTIVE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: activeFeatures,
      });
      (targetMap.getSource(SYNC_WALK_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: walkFeatures,
      });

      const firstLeg = routeSync.legs[0];
      const lastLeg = routeSync.legs[routeSync.legs.length - 1];
      const firstCoord = firstLeg?.path?.[0];
      const lastCoord = lastLeg?.path?.[lastLeg.path.length - 1];

      if (firstCoord && firstLeg.fromName) {
        markersRef.current.push(
          new maplibregl.Marker({
            element: createEndpointPillEl(`Lên: ${firstLeg.fromName}`, "#2563EB"),
            anchor: "bottom",
            offset: [0, -10],
          })
            .setLngLat([firstCoord.lng, firstCoord.lat])
            .addTo(targetMap),
        );
      }
      if (lastCoord && lastLeg.toName) {
        markersRef.current.push(
          new maplibregl.Marker({
            element: createEndpointPillEl(`Xuống: ${lastLeg.toName}`, "#F37021"),
            anchor: "bottom",
            offset: [0, -10],
          })
            .setLngLat([lastCoord.lng, lastCoord.lat])
            .addTo(targetMap),
        );
      }

      fitPointsIfAllowed(fitPoints);
    }

    async function renderBookedSegment(
      targetMap: maplibregl.Map,
      route: FleetSnapshotRoute,
      bOrder: number,
      aOrder: number,
    ) {
      const segStops = route.stops.filter(
        (s) => s.stopOrder >= bOrder && s.stopOrder <= aOrder,
      );
      if (segStops.length < 2) return;

      const coords = await fetchOsrmLngLat(
        "driving",
        segStops.map((s) => ({ lat: s.lat, lng: s.lng })),
      );
      if (cancelled) return;

      (targetMap.getSource(SYNC_ACTIVE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { color: "#2563EB" },
            geometry: { type: "LineString", coordinates: coords },
          },
        ],
      });

      const boardStop = segStops[0];
      const alightStop = segStops[segStops.length - 1];
      markersRef.current.push(
        new maplibregl.Marker({
          element: createEndpointPillEl(`Lên: ${boardStop.name}`, "#2563EB"),
          anchor: "bottom",
          offset: [0, -10],
        })
          .setLngLat([boardStop.lng, boardStop.lat])
          .addTo(targetMap),
        new maplibregl.Marker({
          element: createEndpointPillEl(`Xuống: ${alightStop.name}`, "#F37021"),
          anchor: "bottom",
          offset: [0, -10],
        })
          .setLngLat([alightStop.lng, alightStop.lat])
          .addTo(targetMap),
      );
    }

    if (syncedRoute && syncedRoute.legs.length > 0) {
      void renderSyncedDijkstra(map, syncedRoute);
    } else if (
      primaryRoute &&
      boardStopOrder != null &&
      alightStopOrder != null &&
      boardStopOrder < alightStopOrder
    ) {
      void renderBookedSegment(map, primaryRoute, boardStopOrder, alightStopOrder);
    }

    return () => {
      cancelled = true;
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
    };
  }, [map, styleReady, styleVersion, syncedRoute, primaryRoute, boardStopOrder, alightStopOrder, followEnabled]);

  return null;
}
