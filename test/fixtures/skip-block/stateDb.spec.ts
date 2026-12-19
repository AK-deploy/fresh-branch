// The same shape as sequenceDiagram.spec.ts with the block not skipped: the proof's case runs and fails, as on the pin.
import { describe, expect, it } from "vitest";

describe("when parsing a stateDiagram", () => {
  it("adds a state", () => {
    expect(["A"]).toHaveLength(1);
  });
});

describe("when reading a note", () => {
  it("keeps the label of a note with a colon", () => {
    expect("a: b".split(":")).toEqual(["a: b"]);
  });
});
