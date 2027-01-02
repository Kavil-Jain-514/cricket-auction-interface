import { describe, expect, test } from "vitest";
import { isTitleSponsor, splitTitleSponsors } from "./sponsors";

describe("title sponsor", () => {
  test("a type with the word 'title' marks the title sponsor, in any case", () => {
    for (const type of ["Title Sponsor", "title sponsor", "TITLE PARTNER", "Title", " Title Sponsor "]) {
      expect(isTitleSponsor({ type })).toBe(true);
    }
  });

  test("other types, a word merely containing 'title', or no type are not", () => {
    for (const type of ["Co-Sponsor", "Powered By", "Subtitle Partner", "Titled", "", undefined]) {
      expect(isTitleSponsor({ type })).toBe(false);
    }
  });

  test("splits title sponsors from the rest, each keeping the organiser's order", () => {
    const sponsors = [
      { name: "A", type: "Co-Sponsor" },
      { name: "T1", type: "Title Sponsor" },
      { name: "B" },
      { name: "T2", type: "Title Partner" },
    ];
    const { title, others } = splitTitleSponsors(sponsors);
    expect(title.map((s) => s.name)).toEqual(["T1", "T2"]);
    expect(others.map((s) => s.name)).toEqual(["A", "B"]);
  });
});
