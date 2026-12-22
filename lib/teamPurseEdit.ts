import { formatCurrency } from './utils';
import { isWholeRupees } from '@/convex/bidRules';
import { MAX_BASE_PURSE } from '@/convex/validation';

/** The server's maximum (teams:setTeamPurses), ₹100 Cr. */
export const MAX_PURSE = MAX_BASE_PURSE;

/**
 * Why a team's purse can't be saved at `value`, or null. Mirrors the server
 * (teams:setTeamPurses), which stays the authority: above ₹0, whole rupees, at
 * most MAX_BASE_PURSE, and the purse plus the team's top-up or penalty must
 * still cover what it has spent.
 */
export function teamPurseError(
  team: { purseSpent: number; purseAdjustment?: number },
  value: number | undefined,
): string | null {
  if (value === undefined || value <= 0) return 'Enter an amount above ₹0';
  if (!isWholeRupees(value)) return 'Enter a whole number of rupees';
  if (value > MAX_PURSE) return 'At most ₹100Cr';
  if (value + (team.purseAdjustment ?? 0) < team.purseSpent) {
    return `Already spent ${formatCurrency(team.purseSpent)}${team.purseAdjustment ? ` (adjustment ${formatCurrency(team.purseAdjustment)})` : ''}`;
  }
  return null;
}
