import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateDir } from "../src/checkpoints.js";
import { clearConsumed, clearUnread, consumedPath, markConsumed, markUnread, readConsumed, readUnread, unreadPath } from "../src/consumed.js";
import type { LastReport } from "../src/lastReport.js";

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

describe("the reports whose ticks could not be read", () => {
  const report = (runId: string): LastReport => ({ runId, runDate: runId, mergeCap: 5, mergeCapNext: 8, offered: [{ marker: `${runId}:retry:7035@6f071ef`, kind: "retry", pr: 7035, headSha: null }] });

  it("is saved under state/, keeps each report once, oldest first, and forgets the ones read", () => {
    expect(unreadPath(root)).toBe(join(stateDir(root), "unread-reports.json"));
    expect(readUnread(root)).toEqual([]);
    markUnread(root, report("2026-12-19"));
    markUnread(root, report("2026-12-19"));
    markUnread(root, report("2026-12-20"));
    expect(readUnread(root).map((r) => r.runId)).toEqual(["2026-12-19", "2026-12-20"]);
    expect(readUnread(root)[0]).toEqual(report("2026-12-19"));
    clearUnread(root, ["2026-12-30"]);
    clearUnread(root, ["2026-12-19"]);
    expect(readUnread(root).map((r) => r.runId)).toEqual(["2026-12-20"]);
  });

  it("reads a file that is not a list of report records as none, and skips the records it cannot read", () => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(unreadPath(root), "{}");
    expect(readUnread(root)).toEqual([]);
    writeFileSync(unreadPath(root), JSON.stringify([report("2026-12-19"), { runId: 3 }, null]));
    expect(readUnread(root).map((r) => r.runId)).toEqual(["2026-12-19"]);
    writeFileSync(unreadPath(root), "not json");
    expect(readUnread(root)).toEqual([]);
  });
});
