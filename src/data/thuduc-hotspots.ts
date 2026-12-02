import { circle } from "@turf/turf";
import type { Feature, FeatureCollection, Polygon } from "geojson";
import type { TrafficHotspot } from "@/types/telemetry";

export const HOTSPOT_POLYGON_STEPS = 64;

export const THUDUC_HOTSPOTS: readonly TrafficHotspot[] = [
  {
    id: "HS-NTTD",
    name: "Nút giao Ngã tư Thủ Đức",
    lat: 10.8495,
    lng: 106.7717,
    radiusMeters: 650,
    congestedSpeedKmh: 7.5,
  },
  {
    id: "HS-XLHN-ST",
    name: "Cửa ngõ Xa lộ Hà Nội – Suối Tiên / Khu CNC",
    lat: 10.862,
    lng: 106.798,
    radiusMeters: 700,
    congestedSpeedKmh: 8.0,
  },
  {
    id: "HS-VGP-NX",
    name: "Đường Nguyễn Xiển – Cửa ngõ Vinhomes Grand Park",
    lat: 10.8435,
    lng: 106.8315,
    radiusMeters: 600,
    congestedSpeedKmh: 8.5,
  },
] as const;

export interface HotspotFeatureProperties {
  id: string;
  name: string;
  radiusMeters: number;
  congestedSpeedKmh: number;
}

export function createHotspotPolygon(
  hotspot: TrafficHotspot,
): Feature<Polygon, HotspotFeatureProperties> {
  return circle([hotspot.lng, hotspot.lat], hotspot.radiusMeters, {
    steps: HOTSPOT_POLYGON_STEPS,
    units: "meters",
    properties: {
      id: hotspot.id,
      name: hotspot.name,
      radiusMeters: hotspot.radiusMeters,
      congestedSpeedKmh: hotspot.congestedSpeedKmh,
    },
  });
}

export function createHotspotsFeatureCollection(
  hotspots: readonly TrafficHotspot[] = THUDUC_HOTSPOTS,
): FeatureCollection<Polygon, HotspotFeatureProperties> {
  return {
    type: "FeatureCollection",
    features: hotspots.map(createHotspotPolygon),
  };
}
