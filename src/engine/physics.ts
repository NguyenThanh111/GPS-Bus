import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  getTrafficLightPhase,
  THUDUC_TRAFFIC_LIGHTS,
  type TrafficLight,
} from "@/data/thuduc-traffic-lights";
import {
  AUTO_REFUEL_LOW_THRESHOLD_PCT,
  buildRealWorldTripTimeline,
  computeFptuDepotBayPose,
  evaluateRealWorldPhase,
  resolveDepotBayIndex,
  type DepotBayPose,
  type RealWorldTripTimeline,
} from "@/engine/depot";
import { calculateEtaToStop, INTERMEDIATE_STOP_DWELL_SEC } from "@/engine/eta";
import {
  alignStopsToPolylineVertices,
  haversineKm,
  indexPolyline,
  projectPointOntoPolylineKm,
  samplePolylineAtKm,
  type IndexedPolyline,
  type PolylineSample,
} from "@/engine/polyline";
import {
  findActiveRushHourHotspot,
  isRushHour,
  jumpToEveningRushHour,
  jumpToMorningRushHour,
  jumpToRushHourPreset,
} from "@/engine/rushHour";
import {
  buildScheduleWindowsFromDepartures,
  computeScheduleWindowMinutes,
  evaluateScheduleAtEpoch,
  formatScheduleWindowLabel,
  formatUtc7MinuteOfDay,
  type ScheduleWindowUtc7,
} from "@/engine/schedule";
import type {
  DataSourceMode,
  RushHourPreset,
  TimeScale,
  WorkerTripInput,
} from "@/types/simulator";
import type {
  ActiveTrip,
  FleetSnapshot,
  FleetSnapshotRoute,
  TelemetryPingPayload,
  TrafficHotspot,
  TripStop,
  VehicleDispatchPhase,
  VehicleRunStatus,
  VehicleSimState,
} from "@/types/telemetry";

export const MAX_DT_REAL_SEC = 0.25;
export const INTERMEDIATE_DWELL_SEC = INTERMEDIATE_STOP_DWELL_SEC;
export const TERMINAL_DWELL_SEC = 10;
export const MANUAL_TRAFFIC_JAM_SPEED_KMH = 8.0;
export const CONGESTED_SPEED_CAP_KMH = 11.5; // Keeps jammed/hotspot speed strictly < 12.0 km/h (F-BUS trafficJamAlert)
export const CONGESTION_FUEL_SPEED_THRESHOLD_KMH = 12;
export const CONGESTION_FUEL_MULTIPLIER = 1.3;
export const DEFAULT_FUEL_COST_PER_KM = 0.8;
export const FBUS_VND_REFERENCE_COST_PER_KM = 4200; // 45-seat F-BUS bus reference -> 0.8%/km
export const MIN_NORMALIZED_FUEL_PCT_PER_KM = 0.2;
export const MAX_NORMALIZED_FUEL_PCT_PER_KM = 2.5;
export const LOW_FUEL_TRIGGER_PCT = 10.0;
export const LOW_FUEL_WARNING_THRESHOLD_PCT = 15.0;
export const FULL_FUEL_PCT = 100.0;

const DWELL_EPSILON_SEC = 1e-6;
const FUEL_ZERO_EPSILON = 1e-12;
const PROGRESS_EPSILON_KM = 1e-12; // 1nm guard against float64 multi-tick accumulation drift
const SPEED_WAVE_PERIOD_SEC = 18;
export const TRAFFIC_LIGHT_APPROACH_KM = 0.03; // 30m stop zone ahead of a RED intersection
const TRAFFIC_LIGHT_STOP_LINE_OFFSET_KM = 0.01; // 10m stop-bar clamp for fast 10x ticks
const TRAFFIC_LIGHT_CORRIDOR_TOLERANCE_KM = 0.045; // 45m corridor width across multi-lane avenues
const TRAFFIC_LIGHT_PASSED_EPSILON_KM = 1e-4; // 0.1m past-junction guard

export interface SimulationEngineOptions {
  initialSimulatedEpochMs?: number;
  timeScale?: TimeScale;
  autoLoop?: boolean;
  autoSchedule?: boolean;
  realWorldMode?: boolean;
  dataSourceMode?: DataSourceMode;
  hotspots?: readonly TrafficHotspot[];
  enableSpeedVariation?: boolean;
  enableTrafficLights?: boolean;
  trafficLights?: readonly TrafficLight[];
}

interface ProjectedTrafficLight {
  light: TrafficLight;
  distanceKm: number;
}

interface VehicleRouteLeg {
  routeCode: string;
  routeName: string;
  stops: TripStop[];
  indexed: IndexedPolyline;
  routeTrafficLights: ProjectedTrafficLight[];
}

interface InternalVehicleRecord {
  trip: ActiveTrip;
  forwardLeg: VehicleRouteLeg;
  returnLeg: VehicleRouteLeg;
  isReturning: boolean;
  returningToDepot: boolean;
  dispatchPhase: VehicleDispatchPhase;
  realWorldTimeline: RealWorldTripTimeline | null;
  depotBayPose: DepotBayPose;
  hasCompletedCurrentTrip: boolean;
  scheduleWindows: ScheduleWindowUtc7[];
  manualOverride: "PAUSED" | "RUNNING" | null;
  manualOverrideSlotKey: string | null;
  routeCode: string;
  routeName: string;
  stops: TripStop[];
  indexed: IndexedPolyline;
  routeTrafficLights: ProjectedTrafficLight[];
  phaseOffsetRad: number;
  initialFuelLevelPct: number;
  internalFuelLevelPct: number; // Raw float64 to avoid 20Hz rounding drift
  status: VehicleRunStatus;
  pausedFromStatus: "RUNNING" | "DWELLING";
  haltedAtTerminalAfterDwell: boolean;
  progressKm: number;
  currentStopOrder: number;
  remainingDwellSec: number;
  manualTrafficJam: boolean;
  sample: PolylineSample;
  output: VehicleSimState;
}

function projectTrafficLightsOnPolyline(
  indexed: IndexedPolyline,
  lights: readonly TrafficLight[],
): ProjectedTrafficLight[] {
  if (indexed.vertexCount < 2 || lights.length === 0) return [];
  const projected: ProjectedTrafficLight[] = [];

  for (let l = 0; l < lights.length; l += 1) {
    const light = lights[l];
    let inRun = false;
    let bestDistKm = Infinity;
    let bestKm = 0;

    for (let i = 0; i < indexed.vertexCount - 1; i += 1) {
      const latA = indexed.lats[i];
      const lngA = indexed.lngs[i];
      const latB = indexed.lats[i + 1];
      const lngB = indexed.lngs[i + 1];

      const cosLat = Math.cos(((latA + latB) * 0.5 * Math.PI) / 180);
      const dx = (lngB - lngA) * cosLat;
      const dy = latB - latA;
      const lenSq = dx * dx + dy * dy;
      const px = (light.lng - lngA) * cosLat;
      const py = light.lat - latA;
      const t = lenSq > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq)) : 0;

      const cLat = latA + (latB - latA) * t;
      const cLng = lngA + (lngB - lngA) * t;
      const distKm = haversineKm(cLat, cLng, light.lat, light.lng);

      if (distKm <= TRAFFIC_LIGHT_CORRIDOR_TOLERANCE_KM) {
        const projKm = indexed.cumKm[i] + (indexed.cumKm[i + 1] - indexed.cumKm[i]) * t;
        if (!inRun || distKm < bestDistKm) {
          inRun = true;
          bestDistKm = distKm;
          bestKm = projKm;
        }
      } else if (inRun) {
        projected.push({ light, distanceKm: bestKm });
        inRun = false;
        bestDistKm = Infinity;
      }
    }

    if (inRun) {
      projected.push({ light, distanceKm: bestKm });
    }
  }

  projected.sort((a, b) => a.distanceKm - b.distanceKm);
  return projected;
}

export function clampDtRealSec(rawDtSec: number): number {
  if (!Number.isFinite(rawDtSec) || rawDtSec <= 0) return 0;
  return Math.min(rawDtSec, MAX_DT_REAL_SEC);
}

// Normalizes F-BUS VNĐ/km (2200..4200) to %/km while preserving direct %/km mock values (<= 20)
export function resolveFuelBurnPctPerKm(fuelCostPerKm: number): number {
  if (!Number.isFinite(fuelCostPerKm) || fuelCostPerKm <= 0) {
    return DEFAULT_FUEL_COST_PER_KM;
  }
  if (fuelCostPerKm > 20) {
    const scaled = (fuelCostPerKm / FBUS_VND_REFERENCE_COST_PER_KM) * DEFAULT_FUEL_COST_PER_KM;
    return Math.max(MIN_NORMALIZED_FUEL_PCT_PER_KM, Math.min(MAX_NORMALIZED_FUEL_PCT_PER_KM, scaled));
  }
  return fuelCostPerKm;
}

// Guarantees 0.0% is only serialized when internal float64 fuel is truly <= 0
export function formatFuelPct(fuel: number): number {
  if (!Number.isFinite(fuel) || fuel <= 0) return 0;
  if (fuel >= FULL_FUEL_PCT) return FULL_FUEL_PCT;
  return Math.max(0.1, Number(fuel.toFixed(1)));
}

function formatSpeedKmh(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 0;
  const rounded = Number(speed.toFixed(1));
  return rounded === 0 ? 0 : rounded;
}

function formatRemainingDwellSec(sec: number): number {
  if (!Number.isFinite(sec) || sec <= DWELL_EPSILON_SEC) return 0;
  const rounded = Number(sec.toFixed(2));
  return rounded === 0 ? 0 : rounded;
}

function hashStringToPhase(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return ((hash & 0xffff) / 0xffff) * Math.PI * 2;
}

// ponytail: align stops locally without importing osrm.ts so sim.worker avoids bundling 45KB OSRM cache JSON
function normalizeStopsWithGeometry(
  rawStops: readonly TripStop[],
  geometry: WorkerTripInput["geometry"],
  indexed: IndexedPolyline,
): TripStop[] {
  const sorted = [...rawStops].sort((a, b) => a.stopOrder - b.stopOrder);
  if (sorted.length === 0) return [];

  const totalKm = indexed.totalDistanceKm;
  const hasMatchingDistances =
    geometry.stopDistancesKm.length === sorted.length &&
    geometry.stopDistancesKm.every((d) => typeof d === "number" && Number.isFinite(d));

  const rawDistances = hasMatchingDistances
    ? geometry.stopDistancesKm
    : alignStopsToPolylineVertices(
        indexed,
        sorted.map((s) => [s.lng, s.lat]),
      ).stopDistancesKm;

  let prevKm = 0;
  return sorted.map((stop, idx) => {
    const raw = rawDistances[idx] ?? prevKm;
    const clamped = Math.max(prevKm, Math.min(totalKm, Number.isFinite(raw) ? raw : prevKm));
    prevKm = clamped;
    return {
      ...stop,
      distanceFromStartKm: clamped,
    };
  });
}

export function buildReturnRouteCode(routeCode: string): string {
  const trimmed = routeCode.trim();
  if (/-IN$/i.test(trimmed)) {
    return trimmed.replace(/-IN$/i, "-OUT");
  }
  if (/-OUT$/i.test(trimmed)) {
    return trimmed.replace(/-OUT$/i, "-IN");
  }
  if (/^TD-/i.test(trimmed)) {
    return `${trimmed}-OUT`;
  }
  return trimmed;
}

export function buildReturnRouteName(
  routeName: string,
  reversedStops: readonly TripStop[],
): string {
  for (const sep of [" – ", " → ", " - "] as const) {
    if (routeName.includes(sep)) {
      const parts = routeName
        .split(sep)
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (parts.length >= 2) {
        return parts.reverse().join(sep);
      }
    }
  }
  if (reversedStops.length >= 2) {
    return `${reversedStops[0].name} – ${reversedStops[reversedStops.length - 1].name}`;
  }
  return routeName;
}

function buildReversedStopsFromForward(
  forwardStops: readonly TripStop[],
  totalDistanceKm: number,
): TripStop[] {
  let prevKm = 0;
  return [...forwardStops].reverse().map((stop, idx) => {
    const mirrored = Math.max(0, totalDistanceKm - stop.distanceFromStartKm);
    const clamped = Math.max(prevKm, Math.min(totalDistanceKm, mirrored));
    prevKm = clamped;
    return {
      ...stop,
      stopOrder: idx + 1,
      distanceFromStartKm: clamped,
    };
  });
}

function clampFuel(value: number): number {
  if (!Number.isFinite(value)) return FULL_FUEL_PCT;
  return Math.max(0, Math.min(FULL_FUEL_PCT, value));
}

export function toTelemetryPingPayload(state: VehicleSimState): TelemetryPingPayload {
  return {
    tripId: state.tripId,
    vehicleCode: state.vehicleCode,
    lat: state.lat,
    lng: state.lng,
    speedKmh: state.speedKmh,
    fuelLevelPct: state.fuelLevelPct,
    currentStopOrder: state.currentStopOrder,
    headingDeg: state.headingDeg,
    status: state.status,
    ...(state.dispatchPhase ? { dispatchPhase: state.dispatchPhase } : {}),
    progressKm: state.progressKm,
    totalDistanceKm: state.totalDistanceKm,
    remainingDwellSec: state.remainingDwellSec,
  };
}

export class SimulationEngine {
  private readonly vehicles = new Map<string, InternalVehicleRecord>();
  private readonly pendingTerminalPings = new Map<string, TelemetryPingPayload>();
  private readonly hotspots: readonly TrafficHotspot[];
  private readonly trafficLights: readonly TrafficLight[];
  private readonly enableSpeedVariation: boolean;
  private readonly enableTrafficLights: boolean;

  private simulatedEpochMs: number;
  private timeScale: TimeScale;
  private autoLoop: boolean;
  private autoSchedule: boolean;
  private readonly realWorldMode: boolean;
  private dataSourceMode: DataSourceMode;

  constructor(options: SimulationEngineOptions = {}) {
    this.simulatedEpochMs =
      options.initialSimulatedEpochMs !== undefined &&
      Number.isFinite(options.initialSimulatedEpochMs)
        ? options.initialSimulatedEpochMs
        : Date.now();
    this.realWorldMode = options.realWorldMode ?? false;
    this.timeScale = this.realWorldMode ? 1 : (options.timeScale ?? 1);
    this.autoLoop = this.realWorldMode ? false : (options.autoLoop ?? true);
    this.autoSchedule = this.realWorldMode ? true : (options.autoSchedule ?? false);
    this.dataSourceMode = options.dataSourceMode ?? "MOCK";
    this.hotspots = options.hotspots ?? THUDUC_HOTSPOTS;
    this.trafficLights = options.trafficLights ?? THUDUC_TRAFFIC_LIGHTS;
    this.enableSpeedVariation = options.enableSpeedVariation ?? true;
    this.enableTrafficLights = options.enableTrafficLights ?? false;
  }

  public getSimulatedEpochMs(): number {
    return this.simulatedEpochMs;
  }

  public getTimeScale(): TimeScale {
    return this.timeScale;
  }

  public getAutoLoop(): boolean {
    return this.autoLoop;
  }

  public getAutoSchedule(): boolean {
    return this.autoSchedule;
  }

  public getDataSourceMode(): DataSourceMode {
    return this.dataSourceMode;
  }

  public getVehicleState(tripId: string): VehicleSimState | null {
    const rec = this.vehicles.get(tripId);
    return rec ? { ...rec.output } : null;
  }

  public getInternalFuelLevelPct(tripId: string): number | null {
    const rec = this.vehicles.get(tripId);
    return rec ? rec.internalFuelLevelPct : null;
  }

  public setTimeScale(scale: TimeScale): void {
    this.timeScale = this.realWorldMode ? 1 : scale;
  }

  public setAutoLoop(enabled: boolean): void {
    this.autoLoop = this.realWorldMode ? false : enabled;
  }

  public setAutoSchedule(enabled: boolean, nowMs = Date.now()): void {
    this.autoSchedule = this.realWorldMode ? true : enabled;
    if (this.autoSchedule) {
      this.clearAllManualOverrides();
      this.evaluateAllSchedules();
    } else {
      for (const rec of this.vehicles.values()) {
        rec.returningToDepot = false;
      }
    }
    this.refreshAllOutputs(nowMs);
  }

  public setDataSourceMode(mode: DataSourceMode): void {
    this.dataSourceMode = mode;
  }

  public setSimulatedEpochMs(epochMs: number, nowMs = Date.now()): void {
    if (this.realWorldMode || !Number.isFinite(epochMs)) return;
    this.simulatedEpochMs = epochMs;
    this.clearAllManualOverrides();
    this.evaluateAllSchedules();
    this.refreshAllOutputs(nowMs);
  }

  public jumpToMorningRushHour(nowMs = Date.now()): number {
    if (this.realWorldMode) return this.simulatedEpochMs;
    this.simulatedEpochMs = jumpToMorningRushHour(this.simulatedEpochMs);
    this.clearAllManualOverrides();
    this.evaluateAllSchedules();
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  public jumpToEveningRushHour(nowMs = Date.now()): number {
    if (this.realWorldMode) return this.simulatedEpochMs;
    this.simulatedEpochMs = jumpToEveningRushHour(this.simulatedEpochMs);
    this.clearAllManualOverrides();
    this.evaluateAllSchedules();
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  public jumpToRushHour(period: RushHourPreset, nowMs = Date.now()): number {
    if (this.realWorldMode) return this.simulatedEpochMs;
    this.simulatedEpochMs = jumpToRushHourPreset(this.simulatedEpochMs, period);
    this.clearAllManualOverrides();
    this.evaluateAllSchedules();
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  private buildVehicleLegs(item: WorkerTripInput): {
    forwardLeg: VehicleRouteLeg;
    returnLeg: VehicleRouteLeg;
  } {
    const { trip, geometry, returnGeometry } = item;
    const forwardIndexed = indexPolyline(geometry.coordinates);
    const forwardStops = normalizeStopsWithGeometry(trip.stops, geometry, forwardIndexed);
    const forwardTrafficLights = this.enableTrafficLights
      ? projectTrafficLightsOnPolyline(forwardIndexed, this.trafficLights)
      : [];

    const forwardLeg: VehicleRouteLeg = {
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      stops: forwardStops,
      indexed: forwardIndexed,
      routeTrafficLights: forwardTrafficLights,
    };

    const renumberedReversedStops: TripStop[] = [...forwardStops]
      .reverse()
      .map((stop, idx) => ({
        ...stop,
        stopOrder: idx + 1,
      }));

    let returnIndexed: IndexedPolyline;
    let returnStops: TripStop[];

    if (returnGeometry && returnGeometry.coordinates.length >= 2) {
      returnIndexed = indexPolyline(returnGeometry.coordinates);
      returnStops = normalizeStopsWithGeometry(
        renumberedReversedStops,
        returnGeometry,
        returnIndexed,
      );
    } else {
      const reversedCoords = [...geometry.coordinates].reverse();
      returnIndexed = indexPolyline(reversedCoords);
      returnStops = buildReversedStopsFromForward(forwardStops, returnIndexed.totalDistanceKm);
    }

    const returnTrafficLights = this.enableTrafficLights
      ? projectTrafficLightsOnPolyline(returnIndexed, this.trafficLights)
      : [];

    const returnLeg: VehicleRouteLeg = {
      routeCode: buildReturnRouteCode(trip.routeCode),
      routeName: buildReturnRouteName(trip.routeName, returnStops),
      stops: returnStops,
      indexed: returnIndexed,
      routeTrafficLights: returnTrafficLights,
    };

    return { forwardLeg, returnLeg };
  }

  private applyActiveLeg(rec: InternalVehicleRecord): void {
    const leg = rec.isReturning ? rec.returnLeg : rec.forwardLeg;
    rec.routeCode = leg.routeCode;
    rec.routeName = leg.routeName;
    rec.stops = leg.stops;
    rec.indexed = leg.indexed;
    rec.routeTrafficLights = leg.routeTrafficLights;
  }

  private resolveScheduleWindows(
    item: WorkerTripInput,
    forwardLeg: VehicleRouteLeg,
  ): ScheduleWindowUtc7[] {
    if (Array.isArray(item.scheduleWindowsUtc7) && item.scheduleWindowsUtc7.length > 0) {
      return item.scheduleWindowsUtc7.map((w) => ({ ...w }));
    }
    const durationMin = computeScheduleWindowMinutes(
      forwardLeg.indexed.totalDistanceKm,
      item.trip.avgSpeedKmh,
      forwardLeg.stops.length,
    );
    return buildScheduleWindowsFromDepartures([item.trip.departureTime], durationMin);
  }

  private getCurrentScheduleSlotKey(rec: InternalVehicleRecord): string {
    const ev = evaluateScheduleAtEpoch(rec.scheduleWindows, this.simulatedEpochMs);
    if (ev.activeWindowKey) return ev.activeWindowKey;
    return ev.nextWindow ? `OFF:${ev.nextWindow.startMin}` : "OFF";
  }

  private clearAllManualOverrides(): void {
    for (const rec of this.vehicles.values()) {
      rec.manualOverride = null;
      rec.manualOverrideSlotKey = null;
    }
  }

  private parkAtOriginDepot(rec: InternalVehicleRecord): void {
    rec.returningToDepot = false;
    rec.isReturning = false;
    this.applyActiveLeg(rec);
    rec.progressKm = 0;
    rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
    rec.remainingDwellSec = 0;
    rec.status = "IDLE";
    rec.haltedAtTerminalAfterDwell = false;
    rec.manualOverride = null;
    rec.manualOverrideSlotKey = null;
    rec.dispatchPhase = rec.trip.isStandby ? "STANDBY_DEPOT" : "DEPOT_IDLE";
    // Auto-refuel to 100% whenever a bus parks at the FPTU Campus depot between trips
    if (this.realWorldMode || this.autoSchedule) {
      rec.internalFuelLevelPct = FULL_FUEL_PCT;
    }
  }

  private beginReturnToOriginDepot(rec: InternalVehicleRecord): void {
    const DEPOT_SNAP_TOLERANCE_KM = 0.05;

    if (!rec.isReturning) {
      if (rec.progressKm <= DEPOT_SNAP_TOLERANCE_KM) {
        this.parkAtOriginDepot(rec);
        return;
      }

      samplePolylineAtKm(rec.forwardLeg.indexed, rec.progressKm, rec.sample);
      const projected = projectPointOntoPolylineKm(
        rec.returnLeg.indexed,
        rec.sample.lat,
        rec.sample.lng,
      );
      const returnStartKm = Math.max(
        0,
        Math.min(rec.returnLeg.indexed.totalDistanceKm, projected.progressKm),
      );

      if (returnStartKm >= rec.returnLeg.indexed.totalDistanceKm - DEPOT_SNAP_TOLERANCE_KM) {
        this.parkAtOriginDepot(rec);
        return;
      }

      rec.isReturning = true;
      rec.returningToDepot = true;
      this.applyActiveLeg(rec);
      rec.progressKm = returnStartKm;
      rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
      rec.status = "RUNNING";
      return;
    }

    // Already on return leg heading toward origin depot
    if (rec.progressKm >= rec.returnLeg.indexed.totalDistanceKm - DEPOT_SNAP_TOLERANCE_KM) {
      this.parkAtOriginDepot(rec);
      return;
    }

    rec.returningToDepot = true;
    rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? 1;
    rec.remainingDwellSec = 0;
    rec.haltedAtTerminalAfterDwell = false;
    rec.status = "RUNNING";
  }

  private evaluateAllSchedules(): void {
    if (!this.autoSchedule) return;
    for (const rec of this.vehicles.values()) {
      this.evaluateVehicleSchedule(rec);
    }
  }

  private evaluateVehicleSchedule(rec: InternalVehicleRecord, isInitialSeed = false): void {
    if (this.realWorldMode) {
      this.evaluateRealWorldVehicleSchedule(rec, isInitialSeed);
      return;
    }

    if (!this.autoSchedule || rec.scheduleWindows.length === 0) return;

    const ev = evaluateScheduleAtEpoch(rec.scheduleWindows, this.simulatedEpochMs);
    const slotKey = ev.activeWindowKey ?? (ev.nextWindow ? `OFF:${ev.nextWindow.startMin}` : "OFF");

    if (rec.manualOverride !== null && rec.manualOverrideSlotKey !== slotKey) {
      rec.manualOverride = null;
      rec.manualOverrideSlotKey = null;
    }

    if (ev.activeWindow !== null) {
      if (rec.manualOverride === "PAUSED") return;

      if (rec.returningToDepot) {
        rec.returningToDepot = false;
      }

      if (rec.status === "IDLE") {
        rec.status = "RUNNING";
        rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
        rec.remainingDwellSec = 0;
        rec.haltedAtTerminalAfterDwell = false;
      } else if (rec.status === "COMPLETED") {
        rec.isReturning = false;
        this.applyActiveLeg(rec);
        rec.progressKm = 0;
        rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
        rec.remainingDwellSec = 0;
        rec.haltedAtTerminalAfterDwell = false;
        rec.status = "RUNNING";
      }
      return;
    }

    // Outside scheduled operating window: return to original departure depot
    if (rec.manualOverride === "RUNNING") return;
    if (rec.status === "IDLE" && !rec.isReturning && rec.progressKm <= PROGRESS_EPSILON_KM) {
      rec.returningToDepot = false;
      return;
    }
    if (rec.returningToDepot) return;

    this.beginReturnToOriginDepot(rec);
  }

  private evaluateRealWorldVehicleSchedule(
    rec: InternalVehicleRecord,
    isInitialSeed: boolean,
  ): void {
    if (rec.trip.isStandby) {
      rec.dispatchPhase = "STANDBY_DEPOT";
      rec.status = "IDLE";
      rec.returningToDepot = false;
      rec.isReturning = false;
      rec.progressKm = 0;
      return;
    }

    const timeline = rec.realWorldTimeline;
    if (!timeline) {
      this.parkAtOriginDepot(rec);
      return;
    }

    // If the bus is actively running its passenger leg or returning to depot, let physics complete it naturally
    if (!isInitialSeed) {
      if (
        rec.dispatchPhase === "IN_SERVICE" &&
        !rec.hasCompletedCurrentTrip &&
        (rec.status === "RUNNING" || rec.status === "DWELLING")
      ) {
        return;
      }
      if (rec.dispatchPhase === "RETURNING_TO_DEPOT" && rec.status === "RUNNING") {
        return;
      }
      if (rec.dispatchPhase === "DEADHEAD_TO_ORIGIN" && rec.status === "RUNNING") {
        return;
      }
    }

    const ev = evaluateRealWorldPhase(timeline, this.simulatedEpochMs);

    if (rec.hasCompletedCurrentTrip) {
      if (ev.phase === "DEPOT_IDLE") {
        this.parkAtOriginDepot(rec);
      }
      return;
    }

    if (ev.phase === "DEPOT_IDLE") {
      this.parkAtOriginDepot(rec);
      return;
    }

    if (ev.phase === "DEADHEAD_TO_ORIGIN") {
      rec.dispatchPhase = "DEADHEAD_TO_ORIGIN";
      rec.returningToDepot = false;
      rec.isReturning = true;
      this.applyActiveLeg(rec);
      const frac = isInitialSeed && ev.legFraction !== null ? ev.legFraction : 0;
      rec.progressKm = frac * rec.indexed.totalDistanceKm;
      rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
      rec.status = "RUNNING";
      if (isInitialSeed) {
        const burn = resolveFuelBurnPctPerKm(rec.trip.fuelCostPerKm) * rec.progressKm;
        rec.internalFuelLevelPct = Math.max(AUTO_REFUEL_LOW_THRESHOLD_PCT, FULL_FUEL_PCT - burn);
      }
      return;
    }

    if (ev.phase === "STAGING_AT_ORIGIN") {
      rec.dispatchPhase = "STAGING_AT_ORIGIN";
      rec.returningToDepot = false;
      rec.isReturning = false;
      this.applyActiveLeg(rec);
      rec.progressKm = 0;
      rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
      rec.status = "IDLE";
      return;
    }

    if (ev.phase === "IN_SERVICE") {
      rec.dispatchPhase = "IN_SERVICE";
      rec.returningToDepot = false;
      rec.isReturning = false;
      this.applyActiveLeg(rec);
      const frac = isInitialSeed && ev.legFraction !== null ? ev.legFraction : 0;
      rec.progressKm = frac * rec.indexed.totalDistanceKm;
      const nextAhead =
        rec.stops.find((s) => s.distanceFromStartKm > rec.progressKm + PROGRESS_EPSILON_KM) ??
        rec.stops[rec.stops.length - 1];
      rec.currentStopOrder = nextAhead?.stopOrder ?? rec.stops[1]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
      rec.status = "RUNNING";
      if (isInitialSeed) {
        const burn = resolveFuelBurnPctPerKm(rec.trip.fuelCostPerKm) * rec.progressKm;
        rec.internalFuelLevelPct = Math.max(AUTO_REFUEL_LOW_THRESHOLD_PCT, FULL_FUEL_PCT - burn);
      }
      return;
    }

    if (ev.phase === "RETURNING_TO_DEPOT") {
      rec.hasCompletedCurrentTrip = true;
      rec.dispatchPhase = "RETURNING_TO_DEPOT";
      rec.returningToDepot = true;
      rec.isReturning = true;
      this.applyActiveLeg(rec);
      const frac = isInitialSeed && ev.legFraction !== null ? ev.legFraction : 0;
      rec.progressKm = frac * rec.indexed.totalDistanceKm;
      rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
      rec.status = "RUNNING";
      if (rec.internalFuelLevelPct < AUTO_REFUEL_LOW_THRESHOLD_PCT) {
        rec.internalFuelLevelPct = FULL_FUEL_PCT;
      }
    }
  }

  public syncActiveTrips(
    incoming: readonly WorkerTripInput[],
    options: { dataSourceMode?: DataSourceMode; nowMs?: number } = {},
  ): void {
    const nowMs = options.nowMs ?? Date.now();
    if (this.realWorldMode) {
      this.simulatedEpochMs = nowMs;
    }
    if (options.dataSourceMode) {
      this.dataSourceMode = options.dataSourceMode;
    }

    const nextIds = new Set<string>();

    for (let itemIndex = 0; itemIndex < incoming.length; itemIndex += 1) {
      const item = incoming[itemIndex];
      const { trip, geometry } = item;
      if (geometry.coordinates.length === 0) continue;

      nextIds.add(trip.tripId);
      const { forwardLeg, returnLeg } = this.buildVehicleLegs(item);
      const scheduleWindows = this.resolveScheduleWindows(item, forwardLeg);
      const realWorldTimeline = trip.isStandby
        ? null
        : buildRealWorldTripTimeline({
            departureTimeIso: trip.departureTime,
            firstStop: forwardLeg.stops[0],
            forwardDistanceKm: forwardLeg.indexed.totalDistanceKm,
            returnDistanceKm: returnLeg.indexed.totalDistanceKm,
            avgSpeedKmh: trip.avgSpeedKmh,
            stopCount: forwardLeg.stops.length,
          });
      const depotBayPose = computeFptuDepotBayPose(
        resolveDepotBayIndex(trip.vehicleCode, itemIndex),
      );
      const existing = this.vehicles.get(trip.tripId);

      if (existing) {
        // Preserve ALL dynamic fields (including round-trip leg direction & depot return) across 30s/60s live refreshes
        existing.trip = trip;
        existing.forwardLeg = forwardLeg;
        existing.returnLeg = returnLeg;
        existing.scheduleWindows = scheduleWindows;
        existing.realWorldTimeline = realWorldTimeline;
        existing.depotBayPose = depotBayPose;
        this.applyActiveLeg(existing);
        existing.initialFuelLevelPct = clampFuel(trip.fuelLevelPct);
        existing.progressKm = Math.max(
          0,
          Math.min(existing.indexed.totalDistanceKm, existing.progressKm),
        );
        if (existing.stops.length > 0) {
          const matchingTarget = existing.stops.find(
            (s) => s.stopOrder === existing.currentStopOrder,
          );
          const isAdvancingStatus =
            existing.status === "RUNNING" ||
            (existing.status === "PAUSED" && existing.pausedFromStatus === "RUNNING");
          const targetShiftedBehind =
            isAdvancingStatus &&
            !existing.haltedAtTerminalAfterDwell &&
            matchingTarget !== undefined &&
            matchingTarget.distanceFromStartKm < existing.progressKm;

          if (!matchingTarget || targetShiftedBehind) {
            const nextAhead = existing.stops.find(
              (s) => s.distanceFromStartKm > existing.progressKm,
            );
            existing.currentStopOrder = (
              nextAhead ?? existing.stops[existing.stops.length - 1]
            ).stopOrder;
          }
        }
        this.evaluateVehicleSchedule(existing, false);
        this.refreshVehicleOutput(existing, nowMs);
      } else {
        const firstStopOrder = forwardLeg.stops[0]?.stopOrder ?? 1;
        const initialFuel = clampFuel(trip.fuelLevelPct);
        const sample: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };
        const record: InternalVehicleRecord = {
          trip,
          forwardLeg,
          returnLeg,
          isReturning: false,
          returningToDepot: false,
          dispatchPhase: trip.isStandby ? "STANDBY_DEPOT" : "DEPOT_IDLE",
          realWorldTimeline,
          depotBayPose,
          hasCompletedCurrentTrip: false,
          scheduleWindows,
          manualOverride: null,
          manualOverrideSlotKey: null,
          routeCode: forwardLeg.routeCode,
          routeName: forwardLeg.routeName,
          stops: forwardLeg.stops,
          indexed: forwardLeg.indexed,
          routeTrafficLights: forwardLeg.routeTrafficLights,
          phaseOffsetRad: hashStringToPhase(trip.tripId),
          initialFuelLevelPct: initialFuel,
          internalFuelLevelPct: initialFuel,
          status: "IDLE",
          pausedFromStatus: "RUNNING",
          haltedAtTerminalAfterDwell: false,
          progressKm: 0,
          currentStopOrder: firstStopOrder,
          remainingDwellSec: 0,
          manualTrafficJam: false,
          sample,
          output: {
            tripId: trip.tripId,
            vehicleCode: trip.vehicleCode,
            routeCode: forwardLeg.routeCode,
            routeName: forwardLeg.routeName,
            lat: this.realWorldMode ? depotBayPose.lat : (forwardLeg.stops[0]?.lat ?? 0),
            lng: this.realWorldMode ? depotBayPose.lng : (forwardLeg.stops[0]?.lng ?? 0),
            speedKmh: 0,
            fuelLevelPct: formatFuelPct(initialFuel),
            currentStopOrder: firstStopOrder,
            headingDeg: this.realWorldMode ? depotBayPose.headingDeg : 0,
            nextStopName: forwardLeg.stops[1]?.name ?? null,
            status: "IDLE",
            remainingDwellSec: 0,
            progressKm: 0,
            totalDistanceKm: forwardLeg.indexed.totalDistanceKm,
            manualTrafficJam: false,
            inRushHourHotspotId: null,
            lowFuelWarning: formatFuelPct(initialFuel) < LOW_FUEL_WARNING_THRESHOLD_PCT,
            etaToNextStopSec: null,
            updatedAtMs: nowMs,
            dispatchPhase: trip.isStandby ? "STANDBY_DEPOT" : "DEPOT_IDLE",
            isStandby: Boolean(trip.isStandby),
            departureTimeIso: trip.isStandby ? null : trip.departureTime,
            secondsUntilDeparture: null,
            depotBayIndex: depotBayPose.bayIndex,
          },
        };
        this.evaluateVehicleSchedule(record, true);
        this.refreshVehicleOutput(record, nowMs);
        this.vehicles.set(trip.tripId, record);
      }
    }

    for (const existingId of Array.from(this.vehicles.keys())) {
      if (!nextIds.has(existingId)) {
        this.vehicles.delete(existingId);
      }
    }
  }

  public startVehicle(tripId: string, nowMs = Date.now()): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    if (this.autoSchedule) {
      rec.manualOverride = "RUNNING";
      rec.manualOverrideSlotKey = this.getCurrentScheduleSlotKey(rec);
    }

    if (rec.status === "IDLE") {
      rec.returningToDepot = false;
      rec.status = "RUNNING";
      rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
      rec.haltedAtTerminalAfterDwell = false;
    } else if (rec.status === "PAUSED") {
      rec.status = rec.pausedFromStatus;
      this.maybeUnblockTerminalAfterRefuel(rec);
    }

    this.refreshVehicleOutput(rec, nowMs);
  }

  public pauseVehicle(tripId: string, nowMs = Date.now()): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    if (this.autoSchedule) {
      rec.manualOverride = "PAUSED";
      rec.manualOverrideSlotKey = this.getCurrentScheduleSlotKey(rec);
    }

    if (rec.status === "RUNNING" || rec.status === "DWELLING") {
      rec.pausedFromStatus = rec.status;
      rec.status = "PAUSED";
      this.refreshVehicleOutput(rec, nowMs);
    }
  }

  public startOnlyVehicle(tripId: string, nowMs = Date.now()): void {
    for (const id of this.vehicles.keys()) {
      if (id !== tripId) {
        this.pauseVehicle(id, nowMs);
      }
    }

    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    if (rec.status === "COMPLETED") {
      this.restartVehicle(tripId, { autoStart: true, nowMs });
      return;
    }

    this.startVehicle(tripId, nowMs);
  }

  public startAll(nowMs = Date.now()): void {
    for (const tripId of this.vehicles.keys()) {
      this.startVehicle(tripId, nowMs);
    }
  }

  public pauseAll(nowMs = Date.now()): void {
    for (const tripId of this.vehicles.keys()) {
      this.pauseVehicle(tripId, nowMs);
    }
  }

  public toggleTrafficJam(tripId: string, enabled?: boolean, nowMs = Date.now()): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    rec.manualTrafficJam = enabled !== undefined ? enabled : !rec.manualTrafficJam;
    this.refreshVehicleOutput(rec, nowMs);
  }

  public triggerLowFuel(tripId: string, nowMs = Date.now()): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    const wasEmpty = rec.internalFuelLevelPct <= 0;
    rec.internalFuelLevelPct = LOW_FUEL_TRIGGER_PCT;
    if (wasEmpty) {
      this.maybeUnblockTerminalAfterRefuel(rec);
    }
    this.refreshVehicleOutput(rec, nowMs);
  }

  public refuelFull(tripId: string, nowMs = Date.now()): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    rec.internalFuelLevelPct = FULL_FUEL_PCT;
    this.maybeUnblockTerminalAfterRefuel(rec);
    this.refreshVehicleOutput(rec, nowMs);
  }

  public restartVehicle(
    tripId: string,
    options: { autoStart?: boolean; nowMs?: number } = {},
  ): void {
    const rec = this.vehicles.get(tripId);
    if (!rec) return;

    const nowMs = options.nowMs ?? Date.now();
    const autoStart = options.autoStart ?? true;

    rec.isReturning = false;
    rec.returningToDepot = false;
    this.applyActiveLeg(rec);
    rec.progressKm = 0;
    rec.remainingDwellSec = 0;
    rec.manualTrafficJam = false;
    rec.pausedFromStatus = "RUNNING";
    rec.haltedAtTerminalAfterDwell = false;
    rec.internalFuelLevelPct =
      rec.initialFuelLevelPct > 0 ? rec.initialFuelLevelPct : FULL_FUEL_PCT;

    if (autoStart) {
      rec.status = "RUNNING";
      rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
      if (this.autoSchedule) {
        rec.manualOverride = "RUNNING";
        rec.manualOverrideSlotKey = this.getCurrentScheduleSlotKey(rec);
      }
    } else {
      rec.status = "IDLE";
      rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
      if (this.autoSchedule) {
        rec.manualOverride = "PAUSED";
        rec.manualOverrideSlotKey = this.getCurrentScheduleSlotKey(rec);
      }
    }

    this.refreshVehicleOutput(rec, nowMs);
  }

  public restartAll(options: { autoStart?: boolean; nowMs?: number } = {}): void {
    for (const tripId of this.vehicles.keys()) {
      this.restartVehicle(tripId, options);
    }
  }

  public step(rawDtRealSec: number, nowMs = Date.now()): FleetSnapshot {
    const dtRealSec = clampDtRealSec(rawDtRealSec);
    const dtSimSec = dtRealSec * this.timeScale;

    if (this.realWorldMode) {
      this.simulatedEpochMs = nowMs;
    } else if (dtSimSec > 0) {
      this.simulatedEpochMs += dtSimSec * 1000;
    }

    for (const rec of this.vehicles.values()) {
      this.stepVehicle(rec, dtSimSec);
      this.refreshVehicleOutput(rec, nowMs);
    }

    return this.getSnapshot(nowMs);
  }

  public getSnapshot(nowMs = Date.now()): FleetSnapshot {
    const routes: FleetSnapshotRoute[] = [];
    const vehicles: VehicleSimState[] = [];

    for (const rec of this.vehicles.values()) {
      routes.push({
        tripId: rec.trip.tripId,
        routeCode: rec.routeCode,
        routeName: rec.routeName,
        stops: rec.stops,
      });
      vehicles.push({ ...rec.output });
    }

    return {
      simulatedTimeIso: new Date(this.simulatedEpochMs).toISOString(),
      timeScale: this.timeScale,
      isRushHour: isRushHour(this.simulatedEpochMs),
      dataSourceMode: this.dataSourceMode,
      routes,
      vehicles,
      updatedAtIso: new Date(nowMs).toISOString(),
    };
  }

  private enqueueTerminalCompletionPing(
    rec: InternalVehicleRecord,
    nextDispatchPhase: VehicleDispatchPhase,
  ): void {
    if (rec.trip.isStandby) return;
    const endKm = rec.forwardLeg.indexed.totalDistanceKm;
    const endSample = samplePolylineAtKm(rec.forwardLeg.indexed, endKm);
    const lastStopOrder =
      rec.forwardLeg.stops[rec.forwardLeg.stops.length - 1]?.stopOrder ?? rec.currentStopOrder;

    this.pendingTerminalPings.set(rec.trip.tripId, {
      tripId: rec.trip.tripId,
      vehicleCode: rec.trip.vehicleCode,
      lat: endSample.lat,
      lng: endSample.lng,
      speedKmh: 0,
      fuelLevelPct: formatFuelPct(rec.internalFuelLevelPct),
      currentStopOrder: lastStopOrder,
      headingDeg: endSample.headingDeg,
      status: "COMPLETED",
      dispatchPhase: nextDispatchPhase,
      progressKm: endKm,
      totalDistanceKm: endKm,
      remainingDwellSec: 0,
    });
  }

  public getActivePingPayloads(): TelemetryPingPayload[] {
    const pings: TelemetryPingPayload[] = [];
    const emittedTripIds = new Set<string>();

    // Always drain final COMPLETED arrival pings first so F-BUS DB never freezes mid-route
    for (const [tripId, terminalPing] of this.pendingTerminalPings.entries()) {
      pings.push(terminalPing);
      emittedTripIds.add(tripId);
    }
    this.pendingTerminalPings.clear();

    for (const rec of this.vehicles.values()) {
      if (rec.trip.isStandby || emittedTripIds.has(rec.trip.tripId)) continue;
      if (this.realWorldMode) {
        if (
          rec.dispatchPhase === "DEADHEAD_TO_ORIGIN" ||
          rec.dispatchPhase === "STAGING_AT_ORIGIN" ||
          rec.dispatchPhase === "IN_SERVICE" ||
          rec.dispatchPhase === "RETURNING_TO_DEPOT"
        ) {
          pings.push(toTelemetryPingPayload(rec.output));
        }
        continue;
      }
      if (rec.status === "RUNNING" || rec.status === "DWELLING") {
        pings.push(toTelemetryPingPayload(rec.output));
      }
    }
    return pings;
  }

  private reverseDirectionForRoundTrip(rec: InternalVehicleRecord): void {
    rec.isReturning = !rec.isReturning;
    this.applyActiveLeg(rec);
    rec.progressKm = 0;
    rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
    rec.remainingDwellSec = 0;
    rec.status = "RUNNING";
    rec.haltedAtTerminalAfterDwell = false;
  }

  private maybeUnblockTerminalAfterRefuel(rec: InternalVehicleRecord): void {
    if (
      !rec.haltedAtTerminalAfterDwell ||
      rec.status !== "RUNNING" ||
      rec.internalFuelLevelPct <= 0
    ) {
      return;
    }

    rec.haltedAtTerminalAfterDwell = false;
    if (this.autoLoop) {
      this.reverseDirectionForRoundTrip(rec);
    } else {
      rec.status = "COMPLETED";
    }
  }

  private stepVehicle(rec: InternalVehicleRecord, dtSimSec: number): void {
    if (dtSimSec <= 0) return;
    this.evaluateVehicleSchedule(rec);
    if (rec.status === "IDLE" || rec.status === "PAUSED" || rec.status === "COMPLETED") {
      return;
    }

    if (rec.status === "DWELLING") {
      const currentDwell = Number.isFinite(rec.remainingDwellSec) ? rec.remainingDwellSec : 0;
      rec.remainingDwellSec = Math.max(0, currentDwell - dtSimSec);
      if (rec.remainingDwellSec <= DWELL_EPSILON_SEC) {
        // ponytail: atomic dwell-exit transition without sub-tick movement splitting
        rec.remainingDwellSec = 0;
        const stopIdx = rec.stops.findIndex((s) => s.stopOrder === rec.currentStopOrder);
        const isTerminal = stopIdx === -1 || stopIdx >= rec.stops.length - 1;

        if (isTerminal) {
          if (this.realWorldMode) {
            rec.hasCompletedCurrentTrip = true;
            if (rec.internalFuelLevelPct < AUTO_REFUEL_LOW_THRESHOLD_PCT) {
              rec.internalFuelLevelPct = FULL_FUEL_PCT;
            }
            if (rec.realWorldTimeline?.startsAtFptu) {
              this.enqueueTerminalCompletionPing(rec, "RETURNING_TO_DEPOT");
              // OUT trip ended at outer terminal: drive empty back to FPTU Campus depot
              rec.dispatchPhase = "RETURNING_TO_DEPOT";
              rec.returningToDepot = true;
              rec.isReturning = true;
              this.applyActiveLeg(rec);
              rec.progressKm = 0;
              rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? 1;
              rec.remainingDwellSec = 0;
              rec.haltedAtTerminalAfterDwell = false;
              rec.status = "RUNNING";
            } else {
              this.enqueueTerminalCompletionPing(rec, "DEPOT_IDLE");
              // IN trip ended right at FPTU Campus: park in depot bay & auto-refuel 100%
              this.parkAtOriginDepot(rec);
            }
          } else if (!this.autoLoop) {
            this.enqueueTerminalCompletionPing(rec, rec.dispatchPhase);
            rec.status = "COMPLETED";
            rec.haltedAtTerminalAfterDwell = false;
          } else if (rec.internalFuelLevelPct > 0) {
            this.reverseDirectionForRoundTrip(rec);
          } else {
            // Auto-Loop ON but fuel hit 0% at terminal: exit DWELLING halted until refueled/restarted
            rec.status = "RUNNING";
            rec.haltedAtTerminalAfterDwell = true;
            rec.progressKm =
              rec.stops[stopIdx]?.distanceFromStartKm ?? rec.indexed.totalDistanceKm;
          }
        } else {
          rec.currentStopOrder = rec.stops[stopIdx + 1].stopOrder;
          rec.status = "RUNNING";
        }
      }
      return;
    }

    // status === "RUNNING"
    if (rec.internalFuelLevelPct <= 0) {
      return;
    }

    if (rec.haltedAtTerminalAfterDwell) {
      this.maybeUnblockTerminalAfterRefuel(rec);
      if (rec.status !== "RUNNING") return;
    }

    samplePolylineAtKm(rec.indexed, rec.progressKm, rec.sample);
    const activeHotspot = findActiveRushHourHotspot(
      rec.sample.lat,
      rec.sample.lng,
      this.simulatedEpochMs,
      this.hotspots,
    );
    const effectiveSpeedKmh = this.computeEffectiveSpeedKmh(rec, activeHotspot);
    if (effectiveSpeedKmh <= 0) return;

    const rawDeltaKm = (effectiveSpeedKmh / 3600) * dtSimSec;
    const baseFuelCost = resolveFuelBurnPctPerKm(rec.trip.fuelCostPerKm);
    const congestionMultiplier =
      effectiveSpeedKmh < CONGESTION_FUEL_SPEED_THRESHOLD_KMH
        ? CONGESTION_FUEL_MULTIPLIER
        : 1.0;
    const fuelBurnPerKm = baseFuelCost * congestionMultiplier;
    const maxFuelKm = fuelBurnPerKm > 0 ? rec.internalFuelLevelPct / fuelBurnPerKm : Infinity;

    const reachableDeltaKm = Math.min(rawDeltaKm, maxFuelKm);
    const prevProgressKm = rec.progressKm;
    const candidateNextKm = Math.min(
      rec.indexed.totalDistanceKm,
      prevProgressKm + reachableDeltaKm,
    );

    const targetStopIndex = rec.stops.findIndex(
      (s) => s.stopOrder === rec.currentStopOrder,
    );
    const targetStop = targetStopIndex >= 0 ? rec.stops[targetStopIndex] : undefined;

    // 1D Arc-Length Crossing: immune to off-road stop coordinates (~70m), 10x speed steps, and coincident stops
    const crossedTargetStop =
      targetStop !== undefined &&
      candidateNextKm + PROGRESS_EPSILON_KM >= targetStop.distanceFromStartKm;

    // Red-light stop clamp: prevents fast 10x ticks from jumping through a RED intersection ahead
    const approachingRedLight = this.findRedLightCrossing(rec, prevProgressKm, candidateNextKm);
    if (
      approachingRedLight &&
      (!crossedTargetStop ||
        !targetStop ||
        approachingRedLight.distanceKm - TRAFFIC_LIGHT_STOP_LINE_OFFSET_KM <
          targetStop.distanceFromStartKm)
    ) {
      const stopLineKm = Math.max(
        prevProgressKm,
        approachingRedLight.distanceKm - TRAFFIC_LIGHT_STOP_LINE_OFFSET_KM,
      );
      const actualDeltaKm = Math.max(0, stopLineKm - prevProgressKm);
      rec.progressKm = stopLineKm;
      const burned = actualDeltaKm * fuelBurnPerKm;
      const remainingFuel = rec.internalFuelLevelPct - burned;
      rec.internalFuelLevelPct = remainingFuel <= FUEL_ZERO_EPSILON ? 0 : remainingFuel;
      return;
    }

    if (crossedTargetStop && targetStop) {
      const actualDeltaKm = Math.max(0, targetStop.distanceFromStartKm - prevProgressKm);
      rec.progressKm = Math.max(prevProgressKm, targetStop.distanceFromStartKm);
      const burned = actualDeltaKm * fuelBurnPerKm;
      const remainingFuel = rec.internalFuelLevelPct - burned;
      rec.internalFuelLevelPct = remainingFuel <= FUEL_ZERO_EPSILON ? 0 : remainingFuel;

      const isTerminal = targetStopIndex === rec.stops.length - 1;
      if (this.realWorldMode && rec.dispatchPhase === "DEADHEAD_TO_ORIGIN" && isTerminal) {
        // Reached the origin stop of an IN trip: stage & wait until exact departureTime
        rec.isReturning = false;
        this.applyActiveLeg(rec);
        rec.progressKm = 0;
        rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
        rec.remainingDwellSec = 0;
        rec.haltedAtTerminalAfterDwell = false;
        const departureMs = rec.realWorldTimeline?.departureMs ?? Infinity;
        if (this.simulatedEpochMs >= departureMs) {
          rec.dispatchPhase = "IN_SERVICE";
          rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
          rec.status = "RUNNING";
        } else {
          rec.dispatchPhase = "STAGING_AT_ORIGIN";
          rec.status = "IDLE";
        }
        return;
      }

      if (rec.returningToDepot && isTerminal) {
        this.parkAtOriginDepot(rec);
        return;
      }

      rec.status = "DWELLING";
      rec.currentStopOrder = targetStop.stopOrder;
      rec.remainingDwellSec = isTerminal ? TERMINAL_DWELL_SEC : INTERMEDIATE_DWELL_SEC;
      return;
    }

    const actualDeltaKm = Math.max(0, candidateNextKm - prevProgressKm);
    rec.progressKm = candidateNextKm;

    if (fuelBurnPerKm > 0 && rawDeltaKm >= maxFuelKm) {
      rec.internalFuelLevelPct = 0;
    } else {
      const remainingFuel = rec.internalFuelLevelPct - actualDeltaKm * fuelBurnPerKm;
      rec.internalFuelLevelPct = remainingFuel <= FUEL_ZERO_EPSILON ? 0 : remainingFuel;
    }

    // Fallback completion/dwell guard: prevent any bus from ever stalling in RUNNING at end-of-polyline
    if (rec.progressKm + PROGRESS_EPSILON_KM >= rec.indexed.totalDistanceKm) {
      rec.progressKm = rec.indexed.totalDistanceKm;
      if (rec.indexed.totalDistanceKm === 0) {
        if (!this.autoLoop) {
          rec.status = "COMPLETED";
        }
      } else if (this.realWorldMode && rec.dispatchPhase === "DEADHEAD_TO_ORIGIN") {
        rec.isReturning = false;
        this.applyActiveLeg(rec);
        rec.progressKm = 0;
        rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
        rec.remainingDwellSec = 0;
        rec.haltedAtTerminalAfterDwell = false;
        const departureMs = rec.realWorldTimeline?.departureMs ?? Infinity;
        if (this.simulatedEpochMs >= departureMs) {
          rec.dispatchPhase = "IN_SERVICE";
          rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
          rec.status = "RUNNING";
        } else {
          rec.dispatchPhase = "STAGING_AT_ORIGIN";
          rec.status = "IDLE";
        }
      } else if (rec.returningToDepot) {
        this.parkAtOriginDepot(rec);
      } else {
        rec.status = "DWELLING";
        rec.currentStopOrder = rec.stops[rec.stops.length - 1]?.stopOrder ?? rec.currentStopOrder;
        rec.remainingDwellSec = TERMINAL_DWELL_SEC;
      }
    }
  }

  private findBlockingRedLight(rec: InternalVehicleRecord): ProjectedTrafficLight | null {
    if (
      !this.enableTrafficLights ||
      rec.status !== "RUNNING" ||
      rec.internalFuelLevelPct <= 0 ||
      rec.haltedAtTerminalAfterDwell ||
      rec.routeTrafficLights.length === 0
    ) {
      return null;
    }

    for (let i = 0; i < rec.routeTrafficLights.length; i += 1) {
      const candidate = rec.routeTrafficLights[i];
      const aheadKm = candidate.distanceKm - rec.progressKm;
      if (aheadKm <= TRAFFIC_LIGHT_PASSED_EPSILON_KM) continue;
      if (aheadKm > TRAFFIC_LIGHT_APPROACH_KM) break;
      if (getTrafficLightPhase(candidate.light, this.simulatedEpochMs).phase === "RED") {
        return candidate;
      }
    }

    return null;
  }

  private findRedLightCrossing(
    rec: InternalVehicleRecord,
    prevProgressKm: number,
    candidateNextKm: number,
  ): ProjectedTrafficLight | null {
    if (!this.enableTrafficLights || rec.routeTrafficLights.length === 0) {
      return null;
    }

    for (let i = 0; i < rec.routeTrafficLights.length; i += 1) {
      const candidate = rec.routeTrafficLights[i];
      if (candidate.distanceKm <= prevProgressKm + TRAFFIC_LIGHT_PASSED_EPSILON_KM) continue;
      if (candidateNextKm < candidate.distanceKm - TRAFFIC_LIGHT_APPROACH_KM) break;
      if (getTrafficLightPhase(candidate.light, this.simulatedEpochMs).phase === "RED") {
        return candidate;
      }
    }

    return null;
  }

  private computeEffectiveSpeedKmh(
    rec: InternalVehicleRecord,
    activeHotspot: TrafficHotspot | null,
  ): number {
    if (
      rec.status === "IDLE" ||
      rec.status === "PAUSED" ||
      rec.status === "COMPLETED" ||
      rec.status === "DWELLING" ||
      rec.internalFuelLevelPct <= 0 ||
      this.findBlockingRedLight(rec) !== null
    ) {
      return 0;
    }

    const wave = this.enableSpeedVariation
      ? Math.sin(
          (this.simulatedEpochMs / 1000 / SPEED_WAVE_PERIOD_SEC) * Math.PI * 2 +
            rec.phaseOffsetRad,
        )
      : 0;

    if (rec.manualTrafficJam) {
      return Math.min(
        CONGESTED_SPEED_CAP_KMH,
        Math.max(0, MANUAL_TRAFFIC_JAM_SPEED_KMH + wave * 0.6),
      );
    }

    if (activeHotspot) {
      const jitter = Math.min(0.8, activeHotspot.congestedSpeedKmh * 0.1);
      return Math.min(
        CONGESTED_SPEED_CAP_KMH,
        Math.max(0, activeHotspot.congestedSpeedKmh + wave * jitter),
      );
    }

    const baseSpeed =
      Number.isFinite(rec.trip.avgSpeedKmh) && rec.trip.avgSpeedKmh > 0
        ? rec.trip.avgSpeedKmh
        : 40.0;
    const jitter = Math.min(1.8, baseSpeed * 0.08);
    return Math.max(0, baseSpeed + wave * jitter);
  }

  private refreshAllOutputs(nowMs: number): void {
    for (const rec of this.vehicles.values()) {
      this.refreshVehicleOutput(rec, nowMs);
    }
  }

  private refreshVehicleOutput(rec: InternalVehicleRecord, nowMs: number): void {
    samplePolylineAtKm(rec.indexed, rec.progressKm, rec.sample);

    const activeHotspot = findActiveRushHourHotspot(
      rec.sample.lat,
      rec.sample.lng,
      this.simulatedEpochMs,
      this.hotspots,
    );
    const speedKmh = formatSpeedKmh(this.computeEffectiveSpeedKmh(rec, activeHotspot));
    const formattedFuel = formatFuelPct(rec.internalFuelLevelPct);
    const remainingDwellSec =
      rec.status === "DWELLING" ? formatRemainingDwellSec(rec.remainingDwellSec) : 0;

    const nextStop = this.resolveNextStop(rec);
    const etaStatus = rec.status === "PAUSED" ? rec.pausedFromStatus : rec.status;
    const etaToNextStopSec = nextStop
      ? calculateEtaToStop({
          indexed: rec.indexed,
          stops: rec.stops,
          targetStop: nextStop,
          progressKm: rec.progressKm,
          currentStopOrder: rec.currentStopOrder,
          status: etaStatus,
          remainingDwellSec: rec.remainingDwellSec,
          fuelLevelPct: rec.internalFuelLevelPct,
          avgSpeedKmh: rec.trip.avgSpeedKmh,
          manualTrafficJam: rec.manualTrafficJam,
          simulatedEpochMs: this.simulatedEpochMs,
          hotspots: this.hotspots,
        })
      : null;

    const isParkedAtFptuDepot =
      this.realWorldMode &&
      (rec.dispatchPhase === "STANDBY_DEPOT" || rec.dispatchPhase === "DEPOT_IDLE");

    const outputLat = isParkedAtFptuDepot ? rec.depotBayPose.lat : rec.sample.lat;
    const outputLng = isParkedAtFptuDepot ? rec.depotBayPose.lng : rec.sample.lng;
    const outputHeading = isParkedAtFptuDepot
      ? rec.depotBayPose.headingDeg
      : rec.sample.headingDeg;

    const scheduleEval = evaluateScheduleAtEpoch(rec.scheduleWindows, this.simulatedEpochMs);
    const scheduledWindowLabel = scheduleEval.activeWindow
      ? formatScheduleWindowLabel(scheduleEval.activeWindow)
      : scheduleEval.nextWindow
        ? formatScheduleWindowLabel(scheduleEval.nextWindow)
        : null;

    let secondsUntilDeparture: number | null = null;
    let nextDepartureTimeLabel = scheduleEval.nextWindow
      ? formatUtc7MinuteOfDay(scheduleEval.nextWindow.startMin)
      : null;

    if (this.realWorldMode && rec.realWorldTimeline && !rec.trip.isStandby) {
      const depMs = rec.realWorldTimeline.departureMs;
      const depMinUtc7 = Math.floor((((depMs + 7 * 3600_000) / 60_000) % 1440 + 1440) % 1440);
      nextDepartureTimeLabel = formatUtc7MinuteOfDay(depMinUtc7);
      if (
        rec.dispatchPhase === "DEPOT_IDLE" ||
        rec.dispatchPhase === "DEADHEAD_TO_ORIGIN" ||
        rec.dispatchPhase === "STAGING_AT_ORIGIN"
      ) {
        const deltaSec = Math.round((depMs - this.simulatedEpochMs) / 1000);
        secondsUntilDeparture = deltaSec > 0 ? deltaSec : 0;
      }
    }

    rec.output = {
      tripId: rec.trip.tripId,
      vehicleCode: rec.trip.vehicleCode,
      routeCode: rec.routeCode,
      routeName: rec.routeName,
      lat: outputLat,
      lng: outputLng,
      speedKmh: isParkedAtFptuDepot ? 0 : speedKmh,
      fuelLevelPct: formattedFuel,
      currentStopOrder: rec.currentStopOrder,
      headingDeg: outputHeading,
      nextStopName: rec.trip.isStandby ? null : (nextStop?.name ?? null),
      status: rec.status,
      remainingDwellSec,
      progressKm: rec.progressKm,
      totalDistanceKm: rec.indexed.totalDistanceKm,
      manualTrafficJam: rec.manualTrafficJam,
      inRushHourHotspotId: activeHotspot?.id ?? null,
      lowFuelWarning: formattedFuel < LOW_FUEL_WARNING_THRESHOLD_PCT,
      etaToNextStopSec,
      updatedAtMs: nowMs,
      returningToDepot: rec.returningToDepot,
      scheduledWindowLabel,
      nextDepartureTimeLabel,
      dispatchPhase: rec.dispatchPhase,
      isStandby: Boolean(rec.trip.isStandby),
      departureTimeIso: rec.trip.isStandby ? null : rec.trip.departureTime,
      secondsUntilDeparture,
      depotBayIndex: rec.depotBayPose.bayIndex,
    };
  }

  private resolveNextStop(rec: InternalVehicleRecord): TripStop | null {
    if (rec.stops.length === 0 || rec.status === "COMPLETED") return null;

    if (rec.status === "IDLE") {
      return rec.stops[1] ?? rec.stops[0] ?? null;
    }

    if (rec.haltedAtTerminalAfterDwell) {
      return null;
    }

    const currentIdx = rec.stops.findIndex((s) => s.stopOrder === rec.currentStopOrder);
    if (currentIdx === -1) return null;

    if (
      rec.status === "DWELLING" ||
      (rec.status === "PAUSED" && rec.pausedFromStatus === "DWELLING")
    ) {
      // While dwelling (or paused mid-dwell) at stop k, next stop ahead is stop k+1 (null at terminal)
      return rec.stops[currentIdx + 1] ?? null;
    }

    return rec.stops[currentIdx];
  }
}
