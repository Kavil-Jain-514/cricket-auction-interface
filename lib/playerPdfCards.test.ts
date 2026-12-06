import { describe, expect, test } from "vitest";
import { pdfPlayerCards, type PdfSourcePlayer } from "./playerPdfCards";

const solo = (id: string, name: string, extra: Partial<PdfSourcePlayer> = {}): PdfSourcePlayer => ({
  _id: id,
  name,
  role: ["Batter"],
  battingBowlingHand: "Right-handed",
  ...extra,
});

const merged = (id: string, number: number): PdfSourcePlayer =>
  solo(id, "Ravi & Arjun", {
    playerNumber: number,
    photoUrl: "ravi.jpg",
    age: 30,
    phoneNumber: "9876543210",
    ranking: 8,
    partner: {
      name: "Arjun",
      photoUrl: "arjun.jpg",
      age: 28,
      phoneNumber: "9123456780",
      role: ["Bowler"],
      battingBowlingHand: "Left-handed",
      ranking: 9,
    },
  });

describe("pdfPlayerCards", () => {
  test("a solo player is one card with their own details and ranking", () => {
    expect(pdfPlayerCards([solo("a", "Meera", { playerNumber: 3, ranking: 10, photoUrl: "m.jpg" })], 3)).toEqual([
      {
        key: "a", playerId: "a", name: "Meera", photoUrl: "m.jpg", playerNumber: 3, age: undefined, phoneNumber: undefined,
        role: ["Batter"], battingBowlingHand: "Right-handed", ranking: 10, merged: false,
      },
    ]);
  });

  test("a merged couple is two cards, each player's own details, same number, tagged merged", () => {
    const [first, second] = pdfPlayerCards([merged("c", 5)], 3);
    expect(first).toMatchObject({
      key: "c", playerId: "c", name: "Ravi", photoUrl: "ravi.jpg", playerNumber: 5, age: 30, phoneNumber: "9876543210",
      role: ["Batter"], battingBowlingHand: "Right-handed", ranking: 8, merged: true,
    });
    expect(second).toMatchObject({
      key: "c:partner", playerId: "c", name: "Arjun", photoUrl: "arjun.jpg", playerNumber: 5, age: 28, phoneNumber: "9123456780",
      role: ["Bowler"], battingBowlingHand: "Left-handed", ranking: 9, merged: true,
    });
  });

  test("a merged pair always sits side by side: it never starts in the last column", () => {
    const cells = pdfPlayerCards([solo("a", "A"), solo("b", "B"), merged("c", 3), solo("d", "D")], 3);
    // Row 1: A, B, (empty) — Row 2: Ravi, Arjun, D
    expect(cells.map((c) => c?.name ?? null)).toEqual(["A", "B", null, "Ravi", "Arjun", "D"]);
  });

  test("a couple that registered together stays one card (the form doesn't record a second name or photo)", () => {
    const cells = pdfPlayerCards([solo("r", "Ravi & Priya", { partner: { role: ["Bowler"], battingBowlingHand: "Left-handed" } })], 3);
    expect(cells).toHaveLength(1);
    expect(cells[0]).toMatchObject({ name: "Ravi & Priya", merged: false });
  });

  test("a renamed merged couple still gives the first player a name", () => {
    const renamed = { ...merged("c", 1), name: "Team Ravi" };
    expect(pdfPlayerCards([renamed], 3)[0]).toMatchObject({ name: "Team Ravi" });
  });
});

describe("pdfPlayerCards — couple tournaments (2 per row)", () => {
  const couple = (id: string, number: number, ranks: [number, number] = [8, 8.5]) =>
    solo(id, `Couple ${id}`, { playerNumber: number, ranking: ranks[0], partner: { role: ["Bowler"], battingBowlingHand: "Right-handed", ranking: ranks[1] } });
  const names = (cells: ReturnType<typeof pdfPlayerCards>) => cells.map((c) => c?.name ?? null);

  test("registered couples first, then merged couples (one per row), then solos, by player number", () => {
    const cells = pdfPlayerCards(
      [solo("s", "Meera", { playerNumber: 1, ranking: 9 }), merged("m", 2), couple("b", 4), couple("a", 3), couple("c", 5)],
      2,
      { couple: true },
    );
    expect(names(cells)).toEqual([
      "Couple a", "Couple b",
      "Couple c", null, // the merged pair starts its own row
      "Ravi", "Arjun",
      "Meera",
    ]);
  });

  test("solos share rows two at a time and start a new row after the couples", () => {
    const cells = pdfPlayerCards([couple("a", 1), solo("x", "X", { playerNumber: 2 }), solo("y", "Y", { playerNumber: 3 })], 2, { couple: true });
    expect(names(cells)).toEqual(["Couple a", null, "X", "Y"]);
  });

  test("cards give each member's own rank and the couple's combined rank", () => {
    const cells = pdfPlayerCards([couple("a", 1, [8, 8.5]), merged("m", 2), solo("s", "Meera", { playerNumber: 3, ranking: 9.5 })], 2, { couple: true });
    const byName = Object.fromEntries(cells.filter((c) => c !== null).map((c) => [c.name, c.rankText]));
    expect(byName).toEqual({
      "Couple a": "Male 8 + Female 8.5 = Couple rank 16.5",
      Ravi: "Rank 8  |  Couple rank 17",
      Arjun: "Rank 9  |  Couple rank 17",
      Meera: "Rank 9.5",
    });
  });

  test("a registered couple missing a member's rank still shows the rank it has", () => {
    const cells = pdfPlayerCards([solo("a", "Couple a", { playerNumber: 1, ranking: 9, partner: { role: ["Bowler"], battingBowlingHand: "Right-handed" } })], 2, { couple: true });
    expect(cells[0]?.rankText).toBe("Male 9");
  });

  test("standard tournaments keep their order and show no rank", () => {
    const cells = pdfPlayerCards([solo("b", "B", { playerNumber: 2, ranking: 8 }), solo("a", "A", { playerNumber: 1 })], 3);
    expect(cells.map((c) => [c?.name, c?.rankText])).toEqual([["B", undefined], ["A", undefined]]);
  });
});
