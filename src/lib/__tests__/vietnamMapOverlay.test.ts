import { expression as maplibreExpression } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import {
  buildVietnameseTextFieldExpression,
  SUPPRESSED_UPSTREAM_SUBSTRINGS,
  VIETNAM_MAP_LABEL_OVERRIDES,
  VN_SOVEREIGNTY_FEATURES,
} from "@/lib/vietnamMapOverlay";

function evaluateTextField(properties: Record<string, unknown>): string {
  const expr = buildVietnameseTextFieldExpression();
  const compiled = maplibreExpression.createExpression(expr, {
    type: "formatted",
  });
  if (compiled.result === "error") {
    throw new Error(
      `MapLibre expression compile error: ${compiled.value.map((e) => `${e.key}: ${e.message}`).join("; ")}`,
    );
  }
  const out = compiled.value.evaluate(
    { zoom: 6 },
    { type: 1, geometry: [], properties },
  );
  if (typeof out === "string") return out;
  if (out && typeof out === "object" && "toString" in out) {
    return String(out.toString());
  }
  return "";
}

describe("vietnamMapOverlay", () => {
  it("provides authoritative sovereignty features for Hoàng Sa, Trường Sa, Biển Đông, and Đảo Hải Nam", () => {
    const byId = Object.fromEntries(
      VN_SOVEREIGNTY_FEATURES.features.map((f) => [f.properties.id, f]),
    );

    expect(byId["hoang-sa"]?.properties.label).toBe("Quần đảo Hoàng Sa\n(Việt Nam)");
    expect(byId["truong-sa"]?.properties.label).toBe("Quần đảo Trường Sa\n(Việt Nam)");
    expect(byId["bien-dong"]?.properties.label).toBe("BIỂN ĐÔNG");
    expect(byId["dao-hai-nam"]?.properties.label).toBe("Đảo Hải Nam");
    expect(byId["vinh-bac-bo"]?.properties.label).toBe("VỊNH BẮC BỘ");
  });

  it("compiles cleanly in MapLibre style-spec and strips ALL Chinese Hanzi & disputed sea/island labels", () => {
    expect(SUPPRESSED_UPSTREAM_SUBSTRINGS).toContain("south china sea");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["haikou"]).toBe("Hải Khẩu");

    // Disputed seas & archipelagos suppressed completely
    expect(
      evaluateTextField({
        name: "南海",
        "name:latin": "South China Sea",
        "name:nonlatin": "南海",
        name_en: "South China Sea",
      }),
    ).toBe("");
    expect(evaluateTextField({ name: "南海", "name:nonlatin": "南海" })).toBe("");
    expect(
      evaluateTextField({
        name: "三沙市",
        "name:latin": "Sansha",
        "name:nonlatin": "三沙市",
        name_en: "Sansha",
      }),
    ).toBe("");
    expect(
      evaluateTextField({
        name: "海南省",
        "name:latin": "Hainan",
        "name:nonlatin": "海南省",
        name_en: "Hainan",
      }),
    ).toBe("");

    // Chinese regional cities translated cleanly to Vietnamese (even when name_en is absent)
    expect(
      evaluateTextField({
        name: "海口市",
        "name:latin": "Haikou",
        "name:nonlatin": "海口市",
      }),
    ).toBe("Hải Khẩu");
    expect(
      evaluateTextField({
        name: "三亚市",
        "name:latin": "Sanya",
        "name:nonlatin": "三亚市",
        name_en: "Sanya",
      }),
    ).toBe("Tam Á");

    // Unlisted Chinese Hanzi towns/reefs MUST become "" (0 Chinese characters!)
    expect(evaluateTextField({ name: "陵水黎族自治县", "name:nonlatin": "陵水黎族自治县" })).toBe("");
    expect(evaluateTextField({ name: "五指山市" })).toBe("");
    expect(evaluateTextField({ name: "永暑礁", "name:nonlatin": "永暑礁" })).toBe("");

    // Vietnamese & Latin names preserved 100% with full diacritics
    expect(
      evaluateTextField({
        name: "Đà Nẵng",
        "name:vi": "Đà Nẵng",
        "name:latin": "Da Nang",
      }),
    ).toBe("Đà Nẵng");
    expect(evaluateTextField({ name: "TP. Hồ Chí Minh" })).toBe("TP. Hồ Chí Minh");
    expect(evaluateTextField({ name: "Việt Nam", name_en: "Vietnam" })).toBe("Việt Nam");
  });
});
