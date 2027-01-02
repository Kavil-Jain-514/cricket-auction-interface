// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { TitleSponsorBadge } from "./TitleSponsorBadge";

const LOGO = "https://res.cloudinary.com/demo/image/upload/acme.png";

describe("TitleSponsorBadge (live auction header)", () => {
  test("shows the title sponsor's logo, labelled, with the name as alt and tooltip", () => {
    const html = renderToString(
      <TitleSponsorBadge sponsors={[{ name: "Sunrise Bakery" }, { name: "Acme Steel", type: "Title Sponsor", logoUrl: LOGO }]} />,
    );
    expect(html).toContain("data-title-sponsor");
    expect(html).toContain("Title Sponsor");
    expect(html).toContain('alt="Acme Steel"');
    expect(html).toContain('title="Acme Steel"');
    expect(html).not.toContain("Sunrise Bakery");
  });

  test("renders nothing without a title sponsor or while loading", () => {
    expect(renderToString(<TitleSponsorBadge sponsors={[{ name: "Sunrise Bakery", type: "Co-Sponsor" }]} />)).toBe("");
    expect(renderToString(<TitleSponsorBadge sponsors={undefined} />)).toBe("");
  });
});
