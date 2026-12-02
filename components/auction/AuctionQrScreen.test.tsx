// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { AuctionQrScreen, auctionViewerUrl } from "./AuctionQrScreen";

describe("auctionViewerUrl", () => {
  test("is the public auction page for the room", () => {
    expect(auctionViewerUrl("https://bid11pro.com", "room123")).toBe("https://bid11pro.com/auction/room123");
  });
});

describe("AuctionQrScreen", () => {
  test("full screen, with a scan prompt and the link written out", () => {
    const html = renderToString(<AuctionQrScreen url="https://bid11pro.com/auction/room123" />);
    expect(html).toContain("data-auction-qr");
    expect(html).toContain("min-h-dvh");
    expect(html).toContain("Scan to watch the auction live");
    expect(html).toContain("https://bid11pro.com/auction/room123");
    expect(html).toContain("Copy link");
  });

  test("shows the tournament name and logo when given", () => {
    const LOGO = "https://res.cloudinary.com/demo/image/upload/cup.png";
    const html = renderToString(
      <AuctionQrScreen url="https://bid11pro.com/auction/room123" tournament={{ name: "Mewar Premier League", logoUrl: LOGO }} />,
    );
    expect(html).toContain("Mewar Premier League");
    expect(html).toContain("cup.png");
    expect(html.indexOf("Mewar Premier League")).toBeLessThan(html.indexOf("Scan to watch"));
  });

  test("no tournament: no name or logo, still the QR screen", () => {
    const html = renderToString(<AuctionQrScreen url="https://bid11pro.com/auction/room123" />);
    expect(html).not.toContain("data-qr-tournament");
    expect(html).toContain("Scan to watch the auction live");
  });
});
