import { describe, expect, it } from "vitest";
import { indicToLatin } from "./indicLatin";

describe("indicToLatin", () => {
  it.each([
    ["राहुल शर्मा", "Rahul Sharma"],
    ["अमित", "Amit"],
    ["कृष्ण मिश्रा", "Krishna Mishra"],
    ["गुप्त", "Gupta"],
    ["कमला", "Kamla"],
    ["कमल", "Kamal"],
    ["राजकुमार", "Rajkumar"],
    ["मनमोहन", "Manmohan"],
    ["सरला", "Sarla"],
    ["भरत", "Bharat"],
    ["नमन", "Naman"],
    ["अरविंद", "Arvind"],
    ["संजय", "Sanjay"],
    ["शंकर", "Shankar"],
    ["अंबानी", "Ambani"],
    ["हरप्रीत", "Harprit"],
    ["प्रकाश", "Prakash"],
    ["फ़रहान", "Farhan"],
    ["ज़ाकिर", "Zakir"],
    ["क", "Ka"],
  ])("Hindi: %s → %s", (name, latin) => expect(indicToLatin(name)).toBe(latin));

  it.each([
    ["પટેલ", "Patel"],
    ["શાહ", "Shah"],
    ["જીગ્નેશ દેસાઈ", "Jignesh Desai"],
    ["હાર્દિક પંડ્યા", "Hardik Pandya"],
  ])("Gujarati: %s → %s", (name, latin) => expect(indicToLatin(name)).toBe(latin));

  it.each([
    ["ਜਸਪ੍ਰੀਤ ਸਿੰਘ", "Jasprit Singh"],
    ["অমিত", "Amit"],
    ["முருகன்", "Murukan"],
    ["ലക്ഷ്മി", "Lakshmi"],
  ])("other Indian scripts: %s → %s", (name, latin) => expect(indicToLatin(name)).toBe(latin));

  it("leaves Latin text, digits and punctuation alone, and mixes", () => {
    expect(indicToLatin("Ravi & Priya")).toBe("Ravi & Priya");
    expect(indicToLatin("राहुल Sharma")).toBe("Rahul Sharma");
    expect(indicToLatin("टीम १")).toBe("Tim 1");
    expect(indicToLatin("अमित ❤️ काजल")).toBe("Amit ❤️ Kajal");
  });
});
