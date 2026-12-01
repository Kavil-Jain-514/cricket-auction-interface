import { afterEach, describe, expect, test, vi } from "vitest";
import { openBroadcastWindow } from "./broadcastWindow";

afterEach(() => vi.unstubAllGlobals());

describe("openBroadcastWindow", () => {
  test("opens a sized popup window (no noopener feature, which makes Chrome use a tab)", () => {
    const opened = { opener: "console" as unknown };
    const open = vi.fn(() => opened);
    vi.stubGlobal("window", { open });

    openBroadcastWindow("https://bid11pro.example/draw/t1/overlay");

    expect(open).toHaveBeenCalledWith(
      "https://bid11pro.example/draw/t1/overlay",
      "_blank",
      "popup=yes,width=1280,height=720",
    );
    // The overlay gets no handle back to the console.
    expect(opened.opener).toBeNull();
  });

  test("a blocked popup is not an error", () => {
    vi.stubGlobal("window", { open: vi.fn(() => null) });
    expect(() => openBroadcastWindow("https://bid11pro.example/x")).not.toThrow();
  });
});
