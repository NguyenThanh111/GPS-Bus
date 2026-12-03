"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildRouteKey,
  MOCK_ACTIVE_TRIPS,
  MOCK_OUTBOUND_ROUTES,
} from "@/data/thuduc-stops";
import {
  pickRealWorldTripForVehicle,
} from "@/engine/depot";
import {
  PingScheduler,
  type ActiveTripsSyncPayload,
  type PingSchedulerStatus,
} from "@/engine/pingScheduler";
import { samplePolylineAtKm } from "@/engine/polyline";
import { isRushHour, jumpToRushHourPreset } from "@/engine/rushHour";
import {
  buildScheduleWindowsFromDepartures,
  computeScheduleWindowMinutes,
  type ScheduleWindowUtc7,
} from "@/engine/schedule";
import { useFleetEmbedSync } from "@/hooks/useFleetEmbedSync";
import { buildStandbyTripsForUnassignedVehicles } from "@/lib/fbusNormalizer";
import {
  applyGeometryStopDistances,
  buildFallbackRouteGeometry,
  buildReversedRouteGeometry,
  getCachedRouteGeometry,
  getIndexedRouteGeometry,
  resolveRouteGeometry,
} from "@/lib/osrm";
import { isThuDucRoute, type RoutePlannerRouteInput } from "@/lib/routePlanner";
import type {
  DataSourceMode,
  RushHourPreset,
  TelemetryPingLogEntry,
  TimeScale,
  WorkerInMessage,
  WorkerOutMessage,
  WorkerTripInput,
} from "@/types/simulator";
import type {
  ActiveTrip,
  FleetSnapshot,
  FleetSnapshotRoute,
  FleetVehicleCatalogItem,
  VehicleSimState,
} from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export const LIVE_ACTIVE_TRIPS_POLL_MS = 60_000;
const BROADCAST_THROTTLE_MS = 400;
const INITIAL_SSR_EPOCH_ISO = "2026-12-03T02:00:00.000Z"; // 09:00:00 UTC+7 (deterministic SSR default)

export interface SimulationControllerResult {
  snapshot: FleetSnapshot;
  dataSourceMode: DataSourceMode;
  timeScale: TimeScale;
  autoLoop: boolean;
  autoSchedule: boolean;
  isLoadingLive: boolean;
  liveError: string | null;
  liveFetchedAtIso: string | null;
  allLiveTrips: readonly ActiveTrip[];
  liveTripsByVehicleCode: Readonly<Record<string, readonly ActiveTrip[]>>;
  routeGeometries: ReadonlyMap<string, RouteGeometry>;
  tripAvgSpeedKmhById: ReadonlyMap<string, number>;
  plannerRoutes: readonly RoutePlannerRouteInput[];
  thuDucTripIds: readonly string[];
  telemetryLogs: readonly TelemetryPingLogEntry[];
  schedulerStatus: PingSchedulerStatus;
  fbusBaseUrl: string;
  telemetryKey: string;
  activeWriterConflict: boolean;
  embedSyncTransport: "idle" | "broadcast" | "http";
  setDataSourceMode: (mode: DataSourceMode) => void;
  setTimeScale: (scale: TimeScale) => void;
  setAutoLoop: (enabled: boolean) => void;
  setAutoSchedule: (enabled: boolean) => void;
  jumpToRushHour: (period: RushHourPreset) => void;
  startAll: () => void;
  startThuDucCluster: () => void;
  pauseAll: () => void;
  restartAll: () => void;
  startVehicle: (tripId: string) => void;
  startOnlyVehicle: (tripId: string) => void;
  pauseVehicle: (tripId: string) => void;
  restartVehicle: (tripId: string) => void;
  toggleTrafficJam: (tripId: string, enabled?: boolean) => void;
  triggerLowFuel: (tripId: string) => void;
  refuelFull: (tripId: string) => void;
  selectVehicleTrip: (vehicleCode: string, tripId: string) => void;
  refreshLiveTrips: () => Promise<void>;
  updateCredentials: (credentials: { fbusBaseUrl: string; telemetryKey: string }) => void;
  resumeFromAuthBreaker: () => void;
  takeOverWriter: () => Promise<void>;
  ensureRouteGeometry: (route: Pick<FleetSnapshotRoute, "tripId" | "stops">) => void;
}

export function resolveSelectedLiveTrips(
  primaryTrips: readonly ActiveTrip[],
  allTrips: readonly ActiveTrip[],
  overridesByVehicleCode: Readonly<Record<string, string>>,
): ActiveTrip[] {
  const allById = new Map<string, ActiveTrip>();
  for (const trip of allTrips) {
    allById.set(trip.tripId, trip);
  }

  return primaryTrips.map((primary) => {
    const overrideId = overridesByVehicleCode[primary.vehicleCode];
    if (overrideId) {
      const candidate = allById.get(overrideId);
      if (candidate && candidate.vehicleCode === primary.vehicleCode) {
        return candidate;
      }
    }
    return primary;
  });
}

export function groupTripsByVehicleCode(
  allTrips: readonly ActiveTrip[],
): Record<string, ActiveTrip[]> {
  const grouped: Record<string, ActiveTrip[]> = {};
  for (const trip of allTrips) {
    const code = trip.vehicleCode;
    if (!grouped[code]) {
      grouped[code] = [];
    }
    grouped[code].push(trip);
  }
  return grouped;
}

export function getThuDucTripIds(routes: readonly RoutePlannerRouteInput[]): string[] {
  const ids: string[] = [];
  for (const route of routes) {
    if (isThuDucRoute(route)) {
      ids.push(route.tripId);
    }
  }
  return ids;
}

function getSyncGeometryForTrip(
  trip: Pick<FleetSnapshotRoute, "tripId" | "stops">,
): { geometry: RouteGeometry; needsAsyncUpgrade: boolean } {
  const routeKey = buildRouteKey(trip.stops);
  const cached = getCachedRouteGeometry(routeKey);
  if (cached && cached.stopDistancesKm.length === trip.stops.length) {
    return { geometry: cached, needsAsyncUpgrade: false };
  }
  return {
    geometry: buildFallbackRouteGeometry(routeKey, trip.stops),
    needsAsyncUpgrade: trip.stops.length >= 2,
  };
}

function getReversedStopsForTrip(stops: readonly ActiveTrip["stops"][number][]) {
  return [...stops]
    .sort((a, b) => a.stopOrder - b.stopOrder)
    .reverse()
    .map((stop, index) => ({
      ...stop,
      stopOrder: index + 1,
    }));
}

function getSyncReturnGeometryForTrip(
  stops: readonly ActiveTrip["stops"][number][],
  forwardGeometry: RouteGeometry,
): { geometry: RouteGeometry; needsAsyncUpgrade: boolean; reversedStops: ActiveTrip["stops"] } {
  const reversedStops = getReversedStopsForTrip(stops);
  const reverseKey = buildRouteKey(reversedStops);
  const cached = getCachedRouteGeometry(reverseKey);
  if (cached && cached.stopDistancesKm.length === reversedStops.length) {
    return { geometry: cached, needsAsyncUpgrade: false, reversedStops };
  }
  return {
    geometry: buildReversedRouteGeometry(forwardGeometry, reversedStops),
    needsAsyncUpgrade: reversedStops.length >= 2,
    reversedStops,
  };
}

const MOCK_DAILY_DEPARTURE_ISOS = [
  "2026-12-03T23:45:00.000Z", // 06:45 UTC+7
  "2026-12-03T02:00:00.000Z", // 09:00 UTC+7
  "2026-12-03T05:00:00.000Z", // 12:00 UTC+7
  "2026-12-03T07:30:00.000Z", // 14:30 UTC+7
  "2026-12-03T10:00:00.000Z", // 17:00 UTC+7
  "2026-12-03T12:30:00.000Z", // 19:30 UTC+7
] as const;

function resolveScheduleWindowsForTrip(
  trip: ActiveTrip,
  forwardGeometry: RouteGeometry,
  mode: DataSourceMode,
  allLiveTrips: readonly ActiveTrip[],
): ScheduleWindowUtc7[] {
  const durationMin = computeScheduleWindowMinutes(
    forwardGeometry.totalDistanceKm,
    trip.avgSpeedKmh,
    trip.stops.length,
  );

  if (mode === "MOCK") {
    return buildScheduleWindowsFromDepartures(MOCK_DAILY_DEPARTURE_ISOS, durationMin);
  }

  const matchingDepartures: string[] = [];
  for (const candidate of allLiveTrips) {
    if (
      candidate.vehicleCode === trip.vehicleCode &&
      candidate.routeCode === trip.routeCode
    ) {
      matchingDepartures.push(candidate.departureTime);
    }
  }

  return buildScheduleWindowsFromDepartures(
    matchingDepartures.length > 0 ? matchingDepartures : [trip.departureTime],
    durationMin,
  );
}

export function buildOsrmDistanceByTripId(
  trips: readonly ActiveTrip[],
  routeGeometries?: ReadonlyMap<string, RouteGeometry>,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const trip of trips) {
    if (trip.stops.length < 2) continue;
    const routeKey = buildRouteKey(trip.stops);
    const geom =
      routeGeometries?.get(trip.tripId) ??
      routeGeometries?.get(routeKey) ??
      getCachedRouteGeometry(routeKey);
    if (geom && Number.isFinite(geom.totalDistanceKm) && geom.totalDistanceKm > 0) {
      map.set(trip.tripId, geom.totalDistanceKm);
    }
  }
  return map;
}

export function resolveScheduledLiveTripsAtEpoch(
  primaryTrips: readonly ActiveTrip[],
  allTrips: readonly ActiveTrip[],
  catalogVehicles: readonly FleetVehicleCatalogItem[],
  overridesByVehicleCode: Readonly<Record<string, string>>,
  nowMs: number,
  useAutoSchedule: boolean,
  options: {
    routeGeometries?: ReadonlyMap<string, RouteGeometry>;
    activeVehicles?: readonly VehicleSimState[];
  } = {},
): ActiveTrip[] {
  let scheduled: ActiveTrip[];

  if (!useAutoSchedule || allTrips.length === 0) {
    scheduled = resolveSelectedLiveTrips(primaryTrips, allTrips, overridesByVehicleCode);
  } else {
    const grouped = groupTripsByVehicleCode(allTrips);
    const allById = new Map<string, ActiveTrip>();
    for (const trip of allTrips) {
      allById.set(trip.tripId, trip);
    }
    const distanceByTripId = buildOsrmDistanceByTripId(allTrips, options.routeGeometries);

    // Lock vehicles that are currently mid-route (IN_SERVICE / DWELLING / DEADHEAD / RETURNING)
    // so the 15s rollover timer never evicts a bus before it reaches 100% of its OSRM polyline.
    const lockedTripIdByVehicle = new Map<string, string>();
    if (options.activeVehicles) {
      for (const veh of options.activeVehicles) {
        if (veh.isStandby) continue;
        const isActivelyRunningTrip =
          veh.status === "RUNNING" ||
          veh.status === "DWELLING" ||
          veh.dispatchPhase === "IN_SERVICE" ||
          veh.dispatchPhase === "DEADHEAD_TO_ORIGIN" ||
          veh.dispatchPhase === "RETURNING_TO_DEPOT";
        if (isActivelyRunningTrip && allById.has(veh.tripId)) {
          lockedTripIdByVehicle.set(veh.vehicleCode, veh.tripId);
        }
      }
    }

    scheduled = primaryTrips.map((primary) => {
      const overrideId = overridesByVehicleCode[primary.vehicleCode];
      if (overrideId) {
        const candidate = allById.get(overrideId);
        if (candidate && candidate.vehicleCode === primary.vehicleCode) {
          return candidate;
        }
      }
      const lockedId = lockedTripIdByVehicle.get(primary.vehicleCode);
      if (lockedId) {
        const lockedTrip = allById.get(lockedId);
        if (lockedTrip && lockedTrip.vehicleCode === primary.vehicleCode) {
          return lockedTrip;
        }
      }
      const vehicleTrips = grouped[primary.vehicleCode] ?? [primary];
      return pickRealWorldTripForVehicle(vehicleTrips, nowMs, distanceByTripId) ?? primary;
    });
  }

  if (catalogVehicles.length === 0) {
    return scheduled;
  }

  const assignedCodes = new Set(scheduled.map((t) => t.vehicleCode.trim().toLowerCase()));
  const standbyTrips = buildStandbyTripsForUnassignedVehicles(
    catalogVehicles,
    assignedCodes,
    new Date(nowMs).toISOString(),
  );

  return [...scheduled, ...standbyTrips].sort((a, b) =>
    a.vehicleCode.localeCompare(b.vehicleCode, undefined, { numeric: true, sensitivity: "base" }),
  );
}

function buildWorkerTripInput(
  trip: ActiveTrip,
  geometry: RouteGeometry,
  returnGeometry?: RouteGeometry,
  scheduleWindowsUtc7?: ScheduleWindowUtc7[],
): WorkerTripInput {
  return {
    trip: {
      ...trip,
      stops: applyGeometryStopDistances(trip.stops, geometry),
    },
    geometry,
    ...(returnGeometry ? { returnGeometry } : {}),
    ...(scheduleWindowsUtc7 && scheduleWindowsUtc7.length > 0
      ? { scheduleWindowsUtc7 }
      : {}),
  };
}

function buildInitialGeometries(): Map<string, RouteGeometry> {
  const map = new Map<string, RouteGeometry>();
  for (const trip of [...MOCK_ACTIVE_TRIPS, ...MOCK_OUTBOUND_ROUTES]) {
    const { geometry } = getSyncGeometryForTrip(trip);
    map.set(trip.tripId, geometry);
    map.set(geometry.routeKey, geometry);
  }
  return map;
}

function buildInitialMockSnapshot(): FleetSnapshot {
  const epochMs = Date.parse(INITIAL_SSR_EPOCH_ISO);
  const routes: FleetSnapshotRoute[] = [];
  const vehicles: VehicleSimState[] = [];

  for (const trip of MOCK_ACTIVE_TRIPS) {
    const { geometry } = getSyncGeometryForTrip(trip);
    const stops = applyGeometryStopDistances(trip.stops, geometry);
    routes.push({
      tripId: trip.tripId,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      stops,
    });
    const firstStop = stops[0];
    const initialIndexed = getIndexedRouteGeometry(geometry);
    const initialPose = initialIndexed
      ? samplePolylineAtKm(initialIndexed, 0)
      : {
          lat: firstStop?.lat ?? 10.8411,
          lng: firstStop?.lng ?? 106.8099,
          headingDeg: 0,
        };
    vehicles.push({
      tripId: trip.tripId,
      vehicleCode: trip.vehicleCode,
      routeCode: trip.routeCode,
      routeName: trip.routeName,
      lat: initialPose.lat,
      lng: initialPose.lng,
      speedKmh: 0,
      fuelLevelPct: trip.fuelLevelPct,
      currentStopOrder: firstStop?.stopOrder ?? 1,
      headingDeg: initialPose.headingDeg,
      nextStopName: stops[1]?.name ?? null,
      status: "IDLE",
      remainingDwellSec: 0,
      progressKm: 0,
      totalDistanceKm: geometry.totalDistanceKm,
      manualTrafficJam: false,
      inRushHourHotspotId: null,
      lowFuelWarning: trip.fuelLevelPct < 15,
      etaToNextStopSec: null,
      updatedAtMs: epochMs,
    });
  }

  return {
    simulatedTimeIso: INITIAL_SSR_EPOCH_ISO,
    timeScale: 1,
    isRushHour: isRushHour(epochMs),
    dataSourceMode: "MOCK",
    routes,
    vehicles,
    updatedAtIso: INITIAL_SSR_EPOCH_ISO,
  };
}

export function useSimulationController(): SimulationControllerResult {
  const [snapshot, setSnapshot] = useState<FleetSnapshot>(buildInitialMockSnapshot);
  const [dataSourceMode, setDataSourceModeState] = useState<DataSourceMode>("MOCK");
  const [timeScale, setTimeScaleState] = useState<TimeScale>(1);
  const [autoLoop, setAutoLoopState] = useState<boolean>(false);
  const [autoSchedule, setAutoScheduleState] = useState<boolean>(true);

  const [isLoadingLive, setIsLoadingLive] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveFetchedAtIso, setLiveFetchedAtIso] = useState<string | null>(null);
  const [primaryLiveTrips, setPrimaryLiveTrips] = useState<ActiveTrip[]>([]);
  const [allLiveTrips, setAllLiveTrips] = useState<ActiveTrip[]>([]);
  const [catalogLiveVehicles, setCatalogLiveVehicles] = useState<FleetVehicleCatalogItem[]>([]);
  const [liveTripOverrides, setLiveTripOverrides] = useState<Record<string, string>>({});

  const [fbusBaseUrl, setFbusBaseUrl] = useState<string>("");
  const [telemetryKey, setTelemetryKey] = useState<string>("");
  const [telemetryLogs, setTelemetryLogs] = useState<TelemetryPingLogEntry[]>([]);
  const [schedulerStatus, setSchedulerStatus] = useState<PingSchedulerStatus>({
    mode: "MOCK",
    modeEpoch: 0,
    pausedByAuthBreaker: false,
    consecutiveAuthFailures: 0,
    inFlightTripIds: [],
    lastError: null,
  });

  const [routeGeometries, setRouteGeometries] = useState<Map<string, RouteGeometry>>(
    buildInitialGeometries,
  );
  const [activeTrips, setActiveTrips] = useState<readonly ActiveTrip[]>(MOCK_ACTIVE_TRIPS);

  const workerRef = useRef<Worker | null>(null);
  const schedulerRef = useRef<PingScheduler | null>(null);
  const snapshotRef = useRef<FleetSnapshot>(snapshot);
  snapshotRef.current = snapshot;
  const modeRef = useRef<DataSourceMode>(dataSourceMode);
  modeRef.current = dataSourceMode;
  const timeScaleRef = useRef<TimeScale>(timeScale);
  timeScaleRef.current = timeScale;
  const autoLoopRef = useRef<boolean>(autoLoop);
  autoLoopRef.current = autoLoop;
  const autoScheduleRef = useRef<boolean>(autoSchedule);
  autoScheduleRef.current = autoSchedule;
  const activeTripsRef = useRef<readonly ActiveTrip[]>(activeTrips);
  activeTripsRef.current = activeTrips;
  const primaryLiveTripsRef = useRef<ActiveTrip[]>(primaryLiveTrips);
  primaryLiveTripsRef.current = primaryLiveTrips;
  const allLiveTripsRef = useRef<ActiveTrip[]>(allLiveTrips);
  allLiveTripsRef.current = allLiveTrips;
  const catalogLiveVehiclesRef = useRef<FleetVehicleCatalogItem[]>(catalogLiveVehicles);
  catalogLiveVehiclesRef.current = catalogLiveVehicles;
  const liveOverridesRef = useRef<Record<string, string>>(liveTripOverrides);
  liveOverridesRef.current = liveTripOverrides;
  const credentialsRef = useRef({ fbusBaseUrl, telemetryKey });
  credentialsRef.current = { fbusBaseUrl, telemetryKey };
  const routeGeometriesRef = useRef<Map<string, RouteGeometry>>(routeGeometries);
  routeGeometriesRef.current = routeGeometries;

  const syncGenRef = useRef<number>(0);
  const autoLiveBootstrapRef = useRef<boolean>(true);
  const lastBroadcastAtRef = useRef<number>(0);
  const pendingImmediatePublishRef = useRef<boolean>(false);
  const resolvingRouteKeysRef = useRef<Set<string>>(new Set());

  const fleetSync = useFleetEmbedSync({
    role: "writer",
  });
  const publishSnapshotRef = useRef(fleetSync.publishSnapshot);
  publishSnapshotRef.current = fleetSync.publishSnapshot;
  const takeOverWriterRef = useRef(fleetSync.takeOverWriter);
  takeOverWriterRef.current = fleetSync.takeOverWriter;

  const postToWorker = useCallback((message: WorkerInMessage, immediatePublish = false) => {
    if (immediatePublish) {
      pendingImmediatePublishRef.current = true;
    }
    workerRef.current?.postMessage(message);
  }, []);

  const mergeGeometries = useCallback((entries: ReadonlyArray<[string, RouteGeometry]>) => {
    if (entries.length === 0) return;
    setRouteGeometries((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [key, geom] of entries) {
        if (next.get(key) !== geom) {
          next.set(key, geom);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const syncTripsToWorker = useCallback(
    (trips: readonly ActiveTrip[], mode: DataSourceMode, immediatePublish = true) => {
      const gen = (syncGenRef.current += 1);
      setActiveTrips(trips);
      activeTripsRef.current = trips;

      const inputs: WorkerTripInput[] = [];
      const geomUpdates: Array<[string, RouteGeometry]> = [];
      const toUpgradeForward: ActiveTrip[] = [];
      const toUpgradeReturn: Array<{ trip: ActiveTrip; reversedStops: ActiveTrip["stops"] }> = [];

      for (const trip of trips) {
        const forwardKey = buildRouteKey(trip.stops);
        const existingForward = routeGeometriesRef.current.get(forwardKey);
        let forwardGeometry: RouteGeometry;
        if (
          existingForward &&
          existingForward.source !== "fallback" &&
          existingForward.stopDistancesKm.length === trip.stops.length
        ) {
          forwardGeometry = existingForward;
        } else {
          const resolvedForward = getSyncGeometryForTrip(trip);
          forwardGeometry = resolvedForward.geometry;
          geomUpdates.push([trip.tripId, forwardGeometry], [forwardGeometry.routeKey, forwardGeometry]);
          if (resolvedForward.needsAsyncUpgrade) {
            toUpgradeForward.push(trip);
          }
        }

        const reversedStops = getReversedStopsForTrip(trip.stops);
        const reverseKey = buildRouteKey(reversedStops);
        const existingReturn = routeGeometriesRef.current.get(reverseKey);
        let returnGeometry: RouteGeometry;
        if (
          existingReturn &&
          existingReturn.source !== "fallback" &&
          existingReturn.stopDistancesKm.length === reversedStops.length
        ) {
          returnGeometry = existingReturn;
        } else {
          const resolvedReturn = getSyncReturnGeometryForTrip(trip.stops, forwardGeometry);
          returnGeometry = resolvedReturn.geometry;
          geomUpdates.push([returnGeometry.routeKey, returnGeometry]);
          if (resolvedReturn.needsAsyncUpgrade) {
            toUpgradeReturn.push({ trip, reversedStops: resolvedReturn.reversedStops });
          }
        }

        const scheduleWindows = resolveScheduleWindowsForTrip(
          trip,
          forwardGeometry,
          mode,
          allLiveTripsRef.current,
        );
        inputs.push(buildWorkerTripInput(trip, forwardGeometry, returnGeometry, scheduleWindows));
      }

      mergeGeometries(geomUpdates);
      postToWorker(
        {
          type: "SYNC_ACTIVE_TRIPS",
          payload: { trips: inputs, dataSourceMode: mode },
        },
        immediatePublish,
      );

      if (toUpgradeForward.length > 0 || toUpgradeReturn.length > 0) {
        void Promise.all([
          Promise.all(
            toUpgradeForward.map(async (trip) => {
              const resolved = await resolveRouteGeometry(trip.stops);
              return { trip, resolved };
            }),
          ),
          Promise.all(
            toUpgradeReturn.map(async ({ trip, reversedStops }) => {
              const resolved = await resolveRouteGeometry(reversedStops);
              return { trip, resolved };
            }),
          ),
        ]).then(([forwardResults, returnResults]) => {
          if (syncGenRef.current !== gen || modeRef.current !== mode) return;
          const upgrades: Array<[string, RouteGeometry]> = [];
          const upgradedForwardByTripId = new Map<string, RouteGeometry>();
          const upgradedReturnByTripId = new Map<string, RouteGeometry>();

          for (const { trip, resolved } of forwardResults) {
            if (resolved.source !== "fallback") {
              upgrades.push([trip.tripId, resolved], [resolved.routeKey, resolved]);
              upgradedForwardByTripId.set(trip.tripId, resolved);
            }
          }

          for (const { trip, resolved } of returnResults) {
            if (resolved.source !== "fallback") {
              upgrades.push([resolved.routeKey, resolved]);
              upgradedReturnByTripId.set(trip.tripId, resolved);
            }
          }

          if (upgradedForwardByTripId.size === 0 && upgradedReturnByTripId.size === 0) return;
          mergeGeometries(upgrades);

          const updatedInputs = trips.map((trip) => {
            const forwardKey = buildRouteKey(trip.stops);
            const forwardGeom =
              upgradedForwardByTripId.get(trip.tripId) ??
              routeGeometriesRef.current.get(forwardKey) ??
              getSyncGeometryForTrip(trip).geometry;
            const reversedStops = getReversedStopsForTrip(trip.stops);
            const reverseKey = buildRouteKey(reversedStops);
            const returnGeom =
              upgradedReturnByTripId.get(trip.tripId) ??
              routeGeometriesRef.current.get(reverseKey) ??
              getSyncReturnGeometryForTrip(trip.stops, forwardGeom).geometry;
            const scheduleWindows = resolveScheduleWindowsForTrip(
              trip,
              forwardGeom,
              mode,
              allLiveTripsRef.current,
            );
            return buildWorkerTripInput(trip, forwardGeom, returnGeom, scheduleWindows);
          });

          postToWorker(
            {
              type: "SYNC_ACTIVE_TRIPS",
              payload: { trips: updatedInputs, dataSourceMode: mode },
            },
            false,
          );
        });
      }
    },
    [mergeGeometries, postToWorker],
  );

  const handleLiveTripsSynced = useCallback(
    (payload: ActiveTripsSyncPayload) => {
      if (modeRef.current !== "LIVE") return;
      setIsLoadingLive(false);
      setLiveError(null);
      setLiveFetchedAtIso(payload.fetchedAtIso);
      setPrimaryLiveTrips(payload.trips);
      setAllLiveTrips(payload.allTrips);
      const nextVehicles = Array.isArray(payload.vehicles) ? payload.vehicles : [];
      setCatalogLiveVehicles(nextVehicles);
      primaryLiveTripsRef.current = payload.trips;
      allLiveTripsRef.current = payload.allTrips;
      catalogLiveVehiclesRef.current = nextVehicles;

      // Pre-populate cached geometries for all scheduled trips so RoutePlannerTab is instant
      const preGeomUpdates: Array<[string, RouteGeometry]> = [];
      for (const trip of payload.allTrips) {
        const routeKey = buildRouteKey(trip.stops);
        if (!routeGeometriesRef.current.has(trip.tripId)) {
          const cached = getCachedRouteGeometry(routeKey);
          if (cached && cached.stopDistancesKm.length === trip.stops.length) {
            preGeomUpdates.push([trip.tripId, cached], [cached.routeKey, cached]);
          }
        }
      }
      mergeGeometries(preGeomUpdates);

      const effectiveTrips = resolveScheduledLiveTripsAtEpoch(
        payload.trips,
        payload.allTrips,
        nextVehicles,
        liveOverridesRef.current,
        Date.now(),
        autoScheduleRef.current,
        {
          routeGeometries: routeGeometriesRef.current,
          activeVehicles: snapshotRef.current.vehicles,
        },
      );
      syncTripsToWorker(effectiveTrips, "LIVE", true);
    },
    [mergeGeometries, syncTripsToWorker],
  );

  // Strict Mode safe Web Worker + PingScheduler lifecycle
  useEffect(() => {
    const scheduler = new PingScheduler({
      initialMode: modeRef.current,
      fbusBaseUrl: credentialsRef.current.fbusBaseUrl,
      telemetryKey: credentialsRef.current.telemetryKey,
      activeTripsRefreshMs: LIVE_ACTIVE_TRIPS_POLL_MS,
      onLog: (_entry, logs) => {
        setTelemetryLogs([...logs]);
      },
      onStatusChange: (status) => {
        setSchedulerStatus(status);
      },
      onTripsSynced: (payload) => {
        autoLiveBootstrapRef.current = false;
        handleLiveTripsSynced(payload);
      },
      onSyncError: (error) => {
        if (modeRef.current !== "LIVE") return;
        setIsLoadingLive(false);
        if (autoLiveBootstrapRef.current && primaryLiveTripsRef.current.length === 0) {
          // Graceful fallback to MOCK if backend is asleep/offline on initial page load
          autoLiveBootstrapRef.current = false;
          modeRef.current = "MOCK";
          setDataSourceModeState("MOCK");
          scheduler.setMode("MOCK");
          setLiveError(null);
          syncTripsToWorker(MOCK_ACTIVE_TRIPS, "MOCK", true);
          return;
        }
        setLiveError(error);
      },
    });
    schedulerRef.current = scheduler;
    scheduler.start();

    const worker = new Worker(new URL("../engine/sim.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;

    const handleWorkerMessage = (event: MessageEvent<WorkerOutMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "STATE_UPDATE") {
        const nextSnapshot = msg.payload;
        snapshotRef.current = nextSnapshot;
        setSnapshot(nextSnapshot);

        const nowMs = Date.now();
        if (pendingImmediatePublishRef.current) {
          pendingImmediatePublishRef.current = false;
          lastBroadcastAtRef.current = nowMs;
          void publishSnapshotRef.current(nextSnapshot, { immediate: true });
        } else if (nowMs - lastBroadcastAtRef.current >= BROADCAST_THROTTLE_MS) {
          lastBroadcastAtRef.current = nowMs;
          void publishSnapshotRef.current(nextSnapshot);
        }
      } else if (msg.type === "PING_TICK") {
        const { snapshot: tickSnapshot, pings } = msg.payload;
        lastBroadcastAtRef.current = Date.now();
        void publishSnapshotRef.current(tickSnapshot);

        // Strictly never dispatch mock or standby depot tripIds to live F-BUS backend
        if (modeRef.current === "LIVE" && pings.length > 0) {
          const livePings = pings.filter(
            (p) => !p.tripId.startsWith("mock-trip-") && !p.tripId.startsWith("standby-vehicle-"),
          );
          if (livePings.length > 0) {
            void scheduler.dispatchBatch(livePings);
          }
        }
      }
    };

    worker.addEventListener("message", handleWorkerMessage);

    // Seed worker with current mode, trips, and runtime settings
    worker.postMessage({
      type: "SET_TIME_SCALE",
      payload: { timeScale: timeScaleRef.current },
    } satisfies WorkerInMessage);
    worker.postMessage({
      type: "SET_AUTO_LOOP",
      payload: { autoLoop: autoLoopRef.current },
    } satisfies WorkerInMessage);
    worker.postMessage({
      type: "SET_AUTO_SCHEDULE",
      payload: { autoSchedule: autoScheduleRef.current },
    } satisfies WorkerInMessage);

    const seedTrips = activeTripsRef.current;
    const seedInputs = seedTrips.map((trip) => {
      const forwardKey = buildRouteKey(trip.stops);
      const geom =
        routeGeometriesRef.current.get(forwardKey) ?? getSyncGeometryForTrip(trip).geometry;
      const reversedStops = getReversedStopsForTrip(trip.stops);
      const reverseKey = buildRouteKey(reversedStops);
      const returnGeom =
        routeGeometriesRef.current.get(reverseKey) ??
        getSyncReturnGeometryForTrip(trip.stops, geom).geometry;
      const scheduleWindows = resolveScheduleWindowsForTrip(
        trip,
        geom,
        modeRef.current,
        allLiveTripsRef.current,
      );
      return buildWorkerTripInput(trip, geom, returnGeom, scheduleWindows);
    });
    pendingImmediatePublishRef.current = true;
    worker.postMessage({
      type: "SYNC_ACTIVE_TRIPS",
      payload: {
        trips: seedInputs,
        dataSourceMode: modeRef.current,
      },
    } satisfies WorkerInMessage);

    return () => {
      worker.removeEventListener("message", handleWorkerMessage);
      worker.terminate();
      if (workerRef.current === worker) {
        workerRef.current = null;
      }
      scheduler.dispose();
      if (schedulerRef.current === scheduler) {
        schedulerRef.current = null;
      }
    };
  }, [handleLiveTripsSynced, syncTripsToWorker]);

  const setDataSourceMode = useCallback(
    (nextMode: DataSourceMode) => {
      if (nextMode === modeRef.current) return;
      if (nextMode === "MOCK") {
        autoLiveBootstrapRef.current = false;
      }

      modeRef.current = nextMode;
      setDataSourceModeState(nextMode);
      schedulerRef.current?.setMode(nextMode);
      setLiveError(null);

      if (nextMode === "MOCK") {
        setIsLoadingLive(false);
        setPrimaryLiveTrips([]);
        setAllLiveTrips([]);
        setLiveTripOverrides({});
        primaryLiveTripsRef.current = [];
        allLiveTripsRef.current = [];
        liveOverridesRef.current = {};
        syncTripsToWorker(MOCK_ACTIVE_TRIPS, "MOCK", true);
        return;
      }

      // Switching to LIVE: clear mock trips from worker immediately so no mock ping can ever fire
      setIsLoadingLive(true);
      syncTripsToWorker([], "LIVE", true);
      void schedulerRef.current?.refreshActiveTrips();
    },
    [syncTripsToWorker],
  );

  // Automatically prefer LIVE F-BUS fleet on startup (with automatic MOCK fallback on sync error)
  useEffect(() => {
    if (!autoLiveBootstrapRef.current) return;
    if (modeRef.current === "MOCK") {
      setDataSourceMode("LIVE");
    }
  }, [setDataSourceMode]);

  // Real-world schedule rollover: every 15s check if any vehicle should transition to its next DB trip
  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      if (modeRef.current !== "LIVE" || primaryLiveTripsRef.current.length === 0) return;
      const nextTrips = resolveScheduledLiveTripsAtEpoch(
        primaryLiveTripsRef.current,
        allLiveTripsRef.current,
        catalogLiveVehiclesRef.current,
        liveOverridesRef.current,
        Date.now(),
        autoScheduleRef.current,
        {
          routeGeometries: routeGeometriesRef.current,
          activeVehicles: snapshotRef.current.vehicles,
        },
      );
      const currentIds = activeTripsRef.current.map((t) => t.tripId).join("|");
      const nextIds = nextTrips.map((t) => t.tripId).join("|");
      if (currentIds !== nextIds) {
        syncTripsToWorker(nextTrips, "LIVE", true);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [syncTripsToWorker]);

  const setTimeScale = useCallback(
    (scale: TimeScale) => {
      timeScaleRef.current = scale;
      setTimeScaleState(scale);
      postToWorker({ type: "SET_TIME_SCALE", payload: { timeScale: scale } }, true);
    },
    [postToWorker],
  );

  const setAutoLoop = useCallback(
    (enabled: boolean) => {
      autoLoopRef.current = enabled;
      setAutoLoopState(enabled);
      postToWorker({ type: "SET_AUTO_LOOP", payload: { autoLoop: enabled } }, false);
    },
    [postToWorker],
  );

  const setAutoSchedule = useCallback(
    (enabled: boolean) => {
      autoScheduleRef.current = enabled;
      setAutoScheduleState(enabled);
      postToWorker({ type: "SET_AUTO_SCHEDULE", payload: { autoSchedule: enabled } }, true);
    },
    [postToWorker],
  );

  const jumpToRushHour = useCallback(
    (period: RushHourPreset) => {
      if (
        modeRef.current === "LIVE" &&
        autoScheduleRef.current &&
        primaryLiveTripsRef.current.length > 0 &&
        allLiveTripsRef.current.length > 0
      ) {
        const parsedCurrent = Date.parse(snapshotRef.current.simulatedTimeIso);
        const baseMs = Number.isFinite(parsedCurrent) ? parsedCurrent : Date.now();
        const targetEpochMs = jumpToRushHourPreset(baseMs, period);
        liveOverridesRef.current = {};
        setLiveTripOverrides({});
        const scheduledTrips = resolveScheduledLiveTripsAtEpoch(
          primaryLiveTripsRef.current,
          allLiveTripsRef.current,
          catalogLiveVehiclesRef.current,
          {},
          targetEpochMs,
          true,
          { routeGeometries: routeGeometriesRef.current },
        );
        syncTripsToWorker(scheduledTrips, "LIVE", false);
      }
      postToWorker({ type: "JUMP_RUSH_HOUR", payload: { period } }, true);
    },
    [postToWorker, syncTripsToWorker],
  );

  const startAll = useCallback(() => {
    postToWorker({ type: "START_ALL" }, true);
  }, [postToWorker]);

  const pauseAll = useCallback(() => {
    postToWorker({ type: "PAUSE_ALL" }, true);
  }, [postToWorker]);

  const restartAll = useCallback(() => {
    postToWorker({ type: "RESTART_ALL" }, true);
  }, [postToWorker]);

  const thuDucTripIds = useMemo(
    () => getThuDucTripIds(snapshot.routes),
    [snapshot.routes],
  );

  const startThuDucCluster = useCallback(() => {
    const ids = getThuDucTripIds(snapshotRef.current.routes);
    if (ids.length === 0) return;
    postToWorker({ type: "START_VEHICLES", payload: { tripIds: ids } }, true);
  }, [postToWorker]);

  const startVehicle = useCallback(
    (tripId: string) => {
      postToWorker({ type: "START_VEHICLE", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const startOnlyVehicle = useCallback(
    (tripId: string) => {
      postToWorker({ type: "START_ONLY_VEHICLE", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const pauseVehicle = useCallback(
    (tripId: string) => {
      postToWorker({ type: "PAUSE_VEHICLE", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const restartVehicle = useCallback(
    (tripId: string) => {
      postToWorker({ type: "RESTART_VEHICLE", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const toggleTrafficJam = useCallback(
    (tripId: string, enabled?: boolean) => {
      postToWorker({ type: "TOGGLE_TRAFFIC_JAM", payload: { tripId, enabled } }, true);
    },
    [postToWorker],
  );

  const triggerLowFuel = useCallback(
    (tripId: string) => {
      postToWorker({ type: "TRIGGER_LOW_FUEL", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const refuelFull = useCallback(
    (tripId: string) => {
      postToWorker({ type: "REFUEL_FULL", payload: { tripId } }, true);
    },
    [postToWorker],
  );

  const selectVehicleTrip = useCallback(
    (vehicleCode: string, nextTripId: string) => {
      if (modeRef.current !== "LIVE") return;
      const nextOverrides = {
        ...liveOverridesRef.current,
        [vehicleCode]: nextTripId,
      };
      liveOverridesRef.current = nextOverrides;
      setLiveTripOverrides(nextOverrides);

      const effectiveTrips = resolveScheduledLiveTripsAtEpoch(
        primaryLiveTripsRef.current,
        allLiveTripsRef.current,
        catalogLiveVehiclesRef.current,
        nextOverrides,
        Date.now(),
        autoScheduleRef.current,
        {
          routeGeometries: routeGeometriesRef.current,
          activeVehicles: snapshotRef.current.vehicles,
        },
      );
      syncTripsToWorker(effectiveTrips, "LIVE", true);
    },
    [syncTripsToWorker],
  );

  const refreshLiveTrips = useCallback(async () => {
    if (modeRef.current !== "LIVE") return;
    setIsLoadingLive(true);
    setLiveError(null);
    const result = await schedulerRef.current?.refreshActiveTrips();
    if (!result || (!result.ok && result.error !== "Đang đồng bộ danh sách chuyến.")) {
      setIsLoadingLive(false);
    }
  }, []);

  const updateCredentials = useCallback(
    (credentials: { fbusBaseUrl: string; telemetryKey: string }) => {
      const cleanBase = credentials.fbusBaseUrl.trim();
      const cleanKey = credentials.telemetryKey.trim();
      credentialsRef.current = { fbusBaseUrl: cleanBase, telemetryKey: cleanKey };
      setFbusBaseUrl(cleanBase);
      setTelemetryKey(cleanKey);
      setLiveError(null);
      schedulerRef.current?.updateCredentials({
        fbusBaseUrl: cleanBase,
        telemetryKey: cleanKey,
      });
      if (modeRef.current === "LIVE") {
        setIsLoadingLive(true);
        void schedulerRef.current?.refreshActiveTrips();
      }
    },
    [],
  );

  const resumeFromAuthBreaker = useCallback(() => {
    schedulerRef.current?.resetAuthCircuitBreaker();
    setLiveError(null);
    if (modeRef.current === "LIVE") {
      void schedulerRef.current?.refreshActiveTrips();
    }
  }, []);

  const takeOverWriter = useCallback(async () => {
    await takeOverWriterRef.current(snapshotRef.current);
  }, []);

  const ensureRouteGeometry = useCallback(
    (route: Pick<FleetSnapshotRoute, "tripId" | "stops">) => {
      if (route.stops.length < 2) return;
      const routeKey = buildRouteKey(route.stops);
      const existing =
        routeGeometriesRef.current.get(route.tripId) ??
        routeGeometriesRef.current.get(routeKey);
      if (
        existing &&
        existing.source !== "fallback" &&
        existing.stopDistancesKm.length === route.stops.length
      ) {
        if (!routeGeometriesRef.current.has(route.tripId)) {
          mergeGeometries([[route.tripId, existing]]);
        }
        return;
      }

      const cached = getCachedRouteGeometry(routeKey);
      if (cached && cached.stopDistancesKm.length === route.stops.length) {
        mergeGeometries([
          [route.tripId, cached],
          [routeKey, cached],
        ]);
        return;
      }

      const fallback = buildFallbackRouteGeometry(routeKey, route.stops);
      mergeGeometries([
        [route.tripId, fallback],
        [routeKey, fallback],
      ]);

      if (resolvingRouteKeysRef.current.has(routeKey)) return;
      resolvingRouteKeysRef.current.add(routeKey);

      void resolveRouteGeometry(route.stops)
        .then((resolved) => {
          if (resolved.source !== "fallback") {
            mergeGeometries([
              [route.tripId, resolved],
              [routeKey, resolved],
            ]);
          }
        })
        .finally(() => {
          resolvingRouteKeysRef.current.delete(routeKey);
        });
    },
    [mergeGeometries],
  );

  const liveTripsByVehicleCode = useMemo(
    () => groupTripsByVehicleCode(allLiveTrips),
    [allLiveTrips],
  );

  const tripAvgSpeedKmhById = useMemo(() => {
    const map = new Map<string, number>();
    for (const trip of activeTrips) {
      map.set(trip.tripId, trip.avgSpeedKmh);
    }
    for (const trip of MOCK_OUTBOUND_ROUTES) {
      map.set(trip.tripId, trip.avgSpeedKmh);
    }
    for (const trip of allLiveTrips) {
      map.set(trip.tripId, trip.avgSpeedKmh);
    }
    return map;
  }, [activeTrips, allLiveTrips]);

  const plannerRoutes = useMemo<RoutePlannerRouteInput[]>(() => {
    if (dataSourceMode === "MOCK") {
      return [...MOCK_ACTIVE_TRIPS, ...MOCK_OUTBOUND_ROUTES];
    }
    if (allLiveTrips.length > 0) {
      return allLiveTrips;
    }
    return [...activeTrips];
  }, [dataSourceMode, allLiveTrips, activeTrips]);

  const activeRoutesSig = snapshot.routes
    .map(
      (route) =>
        `${route.tripId}:${route.routeCode}:${route.stops.length}:${route.stops[0]?.locationId ?? ""}:${route.stops[route.stops.length - 1]?.locationId ?? ""}`,
    )
    .join("|");

  const activeRouteGeometries = useMemo<ReadonlyMap<string, RouteGeometry>>(() => {
    const next = new Map<string, RouteGeometry>(routeGeometries);
    for (const route of snapshotRef.current.routes) {
      if (route.stops.length < 2) continue;
      const routeKey = buildRouteKey(route.stops);
      const geom =
        routeGeometries.get(routeKey) ??
        getCachedRouteGeometry(routeKey) ??
        routeGeometries.get(route.tripId);
      if (geom) {
        next.set(route.tripId, geom);
        next.set(routeKey, geom);
      }
    }
    return next;
    // activeRoutesSig intentionally keys rebuilds to route direction/membership changes rather than 50ms worker ticks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeGeometries, activeRoutesSig]);

  return {
    snapshot,
    dataSourceMode,
    timeScale,
    autoLoop,
    autoSchedule,
    isLoadingLive,
    liveError,
    liveFetchedAtIso,
    allLiveTrips,
    liveTripsByVehicleCode,
    routeGeometries: activeRouteGeometries,
    tripAvgSpeedKmhById,
    plannerRoutes,
    thuDucTripIds,
    telemetryLogs,
    schedulerStatus,
    fbusBaseUrl,
    telemetryKey,
    activeWriterConflict: fleetSync.activeWriterConflict,
    embedSyncTransport: fleetSync.transport,
    setDataSourceMode,
    setTimeScale,
    setAutoLoop,
    setAutoSchedule,
    jumpToRushHour,
    startAll,
    startThuDucCluster,
    pauseAll,
    restartAll,
    startVehicle,
    startOnlyVehicle,
    pauseVehicle,
    restartVehicle,
    toggleTrafficJam,
    triggerLowFuel,
    refuelFull,
    selectVehicleTrip,
    refreshLiveTrips,
    updateCredentials,
    resumeFromAuthBreaker,
    takeOverWriter,
    ensureRouteGeometry,
  };
}
