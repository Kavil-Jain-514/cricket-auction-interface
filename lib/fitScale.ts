// lib/fitScale.ts
/**
 * The largest scale in [min, max] (max defaults to 1), in `step`s down from max, at which
 * `heightAt(scale)` fits `available`; null when none does. Used to shrink the
 * team sheet onto one page (lib/generateTeamSheetPdf.ts).
 */
export function largestFittingScale(
  heightAt: (scale: number) => number,
  available: number,
  { min, max = 1, step = 0.02 }: { min: number; max?: number; step?: number },
): number | null {
  // Whole steps, so float drift never skips `min` or a fitting step.
  const steps = Math.round((max - min) / step);
  for (let i = 0; i <= steps; i++) {
    const scale = Math.round((max - i * step) * 1000) / 1000;
    if (heightAt(scale) <= available + 1e-9) return scale;
  }
  return null;
}
