// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { PlayerPhotos } from "./PlayerPhotos";

const RAVI = "https://res.cloudinary.com/demo/image/upload/v1/cricket-auction/players/ravi.jpg";
const ARJUN = "https://res.cloudinary.com/demo/image/upload/v1/cricket-auction/players/arjun.jpg";

describe("PlayerPhotos", () => {
  test("a merged couple shows both players' photos, each with its name", () => {
    const html = renderToString(
      <PlayerPhotos player={{ name: "Ravi & Arjun", photoUrl: RAVI, partner: { name: "Arjun", photoUrl: ARJUN } }} size="3xl" />,
    );
    expect(html).toContain("data-couple-photos");
    expect(html).toContain("ravi.jpg");
    expect(html).toContain("arjun.jpg");
    expect(html).toContain('alt="Ravi"');
    expect(html).toContain('alt="Arjun"');
    expect(html).toContain(">Ravi</span>");
    expect(html).toContain(">Arjun</span>");
  });

  test("a merged partner without a photo gets their initials, not a blank half", () => {
    const html = renderToString(<PlayerPhotos player={{ name: "Ravi & Arjun", photoUrl: RAVI, partner: { name: "Arjun" } }} size="2xl" />);
    expect(html).toContain("ravi.jpg");
    expect(html).toContain(">A</div>");
  });

  test("both faces stay visible: each half shows its square face crop whole, never trimmed to the narrow half", () => {
    const html = renderToString(
      <PlayerPhotos player={{ name: "Ravi & Arjun", photoUrl: RAVI, partner: { name: "Arjun", photoUrl: "https://lh3.googleusercontent.com/d/arjun" } }} size="lg" />,
    );
    expect(html).toContain("g_auto:faces,ar_1:1");
    expect(html).not.toContain("ar_0.5");
    expect(html.match(/data-photo-fit="whole"/g)).toHaveLength(2);
  });

  test("small boxes show the two photos without names", () => {
    const html = renderToString(
      <PlayerPhotos player={{ name: "Ravi & Arjun", photoUrl: RAVI, partner: { name: "Arjun", photoUrl: ARJUN } }} size="lg" />,
    );
    expect(html).toContain("arjun.jpg");
    expect(html).not.toContain(">Arjun</span>");
  });

  test("a solo player, or a couple that registered together, is one photo as before", () => {
    for (const player of [
      { name: "Ravi", photoUrl: RAVI },
      { name: "Ravi & Priya", photoUrl: RAVI, partner: {} }, // registered together: no partner name or photo
    ]) {
      const html = renderToString(<PlayerPhotos player={player} size="3xl" />);
      expect(html).not.toContain("data-couple-photos");
      expect(html.match(/<img /g)).toHaveLength(1);
    }
  });
});
