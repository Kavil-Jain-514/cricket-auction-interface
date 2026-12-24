// @vitest-environment node
import { describe, expect, test } from "vitest";
import { renderToString } from "react-dom/server";
import { RegistrationSteps } from "./RegistrationSteps";

/** A step's name followed by the screen-reader "(done)". */
const doneStep = (name: string) => new RegExp(`${name}<span class="sr-only"> \\(done\\)</span>`);

describe("RegistrationSteps", () => {
  test("on the form: step 1 of 2 is current, and the payment step shows the fee", () => {
    const html = renderToString(<RegistrationSteps current={1} done={false} fee={200} />);
    expect(html).toContain("Step 1 of 2");
    expect(html).toContain("Your details");
    expect(html).toContain("Pay ₹200");
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html.indexOf('aria-current="step"')).toBeLessThan(html.indexOf("Your details"));
    expect(html.indexOf('aria-current="step"')).toBeGreaterThan(html.indexOf("Step 1 of 2"));
    expect(html).not.toContain("(done)");
  });

  test("on the payment screen: step 2 is current and step 1 is marked complete", () => {
    const html = renderToString(<RegistrationSteps current={2} done={false} fee={200} />);
    expect(html).toContain("Step 2 of 2");
    expect(html.indexOf('aria-current="step"')).toBeGreaterThan(html.indexOf("Your details"));
    expect(html).toMatch(doneStep("Your details"));
    expect(html).not.toMatch(doneStep("Pay ₹200"));
  });

  test("once paid, both steps are complete and none is current", () => {
    const html = renderToString(<RegistrationSteps current={2} done fee={200} />);
    expect(html).not.toContain('aria-current="step"');
    expect(html).toContain("All steps done");
    expect(html).toMatch(doneStep("Your details"));
    expect(html).toMatch(doneStep("Pay ₹200"));
  });
});
