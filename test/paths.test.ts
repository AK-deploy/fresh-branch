import { describe, expect, it } from "vitest";
import { gateForbidden, normalizePath, proofPathsOk } from "../src/paths.js";

describe("normalizePath", () => {
  it("resolves dots, backslashes and leading slashes", () => {
    expect(normalizePath("./a/./b/../c.ts")).toBe("a/c.ts");
    expect(normalizePath("a\\b.ts")).toBe("a/b.ts");
    expect(normalizePath("/a/b.ts")).toBe("a/b.ts");
  });
});

describe("proofPathsOk", () => {
  const type = "quadrant-chart";

  it("accepts spec files at any depth, conformance sources and nightly-check files", () => {
    expect(
      proofPathsOk(
        [
          "packages/mermaid/src/diagrams/quadrant-chart/parser/quadrant.jison.spec.ts",
          "top.spec.ts",
          "packages/conformance/src/quadrant-chart/case.ts",
          "e2e/diagrams/quadrant-chart/nightly-check/a/b.json",
        ],
        type,
      ),
    ).toBe(true);
  });

  it("accepts an empty list", () => {
    expect(proofPathsOk([], type)).toBe(true);
  });

  it("rejects the parser itself, other types, config and look-alikes", () => {
    for (const path of [
      "packages/mermaid/src/diagrams/quadrant-chart/parser/quadrant.jison",
      "packages/conformance/src/flowchart/case.ts",
      "packages/conformance/src/quadrant-chart",
      "packages/conformance/src/quadrant-chart-extra/case.ts",
      "e2e/diagrams/flowchart/nightly-check/a.json",
      "e2e/diagrams/quadrant-chart/other/a.json",
      "a.spec.tsx",
      "xspec.ts",
      ".changeset/a.md",
      "../outside.spec.ts",
      "",
    ]) {
      expect(proofPathsOk([path], type), path).toBe(false);
    }
  });

  it("rejects a path that climbs out of an allowed folder", () => {
    expect(proofPathsOk(["packages/conformance/src/quadrant-chart/../../../../.github/x.yml"], type)).toBe(false);
  });

  it("rejects when one of many paths is bad", () => {
    expect(proofPathsOk(["a.spec.ts", "src/real.ts"], type)).toBe(false);
  });

  it("rejects an unusable diagram type", () => {
    for (const bad of ["", ".", "..", "a/b", "a\\b"]) expect(proofPathsOk(["a.spec.ts"], bad)).toBe(false);
  });
});

describe("gateForbidden", () => {
  it("lists workflow, e2e, Sonar and hashing paths in the order given", () => {
    const files = [
      "src/ok.ts",
      ".github/workflows/ci.yml",
      "e2e/playwright/a.spec.ts",
      "e2e/diagrams/quadrant-chart/other.json",
      "sonar-project.properties",
      "sub/sonar-project.properties",
      "packages/dev/src/cli/visual-hashes.ts",
      "packages/dev/src/cli/visual-scope.ts",
      "packages/dev/src/cli/other.ts",
    ];
    expect(gateForbidden(files)).toEqual([
      ".github/workflows/ci.yml",
      "e2e/playwright/a.spec.ts",
      "e2e/diagrams/quadrant-chart/other.json",
      "sonar-project.properties",
      "sub/sonar-project.properties",
      "packages/dev/src/cli/visual-hashes.ts",
      "packages/dev/src/cli/visual-scope.ts",
    ]);
  });

  it("lets nightly-check folders through but not the folder bar", () => {
    expect(gateForbidden(["e2e/diagrams/flowchart/nightly-check/a.json", "e2e/diagrams/flowchart/nightly-check", "e2e/diagrams/nightly-check/a.json", "e2e"])).toEqual([
      "e2e/diagrams/flowchart/nightly-check",
      "e2e/diagrams/nightly-check/a.json",
      "e2e",
    ]);
  });

  it("catches traversal and odd spellings", () => {
    expect(gateForbidden(["./.github/a.yml", "src/../.github/a.yml", "../x", ".github", "e2e/diagrams/t/nightly-check/../../x.json", "."])).toHaveLength(6);
  });

  it("returns nothing for clean files", () => {
    expect(gateForbidden(["a.spec.ts", "packages/mermaid/src/x.ts"])).toEqual([]);
  });
});
