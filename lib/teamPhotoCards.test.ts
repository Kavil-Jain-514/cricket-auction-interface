import { describe, expect, test } from "vitest";
import { teamPhotoCards, teamPhotoPages } from "./teamPhotoCards";
import type { TeamSheetEntry } from "./teamSheetEntries";

const single = (key: string, isCaptain = false): TeamSheetEntry => ({
  key,
  kind: "single",
  title: key,
  isCaptain,
  people: [{ photoKey: key, photoUrl: `https://img/${key}.jpg`, name: key, phoneNumber: "9876543210" }],
});

describe("teamPhotoCards", () => {
  test("a player is one card with only the name and photo", () => {
    expect(teamPhotoCards([single("Rohit")])).toEqual([{ name: "Rohit", photoUrl: "https://img/Rohit.jpg" }]);
  });

  test("the captain is marked", () => {
    expect(teamPhotoCards([single("Virat", true)])[0].name).toBe("Virat (C)");
  });

  test("a couple that registered together is one card with both names", () => {
    const couple: TeamSheetEntry = {
      key: "c",
      kind: "couple",
      title: "Ravi & Priya",
      isCaptain: false,
      people: [{ photoKey: "c", photoUrl: "https://img/c.jpg", name: "Male" }, { name: "Female" }],
    };
    expect(teamPhotoCards([couple])).toEqual([{ name: "Ravi & Priya", photoUrl: "https://img/c.jpg" }]);
  });

  test("a merged couple is a card each; only the first is the captain", () => {
    const merged: TeamSheetEntry = {
      key: "m",
      kind: "merged",
      title: "Arjun & Meera",
      isCaptain: true,
      people: [
        { photoKey: "m", photoUrl: "https://img/a.jpg", name: "Arjun" },
        { photoKey: "m:partner", name: "Meera" },
      ],
    };
    expect(teamPhotoCards([merged])).toEqual([
      { name: "Arjun (C)", photoUrl: "https://img/a.jpg" },
      { name: "Meera", photoUrl: undefined },
    ]);
  });
});

describe("teamPhotoPages", () => {
  test("every team starts on its own page and continues when full", () => {
    const pages = teamPhotoPages(
      [
        { name: "A", cards: ["1", "2", "3"] },
        { name: "B", cards: ["4"] },
      ],
      2,
    );
    expect(pages.map((p) => [p.team.name, p.cards, p.part, p.parts])).toEqual([
      ["A", ["1", "2"], 1, 2],
      ["A", ["3"], 2, 2],
      ["B", ["4"], 1, 1],
    ]);
  });

  test("a team without players has no page", () => {
    expect(teamPhotoPages([{ name: "A", cards: [] }], 9)).toEqual([]);
  });
});
