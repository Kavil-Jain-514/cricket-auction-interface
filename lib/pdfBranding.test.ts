import { describe, expect, it } from "vitest";
import { fitContain, fitTitleLines, sponsorColumns, sponsorGridHeight, TITLE_TILE_SCALE, truncateToWidth } from "./pdfBranding";

const layout = { tileW: 30, tileH: 18, gap: 4 };

describe("fitContain", () => {
  it("fits a wide logo to the box width and centres it vertically", () => {
    expect(fitContain(400, 100, 40, 20)).toEqual({ w: 40, h: 10, dx: 0, dy: 5 });
  });

  it("fits a tall logo to the box height and centres it horizontally", () => {
    expect(fitContain(100, 200, 40, 20)).toEqual({ w: 10, h: 20, dx: 15, dy: 0 });
  });

  it("falls back to the box for an image with no size", () => {
    expect(fitContain(0, 0, 40, 20)).toEqual({ w: 40, h: 20, dx: 0, dy: 0 });
  });
});

describe("sponsor grid", () => {
  it("fits as many columns as the width allows, at least one", () => {
    expect(sponsorColumns(170, layout)).toBe(5); // 5*30 + 4*4 = 166
    expect(sponsorColumns(10, layout)).toBe(1);
  });

  const plain = (n: number) => Array.from({ length: n }, () => ({ title: false }));

  it("is empty with no sponsors and grows by row", () => {
    expect(sponsorGridHeight([], 170, layout)).toBe(0);
    const oneRow = sponsorGridHeight(plain(5), 170, layout);
    expect(sponsorGridHeight(plain(6), 170, layout)).toBeCloseTo(oneRow + 18 + 4.5 + 4);
  });

  it("a title sponsor gets its own labelled row of larger tiles above the rest", () => {
    const titleOnly = sponsorGridHeight([{ title: true }], 170, layout);
    // Label, a tile TITLE_TILE_SCALE times the size, and its caption.
    expect(titleOnly).toBeCloseTo(7 + 18 * TITLE_TILE_SCALE + 4.5);
    expect(sponsorGridHeight([{ title: true }, ...plain(5)], 170, layout)).toBeCloseTo(
      titleOnly + layout.gap + sponsorGridHeight(plain(5), 170, layout),
    );
  });
});

describe("fitTitleLines", () => {
  // 1 unit of width per character per point of font size, a stand-in for jsPDF.
  const measure = (text: string, size: number) => text.length * size;
  const opts = { maxSize: 20, minSize: 10 };

  it("keeps a short title on one line at full size", () => {
    expect(fitTitleLines("SHORT CUP", 200, measure, opts)).toEqual({ lines: ["SHORT CUP"], fontSize: 20 });
  });

  it("splits a long title into two balanced lines before shrinking", () => {
    const title = "FRIENDS UNIVERSE PRESENTS MEHTA WEALTH DDCL 4.0"; // 47 chars
    const fit = fitTitleLines(title, 25 * 20, measure, opts);
    expect(fit.fontSize).toBe(20);
    expect(fit.lines).toEqual(["FRIENDS UNIVERSE PRESENTS", "MEHTA WEALTH DDCL 4.0"]);
  });

  it("shrinks the font when two lines at full size still do not fit", () => {
    const title = "FRIENDS UNIVERSE PRESENTS MEHTA WEALTH DDCL 4.0";
    const fit = fitTitleLines(title, 25 * 15, measure, opts);
    expect(fit.lines).toHaveLength(2);
    expect(fit.fontSize).toBe(15);
    fit.lines.forEach((l) => expect(measure(l, fit.fontSize)).toBeLessThanOrEqual(25 * 15));
  });

  it("never uses more than two lines, cutting with an ellipsis at the smallest size", () => {
    const fit = fitTitleLines("AAAAAAAAAA BBBBBBBBBB CCCCCCCCCC", 50, measure, opts);
    expect(fit.fontSize).toBe(10);
    expect(fit.lines).toHaveLength(2);
    fit.lines.forEach((l) => expect(measure(l, 10)).toBeLessThanOrEqual(50));
    expect(fit.lines[1].endsWith("...")).toBe(true);
  });
});

describe("truncateToWidth", () => {
  const measure = (text: string) => text.length;
  it("leaves text that fits alone", () => {
    expect(truncateToWidth("Right-handed", 20, measure)).toBe("Right-handed");
  });
  it("cuts text that doesn't fit and ends it with ...", () => {
    const cut = truncateToWidth("Right-handed  |  Couple rank 16.5", 15, measure);
    expect(cut).toBe("Right-handed...");
    expect(cut.length).toBeLessThanOrEqual(15);
  });
});
