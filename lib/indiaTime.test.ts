import { describe, expect, test } from "vitest";
import { formatAuctionClock, formatAuctionTime, fromIndiaInput, toIndiaInput } from "./indiaTime";

describe("auction time in India time", () => {
  test("formats evening, morning, noon and midnight", () => {
    expect(formatAuctionTime(Date.UTC(2027, 0, 10, 13, 30))).toBe("Sun 10 Jan 2027, 7:00 PM IST");
    expect(formatAuctionTime(Date.UTC(2027, 0, 10, 3, 35))).toBe("Sun 10 Jan 2027, 9:05 AM IST");
    expect(formatAuctionTime(Date.UTC(2027, 0, 10, 6, 30))).toBe("Sun 10 Jan 2027, 12:00 PM IST");
    // 18:30 UTC is already the next day in India.
    expect(formatAuctionTime(Date.UTC(2027, 0, 10, 18, 30))).toBe("Mon 11 Jan 2027, 12:00 AM IST");
  });

  test("the clock time alone, for the auction-day message", () => {
    expect(formatAuctionClock(Date.UTC(2027, 0, 10, 13, 30))).toBe("7:00 PM IST");
    expect(formatAuctionClock(Date.UTC(2027, 0, 10, 18, 30))).toBe("12:00 AM IST");
  });

  test("no time yet reads 'To be announced'", () => {
    expect(formatAuctionTime(undefined)).toBe("To be announced");
  });

  test("a date-time field value is read as India time, whatever the browser's zone", () => {
    expect(fromIndiaInput("2027-01-10T19:00")).toBe(Date.UTC(2027, 0, 10, 13, 30));
    expect(toIndiaInput(Date.UTC(2027, 0, 10, 13, 30))).toBe("2027-01-10T19:00");
    expect(toIndiaInput(undefined)).toBe("");
    expect(fromIndiaInput("")).toBeNull();
    expect(fromIndiaInput("not a date")).toBeNull();
  });
});
