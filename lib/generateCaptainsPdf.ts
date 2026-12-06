// lib/generateCaptainsPdf.ts
// "Captains only" PDF on Manage Players: one card per team that has a
// captain (lib/captainPdfEntries.ts), two a row. Each card is topped by a
// band in the team's colour with its logo and name, then the captain's photo
// and details, then the owner and sponsor. Same page header as the players
// PDF (lib/playersPdfHeader.ts); sponsors after the last card.
import jsPDF from "jspdf";
import type { CaptainPdfEntry } from "@/lib/captainPdfEntries";
import { loadPdfImage, mapWithConcurrency, pdfImageFormat } from "@/lib/pdfImages";
import { pdfSafeText } from "@/lib/pdfText";
import { drawContainedImage, drawSponsorGrid, fitTitleLines, loadPdfBranding, sponsorGridHeight, truncateToWidth } from "@/lib/pdfBranding";
import { drawPlayersPdfHeader } from "@/lib/playersPdfHeader";
import { getRoleDisplay, getRoles } from "@/lib/utils";

const IMAGE_CONCURRENCY = 6;
const SPONSOR_LAYOUT = { tileW: 34, tileH: 20, gap: 4 };

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [59, 130, 246];
}

/** Dark text on a light team colour, white on a dark one. */
function textOn([r, g, b]: Rgb): Rgb {
  return 0.299 * r + 0.587 * g + 0.114 * b > 165 ? [15, 23, 42] : [255, 255, 255];
}

function roleColor(role: string | string[]): Rgb {
  const primary = getRoles(role)[0];
  if (primary === "Batter") return [59, 130, 246];
  if (primary === "Bowler") return [249, 115, 22];
  if (primary?.includes("All")) return [147, 51, 234];
  if (primary === "Wicket Keeper") return [16, 185, 129];
  return [100, 116, 139];
}

/** Entry text with emoji etc. the PDF font cannot draw removed (lib/pdfText.ts). */
function pdfSafeEntry(e: CaptainPdfEntry): CaptainPdfEntry {
  const optional = (text?: string) => (text === undefined ? undefined : pdfSafeText(text));
  return {
    ...e,
    team: { ...e.team, name: pdfSafeText(e.team.name), ownerName: pdfSafeText(e.team.ownerName), sponsorName: optional(e.team.sponsorName) },
    captain: { ...e.captain, name: pdfSafeText(e.captain.name) },
  };
}

export interface CaptainsPdfInput {
  tournament: {
    name?: string;
    logoUrl?: string;
    organizationLogoUrl?: string;
    sponsors?: Array<{ name: string; logoUrl?: string }>;
  };
  entries: CaptainPdfEntry[];
}

/** Builds the PDF; returns how many photos or logos could not be loaded. */
export async function generateCaptainsPdf({ tournament, entries: rawEntries }: CaptainsPdfInput): Promise<{ missingImages: number }> {
  const entries = rawEntries.map(pdfSafeEntry);
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 8;
  const contentWidth = pageWidth - 2 * margin;
  const headerHeight = 32;
  const cols = 2;
  const rows = 4;
  const gap = 4;
  const cardWidth = (contentWidth - (cols - 1) * gap) / cols;
  const cardHeight = (pageHeight - headerHeight - margin - (rows - 1) * gap) / rows;
  const bandHeight = 14;
  const photoW = 34;
  const photoH = cardHeight - bandHeight - 4;

  const [tournamentLogo, branding] = await Promise.all([
    tournament.logoUrl ? loadPdfImage(tournament.logoUrl, { format: "png" }) : Promise.resolve(null),
    loadPdfBranding(tournament),
  ]);

  // Captain photos (cropped to the photo box) and team logos.
  const photos: Record<string, string> = {};
  const logos: Record<string, string> = {};
  let missingImages = 0;
  await mapWithConcurrency(entries, IMAGE_CONCURRENCY, async (e) => {
    const [photo, logo] = await Promise.all([
      e.captain.photoUrl ? loadPdfImage(e.captain.photoUrl, { aspect: photoW / photoH }) : Promise.resolve(null),
      e.team.logoUrl ? loadPdfImage(e.team.logoUrl, { format: "png" }) : Promise.resolve(null),
    ]);
    if (photo) photos[e.key] = photo;
    else if (e.captain.photoUrl) missingImages++;
    if (logo) logos[e.key] = logo;
    else if (e.team.logoUrl) missingImages++;
  });

  const drawCard = (e: CaptainPdfEntry, x: number, y: number) => {
    const color = hexToRgb(e.team.colorPrimary);
    const onColor = textOn(color);

    // Card, with the team's colour as its border and top band.
    pdf.setDrawColor(...color);
    pdf.setLineWidth(0.6);
    pdf.setFillColor(255, 255, 255);
    pdf.roundedRect(x, y, cardWidth, cardHeight, 2, 2, "FD");
    pdf.setFillColor(...color);
    pdf.roundedRect(x, y, cardWidth, bandHeight, 2, 2, "F");
    pdf.rect(x, y + bandHeight - 2, cardWidth, 2, "F");

    // Team logo on a white tile, then the team name.
    let nameX = x + 3;
    if (logos[e.key]) {
      const tile = bandHeight - 3;
      pdf.setFillColor(255, 255, 255);
      pdf.roundedRect(x + 1.5, y + 1.5, tile, tile, 1, 1, "F");
      drawContainedImage(pdf, logos[e.key], x + 2.2, y + 2.2, tile - 1.4, tile - 1.4);
      nameX = x + 1.5 + tile + 2.5;
    }
    pdf.setTextColor(...onColor);
    pdf.setFont("helvetica", "bold");
    const teamName = fitTitleLines(e.team.name.toUpperCase(), x + cardWidth - 3 - nameX, (t, size) => {
      pdf.setFontSize(size);
      return pdf.getTextWidth(t);
    }, { maxSize: 12, minSize: 8 });
    pdf.setFontSize(teamName.fontSize);
    if (teamName.lines.length === 1) {
      pdf.text(teamName.lines[0], nameX, y + bandHeight / 2 + teamName.fontSize * 0.3528 * 0.36);
    } else {
      pdf.text(teamName.lines, nameX, y + 6, { lineHeightFactor: 1.1 });
    }

    // Captain photo, left, under the band.
    const photoX = x + 2;
    const photoY = y + bandHeight + 2;
    if (photos[e.key]) {
      try {
        pdf.addImage(photos[e.key], pdfImageFormat(photos[e.key]) ?? "JPEG", photoX, photoY, photoW, photoH);
      } catch {
        // Image render failed: the card still renders without a photo.
      }
    } else {
      pdf.setFillColor(241, 245, 249); // slate-100
      pdf.rect(photoX, photoY, photoW, photoH, "F");
    }
    pdf.setDrawColor(203, 213, 225); // slate-300
    pdf.setLineWidth(0.3);
    pdf.rect(photoX, photoY, photoW, photoH, "S");

    if (e.captain.playerNumber) {
      const numberText = `${e.captain.playerNumber}`;
      pdf.setFontSize(10);
      pdf.setFont("helvetica", "bold");
      const w = pdf.getTextWidth(numberText) + 3;
      pdf.setFillColor(15, 23, 42);
      pdf.roundedRect(photoX, photoY, w, 5.5, 1.2, 1.2, "F");
      pdf.setTextColor(255, 255, 255);
      pdf.text(numberText, photoX + 1.5, photoY + 4.1);
    }

    // Captain details, right of the photo.
    const textX = photoX + photoW + 3;
    const textW = x + cardWidth - 3 - textX;
    const fit = (text: string) => truncateToWidth(text, textW, (t) => pdf.getTextWidth(t));
    let ty = photoY + 3.5;

    pdf.setFontSize(6.5);
    pdf.setFont("helvetica", "bold");
    const badge = "CAPTAIN";
    const badgeW = pdf.getTextWidth(badge) + 4;
    pdf.setFillColor(234, 179, 8); // yellow-500
    pdf.roundedRect(textX, ty - 3, badgeW, 4.2, 0.8, 0.8, "F");
    pdf.setTextColor(15, 23, 42);
    pdf.text(badge, textX + 2, ty);
    ty += 6;

    pdf.setTextColor(15, 23, 42);
    pdf.setFont("helvetica", "bold");
    const name = fitTitleLines(e.captain.name.toUpperCase(), textW, (t, size) => {
      pdf.setFontSize(size);
      return pdf.getTextWidth(t);
    }, { maxSize: 11, minSize: 7 });
    pdf.setFontSize(name.fontSize);
    pdf.text(name.lines, textX, ty, { lineHeightFactor: 1.15 });
    ty += name.lines.length * name.fontSize * 0.3528 * 1.15 + 1.5;

    pdf.setFontSize(7.5);
    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(51, 65, 85); // slate-700
    const ageText = e.captain.age ? `${e.captain.age} yrs` : "";
    const phoneText = e.captain.phoneNumber ?? "";
    const agePhone = [ageText, phoneText].filter(Boolean).join("  |  ");
    if (agePhone) {
      pdf.text(fit(agePhone), textX, ty);
      ty += 4.2;
    }

    const roleText = getRoleDisplay(e.captain.role).trim();
    if (roleText) {
      pdf.setFontSize(7);
      pdf.setFont("helvetica", "bold");
      const shown = fit(roleText);
      pdf.setFillColor(...roleColor(e.captain.role));
      pdf.roundedRect(textX, ty - 3.2, pdf.getTextWidth(shown) + 4, 4.5, 0.8, 0.8, "F");
      pdf.setTextColor(255, 255, 255);
      pdf.text(shown, textX + 2, ty);
      ty += 5;
    }

    pdf.setFontSize(7.5);
    pdf.setFont("helvetica", "normal");
    pdf.setTextColor(51, 65, 85);
    if (e.captain.battingBowlingHand) {
      pdf.text(fit(e.captain.battingBowlingHand), textX, ty);
      ty += 4.2;
    }
    if (e.captain.rankText) {
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(180, 83, 9); // amber-700
      pdf.text(fit(e.captain.rankText), textX, ty);
    }

    // Team details at the bottom: owner, then sponsor.
    const details = [`Owner: ${e.team.ownerName || "N/A"}`, e.team.sponsorName ? `Sponsor: ${e.team.sponsorName}` : ""].filter(Boolean);
    const bottom = y + cardHeight - 2.5;
    pdf.setDrawColor(226, 232, 240); // slate-200
    pdf.setLineWidth(0.3);
    pdf.line(textX, bottom - details.length * 4 - 0.5, x + cardWidth - 3, bottom - details.length * 4 - 0.5);
    pdf.setFontSize(7.5);
    details.forEach((line, i) => {
      const [label, ...rest] = line.split(": ");
      const y0 = bottom - (details.length - 1 - i) * 4;
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(100, 116, 139); // slate-500
      const labelText = `${label}: `;
      pdf.text(labelText, textX, y0);
      const lw = pdf.getTextWidth(labelText);
      pdf.setFont("helvetica", "normal");
      pdf.setTextColor(15, 23, 42);
      pdf.text(truncateToWidth(rest.join(": "), textW - lw, (t) => pdf.getTextWidth(t)), textX + lw, y0);
    });
  };

  const perPage = cols * rows;
  const cardPages = Math.max(1, Math.ceil(entries.length / perPage));
  const sponsorsHeight = sponsorGridHeight(branding.sponsors.length, contentWidth, SPONSOR_LAYOUT);
  const lastPageRows = Math.ceil((entries.length - (cardPages - 1) * perPage) / cols);
  const lastPageBottom = headerHeight + lastPageRows * (cardHeight + gap);
  const sponsorsOnLastPage = sponsorsHeight > 0 && lastPageBottom + 4 + sponsorsHeight <= pageHeight - margin;
  const totalPages = cardPages + (sponsorsHeight > 0 && !sponsorsOnLastPage ? 1 : 0);
  const header = {
    margin,
    tournamentName: tournament.name,
    tournamentLogo,
    organizationLogo: branding.organizationLogo,
    subtitle: "TEAM CAPTAINS",
  };

  for (let page = 0; page < cardPages; page++) {
    if (page > 0) pdf.addPage();
    drawPlayersPdfHeader(pdf, header, page, totalPages);
    entries.slice(page * perPage, (page + 1) * perPage).forEach((e, i) => {
      const x = margin + (i % cols) * (cardWidth + gap);
      const y = headerHeight + Math.floor(i / cols) * (cardHeight + gap);
      drawCard(e, x, y);
    });
  }

  if (sponsorsHeight > 0) {
    let sponsorsY = lastPageBottom + 4;
    if (!sponsorsOnLastPage) {
      pdf.addPage();
      drawPlayersPdfHeader(pdf, header, totalPages - 1, totalPages);
      sponsorsY = headerHeight + 6;
    }
    drawSponsorGrid(pdf, branding.sponsors, margin, sponsorsY, contentWidth, SPONSOR_LAYOUT, "light");
  }

  pdf.save(`${tournament.name?.replace(/\s+/g, "_") || "Tournament"}_Captains.pdf`);
  return { missingImages };
}
