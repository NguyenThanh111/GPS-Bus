"use client";

import type { Feature, FeatureCollection, Point } from "geojson";
import type * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import { useMapContext } from "@/components/map/MapCanvas";
import type { StopKind } from "@/types/telemetry";

export const STOPS_SOURCE_ID = "gps-bus-stops-source";
export const STOPS_CAMPUS_HALO_LAYER_ID = "gps-bus-stops-campus-halo";
export const STOPS_METRO_RING_LAYER_ID = "gps-bus-stops-metro-ring";
export const STOPS_CIRCLE_LAYER_ID = "gps-bus-stops-circle";
export const STOPS_ORDER_LAYER_ID = "gps-bus-stops-order";
export const STOPS_LABEL_LAYER_ID = "gps-bus-stops-label";

export interface MapStopRenderItem {
  locationId: string;
  name: string;
  kind: StopKind;
  lat: number;
  lng: number;
  stopOrder?: number | null;
  isSelected?: boolean;
  isOnSelectedRoute?: boolean;
}

export interface StopLayerProps {
  stops: readonly MapStopRenderItem[];
  onSelectStop?: (stop: MapStopRenderItem) => void;
}

interface StopFeatureProperties {
  locationId: string;
  name: string;
  kind: StopKind;
  stopOrderLabel: string;
  isSelected: boolean;
  isOnSelectedRoute: boolean;
}

export function StopLayer({ stops, onSelectStop }: StopLayerProps) {
  const { map, styleVersion, styleReady, theme } = useMapContext();
  const stopsByIdRef = useRef<Map<string, MapStopRenderItem>>(new Map());
  const onSelectStopRef = useRef(onSelectStop);
  onSelectStopRef.current = onSelectStop;

  const featureCollection = useMemo<FeatureCollection<Point, StopFeatureProperties>>(() => {
    const byId = new Map<string, MapStopRenderItem>();
    const features: Feature<Point, StopFeatureProperties>[] = [];

    for (const stop of stops) {
      byId.set(stop.locationId, stop);
      const hasOrder =
        typeof stop.stopOrder === "number" &&
        Number.isInteger(stop.stopOrder) &&
        stop.stopOrder >= 1;

      features.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [stop.lng, stop.lat],
        },
        properties: {
          locationId: stop.locationId,
          name: stop.name,
          kind: stop.kind,
          stopOrderLabel: hasOrder ? String(stop.stopOrder) : "",
          isSelected: Boolean(stop.isSelected),
          isOnSelectedRoute: Boolean(stop.isOnSelectedRoute),
        },
      });
    }

    stopsByIdRef.current = byId;
    return {
      type: "FeatureCollection",
      features,
    };
  }, [stops]);

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    const existingSource = map.getSource(STOPS_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;

    if (existingSource) {
      existingSource.setData(featureCollection);
    } else {
      map.addSource(STOPS_SOURCE_ID, {
        type: "geojson",
        data: featureCollection,
      });
    }

    const isDark = theme === "dark";
    const pickupFill = isDark ? "#0f172a" : "#ffffff";
    const metroFill = isDark ? "#1e293b" : "#0f172a";
    const metroRingStroke = isDark ? "#e2e8f0" : "#0f172a";
    const pickupStrokeMuted = isDark ? "#94a3b8" : "#475569";
    const labelColor = isDark ? "#f8fafc" : "#0f172a";
    const labelHalo = isDark ? "#0b1120" : "#ffffff";

    // Soft outer FPT Orange halo for Campus & currently selected stop
    if (!map.getLayer(STOPS_CAMPUS_HALO_LAYER_ID)) {
      map.addLayer({
        id: STOPS_CAMPUS_HALO_LAYER_ID,
        type: "circle",
        source: STOPS_SOURCE_ID,
        filter: [
          "any",
          ["==", ["get", "kind"], "CAMPUS"],
          ["==", ["get", "isSelected"], true],
        ],
        paint: {
          "circle-radius": ["case", ["==", ["get", "isSelected"], true], 20, 17],
          "circle-color": "#f37021",
          "circle-opacity": ["case", ["==", ["get", "isSelected"], true], 0.24, 0.16],
        },
      });
    }

    // Concentric transit ring distinguishing METRO_STATION stops
    if (!map.getLayer(STOPS_METRO_RING_LAYER_ID)) {
      map.addLayer({
        id: STOPS_METRO_RING_LAYER_ID,
        type: "circle",
        source: STOPS_SOURCE_ID,
        filter: ["==", ["get", "kind"], "METRO_STATION"],
        paint: {
          "circle-radius": ["case", ["==", ["get", "isSelected"], true], 14.5, 13],
          "circle-color": "rgba(15, 23, 42, 0)",
          "circle-stroke-width": 2,
          "circle-stroke-color": metroRingStroke,
          "circle-stroke-opacity": 0.85,
        },
      });
    } else {
      map.setPaintProperty(STOPS_METRO_RING_LAYER_ID, "circle-stroke-color", metroRingStroke);
    }

    // Main stop marker circle differentiated across PICKUP_POINT, METRO_STATION, CAMPUS
    const circleFillExpr: maplibregl.ExpressionSpecification = [
      "match",
      ["get", "kind"],
      "CAMPUS",
      "#f37021",
      "METRO_STATION",
      metroFill,
      pickupFill,
    ];
    const circleStrokeExpr: maplibregl.ExpressionSpecification = [
      "case",
      ["==", ["get", "isSelected"], true],
      "#f37021",
      ["==", ["get", "kind"], "CAMPUS"],
      "#ffffff",
      ["==", ["get", "kind"], "METRO_STATION"],
      "#f37021",
      ["==", ["get", "isOnSelectedRoute"], true],
      "#f37021",
      pickupStrokeMuted,
    ];

    if (!map.getLayer(STOPS_CIRCLE_LAYER_ID)) {
      map.addLayer({
        id: STOPS_CIRCLE_LAYER_ID,
        type: "circle",
        source: STOPS_SOURCE_ID,
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "isSelected"], true],
            11.5,
            ["==", ["get", "kind"], "CAMPUS"],
            10.5,
            ["==", ["get", "kind"], "METRO_STATION"],
            9.5,
            8.5,
          ],
          "circle-color": circleFillExpr,
          "circle-stroke-width": 2.5,
          "circle-stroke-color": circleStrokeExpr,
        },
      });
    } else {
      map.setPaintProperty(STOPS_CIRCLE_LAYER_ID, "circle-color", circleFillExpr);
      map.setPaintProperty(STOPS_CIRCLE_LAYER_ID, "circle-stroke-color", circleStrokeExpr);
    }

    // stopOrder numeric badge centered inside stop circle (Noto Sans Bold mandatory for OpenFreeMap)
    const orderTextColorExpr: maplibregl.ExpressionSpecification = [
      "match",
      ["get", "kind"],
      "CAMPUS",
      "#ffffff",
      "METRO_STATION",
      "#f8fafc",
      isDark ? "#f8fafc" : "#0f172a",
    ];

    if (!map.getLayer(STOPS_ORDER_LAYER_ID)) {
      map.addLayer({
        id: STOPS_ORDER_LAYER_ID,
        type: "symbol",
        source: STOPS_SOURCE_ID,
        filter: ["!=", ["get", "stopOrderLabel"], ""],
        layout: {
          "text-field": ["get", "stopOrderLabel"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 10,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": orderTextColorExpr,
        },
      });
    } else {
      map.setPaintProperty(STOPS_ORDER_LAYER_ID, "text-color", orderTextColorExpr);
    }

    // Stop name label positioned cleanly below the circle (Noto Sans Bold mandatory)
    if (!map.getLayer(STOPS_LABEL_LAYER_ID)) {
      map.addLayer({
        id: STOPS_LABEL_LAYER_ID,
        type: "symbol",
        source: STOPS_SOURCE_ID,
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 11,
          "text-offset": [0, 1.45],
          "text-anchor": "top",
          "text-max-width": 11,
          "text-optional": true,
        },
        paint: {
          "text-color": labelColor,
          "text-halo-color": labelHalo,
          "text-halo-width": 1.6,
        },
      });
    } else {
      map.setPaintProperty(STOPS_LABEL_LAYER_ID, "text-color", labelColor);
      map.setPaintProperty(STOPS_LABEL_LAYER_ID, "text-halo-color", labelHalo);
    }
  }, [map, styleVersion, styleReady, theme, featureCollection]);

  // Clean up stop layers & source if component unmounts while map stays alive
  useEffect(() => {
    if (!map) return;
    return () => {
      try {
        if (!map.getStyle()) return;
        for (const id of [
          STOPS_LABEL_LAYER_ID,
          STOPS_ORDER_LAYER_ID,
          STOPS_CIRCLE_LAYER_ID,
          STOPS_METRO_RING_LAYER_ID,
          STOPS_CAMPUS_HALO_LAYER_ID,
        ]) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        if (map.getSource(STOPS_SOURCE_ID)) {
          map.removeSource(STOPS_SOURCE_ID);
        }
      } catch {
        // Map may already be destroyed during parent unmount
      }
    };
  }, [map]);

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    const handleStopClick = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      const locationId = feature?.properties?.locationId;
      if (typeof locationId !== "string") return;
      const stop = stopsByIdRef.current.get(locationId);
      if (stop) {
        onSelectStopRef.current?.(stop);
      }
    };

    const handleMouseEnter = () => {
      map.getCanvas().style.cursor = "pointer";
    };

    const handleMouseLeave = () => {
      map.getCanvas().style.cursor = "";
    };

    // Listen on the circle layer only (it encloses the centered stopOrder glyph, preventing double-fire)
    map.on("click", STOPS_CIRCLE_LAYER_ID, handleStopClick);
    map.on("mouseenter", STOPS_CIRCLE_LAYER_ID, handleMouseEnter);
    map.on("mouseleave", STOPS_CIRCLE_LAYER_ID, handleMouseLeave);

    return () => {
      map.off("click", STOPS_CIRCLE_LAYER_ID, handleStopClick);
      map.off("mouseenter", STOPS_CIRCLE_LAYER_ID, handleMouseEnter);
      map.off("mouseleave", STOPS_CIRCLE_LAYER_ID, handleMouseLeave);
    };
  }, [map, styleVersion, styleReady]);

  return null;
}
