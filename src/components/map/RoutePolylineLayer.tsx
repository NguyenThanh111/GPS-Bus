"use client";

import type { Feature, FeatureCollection, LineString } from "geojson";
import * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import {
  computeMapFitBoundsPadding,
  useMapContext,
  type MapPaddingLayout,
} from "@/components/map/MapCanvas";
import type { LngLatTuple } from "@/types/transit";

export const ROUTES_SOURCE_ID = "gps-bus-routes-source";
export const ROUTES_SECONDARY_LAYER_ID = "gps-bus-routes-secondary";
export const ROUTES_ACTIVE_CASING_LAYER_ID = "gps-bus-routes-active-casing";
export const ROUTES_ACTIVE_CORE_LAYER_ID = "gps-bus-routes-active-core";
export const ROUTES_ACTIVE_ARROWS_LAYER_ID = "gps-bus-routes-active-arrows";
export const ROUTE_ARROW_IMAGE_ID = "gps-bus-route-arrow";

export interface MapRouteRenderItem {
  tripId: string;
  routeCode: string;
  routeName: string;
  coordinates: readonly LngLatTuple[];
}

export interface RoutePolylineLayerProps {
  routes: readonly MapRouteRenderItem[];
  selectedTripId: string | null;
  paddingLayout?: MapPaddingLayout;
  fitSelectedTrigger?: number;
  onSelectRoute?: (tripId: string) => void;
}

interface RouteLineProperties {
  tripId: string;
  routeCode: string;
  routeName: string;
  isSelected: boolean;
}

const DEFAULT_PADDING_LAYOUT: MapPaddingLayout = {
  sidebarOpen: false,
  dockExpanded: false,
  isMobile: false,
};

function createDirectionArrowImage(): ImageData | null {
  if (typeof document === "undefined") return null;
  const size = 20;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(6, 4);
  ctx.lineTo(14, 10);
  ctx.lineTo(6, 16);
  ctx.stroke();

  return ctx.getImageData(0, 0, size, size);
}

export function RoutePolylineLayer({
  routes,
  selectedTripId,
  paddingLayout = DEFAULT_PADDING_LAYOUT,
  fitSelectedTrigger = 0,
  onSelectRoute,
}: RoutePolylineLayerProps) {
  const { map, styleVersion, styleReady, theme } = useMapContext();
  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;

  const featureCollection = useMemo<FeatureCollection<LineString, RouteLineProperties>>(() => {
    const features: Feature<LineString, RouteLineProperties>[] = [];
    for (const route of routes) {
      if (route.coordinates.length < 2) continue;
      features.push({
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: route.coordinates.map(([lng, lat]) => [lng, lat]),
        },
        properties: {
          tripId: route.tripId,
          routeCode: route.routeCode,
          routeName: route.routeName,
          isSelected: selectedTripId !== null && route.tripId === selectedTripId,
        },
      });
    }
    return {
      type: "FeatureCollection",
      features,
    };
  }, [routes, selectedTripId]);

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0 || !map.isStyleLoaded()) return;

    if (!map.hasImage(ROUTE_ARROW_IMAGE_ID)) {
      const arrowImage = createDirectionArrowImage();
      if (arrowImage) {
        map.addImage(ROUTE_ARROW_IMAGE_ID, arrowImage, { pixelRatio: 2 });
      }
    }

    const existingSource = map.getSource(ROUTES_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;

    if (existingSource) {
      existingSource.setData(featureCollection);
    } else {
      map.addSource(ROUTES_SOURCE_ID, {
        type: "geojson",
        data: featureCollection,
      });
    }

    const secondaryColor = theme === "dark" ? "#64748b" : "#64748b";
    const secondaryOpacity = selectedTripId ? 0.34 : 0.62;
    const activeCasingColor = theme === "dark" ? "#0b1120" : "#ffffff";

    if (!map.getLayer(ROUTES_SECONDARY_LAYER_ID)) {
      map.addLayer({
        id: ROUTES_SECONDARY_LAYER_ID,
        type: "line",
        source: ROUTES_SOURCE_ID,
        filter: ["!=", ["get", "isSelected"], true],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": secondaryColor,
          "line-width": 3.5,
          "line-opacity": secondaryOpacity,
        },
      });
    } else {
      map.setPaintProperty(ROUTES_SECONDARY_LAYER_ID, "line-color", secondaryColor);
      map.setPaintProperty(ROUTES_SECONDARY_LAYER_ID, "line-opacity", secondaryOpacity);
    }

    if (!map.getLayer(ROUTES_ACTIVE_CASING_LAYER_ID)) {
      map.addLayer({
        id: ROUTES_ACTIVE_CASING_LAYER_ID,
        type: "line",
        source: ROUTES_SOURCE_ID,
        filter: ["==", ["get", "isSelected"], true],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": activeCasingColor,
          "line-width": 9,
          "line-opacity": 0.92,
        },
      });
    } else {
      map.setPaintProperty(ROUTES_ACTIVE_CASING_LAYER_ID, "line-color", activeCasingColor);
    }

    if (!map.getLayer(ROUTES_ACTIVE_CORE_LAYER_ID)) {
      map.addLayer({
        id: ROUTES_ACTIVE_CORE_LAYER_ID,
        type: "line",
        source: ROUTES_SOURCE_ID,
        filter: ["==", ["get", "isSelected"], true],
        layout: {
          "line-cap": "round",
          "line-join": "round",
        },
        paint: {
          "line-color": "#f37021",
          "line-width": 5,
          "line-opacity": 1,
        },
      });
    }

    if (!map.getLayer(ROUTES_ACTIVE_ARROWS_LAYER_ID) && map.hasImage(ROUTE_ARROW_IMAGE_ID)) {
      map.addLayer({
        id: ROUTES_ACTIVE_ARROWS_LAYER_ID,
        type: "symbol",
        source: ROUTES_SOURCE_ID,
        filter: ["==", ["get", "isSelected"], true],
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": 88,
          "icon-image": ROUTE_ARROW_IMAGE_ID,
          "icon-size": 0.9,
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });
    }
  }, [map, styleVersion, styleReady, theme, selectedTripId, featureCollection]);

  // Click and hover affordances on route polylines
  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0 || !map.isStyleLoaded()) return;

    const handleRouteClick = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      const tripId = feature?.properties?.tripId;
      if (typeof tripId === "string" && tripId.length > 0) {
        onSelectRouteRef.current?.(tripId);
      }
    };

    const handleMouseEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };

    const handleMouseLeave = () => {
      map.getCanvas().style.cursor = "";
    };

    const interactiveIds = [ROUTES_SECONDARY_LAYER_ID, ROUTES_ACTIVE_CORE_LAYER_ID];
    for (const id of interactiveIds) {
      map.on("click", id, handleRouteClick);
      map.on("mouseenter", id, handleMouseEnter);
      map.on("mouseleave", id, handleMouseLeave);
    }

    return () => {
      for (const id of interactiveIds) {
        map.off("click", id, handleRouteClick);
        map.off("mouseenter", id, handleMouseEnter);
        map.off("mouseleave", id, handleMouseLeave);
      }
    };
  }, [map, styleVersion, styleReady]);

  // Dynamic panel-aware fitBounds whenever selectedTripId or fitSelectedTrigger changes
  const sidebarOpen = paddingLayout.sidebarOpen;
  const dockExpanded = paddingLayout.dockExpanded;
  const isMobile = paddingLayout.isMobile;

  useEffect(() => {
    if (!map || !selectedTripId) return;
    const selectedRoute = routes.find((route) => route.tripId === selectedTripId);
    if (!selectedRoute || selectedRoute.coordinates.length < 2) return;

    const bounds = new maplibregl.LngLatBounds();
    for (const [lng, lat] of selectedRoute.coordinates) {
      bounds.extend([lng, lat]);
    }
    if (bounds.isEmpty()) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    map.fitBounds(bounds, {
      padding: computeMapFitBoundsPadding({ sidebarOpen, dockExpanded, isMobile }),
      duration: reducedMotion ? 0 : 650,
      maxZoom: 15.2,
    });
    // Fit on selection or explicit trigger rather than every minor route data refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, selectedTripId, fitSelectedTrigger, sidebarOpen, dockExpanded, isMobile]);

  return null;
}
