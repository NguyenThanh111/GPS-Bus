import type { StopKind } from "./telemetry";

export type LngLatTuple = [lng: number, lat: number];

export interface CanonicalStop {
  locationId: string;
  name: string;
  kind: StopKind;
  lat: number;
  lng: number;
}

export type RouteGeometrySource = "osrm-cache" | "osrm-live" | "fallback";

export interface CachedOsrmRoute {
  routeKey: string;
  stopIds: string[];
  coordinates: LngLatTuple[];
  stopVertexIndices: number[];
  stopDistancesKm: number[];
  totalDistanceKm: number;
}

export interface RouteGeometry {
  routeKey: string;
  coordinates: LngLatTuple[];
  stopVertexIndices: number[];
  stopDistancesKm: number[];
  totalDistanceKm: number;
  source: RouteGeometrySource;
}

export interface StopIncomingEta {
  tripId: string;
  routeCode: string;
  routeName: string;
  vehicleCode: string;
  remainingDistanceKm: number;
  speedKmh: number;
  etaSec: number;
  isCongested: boolean;
}

export interface RoutePlanMatch {
  tripId: string;
  routeCode: string;
  routeName: string;
  fromStopOrder: number;
  toStopOrder: number;
  distanceKm: number;
  estimatedDurationSec: number;
}
