import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import { haversineKm } from "@/engine/polyline";
import { getUtc7MinutesOfDay, setUtc7TimeOfDay } from "@/lib/timezone";
import type { RushHourPreset } from "@/types/simulator";
import type { TrafficHotspot } from "@/types/telemetry";

export type RushHourPeriod = "MORNING" | "EVENING" | "NONE";

// Half-open UTC+7 intervals: [07:00, 08:30) and [16:30, 18:30)
export const RUSH_HOUR_WINDOWS = {
  MORNING: { startMin: 420, endMin: 510 },
  EVENING: { startMin: 990, endMin: 1110 },
} as const;

export const RUSH_HOUR_PRESETS = {
  MORNING: { hours: 7, minutes: 15 },
  EVENING: { hours: 17, minutes: 30 },
} as const;

export function getRushHourPeriod(epochMs: number): RushHourPeriod {
  const minutesUtc7 = getUtc7MinutesOfDay(epochMs);
  if (
    minutesUtc7 >= RUSH_HOUR_WINDOWS.MORNING.startMin &&
    minutesUtc7 < RUSH_HOUR_WINDOWS.MORNING.endMin
  ) {
    return "MORNING";
  }
  if (
    minutesUtc7 >= RUSH_HOUR_WINDOWS.EVENING.startMin &&
    minutesUtc7 < RUSH_HOUR_WINDOWS.EVENING.endMin
  ) {
    return "EVENING";
  }
  return "NONE";
}

export function isRushHour(epochMs: number): boolean {
  return getRushHourPeriod(epochMs) !== "NONE";
}

export function getRushHourLabelVi(period: RushHourPeriod): string {
  switch (period) {
    case "MORNING":
      return "Cao điểm Sáng";
    case "EVENING":
      return "Cao điểm Chiều";
    default:
      return "Thông thoáng";
  }
}

export function jumpToMorningRushHour(baseEpochMs: number): number {
  return setUtc7TimeOfDay(
    baseEpochMs,
    RUSH_HOUR_PRESETS.MORNING.hours,
    RUSH_HOUR_PRESETS.MORNING.minutes,
    0,
  );
}

export function jumpToEveningRushHour(baseEpochMs: number): number {
  return setUtc7TimeOfDay(
    baseEpochMs,
    RUSH_HOUR_PRESETS.EVENING.hours,
    RUSH_HOUR_PRESETS.EVENING.minutes,
    0,
  );
}

export function jumpToRushHourPreset(baseEpochMs: number, period: RushHourPreset): number {
  return period === "MORNING"
    ? jumpToMorningRushHour(baseEpochMs)
    : jumpToEveningRushHour(baseEpochMs);
}

export function findContainingHotspot(
  lat: number,
  lng: number,
  hotspots: readonly TrafficHotspot[] = THUDUC_HOTSPOTS,
): TrafficHotspot | null {
  let matched: TrafficHotspot | null = null;
  let matchedDistMeters = Infinity;

  for (let i = 0; i < hotspots.length; i += 1) {
    const hotspot = hotspots[i];
    const distMeters = haversineKm(lat, lng, hotspot.lat, hotspot.lng) * 1000;
    if (distMeters <= hotspot.radiusMeters) {
      if (
        !matched ||
        hotspot.congestedSpeedKmh < matched.congestedSpeedKmh ||
        (hotspot.congestedSpeedKmh === matched.congestedSpeedKmh &&
          distMeters < matchedDistMeters)
      ) {
        matched = hotspot;
        matchedDistMeters = distMeters;
      }
    }
  }

  return matched;
}

export function findActiveRushHourHotspot(
  lat: number,
  lng: number,
  epochMs: number,
  hotspots: readonly TrafficHotspot[] = THUDUC_HOTSPOTS,
): TrafficHotspot | null {
  if (!isRushHour(epochMs)) return null;
  return findContainingHotspot(lat, lng, hotspots);
}
