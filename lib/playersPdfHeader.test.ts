import { describe, expect, test } from "vitest";
import { orgLogoTileSize } from "./playersPdfHeader";

describe("orgLogoTileSize — the organisation logo's header tile follows the logo's shape", () => {
  test("square and tall logos keep the 20 mm square tile", () => {
    expect(orgLogoTileSize(1)).toEqual({ w: 20, h: 20 });
    expect(orgLogoTileSize(0.6)).toEqual({ w: 20, h: 20 });
  });

  test("a slightly wide logo gets a wider tile at full height", () => {
    const tile = orgLogoTileSize(2);
    expect(tile.h).toBeCloseTo(20);
    expect(tile.w).toBeCloseTo(37);
  });

  test("a very wide wordmark is capped at 46 mm wide, and the tile is only as tall as it needs", () => {
    const tile = orgLogoTileSize(5.6);
    expect(tile.w).toBeCloseTo(46);
    expect(tile.h).toBeCloseTo(43 / 5.6 + 3);
  });

  test("an unknown shape falls back to the square tile", () => {
    expect(orgLogoTileSize(Number.NaN)).toEqual({ w: 20, h: 20 });
  });
});
