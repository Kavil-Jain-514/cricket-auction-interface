// Auction times are shown and entered in India time (IST, UTC+5:30, no
// daylight saving). Plain arithmetic rather than Intl time zones, so the
// server and every browser read a time the same way.

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** e.g. "Sun 10 Jan 2027, 7:00 PM IST"; "To be announced" when not set. */
export function formatAuctionTime(auctionAt: number | undefined): string {
  if (auctionAt === undefined) return "To be announced";
  const d = new Date(auctionAt + IST_OFFSET_MS);
  const hour24 = d.getUTCHours();
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hour}:${pad(d.getUTCMinutes())} ${hour24 < 12 ? "AM" : "PM"} IST`;
}

/** Just the clock time, e.g. "7:00 PM IST" (the auction-day message). */
export function formatAuctionClock(auctionAt: number): string {
  const d = new Date(auctionAt + IST_OFFSET_MS);
  const hour24 = d.getUTCHours();
  const hour = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour}:${pad(d.getUTCMinutes())} ${hour24 < 12 ? "AM" : "PM"} IST`;
}

/** The value for an <input type="datetime-local"> showing this time in India. */
export function toIndiaInput(auctionAt: number | undefined): string {
  if (auctionAt === undefined) return "";
  const d = new Date(auctionAt + IST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** A datetime-local value, read as India time; null when empty or invalid. */
export function fromIndiaInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) - IST_OFFSET_MS;
}
