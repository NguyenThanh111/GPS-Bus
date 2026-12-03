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
  "poi",
  "mountain_peak",
]);

// Substrings (case-insensitive) on upstream tiles that must ALWAYS be suppressed so our
// authoritative Vietnamese overlay renders cleanly without duplicates or disputed names.
export const SUPPRESSED_UPSTREAM_SUBSTRINGS: readonly string[] = [
  "south china sea",
  "east vietnam sea",
  "west philippine sea",
  "nanhai",
  "nan hai",
  "biển đông",
  "gulf of tonkin",
  "beibu gulf",
  "vịnh bắc bộ",
  "paracel",
  "xisha",
  "sansha",
  "yongxing",
  "woody island",
  "hoàng sa",
  "spratly",
  "nansha",
  "kalayaan",
  "trường sa",
  "zhongsha",
  "dongsha",
  "pratas",
  "scarborough",
  "macclesfield",
  "hainan",
];

// Exact case-insensitive translations for Chinese & regional names into Vietnamese
export const VIETNAM_MAP_LABEL_OVERRIDES: Readonly<Record<string, string>> = {
  "gulf of thailand": "Vịnh Thái Lan",
  "siam gulf": "Vịnh Thái Lan",
  "haikou": "Hải Khẩu",
  "haikou shi": "Hải Khẩu",
  "sanya": "Tam Á",
  "sanya shi": "Tam Á",
  "danzhou": "Đam Châu",
  "qionghai": "Quỳnh Hải",
  "wenchang": "Văn Xương",
  "wanning": "Vạn Ninh",
  "dongfang": "Đông Phương",
  "guangzhou": "Quảng Châu",
  "shenzhen": "Thâm Quyến",
  "nanning": "Nam Ninh",
  "beihai": "Bắc Hải",
  "zhanjiang": "Trạm Giang",
  "fangchenggang": "Phòng Thành Cảng",
  "qinzhou": "Khâm Châu",
  "maoming": "Mậu Danh",
  "yangjiang": "Dương Giang",
  "zhuhai": "Châu Hải",
  "foshan": "Phật Sơn",
  "dongguan": "Đông Quản",
  "shantou": "Sán Đầu",
  "guangdong": "Quảng Đông",
  "guangdong province": "Quảng Đông",
  "guangxi": "Quảng Tây",
  "guangxi zhuang autonomous region": "Quảng Tây",
  "yunnan": "Vân Nam",
  "kunming": "Côn Minh",
  "fujian": "Phúc Kiến",
  "xiamen": "Hạ Môn",
  "fuzhou": "Phúc Châu",
  "hong kong": "Hồng Kông",
  "macau": "Ma Cao",
  "macao": "Ma Cao",
  "taiwan": "Đài Loan",
  "taipei": "Đài Bắc",
  "kaohsiung": "Cao Hùng",
  "china": "Trung Quốc",
  "people's republic of china": "Trung Quốc",
  "vietnam": "Việt Nam",
  "viet nam": "Việt Nam",
  "cambodia": "Campuchia",
  "laos": "Lào",
  "thailand": "Thái Lan",
  "myanmar": "Myanmar",
  "philippines": "Philippines",
  "malaysia": "Malaysia",
  "indonesia": "Indonesia",
  "singapore": "Singapore",
  "brunei": "Brunei",
  // Hanzi raw-name exact matches (when upstream tile omits name_en / name:latin)
  "海口": "Hải Khẩu",
  "海口市": "Hải Khẩu",
  "三亚": "Tam Á",
  "三亚市": "Tam Á",
  "儋州": "Đam Châu",
  "琼海": "Quỳnh Hải",
  "文昌": "Văn Xương",
  "万宁": "Vạn Ninh",
  "东方": "Đông Phương",
  "广州": "Quảng Châu",
  "广州市": "Quảng Châu",
  "深圳": "Thâm Quyến",
  "深圳市": "Thâm Quyến",
  "南宁": "Nam Ninh",
  "南宁市": "Nam Ninh",
  "北海": "Bắc Hải",
  "湛江": "Trạm Giang",
  "广东": "Quảng Đông",
  "广东省": "Quảng Đông",
  "广西": "Quảng Tây",
  "云南": "Vân Nam",
  "昆明": "Côn Minh",
  "福建": "Phúc Kiến",
  "香港": "Hồng Kông",
  "澳门": "Ma Cao",
  "澳門": "Ma Cao",
  "台湾": "Đài Loan",
  "台灣": "Đài Loan",
  "台北": "Đài Bắc",
  "中国": "Trung Quốc",
  "中國": "Trung Quốc",
  "南海": "",
  "南中国海": "",
  "南中國海": "",
  "北部湾": "",
  "海南": "",
  "海南岛": "",
  "海南省": "",
  "西沙群岛": "",
  "西沙群島": "",
  "南沙群岛": "",
  "南沙群島": "",
  "中沙群岛": "",
  "三沙": "",
  "三沙市": "",
  "永兴岛": "",
  "永興島": "",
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

// CJK Radicals & Unified Ideographs start at U+2E80; all Latin & Vietnamese diacritics end at U+1EFF.
// Any string starting >= "\u2E80" is non-Latin CJK and is rejected cleanly.
const CJK_UNICODE_FLOOR = "\u2E80";

function isNonEmptyLatinProperty(prop: string): unknown[] {
  return [
    "all",
    ["has", prop],
    ["!=", ["to-string", ["get", prop]], ""],
    ["<", ["to-string", ["get", prop]], CJK_UNICODE_FLOOR],
  ];
}

/**
 * Builds a MapLibre text-field expression that:
 * 1. Suppresses disputed/duplicate labels by substring (`South China Sea`, `Paracel`, `Spratly`, `Xisha`, `Nansha`, `Sansha`, `Hainan`, etc.).
 * 2. Translates Chinese & regional names to Vietnamese.
 * 3. Prefers `name:vi`, then Latin/English (`name:latin`, `name_en`, `name_int`), and strictly strips ALL CJK/Chinese characters (>= U+2E80 or `name:nonlatin`).
 */
export function buildVietnameseTextFieldExpression(): maplibregl.ExpressionSpecification {
  const combinedLower: unknown[] = [
    "downcase",
    [
      "concat",
      ["to-string", ["coalesce", ["get", "name_en"], ""]],
      "|",
      ["to-string", ["coalesce", ["get", "name:latin"], ""]],
      "|",
      ["to-string", ["coalesce", ["get", "name_int"], ""]],
      "|",
      ["to-string", ["coalesce", ["get", "name"], ""]],
    ],
  ];

  const suppressedChecks: unknown[] = ["any"];
  for (const sub of SUPPRESSED_UPSTREAM_SUBSTRINGS) {
    suppressedChecks.push(["in", sub, combinedLower]);
  }

  const deduped = new Map<string, string>();
  for (const [key, value] of Object.entries(VIETNAM_MAP_LABEL_OVERRIDES)) {
    deduped.set(key.toLowerCase(), value);
  }

  const matchEnglishOrLatin: unknown[] = [
    "match",
    [
      "downcase",
      [
        "to-string",
        [
          "coalesce",
          ["get", "name_en"],
          ["get", "name:latin"],
          ["get", "name_int"],
          "",
        ],
      ],
    ],
  ];
  const matchRawName: unknown[] = [
    "match",
    ["downcase", ["to-string", ["coalesce", ["get", "name"], ""]]],
  ];

  for (const [lowerKey, value] of deduped.entries()) {
    matchEnglishOrLatin.push(lowerKey, value);
    matchRawName.push(lowerKey, value);
  }

  const fallbackVietnameseAndLatinOnly: unknown[] = [
    "case",
    isNonEmptyLatinProperty("name:vi"),
    ["to-string", ["get", "name:vi"]],
    isNonEmptyLatinProperty("name:latin"),
    ["to-string", ["get", "name:latin"]],
    isNonEmptyLatinProperty("name_en"),
    ["to-string", ["get", "name_en"]],
    isNonEmptyLatinProperty("name_int"),
    ["to-string", ["get", "name_int"]],
    ["all", ["!", ["has", "name:nonlatin"]], isNonEmptyLatinProperty("name")],
    ["to-string", ["get", "name"]],
    "",
  ];

  matchRawName.push(fallbackVietnameseAndLatinOnly);
  matchEnglishOrLatin.push(matchRawName);

  return [
    "case",
    suppressedChecks,
    "",
    matchEnglishOrLatin,
  ] as unknown as maplibregl.ExpressionSpecification;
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
 * Localizes all OpenFreeMap base symbol layers to Vietnamese/Latin only (0 Chinese Hanzi,
 * 0 "South China Sea" / Xisha / Nansha / Sansha) and overlays dark-ink labels matching the map
 * palette for Biển Đông, Vịnh Bắc Bộ, Đảo Hải Nam, Quần đảo Hoàng Sa (Việt Nam), and Quần đảo Trường Sa (Việt Nam).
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

    // Skip road highway ref shields
    const serialized = JSON.stringify(currentTextField);
    if (serialized.includes('"ref"') && !serialized.includes('"name')) continue;

    try {
      map.setLayoutProperty(layer.id, "text-field", localizedTextField);
    } catch {
      // Ignore immutable layers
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

  // Match the exact neutral dark-ink typography of the base map (Navy #0f172a in Light, Snow #f1f5f9 in Dark Radar)
  const isDark = theme === "dark";
  const primaryLabelColor = isDark ? "#f1f5f9" : "#0f172a";
  const secondaryLabelColor = isDark ? "#cbd5e1" : "#1e293b";
  const haloColor = isDark ? "#0b1120" : "#ffffff";
  const dotColor = isDark ? "#e2e8f0" : "#0f172a";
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
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 12, 6, 15, 9, 17],
          "text-letter-spacing": 0.16,
          "text-allow-overlap": true,
        },
        paint: {
          "text-color": secondaryLabelColor,
          "text-halo-color": haloColor,
          "text-halo-width": 1.8,
          "text-opacity": 0.85,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(VN_SOVEREIGNTY_SEA_LAYER_ID, "text-color", secondaryLabelColor);
    map.setPaintProperty(VN_SOVEREIGNTY_SEA_LAYER_ID, "text-halo-color", haloColor);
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
          "text-color": primaryLabelColor,
          "text-halo-color": haloColor,
          "text-halo-width": 1.8,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(VN_SOVEREIGNTY_ISLAND_LAYER_ID, "text-color", primaryLabelColor);
    map.setPaintProperty(VN_SOVEREIGNTY_ISLAND_LAYER_ID, "text-halo-color", haloColor);
  }

  // 3. Subtle dark-ink archipelago marker dots (Hoàng Sa & Trường Sa)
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
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3, 7, 4.5],
          "circle-color": dotColor,
          "circle-stroke-width": 1.5,
          "circle-stroke-color": haloColor,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID, "circle-color", dotColor);
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_DOT_LAYER_ID,
      "circle-stroke-color",
      haloColor,
    );
  }

  // 4. Sovereign archipelago labels matching map dark ink: Quần đảo Hoàng Sa (Việt Nam) & Quần đảo Trường Sa (Việt Nam)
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
          "text-size": ["interpolate", ["linear"], ["zoom"], 3, 11, 6, 12.5, 9, 13.5],
          "text-offset": [0, 1.05],
          "text-anchor": "top",
          "text-justify": "center",
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: {
          "text-color": primaryLabelColor,
          "text-halo-color": haloColor,
          "text-halo-width": 2,
        },
      },
      beforeId,
    );
  } else {
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID,
      "text-color",
      primaryLabelColor,
    );
    map.setPaintProperty(
      VN_SOVEREIGNTY_ARCHIPELAGO_LABEL_LAYER_ID,
      "text-halo-color",
      haloColor,
    );
  }
}
