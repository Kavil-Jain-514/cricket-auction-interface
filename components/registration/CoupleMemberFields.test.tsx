// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { CoupleMemberFields, EMPTY_MEMBER, EMPTY_REGISTRATION_MEMBER, entryToMember, memberToEntry } from "./CoupleMemberFields";

const partner = { phoneNumber: "9123456780", battingBowlingHand: "Right-handed" as const, ranking: 9 };

describe("editing a couple member", () => {
  test("a merged couple's partner keeps every playing style", () => {
    const member = entryToMember({ ...partner, name: "Priya", role: ["Batter", "Wicket Keeper"] });
    expect(memberToEntry(member).role).toEqual(["Batter", "Wicket Keeper"]);
    const html = renderToString(<CoupleMemberFields title="Priya" idPrefix="p" value={member} onChange={() => {}} />);
    expect(html).toContain("Wicket Keeper");
    expect(html.match(/aria-pressed="true"[^>]*>(?:<svg.*?<\/svg>)?(Batter|Wicket Keeper)/g)).toHaveLength(2);
  });

  test("a couple that registered together still has one type", () => {
    const member = entryToMember({ ...partner, role: ["Bowler"] });
    expect(memberToEntry(member).role).toEqual(["Bowler"]);
    const html = renderToString(<CoupleMemberFields title="Female" idPrefix="p" value={member} onChange={() => {}} />);
    expect(html).not.toContain("Wicket Keeper");
  });
});

describe("the batting / bowling hand", () => {
  const handButtons = (html: string) => html.match(/<button[^>]*aria-pressed="(true|false)"[^>]*>(Right-handed|Left-handed)</g) ?? [];

  test("a registration starts with neither hand chosen, and says it is required", () => {
    expect(EMPTY_REGISTRATION_MEMBER.battingBowlingHand).toBe("");
    const html = renderToString(
      <CoupleMemberFields title="Male" idPrefix="m" value={EMPTY_REGISTRATION_MEMBER} onChange={() => {}} required={{ hand: true }} />,
    );
    expect(handButtons(html)).toHaveLength(2);
    expect(handButtons(html).every((b) => b.includes('aria-pressed="false"'))).toBe(true);
    expect(html).toContain("Batting / bowling hand *");
  });

  test("a blank hand is never sent as a default", () => {
    expect(() => memberToEntry(EMPTY_REGISTRATION_MEMBER)).toThrow(/batting \/ bowling hand/);
    expect(memberToEntry({ ...EMPTY_REGISTRATION_MEMBER, battingBowlingHand: "Left-handed" }).battingBowlingHand).toBe("Left-handed");
  });

  test("organiser forms keep their Right-handed default", () => {
    expect(EMPTY_MEMBER.battingBowlingHand).toBe("Right-handed");
    expect(memberToEntry(EMPTY_MEMBER).battingBowlingHand).toBe("Right-handed");
  });
});
