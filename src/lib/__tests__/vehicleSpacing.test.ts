import { describe, expect, it } from "vitest";
import { haversineKm, indexPolyline, samplePolylineAtKm } from "@/engine/polyline";
import {
  computeVisualBusSpacingMeters,
  separateOverlappingVehicles,
} from "@/lib/vehicleSpacing";
import type { VehicleSimState } from "@/types/telemetry";
import type { LngLatTuple, RouteGeometry } from "@/types/transit";

function makeVehicle(overrides: Partial<VehicleSimState> = {}): VehicleSimState {
  return {
    tripId: "trip-01",
    vehicleCode: "01",
    routeCode: "FB-01",
    routeName: "Đường D1 -> FPTU Campus",
    lat: 10.842,
    lng: 106.809,
    speedKmh: 0,
    fuelLevelPct: 90,
    currentStopOrder: 1,
    headingDeg: 135,
    nextStopName: "FPTU Campus",
    status: "RUNNING",
    remainingDwellSec: 0,
    progressKm: 0.4,
    totalDistanceKm: 2.0,
    manualTrafficJam: false,
    inRushHourHotspotId: null,
    lowFuelWarning: false,
    etaToNextStopSec: 60,
    updatedAtMs: 1000,
    ...overrides,
  };
}

function makeStraightRoadGeometry(coords: LngLatTuple[]): RouteGeometry {
  const indexed = indexPolyline(coords);
  return {
    routeKey: "D1-TEST",
    coordinates: coords,
    stopVertexIndices: [0, coords.length - 1],
    stopDistancesKm: [0, indexed.totalDistanceKm],
    totalDistanceKm: indexed.totalDistanceKm,
    source: "osrm-cache",
  };
}

describe("vehicleSpacing visual queue separation", () => {
  it("computes zoom-aware spacing that scales with 3D bus mesh size and caps cleanly", () => {
    const closeZoom = computeVisualBusSpacingMeters(18.0);
    const midZoom = computeVisualBusSpacingMeters(16.0);
    const farZoom = computeVisualBusSpacingMeters(13.0);

    expect(closeZoom).toBeGreaterThanOrEqual(22);
    expect(midZoom).toBeGreaterThan(closeZoom);
    expect(farZoom).toBeLessThanOrEqual(58);
  });

  it("separates 7 stacked buses at a red light into a clean single-file queue along the road polyline", () => {
    // 1km SE straight road along Đường D1
    const coords: LngLatTuple[] = [
      [106.805, 10.846],
      [106.812, 10.839],
    ];
    const geom = makeStraightRoadGeometry(coords);
    const indexed = indexPolyline(coords);
    const stopPoint = samplePolylineAtKm(indexed, 0.6);

    const codes = ["02", "07", "10", "12", "13", "16", "18"];
    const stacked = codes.map((code) =>
      makeVehicle({
        tripId: `trip-${code}`,
        vehicleCode: code,
        lat: stopPoint.lat,
        lng: stopPoint.lng,
        headingDeg: stopPoint.headingDeg,
        progressKm: 0.6,
        speedKmh: 0,
      }),
    );

    const geometries = new Map<string, RouteGeometry>(
      codes.map((code) => [`trip-${code}`, geom]),
    );

    const minSpacingM = 28;
    const separated = separateOverlappingVehicles(stacked, {
      routeGeometries: geometries,
      minSpacingMeters: minSpacingM,
    });

    // Lead bus ("02") stays fixed right at the stop bar
    expect(separated[0].lat).toBeCloseTo(stopPoint.lat, 6);
    expect(separated[0].lng).toBeCloseTo(stopPoint.lng, 6);

    // Every pair of buses must have >= minSpacingM center-to-center distance (zero 3D overlap)
    for (let i = 0; i < separated.length; i += 1) {
      for (let j = i + 1; j < separated.length; j += 1) {
        const distM =
          haversineKm(
            separated[i].lat,
            separated[i].lng,
            separated[j].lat,
            separated[j].lng,
          ) * 1000;
        expect(distM).toBeGreaterThanOrEqual(minSpacingM - 0.5);
      }
    }
  });

  it("never backs off two buses travelling in opposite directions on the same corridor", () => {
    const eastbound = makeVehicle({
      tripId: "trip-east",
      vehicleCode: "01",
      lat: 10.842,
      lng: 106.809,
      headingDeg: 90,
      speedKmh: 38,
    });
    const westbound = makeVehicle({
      tripId: "trip-west",
      vehicleCode: "02",
      lat: 10.842,
      lng: 106.809,
      headingDeg: 270,
      speedKmh: 38,
    });

    const result = separateOverlappingVehicles([eastbound, westbound], {
      minSpacingMeters: 28,
    });

    expect(result[0].lat).toBe(eastbound.lat);
    expect(result[0].lng).toBe(eastbound.lng);
    expect(result[1].lat).toBe(westbound.lat);
    expect(result[1].lng).toBe(westbound.lng);
  });
});
