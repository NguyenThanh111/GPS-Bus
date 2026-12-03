export type StopKind = "PICKUP_POINT" | "METRO_STATION" | "CAMPUS";

export interface TripStop {
  stopOrder: number;
  locationId: string;
  name: string;
  kind: StopKind;
  lat: number;
  lng: number;
  distanceFromStartKm: number; // Cumulative Haversine along routeLineString.coordinates (0.00m drift)
}

export interface ActiveTrip {
  tripId: string;
  routeCode: string;
  routeName: string;
  vehicleCode: string;
  avgSpeedKmh: number;
  fuelCostPerKm: number;
  fuelLevelPct: number;
  departureTime: string; // ISO 8601 UTC
  stops: TripStop[];
  isStandby?: boolean;
}

export interface FleetVehicleCatalogItem {
  id: string;
  vehicleCode: string;
  licensePlate: string | null;
  capacity: number;
  avgSpeedKmh: number;
  fuelCostPerKm: number;
  fuelLevelPct: number;
}

export type VehicleDispatchPhase =
  | "STANDBY_DEPOT"
  | "DEPOT_IDLE"
  | "DEADHEAD_TO_ORIGIN"
  | "STAGING_AT_ORIGIN"
  | "IN_SERVICE"
  | "RETURNING_TO_DEPOT";

export interface TelemetryPingPayload {
  tripId: string;
  vehicleCode: string;
  lat: number;
  lng: number;
  speedKmh: number;
  fuelLevelPct: number;
  currentStopOrder: number;
  headingDeg: number; // Integer 0..359
  status?: VehicleRunStatus;
  dispatchPhase?: VehicleDispatchPhase;
  progressKm?: number;
  totalDistanceKm?: number;
  remainingDwellSec?: number;
}

export type VehicleRunStatus = "IDLE" | "RUNNING" | "PAUSED" | "DWELLING" | "COMPLETED";

export interface VehicleSimState extends TelemetryPingPayload {
  routeCode: string;
  routeName: string;
  nextStopName: string | null;
  status: VehicleRunStatus;
  remainingDwellSec: number; // 0 when not DWELLING (added to ETA on UI & /embed)
  progressKm: number;
  totalDistanceKm: number;
  manualTrafficJam: boolean;
  inRushHourHotspotId: string | null;
  lowFuelWarning: boolean; // true when fuelLevelPct < 15 (matches F-BUS lowFuelAlert)
  etaToNextStopSec: number | null;
  updatedAtMs: number;
  returningToDepot?: boolean;
  scheduledWindowLabel?: string | null;
  nextDepartureTimeLabel?: string | null;
  dispatchPhase?: VehicleDispatchPhase;
  isStandby?: boolean;
  departureTimeIso?: string | null;
  secondsUntilDeparture?: number | null;
  depotBayIndex?: number;
}

export interface TrafficHotspot {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  congestedSpeedKmh: number;
}

export interface FleetSnapshotRoute {
  tripId: string;
  routeCode: string;
  routeName: string;
  stops: TripStop[];
}

export interface FleetSnapshot {
  writerId?: string;
  simulatedTimeIso: string;
  timeScale: 1 | 5 | 10;
  isRushHour: boolean;
  dataSourceMode: "MOCK" | "LIVE";
  routes: FleetSnapshotRoute[];
  vehicles: VehicleSimState[];
  updatedAtIso: string;
}
