import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = resolve(process.cwd(), "src");
const ALLOWED_EXTENSIONS = new Set([".ts", ".tsx", ".css"]);

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (entry.isFile() && ALLOWED_EXTENSIONS.has(extname(entry.name))) {
      // Exclude this guardrail test file itself so its regex descriptions don't self-match
      if (entry.name === "designGuardrails.test.ts") continue;
      results.push(fullPath);
    }
  }
  return results;
}

const SOURCE_FILES = collectSourceFiles(SRC_ROOT);

function findViolations(pattern: RegExp): string[] {
  const violations: string[] = [];
  for (const filePath of SOURCE_FILES) {
    const content = readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (pattern.test(lines[i])) {
        const rel = relative(process.cwd(), filePath).replace(/\\/g, "/");
        violations.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
      }
    }
  }
  return violations;
}

describe("DESIGN.md Guardrails across src/**/*.{ts,tsx,css}", () => {
  it("scans a non-empty set of application source files", () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(20);
  });

  it("contains 0 Unicode emojis", () => {
    const emojiPattern = /\p{Extended_Pictographic}/u;
    const violations = findViolations(emojiPattern);
    expect(violations).toEqual([]);
  });

  it("contains 0 Inter font imports or references", () => {
    const interFontPattern = /\bInter\b/;
    const violations = findViolations(interFontPattern);
    expect(violations).toEqual([]);
  });

  it("contains 0 pure black (#000000, bg-black, text-black) tokens", () => {
    const pureBlackPattern = /#000000\b|\bbg-black\b|\btext-black\b/i;
    const violations = findViolations(pureBlackPattern);
    expect(violations).toEqual([]);
  });

  it("contains 0 h-screen / min-h-screen utilities (must use 100dvh)", () => {
    const hScreenPattern = /\b(?:min-)?h-screen\b/;
    const violations = findViolations(hScreenPattern);
    expect(violations).toEqual([]);
  });

  it('declares "text-font": ["Noto Sans Bold"] on every MapLibre "text-field" layer', () => {
    let totalTextFieldLayers = 0;
    const missingFontViolations: string[] = [];

    for (const filePath of SOURCE_FILES) {
      const content = readFileSync(filePath, "utf8");
      const rel = relative(process.cwd(), filePath).replace(/\\/g, "/");
      const textFieldRegex = /"text-field"\s*:/g;

      let match: RegExpExecArray | null;
      while ((match = textFieldRegex.exec(content)) !== null) {
        totalTextFieldLayers += 1;
        // Inspect the surrounding MapLibre layout block (up to the closing brace of layout)
        const startIdx = Math.max(0, match.index - 200);
        const endIdx = Math.min(content.length, match.index + 320);
        const snippet = content.slice(startIdx, endIdx);

        const hasNotoSansBold = /"text-font"\s*:\s*\[\s*"Noto Sans Bold"\s*\]/.test(snippet);
        if (!hasNotoSansBold) {
          const lineNumber = content.slice(0, match.index).split(/\r?\n/).length;
          missingFontViolations.push(`${rel}:${lineNumber}`);
        }
      }
    }

    // Ensure at least the StopLayer & HotspotLayer text-field layers were discovered
    expect(totalTextFieldLayers).toBeGreaterThanOrEqual(3);
    expect(missingFontViolations).toEqual([]);
  });
});
