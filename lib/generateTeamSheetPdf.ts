// lib/generateTeamSheetPdf.ts
// The team sheet: the second team download next to the squad PDF
// (lib/generateTeamPdf.ts). Same header, then one row per entry with the
// photo beside the name, mobile, age, T-shirt size and jersey number.
// A couple that registered together shows its couple photo and both members'
// details; a merged couple shows each member's own photo (lib/teamSheetEntries.ts).
import { jsPDF } from "jspdf";
import type { SheetPerson, TeamSheetEntry } from "@/lib/teamSheetEntries";
import { loadPdfImage, mapWithConcurrency, pdfImageFormat } from "@/lib/pdfImages";
import { pdfSafeText } from "@/lib/pdfText";
import { drawSponsorGrid, loadPdfBranding, sponsorGridHeight, truncateToWidth } from "@/lib/pdfBranding";
import { drawTeamFooter, drawTeamHeader, hexToRgb, type TeamHeaderData } from "@/lib/generateTeamPdf";

export interface TeamSheetData extends TeamHeaderData {
  entries: TeamSheetEntry[];
  /** Couple tournament: the count reads "entries" (a couple is one). */
  couple?: boolean;
  organizationLogoUrl?: string;
  sponsors?: Array<{ name: string; logoUrl?: string }>;
}

const MARGIN = 20;
const ROW_H = 38; // one entry
const ROW_GAP = 3;
const PHOTO_H = 32;
const PHOTO_W = 26; // one person
const COUPLE_PHOTO_W = 40; // a registered couple's photo
const PAGE_BOTTOM = 277;
const IMAGE_CONCURRENCY = 6;
const SPONSOR_LAYOUT = { tileW: 30, tileH: 18, gap: 4 };

/** The photo box's shape for a person of this entry. */
const photoAspect = (entry: TeamSheetEntry) => (entry.kind === "couple" ? COUPLE_PHOTO_W : PHOTO_W) / PHOTO_H;

/** Names with emoji etc. the PDF font cannot draw removed (lib/pdfText.ts). */
function pdfSafeData(data: TeamSheetData): TeamSheetData {
  const optional = (text?: string) => (text === undefined ? undefined : pdfSafeText(text));
  return {
    ...data,
    name: pdfSafeText(data.name),
    ownerName: pdfSafeText(data.ownerName),
    sponsorName: optional(data.sponsorName),
    tournamentName: optional(data.tournamentName),
    groupLabel: optional(data.groupLabel),
    entries: data.entries.map((e) => ({
      ...e,
      title: pdfSafeText(e.title),
      people: e.people.map((p) => ({ ...p, name: pdfSafeText(p.name) })),
    })),
  };
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** The photo, or a grey box with the initials when there is none. */
function drawPhoto(doc: jsPDF, dataUrl: string | null | undefined, label: string, x: number, y: number, w: number) {
  if (dataUrl) {
    try {
      doc.addImage(dataUrl, pdfImageFormat(dataUrl) ?? "JPEG", x, y, w, PHOTO_H);
      return;
    } catch {
      // Fall through to the placeholder.
    }
  }
  doc.setFillColor(226, 232, 240);
  doc.roundedRect(x, y, w, PHOTO_H, 1.5, 1.5, "F");
  doc.setTextColor(100, 116, 139);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(initials(label) || "?", x + w / 2, y + PHOTO_H / 2 + 2, { align: "center" });
}

/**
 * Mobile, age + T-shirt and jersey number as three lines from `y` (baseline
 * of the first), labels grey and values dark, kept within `width`.
 */
function drawDetails(doc: jsPDF, person: SheetPerson, x: number, y: number, width: number) {
  const lines: Array<Array<[string, string]>> = [
    [["Mobile", person.phoneNumber || "-"]],
    [
      ["Age", person.age != null ? String(person.age) : "-"],
      ["T-shirt", person.tshirtSize || "-"],
    ],
    [["Jersey #", person.jerseyNumber != null ? String(person.jerseyNumber) : "-"]],
  ];
  doc.setFontSize(8.5);
  lines.forEach((pairs, i) => {
    let cx = x;
    for (const [label, value] of pairs) {
      doc.setFont("helvetica", "normal");
      doc.setTextColor(100, 116, 139);
      const labelText = `${label}: `;
      doc.text(labelText, cx, y + i * 5);
      cx += doc.getTextWidth(labelText);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(30, 30, 30);
      const shown = truncateToWidth(value, Math.max(4, x + width - cx), (t) => doc.getTextWidth(t));
      doc.text(shown, cx, y + i * 5);
      cx += doc.getTextWidth(shown) + 6;
    }
  });
}

/** A heading in bold, cut to `width`. */
function drawName(doc: jsPDF, text: string, x: number, y: number, width: number, size: number) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(size);
  doc.setTextColor(30, 30, 30);
  doc.text(truncateToWidth(text, width, (t) => doc.getTextWidth(t)), x, y);
}

const withCaptain = (name: string, isCaptain: boolean) => (isCaptain ? `${name} (C)` : name);

function drawEntry(
  doc: jsPDF,
  entry: TeamSheetEntry,
  index: number,
  y: number,
  photos: Record<string, string | null>,
  width: number,
) {
  // Row background: captain highlighted, others alternate.
  if (entry.isCaptain) doc.setFillColor(255, 247, 214);
  else doc.setFillColor(...((index % 2 === 0 ? [248, 250, 252] : [255, 255, 255]) as [number, number, number]));
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.2);
  doc.roundedRect(MARGIN, y, width, ROW_H, 2, 2, "FD");

  const top = y + (ROW_H - PHOTO_H) / 2;
  const photoOf = (p: SheetPerson) => (p.photoKey ? photos[p.photoKey] : undefined);

  if (entry.kind === "merged") {
    // Two people side by side, each with their own photo.
    const half = width / 2;
    entry.people.forEach((person, i) => {
      const x = MARGIN + i * half + 3;
      drawPhoto(doc, photoOf(person), person.name, x, top, PHOTO_W);
      const tx = x + PHOTO_W + 4;
      const tw = half - PHOTO_W - 10;
      drawName(doc, withCaptain(person.name, entry.isCaptain && i === 0), tx, top + 5, tw, 10.5);
      drawDetails(doc, person, tx, top + 13, tw);
    });
    doc.setDrawColor(203, 213, 225);
    doc.line(MARGIN + half, y + 5, MARGIN + half, y + ROW_H - 5);
    return;
  }

  const [first] = entry.people;
  const photoW = entry.kind === "couple" ? COUPLE_PHOTO_W : PHOTO_W;
  const x = MARGIN + 3;
  drawPhoto(doc, photoOf(first), entry.title, x, top, photoW);
  const tx = x + photoW + 5;
  const tw = MARGIN + width - tx - 3;
  drawName(doc, withCaptain(entry.title, entry.isCaptain), tx, top + 5, tw, 11.5);

  if (entry.kind === "single") {
    drawDetails(doc, first, tx, top + 13, tw);
    return;
  }

  // A registered couple: each member's details in its own column, labelled.
  const colW = tw / 2;
  entry.people.forEach((person, i) => {
    const cx = tx + i * colW;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(14, 116, 144);
    doc.text(person.name, cx, top + 12);
    drawDetails(doc, person, cx, top + 17.5, colW - 4);
  });
}

export async function generateTeamSheetPdf(raw: TeamSheetData): Promise<void> {
  const data = pdfSafeData(raw);
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const width = pageWidth - MARGIN * 2;

  // Photos load alongside the branding, a few at a time.
  const people = data.entries.flatMap((entry) =>
    entry.people.filter((p) => p.photoKey && p.photoUrl).map((p) => ({ key: p.photoKey!, url: p.photoUrl!, aspect: photoAspect(entry) })),
  );
  const photos: Record<string, string | null> = {};
  const [branding] = await Promise.all([
    loadPdfBranding(data),
    mapWithConcurrency(people, IMAGE_CONCURRENCY, async (p) => {
      photos[p.key] = await loadPdfImage(p.url, { aspect: p.aspect, width: 400 });
    }),
  ]);

  await drawTeamHeader(doc, data, branding);

  // Section band
  let y = 55;
  const primary = hexToRgb(data.colorPrimary);
  doc.setFillColor(primary.r, primary.g, primary.b);
  doc.rect(MARGIN, y, width, 10, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text("TEAM SHEET", MARGIN + 5, y + 7);
  const count = data.entries.length;
  const noun = data.couple ? (count === 1 ? "entry" : "entries") : count === 1 ? "player" : "players";
  doc.setFont("helvetica", "normal");
  doc.text(`(${count} ${noun})`, MARGIN + 40, y + 7);
  y += 14;

  if (count === 0) {
    doc.setTextColor(100, 116, 139);
    doc.setFontSize(10);
    doc.text("No players yet.", MARGIN, y + 6);
    y += 10;
  }

  data.entries.forEach((entry, index) => {
    if (y + ROW_H > PAGE_BOTTOM) {
      doc.addPage();
      y = 20;
    }
    drawEntry(doc, entry, index, y, photos, width);
    y += ROW_H + ROW_GAP;
  });

  // Sponsors under the sheet (on a new page if they don't fit above the footer)
  const sponsorsHeight = sponsorGridHeight(branding.sponsors.length, width, SPONSOR_LAYOUT);
  if (sponsorsHeight > 0) {
    y += 2;
    if (y + sponsorsHeight > 265) {
      doc.addPage();
      y = 20;
    }
    y += drawSponsorGrid(doc, branding.sponsors, MARGIN, y, width, SPONSOR_LAYOUT, "light");
  }

  y = Math.max(y + 8, 270);
  if (y > 280) {
    doc.addPage();
    y = 20;
  }
  drawTeamFooter(doc, y);

  doc.save(`${data.name.replace(/\s+/g, "_")}_Team_Sheet.pdf`);
}
