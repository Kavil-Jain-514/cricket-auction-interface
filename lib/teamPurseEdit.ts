import { formatCurrency } from './utils';

export const MAX_PURSE = 1_000_000_000; // ₹100 Cr, as MAX_BASE_PURSE on the server

/**
 * Why a team's purse can't be saved at `value`, or null. Like the server
 * (teams:setTeamPurses), it counts the team's top-up or penalty: the purse
 * plus the adjustment must still cover what the team has spent.
 */
export function teamPurseError(
  team: { purseSpent: number; purseAdjustment?: number },
  value: number | undefined,
): string | null {
  if (value === undefined || value <= 0) return 'Enter an amount above ₹0';
  if (value > MAX_PURSE) return 'At most ₹100Cr';
  if (value + (team.purseAdjustment ?? 0) < team.purseSpent) {
    return `Already spent ${formatCurrency(team.purseSpent)}${team.purseAdjustment ? ` (adjustment ${formatCurrency(team.purseAdjustment)})` : ''}`;
  }
  return null;
}
