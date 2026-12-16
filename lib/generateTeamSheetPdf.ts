// lib/generateTeamSheetPdf.ts
// The team sheet: the second team download next to the squad PDF
// (lib/generateTeamPdf.ts). From the top:
// 1. the tournament header: tournament logo and organisation logo either side
//    of the tournament name;
// 2. the team band: team logo, name, owner and group (once the draw is locked);
// 3. player cards, two to a row (lib/teamSheetEntries.ts teamSheetRows): photo
//    beside name, mobile, age, T-shirt size and jersey number. A couple that
//    registered together is one wide card with the couple photo; a merged
//    couple is two cards, each with the member's own photo;
// 4. sponsor logos;
// and on every page a footer naming bid11pro.kaviljain.com with the Bid11Pro mark.
//
// One page when possible: everything above is drawn at the largest scale at
// which it fits on one page, two cards to a row, else three to a row (see
// LAYOUTS). A team too big for even that is drawn compact (OVERFLOW_LAYOUT)
// over as few pages as that takes.
import { jsPDF } from "jspdf";
import { teamSheetRows, type SheetPerson, type TeamSheetCell, type TeamSheetEntry } from "@/lib/teamSheetEntries";
import { loadPdfImage, mapWithConcurrency, pdfImageFormat } from "@/lib/pdfImages";
import { pdfSafeText } from "@/lib/pdfText";
import {
  drawContainedImage,
  drawSponsorGrid,
  fitTitleLines,
  loadPdfBranding,
  sponsorGridHeight,
  truncateToWidth,
} from "@/lib/pdfBranding";
import { drawBid11ProMark, hexToRgb } from "@/lib/generateTeamPdf";
import { largestFittingScale } from "@/lib/fitScale";

export interface TeamSheetData {
  name: string;
  ownerName: string;
  colorPrimary: string;
  logoUrl?: string;
  /** e.g. "Group A (A1)": only once the group draw is locked. */
  groupLabel?: string;
  tournamentName?: string;
  tournamentLogoUrl?: string;
  organizationLogoUrl?: string;
  sponsors?: Array<{ name: string; logoUrl?: string }>;
  entries: TeamSheetEntry[];
  /** Couple tournament: the count reads "entries" (a couple is one). */
  couple?: boolean;
}

export const SITE_URL = "https://bid11pro.kaviljain.com";
const SITE_LABEL = "bid11pro.kaviljain.com";

const MARGIN = 15;
const TOP = 10;
const CONTENT_BOTTOM = 280; // the footer sits below this
const LABEL_H = 7; // "PLAYERS (n entries)"
/** Tried in order; the first with a scale that fits one page wins. */
const LAYOUTS = [
  { cols: 2, max: 1, min: 0.6 },
  { cols: 3, max: 0.85, min: 0.55 },
] as const;
/** Three to a row at a readable size, for a team that can't fit one page. */
const OVERFLOW_LAYOUT = { cols: 3, scale: 0.7 } as const;
const IMAGE_CONCURRENCY = 6;

// Full-size measurements; each is multiplied by the page's scale.
const HEADER_LOGO = 26; // tournament / organisation logo tiles
const TEAM_BAND_H = 28;
const CARD_H = 34;
const CARD_GAP = 3.5;
const PHOTO_H = 28;
const PHOTO_W = 23; // one person
const COUPLE_PHOTO_W = 36; // a registered couple's photo
const SPONSOR_TILE = { tileW: 30, tileH: 18, gap: 4 };

type Rgb = [number, number, number];
const INK: Rgb = [30, 30, 30];
const MUTED: Rgb = [100, 116, 139];
const SIGNAL: Rgb = [14, 116, 144];

/** Every size on the sheet at scale `k` (1 = full size) with `cols` cards a row. Fonts never go below readable. */
function layoutAt(k: number, cols: number) {
  const font = (size: number, min: number) => Math.max(min, size * k);
  return {
    k,
    cols,
    // Narrow (three-a-row) cards put mobile, age + size and jersey on three lines.
    detailLines: cols >= 3 ? 3 : 2,
    headerLogo: HEADER_LOGO * k,
    bandH: TEAM_BAND_H * k,
    cardH: CARD_H * k,
    gap: CARD_GAP * k,
    photoH: PHOTO_H * k,
    photoW: PHOTO_W * k,
    couplePhotoW: COUPLE_PHOTO_W * k,
    sponsors: { tileW: SPONSOR_TILE.tileW * k, tileH: SPONSOR_TILE.tileH * k, gap: SPONSOR_TILE.gap * k },
    titleMax: font(20, 13),
    titleMin: font(12, 10),
    teamName: font(18, 12),
    owner: font(10.5, 8.5),
    badge: font(10, 8),
    name: font(10.5, 8),
    coupleTitle: font(11.5, 8.5),
    coupleTag: font(7.5, 6),
    detail: font(8.5, 6.5),
  };
}
type Layout = ReturnType<typeof layoutAt>;

/** Names with emoji etc. the PDF font cannot draw removed (lib/pdfText.ts). */
function pdfSafeData(data: TeamSheetData): TeamSheetData {
  const optional = (text?: string) => (text === undefined ? undefined : pdfSafeText(text));
  return {
    ...data,
    name: pdfSafeText(data.name),
    ownerName: pdfSafeText(data.ownerName),
    tournamentName: optional(data.tournamentName),
    groupLabel: optional(data.groupLabel),
    entries: data.entries.map((e) => ({
      ...e,
      title: pdfSafeText(e.title),
      people: e.people.map((p) => ({ ...p, name: pdfSafeText(p.name) })),
    })),
  };
}

/** Dark text on a light team colour, white on a dark one. */
export function textOn(rgb: { r: number; g: number; b: number }): Rgb {
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luminance > 0.62 ? INK : [255, 255, 255];
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** A logo contained in a white rounded tile. */
export function drawLogoTile(doc: jsPDF, dataUrl: string, x: number, y: number, size: number) {
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, y, size, size, 2, 2, "FD");
  drawContainedImage(doc, dataUrl, x + 1.5, y + 1.5, size - 3, size - 3);
}

/** Height of the tournament header and the space under it. */
const headerHeight = (L: Layout) => L.headerLogo + 8 * L.k;

/** 1. Tournament logo | tournament name | organisation logo. Returns the y below it. */
function drawTournamentHeader(
  doc: jsPDF,
  L: Layout,
  data: TeamSheetData,
  logos: { tournament: string | null; organization: string | null },
  width: number,
): number {
  if (logos.tournament) drawLogoTile(doc, logos.tournament, MARGIN, TOP, L.headerLogo);
  if (logos.organization) drawLogoTile(doc, logos.organization, MARGIN + width - L.headerLogo, TOP, L.headerLogo);

  // The name is centred on the page, clear of both logo slots.
  const side = logos.tournament || logos.organization ? L.headerLogo + 6 : 0;
  const centre = MARGIN + width / 2;
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...INK);
  const title = fitTitleLines(data.tournamentName || data.name, width - side * 2, (t, size) => {
    doc.setFontSize(size);
    return doc.getTextWidth(t);
  }, { maxSize: L.titleMax, minSize: L.titleMin });
  doc.setFontSize(title.fontSize);
  const mm = title.fontSize * 0.3528;
  const lineH = mm * 1.2;
  const firstBaseline = TOP + L.headerLogo / 2 - ((title.lines.length - 1) * lineH) / 2 + mm * 0.35;
  title.lines.forEach((line, i) => doc.text(line, centre, firstBaseline + i * lineH, { align: "center" }));

  const rule = TOP + L.headerLogo + 4 * L.k;
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, rule, MARGIN + width, rule);
  return TOP + headerHeight(L);
}

/** 2. Team logo, name, owner and group, in the team colour. Returns the y below it. */
function drawTeamBand(doc: jsPDF, L: Layout, data: TeamSheetData, teamLogo: string | null, y: number, width: number): number {
  const colour = hexToRgb(data.colorPrimary);
  const text = textOn(colour);
  const h = L.bandH;
  doc.setFillColor(colour.r, colour.g, colour.b);
  doc.roundedRect(MARGIN, y, width, h, 3, 3, "F");

  let tx = MARGIN + 6;
  if (teamLogo) {
    const inset = 3 * L.k;
    const size = h - inset * 2;
    drawLogoTile(doc, teamLogo, MARGIN + inset, y + inset, size);
    tx = MARGIN + inset + size + 5;
  }

  // Group badge on the right, when the draw is locked.
  let right = MARGIN + width - 5;
  if (data.groupLabel) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(L.badge);
    const badgeH = L.badge * 0.3528 + 5;
    const badgeW = doc.getTextWidth(data.groupLabel) + 10;
    const badgeX = right - badgeW;
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(badgeX, y + h / 2 - badgeH / 2, badgeW, badgeH, 2, 2, "F");
    doc.setTextColor(colour.r, colour.g, colour.b);
    doc.text(data.groupLabel, badgeX + 5, y + h / 2 + L.badge * 0.3528 * 0.35);
    right = badgeX - 5;
  }

  const textWidth = right - tx;
  doc.setTextColor(...text);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(L.teamName);
  doc.text(truncateToWidth(data.name, textWidth, (t) => doc.getTextWidth(t)), tx, y + h * 0.46);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(L.owner);
  doc.text(truncateToWidth(`Owner: ${data.ownerName || "N/A"}`, textWidth, (t) => doc.getTextWidth(t)), tx, y + h * 0.75);
  return y + h + 5 * L.k;
}

/** The photo, or a grey box with the initials when there is none. */
function drawPhoto(doc: jsPDF, L: Layout, dataUrl: string | null | undefined, label: string, x: number, y: number, w: number) {
  if (dataUrl) {
    try {
      doc.addImage(dataUrl, pdfImageFormat(dataUrl) ?? "JPEG", x, y, w, L.photoH);
      return;
    } catch {
      // Fall through to the placeholder.
    }
  }
  doc.setFillColor(226, 232, 240);
  doc.roundedRect(x, y, w, L.photoH, 1.5, 1.5, "F");
  doc.setTextColor(...MUTED);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(Math.max(8, 12 * L.k));
  doc.text(initials(label) || "?", x + w / 2, y + L.photoH / 2 + 1.5, { align: "center" });
}

/**
 * Mobile, age, T-shirt size and jersey number from `y` (baseline of the first
 * line): on two lines (mobile + age, size + jersey) or, for narrow cards,
 * three (mobile, age + size, jersey). Labels grey, values dark, within `width`.
 */
function drawDetails(doc: jsPDF, L: Layout, person: SheetPerson, x: number, y: number, width: number, lineCount: number) {
  const mobile: [string, string] = ["Mobile", person.phoneNumber || "-"];
  const age: [string, string] = ["Age", person.age != null ? String(person.age) : "-"];
  const size: [string, string] = ["T-shirt", person.tshirtSize || "-"];
  const jersey: [string, string] = ["Jersey #", person.jerseyNumber != null ? String(person.jerseyNumber) : "-"];
  const lines: Array<Array<[string, string]>> =
    lineCount >= 3 ? [[mobile], [age, size], [jersey]] : [[mobile, age], [size, jersey]];
  const lineGap = L.detail * 0.3528 * 1.55;
  doc.setFontSize(L.detail);
  lines.forEach((pairs, i) => {
    let cx = x;
    for (const [label, value] of pairs) {
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...MUTED);
      const labelText = `${label}: `;
      doc.text(labelText, cx, y + i * lineGap);
      cx += doc.getTextWidth(labelText);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...INK);
      const shown = truncateToWidth(value, Math.max(4, x + width - cx), (t) => doc.getTextWidth(t));
      doc.text(shown, cx, y + i * lineGap);
      cx += doc.getTextWidth(shown) + 5;
    }
  });
}

/** Bold text cut to `width`. */
function drawName(doc: jsPDF, text: string, x: number, y: number, width: number, size: number, rgb: Rgb = INK) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(size);
  doc.setTextColor(...rgb);
  doc.text(truncateToWidth(text, width, (t) => doc.getTextWidth(t)), x, y);
}

const withCaptain = (name: string, isCaptain: boolean) => (isCaptain ? `${name} (C)` : name);
const pt = (size: number) => size * 0.3528; // font size in mm

/** 3. One card: a person, or (span 2) a couple that registered together. */
function drawCard(
  doc: jsPDF,
  L: Layout,
  cell: TeamSheetCell,
  x: number,
  y: number,
  w: number,
  photos: Record<string, string | null>,
) {
  const { entry } = cell;
  if (entry.isCaptain) doc.setFillColor(255, 247, 214);
  else doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.2);
  doc.roundedRect(x, y, w, L.cardH, 2, 2, "FD");

  const inset = (L.cardH - L.photoH) / 2;
  const top = y + inset;
  const photoOf = (p: SheetPerson) => (p.photoKey ? photos[p.photoKey] : undefined);
  const detailBlock = (lines: number) => pt(L.detail) * (1 + 1.55 * (lines - 1));

  if (cell.span === 1) {
    const person = cell.person;
    drawPhoto(doc, L, photoOf(person), person.name, x + inset, top, L.photoW);
    const tx = x + inset + L.photoW + 3.5;
    const tw = x + w - tx - 2.5;
    const merged = entry.kind === "merged";
    // Name, (couple line), details: centred in the card.
    const blockH = pt(L.name) + (merged ? pt(L.coupleTag) * 1.6 : 0) + pt(L.detail) * 1.2 + detailBlock(L.detailLines);
    let ty = y + (L.cardH - blockH) / 2 + pt(L.name);
    drawName(doc, withCaptain(person.name, entry.isCaptain && cell.personIndex === 0), tx, ty, tw, L.name);
    if (merged) {
      ty += pt(L.coupleTag) * 1.6;
      drawName(doc, `Couple: ${entry.title}`, tx, ty, tw, L.coupleTag, SIGNAL);
    }
    drawDetails(doc, L, person, tx, ty + pt(L.detail) * 2.2, tw, L.detailLines);
    return;
  }

  // A registered couple: the couple photo, then each member's details in a labelled column.
  const [first] = entry.people;
  drawPhoto(doc, L, photoOf(first), entry.title, x + inset, top, L.couplePhotoW);
  const tx = x + inset + L.couplePhotoW + 4;
  const tw = x + w - tx - 2.5;
  const blockH = pt(L.coupleTitle) + pt(L.detail) * 1.9 + detailBlock(2) + pt(L.detail) * 1.6;
  const ty = top + (L.photoH - blockH) / 2 + pt(L.coupleTitle);
  drawName(doc, withCaptain(entry.title, entry.isCaptain), tx, ty, tw, L.coupleTitle);
  const colW = tw / 2;
  entry.people.forEach((person, i) => {
    const cx = tx + i * colW;
    const labelY = ty + pt(L.detail) * 2.3;
    drawName(doc, person.name, cx, labelY, colW - 4, L.detail, SIGNAL);
    drawDetails(doc, L, person, cx, labelY + pt(L.detail) * 1.6, colW - 4, 2);
  });
}

/** Footer on every page: where the PDF came from, the Bid11Pro mark and the page number. */
export function drawFooters(doc: jsPDF, width: number) {
  const pages = doc.getNumberOfPages();
  const baseline = doc.internal.pageSize.getHeight() - 8;
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(MARGIN, baseline - 5.5, MARGIN + width, baseline - 5.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    const lead = "PDF generated from ";
    doc.text(lead, MARGIN, baseline);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...SIGNAL);
    doc.textWithLink(SITE_LABEL, MARGIN + doc.getTextWidth(lead), baseline, { url: SITE_URL });

    if (pages > 1) {
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...MUTED);
      doc.text(`Page ${page} of ${pages}`, MARGIN + width / 2 + 18, baseline, { align: "center" });
    }
    drawBid11ProMark(doc, MARGIN + width, baseline);
  }
}

export async function generateTeamSheetPdf(raw: TeamSheetData): Promise<void> {
  const data = pdfSafeData(raw);
  const doc = new jsPDF();
  const width = doc.internal.pageSize.getWidth() - MARGIN * 2;

  // Logos and photos load together, a few photos at a time. Photos are cropped
  // to the box's shape, which is the same at every scale.
  const logo = (url?: string) => (url ? loadPdfImage(url, { format: "png", width: 400, trim: true }) : Promise.resolve(null));
  const people = data.entries.flatMap((entry) =>
    entry.people
      .filter((p) => p.photoKey && p.photoUrl)
      .map((p) => ({ key: p.photoKey!, url: p.photoUrl!, aspect: (entry.kind === "couple" ? COUPLE_PHOTO_W : PHOTO_W) / PHOTO_H })),
  );
  const photos: Record<string, string | null> = {};
  const [branding, tournamentLogo, teamLogo] = await Promise.all([
    loadPdfBranding(data),
    logo(data.tournamentLogoUrl),
    logo(data.logoUrl),
    mapWithConcurrency(people, IMAGE_CONCURRENCY, async (p) => {
      photos[p.key] = await loadPdfImage(p.url, { aspect: p.aspect, width: 400 });
    }),
  ]);

  // The first layout with a scale that puts everything on one page, else
  // OVERFLOW_LAYOUT over several pages.
  const emptyH = data.entries.length === 0 ? 10 : 0;
  const sponsorsAt = (L: Layout) => {
    const h = sponsorGridHeight(branding.sponsors.length, width, L.sponsors);
    return h > 0 ? h + 2 : 0;
  };
  const heightAt = (k: number, cols: number) => {
    const L = layoutAt(k, cols);
    const rowCount = teamSheetRows(data.entries, cols).length;
    return headerHeight(L) + L.bandH + 5 * k + LABEL_H + emptyH + rowCount * (L.cardH + L.gap) + sponsorsAt(L);
  };
  let L = layoutAt(OVERFLOW_LAYOUT.scale, OVERFLOW_LAYOUT.cols);
  for (const option of LAYOUTS) {
    const k = largestFittingScale((scale) => heightAt(scale, option.cols), CONTENT_BOTTOM - TOP, option);
    if (k !== null) {
      L = layoutAt(k, option.cols);
      break;
    }
  }
  const rows = teamSheetRows(data.entries, L.cols);

  let y = drawTournamentHeader(doc, L, data, { tournament: tournamentLogo, organization: branding.organizationLogo }, width);
  y = drawTeamBand(doc, L, data, teamLogo, y, width);

  // Section label
  const count = data.entries.length;
  const noun = data.couple ? (count === 1 ? "entry" : "entries") : count === 1 ? "player" : "players";
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...INK);
  doc.text("PLAYERS", MARGIN, y + 3.5);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...MUTED);
  doc.text(`(${count} ${noun})`, MARGIN + doc.getTextWidth("PLAYERS ") + 4, y + 3.5);
  y += LABEL_H;

  if (count === 0) {
    doc.setFontSize(10);
    doc.text("No players yet.", MARGIN, y + 6);
    y += emptyH;
  }

  const cardW = (width - L.gap * (L.cols - 1)) / L.cols;
  for (const row of rows) {
    if (y + L.cardH > CONTENT_BOTTOM) {
      doc.addPage();
      y = TOP;
    }
    row.forEach((cell, i) => {
      if (cell.span === "full") drawCard(doc, L, cell, MARGIN, y, width, photos);
      else drawCard(doc, L, cell, MARGIN + i * (cardW + L.gap), y, cardW, photos);
    });
    y += L.cardH + L.gap;
  }

  // 4. Sponsors at the end (on a new page if they don't fit above the footer).
  const sponsorsHeight = sponsorsAt(L);
  if (sponsorsHeight > 0) {
    if (y + sponsorsHeight > CONTENT_BOTTOM) {
      doc.addPage();
      y = TOP;
    }
    // The grid has its own "Supported by" heading.
    drawSponsorGrid(doc, branding.sponsors, MARGIN, y + 2, width, L.sponsors, "light");
  }

  drawFooters(doc, width);
  doc.save(`${data.name.replace(/\s+/g, "_")}_Team_Sheet.pdf`);
}
