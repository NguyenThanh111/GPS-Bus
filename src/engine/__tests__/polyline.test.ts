import { describe, expect, it } from "vitest";
import osrmCacheJson from "@/data/thuduc-osrm-cache.json";
import { PREBAKED_ROUTE_KEYS } from "@/data/thuduc-stops";
import {
  alignStopsToPolylineVertices,
  DEFAULT_BEARING_LOOK_KM,
  haversineKm,
  indexPolyline,
  initialBearingDeg,
  normalizeHeadingDeg,
  samplePolylineAtKm,
  type PolylineSample,
} from "@/engine/polyline";
import type { CachedOsrmRoute, LngLatTuple } from "@/types/transit";

const PREBAKED_CACHE = osrmCacheJson as unknown as Record<string, CachedOsrmRoute>;

describe("polyline engine", () => {
  it("normalizes headings to integers [0, 359] and never produces -0", () => {
    const negZeroCandidates = [-0, -0.0, -0.1, -0.49, 359.6, 360, -360, 720];
    for (const value of negZeroCandidates) {
      const normalized = normalizeHeadingDeg(value);
      expect(normalized).toBe(0);
      expect(Object.is(normalized, -0)).toBe(false);
    }

    expect(normalizeHeadingDeg(-90)).toBe(270);
    expect(normalizeHeadingDeg(-1)).toBe(359);
    expect(normalizeHeadingDeg(359.4)).toBe(359);
    expect(normalizeHeadingDeg(725.2)).toBe(5);
    expect(normalizeHeadingDeg(Number.NaN)).toBe(0);
    expect(normalizeHeadingDeg(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("uses 15m terminal look-behind bearing and never snaps to 0 degrees", () => {
    // Pure eastbound segment (~1 km along lat 10.85, bearing ~90 deg)
    const eastbound: LngLatTuple[] = [
      [106.78, 10.85],
      [106.79, 10.85],
    ];
    const indexedEast = indexPolyline(eastbound);

    const midSample = samplePolylineAtKm(indexedEast, indexedEast.totalDistanceKm * 0.5);
    const nearEndSample = samplePolylineAtKm(indexedEast, indexedEast.totalDistanceKm - 0.005);
    const exactEndSample = samplePolylineAtKm(indexedEast, indexedEast.totalDistanceKm);

    expect(midSample.headingDeg).toBe(90);
    expect(nearEndSample.headingDeg).toBe(90);
    expect(exactEndSample.headingDeg).toBe(90);
    expect(exactEndSample.headingDeg).not.toBe(0);

    // Pure westbound segment (bearing ~270 deg)
    const westbound: LngLatTuple[] = [
      [106.79, 10.85],
      [106.78, 10.85],
    ];
    const indexedWest = indexPolyline(westbound);
    const westEnd = samplePolylineAtKm(indexedWest, indexedWest.totalDistanceKm);
    expect(westEnd.headingDeg).toBe(270);
    expect(westEnd.headingDeg).not.toBe(0);
  });

  it("verifies 0.00m stop vertex alignment and multi-point OSRM geometry on all 7 cached routes", () => {
    expect(Object.keys(PREBAKED_CACHE).sort()).toEqual([...PREBAKED_ROUTE_KEYS].sort());

    for (const routeKey of PREBAKED_ROUTE_KEYS) {
      const route = PREBAKED_CACHE[routeKey];
      expect(route).toBeDefined();

      // Genuine multi-point road geometry (not a straight 2-point line)
      expect(route.coordinates.length).toBeGreaterThanOrEqual(50);

      const indexed = indexPolyline(route.coordinates);
      expect(Math.abs(indexed.totalDistanceKm - route.totalDistanceKm)).toBeLessThan(1e-12);

      // Road distance must exceed straight-line distance between first and last vertex
      const firstCoord = route.coordinates[0];
      const lastCoord = route.coordinates[route.coordinates.length - 1];
      const straightKm = haversineKm(firstCoord[1], firstCoord[0], lastCoord[1], lastCoord[0]);
      expect(indexed.totalDistanceKm).toBeGreaterThan(straightKm);

      // Exact 0.00m stop vertex alignment
      expect(route.stopDistancesKm[0]).toBe(0);
      expect(route.stopVertexIndices[0]).toBe(0);
      expect(route.stopVertexIndices[route.stopVertexIndices.length - 1]).toBe(
        route.coordinates.length - 1,
      );
      expect(
        Math.abs(
          route.stopDistancesKm[route.stopDistancesKm.length - 1] - indexed.totalDistanceKm,
        ),
      ).toBeLessThan(1e-12);

      for (let i = 0; i < route.stopDistancesKm.length; i += 1) {
        const stopKm = route.stopDistancesKm[i];
        const vertexIdx = route.stopVertexIndices[i];
        if (i > 0) {
          expect(stopKm).toBeGreaterThan(route.stopDistancesKm[i - 1]);
          expect(vertexIdx).toBeGreaterThan(route.stopVertexIndices[i - 1]);
        }

        const expectedVertex = route.coordinates[vertexIdx];
        const sample = samplePolylineAtKm(indexed, stopKm);
        const errorMeters =
          haversineKm(sample.lat, sample.lng, expectedVertex[1], expectedVertex[0]) * 1000;
        expect(errorMeters).toBeLessThan(1e-6);
      }

      // Terminal look-behind matches actual final 15m bearing and never degenerates to 0
      const endSample = samplePolylineAtKm(indexed, indexed.totalDistanceKm);
      const backSample = samplePolylineAtKm(
        indexed,
        Math.max(0, indexed.totalDistanceKm - DEFAULT_BEARING_LOOK_KM),
      );
      const expectedEndHeading = normalizeHeadingDeg(
        initialBearingDeg(backSample.lat, backSample.lng, endSample.lat, endSample.lng),
      );
      expect(endSample.headingDeg).toBe(expectedEndHeading);
      expect(Object.is(endSample.headingDeg, -0)).toBe(false);
    }
  });

  it("supports zero-GC scratch output object and handles edge-case polylines safely", () => {
    expect(() => indexPolyline([])).toThrow();

    // Single vertex polyline
    const single = indexPolyline([[106.8099, 10.8411]]);
    expect(single.totalDistanceKm).toBe(0);
    const singleSample = samplePolylineAtKm(single, 1.5);
    expect(singleSample).toEqual({
      lat: 10.8411,
      lng: 106.8099,
      headingDeg: 0,
      clampedKm: 0,
    });

    // Short polyline (< 15m) with duplicate consecutive vertices
    const shortLine = indexPolyline([
      [106.8099, 10.8411],
      [106.8099, 10.8411],
      [106.80998, 10.8411],
    ]);
    expect(shortLine.totalDistanceKm).toBeGreaterThan(0);
    expect(shortLine.totalDistanceKm).toBeLessThan(DEFAULT_BEARING_LOOK_KM);

    const scratch: PolylineSample = { lat: 0, lng: 0, headingDeg: 0, clampedKm: 0 };
    const startRef = samplePolylineAtKm(shortLine, -5, scratch);
    expect(startRef).toBe(scratch);
    expect(startRef.clampedKm).toBe(0);
    expect(startRef.headingDeg).toBe(90);

    const endRef = samplePolylineAtKm(shortLine, 999, scratch);
    expect(endRef).toBe(scratch);
    expect(endRef.clampedKm).toBe(shortLine.totalDistanceKm);
    expect(endRef.headingDeg).toBe(90);

    // Non-finite km inputs clamp safely without NaN propagation
    const nanSample = samplePolylineAtKm(shortLine, Number.NaN);
    expect(nanSample.clampedKm).toBe(0);
    expect(Number.isFinite(nanSample.lat)).toBe(true);
    expect(Number.isFinite(nanSample.lng)).toBe(true);

    const posInfSample = samplePolylineAtKm(shortLine, Number.POSITIVE_INFINITY);
    expect(posInfSample.clampedKm).toBe(shortLine.totalDistanceKm);

    // Non-positive or NaN lookDistKm falls back to DEFAULT_BEARING_LOOK_KM instead of snapping to 0° or flipping 180°
    const eastLine = indexPolyline([
      [106.78, 10.85],
      [106.79, 10.85],
    ]);
    expect(samplePolylineAtKm(eastLine, 0.5, undefined, 0).headingDeg).toBe(90);
    expect(samplePolylineAtKm(eastLine, 0.5, undefined, -0.015).headingDeg).toBe(90);
    expect(samplePolylineAtKm(eastLine, 0.5, undefined, Number.NaN).headingDeg).toBe(90);

    // Non-finite coordinates are rejected explicitly
    expect(() =>
      indexPolyline([
        [Number.NaN, 10.85],
        [106.79, 10.85],
      ]),
    ).toThrow();
    expect(() =>
      indexPolyline([
        [106.78, 10.85],
        [106.79, Number.POSITIVE_INFINITY],
      ]),
    ).toThrow();
  });

  it("disambiguates repeated road vertices on out-and-back routes using expected leg distances", () => {
    // Route visits node B ([106.79, 10.85]) twice: once at vertex 1 (~1.09 km) and again at vertex 3 (~3.28 km)
    const outAndBack: LngLatTuple[] = [
      [106.78, 10.85], // v0: A (0 km)
      [106.79, 10.85], // v1: B first pass (~1.09 km)
      [106.8, 10.85], // v2: turnaround (~2.19 km)
      [106.79, 10.85], // v3: B second pass (~3.28 km)
      [106.79, 10.86], // v4: C (~4.39 km)
    ];
    const indexed = indexPolyline(outAndBack);
    const waypoints: LngLatTuple[] = [outAndBack[0], outAndBack[3], outAndBack[4]];
    const expectedDistancesKm = [0, indexed.cumKm[3], indexed.totalDistanceKm];

    const aligned = alignStopsToPolylineVertices(indexed, waypoints, expectedDistancesKm);
    expect(aligned.stopVertexIndices).toEqual([0, 3, 4]);
    expect(aligned.stopDistancesKm[1]).toBe(indexed.cumKm[3]);
  });
});
