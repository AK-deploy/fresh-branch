import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stateDir } from "../src/checkpoints.js";
import { lastReportFrom, lastReportPath, readLastReport, writeLastReport } from "../src/lastReport.js";
import type { LastReport } from "../src/lastReport.js";
import { readLedger } from "../src/ledger.js";
import { parseTicks } from "../src/readback.js";
import { renderIssue, summarise } from "../src/report.js";
import type { RunContext } from "../src/report.js";

const read = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-last-report-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sample: LastReport = {
  runId: "2026-12-21",
  runDate: "2026-12-21",
  mergeCap: 5,
  mergeCapNext: 8,
  offered: [
    { marker: "2026-12-21:merge:7311", kind: "merge", pr: 7311, headSha: "a".repeat(40) },
    { marker: "2026-12-21:cap", kind: "cap", pr: null, headSha: null },
  ],
};

describe("lastReportFrom", () => {
  const context = JSON.parse(read("sample-night.context.json")) as RunContext;
  const summary = summarise(readLedger(read("sample-night.ledger.jsonl")), context);

  it("lists every box the report offered, marker for marker as the issue carries them", () => {
    const heads = new Map(summary.boxes.filter((b) => b.kind === "merge").map((b) => [b.pr!, `${String(b.pr).padStart(40, "0")}`]));
    const last = lastReportFrom(summary, "2026-12-21", heads);
    expect(last).toMatchObject({ runId: summary.runId, runDate: "2026-12-21", mergeCap: summary.mergeCap, mergeCapNext: summary.mergeCapNext });
    const body = renderIssue(summary, { stripUrl: "s.png" }).body;
    expect(last.offered.map((b) => b.marker).sort()).toEqual(parseTicks(body).map((t) => t.id).sort());
    const merges = last.offered.filter((b) => b.kind === "merge");
    expect(merges.length).toBeGreaterThan(0);
    expect(merges.every((b) => b.headSha === String(b.pr).padStart(40, "0"))).toBe(true);
    expect(last.offered.filter((b) => b.kind !== "merge").every((b) => b.headSha === null)).toBe(true);
  });

  it("records no head for a merge box whose pull request had none", () => {
    const last = lastReportFrom(summary, "2026-12-21", new Map());
    expect(last.offered.filter((b) => b.kind === "merge").every((b) => b.headSha === null)).toBe(true);
  });
});

describe("the saved record", () => {
  it("is written under state/ and read back whole", () => {
    writeLastReport(root, sample);
    expect(lastReportPath(root)).toBe(join(stateDir(root), "last-report.json"));
    expect(readLastReport(root)).toEqual(sample);
  });

  it("is absent before any report was posted", () => {
    expect(readLastReport(root)).toBeNull();
  });

  it.each([
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no run id", JSON.stringify({ ...sample, runId: undefined })],
    ["no cap", JSON.stringify({ ...sample, mergeCapNext: "8" })],
    ["no offered list", JSON.stringify({ ...sample, offered: "none" })],
    ["a box of a kind this program never offers", JSON.stringify({ ...sample, offered: [{ marker: "x", kind: "delete", pr: null, headSha: null }] })],
    ["a box with a number that is not one", JSON.stringify({ ...sample, offered: [{ marker: "x", kind: "merge", pr: "1", headSha: null }] })],
    ["a box that is not an object", JSON.stringify({ ...sample, offered: [null] })],
  ])("is treated as absent when it is %s, so nothing counts", (_why, text) => {
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(lastReportPath(root), text);
    expect(readLastReport(root)).toBeNull();
  });
});
