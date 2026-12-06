import { describe, expect, test } from "vitest";
import { captainPdfEntries, type CaptainSourcePlayer, type CaptainSourceTeam } from "./captainPdfEntries";

const team = (name: string, extra: Partial<CaptainSourceTeam> = {}): CaptainSourceTeam => ({
  _id: `t-${name}`,
  name,
  ownerName: `${name} Owner`,
  colorPrimary: "#1d4ed8",
  ...extra,
});

const player = (id: string, extra: Partial<CaptainSourcePlayer> = {}): CaptainSourcePlayer => ({
  _id: id,
  name: `Player ${id}`,
  role: ["Batter"],
  battingBowlingHand: "Right-handed",
  ...extra,
});

describe("captainPdfEntries", () => {
  test("one entry per team with a captain, by team name, with the team's details", () => {
    const entries = captainPdfEntries(
      [
        team("Zebras", { captainName: "Zed", captainRole: "Bowler", captainHand: "Left", captainAge: 31 }),
        team("No Captain"),
        team("Avengers", { captainPlayerId: "p1", captainName: "Old name", sponsorName: "Acme", logoUrl: "a.png" }),
      ],
      [player("p1", { name: "Ravi", playerNumber: 4, age: 30, phoneNumber: "9876543210", photoUrl: "ravi.jpg" })],
    );
    expect(entries.map((e) => e.team.name)).toEqual(["Avengers", "Zebras"]);
    expect(entries[0]).toEqual({
      key: "t-Avengers",
      team: { name: "Avengers", ownerName: "Avengers Owner", sponsorName: "Acme", logoUrl: "a.png", colorPrimary: "#1d4ed8" },
      captain: {
        name: "Ravi", // the linked player's current details win over the team's copy
        photoUrl: "ravi.jpg",
        playerNumber: 4,
        age: 30,
        phoneNumber: "9876543210",
        role: ["Batter"],
        battingBowlingHand: "Right-handed",
        rankText: undefined,
      },
    });
  });

  test("a captain typed in by hand uses the team's captain fields", () => {
    const [entry] = captainPdfEntries([team("Zebras", { captainName: "Zed", captainRole: "Bowler", captainHand: "Left", captainAge: 31, captainPhotoUrl: "z.jpg" })], []);
    expect(entry.captain).toEqual({
      name: "Zed", photoUrl: "z.jpg", playerNumber: undefined, age: 31, phoneNumber: undefined,
      role: ["Bowler"], battingBowlingHand: "Left-handed", rankText: undefined,
    });
  });

  test("a linked captain whose player was deleted falls back to the team's copy", () => {
    const [entry] = captainPdfEntries([team("A", { captainPlayerId: "gone", captainName: "Kept", captainRole: "All-Rounder" })], []);
    expect(entry.captain).toMatchObject({ name: "Kept", role: ["All-Rounder"] });
  });

  test("couple tournaments give the captain couple's ranks", () => {
    const [entry] = captainPdfEntries(
      [team("A", { captainPlayerId: "c" })],
      [player("c", { name: "Ravi & Priya", ranking: 8.5, partner: { role: ["Bowler"], battingBowlingHand: "Right-handed", ranking: 8 } })],
      { couple: true },
    );
    expect(entry.captain.rankText).toBe("Male 8.5 + Female 8 = Couple rank 16.5");
  });
});
