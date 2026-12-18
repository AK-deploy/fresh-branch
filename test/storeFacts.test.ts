import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LegRecord } from "../src/checkpoints.js";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import { storedAtEnd, writeReport } from "../src/commands.js";
import { readLedger } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { parseTicks } from "../src/readback.js";
import { renderIssue, summarise } from "../src/report.js";
import type { RunContext } from "../src/report.js";
import { runPaths } from "../src/runFolder.js";
import { storedItems } from "../src/storeFacts.js";

// The real trial: three nights (18, 19 and 20 Dec) and the state store they shared, as it stood after the third.
const TRIAL = new URL("./fixtures/trial/", import.meta.url).pathname;
const trialStore = () => fileCheckpointStore(join(TRIAL, "state"));
const ledgerOf = (date: string): LedgerLine[] => readLedger(readFileSync(join(TRIAL, "runs", date, "ledger.jsonl"), "utf8"));
const contextOf = (date: string): RunContext => JSON.parse(readFileSync(join(TRIAL, "runs", date, "context.json"), "utf8")) as RunContext;
const lastMs = (lines: readonly LedgerLine[]): number => Math.max(...lines.map((l) => Date.parse(l.t)));

function record(item: string, leg: string, status: LegRecord["status"], output: unknown, updatedAt = "2026-12-20T15:00:00Z", more: Partial<LegRecord> = {}): LegRecord {
  const pr = Number(/^pr:(\d+)@/.exec(item)![1]);
  return { legId: `${item}/${leg}`, item, leg, status, input: { item: { id: item, pr, title: `Item ${pr}`, createdAt: "2025-01-02T00:00:00Z", diagramType: "gantt" } }, checkpoint: null, output, starts: {}, inflightStep: null, updatedAt, ...more };
}
const listOf = (records: LegRecord[]) => ({ list: () => records });
const VALID = { verdict: "VALID_TO_PORT", reason: "The bug survives.", checked: true, toPort: true, testSaid: "fails", carried: true };
const READY = { ready: true, reason: "Opened.", branch: "port/7001", headSha: "a".repeat(40), prNumber: 12, prUrl: "u", carried: true, fixturesOutsideType: 0, checksGreen: true };
const runEnd: LedgerLine = { t: "2026-12-21T01:00:00+05:30", leg: "run", superstep: 1, kind: "run.end", role: "Clerk", item: null, sentence: "Ended 01:00. 0 not reached.", loud: true, data: { ended_hm: "01:00", not_reached: 0 } };
const plain = (): RunContext => ({ runId: "2026-12-21", queueTotal: 0, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });

describe("storedItems", () => {
  it("reads 7035 from the trial store: its verdict leg's test facts, its copy pull request and its park at gate-1", () => {
    const item = storedItems(trialStore()).find((s) => s.pr === 7035)!;
    expect(item).toMatchObject({ id: "pr:7035@6f071ef", verdict: "VALID_TO_PORT", testSaid: "fails", baseRan: true, copyPr: 8, gate: "none", merged: false, title: "Fix for Gantt end date", diagramType: "gantt", openedDate: "2025-10-02" });
    expect(item.parked).toEqual({ leg: "gate-1", step: null, reason: "The gate result could not be read 3 times in a row. sonarcloud.io answered 404 for /api/project_pull_requests/list." });
    expect(storedItems(trialStore()).find((s) => s.pr === 8010)!.parked).toMatchObject({ leg: "port", step: "re_review" });
  });

  it("leaves out what was written after a moment, so the 19 Dec night sees only its own verdict leg for 7035", () => {
    const item = storedItems(trialStore(), lastMs(ledgerOf("2026-12-19"))).find((s) => s.pr === 7035)!;
    expect(item).toMatchObject({ verdict: "VALID_TO_PORT", testSaid: "fails", baseRan: true });
    expect(item.copyPr).toBeUndefined();
    expect(item.parked).toBeUndefined();
  });

  it("reads gate passes, hand-backs, parks, merges and a verdict whose test could not run", () => {
    const out = storedItems(
      listOf([
        record("pr:7001@1111111", "verdict", "finished", VALID),
        record("pr:7001@1111111", "port", "finished", READY),
        record("pr:7001@1111111", "gate-1", "finished", { action: "handback", attempt: 1, sentences: [], headSha: "b".repeat(40) }),
        record("pr:7001@1111111", "gate-2", "finished", { action: "pass", attempt: 2, sentences: [], headSha: "b".repeat(40) }),
        record("pr:7002@2222222", "verdict", "finished", { ...VALID, verdict: "NEEDS_DECISION", toPort: false, testSaid: null }),
        record("pr:7003@3333333", "verdict", "parked", null, undefined, { parked: { step: "propose", reason: "Tirion ended 3 attempts." } }),
        record("pr:7004@4444444", "verdict", "finished", VALID),
        record("pr:7004@4444444", "port", "finished", { ...READY, ready: false, prNumber: null, parkReason: "Still blocked.", parkStep: "re_examine" }),
        record("pr:7005@5555555", "verdict", "finished", VALID),
        record("pr:7005@5555555", "port", "finished", READY),
        record("pr:7005@5555555", "gate-1", "finished", { action: "park", attempt: 1, sentences: ["Downgraded."], headSha: "c".repeat(40) }),
        record("pr:7006@6666666", "verdict", "finished", VALID),
        record("pr:7006@6666666", "port", "finished", READY),
        record("pr:7006@6666666", "merge", "finished", { merged: true, reason: "ticked", sentence: "Merged." }),
        { ...record("pr:7007@7777777", "verdict", "finished", VALID), input: null },
        { ...record("pr:7008@8888888", "verdict", "finished", VALID), legId: "not an item/verdict", item: "not an item", input: null },
      ]),
    );
    const by = (pr: number) => out.find((s) => s.pr === pr)!;
    expect(by(7001)).toMatchObject({ copyPr: 12, gate: "passed", gateTries: 2 });
    expect(by(7002)).toMatchObject({ verdict: "NEEDS_DECISION", baseRan: false });
    expect(by(7002).testSaid).toBeUndefined();
    expect(by(7003).parked).toEqual({ leg: "verdict", step: "propose", reason: "Tirion ended 3 attempts." });
    expect(by(7004).parked).toEqual({ leg: "port", step: "re_examine", reason: "Still blocked." });
    expect(by(7005).parked).toEqual({ leg: "gate-1", step: null, reason: "Downgraded." });
    expect(by(7006).merged).toBe(true);
    expect(by(7007)).toMatchObject({ id: "pr:7007@7777777", verdict: "VALID_TO_PORT" });
    expect(out.some((s) => Number.isNaN(s.pr))).toBe(false);
  });
});

describe("the report from every night's work", () => {
  it("renders the 19 Dec report from the three nights' state without calling 7035 reading only: it failed on v13 on 18 Dec", () => {
    const lines = ledgerOf("2026-12-19");
    for (const stored of [storedItems(trialStore(), lastMs(lines)), storedItems(trialStore())]) {
      const summary = summarise(lines, contextOf("2026-12-19"), stored);
      const item = summary.items.find((i) => i.pr === 7035)!;
      expect(item).toMatchObject({ verdict: "VALID_TO_PORT", testSaid: "fails", readingOnly: false, state: "parked" });
      const body = renderIssue(summary, { stripUrl: null }).body;
      const rows = body.split("\n").filter((l) => l.startsWith("7035 "));
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.some((r) => r.includes("reading only"))).toBe(false);
      // A port the Examiner blocked keeps its verdict, is parked with the stage, and is offered a retry, never a port-anyway.
      const ticks = parseTicks(body).filter((t) => t.pr === 7035).map((t) => t.id);
      expect(ticks).toEqual(["2026-12-19:retry:7035@6f071ef"]);
      expect(body).toMatch(/Parked: [^\n]*7035[^\n]*, parked at port \(review_examine\)/);
    }
  });

  it("writes the 19 Dec report through the report command with the store beside the runs folder", () => {
    const root = mkdtempSync(join(tmpdir(), "fresh-branch-trial-"));
    try {
      cpSync(join(TRIAL, "runs", "2026-12-19"), join(root, "runs", "2026-12-19"), { recursive: true });
      cpSync(join(TRIAL, "state"), stateDir(root), { recursive: true });
      const paths = runPaths(root, "2026-12-19");
      expect(storedAtEnd(paths, ledgerOf("2026-12-19")).find((s) => s.pr === 7035)).toMatchObject({ testSaid: "fails" });
      writeReport(paths, "2026-12-19");
      const report = readFileSync(paths.report, "utf8");
      expect(report).not.toMatch(/7035 · [^\n]*reading only/);
      expect(report).toContain("<!-- fb:2026-12-19:retry:7035@6f071ef -->");
      expect(report).not.toContain("fb:2026-12-19:port-anyway:7035");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("shows 7035's copy pull request and its park on 20 Dec, and offers it Try again", () => {
    const lines = ledgerOf("2026-12-20");
    const summary = summarise(lines, contextOf("2026-12-20"), storedItems(trialStore(), lastMs(lines)));
    expect(summary.items.find((i) => i.pr === 7035)).toMatchObject({ copyPr: 8, state: "parked", testSaid: "fails", readingOnly: false });
    expect(summary.boxes.filter((b) => b.pr === 7035).map((b) => b.kind)).toEqual(["retry"]);
  });

  it("an item no night touched and no park holds is left out; nothing from the store counts toward tonight's figures", () => {
    const stored = storedItems(listOf([record("pr:7004@4444444", "verdict", "finished", VALID)]));
    const summary = summarise([runEnd], plain(), stored);
    expect(summary.items).toEqual([]);
  });

  it("lists a port an earlier night opened with its pull request, its gate result and its merge box when the gate passed", () => {
    const stored = storedItems(
      listOf([
        record("pr:7001@1111111", "verdict", "finished", VALID),
        record("pr:7001@1111111", "port", "finished", READY),
        record("pr:7001@1111111", "gate-1", "finished", { action: "pass", attempt: 1, sentences: [], headSha: "a".repeat(40) }),
      ]),
    );
    const summary = summarise([runEnd], plain(), stored);
    expect(summary.items).toHaveLength(1);
    expect(summary.items[0]).toMatchObject({ pr: 7001, copyPr: 12, gateStatus: "passed", state: "open", verdict: "VALID_TO_PORT" });
    expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("merge:7001");
    // Tonight got no verdict and ported nothing.
    expect(summary.counts).toMatchObject({ checked: 0, ported: 0, merged: 0, gateScanned: 0, validToPort: 0 });
    expect(renderIssue(summary, { stripUrl: null }).body).toContain("7001 → #12 open");
  });

  it("offers Try again for a park an earlier night left, on every report until it is retried, and never Port anyway", () => {
    const parked = [
      record("pr:7002@2222222", "verdict", "finished", { ...VALID, verdict: "NEEDS_DECISION", toPort: false }),
      record("pr:7002@2222222", "port", "parked", null, undefined, { parked: { step: "re_review", reason: "The Reviewer still asks for a change." } }),
    ];
    for (const night of [1, 2]) {
      const summary = summarise([{ ...runEnd, t: `2026-12-2${night}T01:00:00+05:30` }], plain(), storedItems(listOf(parked)));
      expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["retry:7002"]);
      expect(summary.items[0]).toMatchObject({ state: "parked", parkedAt: { leg: "port", step: "re_review" }, parkedReason: "parked at port (re_review). The Reviewer still asks for a change." });
    }
    // Retried: the parked leg is gone, and so is the box.
    expect(summarise([runEnd], plain(), storedItems(listOf([parked[0]!]))).boxes).toEqual([]);
  });

  it("uses the store only for the head tonight's ledger names, and never counts a merge an earlier night made", () => {
    const line: LedgerLine = { ...runEnd, leg: "pr:7006@9999999/verdict", kind: "verdict", item: "pr:7006@9999999", sentence: "7006: VALID_TO_PORT. It survives.", data: { verdict: "VALID_TO_PORT" } };
    const stored = storedItems(
      listOf([
        record("pr:7006@6666666", "verdict", "finished", VALID),
        record("pr:7006@6666666", "port", "finished", READY),
        record("pr:7006@6666666", "merge", "finished", { merged: true, reason: "ticked", sentence: "Merged." }),
      ]),
    );
    const moved = summarise([line, runEnd], plain(), stored);
    expect(moved.items[0]).toMatchObject({ id: "pr:7006@9999999", state: "not_ported", readingOnly: true });
    const same = summarise([{ ...line, item: "pr:7006@6666666" }, runEnd], plain(), stored);
    expect(same.items[0]).toMatchObject({ state: "merged", copyPr: 12, testSaid: "fails" });
    expect(same.counts).toMatchObject({ checked: 1, merged: 0, ported: 0 });
  });
});

describe("storedAtEnd", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fresh-branch-stored-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("finds nothing when there is no store, or when the store cannot be read", () => {
    expect(storedAtEnd(runPaths(root, "2026-12-21"), [runEnd])).toEqual([]);
    mkdirSync(stateDir(root), { recursive: true });
    writeFileSync(join(stateDir(root), "broken.leg.json"), "not json");
    expect(storedAtEnd(runPaths(root, "2026-12-21"), [runEnd])).toEqual([]);
  });
});
