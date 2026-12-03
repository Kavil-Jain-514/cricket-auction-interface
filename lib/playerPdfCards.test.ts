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
