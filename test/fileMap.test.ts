import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FILE_MAP_PATH, fileMapRowsSentence, isInsideRow, loadFileMap, parseFileMap, rowOfPath, rowOfType } from "../src/fileMap.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("the copy folder of the file map", () => {
  it("loses its closing slashes as before, and is quick on a long run of them that does not end it", () => {
    const map = readFileSync(new URL("./fixtures/file-map.md", import.meta.url), "utf8");
    expect(loadFileMap("copy///", (path) => (path === `copy/${FILE_MAP_PATH}` ? map : null)).length).toBeGreaterThan(0);
    const { value, ms } = timed(() => {
      try {
        return loadFileMap(`c${"/".repeat(LONG)}x`, () => null);
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(value).toContain("was not found in the copy");
    expect(ms).toBeLessThan(FAST_MS);
  });
});

const real = readFileSync(new URL("./fixtures/file-map.md", import.meta.url), "utf8");

describe("parseFileMap", () => {
  const rows = parseFileMap(real);
  const row = (v12: string) => rows.find((r) => r.v12 === v12);

  it("reads the rows of the real file's type table", () => {
    expect(rows.length).toBeGreaterThan(25);
    expect(row("git")).toEqual({ v12: "git", pkg: "packages/diagram-gitgraph", conformance: ["gitgraph"], fixtures: ["git"] });
    expect(row("c4")).toEqual({ v12: "c4", pkg: "packages/diagram-c4", conformance: ["c4", "c4beta"], fixtures: ["c4", "c4beta"] });
    expect(row("class")?.fixtures).toEqual(["class-diagram"]);
    expect(row("state")?.fixtures).toEqual(["state-diagram", "state-diagram-v2"]);
    expect(row("quadrant-chart")).toMatchObject({ pkg: "packages/diagram-quadrant", conformance: ["quadrant"], fixtures: ["quadrant-chart"] });
  });

  it("skips the rows whose first cell is not one backticked name, and the rows with no folders", () => {
    const names = rows.map((r) => r.v12);
    for (const skipped of ["error", "common"]) expect(names).not.toContain(skipped);
    expect(names.some((n) => n.includes("zenuml (") || n.includes("new in v13"))).toBe(false);
    expect(names).not.toContain("zenuml (`packages/mermaid-zenuml/`)");
    expect(rows.every((r) => r.conformance.length + r.fixtures.length > 0)).toBe(true);
  });

  it("keeps only the conformance and fixture names of swimlanes", () => {
    expect(row("swimlanes")).toEqual({ v12: "swimlanes", pkg: "", conformance: ["swimlane"], fixtures: ["swimlanes"] });
  });

  it("reads no row from a table in another section, or from a file with no table", () => {
    expect(parseFileMap("# Notes\n\nNothing to see.\n")).toEqual([]);
    expect(parseFileMap("")).toEqual([]);
    expect(parseFileMap("## Other\n| a | b |\n| --- | --- |\n| `x` | `y` |\n")).toEqual([]);
  });

  it("stops at the next heading and reads a table by its header's column names", () => {
    const text = [
      "## Diagram packages, conformance folders, and fixture folders",
      "| v12 `packages/x/<dir>` | Fixtures | Conformance | v13 package |",
      "| --- | --- | --- | --- |",
      "| `a` | `fa` | `ca`, `cb` | `packages/diagram-a/` |",
      "| `b` | — | — | `packages/diagram-b` |",
      "",
      "## Next",
      "| `c` | `fc` | `cc` | `packages/diagram-c` |",
    ].join("\r\n");
    expect(parseFileMap(text)).toEqual([{ v12: "a", pkg: "packages/diagram-a", conformance: ["ca", "cb"], fixtures: ["fa"] }]);
  });

  it("reads no row when the table has no header with conformance and fixtures columns", () => {
    expect(parseFileMap("## Diagram packages, conformance folders, and fixture folders\n| a | b |\n| --- | --- |\n| `x` | `y` |\n")).toEqual([]);
  });
});

describe("loadFileMap", () => {
  it("reads the copy's file", () => {
    let asked = "";
    const rows = loadFileMap("/copy/", (path) => ((asked = path), real));
    expect(asked).toBe(`/copy/${FILE_MAP_PATH}`);
    expect(rows.length).toBeGreaterThan(25);
    expect(fileMapRowsSentence(rows.length)).toBe(`The file map was read: ${rows.length} diagram types.`);
  });

  it("stops with a sentence that names the file when it is missing, empty or has no table", () => {
    const path = `/copy/${FILE_MAP_PATH}`;
    expect(() => loadFileMap("/copy", () => null)).toThrow(`The file map ${path} was not found in the copy, so the night cannot run.`);
    expect(() => loadFileMap("/copy", () => "")).toThrow(`The file map ${path} was not found in the copy`);
    expect(() => loadFileMap("/copy", () => "# No table\n")).toThrow(`The file map ${path} has no row of the diagram type table, so the night cannot run.`);
  });
});

describe("rows and paths", () => {
  const rows = parseFileMap(real);

  it("finds the row of a type by its v12 name, then by a conformance folder", () => {
    expect(rowOfType(rows, "git")?.pkg).toBe("packages/diagram-gitgraph");
    expect(rowOfType(rows, "gitgraph")?.v12).toBe("git");
    expect(rowOfType(rows, "class-diagram")?.v12).toBe("class");
    expect(rowOfType(rows, "unknown")).toBeNull();
    expect(rowOfType(rows, "")).toBeNull();
  });

  it("says a path is inside a row under its package, conformance folders or fixture folders only", () => {
    const git = rowOfType(rows, "git")!;
    expect(isInsideRow(git, "packages/diagram-gitgraph/src/a.ts")).toBe(true);
    expect(isInsideRow(git, "packages/conformance/src/gitgraph/render.spec.ts")).toBe(true);
    expect(isInsideRow(git, "e2e\\diagrams\\git\\a.mmd")).toBe(true);
    expect(isInsideRow(git, "packages/diagram-gitgraph-extra/a.ts")).toBe(false);
    expect(isInsideRow(git, "e2e/diagrams/gitx/a.mmd")).toBe(false);
    const swim = rowOfType(rows, "swimlanes")!;
    expect(isInsideRow(swim, "packages/conformance/src/swimlane/a.ts")).toBe(true);
    expect(isInsideRow(swim, "a.ts")).toBe(false);
    expect(rowOfPath(rows, "packages/conformance/src/c4beta/a.ts")?.v12).toBe("c4");
    expect(rowOfPath(rows, "README.md")).toBeNull();
  });
});
