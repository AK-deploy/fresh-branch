// The store keeps each stop's real reason, and the program knows its own pushes and merges: the report reads right
// across nights. Evidence: reviews/lfix-verify.json (critic items 4, 8, 9, 11, 13, 21, 22) and the thirteenth trial.
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { LegRecord } from "../src/checkpoints.js";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import { contextFor, withQueueIds, writeReport } from "../src/commands.js";
import { checkCopyPrs, outsideChange } from "../src/copyPrs.js";
import type { CopyPrView } from "../src/copyPrs.js";
import { readLedger } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { PROOF_STOPS } from "../src/legs.js";
import { parseTicks } from "../src/readback.js";
import { firstSentenceOf, renderIssue, summarise } from "../src/report.js";
import type { RunContext } from "../src/report.js";
import { runPaths } from "../src/runFolder.js";
import type { SavedQueue } from "../src/runFolder.js";
import { sameHead, storedItems } from "../src/storeFacts.js";

// The thirteenth trial's store and its 20 Dec night, copied from trial/state and trial/runs/2026-12-20.
const T13 = new URL("./fixtures/trial-13/", import.meta.url).pathname;
const realStore = () => fileCheckpointStore(join(T13, "state"));
const read = (file: string): string => readFileSync(join(T13, "runs", "2026-12-20", file), "utf8");

function record(item: string, leg: string, status: LegRecord["status"], output: unknown, updatedAt = "2026-12-20T15:00:00Z", more: Partial<LegRecord> = {}): LegRecord {
  const pr = Number(/^pr:(\d+)@/.exec(item)![1]);
  return { legId: `${item}/${leg}`, item, leg, status, input: { item: { id: item, pr, title: `Item ${pr}`, createdAt: "2025-01-02T00:00:00Z", diagramType: "gantt" } }, checkpoint: null, output, starts: {}, inflightStep: null, updatedAt, ...more };
}
const listOf = (records: LegRecord[]) => ({ list: () => records });
const VALID = { verdict: "VALID_TO_PORT", reason: "The bug survives.", checked: true, toPort: true, testSaid: "fails", carried: true };
const DECIDE = { verdict: "NEEDS_DECISION", reason: "Does `a.ts:203` keep v12's end rule? Then the port changes v12 output.", checked: false, toPort: false, testSaid: null, carried: false };
const READY = { ready: true, reason: "Opened.", branch: "port/7001", headSha: "a".repeat(40), prNumber: 12, prUrl: "u", carried: true, fixturesOutsideType: 0, checksGreen: true };
const PASS = (head: string) => ({ action: "pass", attempt: 1, sentences: [], headSha: head });
const runEnd: LedgerLine = { t: "2026-12-21T01:00:00+05:30", leg: "run", superstep: 1, kind: "run.end", role: "Clerk", item: null, sentence: "Ended 01:00. 0 not reached.", loud: true, data: { ended_hm: "01:00", not_reached: 0 } };
const plain = (more: Partial<RunContext> = {}): RunContext => ({ runId: "2026-12-21", queueTotal: 0, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec", ...more });
const boxes = (s: ReturnType<typeof summarise>) => s.boxes.map((b) => `${b.kind}:${b.pr}`);
const body = (s: ReturnType<typeof summarise>) => renderIssue(s, { stripUrl: null }).body;

describe("1. a Port anyway box carries its question", () => {
  it("asks the stored verdict's question in one sentence, cleaned", () => {
    const stored = storedItems(listOf([record("pr:7035@6f071ef", "verdict", "finished", { ...DECIDE, reason: "Ask @someone about `x.ts:3` first. More words." })]));
    expect(stored[0]!.verdictReason).toMatch(/^Ask/);
    const s = summarise([runEnd], plain({ items: [{ pr: 7035, id: "pr:7035@6f071ef" }] }), stored);
    const text = body(s);
    expect(text).toMatch(/- \[ \] Port 7035 \(gantt\) anyway: Ask someone about \\?`x\.ts:3\\?` first\. <!-- fb:2026-12-21:port-anyway:7035@6f071ef -->/);
    expect(text).not.toContain("@someone");
  });

  it("drops the Porter's lead-in and keeps a plain box when there is no question", () => {
    const porter = { ...READY, ready: false, prNumber: null, headSha: null, decision: "The port needs a decision: it changes v12 output" };
    const stored = storedItems(listOf([record("pr:7001@1111111", "verdict", "finished", VALID), record("pr:7001@1111111", "port", "finished", porter)]));
    expect(body(summarise([runEnd], plain({ items: [{ pr: 7001, id: "pr:7001@1111111" }] }), stored))).toContain("Port 7001 (gantt) anyway: it changes v12 output.");
    const bare = summarise([runEnd], plain({ items: [{ pr: 7002, id: "pr:7002@2222222" }] }), storedItems(listOf([record("pr:7002@2222222", "verdict", "finished", { ...DECIDE, reason: "" })])));
    expect(body(bare)).toContain("- [ ] Port 7002 (gantt) anyway. <!--");
  });

  it("reads the first sentence past file positions, abbreviations and code spans", () => {
    expect(firstSentenceOf("Keep `a. B` and schedule.ts:203 e.g. here. Then more.")).toBe("Keep `a. B` and schedule.ts:203 e.g. here.");
    expect(firstSentenceOf("No stop at all")).toBe("No stop at all");
    expect(firstSentenceOf("Ends!\nNext")).toBe("Ends!");
  });
});

describe("2 and 3. the 20 Dec report against the real store", () => {
  const lines = readLedger(read("ledger.jsonl"));
  const context = withQueueIds(JSON.parse(read("context.json")) as RunContext, JSON.parse(read("queue.json")) as SavedQueue);
  const summary = summarise(lines, context, storedItems(realStore()));
  const text = body(summary);

  it("counts what stands, not only tonight", () => {
    expect(text.split("\n")[0]).toBe("**39 decisions are yours.** Of the 40 pull requests stranded by v13, 40 have a verdict (0 new tonight), 0 were ported and 0 merged.");
  });

  it("says 7035's test failed on v13, from the leg that ran it, whatever night", () => {
    expect(storedItems(realStore()).find((s) => s.pr === 7035)).toMatchObject({ testSaid: "fails", baseRan: true });
    // The owner had ticked 7035, and its port parked before a pull request: it is listed with the ports, not as a question.
    const row = text.split("\n").find((l) => l.startsWith("7035 not ported · "))!;
    expect(row).toContain("answered by your tick · test fails on v13");
    expect(text.split("\n").some((l) => l.startsWith("7035 · "))).toBe(false);
    expect(row).not.toContain("reading only");
    expect(text).toMatch(/Port 8183 \(flowchart\) anyway: The proof expects/);
  });

  it("writes the same through the report command once the store holds the run", () => {
    const root = mkdtempSync(join(tmpdir(), "fresh-branch-t13-"));
    try {
      cpSync(join(T13, "runs", "2026-12-20"), join(root, "runs", "2026-12-20"), { recursive: true });
      cpSync(join(T13, "state"), stateDir(root), { recursive: true });
      writeReport(runPaths(root, "2026-12-20"), "2026-12-20");
      const report = readFileSync(runPaths(root, "2026-12-20").report, "utf8");
      expect(report).toContain("Of the 40 pull requests stranded by v13, ");
      expect(report).not.toContain("Port 7035 (gantt) anyway. <!--");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("4. a not-checked item keeps its line and its Try again box", () => {
  it("stores the reason and Tirion's reading, and shows them on every later night (verify-l hang2.mjs)", () => {
    const stored = storedItems(
      listOf([record("pr:7003@3333333", "verdict", "finished", { verdict: null, reason: "The contributor's test did not finish in 10 minutes on v13, so it was not checked.", checked: false, toPort: false, testSaid: null, carried: false, reading: { verdict: "VALID_TO_PORT", reason: "it hangs" } })]),
    );
    expect(stored[0]!.notChecked).toBe("The contributor's test did not finish in 10 minutes on v13, so it was not checked. Tirion's reading: VALID_TO_PORT, it hangs.");
    for (const night of [2, 3]) {
      const s = summarise([{ ...runEnd, t: `2026-12-2${night}T01:00:00+05:30` }], plain({ items: [{ pr: 7003, id: "pr:7003@3333333" }] }), stored);
      expect(boxes(s)).toEqual(["retry:7003"]);
      const text = body(s);
      expect(text).toContain("Try 7003 again. Not checked, below.");
      expect(text).toContain("Not checked: 7003. The contributor's test did not finish in 10 minutes on v13");
    }
  });

  it("a test that could not run says so", () => {
    const stored = storedItems(listOf([record("pr:7004@4444444", "verdict", "finished", { verdict: null, reason: "No test could run, so the item is not checked.", checked: false, toPort: false, testSaid: null, carried: false })]));
    expect(stored[0]!.notChecked).toBe("No test could run.");
  });
});

describe("5. a merge stop is stored with its real reason", () => {
  const ported = (merge: unknown, more: LegRecord[] = []) => [
    record("pr:7001@1111111", "verdict", "finished", VALID),
    record("pr:7001@1111111", "port", "finished", READY),
    record("pr:7001@1111111", "gate-1", "finished", { action: "handback", attempt: 1, sentences: [], headSha: "b".repeat(40) }, "2026-12-20T14:00:00Z"),
    record("pr:7001@1111111", "gate-2", "finished", PASS("b".repeat(40)), "2026-12-20T14:30:00Z"),
    record("pr:7001@1111111", "merge", "finished", merge),
    ...more,
  ];

  it("maps a trial proof that failed, timed out or did not run to three reasons", () => {
    expect(PROOF_STOPS).toEqual({ fail: "proof_failed", timed_out: "proof_timed_out", not_run: "proof_not_run" });
  });

  it("says the proof failed only when it failed, and offers the merge again when it did not finish or did not run (verify-l n1x2.mjs)", () => {
    const failed = summarise([runEnd], plain(), storedItems(listOf(ported({ merged: false, reason: "proof_failed", sentence: "" }))));
    expect(body(failed)).toContain("Its proof failed on the base branch");
    for (const [reason, words] of [["proof_timed_out", "did not finish"], ["proof_not_run", "did not run"]] as const) {
      const stored = storedItems(listOf(ported({ merged: false, reason, sentence: "The proof did not finish in 10 minutes." })));
      expect(stored[0]!.mergeStop?.reason).toBe(reason);
      const s = summarise([runEnd], plain(), stored);
      expect(boxes(s)).toContain("merge:7001");
      const text = body(s);
      expect(text).not.toContain("proof failed");
      expect(text).toContain(`Last time its proof ${words} on the base branch.`);
      expect(text).toContain(`7001 → #12 open · not merged, its proof ${words} on the base branch`);
    }
  });

  it("stores no head_changed when the new head is one this program pushed", () => {
    const own = storedItems(listOf(ported({ merged: false, reason: "head_changed", sentence: "", liveHead: "b".repeat(40) })));
    expect(own[0]!.pushedHeads).toEqual(["a".repeat(40), "b".repeat(40)]);
    expect(own[0]!.mergeStop).toBeUndefined();
    expect(boxes(summarise([runEnd], plain(), own))).toContain("merge:7001");
    // Without the head read, a gate repair finished after the attempt is the program's own push.
    const repaired = storedItems(listOf(ported({ merged: false, reason: "head_changed", sentence: "" }).map((r) => (r.leg === "merge" ? { ...r, updatedAt: "2026-12-20T14:10:00Z" } : r))));
    expect(repaired[0]!.mergeStop).toBeUndefined();
    const foreign = storedItems(listOf(ported({ merged: false, reason: "head_changed", sentence: "", liveHead: "c".repeat(40) })));
    expect(foreign[0]!.mergeStop?.reason).toBe("head_changed");
    expect(boxes(summarise([runEnd], plain(), foreign))).not.toContain("merge:7001");
  });

  it("tells heads apart by their first characters only when both are given", () => {
    expect(sameHead("abcdef1", "abcdef1234")).toBe(true);
    expect(sameHead("", "abc")).toBe(false);
  });
});

describe("6. copy pull requests read after the night's own merges, and one new upstream head", () => {
  const OLD = "pr:7035@6f071ef";
  const NEW = "pr:7035@9abcdef";
  const HEAD1 = "1".repeat(40);
  const HEAD2 = "2".repeat(40);
  /** 7035 ported from 6f071ef into #42, then from 9abcdef into the same #42 (port/7035 reused). */
  const twoHeads = (more: LegRecord[] = []) => [
    record(OLD, "verdict", "finished", VALID, "2026-12-19T15:00:00Z"),
    record(OLD, "port", "finished", { ...READY, prNumber: 42, headSha: HEAD1 }, "2026-12-19T16:00:00Z"),
    record(OLD, "gate-1", "finished", PASS(HEAD1), "2026-12-19T17:00:00Z"),
    record(NEW, "verdict", "finished", VALID, "2026-12-20T15:00:00Z"),
    record(NEW, "port", "finished", { ...READY, prNumber: 42, headSha: HEAD2 }, "2026-12-20T16:00:00Z"),
    record(NEW, "gate-1", "finished", PASS(HEAD2), "2026-12-20T17:00:00Z"),
    ...more,
  ];
  const memory = (records: LegRecord[]) => {
    const all = [...records];
    return {
      list: () => all,
      load: (id: string) => all.find((r) => r.legId === id) ?? null,
      save: (r: LegRecord) => {
        const at = all.findIndex((x) => x.legId === r.legId);
        if (at >= 0) all[at] = r;
        else all.push(r);
      },
    };
  };
  const view = (state: string, head: string | null, reads: number[] = []) => async (n: number): Promise<CopyPrView> => {
    reads.push(n);
    return { state, mergedAt: state === "MERGED" ? "2026-12-21T00:00:00Z" : null, headRefOid: head };
  };
  const now = () => new Date("2026-12-21T16:30:00Z");

  it("reads #42 once and finds no outside change when it is at a head this program pushed (verify-l p34.mjs, x1.mjs)", async () => {
    const store = memory(twoHeads());
    const reads: number[] = [];
    expect(await checkCopyPrs(store, view("OPEN", HEAD2, reads), now)).toEqual({ sentences: [] });
    expect(reads).toEqual([42]);
    expect(store.list().some((r) => r.leg === "copy-pr")).toBe(false);
    expect(outsideChange({ state: "OPEN", mergedAt: null, headRefOid: HEAD1.slice(0, 7) }, 42, [HEAD1, HEAD2])).toBeNull();
  });

  it("records a head nobody here pushed on the newest head's records, once", async () => {
    const store = memory(twoHeads());
    expect((await checkCopyPrs(store, view("OPEN", "3".repeat(40)), now)).sentences).toEqual(["#42 has a new head that Fresh Branch did not push."]);
    expect(store.load(`${NEW}/copy-pr`)).not.toBeNull();
    expect(store.load(`${OLD}/copy-pr`)).toBeNull();
  });

  it("never calls a merge this program made outside: merged by any head, or by a merge leg past its merge step (verify-l p3b.mjs, outside.mjs)", async () => {
    const merged = memory(twoHeads([record(NEW, "merge", "finished", { merged: true, reason: "ticked", sentence: "" })]));
    const reads: number[] = [];
    expect(await checkCopyPrs(merged, view("MERGED", HEAD2, reads), now)).toEqual({ sentences: [] });
    const running = memory(twoHeads([record(NEW, "merge", "running", null, undefined, { starts: { merge: 1 }, inflightStep: "issue_edit" })]));
    expect(await checkCopyPrs(running, view("MERGED", HEAD2, reads), now)).toEqual({ sentences: [] });
    expect(reads).toEqual([]);
    expect(storedItems(running).find((s) => s.id === NEW)!.mergingHere).toBe(true);
  });

  it("offers the merge of the new head's port and no Superseded line when both heads share #42", () => {
    const s = summarise([runEnd], plain({ items: [{ pr: 7035, id: NEW }] }), storedItems(listOf(twoHeads())));
    expect(s.superseded).toEqual([]);
    expect(boxes(s)).toContain("merge:7035");
    expect(body(s)).not.toContain("Superseded");
    // Once 7035 has left the queue, its newest work stands, not the old head's.
    const gone = summarise([runEnd], plain({ items: [] }), storedItems(listOf(twoHeads())));
    expect(gone.items[0]).toMatchObject({ id: NEW, state: "open" });
    expect(boxes(gone)).toContain("merge:7035");
  });

  it("lists an old head's own copy pull request once under Superseded, with no Merge box for it", () => {
    const records = twoHeads().map((r) => (r.item === NEW && r.leg === "port" ? record(NEW, "port", "finished", { ...READY, prNumber: 43, headSha: HEAD2 }, r.updatedAt) : r));
    const s = summarise([runEnd], plain({ items: [{ pr: 7035, id: NEW }] }), storedItems(listOf([...records, record(OLD, "gate-2", "finished", PASS(HEAD1))])));
    expect(s.superseded).toEqual([{ pr: 7035, copyPr: 42, head: "6f071ef", now: "9abcdef" }]);
    const text = body(s);
    expect(text.match(/Superseded: 7035 \(#42\)/g)).toHaveLength(1);
    expect(text).toContain("Merge 7035 (#43, gantt).");
    expect(text).not.toContain("Merge 7035 (#42");
  });
});

describe("7 and 8. what the next night does with a leg the night left", () => {
  const left = (leg: string, data: Record<string, unknown>): LedgerLine => ({ ...runEnd, t: "2026-12-21T00:59:00+05:30", leg, kind: "leg.left", role: "Gate", item: leg.split("/")[0]!, sentence: "", loud: true, data });

  it("writes Carried only for legs the next night resumes; a merge leg refused before its merge step is re-checked", () => {
    const s = summarise([left("pr:7001@1111111/merge", { step: "ready", next: "recheck" }), left("pr:7002@2222222/port", { step: "review", next: "resume" }), runEnd], plain());
    const text = body(s);
    expect(text).toContain("Merge 7001: The night ended before ready. Re-checked next night against that night's ticks.");
    expect(text).not.toContain("Carried to the next night: 7001");
    expect(text).toContain("Carried to the next night: 7002. The night ended before review.");
    // An older ledger line without `next` reads the same from its leg and step.
    expect(body(summarise([left("pr:7001@1111111/merge-2", { step: "trial" }), runEnd], plain()))).toContain("Re-checked next night (1)");
    expect(body(summarise([left("pr:7001@1111111/merge", { step: "issue_edit" }), runEnd], plain()))).toContain("Carried to the next night: 7001. The night ended before issue_edit.");
  });

  it("says no repair starts in the last 30 minutes, not that the night ended", () => {
    const s = summarise([left("pr:7004@4444444/gate-1", { step: "repair", reason: "last_stretch", minutes: 30, next: "resume" }), runEnd], plain());
    expect(body(s)).toContain("Carried to the next night: 7004. No repair starts in the last 30 minutes.");
  });
});

describe("9. run --only-pr keeps every other item's stored lines and boxes (verify-l x3.mjs)", () => {
  it("lists the store's parks and questions with their boxes on a drill night", () => {
    const records = [
      record("pr:8010@144f112", "verdict", "finished", VALID),
      record("pr:8010@144f112", "port", "parked", null, undefined, { parked: { step: "re_review", reason: "The Reviewer still asks for a change." } }),
      record("pr:7611@69ed79a", "verdict", "finished", { ...DECIDE, reason: "It changes v12 output." }),
    ];
    const drill = plain({ queueTotal: 1, items: [{ pr: 9000, id: "pr:9000@1234567" }], onlyPr: 9000 });
    const s = summarise([runEnd], drill, storedItems(listOf(records)));
    expect(boxes(s)).toEqual(expect.arrayContaining(["retry:8010", "port-anyway:7611"]));
    const text = body(s);
    expect(parseTicks(text).map((t) => t.id)).toEqual(expect.arrayContaining(["2026-12-21:retry:8010@144f112", "2026-12-21:port-anyway:7611@69ed79a"]));
    expect(text).toContain("Port 7611 (gantt) anyway: It changes v12 output.");
    // Without --only-pr the queue decides, as before.
    expect(boxes(summarise([runEnd], plain({ items: [{ pr: 9000, id: "pr:9000@1234567" }] }), storedItems(listOf(records))))).toEqual([]);
    const queue = { total: 1, items: [], refused: [], onlyPr: 9000 } as unknown as SavedQueue & { onlyPr: number };
    expect(contextFor("2026-12-21", queue, null).onlyPr).toBe(9000);
  });
});
