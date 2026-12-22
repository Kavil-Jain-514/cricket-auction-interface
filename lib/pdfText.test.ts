import { describe, expect, it } from "vitest";
import { pdfSafeText } from "./pdfText";

describe("pdfSafeText", () => {
  it("drops emoji between couple names and tidies the spaces", () => {
    expect(pdfSafeText("AMIT ❤️ KAJAL")).toBe("AMIT KAJAL");
    expect(pdfSafeText("RAHUL ❤️SHWETA")).toBe("RAHUL SHWETA");
    expect(pdfSafeText("Lakhwala Legends🏏🔥")).toBe("Lakhwala Legends");
    expect(pdfSafeText("Team 👨‍👩‍👧 Rockers")).toBe("Team Rockers");
  });

  it("keeps plain text, punctuation and Latin-1 letters as they are", () => {
    expect(pdfSafeText("Purav & Jolly Shah")).toBe("Purav & Jolly Shah");
    expect(pdfSafeText("Kirti - Dr. Vijay")).toBe("Kirti - Dr. Vijay");
    expect(pdfSafeText("José Müller")).toBe("José Müller");
  });

  it("turns typographic punctuation into plain ASCII", () => {
    expect(pdfSafeText("Rakesh – Vasudha’s “XI”…")).toBe("Rakesh - Vasudha's \"XI\"...");
  });

  it("strips accents the font cannot draw and drops other scripts", () => {
    expect(pdfSafeText("Śiva Ākash")).toBe("Siva Akash");
    expect(pdfSafeText("Ли Wei 李")).toBe("Wei");
  });

  it("writes Hindi and Gujarati names in Latin letters instead of leaving them blank", () => {
    expect(pdfSafeText("राहुल Sharma")).toBe("Rahul Sharma");
    expect(pdfSafeText("અમિત ❤️ કાજલ")).toBe("Amit Kajal");
  });

  it("passes through empty and missing values", () => {
    expect(pdfSafeText("")).toBe("");
    expect(pdfSafeText(undefined)).toBe("");
  });
});
