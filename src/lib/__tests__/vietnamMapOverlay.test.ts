import { describe, expect, it } from "vitest";
import {
  buildVietnameseTextFieldExpression,
  VIETNAM_MAP_LABEL_OVERRIDES,
  VN_SOVEREIGNTY_FEATURES,
} from "@/lib/vietnamMapOverlay";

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

  it("suppresses South China Sea / Xisha / Nansha / Sansha and translates Hainan & Chinese regional names to Vietnamese", () => {
    expect(VIETNAM_MAP_LABEL_OVERRIDES["South China Sea"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["南海"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Paracel Islands"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Spratly Islands"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Sansha"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["三沙市"]).toBe("");

    expect(VIETNAM_MAP_LABEL_OVERRIDES["Hainan"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["海南"]).toBe("");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Haikou"]).toBe("Hải Khẩu");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Sanya"]).toBe("Tam Á");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Guangzhou"]).toBe("Quảng Châu");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["China"]).toBe("Trung Quốc");
    expect(VIETNAM_MAP_LABEL_OVERRIDES["Vietnam"]).toBe("Việt Nam");
  });

  it("builds a case-insensitive MapLibre text-field expression prioritizing name:vi and never concatenating name:nonlatin", () => {
    const expr = buildVietnameseTextFieldExpression();
    const serialized = JSON.stringify(expr);
    expect(serialized).toContain('"downcase"');
    expect(serialized).toContain('"south china sea"');
    expect(serialized).toContain('"name:vi"');
    expect(serialized).not.toContain('"name:nonlatin"');
    expect(serialized).toContain("Hải Khẩu");
  });
});
