"use client";

import * as maplibregl from "maplibre-gl";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { applyVietnamSovereigntyOverlay } from "@/lib/vietnamMapOverlay";

export type MapTheme = "light" | "dark";
export type MapViewMode = "2d" | "3d";

// Keyless OpenFreeMap vector styles ("positron" light & "dark" radar)
export const MAP_STYLES: Readonly<Record<MapTheme, string>> = {
  light: "https://tiles.openfreemap.org/styles/positron",
  dark: "https://tiles.openfreemap.org/styles/dark",
};

export const THUDUC_MAP_CENTER: readonly [number, number] = [106.7985, 10.848];
export const DEFAULT_MAP_ZOOM = 12.6;
// Strict HCMC / Thu Duc service bounds (~22km around FPTU Campus) covering all F-BUS corridors
export const FBUS_SERVICE_MAX_BOUNDS: readonly [
  readonly [number, number],
  readonly [number, number],
] = [
  [106.62, 10.70],
  [106.92, 10.95],
];
export const FBUS_MIN_ZOOM = 11.5;
export const FBUS_MAX_ZOOM = 20.2;

let maplibreWorkerConfigured = false;

function ensureMapLibreWorkerUrl(): void {
  if (maplibreWorkerConfigured || typeof window === "undefined") return;
  try {
    const workerUrl = new URL(
      "maplibre-gl/dist/maplibre-gl-worker.mjs",
      import.meta.url,
    ).toString();
    maplibregl.setWorkerUrl(workerUrl);
    maplibreWorkerConfigured = true;
  } catch {
    // Fallback to MapLibre default worker resolution if bundler does not rewrite asset URLs
  }
}

export interface MapPaddingLayout {
  sidebarOpen: boolean;
  dockExpanded: boolean;
  isMobile: boolean;
}

export function computeMapFitBoundsPadding(
  layout: MapPaddingLayout,
): maplibregl.PaddingOptions {
  if (layout.isMobile) {
    return {
      top: 72,
      right: 24,
      bottom: layout.dockExpanded ? 240 : 104,
      left: 24,
    };
  }

  return {
    top: 84,
    right: 48,
    bottom: layout.dockExpanded ? 260 : 88,
    left: layout.sidebarOpen ? 392 : 48,
  };
}

export interface MapContextValue {
  map: maplibregl.Map | null;
  styleVersion: number;
  styleReady: boolean;
  theme: MapTheme;
}

const MapContext = createContext<MapContextValue | null>(null);

export function useMapContext(): MapContextValue {
  const ctx = useContext(MapContext);
  if (!ctx) {
    throw new Error("useMapContext must be used inside <MapCanvas>");
  }
  return ctx;
}

export interface MapCanvasProps {
  theme?: MapTheme;
  initialCenter?: readonly [number, number];
  initialZoom?: number;
  initialPitch?: number;
  initialBearing?: number;
  showNavigationControl?: boolean;
  controlPosition?: maplibregl.ControlPosition;
  className?: string;
  onMapReady?: (map: maplibregl.Map) => void;
  onBackgroundClick?: () => void;
  children?: ReactNode;
}

export function MapCanvas({
  theme = "light",
  initialCenter = THUDUC_MAP_CENTER,
  initialZoom = DEFAULT_MAP_ZOOM,
  initialPitch = 0,
  initialBearing = 0,
  showNavigationControl = true,
  controlPosition = "top-right",
  className = "",
  onMapReady,
  onBackgroundClick,
  children,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const appliedThemeRef = useRef<MapTheme>(theme);
  const pendingCameraRef = useRef<{
    center: maplibregl.LngLat;
    zoom: number;
    bearing: number;
    pitch: number;
  } | null>(null);
  const onMapReadyRef = useRef(onMapReady);
  onMapReadyRef.current = onMapReady;
  const onBackgroundClickRef = useRef(onBackgroundClick);
  onBackgroundClickRef.current = onBackgroundClick;

  const [mapInstance, setMapInstance] = useState<maplibregl.Map | null>(null);
  const [styleVersion, setStyleVersion] = useState(0);
  const [styleReady, setStyleReady] = useState(false);

  // Mount MapLibre instance once; style swaps happen via map.setStyle() below
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    ensureMapLibreWorkerUrl();

    const map = new maplibregl.Map({
      container,
      style: MAP_STYLES[appliedThemeRef.current],
      center: [initialCenter[0], initialCenter[1]],
      zoom: initialZoom,
      minZoom: FBUS_MIN_ZOOM,
      maxZoom: FBUS_MAX_ZOOM,
      maxBounds: [
        [FBUS_SERVICE_MAX_BOUNDS[0][0], FBUS_SERVICE_MAX_BOUNDS[0][1]],
        [FBUS_SERVICE_MAX_BOUNDS[1][0], FBUS_SERVICE_MAX_BOUNDS[1][1]],
      ],
      pitch: initialPitch,
      bearing: initialBearing,
      maxPitch: 74,
      fadeDuration: 0,
      maxTileCacheSize: 64,
      pixelRatio:
        typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 1.5) : 1,
      attributionControl: { compact: true },
    });

    mapRef.current = map;

    if (showNavigationControl) {
      map.addControl(
        new maplibregl.NavigationControl({
          showCompass: true,
          showZoom: true,
          visualizePitch: true,
        }),
        controlPosition,
      );
    }

    const handleStyleLoad = () => {
      applyVietnamSovereigntyOverlay(map, appliedThemeRef.current);
      if (pendingCameraRef.current) {
        const saved = pendingCameraRef.current;
        pendingCameraRef.current = null;
        map.jumpTo({
          center: saved.center,
          zoom: saved.zoom,
          bearing: saved.bearing,
          pitch: saved.pitch,
        });
      }
      setStyleReady(true);
      setStyleVersion((version) => version + 1);
    };

    const handleCanvasClick = (event: maplibregl.MapMouseEvent) => {
      if (!map.getStyle()) return;
      const interactiveLayers = [
        "gps-bus-stops-circle",
        "gps-bus-stops-order",
        "gps-bus-routes-active-congested-core",
        "gps-bus-routes-active-congested-casing",
        "gps-bus-routes-active-core",
        "gps-bus-routes-active-casing",
        "gps-bus-routes-secondary-congested",
        "gps-bus-routes-secondary",
      ].filter((layerId) => Boolean(map.getLayer(layerId)));

      if (interactiveLayers.length > 0) {
        const hit = map.queryRenderedFeatures(event.point, { layers: interactiveLayers });
        if (hit.length > 0) return;
      }

      onBackgroundClickRef.current?.();
    };

    map.on("style.load", handleStyleLoad);
    map.on("click", handleCanvasClick);

    setMapInstance(map);
    onMapReadyRef.current?.(map);

    if (map.isStyleLoaded()) {
      handleStyleLoad();
    }

    return () => {
      map.off("style.load", handleStyleLoad);
      map.off("click", handleCanvasClick);
      map.remove();
      mapRef.current = null;
      pendingCameraRef.current = null;
      setMapInstance(null);
      setStyleReady(false);
      setStyleVersion(0);
    };
    // ponytail: center/zoom/controls are initial mount options; camera updates flow imperatively via map methods
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch Light <-> Dark Radar while preserving exact camera center/zoom/bearing/pitch
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === theme) return;

    appliedThemeRef.current = theme;
    setStyleReady(false);
    pendingCameraRef.current = {
      center: map.getCenter(),
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
    };
    // diff: false guarantees a clean reload and deterministic style.load even across rapid toggles
    map.setStyle(MAP_STYLES[theme], { diff: false });
  }, [theme]);

  const contextValue = useMemo<MapContextValue>(
    () => ({
      map: mapInstance,
      styleVersion,
      styleReady,
      theme,
    }),
    [mapInstance, styleVersion, styleReady, theme],
  );

  return (
    <MapContext.Provider value={contextValue}>
      <div
        className={`relative h-full w-full overflow-hidden ${
          theme === "dark" ? "gps-bus-map-dark bg-radar-abyss" : "bg-canvas"
        } ${className}`.trim()}
      >
        <div
          ref={containerRef}
          className="h-full w-full"
          aria-label="Bản đồ tuyến xe buýt F-BUS TP. Thủ Đức"
        />
        {children}
      </div>
    </MapContext.Provider>
  );
}
