import { describe, expect, it } from "vitest";
import { MAX_PURSE, teamPurseError } from "./teamPurseEdit";
import { MAX_BASE_PURSE } from "@/convex/validation";

const team = (purseSpent: number, purseAdjustment?: number) => ({ purseSpent, purseAdjustment });

describe("teamPurseError (P3-9)", () => {
  it("counts a top-up: a team that spent more than its purse thanks to a top-up can still be saved", () => {
    // ₹10L purse + ₹2L top-up, ₹11L spent.
    expect(teamPurseError(team(1_100_000, 200_000), 1_000_000)).toBeNull();
    expect(teamPurseError(team(1_100_000, 200_000), 800_000)).toMatch(/spent ₹11/);
  });

  it("counts a penalty against the purse", () => {
    expect(teamPurseError(team(900_000, -200_000), 1_000_000)).toMatch(/spent/);
    expect(teamPurseError(team(800_000, -200_000), 1_000_000)).toBeNull();
  });

  it("refuses empty, zero and over the maximum", () => {
    expect(teamPurseError(team(0), undefined)).toMatch(/above ₹0/);
    expect(teamPurseError(team(0), 0)).toMatch(/above ₹0/);
    expect(teamPurseError(team(0), 1_000_000_001)).toMatch(/100Cr/);
  });
});

// AUDIT 2026-12 F-09: the form refuses exactly what teams:setTeamPurses refuses.
describe("teamPurseError matches the server", () => {
  it("uses the server's maximum, not a copy", () => {
    expect(MAX_PURSE).toBe(MAX_BASE_PURSE);
    expect(teamPurseError(team(0), MAX_BASE_PURSE)).toBeNull();
    expect(teamPurseError(team(0), MAX_BASE_PURSE + 1)).toMatch(/100Cr/);
  });

  it("refuses a purse that isn't whole rupees, as the server does", () => {
    expect(teamPurseError(team(0), 1_000_000.5)).toMatch(/whole number of rupees/);
    expect(teamPurseError(team(0), 1_000_000)).toBeNull();
  });
});
