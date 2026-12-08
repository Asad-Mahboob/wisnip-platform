import { describe, expect, it } from "vitest";
import { codeText, definitionLead, isoDuration, summarize } from "../app/public/seo.server";

describe("text equivalents", () => {
  it("extracts authored prose from JSX without executing it", () => {
    const text = codeText({ language: "jsx", source: `
      const steps = ["not captured"];
      export default function Entry() {
        return <article><h1>Atom</h1><p>An atom is the smallest unit of a chemical element.</p>
          <span>Z</span><span>=</span><p>{"Electrons occupy quantum states around the nucleus."}</p>
          <button style={{ color: "red" }} onClick={() => { throw new Error("never runs"); }}>Reset atom</button></article>;
      }` });
    expect(text).toContain("An atom is the smallest unit of a chemical element.");
    expect(text).toContain("Electrons occupy quantum states around the nucleus.");
    expect(text).toContain("Reset atom");
    expect(text).not.toContain("Z");
    expect(text).not.toContain("red");
    expect(text).not.toContain("not captured");
  });

  it("prefers a definitional sentence for the lead", () => {
    const prose = ["Illustrative diameter ratio of 100,000:1. Actual ratios vary between atoms.", "Atom",
      "An atom is the smallest unit of a chemical element that retains its chemical identity."];
    expect(definitionLead("Atom", prose)).toBe(prose[2]);
    expect(definitionLead("Mole", ["Mole", "One mole contains exactly 6.022 × 10²³ elementary entities of a substance."]))
      .toContain("6.022");
  });

  it("summarises at a word boundary and formats real durations", () => {
    expect(summarize("word ".repeat(60), 40).length).toBeLessThanOrEqual(40);
    expect(summarize("word ".repeat(60), 40).endsWith("…")).toBe(true);
    expect(isoDuration(3424 / 30)).toBe("PT1M54S");
    expect(isoDuration(0)).toBeUndefined();
  });
});
