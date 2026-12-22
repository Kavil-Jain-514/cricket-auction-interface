// lib/pdfColour.ts - Team colours in the PDFs (team, team sheet, team photos,
// captains). One helper so a team colour gets the same text colour on every
// sheet, chosen by the same WCAG contrast as the app's TeamChip
// (lib/design/contrast.ts readableOn). AUDIT 2026-12 F-08.
import { parseHex, readableOn } from "@/lib/design/contrast";

export type Rgb = [number, number, number];

/** Dark text on light team colours (the PDFs' ink). */
export const INK: Rgb = [30, 30, 30];
export const WHITE: Rgb = [255, 255, 255];
/** Used when a stored team colour isn't hex. */
const FALLBACK: Rgb = [59, 130, 246];

const toHex = (rgb: Rgb) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;

/** "#rrggbb", "rrggbb" or "#rgb" -> [r, g, b]; anything else is blue. */
export function hexToRgb(hex: string): Rgb {
  try {
    return parseHex(hex.trim().startsWith("#") ? hex : `#${hex.trim()}`);
  } catch {
    return FALLBACK;
  }
}

/**
 * White or ink on `rgb`: white exactly where the app's TeamChip shows white
 * (readableOn with its own defaults), so screen and paper always agree.
 */
export function textOn(rgb: Rgb): Rgb {
  return readableOn(toHex(rgb)) === "#ffffff" ? WHITE : INK;
}
