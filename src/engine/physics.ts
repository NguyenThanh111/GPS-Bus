import { THUDUC_HOTSPOTS } from "@/data/thuduc-hotspots";
import {
  getTrafficLightPhase,
  THUDUC_TRAFFIC_LIGHTS,
  type TrafficLight,
} from "@/data/thuduc-traffic-lights";
import { calculateEtaToStop, INTERMEDIATE_STOP_DWELL_SEC } from "@/engine/eta";
import {
  alignStopsToPolylineVertices,
  haversineKm,
  indexPolyline,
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

// Real-world bus queuing & car-following spacing constants (45-seat 11.2m coach)
export const MIN_VEHICLE_HEADWAY_M = 22; // Center-to-center spacing when stopped/queuing (~11m gap between real bumpers, ~7m at 1.35x 3D scale)
export const VEHICLE_FOLLOW_DETECT_M = 40; // Look-ahead zone to smoothly decelerate behind a leading bus
const SAME_LANE_LATERAL_TOLERANCE_M = 7.5; // Same-lane width guard (excludes opposite carriageway)
const SAME_DIRECTION_MAX_HEADING_DIFF_DEG = 55;
const METERS_PER_DEG_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;

export interface SimulationEngineOptions {
  initialSimulatedEpochMs?: number;
  timeScale?: TimeScale;
  autoLoop?: boolean;
  dataSourceMode?: DataSourceMode;
  hotspots?: readonly TrafficHotspot[];
  enableSpeedVariation?: boolean;
  enableTrafficLights?: boolean;
  enableVehicleSpacing?: boolean;
  trafficLights?: readonly TrafficLight[];
}

interface LeadingVehicleInfo {
  aheadM: number;
  leaderSpeedKmh: number;
}

interface ProjectedTrafficLight {
  light: TrafficLight;
  distanceKm: number;
}

interface InternalVehicleRecord {
  trip: ActiveTrip;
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
function normalizeStops(
  trip: ActiveTrip,
  geometry: WorkerTripInput["geometry"],
  indexed: IndexedPolyline,
): TripStop[] {
  const sorted = [...trip.stops].sort((a, b) => a.stopOrder - b.stopOrder);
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
  };
}

export class SimulationEngine {
  private readonly vehicles = new Map<string, InternalVehicleRecord>();
  private readonly hotspots: readonly TrafficHotspot[];
  private readonly trafficLights: readonly TrafficLight[];
  private readonly enableSpeedVariation: boolean;
  private readonly enableTrafficLights: boolean;
  private readonly enableVehicleSpacing: boolean;

  private simulatedEpochMs: number;
  private timeScale: TimeScale;
  private autoLoop: boolean;
  private dataSourceMode: DataSourceMode;

  constructor(options: SimulationEngineOptions = {}) {
    this.simulatedEpochMs =
      options.initialSimulatedEpochMs !== undefined &&
      Number.isFinite(options.initialSimulatedEpochMs)
        ? options.initialSimulatedEpochMs
        : Date.now();
    this.timeScale = options.timeScale ?? 1;
    this.autoLoop = options.autoLoop ?? true;
    this.dataSourceMode = options.dataSourceMode ?? "MOCK";
    this.hotspots = options.hotspots ?? THUDUC_HOTSPOTS;
    this.trafficLights = options.trafficLights ?? THUDUC_TRAFFIC_LIGHTS;
    this.enableSpeedVariation = options.enableSpeedVariation ?? true;
    this.enableTrafficLights = options.enableTrafficLights ?? false;
    this.enableVehicleSpacing = options.enableVehicleSpacing ?? false;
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
    this.timeScale = scale;
  }

  public setAutoLoop(enabled: boolean): void {
    this.autoLoop = enabled;
  }

  public setDataSourceMode(mode: DataSourceMode): void {
    this.dataSourceMode = mode;
  }

  public setSimulatedEpochMs(epochMs: number, nowMs = Date.now()): void {
    if (!Number.isFinite(epochMs)) return;
    this.simulatedEpochMs = epochMs;
    this.refreshAllOutputs(nowMs);
  }

  public jumpToMorningRushHour(nowMs = Date.now()): number {
    this.simulatedEpochMs = jumpToMorningRushHour(this.simulatedEpochMs);
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  public jumpToEveningRushHour(nowMs = Date.now()): number {
    this.simulatedEpochMs = jumpToEveningRushHour(this.simulatedEpochMs);
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  public jumpToRushHour(period: RushHourPreset, nowMs = Date.now()): number {
    this.simulatedEpochMs = jumpToRushHourPreset(this.simulatedEpochMs, period);
    this.refreshAllOutputs(nowMs);
    return this.simulatedEpochMs;
  }

  public syncActiveTrips(
    incoming: readonly WorkerTripInput[],
    options: { dataSourceMode?: DataSourceMode; nowMs?: number } = {},
  ): void {
    const nowMs = options.nowMs ?? Date.now();
    if (options.dataSourceMode) {
      this.dataSourceMode = options.dataSourceMode;
    }

    const nextIds = new Set<string>();

    for (const item of incoming) {
      const { trip, geometry } = item;
      if (geometry.coordinates.length === 0) continue;

      nextIds.add(trip.tripId);
      const indexed = indexPolyline(geometry.coordinates);
      const stops = normalizeStops(trip, geometry, indexed);
      const routeTrafficLights = this.enableTrafficLights
        ? projectTrafficLightsOnPolyline(indexed, this.trafficLights)
        : [];
      const existing = this.vehicles.get(trip.tripId);

      if (existing) {
        // Preserve ALL dynamic fields for running/existing trips across 30s live refreshes
        existing.trip = trip;
        existing.stops = stops;
        existing.indexed = indexed;
        existing.routeTrafficLights = routeTrafficLights;
        existing.initialFuelLevelPct = clampFuel(trip.fuelLevelPct);
        existing.progressKm = Math.max(
          0,
          Math.min(indexed.totalDistanceKm, existing.progressKm),
        );
        if (stops.length > 0) {
          const matchingTarget = stops.find(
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
            const nextAhead = stops.find(
              (s) => s.distanceFromStartKm > existing.progressKm,
            );
            existing.currentStopOrder = (
              nextAhead ?? stops[stops.length - 1]
            ).stopOrder;
          }
        }
        this.refreshVehicleOutput(existing, nowMs);
      } else {
        const firstStopOrder = stops[0]?.stopOrder ?? 1;
        const initialFuel = clampFuel(trip.fuelLevelPct);
        const sample: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };
        const record: InternalVehicleRecord = {
          trip,
          stops,
          indexed,
          routeTrafficLights,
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
            routeCode: trip.routeCode,
            routeName: trip.routeName,
            lat: stops[0]?.lat ?? 0,
            lng: stops[0]?.lng ?? 0,
            speedKmh: 0,
            fuelLevelPct: formatFuelPct(initialFuel),
            currentStopOrder: firstStopOrder,
            headingDeg: 0,
            nextStopName: stops[1]?.name ?? null,
            status: "IDLE",
            remainingDwellSec: 0,
            progressKm: 0,
            totalDistanceKm: indexed.totalDistanceKm,
            manualTrafficJam: false,
            inRushHourHotspotId: null,
            lowFuelWarning: formatFuelPct(initialFuel) < LOW_FUEL_WARNING_THRESHOLD_PCT,
            etaToNextStopSec: null,
            updatedAtMs: nowMs,
          },
        };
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

    if (rec.status === "IDLE") {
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
    } else {
      rec.status = "IDLE";
      rec.currentStopOrder = rec.stops[0]?.stopOrder ?? 1;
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

    if (dtSimSec > 0) {
      this.simulatedEpochMs += dtSimSec * 1000;
    }

    if (this.enableVehicleSpacing && this.vehicles.size > 1) {
      // Refresh spatial samples first, then step leaders (further along route) before followers
      const ordered = Array.from(this.vehicles.values());
      for (let i = 0; i < ordered.length; i += 1) {
        samplePolylineAtKm(ordered[i].indexed, ordered[i].progressKm, ordered[i].sample);
      }
      ordered.sort((a, b) => {
        if (Math.abs(b.progressKm - a.progressKm) > 1e-6) {
          return b.progressKm - a.progressKm;
        }
        const codeCmp = a.trip.vehicleCode.localeCompare(b.trip.vehicleCode, undefined, {
          numeric: true,
          sensitivity: "base",
        });
        if (codeCmp !== 0) return codeCmp;
        return a.trip.tripId.localeCompare(b.trip.tripId);
      });
      for (let i = 0; i < ordered.length; i += 1) {
        this.stepVehicle(ordered[i], dtSimSec);
        samplePolylineAtKm(ordered[i].indexed, ordered[i].progressKm, ordered[i].sample);
      }
      for (let i = 0; i < ordered.length; i += 1) {
        this.refreshVehicleOutput(ordered[i], nowMs);
      }
    } else {
      for (const rec of this.vehicles.values()) {
        this.stepVehicle(rec, dtSimSec);
        this.refreshVehicleOutput(rec, nowMs);
      }
    }

    return this.getSnapshot(nowMs);
  }

  public getSnapshot(nowMs = Date.now()): FleetSnapshot {
    const routes: FleetSnapshotRoute[] = [];
    const vehicles: VehicleSimState[] = [];

    for (const rec of this.vehicles.values()) {
      routes.push({
        tripId: rec.trip.tripId,
        routeCode: rec.trip.routeCode,
        routeName: rec.trip.routeName,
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

  public getActivePingPayloads(): TelemetryPingPayload[] {
    const pings: TelemetryPingPayload[] = [];
    for (const rec of this.vehicles.values()) {
      if (rec.status === "RUNNING" || rec.status === "DWELLING") {
        pings.push(toTelemetryPingPayload(rec.output));
      }
    }
    return pings;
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
      rec.progressKm = 0;
      rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
      rec.remainingDwellSec = 0;
    } else {
      rec.status = "COMPLETED";
    }
  }

  private stepVehicle(rec: InternalVehicleRecord, dtSimSec: number): void {
    if (dtSimSec <= 0) return;
    if (rec.status === "IDLE" || rec.status === "PAUSED" || rec.status === "COMPLETED") {
      return;
    }

    if (rec.status === "DWELLING") {
      rec.remainingDwellSec = Math.max(0, rec.remainingDwellSec - dtSimSec);
      if (rec.remainingDwellSec <= DWELL_EPSILON_SEC) {
        // ponytail: atomic dwell-exit transition without sub-tick movement splitting
        rec.remainingDwellSec = 0;
        const stopIdx = rec.stops.findIndex((s) => s.stopOrder === rec.currentStopOrder);
        const isTerminal = stopIdx === -1 || stopIdx >= rec.stops.length - 1;

        if (isTerminal) {
          if (!this.autoLoop) {
            rec.status = "COMPLETED";
            rec.haltedAtTerminalAfterDwell = false;
          } else if (rec.internalFuelLevelPct > 0) {
            rec.progressKm = 0;
            rec.currentStopOrder = rec.stops[1]?.stopOrder ?? rec.stops[0]?.stopOrder ?? 1;
            rec.status = "RUNNING";
            rec.haltedAtTerminalAfterDwell = false;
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
    const leader = this.enableVehicleSpacing ? this.findLeadingVehicle(rec) : null;
    const maxLeaderDeltaKm = leader
      ? Math.max(0, (leader.aheadM - MIN_VEHICLE_HEADWAY_M) / 1000)
      : Infinity;
    const candidateNextKm = Math.min(
      rec.indexed.totalDistanceKm,
      prevProgressKm + Math.min(reachableDeltaKm, maxLeaderDeltaKm),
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

    // Fallback completion/loop for degenerate 0-length or already-at-end routes
    if (rec.progressKm >= rec.indexed.totalDistanceKm && rec.indexed.totalDistanceKm === 0) {
      if (!this.autoLoop) {
        rec.status = "COMPLETED";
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

  private findLeadingVehicle(rec: InternalVehicleRecord): LeadingVehicleInfo | null {
    if (
      !this.enableVehicleSpacing ||
      this.vehicles.size <= 1 ||
      rec.status !== "RUNNING" ||
      rec.internalFuelLevelPct <= 0 ||
      rec.haltedAtTerminalAfterDwell
    ) {
      return null;
    }

    const lat = rec.sample.lat;
    const lng = rec.sample.lng;
    const headingDeg = rec.sample.headingDeg;
    const headingRad = headingDeg * DEG_TO_RAD;
    const fwdEast = Math.sin(headingRad);
    const fwdNorth = Math.cos(headingRad);
    const rightEast = Math.cos(headingRad);
    const rightNorth = -Math.sin(headingRad);
    const cosLat = Math.max(0.1, Math.cos(lat * DEG_TO_RAD));

    let closest: LeadingVehicleInfo | null = null;

    for (const other of this.vehicles.values()) {
      if (other === rec) continue;
      if (other.status !== "RUNNING" && other.status !== "DWELLING") continue;

      const dLat = other.sample.lat - lat;
      const dLng = other.sample.lng - lng;
      if (Math.abs(dLat) > 0.0012 || Math.abs(dLng) > 0.0012) continue;

      const headingDiff = Math.abs(
        ((((other.sample.headingDeg - headingDeg) % 360) + 540) % 360) - 180,
      );
      if (headingDiff > SAME_DIRECTION_MAX_HEADING_DIFF_DEG) continue;

      const dNorthM = dLat * METERS_PER_DEG_LAT;
      const dEastM = dLng * METERS_PER_DEG_LAT * cosLat;
      const longitudinalM = dEastM * fwdEast + dNorthM * fwdNorth;
      const lateralM = Math.abs(dEastM * rightEast + dNorthM * rightNorth);
      if (lateralM > SAME_LANE_LATERAL_TOLERANCE_M) continue;

      let aheadM: number;
      if (Math.abs(longitudinalM) <= 0.5) {
        // Strict total-order tie-breaker for coincident departures (prevents deadlock)
        const otherDwelling = other.status === "DWELLING";
        const otherHasPriority =
          otherDwelling ||
          other.progressKm > rec.progressKm + 1e-6 ||
          (Math.abs(other.progressKm - rec.progressKm) <= 1e-6 &&
            (other.trip.vehicleCode.localeCompare(rec.trip.vehicleCode, undefined, {
              numeric: true,
              sensitivity: "base",
            }) < 0 ||
              (other.trip.vehicleCode === rec.trip.vehicleCode &&
                other.trip.tripId < rec.trip.tripId)));
        if (!otherHasPriority) continue;
        aheadM = 0;
      } else if (longitudinalM > 0.5 && longitudinalM < VEHICLE_FOLLOW_DETECT_M) {
        aheadM = longitudinalM;
      } else {
        continue;
      }

      if (!closest || aheadM < closest.aheadM) {
        closest = {
          aheadM,
          leaderSpeedKmh: other.status === "DWELLING" ? 0 : other.output.speedKmh,
        };
      }
    }

    return closest;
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

    let desiredSpeedKmh: number;
    if (rec.manualTrafficJam) {
      desiredSpeedKmh = Math.min(
        CONGESTED_SPEED_CAP_KMH,
        Math.max(0, MANUAL_TRAFFIC_JAM_SPEED_KMH + wave * 0.6),
      );
    } else if (activeHotspot) {
      const jitter = Math.min(0.8, activeHotspot.congestedSpeedKmh * 0.1);
      desiredSpeedKmh = Math.min(
        CONGESTED_SPEED_CAP_KMH,
        Math.max(0, activeHotspot.congestedSpeedKmh + wave * jitter),
      );
    } else {
      const baseSpeed =
        Number.isFinite(rec.trip.avgSpeedKmh) && rec.trip.avgSpeedKmh > 0
          ? rec.trip.avgSpeedKmh
          : 40.0;
      const jitter = Math.min(1.8, baseSpeed * 0.08);
      desiredSpeedKmh = Math.max(0, baseSpeed + wave * jitter);
    }

    if (this.enableVehicleSpacing) {
      const leader = this.findLeadingVehicle(rec);
      if (leader) {
        const leaderStopped = leader.leaderSpeedKmh <= 0.5;
        const stopBufferM = leaderStopped ? 1.5 : 0;
        if (leader.aheadM <= MIN_VEHICLE_HEADWAY_M + stopBufferM) {
          return leaderStopped
            ? 0
            : Math.min(desiredSpeedKmh, leader.leaderSpeedKmh * 0.85);
        }
        const span = Math.max(1, VEHICLE_FOLLOW_DETECT_M - MIN_VEHICLE_HEADWAY_M);
        const t = Math.max(0, Math.min(1, (leader.aheadM - MIN_VEHICLE_HEADWAY_M) / span));
        const matched = leader.leaderSpeedKmh + (desiredSpeedKmh - leader.leaderSpeedKmh) * t;
        if (leaderStopped && matched < 3.0) {
          return 0;
        }
        return Math.min(desiredSpeedKmh, Math.max(0, matched));
      }
    }

    return desiredSpeedKmh;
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

    rec.output = {
      tripId: rec.trip.tripId,
      vehicleCode: rec.trip.vehicleCode,
      routeCode: rec.trip.routeCode,
      routeName: rec.trip.routeName,
      lat: rec.sample.lat,
      lng: rec.sample.lng,
      speedKmh,
      fuelLevelPct: formattedFuel,
      currentStopOrder: rec.currentStopOrder,
      headingDeg: rec.sample.headingDeg,
      nextStopName: nextStop?.name ?? null,
      status: rec.status,
      remainingDwellSec,
      progressKm: rec.progressKm,
      totalDistanceKm: rec.indexed.totalDistanceKm,
      manualTrafficJam: rec.manualTrafficJam,
      inRushHourHotspotId: activeHotspot?.id ?? null,
      lowFuelWarning: formattedFuel < LOW_FUEL_WARNING_THRESHOLD_PCT,
      etaToNextStopSec,
      updatedAtMs: nowMs,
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
