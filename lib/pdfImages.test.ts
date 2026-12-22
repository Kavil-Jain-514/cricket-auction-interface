import { describe, expect, it, vi } from "vitest";
import { coverCropRect, loadPdfImage, mapWithConcurrency, pdfImageFormat, pdfImageUrl, logoContentBounds } from "./pdfImages";

describe("pdfImageUrl", () => {
  it("adds a resized JPEG transform to a plain Cloudinary URL", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/v1/cricket-auction/players/a.webp")).toBe(
      "https://res.cloudinary.com/x/image/upload/f_jpg,q_80,c_limit,w_300/v1/cricket-auction/players/a.webp",
    );
  });

  it("turns an existing f_auto transform into f_jpg instead of chaining", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/f_auto,q_auto,w_200/v1/a.png")).toBe(
      "https://res.cloudinary.com/x/image/upload/f_jpg,q_auto,w_200/v1/a.png",
    );
  });

  it("can ask for a PNG so logos keep their transparency", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/v1/logo.png", { format: "png", width: 400 })).toBe(
      "https://res.cloudinary.com/x/image/upload/f_png,c_limit,w_400/v1/logo.png",
    );
  });

  it("crops player photos around the face at the PDF box's shape", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/v1/cricket-auction/players/a.webp", { aspect: 0.83 })).toBe(
      "https://res.cloudinary.com/x/image/upload/f_jpg,q_80,c_fill,g_auto:faces,ar_0.83,w_300/v1/cricket-auction/players/a.webp",
    );
  });

  it("leaves Google Drive URLs alone", () => {
    const url = "https://lh3.googleusercontent.com/d/abc=w400";
    expect(pdfImageUrl(url)).toBe(url);
  });
});

describe("pdfImageUrl, high quality", () => {
  const hq = { aspect: 0.85, width: 800, highQuality: true };

  it("asks Cloudinary for a larger, less compressed face crop", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/v1/a.webp", hq)).toBe(
      "https://res.cloudinary.com/x/image/upload/f_jpg,q_90,c_fill,g_auto:faces,ar_0.85,w_800/v1/a.webp",
    );
  });

  it("drops a small stored transform instead of keeping its size", () => {
    expect(pdfImageUrl("https://res.cloudinary.com/x/image/upload/f_auto,q_auto,w_200/v1/a.png", hq)).toBe(
      "https://res.cloudinary.com/x/image/upload/f_jpg,q_90,c_fill,g_auto:faces,ar_0.85,w_800/v1/a.png",
    );
  });

  it("asks Google for more than the 400 px thumbnail stored on import", () => {
    expect(pdfImageUrl("https://lh3.googleusercontent.com/d/abc=w400", hq)).toBe("https://lh3.googleusercontent.com/d/abc=w1600");
  });

  it("leaves other links alone", () => {
    const url = "https://drive.google.com/uc?id=abc";
    expect(pdfImageUrl(url, hq)).toBe(url);
  });
});

describe("pdfImageFormat", () => {
  it("accepts only JPEG and PNG", () => {
    expect(pdfImageFormat("data:image/png;base64,AA")).toBe("PNG");
    expect(pdfImageFormat("data:image/jpeg;base64,AA")).toBe("JPEG");
    expect(pdfImageFormat("data:image/webp;base64,AA")).toBeNull();
    expect(pdfImageFormat("data:image/gif;base64,AA")).toBeNull();
  });
});

describe("mapWithConcurrency", () => {
  it("keeps order and never exceeds the limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency([5, 1, 4, 2, 3, 0], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0]);
    expect(peak).toBe(2);
  });

  it("handles an empty list", async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
  });
});

describe("coverCropRect — fills the PDF box without stretching", () => {
  it("trims the sides of a wide photo, keeping the middle", () => {
    expect(coverCropRect(400, 200, 1)).toEqual({ x: 100, y: 0, width: 200, height: 200 });
  });

  it("trims a tall photo mostly from the bottom, so the head stays", () => {
    expect(coverCropRect(200, 400, 1)).toEqual({ x: 0, y: 50, width: 200, height: 200 });
  });

  it("leaves a photo that already has the box's shape alone", () => {
    expect(coverCropRect(300, 360, 300 / 360)).toEqual({ x: 0, y: 0, width: 300, height: 360 });
  });
});

describe("logoContentBounds — trims a logo's empty margins", () => {
  /** A w×h RGBA image, white and opaque, with `paint(x, y)` returning a colour for some pixels. */
  const image = (w: number, h: number, paint: (x: number, y: number) => [number, number, number, number] | null) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [r, g, b, a] = paint(x, y) ?? [255, 255, 255, 255];
        data.set([r, g, b, a], (y * w + x) * 4);
      }
    }
    return data;
  };
  const navy: [number, number, number, number] = [20, 30, 120, 255];

  it("finds the drawn part of a logo on a white background", () => {
    const data = image(100, 80, (x, y) => (x >= 10 && x < 90 && y >= 30 && y < 50 ? navy : null));
    expect(logoContentBounds(data, 100, 80)).toEqual({ x: 10, y: 30, width: 80, height: 20 });
  });

  it("treats transparent pixels as empty", () => {
    const data = image(50, 50, (x, y) => (x >= 20 && x < 30 && y >= 5 && y < 45 ? navy : [0, 0, 0, 0]));
    expect(logoContentBounds(data, 50, 50)).toEqual({ x: 20, y: 5, width: 10, height: 40 });
  });

  it("ignores a thin border line along an edge (a scanned or exported frame)", () => {
    // The logo in the middle, plus a 1px dark line across the bottom row.
    const data = image(400, 292, (x, y) => (y === 291 ? [62, 62, 62, 255] : x >= 15 && x < 390 && y >= 110 && y < 180 ? navy : null));
    expect(logoContentBounds(data, 400, 292)).toEqual({ x: 15, y: 110, width: 375, height: 70 });
  });

  it("keeps pale colours: only near-white counts as empty", () => {
    const data = image(40, 40, (x, y) => (x >= 5 && x < 35 && y >= 10 && y < 30 ? [255, 236, 150, 255] : null));
    expect(logoContentBounds(data, 40, 40)).toEqual({ x: 5, y: 10, width: 30, height: 20 });
  });

  it("returns null for a blank image", () => {
    expect(logoContentBounds(image(10, 10, () => null), 10, 10)).toBeNull();
  });
});

// AUDIT 2026-12 F-10: a PDF image whose request never answers is left out
// after the timeout instead of stalling the whole PDF.
describe("loadPdfImage times out", () => {
  it("returns null when the request never answers", async () => {
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }),
    );
    try {
      expect(await loadPdfImage("https://res.cloudinary.com/x/image/upload/v1/a.jpg", { timeoutMs: 20 })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 2_000);
});
