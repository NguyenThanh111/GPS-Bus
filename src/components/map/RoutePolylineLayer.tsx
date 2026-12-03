"use client";

import type { Feature, FeatureCollection, LineString } from "geojson";
import * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import {
  computeMapFitBoundsPadding,
  useMapContext,
  type MapPaddingLayout,
} from "@/components/map/MapCanvas";
import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  buildCongestedRouteFeatures,
  type CongestedRouteLineProperties,
} from "@/lib/routeCongestion";
import type { TrafficHotspot, VehicleSimState } from "@/types/telemetry";
import type { LngLatTuple } from "@/types/transit";

export const ROUTES_SOURCE_ID = "gps-bus-routes-source";
export const ROUTES_CONGESTED_SOURCE_ID = "gps-bus-routes-congested-source";
export const ROUTES_SECONDARY_LAYER_ID = "gps-bus-routes-secondary";
export const ROUTES_SECONDARY_CONGESTED_LAYER_ID = "gps-bus-routes-secondary-congested";
export const ROUTES_ACTIVE_CASING_LAYER_ID = "gps-bus-routes-active-casing";
export const ROUTES_ACTIVE_CORE_LAYER_ID = "gps-bus-routes-active-core";
export const ROUTES_ACTIVE_CONGESTED_CASING_LAYER_ID = "gps-bus-routes-active-congested-casing";
export const ROUTES_ACTIVE_CONGESTED_CORE_LAYER_ID = "gps-bus-routes-active-congested-core";
export const ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID = "gps-bus-routes-active-congested-stripe";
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
  vehicles?: readonly VehicleSimState[];
  isRushHour?: boolean;
  hotspots?: readonly TrafficHotspot[];
  paddingLayout?: MapPaddingLayout;
  fitSelectedTrigger?: number;
  disableAutoFit?: boolean;
  onSelectRoute?: (tripId: string) => void;
}

const EMPTY_VEHICLES: readonly VehicleSimState[] = [];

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

const STOP_LAYER_ANCHOR_IDS = [
  "gps-bus-stops-campus-halo",
  "gps-bus-stops-metro-ring",
  "gps-bus-stops-circle",
  "gps-bus-stops-order",
  "gps-bus-stops-label",
] as const;

const STOP_INTERACTIVE_LAYER_IDS = [
  "gps-bus-stops-circle",
  "gps-bus-stops-order",
] as const;

function findRouteBeforeId(map: maplibregl.Map): string | undefined {
  for (const id of STOP_LAYER_ANCHOR_IDS) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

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
  vehicles = EMPTY_VEHICLES,
  isRushHour = false,
  hotspots = THUDUC_HOTSPOTS,
  paddingLayout = DEFAULT_PADDING_LAYOUT,
  fitSelectedTrigger = 0,
  disableAutoFit = false,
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

  const congestedFeatureCollection = useMemo<
    FeatureCollection<LineString, CongestedRouteLineProperties>
  >(
    () =>
      buildCongestedRouteFeatures({
        routes,
        vehicles,
        isRushHour,
        hotspots,
        selectedTripId,
      }),
    [routes, vehicles, isRushHour, hotspots, selectedTripId],
  );

  const congestedFeatureCollectionRef = useRef(congestedFeatureCollection);
  congestedFeatureCollectionRef.current = congestedFeatureCollection;
  const lastAppliedCongestedRef = useRef<FeatureCollection<
    LineString,
    CongestedRouteLineProperties
  > | null>(null);

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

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

    if (!map.getSource(ROUTES_CONGESTED_SOURCE_ID)) {
      const initialCongested = congestedFeatureCollectionRef.current;
      map.addSource(ROUTES_CONGESTED_SOURCE_ID, {
        type: "geojson",
        data: initialCongested,
      });
      lastAppliedCongestedRef.current = initialCongested;
    }

    const secondaryColor = theme === "dark" ? "#94a3b8" : "#64748b";
    const secondaryOpacity = selectedTripId ? 0.36 : 0.64;
    const secondaryCongestedOpacity = selectedTripId ? 0.55 : 0.82;
    const activeCasingColor = theme === "dark" ? "#0b1120" : "#ffffff";
    const congestedStripeColor = theme === "dark" ? "#fecaca" : "#7f1d1d";
    const congestedStripeOpacity = theme === "dark" ? 0.45 : 0.55;
    const beforeId = findRouteBeforeId(map);

    const secondaryLineWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      2.2,
      14,
      3.5,
      17,
      5.5,
    ];
    const secondaryCongestedWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      2.7,
      14,
      4,
      17,
      6,
    ];
    const activeCasingWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      6.5,
      14,
      9.5,
      17,
      13,
    ];
    const activeCoreWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      3.5,
      14,
      5.5,
      17,
      8,
    ];
    const activeCongestedCasingWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      6.5,
      14,
      8.5,
      17,
      11,
    ];
    const activeCongestedCoreWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      4.5,
      14,
      6.5,
      17,
      9,
    ];
    const activeCongestedStripeWidthExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      2,
      14,
      3,
      17,
      4.2,
    ];
    const activeArrowSizeExpr: maplibregl.ExpressionSpecification = [
      "interpolate",
      ["linear"],
      ["zoom"],
      11,
      0.72,
      14,
      0.9,
      17,
      1.08,
    ];

    // 1. Secondary free-flow routes
    if (!map.getLayer(ROUTES_SECONDARY_LAYER_ID)) {
      map.addLayer(
        {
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
            "line-width": secondaryLineWidthExpr,
            "line-opacity": secondaryOpacity,
          },
        },
        beforeId,
      );
    } else {
      map.setPaintProperty(ROUTES_SECONDARY_LAYER_ID, "line-color", secondaryColor);
      map.setPaintProperty(ROUTES_SECONDARY_LAYER_ID, "line-opacity", secondaryOpacity);
    }

    // 2. Secondary congested crimson segments
    if (!map.getLayer(ROUTES_SECONDARY_CONGESTED_LAYER_ID)) {
      map.addLayer(
        {
          id: ROUTES_SECONDARY_CONGESTED_LAYER_ID,
          type: "line",
          source: ROUTES_CONGESTED_SOURCE_ID,
          filter: ["!=", ["get", "isSelected"], true],
          layout: {
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": "#dc2626",
            "line-width": secondaryCongestedWidthExpr,
            "line-opacity": secondaryCongestedOpacity,
          },
        },
        beforeId,
      );
    } else {
      map.setPaintProperty(
        ROUTES_SECONDARY_CONGESTED_LAYER_ID,
        "line-opacity",
        secondaryCongestedOpacity,
      );
    }

    // 3. Active route casing
    if (!map.getLayer(ROUTES_ACTIVE_CASING_LAYER_ID)) {
      map.addLayer(
        {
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
            "line-width": activeCasingWidthExpr,
            "line-opacity": 0.94,
          },
        },
        beforeId,
      );
    } else {
      map.setPaintProperty(ROUTES_ACTIVE_CASING_LAYER_ID, "line-color", activeCasingColor);
    }

    // 4. Active route FPT Orange core
    if (!map.getLayer(ROUTES_ACTIVE_CORE_LAYER_ID)) {
      map.addLayer(
        {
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
            "line-width": activeCoreWidthExpr,
            "line-opacity": 1,
          },
        },
        beforeId,
      );
    }

    // 5. Active congested segment casing (crisp visual break from #f37021)
    if (!map.getLayer(ROUTES_ACTIVE_CONGESTED_CASING_LAYER_ID)) {
      map.addLayer(
        {
          id: ROUTES_ACTIVE_CONGESTED_CASING_LAYER_ID,
          type: "line",
          source: ROUTES_CONGESTED_SOURCE_ID,
          filter: ["==", ["get", "isSelected"], true],
          layout: {
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": activeCasingColor,
            "line-width": activeCongestedCasingWidthExpr,
            "line-opacity": 0.96,
          },
        },
        beforeId,
      );
    } else {
      map.setPaintProperty(
        ROUTES_ACTIVE_CONGESTED_CASING_LAYER_ID,
        "line-color",
        activeCasingColor,
      );
    }

    // 6. Active congested crimson core
    if (!map.getLayer(ROUTES_ACTIVE_CONGESTED_CORE_LAYER_ID)) {
      map.addLayer(
        {
          id: ROUTES_ACTIVE_CONGESTED_CORE_LAYER_ID,
          type: "line",
          source: ROUTES_CONGESTED_SOURCE_ID,
          filter: ["==", ["get", "isSelected"], true],
          layout: {
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": "#dc2626",
            "line-width": activeCongestedCoreWidthExpr,
            "line-opacity": 1,
          },
        },
        beforeId,
      );
    }

    // 7. Active congested slow-traffic stripe texture (projector-safe contrast vs #f37021)
    if (!map.getLayer(ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID)) {
      map.addLayer(
        {
          id: ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID,
          type: "line",
          source: ROUTES_CONGESTED_SOURCE_ID,
          filter: ["==", ["get", "isSelected"], true],
          layout: {
            "line-cap": "butt",
            "line-join": "round",
          },
          paint: {
            "line-color": congestedStripeColor,
            "line-width": activeCongestedStripeWidthExpr,
            "line-opacity": congestedStripeOpacity,
            "line-dasharray": [1.5, 2.5],
          },
        },
        beforeId,
      );
    } else {
      map.setPaintProperty(
        ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID,
        "line-color",
        congestedStripeColor,
      );
      map.setPaintProperty(
        ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID,
        "line-opacity",
        congestedStripeOpacity,
      );
    }

    // 8. Active directional arrows (always above congested crimson & stripe, below stops)
    if (!map.getLayer(ROUTES_ACTIVE_ARROWS_LAYER_ID) && map.hasImage(ROUTE_ARROW_IMAGE_ID)) {
      map.addLayer(
        {
          id: ROUTES_ACTIVE_ARROWS_LAYER_ID,
          type: "symbol",
          source: ROUTES_SOURCE_ID,
          filter: ["==", ["get", "isSelected"], true],
          layout: {
            "symbol-placement": "line",
            "symbol-spacing": 88,
            "icon-image": ROUTE_ARROW_IMAGE_ID,
            "icon-size": activeArrowSizeExpr,
            "icon-rotation-alignment": "map",
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        },
        beforeId,
      );
    }
  }, [map, styleVersion, styleReady, theme, selectedTripId, featureCollection]);

  // Dedicated congested GeoJSON sync: avoids re-uploading full route geometry on 400ms vehicle ticks
  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;
    const congestedSource = map.getSource(ROUTES_CONGESTED_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    if (!congestedSource) return;

    const prev = lastAppliedCongestedRef.current;
    if (prev === congestedFeatureCollection) return;
    if (
      prev !== null &&
      prev.features.length === 0 &&
      congestedFeatureCollection.features.length === 0
    ) {
      lastAppliedCongestedRef.current = congestedFeatureCollection;
      return;
    }

    congestedSource.setData(congestedFeatureCollection);
    lastAppliedCongestedRef.current = congestedFeatureCollection;
  }, [map, styleVersion, styleReady, congestedFeatureCollection]);

  // Clean up route layers & sources if component unmounts while map stays alive
  useEffect(() => {
    if (!map) return;
    return () => {
      try {
        if (!map.getStyle()) return;
        for (const id of [
          ROUTES_ACTIVE_ARROWS_LAYER_ID,
          ROUTES_ACTIVE_CONGESTED_STRIPE_LAYER_ID,
          ROUTES_ACTIVE_CONGESTED_CORE_LAYER_ID,
          ROUTES_ACTIVE_CONGESTED_CASING_LAYER_ID,
          ROUTES_ACTIVE_CORE_LAYER_ID,
          ROUTES_ACTIVE_CASING_LAYER_ID,
          ROUTES_SECONDARY_CONGESTED_LAYER_ID,
          ROUTES_SECONDARY_LAYER_ID,
        ]) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        if (map.getSource(ROUTES_CONGESTED_SOURCE_ID)) {
          map.removeSource(ROUTES_CONGESTED_SOURCE_ID);
        }
        if (map.getSource(ROUTES_SOURCE_ID)) {
          map.removeSource(ROUTES_SOURCE_ID);
        }
      } catch {
        // Map may already be destroyed during parent unmount
      }
    };
  }, [map]);

  // Click and hover affordances on route polylines (yields to stops on top & deduplicates overlapping hits)
  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    let lastHandledEvent: Event | null = null;
    const interactiveIds = [
      ROUTES_ACTIVE_CONGESTED_CORE_LAYER_ID,
      ROUTES_ACTIVE_CORE_LAYER_ID,
      ROUTES_SECONDARY_CONGESTED_LAYER_ID,
      ROUTES_SECONDARY_LAYER_ID,
    ];

    const handleRouteClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (!onSelectRouteRef.current) return;
      if (event.originalEvent && event.originalEvent === lastHandledEvent) return;

      const activeStopLayers = STOP_INTERACTIVE_LAYER_IDS.filter((id) =>
        Boolean(map.getLayer(id)),
      );
      if (
        activeStopLayers.length > 0 &&
        map.queryRenderedFeatures(event.point, { layers: activeStopLayers }).length > 0
      ) {
        return;
      }

      const routeLayers = interactiveIds.filter((id) => Boolean(map.getLayer(id)));
      const hits =
        routeLayers.length > 0
          ? map.queryRenderedFeatures(event.point, { layers: routeLayers })
          : event.features ?? [];
      const topFeature = hits[0] ?? event.features?.[0];
      const tripId = topFeature?.properties?.tripId;
      if (typeof tripId === "string" && tripId.length > 0) {
        if (event.originalEvent) {
          lastHandledEvent = event.originalEvent;
        }
        onSelectRouteRef.current(tripId);
      }
    };

    const handleMouseEnter = () => {
      if (!onSelectRouteRef.current) return;
      map.getCanvas().style.cursor = "pointer";
    };

    const handleMouseLeave = (event: maplibregl.MapLayerMouseEvent) => {
      if (!onSelectRouteRef.current) return;
      const cursorLayers = [...interactiveIds, ...STOP_INTERACTIVE_LAYER_IDS].filter((id) =>
        Boolean(map.getLayer(id)),
      );
      if (
        cursorLayers.length > 0 &&
        map.queryRenderedFeatures(event.point, { layers: cursorLayers }).length > 0
      ) {
        return;
      }
      map.getCanvas().style.cursor = "";
    };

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

  // Dynamic panel-aware fitBounds on route selection, explicit trigger, or first geometry arrival
  const paddingLayoutRef = useRef<MapPaddingLayout>(paddingLayout);
  paddingLayoutRef.current = paddingLayout;
  const lastFittedKeyRef = useRef<string | null>(null);

  const selectedRoute = useMemo(
    () =>
      selectedTripId
        ? routes.find((route) => route.tripId === selectedTripId) ?? null
        : null,
    [routes, selectedTripId],
  );
  const hasSelectedGeometry = Boolean(selectedRoute && selectedRoute.coordinates.length >= 2);

  useEffect(() => {
    if (disableAutoFit || !map || !selectedTripId || !selectedRoute || !hasSelectedGeometry) {
      if (!selectedTripId) {
        lastFittedKeyRef.current = null;
      }
      return;
    }

    const fitKey = `${selectedTripId}|${fitSelectedTrigger}`;
    if (lastFittedKeyRef.current === fitKey) return;
    lastFittedKeyRef.current = fitKey;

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
      padding: computeMapFitBoundsPadding(paddingLayoutRef.current),
      duration: reducedMotion ? 0 : 650,
      maxZoom: 15.2,
    });
  }, [
    disableAutoFit,
    map,
    selectedTripId,
    selectedRoute,
    hasSelectedGeometry,
    fitSelectedTrigger,
  ]);

  return null;
}
