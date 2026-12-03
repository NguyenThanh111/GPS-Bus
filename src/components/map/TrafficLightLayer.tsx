"use client";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import { useMapContext } from "@/components/map/MapCanvas";
import {
  getTrafficLightPhase,
  getTrafficLightPhaseLabelVi,
  THUDUC_TRAFFIC_LIGHTS,
  type TrafficLight,
  type TrafficLightPhase,
} from "@/data/thuduc-traffic-lights";

export interface TrafficLightLayerProps {
  simulatedEpochMs: number;
  lights?: readonly TrafficLight[];
  enabled?: boolean;
  /** When true, smoothly interpolates countdown every 1s between slower HTTP polls (e.g. /embed). */
  localClockTick?: boolean;
}

interface TrafficLightMarkerHandle {
  light: TrafficLight;
  marker: maplibregl.Marker;
  rootEl: HTMLDivElement;
  housingEl: HTMLDivElement;
  redLampEl: HTMLSpanElement;
  yellowLampEl: HTMLSpanElement;
  greenLampEl: HTMLSpanElement;
  countdownEl: HTMLSpanElement;
  stopGlowEl: HTMLSpanElement;
  lastPhase: TrafficLightPhase | null;
  lastRemainingSec: number;
  lastDark: boolean | null;
}

const INACTIVE_LAMP_BG = "#334155";
const VIEWPORT_PAD_DEG = 0.004;

function createTrafficLightMarkerDom(
  light: TrafficLight,
): Omit<
  TrafficLightMarkerHandle,
  "light" | "marker" | "lastPhase" | "lastRemainingSec" | "lastDark"
> {
  // CRITICAL: Outer rootEl is positioned by MapLibre translate(). Never use relative or transform on rootEl.
  const rootEl = document.createElement("div");
  rootEl.dataset.trafficLightId = light.id;
  rootEl.style.position = "absolute";
  rootEl.style.top = "0";
  rootEl.style.left = "0";
  rootEl.style.zIndex = "6";
  rootEl.className = "pointer-events-none select-none";

  const wrapperEl = document.createElement("div");
  wrapperEl.className = "relative flex flex-col items-center";

  // Compact flat 3-lamp signal head + tabular countdown pill (zero blur shadows or CSS transitions for 60fps compositing)
  const topRowEl = document.createElement("div");
  topRowEl.className = "pointer-events-auto flex items-center gap-1";

  const housingEl = document.createElement("div");
  housingEl.className =
    "flex flex-col items-center gap-[3px] rounded-[7px] border border-slate-700/90 bg-[#0f172a] px-[4px] py-[4px]";

  const makeLamp = (): HTMLSpanElement => {
    const lamp = document.createElement("span");
    lamp.className = "block h-[7px] w-[7px] rounded-full";
    lamp.style.backgroundColor = INACTIVE_LAMP_BG;
    return lamp;
  };

  const redLampEl = makeLamp();
  const yellowLampEl = makeLamp();
  const greenLampEl = makeLamp();

  housingEl.appendChild(redLampEl);
  housingEl.appendChild(yellowLampEl);
  housingEl.appendChild(greenLampEl);

  const countdownEl = document.createElement("span");
  countdownEl.className =
    "rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums";
  countdownEl.textContent = "0s";

  topRowEl.appendChild(housingEl);
  topRowEl.appendChild(countdownEl);

  const poleEl = document.createElement("span");
  poleEl.className = "block h-2.5 w-[2px] bg-[#334155]";

  const stopGlowEl = document.createElement("span");
  stopGlowEl.className = "block h-2.5 w-2.5 -mt-1 rounded-full border-2";

  wrapperEl.appendChild(topRowEl);
  wrapperEl.appendChild(poleEl);
  wrapperEl.appendChild(stopGlowEl);
  rootEl.appendChild(wrapperEl);

  return {
    rootEl,
    housingEl,
    redLampEl,
    yellowLampEl,
    greenLampEl,
    countdownEl,
    stopGlowEl,
  };
}

function applyTrafficLightState(
  handle: TrafficLightMarkerHandle,
  phase: TrafficLightPhase,
  remainingSec: number,
  isDark: boolean,
): void {
  const phaseOrThemeChanged = handle.lastPhase !== phase || handle.lastDark !== isDark;

  if (phaseOrThemeChanged) {
    const redActive = phase === "RED";
    const yellowActive = phase === "YELLOW";
    const greenActive = phase === "GREEN";

    handle.redLampEl.style.backgroundColor = redActive ? "#dc2626" : INACTIVE_LAMP_BG;
    handle.yellowLampEl.style.backgroundColor = yellowActive ? "#f59e0b" : INACTIVE_LAMP_BG;
    handle.greenLampEl.style.backgroundColor = greenActive ? "#16a34a" : INACTIVE_LAMP_BG;

    handle.countdownEl.style.backgroundColor = isDark ? "rgba(15, 23, 42, 0.94)" : "#ffffff";

    if (redActive) {
      handle.countdownEl.style.borderColor = "#dc2626";
      handle.countdownEl.style.color = isDark ? "#fca5a5" : "#dc2626";
      handle.stopGlowEl.style.backgroundColor = "rgba(220, 38, 38, 0.34)";
      handle.stopGlowEl.style.borderColor = "#dc2626";
    } else if (yellowActive) {
      handle.countdownEl.style.borderColor = "#d97706";
      handle.countdownEl.style.color = isDark ? "#fcd34d" : "#b45309";
      handle.stopGlowEl.style.backgroundColor = "rgba(245, 158, 11, 0.25)";
      handle.stopGlowEl.style.borderColor = "#f59e0b";
    } else {
      handle.countdownEl.style.borderColor = "#16a34a";
      handle.countdownEl.style.color = isDark ? "#4ade80" : "#15803d";
      handle.stopGlowEl.style.backgroundColor = "rgba(22, 163, 74, 0.22)";
      handle.stopGlowEl.style.borderColor = "#16a34a";
    }

    handle.rootEl.dataset.phase = phase;
    handle.lastPhase = phase;
    handle.lastDark = isDark;
  }

  if (handle.lastRemainingSec !== remainingSec || phaseOrThemeChanged) {
    handle.countdownEl.textContent = `${remainingSec}s`;
    handle.housingEl.title = `${handle.light.name}: ${getTrafficLightPhaseLabelVi(phase)} (${remainingSec}s)`;
    handle.lastRemainingSec = remainingSec;
  }
}

export function TrafficLightLayer({
  simulatedEpochMs,
  lights = THUDUC_TRAFFIC_LIGHTS,
  enabled = true,
  localClockTick = false,
}: TrafficLightLayerProps) {
  const { map, theme } = useMapContext();
  const isDark = theme === "dark";
  const handlesRef = useRef<Map<string, TrafficLightMarkerHandle>>(new Map());
  const clockAnchorRef = useRef<{ epochMs: number; perfMs: number }>({
    epochMs: simulatedEpochMs,
    perfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
  });
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const lightsRef = useRef(lights);
  lightsRef.current = lights;
  const localClockTickRef = useRef(localClockTick);
  localClockTickRef.current = localClockTick;

  const getEffectiveEpochMs = (): number => {
    const anchor = clockAnchorRef.current;
    if (!localClockTickRef.current || anchor.epochMs <= 0) {
      return anchor.epochMs;
    }
    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    const deltaMs = Math.max(0, Math.min(3500, nowPerf - anchor.perfMs));
    return anchor.epochMs + deltaMs;
  };

  // Update clock anchor whenever upstream simulatedEpochMs changes
  useEffect(() => {
    clockAnchorRef.current = {
      epochMs: simulatedEpochMs,
      perfMs: typeof performance !== "undefined" ? performance.now() : Date.now(),
    };
    if (!enabled) return;
    for (const handle of handlesRef.current.values()) {
      const state = getTrafficLightPhase(handle.light, simulatedEpochMs);
      applyTrafficLightState(handle, state.phase, state.remainingSec, isDarkRef.current);
    }
  }, [simulatedEpochMs, enabled]);

  // Mount/unmount ONLY lights inside the current map viewport so DOM stays minimal at street zoom
  useEffect(() => {
    const handles = handlesRef.current;

    const clearAll = () => {
      for (const handle of handles.values()) {
        handle.marker.remove();
      }
      handles.clear();
    };

    if (!map || !enabled) {
      clearAll();
      return;
    }

    const syncViewportLights = () => {
      const bounds = map.getBounds();
      const minLng = bounds.getWest() - VIEWPORT_PAD_DEG;
      const maxLng = bounds.getEast() + VIEWPORT_PAD_DEG;
      const minLat = bounds.getSouth() - VIEWPORT_PAD_DEG;
      const maxLat = bounds.getNorth() + VIEWPORT_PAD_DEG;
      const activeIds = new Set<string>();
      const epochMs = getEffectiveEpochMs();

      for (const light of lightsRef.current) {
        const inView =
          light.lng >= minLng &&
          light.lng <= maxLng &&
          light.lat >= minLat &&
          light.lat <= maxLat;
        if (!inView) continue;

        activeIds.add(light.id);
        if (!handles.has(light.id)) {
          const dom = createTrafficLightMarkerDom(light);
          const marker = new maplibregl.Marker({
            element: dom.rootEl,
            anchor: "bottom",
          })
            .setLngLat([light.lng, light.lat])
            .addTo(map);

          const handle: TrafficLightMarkerHandle = {
            light,
            marker,
            ...dom,
            lastPhase: null,
            lastRemainingSec: -1,
            lastDark: null,
          };
          const state = getTrafficLightPhase(light, epochMs);
          applyTrafficLightState(handle, state.phase, state.remainingSec, isDarkRef.current);
          handles.set(light.id, handle);
        }
      }

      for (const [id, handle] of handles.entries()) {
        if (!activeIds.has(id)) {
          handle.marker.remove();
          handles.delete(id);
        }
      }
    };

    syncViewportLights();
    map.on("moveend", syncViewportLights);
    map.on("zoomend", syncViewportLights);

    return () => {
      map.off("moveend", syncViewportLights);
      map.off("zoomend", syncViewportLights);
    };
  }, [map, lights, enabled]);

  // Smooth 1Hz countdown tick for slow-polled views (/embed) ONLY when visible lights exist
  useEffect(() => {
    if (!enabled || !localClockTick || typeof window === "undefined") return;

    const timerId = window.setInterval(() => {
      if (handlesRef.current.size === 0) return;
      const epochMs = getEffectiveEpochMs();
      if (epochMs <= 0) return;
      for (const handle of handlesRef.current.values()) {
        const state = getTrafficLightPhase(handle.light, epochMs);
        applyTrafficLightState(handle, state.phase, state.remainingSec, isDarkRef.current);
      }
    }, 1000);

    return () => {
      window.clearInterval(timerId);
    };
  }, [enabled, localClockTick]);

  // Clean up all markers on unmount or map change
  useEffect(() => {
    const handles = handlesRef.current;
    return () => {
      for (const handle of handles.values()) {
        handle.marker.remove();
      }
      handles.clear();
    };
  }, [map]);

  // Force re-theme immediately when Light <-> Dark Radar toggles
  useEffect(() => {
    if (!enabled) return;
    const epochMs = getEffectiveEpochMs();
    for (const handle of handlesRef.current.values()) {
      const state = getTrafficLightPhase(handle.light, epochMs);
      applyTrafficLightState(handle, state.phase, state.remainingSec, isDark);
    }
  }, [isDark, enabled]);

  return null;
}
