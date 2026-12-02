export const UTC_PLUS_7_OFFSET_HOURS = 7;
export const UTC_PLUS_7_OFFSET_MS = UTC_PLUS_7_OFFSET_HOURS * 3_600_000;
export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;

export interface Utc7ClockParts {
  hours: number;
  minutes: number;
  seconds: number;
  minutesOfDay: number;
}

// ponytail: pure integer UTC+7 math immune to host TZ=UTC or missing ICU data
export function getUtc7MsOfDay(epochMs: number): number {
  if (!Number.isFinite(epochMs)) return 0;
  return (((epochMs + UTC_PLUS_7_OFFSET_MS) % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY;
}

export function getUtc7MinutesOfDay(epochMs: number): number {
  if (!Number.isFinite(epochMs)) return 0;
  return Math.floor(
    ((((epochMs + UTC_PLUS_7_OFFSET_MS) % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY) /
      MS_PER_MINUTE,
  );
}

export function getUtc7ClockParts(epochMs: number): Utc7ClockParts {
  const msOfDay = getUtc7MsOfDay(epochMs);
  const hours = Math.floor(msOfDay / MS_PER_HOUR);
  const minutes = Math.floor((msOfDay % MS_PER_HOUR) / MS_PER_MINUTE);
  const seconds = Math.floor((msOfDay % MS_PER_MINUTE) / 1000);
  const minutesOfDay = hours * 60 + minutes;
  return { hours, minutes, seconds, minutesOfDay };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatUtc7Time(epochMs: number, includeSeconds = false): string {
  const { hours, minutes, seconds } = getUtc7ClockParts(epochMs);
  return includeSeconds
    ? `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`
    : `${pad2(hours)}:${pad2(minutes)}`;
}

/**
 * Returns a new UTC epoch timestamp on the same Asia/Ho_Chi_Minh (UTC+7) calendar date
 * set to the requested local hours, minutes, and seconds.
 */
export function setUtc7TimeOfDay(
  baseEpochMs: number,
  hours: number,
  minutes: number,
  seconds = 0,
): number {
  const safeBase = Number.isFinite(baseEpochMs) ? baseEpochMs : 0;
  const safeHours = Number.isFinite(hours) ? hours : 0;
  const safeMinutes = Number.isFinite(minutes) ? minutes : 0;
  const safeSeconds = Number.isFinite(seconds) ? seconds : 0;
  const shifted = safeBase + UTC_PLUS_7_OFFSET_MS;
  const utc7MidnightShifted = Math.floor(shifted / MS_PER_DAY) * MS_PER_DAY;
  const utc7MidnightEpochMs = utc7MidnightShifted - UTC_PLUS_7_OFFSET_MS;
  return utc7MidnightEpochMs + (safeHours * 3600 + safeMinutes * 60 + safeSeconds) * 1000;
}
