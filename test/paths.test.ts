import { describe, expect, it } from "vitest";
import { gateForbidden, isCheckTooling, normalizePath, proofPathsOk, scriptsChanged, suppressionsPruned, toolingForbidden, toolingSentence } from "../src/paths.js";

describe("check tooling", () => {
  it("names the tools, the eslint, vitest and tsconfig files, wherever they are", () => {
    for (const path of ["tools/workspace/check-generated-cli.ts", "./tools", "eslint.config.js", "packages/a/eslint.config.mjs", "vitest.config.ts", "vitest.workspace.ts", "tsconfig.json", "packages/a/tsconfig.build.json"]) {
      expect(isCheckTooling(path), path).toBe(true);
    }
    for (const path of ["packages/tools/a.ts", "src/vitest.ts", "package.json", "tsconfig.ts"]) expect(isCheckTooling(path), path).toBe(false);
  });

  it("names the files that change lint or the install: eslint suppressions, the pnpm hooks, patches and settings", () => {
    for (const path of ["eslint-suppressions.json", "packages/a/eslint-suppressions.json", ".pnpmfile.cjs", "patches/dagre-d3-es@7.0.11.patch", "./patches", ".npmrc", "packages/a/.npmrc", "pnpm-workspace.yaml"]) {
      expect(isCheckTooling(path), path).toBe(true);
    }
    for (const path of ["packages/a/src/patches/a.ts", "eslint-suppressions.ts", "pnpmfile.cjs", "pnpm-lock.yaml"]) expect(isCheckTooling(path), path).toBe(false);
    expect(toolingForbidden(["eslint-suppressions.json", ".pnpmfile.cjs", "patches/x.patch", "packages/x/src/foo.ts"], [], ["patches/x.patch"])).toEqual(["eslint-suppressions.json", ".pnpmfile.cjs"]);
  });

  it("says package.json changed only when its scripts did", () => {
    const before = JSON.stringify({ name: "a", scripts: { test: "vitest" } });
    expect(scriptsChanged(before, JSON.stringify({ name: "b", scripts: { test: "vitest" } }))).toBe(false);
    expect(scriptsChanged(before, JSON.stringify({ name: "a", scripts: { test: "true" } }))).toBe(true);
    expect(scriptsChanged(null, JSON.stringify({ name: "a" }))).toBe(false);
    expect(scriptsChanged(null, before)).toBe(true);
    expect(scriptsChanged(before, "{ not json")).toBe(true);
  });

  it("blocks the tooling the port changed unless the upstream pull request changed the same file", () => {
    const files = ["tools/workspace/check-generated-cli.ts", "vitest.config.ts", "packages/a/package.json", "package.json", "packages/a/src/a.ts"];
    expect(toolingForbidden(files, ["packages/a/package.json"], ["./vitest.config.ts"])).toEqual(["tools/workspace/check-generated-cli.ts", "packages/a/package.json"]);
    expect(toolingSentence(["tools/x.ts", "tsconfig.json"])).toBe("The port changed check tooling: tools/x.ts, tsconfig.json.");
  });
});

describe("pruning ESLint's suppressions", () => {
  const MODEL = "packages/diagram-flowchart/src/parser/model.ts";
  const RENDER = "packages/diagram-er/src/render.ts";
  const before = JSON.stringify({
    [MODEL]: { "@typescript-eslint/no-base-to-string": { count: 6 }, "tsdoc/syntax": { count: 2 } },
    [RENDER]: { "mermaid/no-brand-cast": { count: 1 } },
  });
  /** The suppressions with these entries for the two files; null leaves a file's entry out. */
  const after = (model: unknown, render: unknown = { "mermaid/no-brand-cast": { count: 1 } }): string =>
    JSON.stringify({ ...(model === null ? {} : { [MODEL]: model }), ...(render === null ? {} : { [RENDER]: render }) });

  it("lets the port lower counts or remove entries for files it changed", () => {
    const lowered = after({ "@typescript-eslint/no-base-to-string": { count: 5 }, "tsdoc/syntax": { count: 2 } });
    expect(suppressionsPruned("eslint-suppressions.json", before, lowered, [MODEL])).toBe(true);
    expect(suppressionsPruned("./eslint-suppressions.json", before, after({ "tsdoc/syntax": { count: 2 } }), [`./${MODEL}`])).toBe(true);
    expect(suppressionsPruned("eslint-suppressions.json", before, after(null), [MODEL])).toBe(true);
    expect(suppressionsPruned("eslint-suppressions.json", before, before, [])).toBe(true);
    // File names are relative to the folder the suppressions file is in.
    const nested = JSON.stringify({ "src/a.ts": { r: { count: 2 } } });
    expect(suppressionsPruned("packages/a/eslint-suppressions.json", nested, JSON.stringify({ "src/a.ts": { r: { count: 1 } } }), ["packages/a/src/a.ts"])).toBe(true);
    expect(suppressionsPruned("packages/a/eslint-suppressions.json", nested, JSON.stringify({}), ["src/a.ts"])).toBe(false);
  });

  it("counts any other change as check tooling", () => {
    const lowered = after({ "@typescript-eslint/no-base-to-string": { count: 5 }, "tsdoc/syntax": { count: 2 } });
    // A file the port did not change.
    expect(suppressionsPruned("eslint-suppressions.json", before, lowered, [RENDER])).toBe(false);
    expect(suppressionsPruned("eslint-suppressions.json", before, after({ "@typescript-eslint/no-base-to-string": { count: 6 }, "tsdoc/syntax": { count: 2 } }, null), [MODEL])).toBe(false);
    // A raised count, a count of zero, a new rule, a new file, a changed field.
    for (const model of [
      { "@typescript-eslint/no-base-to-string": { count: 7 }, "tsdoc/syntax": { count: 2 } },
      { "@typescript-eslint/no-base-to-string": { count: 0 }, "tsdoc/syntax": { count: 2 } },
      { "@typescript-eslint/no-base-to-string": { count: 1.5 }, "tsdoc/syntax": { count: 2 } },
      { "@typescript-eslint/no-base-to-string": { count: "1" }, "tsdoc/syntax": { count: 2 } },
      { "@typescript-eslint/no-base-to-string": { count: 5, note: "x" }, "tsdoc/syntax": { count: 2 } },
      { "@typescript-eslint/no-base-to-string": { count: 6 }, "tsdoc/syntax": { count: 2 }, "no-console": { count: 1 } },
    ]) {
      expect(suppressionsPruned("eslint-suppressions.json", before, after(model), [MODEL]), JSON.stringify(model)).toBe(false);
    }
    const added = JSON.stringify({ ...JSON.parse(before), "packages/a/src/new.ts": { r: { count: 1 } } });
    expect(suppressionsPruned("eslint-suppressions.json", before, added, ["packages/a/src/new.ts"])).toBe(false);
    // A file that is new, removed or not suppressions.
    expect(suppressionsPruned("eslint-suppressions.json", null, before, [MODEL])).toBe(false);
    expect(suppressionsPruned("eslint-suppressions.json", before, null, [MODEL])).toBe(false);
    for (const text of ["{ not json", "[]", "null", JSON.stringify({ [MODEL]: [] }), JSON.stringify({ [MODEL]: { r: 1 } })]) {
      expect(suppressionsPruned("eslint-suppressions.json", before, text, [MODEL]), text).toBe(false);
    }
    expect(suppressionsPruned("eslint-suppressions.json", JSON.stringify({ toString: { r: { count: 1 } } }), JSON.stringify({ constructor: { r: { count: 1 } } }), ["constructor"])).toBe(false);
  });
});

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
