import { describe, expect, test } from "vitest";
import { largestFittingScale } from "./fitScale";

describe("largestFittingScale", () => {
  const height = (fixed: number, scaled: number) => (k: number) => fixed + scaled * k;

  test("full size when it already fits", () => {
    expect(largestFittingScale(height(50, 100), 200, { min: 0.6 })).toBe(1);
  });

  test("the largest step that fits when it doesn't", () => {
    // 50 + 200k <= 200  →  k <= 0.75
    expect(largestFittingScale(height(50, 200), 200, { min: 0.6, step: 0.05 })).toBeCloseTo(0.75);
  });

  test("null when even the smallest scale is too tall", () => {
    expect(largestFittingScale(height(50, 400), 200, { min: 0.6 })).toBeNull();
  });

  test("starts from `max` when given", () => {
    expect(largestFittingScale(height(50, 100), 200, { min: 0.5, max: 0.8 })).toBe(0.8);
  });
});
