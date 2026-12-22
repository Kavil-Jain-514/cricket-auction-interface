import { describe, expect, it } from "vitest";
import { teamPurseError } from "./teamPurseEdit";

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
