import { describe, expect, test } from "vitest";
import { readableOn } from "./design/contrast";
import { hexToRgb, INK, textOn, WHITE } from "./pdfColour";
import { SITE_LABEL, SITE_URL } from "./generateTeamSheetPdf";
import { SITE_URL as MARKETING_SITE_URL } from "./marketing/content";

// AUDIT 2026-12 F-08: one colour helper for every PDF, built on the same WCAG
// contrast the app's TeamChip uses, so a team colour gets the same text colour
// on every sheet and on screen.
describe("pdfColour", () => {
  test("hexToRgb reads #rrggbb and #rgb, and falls back to blue", () => {
    expect(hexToRgb("#ff8000")).toEqual([255, 128, 0]);
    expect(hexToRgb("ff8000")).toEqual([255, 128, 0]);
    expect(hexToRgb("#f80")).toEqual([255, 136, 0]);
    expect(hexToRgb("not a colour")).toEqual([59, 130, 246]);
  });

  test("textOn picks what readableOn picks, for every team colour", () => {
    const colours = ["#000000", "#ffffff", "#a0a0a0", "#a3a3a3", "#1e3a8a", "#facc15", "#ef4444", "#22c55e", "#7c3aed", "#f97316"];
    for (const hex of colours) {
      const expected = readableOn(hex) === "#ffffff" ? WHITE : INK;
      expect(textOn(hexToRgb(hex)), hex).toEqual(expected);
    }
  });

  test("a mid grey the two old PDF helpers disagreed on gets dark text", () => {
    // #a0a0a0: luma 0.627, between the old 0.62 (team sheet) and 165/255 (captains) cut-offs.
    expect(textOn(hexToRgb("#a0a0a0"))).toEqual(INK);
  });
});

describe("site URL", () => {
  test("the team sheet footer links to the one site URL", () => {
    expect(SITE_URL).toBe(MARKETING_SITE_URL);
    expect(SITE_LABEL).toBe(new URL(MARKETING_SITE_URL).host);
  });
});
