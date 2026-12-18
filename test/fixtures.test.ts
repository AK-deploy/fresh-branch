import { describe, expect, it } from "vitest";
import { fixtureChangesOutside } from "../src/fixtures.js";

describe("fixtureChangesOutside", () => {
  const type = "quadrant-chart";

  it("lists changed hashes outside the diagram type, once, in order", () => {
    const hashes = [
      { path: "e2e/diagrams/quadrant-chart/a.json", before: "1", after: "2" },
      { path: "e2e/diagrams/flowchart/b.json", before: "1", after: "2" },
      { path: "e2e/diagrams/flowchart/b.json", before: "2", after: "3" },
      { path: "e2e/diagrams/quadrant-chart-extra/c.json", before: "", after: "9" },
      { path: "./e2e/diagrams/quadrant-chart/d.json", before: "1", after: "2" },
      { path: "docs/e.json", before: "5", after: "" },
    ];
    expect(fixtureChangesOutside(hashes, type)).toEqual([
      "e2e/diagrams/flowchart/b.json",
      "e2e/diagrams/quadrant-chart-extra/c.json",
      "docs/e.json",
    ]);
  });

  it("ignores unchanged hashes", () => {
    expect(fixtureChangesOutside([{ path: "e2e/diagrams/flowchart/b.json", before: "1", after: "1" }], type)).toEqual([]);
  });

  it("treats everything as outside for an unusable diagram type", () => {
    const hashes = [{ path: "e2e/diagrams/a/b.json", before: "1", after: "2" }];
    expect(fixtureChangesOutside(hashes, "")).toEqual(["e2e/diagrams/a/b.json"]);
    expect(fixtureChangesOutside(hashes, "a/b")).toEqual(["e2e/diagrams/a/b.json"]);
  });

  it("returns nothing for no hashes", () => {
    expect(fixtureChangesOutside([], type)).toEqual([]);
  });
});
