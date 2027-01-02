// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { SponsorBand } from "./SponsorBand";

const LOGO = "https://res.cloudinary.com/demo/image/upload/acme.png";

describe("SponsorBand", () => {
  test("shows the sponsor type above the logo and the name below it, with the name as alt and title", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Acme Steel", type: "Co-Sponsor", logoUrl: LOGO }]} />);
    const type = html.indexOf(">Co-Sponsor</");
    const caption = html.indexOf(">Acme Steel</");
    expect(type).toBeGreaterThan(-1);
    expect(type).toBeLessThan(html.indexOf("<img"));
    expect(caption).toBeGreaterThan(html.indexOf("<img"));
    expect(html).toContain('title="Acme Steel"');
    expect(html).toContain('alt="Acme Steel logo"');
  });

  test("escapes sponsor names", () => {
    const name = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const html = renderToString(<SponsorBand sponsors={[{ name, logoUrl: LOGO }]} />);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
  });

  test("a sponsor without a logo gets a monogram, not the name twice", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Bright Lights" }]} />);
    expect(html.match(/Bright Lights</g)).toHaveLength(1);
    expect(html).toContain(">BL<");
  });

  test("a blank name shows no caption and never 'undefined'", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "  ", logoUrl: LOGO }]} />);
    expect(html).not.toContain("undefined");
    expect(html).not.toContain("<p");
    expect(html).toContain('alt="Sponsor logo"');
  });

  test("no type: nothing above the logo, and never 'undefined'", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Acme Steel", logoUrl: LOGO }]} />);
    expect(html).not.toContain("undefined");
    expect(html.indexOf("<p")).toBeGreaterThan(html.indexOf("<img"));
  });

  test("the title sponsor comes first in its own large gold-framed tile, before 'Supported by' and the rest", () => {
    const html = renderToString(
      <SponsorBand
        sponsors={[
          { name: "Sunrise Bakery", type: "Co-Sponsor", logoUrl: LOGO },
          { name: "Acme Steel", type: "Title Sponsor", logoUrl: LOGO },
        ]}
      />,
    );
    const featured = html.indexOf("data-title-sponsor");
    expect(featured).toBeGreaterThan(-1);
    expect(html.match(/data-title-sponsor/g)).toHaveLength(1);
    expect(featured).toBeLessThan(html.indexOf(">Acme Steel</"));
    expect(html.indexOf(">Acme Steel</")).toBeLessThan(html.indexOf("Supported by"));
    expect(html.indexOf("Supported by")).toBeLessThan(html.indexOf(">Sunrise Bakery</"));
  });

  test("only a title sponsor: no 'Supported by' heading", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Acme Steel", type: "Title Sponsor", logoUrl: LOGO }]} />);
    expect(html).toContain("data-title-sponsor");
    expect(html).not.toContain("Supported by");
  });

  test("no title sponsor: no featured tile", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Acme Steel", type: "Co-Sponsor", logoUrl: LOGO }]} />);
    expect(html).not.toContain("data-title-sponsor");
    expect(html).toContain("Supported by");
  });

  test("a single sponsor is centred, with its heading", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "Acme Steel", type: "Co-Sponsor", logoUrl: LOGO }]} />);
    expect(html).toContain("data-single-sponsor");
    expect(html).toMatch(/<ul[^>]*class="[^"]*justify-center/);
    expect(html).not.toContain("sm:text-left");
  });

  test("a title sponsor plus one other: the other is centred too", () => {
    const html = renderToString(
      <SponsorBand sponsors={[{ name: "Acme Steel", type: "Title Sponsor", logoUrl: LOGO }, { name: "Sunrise Bakery", logoUrl: LOGO }]} />,
    );
    expect(html).toContain("data-single-sponsor");
  });

  test("several sponsors keep the swipeable row and grid", () => {
    const html = renderToString(<SponsorBand sponsors={[{ name: "A", logoUrl: LOGO }, { name: "B", logoUrl: LOGO }]} />);
    expect(html).not.toContain("data-single-sponsor");
    expect(html).toContain("sm:grid");
  });

  test("renders nothing without sponsors", () => {
    expect(renderToString(<SponsorBand sponsors={[]} />)).toBe("");
  });
});
