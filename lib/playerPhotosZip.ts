// lib/playerPhotosZip.ts
// "Photos ZIP" on the Players page: every player's photo at the best quality
// we hold, one file each, not resized or re-encoded.
// - Our uploads: the stored Cloudinary file. /api/upload compresses a photo
//   before storing it, so that file is the original as far as we have it.
// - Google Drive links (player import): full size instead of the stored 400 px.
import { Zip, ZipPassThrough } from "fflate";
import { coupleMemberNames } from "@/lib/couple";
import { isMergedCouple } from "@/convex/coupleEntries";
import { fetchWithTimeout, isCloudinaryImage, mapWithConcurrency } from "@/lib/pdfImages";

const CONCURRENCY = 4;
const GOOGLE_SIZE = /=[swh]\d+$/;

/** The URL of the full-size file behind a stored photo URL. */
export function originalPhotoUrl(url: string): string {
  if (isCloudinaryImage(url)) return url.replace(/\/upload\/(?:[^/]*,)?f_auto(?:,[^/]*)?\//, "/upload/");
  if (url.startsWith("https://lh3.googleusercontent.com/")) return url.replace(GOOGLE_SIZE, "=s0");
  return url;
}

export interface PhotoFile {
  /** File name without its extension. */
  baseName: string;
  url: string;
}

export interface PhotoSourcePlayer {
  name: string;
  playerNumber?: number;
  photoUrl?: string;
  partner?: { name?: string; photoUrl?: string };
  mergedFrom?: { name: string };
}

/** Without the characters Windows or macOS refuse in a file name. */
function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "");
}

/**
 * The files to save, by player number ("007 - Name"), then players without
 * one. A merged couple has a photo each; a couple that registered together
 * has one. Players without a photo are left out; names are unique.
 */
export function playerPhotoFiles(players: readonly PhotoSourcePlayer[]): PhotoFile[] {
  const used = new Set<string>();
  const ordered = [...players].sort((a, b) => (a.playerNumber ?? Infinity) - (b.playerNumber ?? Infinity) || 0);
  return ordered.flatMap((p) => {
    const merged = isMergedCouple(p);
    const first = merged ? (coupleMemberNames(p)?.first ?? p.mergedFrom?.name ?? p.name) : p.name;
    const photos = [
      { name: first, url: p.photoUrl },
      ...(merged ? [{ name: p.partner!.name!, url: p.partner!.photoUrl }] : []),
    ];
    return photos.flatMap(({ name, url }) => {
      if (!url) return [];
      const number = p.playerNumber != null ? `${String(p.playerNumber).padStart(3, "0")} - ` : "";
      const base = `${number}${safeFileName(name) || "Player"}`;
      let baseName = base;
      for (let n = 2; used.has(baseName.toLowerCase()); n++) baseName = `${base} (${n})`;
      used.add(baseName.toLowerCase());
      return [{ baseName, url }];
    });
  });
}

export interface LoadedPhoto {
  blob: Blob;
  /** Only a smaller version could be loaded. */
  reduced: boolean;
}

async function fetchImage(url: string, timeoutMs?: number): Promise<Blob | null> {
  try {
    const response = await fetchWithTimeout(url, timeoutMs);
    if (!response.ok) return null;
    const blob = await response.blob();
    return blob.type.startsWith("image/") ? blob : null;
  } catch {
    return null;
  }
}

async function fetchThroughProxy(url: string, timeoutMs?: number): Promise<Blob | null> {
  try {
    const response = await fetchWithTimeout(`/api/image-proxy?url=${encodeURIComponent(url)}`, timeoutMs);
    if (!response.ok) return null;
    const { dataUrl } = (await response.json()) as { dataUrl?: string };
    return dataUrl ? await fetchImage(dataUrl, timeoutMs) : null;
  } catch {
    return null;
  }
}

/**
 * The photo straight from its host, else through /api/image-proxy (hosts
 * without CORS). The proxy can't return very large files, so a Google photo
 * that fails there is asked for once more at 2000 px.
 */
export async function loadOriginalPhoto(
  url: string,
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<LoadedPhoto | null> {
  const original = originalPhotoUrl(url);
  const direct = await fetchImage(original, timeoutMs);
  if (direct) return { blob: direct, reduced: false };
  if (isCloudinaryImage(url)) return null;
  const proxied = await fetchThroughProxy(original, timeoutMs);
  if (proxied) return { blob: proxied, reduced: false };
  if (!original.endsWith("=s0")) return null;
  const smaller = await fetchThroughProxy(original.replace(/=s0$/, "=s2000"), timeoutMs);
  return smaller && { blob: smaller, reduced: true };
}

const EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
};

/**
 * The ZIP of `files`, stored without compression (photos don't shrink). Each
 * photo is added as it arrives and handed to a Blob, which the browser can
 * keep on disk, so a big tournament doesn't sit in memory twice.
 */
export async function buildPhotosZip(
  files: readonly PhotoFile[],
  { load = loadOriginalPhoto, onProgress }: {
    load?: (url: string) => Promise<LoadedPhoto | null>;
    onProgress?: (done: number) => void;
  } = {},
): Promise<{ zip: Blob; saved: number; failed: string[]; reduced: string[] }> {
  const parts: Blob[] = [];
  let zipError: Error | null = null;
  const zip = new Zip((error, chunk) => {
    if (error) zipError = error;
    else parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
  });
  const failed: string[] = [];
  const reduced: string[] = [];
  let done = 0;
  await mapWithConcurrency(files, CONCURRENCY, async ({ baseName, url }) => {
    const photo = await load(url);
    if (photo) {
      const bytes = new Uint8Array(await photo.blob.arrayBuffer());
      const type = photo.blob.type.split(";")[0].toLowerCase();
      const entry = new ZipPassThrough(`${baseName}.${EXTENSIONS[type] ?? "jpg"}`);
      zip.add(entry);
      entry.push(bytes, true);
      if (photo.reduced) reduced.push(baseName);
    } else {
      failed.push(baseName);
    }
    onProgress?.(++done);
  });
  zip.end();
  if (zipError) throw zipError;
  return { zip: new Blob(parts, { type: "application/zip" }), saved: files.length - failed.length, failed, reduced };
}
