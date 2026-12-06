// lib/playersPdfHeader.ts
// The page header of the players PDFs on Manage Players (all players,
// captains only): Bid11Pro brand left, tournament logo and name centred,
// organisation logo and page number right. Draws the white page too.
import type jsPDF from "jspdf";
import { pdfImageFormat } from "@/lib/pdfImages";
import { pdfSafeText } from "@/lib/pdfText";
import { drawContainedImage, fitTitleLines } from "@/lib/pdfBranding";

export interface PlayersPdfHeader {
  margin: number;
  tournamentName?: string;
  /** Data URLs (loadPdfImage). */
  tournamentLogo: string | null;
  organizationLogo: string | null;
  /** A line under the title, e.g. "TEAM CAPTAINS". */
  subtitle?: string;
}

/** Organisation logo tile: up to 20 mm tall and 46 mm wide, padding included. */
const ORG_MAX_H = 20;
const ORG_MAX_W = 46;
const ORG_PAD = 1.5;

/**
 * The organisation logo's tile in mm, shaped to the logo: a wide logo gets a
 * wide, shorter tile instead of shrinking into a square. Logos arrive with
 * their empty margins already cut off (loadPdfBranding).
 */
export function orgLogoTileSize(aspect: number): { w: number; h: number } {
  const innerH = ORG_MAX_H - 2 * ORG_PAD;
  const innerMaxW = ORG_MAX_W - 2 * ORG_PAD;
  if (!(aspect > 0)) return { w: ORG_MAX_H, h: ORG_MAX_H };
  // Square or tall logos: the usual square tile.
  if (aspect <= 1) return { w: ORG_MAX_H, h: ORG_MAX_H };
  const w = Math.min(innerH * aspect, innerMaxW);
  return { w: w + 2 * ORG_PAD, h: w / aspect + 2 * ORG_PAD };
}

function orgLogoTile(pdf: jsPDF, dataUrl: string): { w: number; h: number } {
  try {
    const { width, height } = pdf.getImageProperties(dataUrl);
    return orgLogoTileSize(width / height);
  } catch {
    return orgLogoTileSize(1);
  }
}

export function drawPlayersPdfHeader(pdf: jsPDF, header: PlayersPdfHeader, page: number, totalPages: number): void {
  const { margin, tournamentLogo, organizationLogo } = header;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();

  // Page background: white, so the sheet prints clearly.
  pdf.setFillColor(255, 255, 255);
  pdf.rect(0, 0, pageWidth, pageHeight, "F");

  // Header accent bar
  pdf.setFillColor(59, 130, 246); // blue-500
  pdf.rect(0, 0, pageWidth, 3, "F");
  // Bid11Pro Text (simulating gradient with orange to yellow)
  pdf.setFontSize(14);
  pdf.setFont("helvetica", "bold");
  pdf.setTextColor(249, 115, 22); // orange-500
  pdf.text("Bid11", margin + 20, 15);
  const nextX = margin + 20 + pdf.getTextWidth("Bid11");
  pdf.setTextColor(234, 179, 8); // yellow-500
  pdf.text("Pro", nextX, 15);

  // Subtitle
  pdf.setFontSize(5);
  pdf.setFont("helvetica", "normal");
  pdf.setTextColor(100, 116, 139); // slate-500
  pdf.text("Cricket Auction Platform", margin + 20, 17.5);

  // Center Tournament Logo and Name
  const logoSize = 18;
  const org = organizationLogo ? orgLogoTile(pdf, organizationLogo) : null;
  if (header.tournamentName) {
    // Keep the title clear of the Bid11Pro brand (left) and the
    // organisation logo / page number (right), centred on the page.
    pdf.setFontSize(14);
    pdf.setFont("helvetica", "bold");
    const brandRight = margin + 20 + pdf.getTextWidth("Bid11Pro");
    pdf.setFontSize(7);
    pdf.setFont("helvetica", "normal");
    const rightReserved = margin + (org ? org.w : pdf.getTextWidth(`Page ${totalPages} / ${totalPages}`) + 2);
    const side = Math.max(brandRight, rightReserved) + 3;
    const maxTitleWidth = pageWidth - 2 * side - (tournamentLogo ? logoSize + 4 : 0);

    pdf.setFont("helvetica", "bold");
    const title = fitTitleLines(pdfSafeText(header.tournamentName).toUpperCase(), maxTitleWidth, (t, size) => {
      pdf.setFontSize(size);
      return pdf.getTextWidth(t);
    }, { maxSize: 20, minSize: 10 });
    pdf.setFontSize(title.fontSize);
    const titleWidth = Math.max(...title.lines.map((l) => pdf.getTextWidth(l)));
    let contentWidth = titleWidth;
    if (tournamentLogo) {
      contentWidth += logoSize + 4;
    }

    let startX = (pageWidth - contentWidth) / 2;

    if (tournamentLogo) {
      try {
        const logoFormat = pdfImageFormat(tournamentLogo) ?? "JPEG";
        pdf.addImage(tournamentLogo, logoFormat, startX, 6, logoSize, logoSize);
        startX += logoSize + 4;
      } catch {
        // Logo failed to load — continue without it
      }
    }

    pdf.setTextColor(15, 23, 42); // slate-900
    if (title.lines.length === 1) {
      pdf.text(title.lines[0], startX + titleWidth / 2, 19, { align: "center" });
    } else {
      // Two lines, centred on the logo's middle (y = 15).
      const ptToMm = 0.3528;
      const lineH = title.fontSize * ptToMm * 1.2;
      const capH = title.fontSize * ptToMm * 0.72;
      const firstBaseline = 15 - lineH / 2 + capH / 2;
      title.lines.forEach((line, i) => {
        pdf.text(line, startX + titleWidth / 2, firstBaseline + i * lineH, { align: "center" });
      });
    }
  } else if (tournamentLogo) {
    try {
      const logoFormat = pdfImageFormat(tournamentLogo) ?? "JPEG";
      pdf.addImage(tournamentLogo, logoFormat, (pageWidth - logoSize) / 2, 6, logoSize, logoSize);
    } catch {
      // Logo failed to load — continue without it
    }
  }

  if (header.subtitle) {
    pdf.setFontSize(9);
    pdf.setFont("helvetica", "bold");
    pdf.setTextColor(202, 138, 4); // yellow-600
    pdf.text(header.subtitle, pageWidth / 2, 28.5, { align: "center", charSpace: 0.6 });
  }

  // Organisation logo (right side of header, on a white tile shaped to the
  // logo, centred on the header's middle line y = 15)
  if (organizationLogo && org) {
    const tileX = pageWidth - margin - org.w;
    const tileY = 15 - org.h / 2;
    pdf.setFillColor(255, 255, 255);
    pdf.setDrawColor(203, 213, 225); // slate-300
    pdf.setLineWidth(0.3);
    pdf.roundedRect(tileX, tileY, org.w, org.h, 1.5, 1.5, "FD");
    drawContainedImage(pdf, organizationLogo, tileX + ORG_PAD, tileY + ORG_PAD, org.w - 2 * ORG_PAD, org.h - 2 * ORG_PAD);
  }

  // Page number (right side of header, under the organisation logo when there is one)
  pdf.setFontSize(7);
  pdf.setTextColor(100, 116, 139);
  pdf.text(`Page ${page + 1} / ${totalPages}`, pageWidth - margin - 2, organizationLogo ? 29.5 : 12, { align: "right" });
}
