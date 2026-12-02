import osrmCacheJson from "@/data/thuduc-osrm-cache.json";
import type { ActiveTrip, TripStop } from "@/types/telemetry";
import type { CachedOsrmRoute, CanonicalStop } from "@/types/transit";

const PREBAKED_CACHE = osrmCacheJson as unknown as Record<string, CachedOsrmRoute>;

export const THUDUC_STOPS: readonly CanonicalStop[] = [
  {
    locationId: "LOC-VGP",
    name: "Vinhomes Grand Park",
    kind: "PICKUP_POINT",
    lat: 10.8428,
    lng: 106.8396,
  },
  {
    locationId: "LOC-KTXA",
    name: "KTX Khu A ĐHQG",
    kind: "PICKUP_POINT",
    lat: 10.8783,
    lng: 106.8069,
  },
  {
    locationId: "LOC-KTXB",
    name: "KTX Khu B ĐHQG",
    kind: "PICKUP_POINT",
    lat: 10.8821,
    lng: 106.7826,
  },
  {
    locationId: "LOC-NTTD",
    name: "Ngã tư Thủ Đức",
    kind: "PICKUP_POINT",
    lat: 10.8495,
    lng: 106.7717,
  },
  {
    locationId: "LOC-MST",
    name: "Ga Metro Suối Tiên",
    kind: "METRO_STATION",
    lat: 10.8669,
    lng: 106.8027,
  },
  {
    locationId: "LOC-MKCNC",
    name: "Ga Metro Khu CNC",
    kind: "METRO_STATION",
    lat: 10.855,
    lng: 106.7897,
  },
  {
    locationId: "LOC-FPTU",
    name: "FPTU Campus (Khu CNC)",
    kind: "CAMPUS",
    lat: 10.8411,
    lng: 106.8099,
  },
] as const;

export const THUDUC_STOPS_BY_ID: Readonly<Record<string, CanonicalStop>> =
  Object.fromEntries(THUDUC_STOPS.map((stop) => [stop.locationId, stop]));

export function normalizeStationText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/đ/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const STATION_ALIASES: Readonly<Record<string, string>> = {
  // LOC-VGP
  "loc vgp": "LOC-VGP",
  vgp: "LOC-VGP",
  vinhomes: "LOC-VGP",
  "vinhomes grand park": "LOC-VGP",
  "vinhomes grand park q9": "LOC-VGP",
  "vinhomes grand park quan 9": "LOC-VGP",
  "vinhomes gp": "LOC-VGP",
  // LOC-KTXA
  "loc ktxa": "LOC-KTXA",
  ktxa: "LOC-KTXA",
  "ktx a": "LOC-KTXA",
  "ktx khu a": "LOC-KTXA",
  "ktx khu a dhqg": "LOC-KTXA",
  "ktx khu a dhqg hcm": "LOC-KTXA",
  "ky tuc xa khu a": "LOC-KTXA",
  "ky tuc xa khu a dhqg": "LOC-KTXA",
  // LOC-KTXB
  "loc ktxb": "LOC-KTXB",
  ktxb: "LOC-KTXB",
  "ktx b": "LOC-KTXB",
  "ktx khu b": "LOC-KTXB",
  "ktx khu b dhqg": "LOC-KTXB",
  "ktx khu b dhqg hcm": "LOC-KTXB",
  "ky tuc xa khu b": "LOC-KTXB",
  "ky tuc xa khu b dhqg": "LOC-KTXB",
  // LOC-NTTD
  "loc nttd": "LOC-NTTD",
  nttd: "LOC-NTTD",
  "nga tu thu duc": "LOC-NTTD",
  // LOC-MST
  "loc mst": "LOC-MST",
  mst: "LOC-MST",
  "ga metro suoi tien": "LOC-MST",
  "metro suoi tien": "LOC-MST",
  "suoi tien": "LOC-MST",
  // LOC-MKCNC
  "loc mkcnc": "LOC-MKCNC",
  mkcnc: "LOC-MKCNC",
  "ga metro khu cnc": "LOC-MKCNC",
  "metro khu cnc": "LOC-MKCNC",
  "ga metro khu cong nghe cao": "LOC-MKCNC",
  "metro khu cong nghe cao": "LOC-MKCNC",
  "khu cong nghe cao": "LOC-MKCNC",
  // LOC-FPTU
  "loc fptu": "LOC-FPTU",
  fptu: "LOC-FPTU",
  "fptu campus": "LOC-FPTU",
  "fptu campus khu cnc": "LOC-FPTU",
  "fptu campus khu cong nghe cao": "LOC-FPTU",
  "fptu trong dong": "LOC-FPTU",
  "sanh trong dong": "LOC-FPTU",
  "trong dong fptu": "LOC-FPTU",
  "fpt campus": "LOC-FPTU",
  "fpt university": "LOC-FPTU",
  "fptu hcm": "LOC-FPTU",
  "dai hoc fpt": "LOC-FPTU",
  "dai hoc fpt hcm": "LOC-FPTU",
  "dai hoc fpt tp hcm": "LOC-FPTU",
  "dh fpt": "LOC-FPTU",
  "truong dai hoc fpt": "LOC-FPTU",
};

export function resolveCanonicalLocationId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = normalizeStationText(raw);
  if (!normalized) return null;
  return STATION_ALIASES[normalized] ?? null;
}

export interface RouteKeyStopInput {
  locationId?: string | null;
  name?: string | null;
  lat?: number;
  lng?: number;
}

export function buildRouteKey(stops: readonly RouteKeyStopInput[]): string {
  return stops
    .map((stop) => {
      const canonical =
        resolveCanonicalLocationId(stop.locationId) ??
        resolveCanonicalLocationId(stop.name);
      if (canonical) return canonical;
      if (stop.locationId?.trim()) return stop.locationId.trim();
      if (Number.isFinite(stop.lat) && Number.isFinite(stop.lng)) {
        return `${(stop.lat as number).toFixed(5)},${(stop.lng as number).toFixed(5)}`;
      }
      return stop.name?.trim() || "UNKNOWN";
    })
    .join(">");
}

export const PREBAKED_ROUTE_KEYS = [
  "LOC-VGP>LOC-MST>LOC-FPTU",
  "LOC-KTXA>LOC-MST>LOC-MKCNC>LOC-FPTU",
  "LOC-NTTD>LOC-MKCNC>LOC-FPTU",
  "LOC-KTXA>LOC-FPTU",
  "LOC-KTXB>LOC-FPTU",
  "LOC-VGP>LOC-FPTU",
  "LOC-NTTD>LOC-FPTU",
] as const;

function buildMockStops(stopIds: readonly string[]): TripStop[] {
  const routeKey = stopIds.join(">");
  const cached = PREBAKED_CACHE[routeKey];
  if (!cached || cached.stopDistancesKm.length !== stopIds.length) {
    throw new Error(`Missing pre-baked OSRM cache entry for route ${routeKey}`);
  }

  return stopIds.map((locationId, index) => {
    const stop = THUDUC_STOPS_BY_ID[locationId];
    if (!stop) {
      throw new Error(`Unknown canonical stop ${locationId}`);
    }
    return {
      stopOrder: index + 1,
      locationId: stop.locationId,
      name: stop.name,
      kind: stop.kind,
      lat: stop.lat,
      lng: stop.lng,
      distanceFromStartKm: cached.stopDistancesKm[index],
    };
  });
}

export const MOCK_ACTIVE_TRIPS: readonly ActiveTrip[] = [
  {
    tripId: "mock-trip-td-01",
    routeCode: "TD-01",
    routeName: "Vinhomes Grand Park – Suối Tiên – FPTU",
    vehicleCode: "01",
    avgSpeedKmh: 40.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 95.0,
    departureTime: "2026-12-03T00:00:00.000Z",
    stops: buildMockStops(["LOC-VGP", "LOC-MST", "LOC-FPTU"]),
  },
  {
    tripId: "mock-trip-td-02",
    routeCode: "TD-02",
    routeName: "KTX Khu A – Metro Suối Tiên – Metro Khu CNC – FPTU",
    vehicleCode: "02",
    avgSpeedKmh: 38.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 86.0,
    departureTime: "2026-12-03T00:00:00.000Z",
    stops: buildMockStops(["LOC-KTXA", "LOC-MST", "LOC-MKCNC", "LOC-FPTU"]),
  },
  {
    tripId: "mock-trip-td-03",
    routeCode: "TD-03",
    routeName: "Ngã tư Thủ Đức – Metro Khu CNC – FPTU",
    vehicleCode: "03",
    avgSpeedKmh: 42.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 78.0,
    departureTime: "2026-12-03T00:00:00.000Z",
    stops: buildMockStops(["LOC-NTTD", "LOC-MKCNC", "LOC-FPTU"]),
  },
];
