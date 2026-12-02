import { describe, expect, it } from "vitest";
import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  findActiveRushHourHotspot,
  findContainingHotspot,
  getRushHourLabelVi,
  getRushHourPeriod,
  isRushHour,
  jumpToEveningRushHour,
  jumpToMorningRushHour,
  jumpToRushHourPreset,
} from "@/engine/rushHour";
import {
  formatUtc7Time,
  getUtc7ClockParts,
  getUtc7MinutesOfDay,
  setUtc7TimeOfDay,
} from "@/lib/timezone";

// Helper constructing exact UTC epochMs from an Asia/Ho_Chi_Minh (UTC+7) wall-clock timestamp
function utc7(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
  ms = 0,
): number {
  return Date.UTC(year, month - 1, day, hour - 7, minute, second, ms);
}

describe("timezone (pure integer UTC+7 math)", () => {
  it("computes UTC+7 minutes and formatted time accurately across UTC midnight rollovers", () => {
    // 2026-12-03 00:00:00 UTC+7 === 2026-12-02 17:00:00 UTC
    const midnightUtc7 = Date.parse("2026-12-02T17:00:00.000Z");
    expect(getUtc7MinutesOfDay(midnightUtc7)).toBe(0);
    expect(formatUtc7Time(midnightUtc7)).toBe("00:00");
    expect(formatUtc7Time(midnightUtc7, true)).toBe("00:00:00");

    // 2026-12-02 23:59:59.999 UTC+7 === 2026-12-02 16:59:59.999 UTC
    const beforeMidnightUtc7 = Date.parse("2026-12-02T16:59:59.999Z");
    expect(getUtc7MinutesOfDay(beforeMidnightUtc7)).toBe(1439);
    expect(formatUtc7Time(beforeMidnightUtc7, true)).toBe("23:59:59");

    // Negative epochMs: 1969-12-31T23:59:59.999Z === 1970-01-01 06:59:59.999 UTC+7
    expect(getUtc7MinutesOfDay(-1)).toBe(419);
    expect(getUtc7ClockParts(-1)).toEqual({
      hours: 6,
      minutes: 59,
      seconds: 59,
      minutesOfDay: 419,
    });

    // Non-finite inputs return 0 safely
    expect(getUtc7MinutesOfDay(Number.NaN)).toBe(0);
    expect(getUtc7MinutesOfDay(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("sets UTC+7 time of day on the same local calendar date regardless of UTC date boundary", () => {
    // 2026-12-03 01:30 UTC+7 is 2026-12-02 18:30 UTC (previous UTC day!)
    const earlyMorningUtc7 = Date.parse("2026-12-02T18:30:00.000Z");
    const jumped = setUtc7TimeOfDay(earlyMorningUtc7, 7, 15, 0);

    // Must land on 2026-12-03 07:15 UTC+7 === 2026-12-03 00:15 UTC
    expect(new Date(jumped).toISOString()).toBe("2026-12-03T00:15:00.000Z");
    expect(formatUtc7Time(jumped)).toBe("07:15");
    expect(getUtc7MinutesOfDay(jumped)).toBe(435);

    // Non-finite time components safely fall back to 0 instead of returning NaN
    const safeMidnight = setUtc7TimeOfDay(earlyMorningUtc7, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(safeMidnight)).toBe(true);
    expect(formatUtc7Time(safeMidnight, true)).toBe("00:00:00");
  });
});

describe("rushHour (half-open UTC+7 windows & Thu Duc hotspots)", () => {
  it("evaluates exact half-open boundaries [07:00, 08:30) and [16:30, 18:30) independently of TZ=UTC", () => {
    const cases: Array<{
      label: string;
      epochMs: number;
      expectedPeriod: "MORNING" | "EVENING" | "NONE";
      expectedRush: boolean;
    }> = [
      { label: "06:59", epochMs: utc7(2026, 12, 3, 6, 59, 59, 999), expectedPeriod: "NONE", expectedRush: false },
      { label: "07:00", epochMs: utc7(2026, 12, 3, 7, 0, 0, 0), expectedPeriod: "MORNING", expectedRush: true },
      { label: "08:29", epochMs: utc7(2026, 12, 3, 8, 29, 59, 999), expectedPeriod: "MORNING", expectedRush: true },
      { label: "08:30", epochMs: utc7(2026, 12, 3, 8, 30, 0, 0), expectedPeriod: "NONE", expectedRush: false },
      { label: "12:00", epochMs: utc7(2026, 12, 3, 12, 0, 0, 0), expectedPeriod: "NONE", expectedRush: false },
      { label: "16:29", epochMs: utc7(2026, 12, 3, 16, 29, 59, 999), expectedPeriod: "NONE", expectedRush: false },
      { label: "16:30", epochMs: utc7(2026, 12, 3, 16, 30, 0, 0), expectedPeriod: "EVENING", expectedRush: true },
      { label: "18:29", epochMs: utc7(2026, 12, 3, 18, 29, 59, 999), expectedPeriod: "EVENING", expectedRush: true },
      { label: "18:30", epochMs: utc7(2026, 12, 3, 18, 30, 0, 0), expectedPeriod: "NONE", expectedRush: false },
    ];

    for (const c of cases) {
      expect(getRushHourPeriod(c.epochMs), c.label).toBe(c.expectedPeriod);
      expect(isRushHour(c.epochMs), c.label).toBe(c.expectedRush);
    }

    expect(getRushHourLabelVi("MORNING")).toBe("Cao điểm Sáng");
    expect(getRushHourLabelVi("EVENING")).toBe("Cao điểm Chiều");
    expect(getRushHourLabelVi("NONE")).toBe("Thông thoáng");
  });

  it("jumps cleanly to 07:15 (Morning) and 17:30 (Evening) UTC+7", () => {
    const base = utc7(2026, 12, 3, 11, 45);

    const morning = jumpToMorningRushHour(base);
    expect(formatUtc7Time(morning)).toBe("07:15");
    expect(getRushHourPeriod(morning)).toBe("MORNING");
    expect(isRushHour(morning)).toBe(true);

    const evening = jumpToEveningRushHour(base);
    expect(formatUtc7Time(evening)).toBe("17:30");
    expect(getRushHourPeriod(evening)).toBe("EVENING");
    expect(isRushHour(evening)).toBe(true);

    expect(jumpToRushHourPreset(base, "MORNING")).toBe(morning);
    expect(jumpToRushHourPreset(base, "EVENING")).toBe(evening);
  });

  it("detects THUDUC_HOTSPOTS proximity within radiusMeters only during rush hour", () => {
    const morningRush = utc7(2026, 12, 3, 7, 15);
    const offPeak = utc7(2026, 12, 3, 10, 0);

    for (const hotspot of THUDUC_HOTSPOTS) {
      // Exact center is always inside
      expect(findContainingHotspot(hotspot.lat, hotspot.lng)?.id).toBe(hotspot.id);
      expect(findActiveRushHourHotspot(hotspot.lat, hotspot.lng, morningRush)?.id).toBe(
        hotspot.id,
      );
      expect(findActiveRushHourHotspot(hotspot.lat, hotspot.lng, offPeak)).toBeNull();

      // ~1.5km north is outside every 600-700m hotspot radius
      const outsideLat = hotspot.lat + 0.015;
      expect(findContainingHotspot(outsideLat, hotspot.lng)).toBeNull();
      expect(findActiveRushHourHotspot(outsideLat, hotspot.lng, morningRush)).toBeNull();
    }
  });
});
