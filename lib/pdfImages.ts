/**
 * Loading images for client-side jsPDF exports.
 *
 * - Cloudinary serves CORS headers, so its images are fetched directly from the
 *   browser, resized and forced to JPEG. Only other hosts (Google Drive) go
 *   through /api/image-proxy, which has a per-user hourly quota and a response
 *   size limit, so sending every photo through it dropped photos on large
 *   tournaments.
 * - Loads run with limited concurrency rather than all at once.
 * - jsPDF only embeds JPEG and PNG. Anything else (WebP, GIF, AVIF…) is
 *   re-encoded to PNG through a canvas.
 * - Player photos pass `aspect` (the PDF box's width / height): Cloudinary
 *   crops around the face, and other photos are trimmed in a canvas, mostly
 *   from the bottom, so they fill the box without being stretched.
 * - Logos pass `trim`: their empty (white or transparent) margins are cut off
 *   in a canvas, so a logo uploaded with lots of white space around it is
 *   drawn as large as its box allows (logoContentBounds).
 */
import { faceCrop } from "@/lib/playerPhoto";

export function isCloudinaryImage(url: string): boolean {
  return url.includes("res.cloudinary.com") && url.includes("/upload/");
}

export interface PdfImageOptions {
  /** Max width in px for Cloudinary images. Default 300. */
  width?: number;
  /** "png" keeps transparency (logos); "jpg" is smaller (photos). Default "jpg". */
  format?: "jpg" | "png";
  /**
   * Width / height of the box the image fills. When set, the image is cropped
   * to that shape around the face(s) instead of being scaled to fit.
   */
  aspect?: number;
  /** Cut off empty margins (logos): see logoContentBounds. */
  trim?: boolean;
  /**
   * For large photos (the team photos PDF): light compression, and a full
   * `width` even when the stored URL asks for a small version.
   */
  highQuality?: boolean;
  /** Give up on the request after this long (IMAGE_FETCH_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * How long one image request may take before it is given up (and the image
 * left out), so one host that never answers can't stall a whole PDF or ZIP
 * (AUDIT 2026-12 F-10). The proxy can take a while on large Google photos.
 */
export const IMAGE_FETCH_TIMEOUT_MS = 30_000;

/** fetch, aborted after `timeoutMs` (the body read included). */
export function fetchWithTimeout(url: string, timeoutMs = IMAGE_FETCH_TIMEOUT_MS): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
}

/** Width asked of Google for a high quality photo; imported links are stored with "=w400". */
const GOOGLE_PHOTO_WIDTH = 1600;

/**
 * Cloudinary URL that returns a JPEG (or PNG) no wider than `width` px. If the
 * URL already starts with a transformation that has f_auto, that becomes the
 * chosen format so the two don't conflict. Other URLs are returned unchanged.
 */
export function pdfImageUrl(url: string, { width = 300, format = "jpg", aspect, highQuality }: PdfImageOptions = {}): string {
  if (!isCloudinaryImage(url)) {
    const googleThumbnail = highQuality && /^https:\/\/lh3\.googleusercontent\.com\/.+=w\d+$/.test(url);
    return googleThumbnail ? url.replace(/=w\d+$/, `=w${GOOGLE_PHOTO_WIDTH}`) : url;
  }
  const [head, rest] = splitOnce(url, "/upload/");
  let tail = rest;
  const firstSegment = tail.split("/")[0];
  if (/(^|,)f_auto(,|$)/.test(firstSegment)) {
    if (highQuality) tail = tail.slice(firstSegment.length + 1);
    else return `${head}/upload/${tail.replace("f_auto", `f_${format}`)}`;
  }
  const quality = format === "jpg" ? (highQuality ? "q_90," : "q_80,") : "";
  const size = aspect ? faceCrop(String(Math.round(aspect * 100) / 100), width) : `c_limit,w_${width}`;
  return `${head}/upload/f_${format},${quality}${size}/${tail}`;
}

function splitOnce(s: string, sep: string): [string, string] {
  const i = s.indexOf(sep);
  return [s.slice(0, i), s.slice(i + sep.length)];
}

/** Runs `fn` on every item with at most `limit` in flight. Results keep input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/** Re-encodes any browser-decodable image as PNG (keeps transparency). */
function toPngDataUrl(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx || !canvas.width || !canvas.height) return resolve(null);
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * The part of a `width` × `height` image that fills a box of shape `aspect`
 * (width / height) without stretching. Width is trimmed evenly; height mostly
 * from the bottom, since faces sit in the upper part of a photo.
 */
export function coverCropRect(width: number, height: number, aspect: number) {
  if (width / height > aspect) {
    const w = Math.round(height * aspect);
    return { x: Math.round((width - w) / 2), y: 0, width: w, height };
  }
  const h = Math.round(width / aspect);
  return { x: 0, y: Math.round((height - h) / 4), width, height: h };
}

/** A pixel that is neither (nearly) transparent nor (nearly) white. */
function isInk(data: Uint8ClampedArray, i: number): boolean {
  return data[i + 3] > 24 && Math.min(data[i], data[i + 1], data[i + 2]) < 235;
}

/**
 * The drawn part of a logo: the smallest box holding every pixel that is not
 * near-white or transparent, as { x, y, width, height } in pixels, or null
 * for a blank image. A thin line along an edge, apart from the logo (the
 * frame some exported images have), is left out.
 */
export function logoContentBounds(data: Uint8ClampedArray, width: number, height: number): { x: number; y: number; width: number; height: number } | null {
  const inkInRow = (y: number, x0: number, x1: number) => {
    for (let x = x0; x <= x1; x++) if (isInk(data, (y * width + x) * 4)) return true;
    return false;
  };
  const inkInColumn = (x: number, y0: number, y1: number) => {
    for (let y = y0; y <= y1; y++) if (isInk(data, (y * width + x) * 4)) return true;
    return false;
  };
  // First and last line with ink, skipping an edge line of at most `thin`
  // lines that a blank gap separates from the rest.
  const span = (count: number, hasInk: (i: number) => boolean): [number, number] | null => {
    const ink = Array.from({ length: count }, (_, i) => hasInk(i));
    let first = ink.indexOf(true);
    let last = ink.lastIndexOf(true);
    if (first < 0) return null;
    const thin = Math.max(2, Math.round(count * 0.01));
    const edgeRun = (from: number, step: 1 | -1) => {
      let i = from;
      while (i >= 0 && i < count && ink[i]) i += step;
      return Math.abs(i - from);
    };
    if (first === 0) {
      const run = edgeRun(0, 1);
      const next = ink.indexOf(true, run);
      if (run <= thin && next > run) first = next;
    }
    if (last === count - 1) {
      const run = edgeRun(count - 1, -1);
      const prev = ink.lastIndexOf(true, count - 1 - run);
      if (run <= thin && prev >= first && prev < count - 1 - run) last = prev;
    }
    return [first, last];
  };
  const rows = span(height, (y) => inkInRow(y, 0, width - 1));
  if (!rows) return null;
  const cols = span(width, (x) => inkInColumn(x, rows[0], rows[1]));
  if (!cols) return null;
  // Rows again, now only within the kept columns (drops a frame's side lines' ends).
  const rows2 = span(height, (y) => y >= rows[0] && y <= rows[1] && inkInRow(y, cols[0], cols[1]));
  if (!rows2) return null;
  return { x: cols[0], y: rows2[0], width: cols[1] - cols[0] + 1, height: rows2[1] - rows2[0] + 1 };
}

/** A logo with its empty margins cut off (logoContentBounds), as PNG; unchanged if blank. */
function toTrimmedPngDataUrl(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx || !w || !h) return resolve(null);
      ctx.drawImage(img, 0, 0);
      const box = logoContentBounds(ctx.getImageData(0, 0, w, h).data, w, h);
      if (!box) return resolve(canvas.toDataURL("image/png"));
      // A little air around the logo, as a share of its longer side.
      const pad = Math.round(Math.max(box.width, box.height) * 0.04);
      const x = Math.max(0, box.x - pad);
      const y = Math.max(0, box.y - pad);
      const cw = Math.min(w, box.x + box.width + pad) - x;
      const ch = Math.min(h, box.y + box.height + pad) - y;
      const out = document.createElement("canvas");
      out.width = cw;
      out.height = ch;
      const outCtx = out.getContext("2d");
      if (!outCtx) return resolve(null);
      outCtx.drawImage(canvas, x, y, cw, ch, 0, 0, cw, ch);
      resolve(out.toDataURL("image/png"));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** Crops a data URL to `aspect` (see coverCropRect), as JPEG, no wider than `maxWidth` when given. */
function toCroppedDataUrl(dataUrl: string, aspect: number, { maxWidth = Infinity, quality = 0.85 } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) return resolve(null);
      const r = coverCropRect(img.naturalWidth, img.naturalHeight, aspect);
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, maxWidth / r.width);
      canvas.width = Math.round(r.width * scale);
      canvas.height = Math.round(r.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return resolve(null);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, r.x, r.y, r.width, r.height, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** jsPDF format for a data URL that is already JPEG or PNG, else null. */
export function pdfImageFormat(dataUrl: string): "JPEG" | "PNG" | null {
  if (/^data:image\/png/i.test(dataUrl)) return "PNG";
  if (/^data:image\/(jpeg|jpg)/i.test(dataUrl)) return "JPEG";
  return null;
}

async function fetchDataUrl(url: string, timeoutMs?: number): Promise<string | null> {
  if (isCloudinaryImage(url)) {
    const response = await fetchWithTimeout(url, timeoutMs);
    if (!response.ok) return null;
    return blobToDataUrl(await response.blob());
  }
  const response = await fetchWithTimeout(`/api/image-proxy?url=${encodeURIComponent(url)}`, timeoutMs);
  if (!response.ok) return null;
  const data = (await response.json()) as { dataUrl?: string };
  return data.dataUrl ?? null;
}

/** A JPEG or PNG data URL ready for jsPDF addImage, or null if it can't be loaded. */
export async function loadPdfImage(url: string, options?: PdfImageOptions): Promise<string | null> {
  try {
    const dataUrl = await fetchDataUrl(pdfImageUrl(url, options), options?.timeoutMs);
    if (!dataUrl) return null;
    // Cloudinary already cropped it; anything else is trimmed here.
    if (options?.aspect && !isCloudinaryImage(url)) {
      return await toCroppedDataUrl(dataUrl, options.aspect, options.highQuality ? { maxWidth: options.width, quality: 0.92 } : {});
    }
    if (options?.trim) return (await toTrimmedPngDataUrl(dataUrl)) ?? (pdfImageFormat(dataUrl) ? dataUrl : null);
    return pdfImageFormat(dataUrl) ? dataUrl : await toPngDataUrl(dataUrl);
  } catch {
    return null;
  }
}
