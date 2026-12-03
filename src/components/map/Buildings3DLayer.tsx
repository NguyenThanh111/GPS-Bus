"use client";

import type * as maplibregl from "maplibre-gl";
import { useEffect } from "react";
import { useMapContext } from "@/components/map/MapCanvas";

export const BUILDINGS_3D_LAYER_ID = "gps-bus-buildings-3d";
const OPENMAPTILES_SOURCE_ID = "openmaptiles";

const TRANSIT_ANCHOR_LAYER_IDS = [
  "gps-bus-routes-secondary",
  "gps-bus-routes-secondary-congested",
  "gps-bus-routes-active-casing",
  "gps-bus-routes-active-core",
  "gps-bus-stops-campus-halo",
  "gps-bus-stops-circle",
  "gps-bus-3d-vehicles",
] as const;

export interface Buildings3DLayerProps {
  enabled: boolean;
}

function findBuildingsBeforeId(map: maplibregl.Map): string | undefined {
  for (const id of TRANSIT_ANCHOR_LAYER_IDS) {
    if (map.getLayer(id)) return id;
  }

  const layers = map.getStyle()?.layers ?? [];
  for (const layer of layers) {
    if (
      layer.type === "symbol" &&
      layer.layout &&
      "text-field" in layer.layout &&
      layer.layout["text-field"] !== undefined
    ) {
      return layer.id;
    }
  }

  return undefined;
}

export function Buildings3DLayer({ enabled }: Buildings3DLayerProps) {
  const { map, styleVersion, styleReady, theme } = useMapContext();

  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    if (!enabled) {
      if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
        map.removeLayer(BUILDINGS_3D_LAYER_ID);
      }
      return;
    }

    if (!map.getSource(OPENMAPTILES_SOURCE_ID)) {
      return;
    }

    const isDark = theme === "dark";
    const fillColorExpr: maplibregl.ExpressionSpecification = isDark
      ? [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "render_height"], ["get", "height"], 10],
          0,
          "#1e293b",
          24,
          "#273549",
          60,
          "#334155",
        ]
      : [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "render_height"], ["get", "height"], 10],
          0,
          "#e2e8f0",
          24,
          "#d5dee8",
          60,
          "#cbd5e1",
        ];
    const fillOpacity = isDark ? 0.82 : 0.78;

    if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
      map.setPaintProperty(BUILDINGS_3D_LAYER_ID, "fill-extrusion-color", fillColorExpr);
      map.setPaintProperty(BUILDINGS_3D_LAYER_ID, "fill-extrusion-opacity", fillOpacity);
      return;
    }

    const beforeId = findBuildingsBeforeId(map);

    map.addLayer(
      {
        id: BUILDINGS_3D_LAYER_ID,
        type: "fill-extrusion",
        source: OPENMAPTILES_SOURCE_ID,
        "source-layer": "building",
        minzoom: 13.5,
        paint: {
          "fill-extrusion-color": fillColorExpr,
          "fill-extrusion-height": [
            "interpolate",
            ["linear"],
            ["zoom"],
            13.5,
            0,
            14.1,
            ["coalesce", ["get", "render_height"], ["get", "height"], 10],
          ],
          "fill-extrusion-base": [
            "interpolate",
            ["linear"],
            ["zoom"],
            13.5,
            0,
            14.1,
            ["coalesce", ["get", "render_min_height"], 0],
          ],
          "fill-extrusion-opacity": fillOpacity,
          "fill-extrusion-vertical-gradient": true,
        },
      },
      beforeId,
    );
  }, [map, styleVersion, styleReady, theme, enabled]);

  useEffect(() => {
    if (!map) return;
    return () => {
      try {
        if (!map.getStyle()) return;
        if (map.getLayer(BUILDINGS_3D_LAYER_ID)) {
          map.removeLayer(BUILDINGS_3D_LAYER_ID);
        }
      } catch {
        // Map may already be torn down on unmount
      }
    };
  }, [map]);

  return null;
}
