"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect, useMemo } from "react";
import {
  createHotspotPolygon,
  createHotspotsFeatureCollection,
  THUDUC_HOTSPOTS,
} from "@/data/thuduc-hotspots";
import { useMapContext } from "@/components/map/MapCanvas";
import type { TrafficHotspot } from "@/types/telemetry";

// Alias matching task spec while reusing canonical 64-vertex Turf circle builder
export const createHotspotCirclePolygon = createHotspotPolygon;

export const HOTSPOT_SOURCE_ID = "gps-bus-hotspots-source";
export const HOTSPOT_FILL_LAYER_ID = "gps-bus-hotspots-fill";
export const HOTSPOT_OUTLINE_LAYER_ID = "gps-bus-hotspots-outline";
export const HOTSPOT_LABEL_LAYER_ID = "gps-bus-hotspots-label";

// Deterministic z-order anchors: hotspots always stay beneath routes and stops
const ABOVE_HOTSPOT_LAYER_IDS = [
  "gps-bus-routes-secondary",
  "gps-bus-routes-secondary-congested",
  "gps-bus-routes-active-casing",
  "gps-bus-routes-active-core",
  "gps-bus-routes-active-congested-casing",
  "gps-bus-routes-active-congested-core",
  "gps-bus-routes-active-congested-stripe",
  "gps-bus-routes-active-arrows",
  "gps-bus-stops-campus-halo",
  "gps-bus-stops-metro-ring",
  "gps-bus-stops-circle",
  "gps-bus-stops-order",
  "gps-bus-stops-label",
] as const;

function findHotspotBeforeId(map: maplibregl.Map): string | undefined {
  for (const id of ABOVE_HOTSPOT_LAYER_IDS) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

export interface HotspotLayerProps {
  isRushHour: boolean;
  hotspots?: readonly TrafficHotspot[];
}

export function HotspotLayer({
  isRushHour,
  hotspots = THUDUC_HOTSPOTS,
}: HotspotLayerProps) {
  const { map, styleVersion, styleReady, theme } = useMapContext();

  const featureCollection = useMemo(
    () => createHotspotsFeatureCollection(hotspots),
    [hotspots],
  );

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    const visibility = isRushHour ? "visible" : "none";
    const baseFillOpacity = theme === "dark" ? 0.2 : 0.14;
    const labelColor = theme === "dark" ? "#fca5a5" : "#b91c1c";
    const haloColor = theme === "dark" ? "#0b1120" : "#ffffff";

    const existingSource = map.getSource(HOTSPOT_SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;

    if (existingSource) {
      existingSource.setData(featureCollection);
    } else {
      map.addSource(HOTSPOT_SOURCE_ID, {
        type: "geojson",
        data: featureCollection,
      });
    }

    const beforeId = findHotspotBeforeId(map);

    if (!map.getLayer(HOTSPOT_FILL_LAYER_ID)) {
      map.addLayer(
        {
          id: HOTSPOT_FILL_LAYER_ID,
          type: "fill",
          source: HOTSPOT_SOURCE_ID,
          layout: {
            visibility,
          },
          paint: {
            "fill-color": "#dc2626",
            "fill-opacity": baseFillOpacity,
            "fill-opacity-transition": { duration: 280, delay: 0 },
          },
        },
        beforeId,
      );
    } else {
      map.setLayoutProperty(HOTSPOT_FILL_LAYER_ID, "visibility", visibility);
      map.setPaintProperty(HOTSPOT_FILL_LAYER_ID, "fill-opacity", baseFillOpacity);
    }

    if (!map.getLayer(HOTSPOT_OUTLINE_LAYER_ID)) {
      map.addLayer(
        {
          id: HOTSPOT_OUTLINE_LAYER_ID,
          type: "line",
          source: HOTSPOT_SOURCE_ID,
          layout: {
            visibility,
          },
          paint: {
            "line-color": "#dc2626",
            "line-width": 2,
            "line-opacity": 0.72,
            "line-dasharray": [3, 2],
          },
        },
        beforeId,
      );
    } else {
      map.setLayoutProperty(HOTSPOT_OUTLINE_LAYER_ID, "visibility", visibility);
    }

    if (!map.getLayer(HOTSPOT_LABEL_LAYER_ID)) {
      map.addLayer(
        {
          id: HOTSPOT_LABEL_LAYER_ID,
          type: "symbol",
          source: HOTSPOT_SOURCE_ID,
          layout: {
            visibility,
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Bold"],
            "text-size": 11,
            "text-max-width": 12,
            "text-allow-overlap": false,
          },
          paint: {
            "text-color": labelColor,
            "text-halo-color": haloColor,
            "text-halo-width": 1.6,
          },
        },
        beforeId,
      );
    } else {
      map.setLayoutProperty(HOTSPOT_LABEL_LAYER_ID, "visibility", visibility);
      map.setPaintProperty(HOTSPOT_LABEL_LAYER_ID, "text-color", labelColor);
      map.setPaintProperty(HOTSPOT_LABEL_LAYER_ID, "text-halo-color", haloColor);
    }
  }, [map, styleVersion, styleReady, theme, isRushHour, featureCollection]);

  // Clean up hotspot layers & source if component unmounts while map stays alive
  useEffect(() => {
    if (!map) return;
    return () => {
      try {
        if (!map.getStyle()) return;
        for (const id of [
          HOTSPOT_LABEL_LAYER_ID,
          HOTSPOT_OUTLINE_LAYER_ID,
          HOTSPOT_FILL_LAYER_ID,
        ]) {
          if (map.getLayer(id)) map.removeLayer(id);
        }
        if (map.getSource(HOTSPOT_SOURCE_ID)) {
          map.removeSource(HOTSPOT_SOURCE_ID);
        }
      } catch {
        // Map may already be destroyed during parent unmount
      }
    };
  }, [map]);

  // Subtle restrained 2s fill-opacity pulse while rush hour is active (respects prefers-reduced-motion)
  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0 || !isRushHour) return;
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const lowOpacity = theme === "dark" ? 0.16 : 0.11;
    const highOpacity = theme === "dark" ? 0.25 : 0.19;
    let elevated = false;

    const timer = window.setInterval(() => {
      if (!map.getLayer(HOTSPOT_FILL_LAYER_ID)) return;
      elevated = !elevated;
      map.setPaintProperty(
        HOTSPOT_FILL_LAYER_ID,
        "fill-opacity",
        elevated ? highOpacity : lowOpacity,
      );
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [map, styleVersion, styleReady, theme, isRushHour]);

  return null;
}
