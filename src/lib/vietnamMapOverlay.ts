import type { FeatureCollection, Point } from "geojson";
import type * as maplibregl from "maplibre-gl";
import type { MapTheme } from "@/components/map/MapCanvas";

export const VN_SOVEREIGNTY_SOURCE_ID = "gps-bus-vn-sovereignty-source";
export const VN_SOVEREIGNTY_SEA_LAYER_ID = "gps-bus-vn-sovereignty-sea";
export const VN_SOVEREIGNTY_ISLAND_LAYER_ID = "gps-bus-vn-sovereignty-island";
export const VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID = "gps-bus-vn-sovereignty-archipelago-dot";
export const VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID = "gps-bus-vn-sovereignty-archipelago-label";

export type SovereigntyFeatureKind = "sea" | "island" | "archipelago";

export interface SovereigntyLabelProperties {
  id: string;
  label: string;
  kind: SovereigntyFeatureKind;
}

const LOCALIZABLE_SOURCE_LAYERS = new Set([
  "water_name",
  "place",
  "waterway",
  "aerodrome_label",
  "transportation_name",
]);

// MapLibre match pairs: [matchValue, replacementVietnameseLabel]
// Empty string suppresses disputed/duplicate upstream labels replaced by our dedicated sovereignty layer.
export const VIETNAM_MAP_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  // Seas — suppress "South China Sea" / "南海" so our authoritative "BIỂN ĐÔNG" layer renders cleanly
  "South China Sea": "",
  "Biển Đông": "",
  "East Sea": "",
  "East Vietnam Sea": "",
  "West Philippine Sea": "",
  "Nanhai": "",
  "Nan Hai": "",
  "南海": "",
  "南中国海": "",
  "南中國海": "",
  "Gulf of Tonkin": "",
  "Beibu Gulf": "",
  "Vịnh Bắc Bộ": "",
  "北部湾": "",
  "Gulf of Thailand": "Vịnh Thái Lan",
  "Siam Gulf": "Vịnh Thái Lan",

  // Archipelagos — suppress upstream names (Paracel/Spratly/Xisha/Nansha/Sansha) replaced by our overlay
  "Paracel Islands": "",
  "Xisha Islands": "",
  "Xisha": "",
  "Xisha Qundao": "",
  "Sansha": "",
  "Sansha Shi": "",
  "Sansha City": "",
  "Yongxing": "",
  "Yongxing Island": "",
  "Woody Island": "",
  "Hoàng Sa": "",
  "Quần đảo Hoàng Sa": "",
  "西沙群岛": "",
  "西沙群島": "",
  "三沙": "",
  "三沙市": "",
  "永兴岛": "",
  "永興島": "",
  "Spratly Islands": "",
  "Nansha Islands": "",
  "Nansha": "",
  "Nansha Qundao": "",
  "Kalayaan": "",
  "Trường Sa": "",
  "Quần đảo Trường Sa": "",
  "南沙群岛": "",
  "南沙群島": "",
  "Zhongsha Islands": "",
  "中沙群岛": "",

  // Hainan Island — suppress upstream tile duplicate so our clean "Đảo Hải Nam" overlay renders once
  "Hainan": "",
  "Hainan Island": "",
  "Hainan Sheng": "",
  "Hainan Province": "",
  "海南": "",
  "海南岛": "",
  "海南省": "",
  "Haikou": "Hải Khẩu",
  "Haikou Shi": "Hải Khẩu",
  "海口": "Hải Khẩu",
  "海口市": "Hải Khẩu",
  "Sanya": "Tam Á",
  "Sanya Shi": "Tam Á",
  "三亚": "Tam Á",
  "三亚市": "Tam Á",
  "Danzhou": "Đam Châu",
  "儋州": "Đam Châu",
  "儋州市": "Đam Châu",
  "Qionghai": "Quỳnh Hải",
  "琼海": "Quỳnh Hải",
  "Wenchang": "Văn Xương",
  "文昌": "Văn Xương",
  "Wanning": "Vạn Ninh",
  "万宁": "Vạn Ninh",
  "Dongfang": "Đông Phương",
  "东方": "Đông Phương",
  "Guangzhou": "Quảng Châu",
  "广州": "Quảng Châu",
  "广州市": "Quảng Châu",
  "Shenzhen": "Thâm Quyến",
  "深圳": "Thâm Quyến",
  "深圳市": "Thâm Quyến",
  "Nanning": "Nam Ninh",
  "南宁": "Nam Ninh",
  "南宁市": "Nam Ninh",
  "Beihai": "Bắc Hải",
  "北海": "Bắc Hải",
  "Zhanjiang": "Trạm Giang",
  "湛江": "Trạm Giang",
  "Guangdong": "Quảng Đông",
  "Guangdong Province": "Quảng Đông",
  "广东": "Quảng Đông",
  "广东省": "Quảng Đông",
  "Guangxi": "Quảng Tây",
  "Guangxi Zhuang Autonomous Region": "Quảng Tây",
  "广西": "Quảng Tây",
  "广西壮族自治区": "Quảng Tây",
  "Yunnan": "Vân Nam",
  "云南": "Vân Nam",
  "云南省": "Vân Nam",
  "Kunming": "Côn Minh",
  "昆明": "Côn Minh",
  "Fujian": "Phúc Kiến",
  "福建": "Phúc Kiến",
  "Hong Kong": "Hồng Kông",
  "香港": "Hồng Kông",
  "Macau": "Ma Cao",
  "Macao": "Ma Cao",
  "澳门": "Ma Cao",
  "澳門": "Ma Cao",
  "Taiwan": "Đài Loan",
  "台湾": "Đài Loan",
  "台灣": "Đài Loan",
  "Taipei": "Đài Bắc",
  "台北": "Đài Bắc",
  "China": "Trung Quốc",
  "People's Republic of China": "Trung Quốc",
  "中国": "Trung Quốc",
  "中國": "Trung Quốc",
  "Vietnam": "Việt Nam",
  "Viet Nam": "Việt Nam",
  "Cambodia": "Campuchia",
  "Laos": "Lào",
  "Thailand": "Thái Lan",
};

export const VN_SOVEREIGNTY_FEATURES: FeatureCollection<Point, SovereigntyLabelProperties> = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [112.0, 16.5] },
      properties: {
        id: "hoang-sa",
        label: "Quần đảo Hoàng Sa\n(Việt Nam)",
        kind: "archipelago",
      },
    },
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [114.2, 10.0] },
      properties: {
        id: "truong-sa",
        label: "Quần đảo Trường Sa\n(Việt Nam)",
        kind: "archipelago",
      },
    },
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [113.2, 13.4] },
      properties: {
        id: "bien-dong",
        label: "BIỂN ĐÔNG",
        kind: "sea",
      },
    },
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [107.6, 19.6] },
      properties: {
        id: "vinh-bac-bo",
        label: "VỊNH BẮC BỘ",
        kind: "sea",
      },
    },
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [109.75, 19.2] },
      properties: {
        id: "dao-hai-nam",
        label: "Đảo Hải Nam",
        kind: "island",
      },
    },
  ],
};

// Build a MapLibre expression that prefers Vietnamese overrides (case-insensitive), then name:vi,
// then Latin/English, and never appends Chinese Hanzi (name:nonlatin).
export function buildVietnameseTextFieldExpression(): maplibregl.ExpressionSpecification {
  const deduped = new Map<string, string>();
  for (const [key, value] of Object.entries(VIETNAM_MAP_LABEL_OVERRIDES)) {
    deduped.set(key.toLowerCase(), value);
  }

  const matchOnEnglishOrLatin: unknown[] = [
    "match",
    ["downcase", ["coalesce", ["get", "name_en"], ["get", "name:latin"], ["get", "name"], ""]],
  ];
  const matchOnRawName: unknown[] = [
    "match",
    ["downcase", ["coalesce", ["get", "name"], ""]],
  ];

  for (const [lowerKey, value] of deduped.entries()) {
    matchOnEnglishOrLatin.push(lowerKey, value);
    matchOnRawName.push(lowerKey, value);
  }

  const fallbackVietnameseFirst = [
    "coalesce",
    ["get", "name:vi"],
    ["get", "name:latin"],
    ["get", "name_en"],
    ["get", "name"],
    "",
  ];

  // Check raw `name` (catches Hanzi-only tiles) before falling back to name:vi / Latin
  matchOnRawName.push(fallbackVietnameseFirst);
  matchOnEnglishOrLatin.push(matchOnRawName);

  return matchOnEnglishOrLatin as maplibregl.ExpressionSpecification;
}

const TRANSIT_ANCHOR_LAYER_IDS = [
  "gps-bus-routes-secondary",
  "gps-bus-routes-active-casing",
  "gps-bus-routes-active-core",
  "gps-bus-stops-campus-halo",
  "gps-bus-stops-circle",
] as const;

function findTransitBeforeId(map: maplibregl.Map): string | undefined {
  for (const id of TRANSIT_ANCHOR_LAYER_IDS) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

/**
 * Localizes OpenFreeMap base symbol layers to Vietnamese (removing Hanzi nonlatin suffixes
 * and disputed "South China Sea" / Xisha / Nansha / Sansha labels) and mounts an authoritative
 * overlay for Biển Đông, Quần đảo Hoàng Sa (Việt Nam), Quần đảo Trường Sa (Việt Nam), and Đảo Hải Nam.
 */
export function applyVietnamSovereigntyOverlay(
  map: maplibregl.Map,
  theme: MapTheme,
): void {
  const style = map.getStyle();
  if (!style?.layers) return;

  const localizedTextField = buildVietnameseTextFieldExpression();

  for (const layer of style.layers) {
    if (layer.type !== "symbol") continue;
    if (layer.id.startsWith("gps-bus-")) continue;

    const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
    if (!sourceLayer || !LOCALIZABLE_SOURCE_LAYERS.has(sourceLayer)) continue;

    const currentTextField = map.getLayoutProperty(layer.id, "text-field");
    if (!currentTextField) continue;

    // Skip road highway shields (ref numbers)
    const serialized = JSON.stringify(currentTextField);
    if (serialized.includes('"ref"') && !serialized.includes('"name')) continue;

    try {
      map.setLayoutProperty(layer.id, "text-field", localizedTextField);
    } catch {
      // Ignore layers whose style definition cannot be rewritten dynamically
    }
  }

  const existingSource = map.getSource(VN_SOVEREIGNTY_SOURCE_ID) as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existingSource) {
    existingSource.setData(VN_SOVEREIGNTY_FEATURES);
  } else {
    map.addSource(VN_SOVEREIGNTY_SOURCE_ID, {
      type: "geojson",
      data: VN_SOVEREIGNTY_FEATURES,
    });
  }

  const isDark = theme === "dark";
  const seaTextColor = isDark ? "#7dd3fc" : "#1d4ed8";
  const seaHaloColor = isDark ? "#0b1120" : "#f8fafc";
  const archipelagoTextColor = isDark ? "#fed7aa" : "#9a3412";
  const archipelagoHaloColor = isDark ? "#0b1120" : "#ffffff";
  const islandTextColor = isDark ? "#e2e8f0" : "#334155";
  const islandHaloColor = isDark ? "#0b1120" : "#ffffff";
  const beforeId = findTransitBeforeId(map);

  // 1. Authoritative sea labels (BIỂN ĐÔNG, VỊNH BẮC BỘ)
  if (!map.getLayer(VN_SOVEREIGNTY_SEA_LAYER_ID)) {
    map.addLayer(
      {
        id: VN_SOVEREIGNTY_SEA_LAYER_ID,
        type: "symbol",
        source: VN_SOVEREIGNTY_SOURCE_ID,
        filter: ["==", ["get", "kind"], "sea"],
        minzoom: 2,
        maxzoom: 9.5,
        layout: {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 12, 6, 16, 9, 18],
          "text-letter-spacing": 0.18,
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": seaTextColor,
          "text-halo-color": seaHaloColor,
          "text-halo-width": 2,
          "text-opacity": 0.9,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(VN_SOVEREIGNTY_SEA_LAYER_ID, "text-color", seaTextColor);
    map.setPaintProperty(VN_SOVEREIGNTY_SEA_LAYER_ID, "text-halo-color", seaHaloColor);
  }

  // 2. Vietnamese island label (Đảo Hải Nam)
  if (!map.getLayer(VN_SOVEREIGNTY_ISLAND_LAYER_ID)) {
    map.addLayer(
      {
        id: VN_SOVEREIGNTY_ISLAND_LAYER_ID,
        type: "symbol",
        source: VN_SOVEREIGNTY_SOURCE_ID,
        filter: ["==", ["get", "kind"], "island"],
        minzoom: 3,
        maxzoom: 10,
        layout: {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 7, 13],
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": islandTextColor,
          "text-halo-color": islandHaloColor,
          "text-halo-width": 2,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(VN_SOVEREIGNTY_ISLAND_LAYER_ID, "text-color", islandTextColor);
    map.setPaintProperty(VN_SOVEREIGNTY_ISLAND_LAYER_ID, "text-halo-color", islandHaloColor);
  }

  // 3. Sovereign archipelago marker dots (Hoàng Sa & Trường Sa)
  if (!map.getLayer(VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID)) {
    map.addLayer(
      {
        id: VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID,
        type: "circle",
        source: VN_SOVEREIGNTY_SOURCE_ID,
        filter: ["==", ["get", "kind"], "archipelago"],
        minzoom: 2,
        maxzoom: 12,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3.5, 7, 5.5],
          "circle-color": "#f37021",
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#0b1120" : "#ffffff",
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID,
      "circle-stroke-color",
      isDark ? "#0b1120" : "#ffffff",
    );
  }

  // 4. Sovereign archipelago labels: Quần đảo Hoàng Sa (Việt Nam) & Quần đảo Trường Sa (Việt Nam)
  if (!map.getLayer(VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID)) {
    map.addLayer(
      {
        id: VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID,
        type: "symbol",
        source: VN_SOVEREIGNTY_SOURCE_ID,
        filter: ["==", ["get", "kind"], "archipelago"],
        minzoom: 2,
        maxzoom: 12,
        layout: {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 11, 6, 13, 9, 14],
          "text-offset": [0, 1.15],
          "text-anchor": "top",
          "text-justify": "center",
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": archipelagoTextColor,
          "text-halo-color": archipelagoHaloColor,
          "text-halo-width": 2.2,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID,
      "text-color",
      archipelagoTextColor,
    );
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID,
      "text-halo-color",
      archipelagoHaloColor,
    );
  }
}
