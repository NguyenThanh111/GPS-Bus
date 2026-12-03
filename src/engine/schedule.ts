import { getUtc7MinutesOfDay } from "@/lib/timezone";
import type { ActiveTrip } from "@/types/telemetry";

export interface ScheduleWindowUtc7 {
  startMin: number; // Integer UTC+7 minutes from midnight [0, 1439]
  endMin: number; // Integer UTC+7 minutes from midnight (> startMin; may exceed 1440 for midnight wrap)
}

export interface ScheduleEvaluation {
  activeWindow: ScheduleWindowUtc7 | null;
  nextWindow: ScheduleWindowUtc7 | null;
  activeWindowKey: string | null;
}

export const DEFAULT_SCHEDULE_WINDOW_MIN = 45;
export const MIN_SCHEDULE_WINDOW_MIN = 20;
export const MAX_SCHEDULE_WINDOW_MIN = 120;
const MINUTES_PER_DAY = 1440;
const INTERMEDIATE_DWELL_SEC = 5;
const TERMINAL_DWELL_SEC = 10;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatUtc7MinuteOfDay(minute: number): string {
  const normalized = ((Math.floor(minute) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / 60);
  const mins = normalized % 60;
  return `${pad2(hours)}:${pad2(mins)}`;
}

export function formatScheduleWindowLabel(window: ScheduleWindowUtc7): string {
  return `${formatUtc7MinuteOfDay(window.startMin)}–${formatUtc7MinuteOfDay(window.endMin)}`;
}

export function computeScheduleWindowMinutes(
  totalDistanceKm: number,
  avgSpeedKmh: number,
  stopCount: number,
): number {
  const safeDist = Number.isFinite(totalDistanceKm) && totalDistanceKm > 0 ? totalDistanceKm : 0;
  const safeSpeed = Number.isFinite(avgSpeedKmh) && avgSpeedKmh > 0 ? avgSpeedKmh : 38;
  const intermediateStops = Math.max(0, stopCount - 2);
  const oneWaySec =
    (safeDist / safeSpeed) * 3600 +
    intermediateStops * INTERMEDIATE_DWELL_SEC +
    TERMINAL_DWELL_SEC;
  const scaledMin = Math.ceil((oneWaySec * 1.5) / 60);
  return Math.min(MAX_SCHEDULE_WINDOW_MIN, Math.max(DEFAULT_SCHEDULE_WINDOW_MIN, scaledMin));
}

export function buildScheduleWindowsFromDepartures(
  departureTimesIso: readonly string[],
  durationMin = DEFAULT_SCHEDULE_WINDOW_MIN,
): ScheduleWindowUtc7[] {
  const safeDuration = Math.max(
    MIN_SCHEDULE_WINDOW_MIN,
    Math.min(MAX_SCHEDULE_WINDOW_MIN, Math.round(durationMin)),
  );

  const uniqueStartMins = new Set<number>();
  for (const iso of departureTimesIso) {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) continue;
    uniqueStartMins.add(getUtc7MinutesOfDay(parsed));
  }

  if (uniqueStartMins.size === 0) return [];

  const sorted = Array.from(uniqueStartMins).sort((a, b) => a - b);
  return sorted.map((startMin, idx) => {
    const nextStart =
      idx + 1 < sorted.length ? sorted[idx + 1] : sorted[0] + MINUTES_PER_DAY;
    const gap = Math.max(1, nextStart - startMin);
    const effectiveDuration = Math.min(safeDuration, gap);
    return {
      startMin,
      endMin: startMin + effectiveDuration,
    };
  });
}

export function evaluateScheduleAtEpoch(
  windows: readonly ScheduleWindowUtc7[],
  epochMs: number,
): ScheduleEvaluation {
  if (windows.length === 0 || !Number.isFinite(epochMs)) {
    return { activeWindow: null, nextWindow: null, activeWindowKey: null };
  }

  const nowMin = getUtc7MinutesOfDay(epochMs);
  let activeWindow: ScheduleWindowUtc7 | null = null;

  for (let i = 0; i < windows.length; i += 1) {
    const w = windows[i];
    const inNormal = nowMin >= w.startMin && nowMin < w.endMin;
    const inWrapped = w.endMin > MINUTES_PER_DAY && nowMin + MINUTES_PER_DAY < w.endMin;
    if (inNormal || inWrapped) {
      activeWindow = w;
      break;
    }
  }

  let nextWindow: ScheduleWindowUtc7 | null = null;
  let bestDelta = Infinity;
  for (let i = 0; i < windows.length; i += 1) {
    const w = windows[i];
    let delta = w.startMin - nowMin;
    if (delta <= 0) {
      delta += MINUTES_PER_DAY;
    }
    if (delta < bestDelta) {
      bestDelta = delta;
      nextWindow = w;
    }
  }

  return {
    activeWindow,
    nextWindow,
    activeWindowKey: activeWindow ? `${activeWindow.startMin}-${activeWindow.endMin}` : null,
  };
}

function isOfficialFbRoute(routeCode: string): boolean {
  return /^FB-/i.test(routeCode.trim());
}

/**
 * Picks the best scheduled trip for a single vehicle at `simulatedEpochMs`:
 * 1. Any trip currently inside its daily UTC+7 operating window `[depMin, depMin + windowMin)`.
 * 2. Otherwise the next upcoming trip in UTC+7 time-of-day.
 */
export function pickScheduledTripForVehicle(
  vehicleTrips: readonly ActiveTrip[],
  simulatedEpochMs: number,
  windowDurationMin = DEFAULT_SCHEDULE_WINDOW_MIN,
): ActiveTrip | null {
  if (vehicleTrips.length === 0) return null;
  if (vehicleTrips.length === 1) return vehicleTrips[0];

  const nowMin = getUtc7MinutesOfDay(simulatedEpochMs);
  let bestActive: { trip: ActiveTrip; elapsed: number; official: boolean } | null = null;
  let bestUpcoming: { trip: ActiveTrip; waitMin: number; official: boolean } | null = null;

  for (const trip of vehicleTrips) {
    const parsed = Date.parse(trip.departureTime);
    if (!Number.isFinite(parsed)) continue;
    const depMin = getUtc7MinutesOfDay(parsed);
    const official = isOfficialFbRoute(trip.routeCode);

    const elapsed = (nowMin - depMin + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    if (elapsed < windowDurationMin) {
      if (
        !bestActive ||
        (official !== bestActive.official && official) ||
        (official === bestActive.official && elapsed < bestActive.elapsed)
      ) {
        bestActive = { trip, elapsed, official };
      }
    }

    const waitMin = (depMin - nowMin + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    if (
      !bestUpcoming ||
      waitMin < bestUpcoming.waitMin ||
      (waitMin === bestUpcoming.waitMin && official && !bestUpcoming.official)
    ) {
      bestUpcoming = { trip, waitMin, official };
    }
  }

  return bestActive?.trip ?? bestUpcoming?.trip ?? vehicleTrips[0];
}
