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

// Additional HCMC & Binh Duong corridor stops seeded by F-BUS (FB-01..FB-09)
export const FBUS_NETWORK_STOPS: readonly CanonicalStop[] = [
  {
    locationId: "LOC-MDHQG",
    name: "Ga Metro Đại học Quốc Gia",
    kind: "METRO_STATION",
    lat: 10.8662985,
    lng: 106.8012008,
  },
  {
    locationId: "LOC-CTNP",
    name: "Chợ Tăng Nhơn Phú",
    kind: "PICKUP_POINT",
    lat: 10.8419,
    lng: 106.824,
  },
  {
    locationId: "LOC-VCTD",
    name: "Vincom Thủ Đức",
    kind: "PICKUP_POINT",
    lat: 10.8505,
    lng: 106.7652,
  },
  {
    locationId: "LOC-LVV",
    name: "Lê Văn Việt - Coopmart Q9",
    kind: "PICKUP_POINT",
    lat: 10.8454,
    lng: 106.7945,
  },
  {
    locationId: "LOC-CV239",
    name: "Công viên 23/9 (Quận 1)",
    kind: "PICKUP_POINT",
    lat: 10.7695,
    lng: 106.6929,
  },
  {
    locationId: "LOC-HX",
    name: "Ngã tư Hàng Xanh",
    kind: "PICKUP_POINT",
    lat: 10.8012,
    lng: 106.7114,
  },
  {
    locationId: "LOC-GIGA",
    name: "Gigamall Phạm Văn Đồng",
    kind: "PICKUP_POINT",
    lat: 10.8276,
    lng: 106.7218,
  },
  {
    locationId: "LOC-VIVO",
    name: "SC VivoCity Quận 7",
    kind: "PICKUP_POINT",
    lat: 10.7294,
    lng: 106.7035,
  },
  {
    locationId: "LOC-LOTTE7",
    name: "Lotte Mart Quận 7",
    kind: "PICKUP_POINT",
    lat: 10.7408,
    lng: 106.7019,
  },
  {
    locationId: "LOC-CPM",
    name: "Chân Cầu Phú Mỹ (Quận 7)",
    kind: "PICKUP_POINT",
    lat: 10.7469,
    lng: 106.7438,
  },
  {
    locationId: "LOC-MK",
    name: "Ngã tư MK (Xa lộ Hà Nội)",
    kind: "PICKUP_POINT",
    lat: 10.8286,
    lng: 106.7623,
  },
  {
    locationId: "LOC-N5CC",
    name: "Ngã 5 Chuồng Chó (Gò Vấp)",
    kind: "PICKUP_POINT",
    lat: 10.8271,
    lng: 106.6789,
  },
  {
    locationId: "LOC-EMARTGV",
    name: "Emart Gò Vấp",
    kind: "PICKUP_POINT",
    lat: 10.8226,
    lng: 106.6939,
  },
  {
    locationId: "LOC-BXMD",
    name: "Bến xe Miền Đông cũ",
    kind: "PICKUP_POINT",
    lat: 10.8143,
    lng: 106.7113,
  },
  {
    locationId: "LOC-CDA",
    name: "Chợ Dĩ An",
    kind: "PICKUP_POINT",
    lat: 10.9069,
    lng: 106.7695,
  },
  {
    locationId: "LOC-GODIAN",
    name: "GO! Dĩ An (Big C)",
    kind: "PICKUP_POINT",
    lat: 10.8768,
    lng: 106.7746,
  },
  {
    locationId: "LOC-VCMTD",
    name: "Vincom Mega Mall Thảo Điền",
    kind: "PICKUP_POINT",
    lat: 10.8022,
    lng: 106.7405,
  },
  {
    locationId: "LOC-ESTELLA",
    name: "Estella Place (Quận 2)",
    kind: "PICKUP_POINT",
    lat: 10.8017,
    lng: 106.7478,
  },
  {
    locationId: "LOC-MAP",
    name: "Ga Metro An Phú",
    kind: "METRO_STATION",
    lat: 10.8021337,
    lng: 106.7422498,
  },
] as const;

export const ALL_CANONICAL_STOPS_BY_ID: Readonly<Record<string, CanonicalStop>> =
  Object.fromEntries(
    [...THUDUC_STOPS, ...FBUS_NETWORK_STOPS].map((stop) => [stop.locationId, stop]),
  );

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
  // Additional F-BUS network stops (FB-01..FB-09)
  "loc mdhqg": "LOC-MDHQG",
  "ga metro dai hoc quoc gia": "LOC-MDHQG",
  "metro dai hoc quoc gia": "LOC-MDHQG",
  "ga metro dhqg": "LOC-MDHQG",
  "loc ctnp": "LOC-CTNP",
  "cho tang nhon phu": "LOC-CTNP",
  "loc vctd": "LOC-VCTD",
  "vincom thu duc": "LOC-VCTD",
  "loc lvv": "LOC-LVV",
  "le van viet coopmart q9": "LOC-LVV",
  "coopmart q9": "LOC-LVV",
  "loc cv239": "LOC-CV239",
  "cong vien 23 9 quan 1": "LOC-CV239",
  "cong vien 23 9": "LOC-CV239",
  "loc hx": "LOC-HX",
  "nga tu hang xanh": "LOC-HX",
  "hang xanh": "LOC-HX",
  "loc giga": "LOC-GIGA",
  "gigamall pham van dong": "LOC-GIGA",
  gigamall: "LOC-GIGA",
  "loc vivo": "LOC-VIVO",
  "sc vivocity quan 7": "LOC-VIVO",
  "sc vivocity": "LOC-VIVO",
  "loc lotte7": "LOC-LOTTE7",
  "lotte mart quan 7": "LOC-LOTTE7",
  "lotte mart q7": "LOC-LOTTE7",
  "loc cpm": "LOC-CPM",
  "chan cau phu my quan 7": "LOC-CPM",
  "chan cau phu my": "LOC-CPM",
  "loc mk": "LOC-MK",
  "nga tu mk xa lo ha noi": "LOC-MK",
  "nga tu mk": "LOC-MK",
  "loc n5cc": "LOC-N5CC",
  "nga 5 chuong cho go vap": "LOC-N5CC",
  "nga 5 chuong cho": "LOC-N5CC",
  "loc emartgv": "LOC-EMARTGV",
  "emart go vap": "LOC-EMARTGV",
  "loc bxmd": "LOC-BXMD",
  "ben xe mien dong cu": "LOC-BXMD",
  "loc cda": "LOC-CDA",
  "cho di an": "LOC-CDA",
  "loc godian": "LOC-GODIAN",
  "go di an big c": "LOC-GODIAN",
  "go di an": "LOC-GODIAN",
  "loc vcmtd": "LOC-VCMTD",
  "vincom mega mall thao dien": "LOC-VCMTD",
  "vincom thao dien": "LOC-VCMTD",
  "loc estella": "LOC-ESTELLA",
  "estella place quan 2": "LOC-ESTELLA",
  "estella place": "LOC-ESTELLA",
  "loc map": "LOC-MAP",
  "ga metro an phu": "LOC-MAP",
  "metro an phu": "LOC-MAP",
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
  // 3 Mock Thu Duc inbound routes
  "LOC-VGP>LOC-MST>LOC-FPTU",
  "LOC-KTXA>LOC-MST>LOC-MKCNC>LOC-FPTU",
  "LOC-NTTD>LOC-MKCNC>LOC-FPTU",
  // 4 F-BUS direct 2-stop pairs (also serves FB-01E-IN & LEGACY)
  "LOC-KTXA>LOC-FPTU",
  "LOC-KTXB>LOC-FPTU",
  "LOC-VGP>LOC-FPTU",
  "LOC-NTTD>LOC-FPTU",
  // 3 Mock Thu Duc outbound reverse routes (Route Planner reverse lookup)
  "LOC-FPTU>LOC-MST>LOC-VGP",
  "LOC-FPTU>LOC-MKCNC>LOC-MST>LOC-KTXA",
  "LOC-FPTU>LOC-MKCNC>LOC-NTTD",
  // 19 F-BUS Live routes (FB-01..FB-09 IN/OUT + FB-01E-OUT)
  "LOC-KTXB>LOC-KTXA>LOC-MDHQG>LOC-FPTU",
  "LOC-FPTU>LOC-MDHQG>LOC-KTXA>LOC-KTXB",
  "LOC-FPTU>LOC-KTXA",
  "LOC-VGP>LOC-CTNP>LOC-FPTU",
  "LOC-FPTU>LOC-CTNP>LOC-VGP",
  "LOC-VCTD>LOC-NTTD>LOC-LVV>LOC-MKCNC>LOC-FPTU",
  "LOC-FPTU>LOC-MKCNC>LOC-LVV>LOC-NTTD>LOC-VCTD",
  "LOC-VCTD>LOC-NTTD>LOC-LVV>LOC-FPTU",
  "LOC-FPTU>LOC-LVV>LOC-NTTD>LOC-VCTD",
  "LOC-MKCNC>LOC-FPTU",
  "LOC-FPTU>LOC-MKCNC",
  "LOC-CV239>LOC-HX>LOC-GIGA>LOC-NTTD>LOC-FPTU",
  "LOC-FPTU>LOC-NTTD>LOC-GIGA>LOC-HX>LOC-CV239",
  "LOC-VIVO>LOC-LOTTE7>LOC-CPM>LOC-MK>LOC-FPTU",
  "LOC-FPTU>LOC-MK>LOC-CPM>LOC-LOTTE7>LOC-VIVO",
  "LOC-N5CC>LOC-EMARTGV>LOC-BXMD>LOC-GIGA>LOC-FPTU",
  "LOC-FPTU>LOC-GIGA>LOC-BXMD>LOC-EMARTGV>LOC-N5CC",
  "LOC-CDA>LOC-GODIAN>LOC-KTXB>LOC-FPTU",
  "LOC-FPTU>LOC-KTXB>LOC-GODIAN>LOC-CDA",
  "LOC-VCMTD>LOC-ESTELLA>LOC-MAP>LOC-FPTU",
  "LOC-FPTU>LOC-MAP>LOC-ESTELLA>LOC-VCMTD",
] as const;

function buildMockStops(stopIds: readonly string[]): TripStop[] {
  const routeKey = stopIds.join(">");
  const cached = PREBAKED_CACHE[routeKey];
  if (!cached || cached.stopDistancesKm.length !== stopIds.length) {
    throw new Error(`Missing pre-baked OSRM cache entry for route ${routeKey}`);
  }

  return stopIds.map((locationId, index) => {
    const stop = ALL_CANONICAL_STOPS_BY_ID[locationId];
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

// Outbound Thu Duc mock routes for reverse Route Planner lookups (FPTU -> pickup points)
export const MOCK_OUTBOUND_ROUTES: readonly ActiveTrip[] = [
  {
    tripId: "mock-trip-td-01-out",
    routeCode: "TD-01-OUT",
    routeName: "FPTU – Suối Tiên – Vinhomes Grand Park",
    vehicleCode: "01",
    avgSpeedKmh: 40.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 95.0,
    departureTime: "2026-12-03T10:00:00.000Z",
    stops: buildMockStops(["LOC-FPTU", "LOC-MST", "LOC-VGP"]),
  },
  {
    tripId: "mock-trip-td-02-out",
    routeCode: "TD-02-OUT",
    routeName: "FPTU – Metro Khu CNC – Metro Suối Tiên – KTX Khu A",
    vehicleCode: "02",
    avgSpeedKmh: 38.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 86.0,
    departureTime: "2026-12-03T10:00:00.000Z",
    stops: buildMockStops(["LOC-FPTU", "LOC-MKCNC", "LOC-MST", "LOC-KTXA"]),
  },
  {
    tripId: "mock-trip-td-03-out",
    routeCode: "TD-03-OUT",
    routeName: "FPTU – Metro Khu CNC – Ngã tư Thủ Đức",
    vehicleCode: "03",
    avgSpeedKmh: 42.0,
    fuelCostPerKm: 0.8,
    fuelLevelPct: 78.0,
    departureTime: "2026-12-03T10:00:00.000Z",
    stops: buildMockStops(["LOC-FPTU", "LOC-MKCNC", "LOC-NTTD"]),
  },
];
