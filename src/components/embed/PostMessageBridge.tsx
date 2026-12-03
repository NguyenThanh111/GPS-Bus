"use client";

import { useEffect, useRef } from "react";
import {
  buildEmbedTelemetryMessage,
  EMBED_POSTMESSAGE_INTERVAL_MS,
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_POSTMESSAGE_TYPE,
  type EmbedTelemetryMessage,
  type EmbedTelemetryMessageVehicle,
} from "@/lib/embedProtocol";
import type { VehicleSimState } from "@/types/telemetry";

export {
  buildEmbedTelemetryMessage,
  EMBED_POSTMESSAGE_INTERVAL_MS,
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_POSTMESSAGE_TYPE,
};
export type { EmbedTelemetryMessage, EmbedTelemetryMessageVehicle };

export interface PostMessageBridgeProps {
  vehicles: readonly VehicleSimState[];
  intervalMs?: number;
  targetOrigin?: string;
}

export function PostMessageBridge({
  vehicles,
  intervalMs = EMBED_POSTMESSAGE_INTERVAL_MS,
  targetOrigin = "*",
}: PostMessageBridgeProps) {
  const vehiclesRef = useRef<readonly VehicleSimState[]>(vehicles);
  vehiclesRef.current = vehicles;

  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) {
      return;
    }

    const emitNow = () => {
      if (window.parent === window) return;
      const currentVehicles = vehiclesRef.current;
      const message = buildEmbedTelemetryMessage(currentVehicles);
      try {
        window.parent.postMessage(message, targetOrigin);
      } catch {
        // Ignore postMessage restriction errors from hostile parent frames
      }
    };

    const timer = window.setInterval(emitNow, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [intervalMs, targetOrigin]);

  return null;
}
