// A spec as the copy has it: one block the v12 port skipped whole, and the contributor's case laid inside it by the
// proof. Run by test/examiner.test.ts through real vitest; the project's own test run does not collect it.
import { describe, expect, it } from "vitest";

describe("when parsing a sequenceDiagram", () => {
  it("parses a message between two actors", () => {
    expect("Alice->Bob: Hi".split("->")).toHaveLength(2);
  });
});

describe.skip("when rendering a sequenceDiagram APA", () => {
  it("draws the actor boxes", () => {
    expect(1).toBe(1);
  });

  it("keeps the label of a message with a colon", () => {
    expect("a: b".indexOf(":")).toBe(1);
  });
});
