
"use client";

import { use, useCallback, useMemo, useState } from 'react';
import { useQuery, useMutation } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { Doc, Id } from '@/convex/_generated/dataModel';
import Link from 'next/link';
import { ArrowLeft, Plus, Upload, Users, Trash2, AlertTriangle, Download, Eye, X, Search, Heart, Images } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Navbar } from '@/components/layout/Navbar';
import { PlayerCard } from '@/components/players/PlayerCard';
import { PlayerImport } from '@/components/players/PlayerImport';
import { PlayerForm } from '@/components/players/PlayerForm';
import { PlayerDetailsModal } from '@/components/players/PlayerDetailsModal';
import { MergeCoupleDialog } from '@/components/players/MergeCoupleDialog';
import { isCoupleFormat } from '@/lib/couple';
import { orderForCouplePdf } from '@/convex/coupleEntries';
import { confirmsTournamentName } from '@/convex/validation';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { toast } from 'sonner';
import { reportAppError } from '@/lib/errorReports';
import { getErrorMessage, getRoles, getRoleDisplay } from '@/lib/utils';
import jsPDF from 'jspdf';
import { loadPdfImage, mapWithConcurrency, pdfImageFormat } from '@/lib/pdfImages';
import { pdfPlayerCards, type PdfPlayerCard } from '@/lib/playerPdfCards';
import { pdfSafeText } from '@/lib/pdfText';
import { drawSponsorGrid, fitTitleLines, loadPdfBranding, sponsorGridHeight, truncateToWidth } from '@/lib/pdfBranding';
import { drawPlayersPdfHeader } from '@/lib/playersPdfHeader';
import { generateCaptainsPdf } from '@/lib/generateCaptainsPdf';
import { captainPdfEntries } from '@/lib/captainPdfEntries';
import { buildPhotosZip, playerPhotoFiles } from '@/lib/playerPhotosZip';

const PDF_IMAGE_CONCURRENCY = 6;
const PDF_SPONSOR_LAYOUT = { tileW: 34, tileH: 20, gap: 4 };

import { useTournamentRole } from '@/hooks/useTournamentRole';
import { useLinkSegment } from '@/hooks/useLinkSegment';


export default function PlayersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const tournamentId = id as Id<"tournaments">;
  // The link name in the address bar (or the id), for this page's links.
  const linkName = useLinkSegment('tournament', tournamentId);
  const [showImport, setShowImport] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // Bulk delete is destructive: the tournament name is typed to confirm (players:deleteAllByTournament).
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [filterRole, setFilterRole] = useState<string>('all');
  type StatusFilter = 'all' | 'pending' | 'in_auction' | 'sold' | 'unsold';
  const [filterStatus, setFilterStatus] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPlayer, setSelectedPlayer] = useState<Doc<"players"> | null>(null);
  const tournament = useQuery(api.tournaments.getById, { id: tournamentId });
  const deleteNameTyped = !!tournament && confirmsTournamentName(deleteConfirmName, tournament.name);
  const allPlayers = useQuery(api.players.listByTournament, { tournamentId });
  const teams = useQuery(api.teams.listByTournament, { tournamentId });
  const deleteAllPlayers = useMutation(api.players.deleteAllByTournament);
  const renumberInPdfOrder = useMutation(api.players.renumberInPdfOrder);
  const confirm = useConfirm();
  const { canManage } = useTournamentRole(tournamentId);
  const coupleFormat = isCoupleFormat(tournament?.settings.format);

  // Get team name for a player
  const getTeamName = useCallback((teamId?: Id<"teams">) => {
    if (!teamId || !teams) return undefined;
    return teams.find(t => t._id === teamId)?.name;
  }, [teams]);

  // Players chosen as a team captain get a "C" tag
  const captainPlayerIds = useMemo(
    () => new Set((teams ?? []).flatMap(t => t.captainPlayerId ? [t.captainPlayerId] : [])),
    [teams]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const players = allPlayers?.filter(p => {
    // Captains are pre-assigned and never auctioned. Keep them out of the
    // status-filtered views (pending/sold/…) so the list matches the status
    // counts below; they remain visible (with the "C" tag) under the "All" tab.
    const statusMatch = filterStatus === 'all'
      ? true
      : p.auctionStatus === filterStatus && !captainPlayerIds.has(p._id);
    const roleMatch = filterRole === 'all' || getRoles(p.role).includes(filterRole);
    // Search by name, player number, phone, or jersey name.
    const searchMatch = normalizedQuery === '' || [
      p.name,
      p.partner?.name ?? '',
      p.playerNumber != null ? `#${p.playerNumber}` : '',
      p.playerNumber != null ? String(p.playerNumber) : '',
      p.phoneNumber ?? '',
      p.jerseyName ?? '',
    ].some(field => field.toLowerCase().includes(normalizedQuery));
    return statusMatch && roleMatch && searchMatch;
  }
  );

  // Auction status counts exclude captains (they never enter the auction).
  const stats = useMemo(() => {
    const auctionable = (allPlayers ?? []).filter(p => !captainPlayerIds.has(p._id));
    return {
      total: allPlayers?.length || 0,
      pending: auctionable.filter(p => p.auctionStatus === 'pending').length,
      inAuction: auctionable.filter(p => p.auctionStatus === 'in_auction').length,
      sold: auctionable.filter(p => p.auctionStatus === 'sold').length,
      unsold: auctionable.filter(p => p.auctionStatus === 'unsold').length,
      batters: allPlayers?.filter(p => getRoles(p.role).includes('Batter')).length || 0,
      bowlers: allPlayers?.filter(p => getRoles(p.role).includes('Bowler')).length || 0,
      allRounders: allPlayers?.filter(p => getRoles(p.role).includes('All-Rounder')).length || 0,
      wicketKeepers: allPlayers?.filter(p => getRoles(p.role).includes('Wicket Keeper')).length || 0,
    };
  }, [allPlayers, captainPlayerIds]);

  // Download all players as PDF
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const hasCaptains = captainPlayerIds.size > 0;
  // Teams with a captain, chosen from the players or typed in by hand.
  const teamCaptainCount = (teams ?? []).filter(t => t.captainPlayerId || t.captainName?.trim()).length;
  const hasDownloadChoices = hasCaptains || teamCaptainCount > 0;

  // Every player's photo, full size, in one ZIP. Null when not running.
  const [photosProgress, setPhotosProgress] = useState<{ done: number; total: number } | null>(null);
  const handleDownloadPhotos = async () => {
    const files = playerPhotoFiles(allPlayers ?? []);
    if (files.length === 0) {
      toast.error('No player has a photo yet');
      return;
    }
    setPhotosProgress({ done: 0, total: files.length });
    toast.info(`Downloading ${files.length} photo${files.length === 1 ? '' : 's'}. Keep this page open.`);
    try {
      const { zip, saved, failed, reduced } = await buildPhotosZip(files, {
        onProgress: (done) => setPhotosProgress({ done, total: files.length }),
      });
      if (saved === 0) {
        toast.error('None of the photos could be loaded. Check that their links are public.');
        return;
      }
      const url = URL.createObjectURL(zip);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${(tournament?.name ?? '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '_') || 'Tournament'}_Player_Photos.zip`;
      link.click();
      // Later, so the browser has started saving the file.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      toast.success(`Downloaded ${saved} player photo${saved === 1 ? '' : 's'}`);
      const listed = (names: string[]) => `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`;
      if (failed.length > 0) {
        reportAppError('zip:photos', `${failed.length} photo(s) could not be loaded: ${listed(failed)}`);
        toast.warning(`Could not be loaded: ${listed(failed)}`, { duration: 15_000 });
      }
      if (reduced.length > 0) toast.warning(`Too large for full size, saved at 2000 px: ${listed(reduced)}`, { duration: 15_000 });
    } catch (error) {
      reportAppError('zip:photos', error);
      toast.error(getErrorMessage(error, 'Failed to download the photos'));
    } finally {
      setPhotosProgress(null);
    }
  };

  // Captains only: one card per team with its captain and team details.
  const handleDownloadCaptains = useCallback(async () => {
    const entries = captainPdfEntries(teams ?? [], allPlayers ?? [], { couple: isCoupleFormat(tournament?.settings.format) });
    if (entries.length === 0) {
      toast.error('No team has a captain yet');
      return;
    }
    setIsGeneratingPDF(true);
    toast.info('Generating captains PDF...');
    try {
      const { missingImages } = await generateCaptainsPdf({ tournament: tournament ?? {}, entries });
      toast.success(`Downloaded ${entries.length} captain${entries.length === 1 ? '' : 's'} as PDF`);
      if (missingImages > 0) {
        reportAppError('pdf:captains', `${missingImages} photo(s) or logo(s) could not be loaded`);
        toast.warning(`${missingImages} photo${missingImages === 1 ? '' : 's'} or logo${missingImages === 1 ? '' : 's'} could not be loaded. Check that their links are public.`);
      }
    } catch (error) {
      reportAppError('pdf:captains', error);
      toast.error('Failed to generate PDF');
    } finally {
      setIsGeneratingPDF(false);
    }
  }, [teams, allPlayers, tournament]);

  const handleDownloadAllPlayers = useCallback(async (includeCaptains: boolean = true) => {
    if (!allPlayers || allPlayers.length === 0) {
      toast.error('No players to download');
      return;
    }

    // Optionally exclude team captains from the exported list.
    let playersToExport = includeCaptains
      ? allPlayers
      : allPlayers.filter(p => !captainPlayerIds.has(p._id));

    // Couple tournaments: before the auction, offer to number players 1..N in
    // the PDF's order so the PDF and the auction screen agree.
    const couple = isCoupleFormat(tournament?.settings.format);
    if (couple && canManage && allPlayers.every(p => p.auctionStatus === 'pending')) {
      const ordered = orderForCouplePdf(allPlayers);
      if (ordered.some((p, i) => p.playerNumber !== i + 1)) {
        const renumber = await confirm({
          title: 'Number players in PDF order?',
          description: `Players will be numbered 1 to ${ordered.length} in the order the PDF lists them: couples, then merged couples, then solo players. The auction screen uses the same numbers. You can do this until the auction starts.`,
          confirmText: 'Renumber and download',
          cancelText: 'Keep current numbers',
        });
        if (renumber) {
          try {
            await renumberInPdfOrder({ tournamentId });
          } catch (error) {
            toast.error(getErrorMessage(error, 'Could not renumber the players'));
            return;
          }
          const numberOf = new Map(ordered.map((p, i) => [p._id, i + 1]));
          playersToExport = playersToExport.map(p => ({ ...p, playerNumber: numberOf.get(p._id) }));
          toast.success(`Players numbered 1 to ${ordered.length}`);
        }
      }
    }

    if (playersToExport.length === 0) {
      toast.error('No players to download');
      return;
    }

    setIsGeneratingPDF(true);
    toast.info('Generating PDF with player photos...');

    try {
      // Pre-load all player images + tournament logo
      const imageCache: Record<string, string> = {};
      let tournamentLogoBase64: string | null = null;

      // Load tournament logo, organisation logo and sponsors
      const [logo, branding] = await Promise.all([
        tournament?.logoUrl ? loadPdfImage(tournament.logoUrl, { format: "png" }) : Promise.resolve(null),
        loadPdfBranding(tournament ?? {}),
      ]);
      tournamentLogoBase64 = logo;


      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4',
      });

      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 8;
      const contentWidth = pageWidth - 2 * margin;
      const colGap = 2;
      const rowGap = 2;

      // 9 rows of 3 cards a page; couple tournaments: 6 rows of 2 (two
      // couples, or one merged couple's two cards; lib/playerPdfCards.ts).
      const cols = couple ? 2 : 3;
      // Every person's own card: a merged couple is two cards side by side
      // (null = an empty cell that keeps a pair in one row).
      // Names cleaned of emoji etc. the PDF font cannot draw (lib/pdfText.ts).
      const cells = pdfPlayerCards(playersToExport, cols, { couple }).map(c => c && { ...c, name: pdfSafeText(c.name) });
      const cards = cells.filter((c): c is PdfPlayerCard => c !== null);
      const rows = couple ? 6 : 9;
      const cardsPerPage = cols * rows;
      const cardWidth = (contentWidth - (cols - 1) * colGap) / cols;
      const headerHeight = 32; // Space for tournament header
      const gridHeight = pageHeight - headerHeight - margin;
      const cardHeight = (gridHeight - (rows - 1) * rowGap) / rows;
      // The card's text is laid out for a 9-row card; in a taller card it
      // sits in the middle.
      const nineRowCardHeight = (gridHeight - 8 * rowGap) / 9;
      const textShift = Math.max(0, (cardHeight - nineRowCardHeight) / 2);
      // Couple photos show two people: give them more width.
      const photoWidth = couple ? 32 : 25; // mm

      // Load player photos a few at a time (Cloudinary direct, Drive via the
      // proxy), cropped around the face to the photo box's shape.
      await mapWithConcurrency(
        cards.filter(c => c.photoUrl),
        PDF_IMAGE_CONCURRENCY,
        async (c) => {
          const dataUrl = await loadPdfImage(c.photoUrl!, { aspect: photoWidth / cardHeight });
          if (dataUrl) imageCache[c.key] = dataUrl;
        },
      );
      const missingPhotos = cards.filter(c => c.photoUrl && !imageCache[c.key]).length;


      // Page header (lib/playersPdfHeader.ts)
      const header = { margin, tournamentName: tournament?.name, tournamentLogo: tournamentLogoBase64, organizationLogo: branding.organizationLogo };
      const drawHeader = (page: number, totalPages: number) => drawPlayersPdfHeader(pdf, header, page, totalPages);

      // Helper to draw a player card
      const drawPlayerCard = (player: PdfPlayerCard, x: number, y: number) => {
        const primaryRole = getRoles(player.role)[0];
        const hasRole = Boolean(primaryRole && primaryRole.trim());
        const roleColor = primaryRole === 'Batter' ? [59, 130, 246] : // blue
          primaryRole === 'Bowler' ? [249, 115, 22] : // orange
            primaryRole?.includes('All') ? [147, 51, 234] : // purple
              primaryRole === 'Wicket Keeper' ? [16, 185, 129] : // emerald
                [100, 116, 139]; // slate-500 (neutral) when player type is unavailable

        // Card background and border
        pdf.setDrawColor(roleColor[0], roleColor[1], roleColor[2]);
        pdf.setLineWidth(0.6);
        pdf.setFillColor(255, 255, 255);
        pdf.roundedRect(x, y, cardWidth, cardHeight, 2, 2, 'FD');

        // Watermark (Bid11Pro): pale enough that the details print over it
        pdf.setTextColor(254, 226, 226); // red-100
        pdf.setFontSize(14);
        pdf.setFont("helvetica", "bold");
        pdf.text("Bid11Pro", x + cardWidth / 2 + 6, y + cardHeight / 2 + 2, { align: "center", angle: 30 });
        // pdf.setFillColor(roleColor[0], roleColor[1], roleColor[2]);
        // pdf.roundedRect(x, y, 2.5, cardHeight, 2, 0, 'F');
        // pdf.rect(x + 1.5, y, 1, cardHeight, 'F');
        // Player photo - left side, takes full card height
        const photoX = x;
        const photoY = y;
        const actualPhotoWidth = photoWidth;
        const actualPhotoHeight = cardHeight;

        if (imageCache[player.key]) {
          try {
            const imgData = imageCache[player.key];
            const imgFormat = pdfImageFormat(imgData) ?? 'JPEG';
            pdf.addImage(imgData, imgFormat, photoX, photoY, actualPhotoWidth, actualPhotoHeight);

            // Add border to photo
            pdf.setDrawColor(203, 213, 225); // slate-300
            pdf.setLineWidth(0.4);
            pdf.rect(photoX, photoY, actualPhotoWidth, actualPhotoHeight, 'S');
          } catch {
            // Image render failed — card still renders without photo
          }
        }

        // Player number overlapping photo and card border (top-left badge)
        if (player.playerNumber) {
          const numberText = `${player.playerNumber}`;
          pdf.setFontSize(11);
          pdf.setFont('helvetica', 'bold');
          const numWidth = pdf.getTextWidth(numberText) + 3;
          const numHeight = 6;
          // Dark badge, white figures: the most legible pair on paper
          pdf.setFillColor(15, 23, 42); // slate-900
          pdf.roundedRect(photoX, photoY, numWidth, numHeight, 1.5, 1.5, 'F');
          pdf.setTextColor(255, 255, 255);
          pdf.text(numberText, photoX + 1.5, photoY + 4.6);
        }

        // Captain badge - top-right of photo ("C" tag)
        if (captainPlayerIds.has(player.playerId as Id<"players">)) {
          const badgeSize = 4.5;
          const badgeX = photoX + actualPhotoWidth - badgeSize;
          const badgeY = photoY;
          pdf.setFillColor(234, 179, 8); // yellow-500
          pdf.roundedRect(badgeX, badgeY, badgeSize, badgeSize, 1.5, 1.5, 'F');
          pdf.setFontSize(7);
          pdf.setFont('helvetica', 'bold');
          pdf.setTextColor(15, 23, 42); // slate-900
          pdf.text('C', badgeX + badgeSize / 2, badgeY + 3.3, { align: 'center' });
        }


        // Text content - right of photo, kept inside the card's border.
        const textX = photoX + actualPhotoWidth + 2.5;
        const textMaxWidth = x + cardWidth - 2 - textX;
        const fitLine = (text: string) => truncateToWidth(text, textMaxWidth, t => pdf.getTextWidth(t));
        // Player name: bold, up to two lines, smaller only when it must be.
        pdf.setTextColor(15, 23, 42); // slate-900
        pdf.setFont('helvetica', 'bold');
        const name = fitTitleLines(player.name.toUpperCase(), textMaxWidth, (t, size) => {
          pdf.setFontSize(size);
          return pdf.getTextWidth(t);
        }, { maxSize: couple ? 8.5 : 7.5, minSize: 6 });
        pdf.setFontSize(name.fontSize);
        pdf.text(name.lines, textX, y + textShift + 6, { lineHeightFactor: 1.15 });

        const linesOffset = name.lines.length > 1 ? 3 : 0;

        // Age & Phone number side by side, below name
        pdf.setFontSize(6);
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(51, 65, 85); // slate-700
        const ageText = player.age ? `${player.age} yrs` : '';
        const phoneText = player.phoneNumber || '';
        const separator = ageText && phoneText ? '  |  ' : '';
        pdf.text(fitLine(`${ageText}${separator}${phoneText}`), textX, y + textShift + 9 + linesOffset);

        // Player type - smallest font, below age (only when a role is available)
        if (hasRole) {
          pdf.setFontSize(6);
          pdf.setFillColor(roleColor[0], roleColor[1], roleColor[2]);
          const roleDisplayText = fitLine(getRoleDisplay(player.role));
          const roleBadgeWidth = pdf.getTextWidth(roleDisplayText) + 4;
          const roleBadgeY = y + textShift + 11.5 + linesOffset;
          pdf.roundedRect(textX, roleBadgeY, roleBadgeWidth, 4, 0.8, 0.8, 'F');
          pdf.setTextColor(255, 255, 255);
          pdf.setFont('helvetica', 'bold');
          pdf.text(roleDisplayText, textX + 2, roleBadgeY + 3);
        }

        // Player Batting/Bowling Hand
        pdf.setFontSize(6);
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(51, 65, 85); // slate-700
        pdf.text(fitLine(player.battingBowlingHand), textX, y + textShift + 18.5 + linesOffset);

        // Couple tournaments: each member's rank and the couple's total, on a
        // line of its own (lib/playerPdfCards.ts), clear of the MERGED tag.
        if (player.rankText) {
          pdf.setFont('helvetica', 'bold');
          pdf.setTextColor(180, 83, 9); // amber-700
          const rankWidth = textMaxWidth - (player.merged ? 13 : 0);
          pdf.text(truncateToWidth(player.rankText, rankWidth, t => pdf.getTextWidth(t)), textX, y + textShift + 21.5 + linesOffset);
        }

        // Merged couple: both cards carry the couple's number and this tag.
        if (player.merged) {
          const tag = 'MERGED';
          pdf.setFontSize(5.5);
          pdf.setFont('helvetica', 'bold');
          const tagWidth = pdf.getTextWidth(tag) + 3;
          const tagX = x + cardWidth - tagWidth - 1.5;
          const tagY = y + cardHeight - 4.8; // bottom-right, under a two-line name's hand line
          pdf.setFillColor(219, 39, 119); // pink-600
          pdf.roundedRect(tagX, tagY, tagWidth, 4, 0.8, 0.8, 'F');
          pdf.setTextColor(255, 255, 255);
          pdf.text(tag, tagX + 1.5, tagY + 2.9);
        }
      };

      // Draw each page
      const playerPages = Math.ceil(cells.length / cardsPerPage);

      // Sponsors go under the last page's cards if they fit, else on a page of their own.
      const sponsorsHeight = sponsorGridHeight(branding.sponsors.length, contentWidth, PDF_SPONSOR_LAYOUT);
      const lastPageRows = Math.ceil((cells.length - (playerPages - 1) * cardsPerPage) / cols);
      const lastPageBottom = headerHeight + lastPageRows * (cardHeight + rowGap);
      const sponsorsOnLastPage = sponsorsHeight > 0 && lastPageBottom + 4 + sponsorsHeight <= pageHeight - margin;
      const totalPages = playerPages + (sponsorsHeight > 0 && !sponsorsOnLastPage ? 1 : 0);

      for (let page = 0; page < playerPages; page++) {
        if (page > 0) {
          pdf.addPage();
        }

        drawHeader(page, totalPages);

        // Draw player cards
        const startIdx = page * cardsPerPage;
        const endIdx = Math.min(startIdx + cardsPerPage, cells.length);

        for (let i = startIdx; i < endIdx; i++) {
          const player = cells[i];
          if (!player) continue; // an empty cell keeping a merged pair together
          const cardIndex = i - startIdx;
          const col = cardIndex % cols;
          const row = Math.floor(cardIndex / cols);

          const x = margin + col * (cardWidth + colGap);
          const y = headerHeight + row * (cardHeight + rowGap);

          drawPlayerCard(player, x, y);
        }
      }

      if (sponsorsHeight > 0) {
        let sponsorsY = lastPageBottom + 4;
        if (!sponsorsOnLastPage) {
          pdf.addPage();
          drawHeader(totalPages - 1, totalPages);
          sponsorsY = headerHeight + 6;
        }
        drawSponsorGrid(pdf, branding.sponsors, margin, sponsorsY, contentWidth, PDF_SPONSOR_LAYOUT, 'light');
      }

      // Save the PDF
      const captainSuffix = includeCaptains ? 'All_Players' : 'Players_No_Captains';
      const fileName = `${tournament?.name?.replace(/\s+/g, '_') || 'Tournament'}_${captainSuffix}.pdf`;
      pdf.save(fileName);
      toast.success(`Downloaded ${cards.length} players as PDF`);
      if (missingPhotos > 0) {
        reportAppError('pdf:playerCards', `${missingPhotos} player photo(s) could not be loaded`);
        toast.warning(`${missingPhotos} player photo${missingPhotos === 1 ? '' : 's'} could not be loaded. Check that their links are public.`);
      }
    } catch (error) {
      reportAppError('pdf:playerCards', error);
      toast.error('Failed to generate PDF');
    } finally {
      setIsGeneratingPDF(false);
    }
  }, [allPlayers, tournament, captainPlayerIds, canManage, confirm, renumberInPdfOrder, tournamentId]);


  return (
    <div className="min-h-screen bg-linear-to-br from-slate-950 via-slate-900 to-slate-950 text-white">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 safe-bottom">
        {/* Header */}
        <div className="mb-6 sm:mb-8">
          <Link href={`/tournament/${linkName}`} className="inline-flex items-center gap-2 text-slate-400 hover:text-white transition mb-4 py-2 touch-target">
            <ArrowLeft className="w-5 h-5" />
            <span>Back to Tournament</span>
          </Link>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold mb-1 sm:mb-2">Player Management</h1>
              <p className="text-slate-400 text-sm sm:text-base">{tournament?.name}</p>
            </div>

            <div className="flex flex-wrap gap-2 sm:gap-3">
              {/* Viewer Mode Indicator */}
              {!canManage && (
                <div className="flex items-center gap-2 px-3 py-2 bg-slate-800/60 rounded-lg border border-slate-700 h-11">
                  <Eye className="w-4 h-4 text-blue-400" />
                  <span className="text-sm text-slate-300">Viewer Mode</span>
                </div>
              )}

              {stats.total > 0 && canManage && (
                <>
                  <div className="relative">
                    <Button
                      variant="outline"
                      onClick={() => {
                        // No captains — nothing to choose, download directly.
                        if (!hasDownloadChoices) {
                          handleDownloadAllPlayers(true);
                        } else {
                          setShowDownloadMenu(prev => !prev);
                        }
                      }}
                      disabled={isGeneratingPDF}
                      className="border-green-500/50 text-green-400 hover:bg-green-500/10 hover:text-green-300 h-11 px-3 sm:px-4 text-sm disabled:opacity-50"
                    >
                      {isGeneratingPDF ? (
                        <>
                          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-green-400 sm:mr-2" />
                          <span className="hidden sm:inline">Generating...</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4 sm:mr-2" />
                          <span className="hidden sm:inline">Download PDF</span>
                        </>
                      )}
                    </Button>

                    {showDownloadMenu && hasDownloadChoices && !isGeneratingPDF && (
                      <>
                        {/* Click-away overlay */}
                        <button
                          type="button"
                          aria-label="Close download menu"
                          className="fixed inset-0 z-40 cursor-default"
                          onClick={() => setShowDownloadMenu(false)}
                        />
                        <div className="absolute right-0 mt-2 w-52 z-50 rounded-lg border border-slate-700 bg-slate-900 shadow-xl overflow-hidden">
                          <button
                            onClick={() => {
                              setShowDownloadMenu(false);
                              handleDownloadAllPlayers(true);
                            }}
                            className="w-full flex items-center gap-2 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800 transition text-left"
                          >
                            <Download className="w-4 h-4 text-green-400 shrink-0" />
                            {hasCaptains ? 'With Captains' : 'All Players'}
                          </button>
                          {hasCaptains && (
                            <>
                              <div className="h-px bg-slate-700" />
                              <button
                                onClick={() => {
                                  setShowDownloadMenu(false);
                                  handleDownloadAllPlayers(false);
                                }}
                                className="w-full flex items-center gap-2 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800 transition text-left"
                              >
                                <Download className="w-4 h-4 text-green-400 shrink-0" />
                                Without Captains
                              </button>
                            </>
                          )}
                          {teamCaptainCount > 0 && (
                            <>
                              <div className="h-px bg-slate-700" />
                              <button
                                onClick={() => {
                                  setShowDownloadMenu(false);
                                  handleDownloadCaptains();
                                }}
                                className="w-full flex items-center gap-2 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800 transition text-left"
                              >
                                <Download className="w-4 h-4 text-yellow-400 shrink-0" />
                                Captains Only (with teams)
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    onClick={handleDownloadPhotos}
                    disabled={photosProgress !== null}
                    aria-label="Download all player photos as a ZIP"
                    title="Download all player photos in full size (ZIP)"
                    className="border-green-500/50 text-green-400 hover:bg-green-500/10 hover:text-green-300 h-11 px-3 sm:px-4 text-sm disabled:opacity-50"
                  >
                    <Images className="w-4 h-4 sm:mr-2" />
                    {photosProgress ? (
                      <span className="ml-2 sm:ml-0 tabular-nums">{photosProgress.done} / {photosProgress.total}</span>
                    ) : (
                      <span className="hidden sm:inline">Photos ZIP</span>
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => { setDeleteConfirmName(''); setShowDeleteConfirm(true); }}
                    className="border-red-500/50 text-red-400 hover:bg-red-500/10 hover:text-red-300 h-11 px-3 sm:px-4 text-sm"
                  >
                    <Trash2 className="w-4 h-4 sm:mr-2" />
                    <span className="hidden sm:inline">Delete All</span>
                  </Button>
                </>
              )}
              {canManage && (
                <>
                  {coupleFormat && stats.pending > 1 && (
                    <Button
                      variant="outline"
                      onClick={() => setShowMerge(true)}
                      className="border-pink-500/50 text-pink-300 hover:bg-pink-500/10 hover:text-pink-200 h-11 px-3 sm:px-4 text-sm"
                    >
                      <Heart className="w-4 h-4 sm:mr-2" />
                      <span className="hidden sm:inline">Merge Couple</span>
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => setShowImport(true)} className="h-11 px-3 sm:px-4 text-sm">
                    <Upload className="w-4 h-4 sm:mr-2" />
                    <span className="hidden sm:inline">Import Excel</span>
                  </Button>
                  <Button onClick={() => setShowAddForm(true)} className="h-11 px-4 text-sm">
                    <Plus className="w-4 h-4 mr-1 sm:mr-2" />
                    Add Player
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Search */}
        <div className="mb-4">
          <div className="relative max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
            <Input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search players by name, number, phone…"
              aria-label="Search players"
              className="pl-9 pr-9 h-11"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-700 transition"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Stats - Status Based */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 mb-6 overflow-x-auto pb-2 ipad-scroll">
          {/* Status Filters */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span className="text-xs sm:text-sm text-slate-400 mr-1">Status:</span>
            <button
              onClick={() => setFilterStatus('all')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterStatus === 'all'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              All ({stats.total})
            </button>
            <button
              onClick={() => setFilterStatus('pending')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterStatus === 'pending'
                ? 'bg-slate-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              Pending ({stats.pending})
            </button>
            <button
              onClick={() => setFilterStatus('in_auction')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterStatus === 'in_auction'
                ? 'bg-yellow-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              In Auction ({stats.inAuction})
            </button>
            <button
              onClick={() => setFilterStatus('sold')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterStatus === 'sold'
                ? 'bg-green-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              Sold ({stats.sold})
            </button>
            <button
              onClick={() => setFilterStatus('unsold')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterStatus === 'unsold'
                ? 'bg-red-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              Unsold ({stats.unsold})
            </button>
          </div>

          <div className="h-6 w-px bg-slate-700 hidden sm:block" />

          {/* Role Filters */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span className="text-xs sm:text-sm text-slate-400 mr-1">Role:</span>
            {filterRole !== 'all' && (
              <button
                onClick={() => setFilterRole('all')}
                className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target bg-slate-800 text-slate-400 hover:bg-slate-700"
              >
                All
              </button>
            )}
            <button
              onClick={() => setFilterRole(filterRole === 'Batter' ? 'all' : 'Batter')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterRole === 'Batter'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              Batters ({stats.batters})
            </button>
            <button
              onClick={() => setFilterRole(filterRole === 'Bowler' ? 'all' : 'Bowler')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterRole === 'Bowler'
                ? 'bg-red-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              Bowlers ({stats.bowlers})
            </button>
            <button
              onClick={() => setFilterRole(filterRole === 'All-Rounder' ? 'all' : 'All-Rounder')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterRole === 'All-Rounder'
                ? 'bg-purple-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              All-Rounders ({stats.allRounders})
            </button>
            <button
              onClick={() => setFilterRole(filterRole === 'Wicket Keeper' ? 'all' : 'Wicket Keeper')}
              className={`px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium transition touch-target ${filterRole === 'Wicket Keeper'
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                }`}
            >
              WK ({stats.wicketKeepers})
            </button>
          </div>

          {/* Clear Filters */}
          {(filterStatus !== 'all' || filterRole !== 'all') && (
            <>
              <div className="h-6 w-px bg-slate-700 hidden sm:block" />
              <button
                onClick={() => {
                  setFilterStatus('all');
                  setFilterRole('all');
                }}
                className="px-3 py-1.5 sm:py-2 rounded-full text-xs sm:text-sm font-medium text-red-400 hover:text-red-300 hover:bg-red-500/10 transition touch-target"
              >
                Clear Filters
              </button>
            </>
          )}
        </div>

        {/* Players Grid */}
        {!players ? (
          <div className="flex items-center justify-center py-16 sm:py-20">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500" />
          </div>
        ) : players.length === 0 ? (
          (allPlayers?.length ?? 0) > 0 ? (
            // Players exist but none match the current search / filters.
            <div className="text-center py-12 sm:py-16 lg:py-20">
              <Search className="w-16 h-16 sm:w-20 sm:h-20 mx-auto mb-4 text-slate-700" />
              <h3 className="text-lg sm:text-xl font-semibold mb-2">No players found</h3>
              <p className="text-slate-400 mb-6 text-sm sm:text-base px-4">
                {normalizedQuery
                  ? <>No players match &ldquo;<span className="text-slate-300">{searchQuery}</span>&rdquo;. Try a different search or clear your filters.</>
                  : 'No players match the current filters.'}
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  setSearchQuery('');
                  setFilterStatus('all');
                  setFilterRole('all');
                }}
                className="h-11 text-base"
              >
                Clear search & filters
              </Button>
            </div>
          ) : (
            <div className="text-center py-12 sm:py-16 lg:py-20">
              <Users className="w-16 h-16 sm:w-20 sm:h-20 mx-auto mb-4 text-slate-700" />
              <h3 className="text-lg sm:text-xl font-semibold mb-2">No players yet</h3>
              <p className="text-slate-400 mb-6 text-sm sm:text-base px-4">
                Add players or import from Excel to get started
              </p>
              <div className="flex flex-col sm:flex-row gap-3 justify-center px-4">
                <Button onClick={() => setShowImport(true)} variant="outline" className="h-11 sm:h-12 text-base">
                  <Upload className="w-5 h-5 mr-2" />
                  Import from Excel
                </Button>
                <Button onClick={() => setShowAddForm(true)} className="h-11 sm:h-12 text-base">
                  <Plus className="w-5 h-5 mr-2" />
                  Add First Player
                </Button>
              </div>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4 lg:gap-5">
            {players.map((player) => (
              <PlayerCard
                key={player._id}
                player={player}
                isCaptain={captainPlayerIds.has(player._id)}
                categories={tournament?.settings.categories}
                onClick={() => setSelectedPlayer(player)}
              />
            ))}
          </div>
        )}

        {/* Player Details Modal */}
        {selectedPlayer && (
          <PlayerDetailsModal
            player={selectedPlayer}
            teamName={getTeamName(selectedPlayer.teamId)}
            onClose={() => setSelectedPlayer(null)}
          />
        )}

        {/* Import Modal */}
        {showImport && (
          <div
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
            onClick={() => setShowImport(false)}
          >
            <div
              className="bg-slate-900 border border-slate-700 rounded-xl max-w-4xl w-full max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-700 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Upload className="w-5 h-5 text-blue-400 shrink-0" />
                  <h2 className="text-lg sm:text-xl font-bold truncate">Import Players</h2>
                </div>
                <button
                  onClick={() => setShowImport(false)}
                  aria-label="Close import players"
                  className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition touch-target shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Scrollable body */}
              <div className="overflow-y-auto ipad-scroll px-4 sm:px-6 py-4 sm:py-5">
                <PlayerImport
                  tournamentId={tournamentId}
                  onComplete={() => setShowImport(false)}
                />
              </div>
            </div>
          </div>
        )}

        {/* Merge two solo players into a couple (couple tournaments) */}
        {showMerge && allPlayers && (
          <MergeCoupleDialog
            players={allPlayers}
            captainPlayerIds={captainPlayerIds}
            onClose={() => setShowMerge(false)}
          />
        )}

        {/* Add Player Form */}
        {showAddForm && (
          <PlayerForm
            tournamentId={tournamentId}
            onClose={() => setShowAddForm(false)}
          />
        )}

        {/* Delete All Confirmation Modal */}
        {showDeleteConfirm && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-md w-full p-6">
              <div className="flex items-center gap-3 mb-4">
                <div className="p-3 bg-red-500/20 rounded-full">
                  <AlertTriangle className="w-6 h-6 text-red-500" />
                </div>
                <div>
                  <h3 className="text-xl font-bold">Delete All Players</h3>
                  <p className="text-slate-400 text-sm">This action cannot be undone</p>
                </div>
              </div>

              <div className="bg-slate-800/50 rounded-lg p-4 mb-6">
                <p className="text-slate-300 mb-3">
                  Are you sure you want to delete all players from this tournament?
                </p>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Total players:</span>
                    <span className="font-semibold">{stats.total}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Pending (will be deleted):</span>
                    <span className="font-semibold text-red-400">{stats.pending}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Unsold (will be deleted):</span>
                    <span className="font-semibold text-red-400">{stats.unsold}</span>
                  </div>
                  {stats.sold > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Sold (will be skipped):</span>
                      <span className="font-semibold text-green-400">{stats.sold}</span>
                    </div>
                  )}
                  {stats.inAuction > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">In auction (will be skipped):</span>
                      <span className="font-semibold text-yellow-400">{stats.inAuction}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="mb-6 space-y-2">
                <label htmlFor="delete-confirm-name" className="block text-sm text-slate-300">
                  Type <span className="font-semibold text-white">{tournament?.name}</span> to confirm. A snapshot of the tournament is saved first.
                </label>
                <Input
                  id="delete-confirm-name"
                  value={deleteConfirmName}
                  onChange={(e) => setDeleteConfirmName(e.target.value)}
                  autoComplete="off"
                  disabled={isDeleting}
                />
              </div>

              <div className="flex gap-3">
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={() => setShowDeleteConfirm(false)}
                  disabled={isDeleting}
                >
                  Cancel
                </Button>
                <Button
                  className="flex-1 bg-red-600 hover:bg-red-700"
                  disabled={isDeleting || !deleteNameTyped}
                  onClick={async () => {
                    setIsDeleting(true);
                    try {
                      const result = await deleteAllPlayers({
                        tournamentId,
                        includesSold: false,
                        confirmName: deleteConfirmName,
                      });
                      toast.success(`Deleted ${result.deletedCount} players`, {
                        description: result.skippedCount > 0
                          ? `${result.skippedCount} players were skipped (sold/in auction)`
                          : undefined,
                      });
                      setShowDeleteConfirm(false);
                    } catch (error) {
                      toast.error(getErrorMessage(error, 'Failed to delete players'));
                    } finally {
                      setIsDeleting(false);
                    }
                  }}
                >
                  {isDeleting ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                      Deleting...
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-4 h-4 mr-2" />
                      Delete All
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}