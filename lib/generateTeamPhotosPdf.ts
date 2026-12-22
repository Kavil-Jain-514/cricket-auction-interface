// lib/generateTeamPhotosPdf.ts
// The team photos PDF on the Teams page: only player names and large photos,
// nine to an A4 page, each team on its own pages under a band in its colour.
// Photos are loaded at print quality (about 350 dpi at the size drawn).
import { jsPDF } from "jspdf";
import { toast } from "sonner";
import { reportAppError } from "@/lib/errorReports";
import { drawFooters, drawLogoTile, initials, textOn } from "@/lib/generateTeamSheetPdf";
import { hexToRgb } from "@/lib/generateTeamPdf";
import { fitTitleLines, truncateToWidth } from "@/lib/pdfBranding";
import { loadPdfImage, mapWithConcurrency, pdfImageFormat } from "@/lib/pdfImages";
import { pdfSafeText } from "@/lib/pdfText";
import { teamPhotoCards, teamPhotoPages, type TeamPhotoCard } from "@/lib/teamPhotoCards";
import { buildTeamSheetEntries, type SheetSourcePlayer, type SheetSourceTeam } from "@/lib/teamSheetEntries";
import { getErrorMessage } from "@/lib/utils";

const MARGIN = 15;
const TOP = 10;
const BAND_H = 24;
const COLS = 3;
const ROWS = 3;
const GAP = 4;
const CARD_W = (210 - MARGIN * 2 - GAP * (COLS - 1)) / COLS;
const PHOTO_H = 66;
const NAME_H = 11;
const PHOTO_PX = 800;
const IMAGE_CONCURRENCY = 6;
const PT_TO_MM = 0.3528;

export interface TeamPhotosTeam {
  name: string;
  colorPrimary: string;
  logoUrl?: string;
  cards: TeamPhotoCard[];
}

function drawBand(doc: jsPDF, team: TeamPhotosTeam, logo: string | null, tournamentName: string, pageLabel: string, width: number) {
  const colour = hexToRgb(team.colorPrimary);
  doc.setFillColor(colour.r, colour.g, colour.b);
  doc.roundedRect(MARGIN, TOP, width, BAND_H, 3, 3, "F");
  let x = MARGIN + 6;
  if (logo) {
    drawLogoTile(doc, logo, MARGIN + 3, TOP + 3, BAND_H - 6);
    x = MARGIN + BAND_H + 2;
  }
  const right = MARGIN + width - 5;
  const measure = (t: string) => doc.getTextWidth(t);
  doc.setTextColor(...textOn(colour));
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  const labelW = pageLabel ? measure(pageLabel) + 5 : 0;
  if (pageLabel) doc.text(pageLabel, right, TOP + BAND_H / 2 + 1.2, { align: "right" });
  const textW = right - labelW - x;
  if (tournamentName) doc.text(truncateToWidth(tournamentName, textW, measure), x, TOP + BAND_H * 0.76);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text(truncateToWidth(team.name, textW, measure), x, TOP + BAND_H * (tournamentName ? 0.47 : 0.6));
}

function drawCard(doc: jsPDF, name: string, photo: string | null, x: number, y: number) {
  let drawn = false;
  if (photo) {
    try {
      doc.addImage(photo, pdfImageFormat(photo) ?? "JPEG", x, y, CARD_W, PHOTO_H);
      drawn = true;
    } catch {
      // Fall through to the initials.
    }
  }
  if (!drawn) {
    doc.setFillColor(226, 232, 240);
    doc.rect(x, y, CARD_W, PHOTO_H, "F");
    doc.setTextColor(100, 116, 139);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(30);
    doc.text(initials(name.replace(/ \(C\)$/, "")) || "?", x + CARD_W / 2, y + PHOTO_H / 2 + 4, { align: "center" });
  }
  // The name under the photo: one line, or two for a long one.
  doc.setFont("helvetica", "bold");
  doc.setTextColor(30, 30, 30);
  const title = fitTitleLines(name, CARD_W, (t, size) => {
    doc.setFontSize(size);
    return doc.getTextWidth(t);
  }, { maxSize: 11, minSize: 8 });
  doc.setFontSize(title.fontSize);
  const lineH = title.fontSize * PT_TO_MM * 1.15;
  title.lines.forEach((line, i) => doc.text(line, x + CARD_W / 2, y + PHOTO_H + 4.8 + i * lineH, { align: "center" }));
}

/** Builds and saves the PDF. Returns how many photos could not be loaded. */
export async function generateTeamPhotosPdf(data: {
  teams: TeamPhotosTeam[];
  tournamentName?: string;
  /** Start of the file name. */
  fileLabel: string;
}): Promise<{ missingPhotos: number }> {
  const doc = new jsPDF();
  const width = doc.internal.pageSize.getWidth() - MARGIN * 2;
  const tournamentName = pdfSafeText(data.tournamentName);
  const teams = data.teams.map((team) => ({ ...team, name: pdfSafeText(team.name) }));

  const logos = new Map(
    await mapWithConcurrency(teams, IMAGE_CONCURRENCY, async (team) =>
      [team, team.logoUrl ? await loadPdfImage(team.logoUrl, { format: "png", width: 400, trim: true }) : null] as const),
  );

  let missingPhotos = 0;
  const pages = teamPhotoPages<TeamPhotoCard, (typeof teams)[number]>(teams, COLS * ROWS);
  for (const [index, page] of pages.entries()) {
    // Loaded a page at a time, so a big tournament's photos aren't all held twice.
    const photos = await mapWithConcurrency(page.cards, IMAGE_CONCURRENCY, async ({ photoUrl }) => {
      if (!photoUrl) return null;
      const photo = await loadPdfImage(photoUrl, { aspect: CARD_W / PHOTO_H, width: PHOTO_PX, highQuality: true });
      if (!photo) missingPhotos++;
      return photo;
    });
    if (index > 0) doc.addPage();
    drawBand(doc, page.team, logos.get(page.team) ?? null, tournamentName, page.parts > 1 ? `${page.part} / ${page.parts}` : "", width);
    page.cards.forEach((card, i) => {
      const x = MARGIN + (i % COLS) * (CARD_W + GAP);
      const y = TOP + BAND_H + 5 + Math.floor(i / COLS) * (PHOTO_H + NAME_H + GAP);
      drawCard(doc, pdfSafeText(card.name), photos[i], x, y);
    });
  }

  drawFooters(doc, width);
  doc.save(`${pdfSafeText(data.fileLabel).replace(/[^\p{L}\p{N}]+/gu, "_") || "Team"}_Player_Photos.pdf`);
  return { missingPhotos };
}

/** The Teams page buttons (one team, or all of them): builds the PDF and reports with toasts. */
export async function downloadTeamPhotosPdf({ tournament, teams, players, fileLabel }: {
  tournament: { name: string; settings: { format?: string } } | null | undefined;
  teams: ReadonlyArray<SheetSourceTeam & { name: string; colorPrimary: string; logoUrl?: string }>;
  players: readonly SheetSourcePlayer[] | undefined;
  fileLabel: string;
}): Promise<void> {
  if (!tournament || !players) {
    toast.info("Players are still loading, try again in a moment");
    return;
  }
  const couple = tournament.settings.format === "couple";
  const withCards = teams
    .map((team) => ({
      name: team.name,
      colorPrimary: team.colorPrimary,
      logoUrl: team.logoUrl,
      cards: teamPhotoCards(buildTeamSheetEntries(team, players, { couple })),
    }))
    .filter((team) => team.cards.length > 0);
  if (withCards.length === 0) {
    toast.info(teams.length === 1 ? "This team has no players yet" : "No team has players yet");
    return;
  }
  const progress = toast.loading("Generating player photos PDF...");
  try {
    const { missingPhotos } = await generateTeamPhotosPdf({ teams: withCards, tournamentName: tournament.name, fileLabel });
    if (missingPhotos > 0) {
      toast.warning(`PDF downloaded, but ${missingPhotos} photo${missingPhotos === 1 ? "" : "s"} could not be loaded`, { id: progress });
    } else {
      toast.success("Player photos PDF downloaded", { id: progress });
    }
  } catch (error) {
    reportAppError("pdf:teamPhotos", error);
    toast.error(getErrorMessage(error, "Failed to generate the player photos PDF"), { id: progress });
  }
}
