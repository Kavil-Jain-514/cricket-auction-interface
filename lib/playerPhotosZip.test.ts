import { describe, expect, test, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { buildPhotosZip, loadOriginalPhoto, originalPhotoUrl, playerPhotoFiles, type LoadedPhoto } from "./playerPhotosZip";

describe("originalPhotoUrl", () => {
  test("a Cloudinary upload is the stored file itself", () => {
    const url = "https://res.cloudinary.com/x/image/upload/v1/cricket-auction/players/a.webp";
    expect(originalPhotoUrl(url)).toBe(url);
  });

  test("a stored resize is dropped", () => {
    expect(originalPhotoUrl("https://res.cloudinary.com/x/image/upload/f_auto,q_auto,w_200/v1/a.png")).toBe(
      "https://res.cloudinary.com/x/image/upload/v1/a.png",
    );
  });

  test("a Google thumbnail link asks for the full size", () => {
    expect(originalPhotoUrl("https://lh3.googleusercontent.com/d/abc=w400")).toBe("https://lh3.googleusercontent.com/d/abc=s0");
  });
});

describe("playerPhotoFiles", () => {
  test("in player number order, named by number and name; players without a photo are left out", () => {
    expect(
      playerPhotoFiles([
        { name: "Virat Kohli", playerNumber: 12, photoUrl: "u12" },
        { name: "No Photo", playerNumber: 3 },
        { name: "Rohit / Sharma?", playerNumber: 2, photoUrl: "u2" },
        { name: "रोहित", photoUrl: "u0" },
      ]),
    ).toEqual([
      { baseName: "002 - Rohit Sharma", url: "u2" },
      { baseName: "012 - Virat Kohli", url: "u12" },
      { baseName: "रोहित", url: "u0" },
    ]);
  });

  test("the same name twice gets a suffix, whatever the case", () => {
    expect(playerPhotoFiles([{ name: "Amit", photoUrl: "a" }, { name: "AMIT", photoUrl: "b" }]).map((f) => f.baseName)).toEqual(["Amit", "AMIT (2)"]);
  });

  test("a merged couple has a photo each; a registered couple has one", () => {
    expect(
      playerPhotoFiles([
        { name: "Arjun & Meera", playerNumber: 1, photoUrl: "a", partner: { name: "Meera", photoUrl: "m" } },
        { name: "Ravi & Priya", playerNumber: 2, photoUrl: "c", partner: {} },
      ]),
    ).toEqual([
      { baseName: "001 - Arjun", url: "a" },
      { baseName: "001 - Meera", url: "m" },
      { baseName: "002 - Ravi & Priya", url: "c" },
    ]);
  });
});

describe("buildPhotosZip", () => {
  test("keeps the bytes and type of every photo, and reports the ones that failed or came smaller", async () => {
    const photo = (text: string, type: string, reduced = false): LoadedPhoto => ({ blob: new Blob([text], { type }), reduced });
    const loads: Record<string, LoadedPhoto | null> = { a: photo("AAA", "image/webp"), b: null, c: photo("CC", "image/jpeg", true) };
    const progress: number[] = [];
    const result = await buildPhotosZip(
      ["a", "b", "c"].map((k) => ({ baseName: k, url: k })),
      { load: async (url) => loads[url], onProgress: (done) => progress.push(done) },
    );
    const files = unzipSync(new Uint8Array(await result.zip.arrayBuffer()));
    expect(Object.fromEntries(Object.entries(files).map(([n, d]) => [n, strFromU8(d)]))).toEqual({ "a.webp": "AAA", "c.jpg": "CC" });
    expect(result).toMatchObject({ saved: 2, failed: ["b"], reduced: ["c"] });
    expect(progress).toEqual([1, 2, 3]);
  });
});

// AUDIT 2026-12 F-10: a photo whose request never answers must not hold up the
// whole ZIP: it times out and is listed as failed.
describe("photo requests time out", () => {
  const hangingFetch = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    });

  test("a request that never answers fails after the timeout, and the ZIP still finishes", async () => {
    vi.stubGlobal("fetch", hangingFetch);
    try {
      const files = [{ baseName: "001 - Ravi", url: "https://lh3.googleusercontent.com/d/abc=w400" }];
      const result = await buildPhotosZip(files, { load: (url) => loadOriginalPhoto(url, { timeoutMs: 20 }) });
      expect(result).toMatchObject({ saved: 0, failed: ["001 - Ravi"] });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 2_000);
});
