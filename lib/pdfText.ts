/**
 * jsPDF's built-in fonts (Helvetica etc.) only draw Latin-1. Any other
 * character (an emoji such as ❤️ between a couple's names, say) prints as
 * junk and makes jsPDF spread the letters of the whole string apart.
 * This keeps what the font can draw: typographic punctuation becomes ASCII,
 * accents outside Latin-1 are stripped (Ś → S), names in Indian scripts are
 * written in Latin letters (राहुल → Rahul, lib/indicLatin.ts), and anything
 * else (emoji, other scripts) is removed, with the spaces tidied up after.
 */
import { indicToLatin } from "./indicLatin";

const PUNCTUATION: Record<string, string> = {
  "‘": "'", "’": "'", "‚": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "″": '"',
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "―": "-", "−": "-",
  "…": "...", "•": "*", " ": " ",
};

const isDrawable = (code: number) => (code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff);

export function pdfSafeText(text: string | null | undefined): string {
  if (!text) return "";
  let out = "";
  for (const ch of indicToLatin(text).normalize("NFC")) {
    const mapped = PUNCTUATION[ch];
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    if (isDrawable(ch.codePointAt(0)!)) {
      out += ch;
      continue;
    }
    // A letter with an accent the font lacks: keep the base letter.
    const base = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    out += base.length > 0 && [...base].every((c) => isDrawable(c.codePointAt(0)!)) ? base : " ";
  }
  return out.replace(/\s+/g, " ").trim();
}
