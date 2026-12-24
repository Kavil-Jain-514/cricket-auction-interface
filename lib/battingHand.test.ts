// The public registration form makes the registrant choose a batting /
// bowling hand: nothing is pre-selected, and submit waits for a choice.
import { describe, expect, test } from "vitest";
import { chosenHand, HAND_OPTIONS, missingHandMessage } from "./battingHand";

describe("missingHandMessage", () => {
  test("null once every entry has a hand", () => {
    expect(missingHandMessage([{ hand: "Right-handed" }])).toBeNull();
    expect(missingHandMessage([{ who: "the male member", hand: "Left-handed" }, { who: "the female member", hand: "Right-handed" }])).toBeNull();
  });

  test("names the first entry still without one", () => {
    expect(missingHandMessage([{ hand: "" }])).toBe("Choose your batting / bowling hand");
    expect(missingHandMessage([{ who: "the male member", hand: "Right-handed" }, { who: "the female member", hand: "" }])).toBe(
      "Choose the female member's batting / bowling hand",
    );
  });
});

describe("chosenHand", () => {
  test("passes a chosen hand through, and never turns a blank into a default", () => {
    expect(chosenHand("Left-handed")).toBe("Left-handed");
    expect(() => chosenHand("")).toThrow(/batting \/ bowling hand/);
  });

  test("the options, in the order shown", () => {
    expect(HAND_OPTIONS).toEqual(["Right-handed", "Left-handed"]);
  });
});
