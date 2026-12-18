import { describe, expect, it } from "vitest";
import { DIAGRAM_TYPES, canonicalType } from "../src/diagramTypes.js";

describe("diagram types", () => {
  it("says one name for one type", () => {
    expect(canonicalType("class-diagram")).toBe("class");
    expect(canonicalType("state-diagram-v2")).toBe("state");
    expect(canonicalType("railroad-abnf")).toBe("railroadabnf");
  });

  it("knows the types the Langium folders and the file map name", () => {
    for (const type of ["railroad", "architecture", "treemap", "radar", "git", "gitgraph"]) expect(DIAGRAM_TYPES.has(type), type).toBe(true);
    expect(DIAGRAM_TYPES.has("railroadabnf")).toBe(false);
  });
});
