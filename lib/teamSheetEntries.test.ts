import { describe, expect, test } from "vitest";
import { buildTeamSheetEntries, type SheetSourcePlayer, type SheetSourceTeam } from "./teamSheetEntries";

const team: SheetSourceTeam = { _id: "teamA" };

const solo: SheetSourcePlayer = {
  _id: "p1",
  name: "Rohit Sharma",
  photoUrl: "https://img/rohit.jpg",
  age: 37,
  phoneNumber: "9876543210",
  tshirtSize: "L",
  jerseyNumber: 45,
  soldPrice: 250_000,
  teamId: "teamA",
};

const registeredCouple: SheetSourcePlayer = {
  _id: "c1",
  name: "Ravi & Priya",
  photoUrl: "https://img/couple.jpg",
  age: 30,
  phoneNumber: "9000000001",
  tshirtSize: "M",
  jerseyNumber: 7,
  soldPrice: 400_000,
  teamId: "teamA",
  partner: { age: 28, phoneNumber: "9000000002", tshirtSize: "S", jerseyNumber: 8 },
};

const mergedCouple: SheetSourcePlayer = {
  _id: "m1",
  name: "Arjun & Meera",
  photoUrl: "https://img/arjun.jpg",
  age: 33,
  phoneNumber: "9000000003",
  tshirtSize: "XL",
  jerseyNumber: 10,
  gender: "male",
  soldPrice: 300_000,
  teamId: "teamA",
  partner: {
    name: "Meera",
    photoUrl: "https://img/meera.jpg",
    gender: "female",
    age: 31,
    phoneNumber: "9000000004",
    tshirtSize: "S",
    jerseyNumber: 11,
  },
};

describe("buildTeamSheetEntries", () => {
  test("a solo player: one photo and their own details", () => {
    const [entry] = buildTeamSheetEntries(team, [solo, { ...solo, _id: "x", teamId: "teamB" }]);
    expect(entry).toEqual({
      key: "p1",
      kind: "single",
      title: "Rohit Sharma",
      isCaptain: false,
      soldPrice: 250_000,
      people: [
        {
          photoKey: "p1",
          photoUrl: "https://img/rohit.jpg",
          name: "Rohit Sharma",
          phoneNumber: "9876543210",
          age: 37,
          tshirtSize: "L",
          jerseyNumber: 45,
        },
      ],
    });
  });

  test("a couple that registered together: the couple photo once, each member's details", () => {
    const [entry] = buildTeamSheetEntries(team, [registeredCouple], { couple: true });
    expect(entry.kind).toBe("couple");
    expect(entry.title).toBe("Ravi & Priya");
    expect(entry.people).toEqual([
      { photoKey: "c1", photoUrl: "https://img/couple.jpg", name: "Male", phoneNumber: "9000000001", age: 30, tshirtSize: "M", jerseyNumber: 7 },
      { name: "Female", phoneNumber: "9000000002", age: 28, tshirtSize: "S", jerseyNumber: 8 },
    ]);
  });

  test("a merged couple: two people, each with their own photo, name and details", () => {
    const [entry] = buildTeamSheetEntries(team, [mergedCouple], { couple: true });
    expect(entry.kind).toBe("merged");
    expect(entry.title).toBe("Arjun & Meera");
    expect(entry.people).toEqual([
      { photoKey: "m1", photoUrl: "https://img/arjun.jpg", name: "Arjun", phoneNumber: "9000000003", age: 33, tshirtSize: "XL", jerseyNumber: 10 },
      { photoKey: "m1:partner", photoUrl: "https://img/meera.jpg", name: "Meera", phoneNumber: "9000000004", age: 31, tshirtSize: "S", jerseyNumber: 11 },
    ]);
  });

  test("a merged couple renamed since the merge falls back to the kept player's own name", () => {
    const renamed = { ...mergedCouple, name: "Team Spark", mergedFrom: { name: "Arjun" } };
    const [entry] = buildTeamSheetEntries(team, [renamed], { couple: true });
    expect(entry.people.map((p) => p.name)).toEqual(["Arjun", "Meera"]);
  });

  test("outside couple tournaments a partner is ignored", () => {
    const [entry] = buildTeamSheetEntries(team, [registeredCouple]);
    expect(entry.kind).toBe("single");
    expect(entry.people).toHaveLength(1);
  });

  test("captain first, then by sold price, highest first", () => {
    const cheap = { ...solo, _id: "p2", name: "Cheap", soldPrice: 100_000 };
    const entries = buildTeamSheetEntries({ ...team, captainPlayerId: "p2" }, [solo, cheap, mergedCouple], { couple: true });
    expect(entries.map((e) => [e.key, e.isCaptain])).toEqual([
      ["p2", true],
      ["m1", false],
      ["p1", false],
    ]);
  });

  test("a captain picked from players but not sold to the team is added", () => {
    const captain = { ...solo, _id: "cap", name: "Virat", teamId: undefined, soldPrice: undefined };
    const entries = buildTeamSheetEntries({ ...team, captainPlayerId: "cap" }, [solo, captain]);
    expect(entries[0]).toMatchObject({ key: "cap", isCaptain: true, title: "Virat" });
    expect(entries).toHaveLength(2);
  });

  test("a captain entered by hand uses the team's captain name, photo and age", () => {
    const [entry] = buildTeamSheetEntries(
      { ...team, captainName: "  MS Dhoni ", captainPhotoUrl: "https://img/msd.jpg", captainAge: 43 },
      [],
    );
    expect(entry).toEqual({
      key: "captain",
      kind: "single",
      title: "MS Dhoni",
      isCaptain: true,
      people: [{ photoKey: "captain", photoUrl: "https://img/msd.jpg", name: "MS Dhoni", age: 43 }],
    });
  });
});
