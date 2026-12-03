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
}

const INACTIVE_LAMP_BG = "#334155";

function createTrafficLightMarkerDom(
  light: TrafficLight,
): Omit<TrafficLightMarkerHandle, "light" | "marker" | "lastPhase" | "lastRemainingSec"> {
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

  // Compact vertical 3-lamp signal head + tabular countdown pill
  const topRowEl = document.createElement("div");
  topRowEl.className = "pointer-events-auto flex items-center gap-1";

  const housingEl = document.createElement("div");
  housingEl.className =
    "flex flex-col items-center gap-[3px] rounded-[7px] border border-slate-700/90 bg-[#0f172a] px-[4px] py-[4px] shadow-[0_4px_12px_rgba(15,23,42,0.34)]";

  const makeLamp = (): HTMLSpanElement => {
    const lamp = document.createElement("span");
    lamp.className = "block h-[7px] w-[7px] rounded-full transition-colors duration-150";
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
    "rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none tabular-nums shadow-[0_2px_6px_rgba(15,23,42,0.22)]";
  countdownEl.textContent = "0s";

  topRowEl.appendChild(housingEl);
  topRowEl.appendChild(countdownEl);

  // Slim pole connecting signal head to intersection anchor
  const poleEl = document.createElement("span");
  poleEl.className = "block h-2.5 w-[2px] bg-[#334155]";

  // Subtle ground stop-bar glow ring centered right at the road junction
  const stopGlowEl = document.createElement("span");
  stopGlowEl.className =
    "block h-3 w-3 -mt-1 rounded-full border-2 transition-opacity duration-200";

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
  const redActive = phase === "RED";
  const yellowActive = phase === "YELLOW";
  const greenActive = phase === "GREEN";

  handle.redLampEl.style.backgroundColor = redActive ? "#dc2626" : INACTIVE_LAMP_BG;
  handle.redLampEl.style.boxShadow = redActive
    ? "0 0 7px 1px rgba(220, 38, 38, 0.9)"
    : "none";

  handle.yellowLampEl.style.backgroundColor = yellowActive ? "#f59e0b" : INACTIVE_LAMP_BG;
  handle.yellowLampEl.style.boxShadow = yellowActive
    ? "0 0 7px 1px rgba(245, 158, 11, 0.9)"
    : "none";

  handle.greenLampEl.style.backgroundColor = greenActive ? "#16a34a" : INACTIVE_LAMP_BG;
  handle.greenLampEl.style.boxShadow = greenActive
    ? "0 0 7px 1px rgba(22, 163, 74, 0.9)"
    : "none";

  handle.countdownEl.textContent = `${remainingSec}s`;

  if (redActive) {
    handle.countdownEl.style.backgroundColor = isDark ? "rgba(15, 23, 42, 0.94)" : "#ffffff";
    handle.countdownEl.style.borderColor = "#dc2626";
    handle.countdownEl.style.color = isDark ? "#fca5a5" : "#dc2626";
    handle.stopGlowEl.style.backgroundColor = "rgba(220, 38, 38, 0.34)";
    handle.stopGlowEl.style.borderColor = "#dc2626";
    handle.stopGlowEl.style.boxShadow = "0 0 10px 2px rgba(220, 38, 38, 0.55)";
    handle.stopGlowEl.style.opacity = "1";
  } else if (yellowActive) {
    handle.countdownEl.style.backgroundColor = isDark ? "rgba(15, 23, 42, 0.94)" : "#ffffff";
    handle.countdownEl.style.borderColor = "#d97706";
    handle.countdownEl.style.color = isDark ? "#fcd34d" : "#b45309";
    handle.stopGlowEl.style.backgroundColor = "rgba(245, 158, 11, 0.25)";
    handle.stopGlowEl.style.borderColor = "#f59e0b";
    handle.stopGlowEl.style.boxShadow = "0 0 6px 1px rgba(245, 158, 11, 0.38)";
    handle.stopGlowEl.style.opacity = "0.85";
  } else {
    handle.countdownEl.style.backgroundColor = isDark ? "rgba(15, 23, 42, 0.94)" : "#ffffff";
    handle.countdownEl.style.borderColor = "#16a34a";
    handle.countdownEl.style.color = isDark ? "#4ade80" : "#15803d";
    handle.stopGlowEl.style.backgroundColor = "rgba(22, 163, 74, 0.22)";
    handle.stopGlowEl.style.borderColor = "#16a34a";
    handle.stopGlowEl.style.boxShadow = "none";
    handle.stopGlowEl.style.opacity = "0.65";
  }

  handle.housingEl.title = `${handle.light.name}: ${getTrafficLightPhaseLabelVi(phase)} (${remainingSec}s)`;
  handle.rootEl.dataset.phase = phase;
}

export function TrafficLightLayer({
  simulatedEpochMs,
  lights = THUDUC_TRAFFIC_LIGHTS,
  enabled = true,
}: TrafficLightLayerProps) {
  const { map, theme } = useMapContext();
  const isDark = theme === "dark";
  const handlesRef = useRef<Map<string, TrafficLightMarkerHandle>>(new Map());
  const simulatedEpochMsRef = useRef(simulatedEpochMs);
  simulatedEpochMsRef.current = simulatedEpochMs;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  // Mount/unmount traffic light DOM markers when map, lights list, or enabled changes
  useEffect(() => {
    const handles = handlesRef.current;

    if (!map || !enabled) {
      for (const handle of handles.values()) {
        handle.marker.remove();
      }
      handles.clear();
      return;
    }

    const activeIds = new Set<string>();
    for (const light of lights) {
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
        };
        const state = getTrafficLightPhase(light, simulatedEpochMsRef.current);
        applyTrafficLightState(handle, state.phase, state.remainingSec, isDarkRef.current);
        handle.lastPhase = state.phase;
        handle.lastRemainingSec = state.remainingSec;
        handles.set(light.id, handle);
      }
    }

    for (const [id, handle] of handles.entries()) {
      if (!activeIds.has(id)) {
        handle.marker.remove();
        handles.delete(id);
      }
    }
  }, [map, lights, enabled]);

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

  // Imperatively sync active lamp & countdown whenever simulatedEpochMs or theme ticks
  useEffect(() => {
    if (!enabled) return;
    for (const handle of handlesRef.current.values()) {
      const state = getTrafficLightPhase(handle.light, simulatedEpochMs);
      if (handle.lastPhase !== state.phase || handle.lastRemainingSec !== state.remainingSec) {
        applyTrafficLightState(handle, state.phase, state.remainingSec, isDark);
        handle.lastPhase = state.phase;
        handle.lastRemainingSec = state.remainingSec;
      }
    }
  }, [simulatedEpochMs, enabled, isDark]);

  // Force re-theme immediately when Light <-> Dark Radar toggles
  useEffect(() => {
    if (!enabled) return;
    for (const handle of handlesRef.current.values()) {
      const state = getTrafficLightPhase(handle.light, simulatedEpochMsRef.current);
      applyTrafficLightState(handle, state.phase, state.remainingSec, isDark);
      handle.lastPhase = state.phase;
      handle.lastRemainingSec = state.remainingSec;
    }
  }, [isDark, enabled]);

  return null;
}
