import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LegRecord } from "../src/checkpoints.js";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import { contextFor, storedAtEnd, withQueueIds, writeReport } from "../src/commands.js";
import { resetAttempts } from "../src/queue.js";
import type { SavedQueue } from "../src/runFolder.js";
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

describe("a question the owner answered", () => {
  const ASKED = { ...VALID, verdict: "NEEDS_DECISION", reason: "Changes a result v12 gives.", toPort: false };
  const ANSWER = { pr: 0, login: "owner", at: "2026-12-20T07:00:00Z", url: "https://github.com/x/y/issues/2", question: "Changes a result v12 gives." };
  const id = (pr: number) => `pr:${pr}@1111111`;
  const given = (pr: number, decision: number) => ({ ...ANSWER, pr, item: id(pr), id: decision });
  const asked = (pr: number) => record(id(pr), "verdict", "finished", ASKED);
  const ported = (pr: number, copyPr: number) => record(id(pr), "port", "finished", { ...READY, prNumber: copyPr });
  const passed = (pr: number) => record(id(pr), "gate-1", "finished", { action: "pass", attempt: 1, sentences: [], headSha: "a".repeat(40) });
  const NIGHT = [
    asked(7001), ported(7001, 21), passed(7001),
    asked(7002), ported(7002, 22), passed(7002),
    asked(7003), record(id(7003), "port", "parked", null, undefined, { parked: { step: "re_examine", reason: "Still blocked." } }),
    asked(7004),
  ];
  const DECIDED = [given(7001, 955), given(7002, 956), given(7003, 957)];
  const at = (pr: number, kind: LedgerLine["kind"], data: LedgerLine["data"] = {}): LedgerLine => ({ ...runEnd, t: "2026-12-20T20:00:00+05:30", kind, role: "Gate", item: id(pr), sentence: `${pr}: x`, loud: false, data });
  const lines: LedgerLine[] = [
    at(7001, "port.ready", { pr_number: 21, head_sha: "a".repeat(40) }),
    at(7001, "gate.passed", { gate_tries: 1 }),
    at(7001, "merged"),
    at(7002, "port.ready", { pr_number: 22, head_sha: "a".repeat(40) }),
    at(7002, "gate.passed", { gate_tries: 1 }),
    runEnd,
  ];
  const context: RunContext = { ...plain(), queueTotal: 4, items: [7001, 7002, 7003, 7004].map((pr) => ({ pr, id: id(pr), title: `Item ${pr}` })) };
  const rowsUnder = (body: string, heading: string): string[] => {
    const all = body.split("\n");
    const from = all.findIndex((l) => l.startsWith(`<details><summary>${heading} (`));
    return all.slice(from, all.indexOf("</details>", from)).filter((l) => l !== "");
  };

  it("reports the answered items as ports and only the waiting one as a question, and the headline agrees with the folds", () => {
    const summary = summarise(lines, context, storedItems(listOf(NIGHT), undefined, DECIDED));
    const body = renderIssue(summary, { stripUrl: null }).body;
    expect(rowsUnder(body, "VALID_TO_PORT")).toEqual([
      "<details><summary>VALID_TO_PORT (3): 2 ported, 2 passed SonarQube, 1 merged</summary>",
      "7001 → #21 merged · Item 7001 · answered D955 · test fails on v13, passes on the port · SonarQube passed on try 1",
      "7002 → #22 open · Item 7002 · answered D956 · test fails on v13, passes on the port · SonarQube passed on try 1",
      "7003 not ported · Item 7003 · answered D957 · test fails on v13",
    ]);
    expect(rowsUnder(body, "NEEDS_DECISION")).toEqual([
      "<details><summary>NEEDS_DECISION (1)</summary>",
      '7004 · Item 7004 · test fails on v13 · "Changes a result v12 gives." (Verdict)',
    ]);
    expect(body).toContain("Parked: 7003, parked at port (re_examine)");
    expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["merge:7002", "port-anyway:7004", "retry:7003"]);
    expect(body.split("\n")[0]).toBe("**3 decisions are yours.** Of the 4 pull requests stranded by v13, 4 have a verdict (0 new tonight), 2 were ported and 1 merged.");
  });

  it("counts a port leg started from the owner's tick as answered before a decision is stored", () => {
    const started = record(id(7004), "port", "running", null);
    started.input = { item: { ...(started.input as { item: object }).item, ownerAnswer: { ...ANSWER, pr: 7004 } } };
    const summary = summarise([runEnd], context, storedItems(listOf([asked(7004), started])));
    const body = renderIssue(summary, { stripUrl: null }).body;
    expect(rowsUnder(body, "VALID_TO_PORT")).toContain("7004 not ported · Item 7004 · answered by your tick · test fails on v13");
    expect(rowsUnder(body, "NEEDS_DECISION")).toContain("None.");
    expect(summary.boxes.filter((b) => b.pr === 7004)).toEqual([]);
  });

  it("asks again when the answered port stopped on a new question", () => {
    const stopped = record(id(7001), "port", "finished", { ...READY, ready: false, prNumber: null, decision: "The port needs a decision: Which default stays?" });
    const summary = summarise([runEnd], context, storedItems(listOf([asked(7001), stopped]), undefined, DECIDED));
    const body = renderIssue(summary, { stripUrl: null }).body;
    expect(rowsUnder(body, "NEEDS_DECISION").join("\n")).toContain("Which default stays?");
    expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("port-anyway:7001");
  });

  it("leaves out an answer ticked after the report's night", () => {
    const before = Date.parse("2026-12-20T06:00:00Z");
    const early = [record(id(7001), "verdict", "finished", ASKED, "2026-12-20T05:00:00Z")];
    expect(storedItems(listOf(early), before, DECIDED)[0]!.answered).toBeUndefined();
    expect(storedItems(listOf(early), undefined, DECIDED)[0]!.answered).toEqual({ decision: 955 });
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

  it("reads the decisions the owner's answers became from the state folder", () => {
    mkdirSync(stateDir(root), { recursive: true });
    const verdict = record("pr:7001@1111111", "verdict", "finished", VALID);
    writeFileSync(join(stateDir(root), "verdict.leg.json"), JSON.stringify(verdict));
    writeFileSync(join(stateDir(root), "decisions.json"), JSON.stringify({ given: [{ pr: 7001, item: "pr:7001@1111111", id: 955, at: "2026-12-20T07:00:00Z" }] }));
    expect(storedAtEnd(runPaths(root, "2026-12-21"), [runEnd])[0]!.answered).toEqual({ decision: 955 });
  });
});

describe("every report shows each item's real standing", () => {
  const queueOf = (date: string): SavedQueue => JSON.parse(readFileSync(join(TRIAL, "runs", date, "queue.json"), "utf8")) as SavedQueue;
  /** The night's report as the report command renders it: the context with tonight's heads, and the store as the night left it. */
  const nightReport = (date: string) => {
    const lines = ledgerOf(date);
    const summary = summarise(lines, withQueueIds(contextOf(date), queueOf(date)), storedItems(trialStore(), lastMs(lines) + 60_000));
    return { summary, body: renderIssue(summary, { stripUrl: null }).body };
  };
  const DECIDED = [7155, 7513, 7610, 7611, 7998, 8183, 8256];
  const boxesOf = (summary: ReturnType<typeof nightReport>["summary"], pr: number) => summary.boxes.filter((b) => b.pr === pr).map((b) => b.kind);

  it("keeps 7155 and the others NEEDS_DECISION with a Port anyway box on 18, 19 and 20 Dec", () => {
    for (const date of ["2026-12-18", "2026-12-19", "2026-12-20"]) {
      const { summary, body } = nightReport(date);
      for (const pr of DECIDED) {
        const item = summary.items.find((i) => i.pr === pr)!;
        expect(item, `${date} ${pr}`).toMatchObject({ verdict: "NEEDS_DECISION", state: "not_ported" });
        expect(item.quote?.role, `${date} ${pr}`).toMatch(/^(Porter|Reviewer)$/);
        expect(boxesOf(summary, pr), `${date} ${pr}`).toEqual(["port-anyway"]);
        expect(body).not.toMatch(new RegExp(`^${pr} not ported`, "m"));
      }
    }
    // 8275, 8447 and 8563 ended NEEDS_DECISION on 18 Dec too, after its report was written, so they are offered from 19 Dec on.
    for (const date of ["2026-12-19", "2026-12-20"]) {
      const { summary } = nightReport(date);
      for (const pr of [8275, 8447, 8563]) expect(boxesOf(summary, pr), `${date} ${pr}`).toEqual(["port-anyway"]);
    }
    const { summary } = nightReport("2026-12-20");
    expect(summary.items.find((i) => i.pr === 7155)!.quote).toMatchObject({ role: "Reviewer" });
    expect(summary.items.find((i) => i.pr === 7611)!.quote!.text).toMatch(/^The port needs a decision: /);
    // Nothing the store carried counts as tonight's verdict.
    expect(summary.counts.needsDecision).toBe(0);
  });

  it("writes the 20 Dec report through the report command with a Port anyway box for 7155", () => {
    const root = mkdtempSync(join(tmpdir(), "fresh-branch-trial-"));
    try {
      cpSync(join(TRIAL, "runs", "2026-12-20"), join(root, "runs", "2026-12-20"), { recursive: true });
      cpSync(join(TRIAL, "state"), stateDir(root), { recursive: true });
      const paths = runPaths(root, "2026-12-20");
      writeReport(paths, "2026-12-20");
      const report = readFileSync(paths.report, "utf8");
      for (const pr of DECIDED) expect(report).toMatch(new RegExp(`fb:2026-12-20:port-anyway:${pr}@[0-9a-f]{7} `));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe("1. a port that ended NEEDS_DECISION, and a verdict not judged, on an earlier night", () => {
    const PORTER = { ...READY, ready: false, prNumber: null, headSha: null, decision: "The port needs a decision: it changes v12 output." };
    const REVIEWER = { ...READY, ready: false, prNumber: null, headSha: null, downgraded: true, reason: "It needs a maintainer decision." };
    const records = [
      record("pr:7001@1111111", "verdict", "finished", VALID),
      record("pr:7001@1111111", "port", "finished", PORTER),
      record("pr:7002@2222222", "verdict", "finished", VALID),
      record("pr:7002@2222222", "port", "finished", REVIEWER),
      record("pr:7003@3333333", "verdict", "finished", { verdict: null, judged: false, reason: "Tirion's verdict could not be read.", checked: false, toPort: false }),
    ];
    const queue = (...prs: number[]): RunContext => ({ ...plain(), items: prs.map((pr) => ({ pr, id: records.find((r) => r.item.startsWith(`pr:${pr}@`))!.item })) });

    it("stores the port's decision and who asked it, and the not-judged reason", () => {
      const out = storedItems(listOf(records));
      expect(out.find((s) => s.pr === 7001)!.decision).toEqual({ text: PORTER.decision, role: "Porter" });
      expect(out.find((s) => s.pr === 7002)!.decision).toEqual({ text: "It needs a maintainer decision.", role: "Reviewer" });
      expect(out.find((s) => s.pr === 7003)!.notJudged).toBe("Tirion's verdict could not be read.");
    });

    it("keeps them NEEDS_DECISION with the port's question and a Port anyway box, and the not-judged one with Try again", () => {
      const summary = summarise([runEnd], queue(7001, 7002, 7003), storedItems(listOf(records)));
      expect(summary.items.find((i) => i.pr === 7001)).toMatchObject({ verdict: "NEEDS_DECISION", verdictRead: "VALID_TO_PORT", quote: { text: PORTER.decision, role: "Porter" } });
      expect(summary.items.find((i) => i.pr === 7002)).toMatchObject({ verdict: "NEEDS_DECISION", quote: { text: "It needs a maintainer decision.", role: "Reviewer" } });
      expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["port-anyway:7001", "port-anyway:7002", "retry:7003"]);
      const body = renderIssue(summary, { stripUrl: null }).body;
      expect(body).toContain("Port 7001 (gantt) anyway: it changes v12 output.");
      expect(body).toContain("Try 7003 again. Not judged, below.");
      expect(body).toContain("Not judged: 7003. Tirion's verdict could not be read.");
    });

    it("drops the box once the upstream pull request leaves the queue, or once the tick started the next round", () => {
      expect(summarise([runEnd], queue(7002), storedItems(listOf(records))).boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["port-anyway:7002"]);
      const dir = mkdtempSync(join(tmpdir(), "fresh-branch-decided-"));
      try {
        const store = fileCheckpointStore(dir);
        for (const r of records) store.save(r);
        resetAttempts(store, 7001);
        const summary = summarise([runEnd], queue(7001), storedItems(store));
        expect(summary.items.find((i) => i.pr === 7001)).toMatchObject({ verdict: "VALID_TO_PORT", state: "not_ported" });
        expect(summary.boxes.some((b) => b.kind === "port-anyway")).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("2. a merge attempt that stopped", () => {
    const ported = (merge: unknown[]) => [
      record("pr:7001@1111111", "verdict", "finished", VALID),
      record("pr:7001@1111111", "port", "finished", READY),
      record("pr:7001@1111111", "gate-1", "finished", { action: "pass", attempt: 1, sentences: [], headSha: "a".repeat(40) }),
      ...merge.map((output, n) => record("pr:7001@1111111", n === 0 ? "merge" : `merge-${n + 1}`, "finished", output)),
    ];
    const cases = [
      ["conflict", "Port 7001 again. It conflicts with the base branch after an earlier merge.", "not merged, it conflicts with the base branch"],
      ["proof_failed", "Port 7001 again. Its proof failed on the base branch, so it was not merged.", "not merged, its proof failed on the base branch"],
      ["head_changed", "Port 7001 again. Its port branch has a new head, so it was not merged.", "not merged, its port branch has a new head"],
    ] as const;

    it("shows a conflict, a failed proof and a changed head on every later report, each with Try again and no Merge box", () => {
      for (const [reason, box, row] of cases) {
        const stored = storedItems(listOf(ported([{ merged: false, reason, sentence: "Not merged." }])));
        expect(stored[0]!.mergeStop).toEqual({ reason, sentence: "Not merged." });
        for (const night of [1, 2]) {
          const summary = summarise([{ ...runEnd, t: `2026-12-2${night}T01:00:00+05:30` }], plain(), stored);
          expect(summary.items[0]).toMatchObject({ state: "open", mergeStopped: reason });
          expect(summary.boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["retry:7001", "own-merges:null"]);
          const body = renderIssue(summary, { stripUrl: null }).body;
          expect(body).toContain(box);
          expect(body).toContain(`7001 → #12 open · ${row}`);
        }
      }
    });

    it("lets a later attempt decide: one that merged ends it, and a refusal leaves the Merge box", () => {
      const merged = storedItems(listOf(ported([{ merged: false, reason: "conflict", sentence: "" }, { merged: true, reason: "ticked", sentence: "" }])));
      expect(merged[0]).toMatchObject({ merged: true });
      expect(merged[0]!.mergeStop).toBeUndefined();
      const refused = storedItems(listOf(ported([{ merged: false, reason: "cap_reached", sentence: "" }])));
      expect(refused[0]!.mergeStop).toBeUndefined();
      expect(summarise([runEnd], plain(), refused).boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("merge:7001");
    });
  });

  describe("3. a copy pull request changed outside Fresh Branch", () => {
    const ported = (outside?: unknown) => [
      record("pr:7001@1111111", "verdict", "finished", VALID),
      record("pr:7001@1111111", "port", "finished", READY),
      record("pr:7001@1111111", "gate-1", "finished", { action: "pass", attempt: 1, sentences: [], headSha: "b".repeat(40) }),
      ...(outside === undefined ? [] : [record("pr:7001@1111111", "copy-pr", "finished", outside)]),
    ];

    it("reads the head Fresh Branch last pushed, and what GitHub said", () => {
      expect(storedItems(listOf(ported()))[0]).toMatchObject({ copyPr: 12, copyHead: "b".repeat(40) });
      expect(storedItems(listOf(ported({ state: "merged", prNumber: 12, headSha: null, sentence: "" })))[0]).toMatchObject({ merged: true });
      // A record about another pull request (an earlier round's) says nothing about this one.
      const other = storedItems(listOf(ported({ state: "closed", prNumber: 9, headSha: null, sentence: "" })))[0]!;
      expect(other.outside).toBeUndefined();
    });

    it("offers no Merge box for a pull request closed or merged outside, and Try again for one with a new head", () => {
      const closed = summarise([runEnd], plain(), storedItems(listOf(ported({ state: "closed", prNumber: 12, headSha: null, sentence: "#12 was closed outside Fresh Branch." }))));
      expect(closed.items).toEqual([]);
      const queued: RunContext = { ...plain(), items: [{ pr: 7001, id: "pr:7001@1111111" }] };
      const closedQueued = summarise([runEnd], queued, storedItems(listOf(ported({ state: "closed", prNumber: 12, headSha: null, sentence: "" }))));
      expect(closedQueued.items[0]).toMatchObject({ state: "closed" });
      expect(closedQueued.boxes.filter((b) => b.pr === 7001)).toEqual([]);
      expect(renderIssue(closedQueued, { stripUrl: null }).body).toContain("7001 → #12 closed outside Fresh Branch");
      const merged = summarise([runEnd], plain(), storedItems(listOf(ported({ state: "merged", prNumber: 12, headSha: null, sentence: "" }))));
      expect(merged.items).toEqual([]);
      const moved = summarise([runEnd], plain(), storedItems(listOf(ported({ state: "head_changed", prNumber: 12, headSha: "c".repeat(40), sentence: "" }))));
      expect(moved.items[0]).toMatchObject({ state: "open", mergeStopped: "head_changed", gateStatus: "none" });
      expect(moved.boxes.map((b) => `${b.kind}:${b.pr}`)).toEqual(["retry:7001", "own-merges:null"]);
    });

    it("says what changed once, on the night it was found", () => {
      const queue = { total: 0, items: [], outside: ["#45 was closed outside Fresh Branch."] } as unknown as SavedQueue & { outside: string[] };
      const context = contextFor("2026-12-21", queue, null);
      expect(context.outside).toEqual(["#45 was closed outside Fresh Branch."]);
      const body = renderIssue(summarise([runEnd], context), { stripUrl: null }).body;
      expect(body.split("\n")).toContain("**Outside Fresh Branch:** #45 was closed outside Fresh Branch.");
      const next = renderIssue(summarise([runEnd], contextFor("2026-12-22", { ...queue, outside: [] }, null)), { stripUrl: null }).body;
      expect(next).not.toContain("Outside Fresh Branch");
    });
  });

  it("4. uses only the records of the item's current head, and lists an old head's open copy pull request as superseded", () => {
    const stored = storedItems(
      listOf([
        record("pr:7035@6f071ef", "verdict", "finished", VALID),
        record("pr:7035@6f071ef", "port", "finished", { ...READY, prNumber: 42 }),
        record("pr:7035@6f071ef", "gate-1", "finished", { action: "pass", attempt: 1, sentences: [], headSha: "a".repeat(40) }, "2026-12-20T16:00:00Z"),
        record("pr:7035@9abcdef", "verdict", "finished", { ...VALID, verdict: "ALREADY_FIXED", testSaid: "passes" }, "2026-12-19T15:00:00Z"),
      ]),
    );
    // Tonight's queue holds 7035 at 9abcdef, the night did not reach it, and the newest record is the old head's.
    const context: RunContext = { ...plain(), items: [{ pr: 7035, id: "pr:7035@9abcdef" }] };
    const summary = summarise([runEnd], context, stored);
    expect(summary.items[0]).toMatchObject({ id: "pr:7035@9abcdef", verdict: "ALREADY_FIXED", state: "not_ported" });
    expect(summary.items[0]!.copyPr).toBeUndefined();
    expect(summary.boxes.filter((b) => b.pr === 7035)).toEqual([]);
    expect(summary.superseded).toEqual([{ pr: 7035, copyPr: 42, head: "6f071ef", now: "9abcdef" }]);
    const body = renderIssue(summary, { stripUrl: null }).body;
    expect(body).toContain("Superseded (1)");
    expect(body).toContain("Superseded: 7035 (#42). It was ported from 6f071ef, and the pull request is now at 9abcdef, so the copy pull request is out of date and is not offered a merge.");
    // Without a head to go by, the newest records stand, as before.
    expect(summarise([runEnd], { ...plain(), items: [{ pr: 7035 }] }, stored).items[0]).toMatchObject({ id: "pr:7035@6f071ef", copyPr: 42 });
  });

  it("6. offers a park Try again while its upstream pull request is queued, and not once it has left the queue", () => {
    const parked = [
      record("pr:8010@144f112", "verdict", "finished", VALID),
      record("pr:8010@144f112", "port", "parked", null, undefined, { parked: { step: "re_review", reason: "The Reviewer still asks for a change." } }),
    ];
    const queued = summarise([runEnd], { ...plain(), items: [{ pr: 8010, id: "pr:8010@144f112" }] }, storedItems(listOf(parked)));
    expect(queued.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("retry:8010");
    const gone = summarise([runEnd], { ...plain(), items: [{ pr: 7001, id: "pr:7001@1111111" }] }, storedItems(listOf(parked)));
    expect(gone.items.find((i) => i.pr === 8010)).toBeUndefined();
    expect(gone.boxes.some((b) => b.kind === "retry")).toBe(false);
  });

  it("gives the report command's context the heads of tonight's queue", () => {
    const queue = queueOf("2026-12-20");
    const context = withQueueIds(contextOf("2026-12-20"), queue);
    expect(context.items!.find((f) => f.pr === 7035)!.id).toBe("pr:7035@6f071ef");
    expect(withQueueIds(plain(), queue)).toEqual(plain());
    expect(withQueueIds(contextOf("2026-12-20"), null)).toEqual(contextOf("2026-12-20"));
    expect(contextFor("2026-12-20", queue, null).items!.find((f) => f.pr === 7035)!.id).toBe("pr:7035@6f071ef");
  });
});
