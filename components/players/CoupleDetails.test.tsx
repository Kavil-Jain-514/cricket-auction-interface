// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { CoupleDetails } from "./CoupleDetails";

const member = { role: ["Batter"], battingBowlingHand: "Right-handed" };

describe("CoupleDetails — couple rank", () => {
  test("a registered couple shows both ranks added up", () => {
    const html = renderToString(<CoupleDetails player={{ ...member, ranking: 8, partner: { ...member, ranking: 8.5 } }} />);
    expect(html).toContain("Couple rank");
    expect(html).toContain(">16.5<");
  });

  test("a merged couple adds up its two players' ranks too", () => {
    const html = renderToString(
      <CoupleDetails compact player={{ ...member, name: "Ravi & Arjun", ranking: 7.5, partner: { ...member, name: "Arjun", ranking: 9 } }} />,
    );
    expect(html).toContain(">16.5<");
  });

  test("no couple rank when a member's rank is missing", () => {
    const html = renderToString(<CoupleDetails player={{ ...member, ranking: 8, partner: { ...member } }} />);
    expect(html).not.toContain("Couple rank");
  });
});
