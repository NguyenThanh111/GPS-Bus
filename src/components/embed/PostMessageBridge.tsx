"use client";

import { useEffect, useRef } from "react";
import {
  buildEmbedTelemetryMessage,
  EMBED_PASSENGER_PROGRESS_TYPE,
  EMBED_POSTMESSAGE_INTERVAL_MS,
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_POSTMESSAGE_TYPE,
  type EmbedPassengerProgressMessage,
  type EmbedPassengerProgressPayload,
  type EmbedTelemetryMessage,
  type EmbedTelemetryMessageVehicle,
} from "@/lib/embedProtocol";
import type { VehicleSimState } from "@/types/telemetry";

export {
  buildEmbedTelemetryMessage,
  EMBED_PASSENGER_PROGRESS_TYPE,
  EMBED_POSTMESSAGE_INTERVAL_MS,
  EMBED_POSTMESSAGE_SOURCE,
  EMBED_POSTMESSAGE_TYPE,
};
export type {
  EmbedPassengerProgressMessage,
  EmbedPassengerProgressPayload,
  EmbedTelemetryMessage,
  EmbedTelemetryMessageVehicle,
};

export interface PostMessageBridgeProps {
  vehicles: readonly VehicleSimState[];
  passengerProgress?: EmbedPassengerProgressPayload | null;
  intervalMs?: number;
  targetOrigin?: string;
}

export function PostMessageBridge({
  vehicles,
  passengerProgress = null,
  intervalMs = EMBED_POSTMESSAGE_INTERVAL_MS,
  targetOrigin = "*",
}: PostMessageBridgeProps) {
  const vehiclesRef = useRef<readonly VehicleSimState[]>(vehicles);
  vehiclesRef.current = vehicles;
  const passengerProgressRef = useRef<EmbedPassengerProgressPayload | null>(passengerProgress);
  passengerProgressRef.current = passengerProgress;

  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) {
      return;
    }

    const emitNow = () => {
      if (window.parent === window) return;
      const nowIso = new Date().toISOString();
      const currentVehicles = vehiclesRef.current;
      const message = buildEmbedTelemetryMessage(currentVehicles, nowIso);
      try {
        window.parent.postMessage(message, targetOrigin);
        const progress = passengerProgressRef.current;
        if (progress) {
          const progressMsg: EmbedPassengerProgressMessage = {
            source: EMBED_POSTMESSAGE_SOURCE,
            type: EMBED_PASSENGER_PROGRESS_TYPE,
            timestamp: nowIso,
            progress,
          };
          window.parent.postMessage(progressMsg, targetOrigin);
        }
      } catch {
        // Ignore postMessage restriction errors from hostile parent frames
      }
    };

    emitNow();
    const timer = window.setInterval(emitNow, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [intervalMs, targetOrigin]);

  return null;
}
