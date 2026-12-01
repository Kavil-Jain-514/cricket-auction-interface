import { describe, expect, test } from "vitest";
import { overlayUrl, parseOverlayParams } from "./overlayParams";

describe("parseOverlayParams", () => {
  test("defaults: dark, no safe margins", () => {
    expect(parseOverlayParams({})).toEqual({
      theme: "dark",
      safe: false,
    });
  });

  test("reads every supported value", () => {
    expect(
      parseOverlayParams({ theme: "light", safe: "1" }),
    ).toEqual({ theme: "light", safe: true });
  });

  test("unknown values fall back to defaults; arrays use the first value", () => {
    expect(
      parseOverlayParams({ mode: "sidebar", theme: ["light", "dark"], safe: "yes" }),
    ).toEqual({ theme: "light", safe: false });
  });

  test("an older URL with a layout mode still opens, mode ignored", () => {
    expect(parseOverlayParams({ mode: "lower-third" })).toEqual({ theme: "dark", safe: false });
  });
});

describe("overlayUrl", () => {
  test("builds the Browser Source URL for a room", () => {
    expect(
      overlayUrl("https://bid11pro.example", "room123", {
        theme: "dark",
        safe: true,
      }),
    ).toBe("https://bid11pro.example/auction/room123/overlay?theme=dark&safe=1");
  });
});
