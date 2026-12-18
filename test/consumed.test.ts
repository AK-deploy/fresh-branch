import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateDir } from "../src/checkpoints.js";
import { clearConsumed, consumedPath, markConsumed, readConsumed } from "../src/consumed.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-consumed-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the consumed report run ids", () => {
  it("is saved under state/ and empty before any run used a report", () => {
    expect(consumedPath(root)).toBe(join(stateDir(root), "consumed-reports.json"));
    expect(readConsumed(root)).toEqual([]);
  });

  it("remembers a run id once, however often it is marked", () => {
    markConsumed(root, "2026-12-20");
    markConsumed(root, "2026-12-20");
    markConsumed(root, "2026-12-21");
    expect(readConsumed(root)).toEqual(["2026-12-20", "2026-12-21"]);
  });

  it("forgets a run id when a new report is posted under it, and leaves the others", () => {
    markConsumed(root, "2026-12-20");
    markConsumed(root, "2026-12-21");
    clearConsumed(root, "2026-12-21");
    clearConsumed(root, "2026-12-30");
    expect(readConsumed(root)).toEqual(["2026-12-20"]);
  });

  it("reads a file that is not a list of text as none used", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(consumedPath(root), "{}");
    expect(readConsumed(root)).toEqual([]);
    writeFileSync(consumedPath(root), '["a", 3, "b"]');
    expect(readConsumed(root)).toEqual(["a", "b"]);
    writeFileSync(consumedPath(root), "not json");
    expect(readConsumed(root)).toEqual([]);
  });
});
