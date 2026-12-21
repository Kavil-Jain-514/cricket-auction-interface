// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { CoupleMemberFields, entryToMember, memberToEntry } from "./CoupleMemberFields";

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
