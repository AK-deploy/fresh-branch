import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { FileWorkflowRunStore } from "@future-agi/omega-core";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCheckpointStore } from "../src/checkpoints.js";
import type { CheckpointStore } from "../src/checkpoints.js";
import {
  LegStopped,
  NOT_JUDGED,
  NO_FAILING_PROOF,
  PORT_STUCK,
  REWRITTEN_PASSES,
  TEST_TIMED_OUT,
  commitMarker,
  commitOnce,
  editIssueOnce,
  examinerNotes,
  legId,
  mergedMarker,
  portBranch,
  repairNotes,
  runLeg,
  settleVerdict,
} from "../src/legs.js";
import type { GateOutput, Item, MergeOutput, PortOutput, VerdictOutput } from "../src/legs.js";
import type { Crew } from "../src/legs.js";
import { LONG, grows, growsAsync } from "./fast.js";

describe("markers on long hostile text", () => {
  it("commitMarker keeps letters, digits and single dashes as before, and is quick on a long id", () => {
    expect(commitMarker("pr:7311@08e038d/port")).toBe("Fresh-Branch-Leg: 7311-08e038d-port");
    expect(commitMarker("pr:--a..b--")).toBe("Fresh-Branch-Leg: a-b");
    expect(grows((n) => commitMarker(`pr:${"-!".repeat(n)}x${"-".repeat(n)}y`))).toBe("Fresh-Branch-Leg: x-y");
  });

  it("editIssueOnce drops the body's closing blank lines as before, and is quick on a long run of them", async () => {
    const edits: string[] = [];
    const crewWith = (body: string): Crew => ({ readIssue: async () => body, editIssue: async (next: string) => void edits.push(next) }) as unknown as Crew;
    await editIssueOnce(crewWith("Body\n\n\n"), "<!-- m -->", "Line");
    expect(edits).toEqual(["Body\n\nLine <!-- m -->\n"]);
    await growsAsync(async (n) => editIssueOnce(crewWith(`${"\n".repeat(n)}x`), "<!-- m -->", "Line"));
    // The runs are the warm-up, the one on LONG and the one on eight times that; the second one edited the body of LONG lines.
    expect(edits[2]).toBe(`${"\n".repeat(LONG)}x\n\nLine <!-- m -->\n`);
  });
});
import type { DraftPrRequest } from "../src/gitOps.js";
import { isOurCommit } from "../src/gitOps.js";
import { NightEnded, ParkItem } from "../src/failures.js";
import { FakeClock, FakeCrew, NEW_ISSUES_GATE, OK_GATE } from "./fakeCrew.js";
import type { ItemScript } from "./fakeCrew.js";

const ITEM: Item = { id: "pr:6970@08e038d", pr: 6970, title: "fix(sankey): prevent link thickness changes", createdAt: "2025-09-21", diagramType: "sankey" };
const SCRIPT: ItemScript = { verdict: "VALID_TO_PORT", reason: "The same input still errors.", base: "fail" };

let dir = "";
let store: CheckpointStore;
let clock: FakeClock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fresh-branch-legs-"));
  store = fileCheckpointStore(dir);
  clock = new FakeClock("2026-12-21T19:02:11+05:30");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function crew(script: Partial<ItemScript> = {}): FakeCrew {
  return new FakeCrew(clock, { [ITEM.pr]: { ...SCRIPT, ...script } });
}
const deps = (c: FakeCrew) => ({ crew: c, store, now: () => clock.now() });

describe("settleVerdict", () => {
  const proposed = { verdict: "VALID_TO_PORT" as const, reason: "r" };
  it("keeps a verdict no test can show, unchecked", () => {
    expect(settleVerdict({ verdict: "NEEDS_DECISION", reason: "r" }, { ran: false }, "not_run")).toMatchObject({ verdict: "NEEDS_DECISION", checked: false, toPort: false });
  });
  it("prints no verdict when the proof did not run", () => {
    expect(settleVerdict(proposed, { ran: false }, "not_run").verdict).toBeNull();
    expect(settleVerdict(proposed, { ran: true, carried: true }, "not_run").verdict).toBeNull();
  });
  it("turns a passing base run into ALREADY_FIXED when Tirion read it so, and a failing one into a port", () => {
    const fixed = { verdict: "ALREADY_FIXED" as const, reason: "Fixed in the rewrite." };
    expect(settleVerdict(fixed, { ran: true, carried: true }, "pass")).toMatchObject({ verdict: "ALREADY_FIXED", reason: "Fixed in the rewrite.", checked: true, toPort: false, testSaid: "passes" });
    expect(settleVerdict(proposed, { ran: true, carried: false }, "fail")).toMatchObject({ verdict: "VALID_TO_PORT", reason: "r", checked: false, toPort: true, testSaid: "fails" });
  });
  it("never lets the reason contradict the verdict: a failing test over an ALREADY_FIXED reading says what the test showed first", () => {
    const out = settleVerdict({ verdict: "ALREADY_FIXED", reason: "v13 no longer pads the links." }, { ran: true, carried: true }, "fail");
    expect(out).toMatchObject({ verdict: "VALID_TO_PORT", toPort: true, reading: { verdict: "ALREADY_FIXED" } });
    expect(out.reason).toBe("The contributor's test fails on v13 untouched, so the bug is still there. Tirion's reading: v13 no longer pads the links.");
  });
  it("ports with a rewritten proof when the contributor's test passes but the rewritten one fails", () => {
    const out = settleVerdict(proposed, { ran: true, carried: true }, "pass", { ran: true, result: "fail" });
    expect(out).toMatchObject({ verdict: "VALID_TO_PORT", reason: "r", toPort: true, testSaid: "fails", carried: false, checked: false, disagree: true, rewritten: true });
  });
  it("leaves it to a person when both tests pass but the reading says the bug is still there", () => {
    const out = settleVerdict({ verdict: "VALID_TO_PORT", reason: "Padding still changes thickness." }, { ran: true, carried: true }, "pass", { ran: true, result: "pass" });
    expect(out).toMatchObject({ verdict: "NEEDS_DECISION", toPort: false, testSaid: "passes", carried: false, disagree: true, rewritten: true });
    expect(out.reason).toBe("The contributor's test and a rewritten test both pass on v13, but the code reading says the bug is still there: Padding still changes thickness.");
  });
  it("leaves it to a person when the rewritten test could not run", () => {
    const out = settleVerdict(proposed, { ran: true }, "pass", { ran: false, result: "not_run" });
    expect(out).toMatchObject({ verdict: "NEEDS_DECISION", disagree: true, rewritten: false });
    expect(out.reason).toBe("The contributor's test passes on v13 and no rewritten test could run, but the code reading says the bug is still there: r");
    expect(settleVerdict({ verdict: "VALID_TO_PORT", reason: "" }, { ran: true }, "pass").reason).toMatch(/still there\.$/);
  });
  it("keeps Tirion's reading on every verdict", () => {
    expect(settleVerdict(proposed, { ran: false }, "not_run").reading).toEqual({ verdict: "VALID_TO_PORT", reason: "r" });
    expect(settleVerdict({ verdict: "ALREADY_FIXED", reason: "" }, { ran: true }, "fail").reason).toBe("The contributor's test fails on v13 untouched, so the bug is still there.");
  });
});

describe("a base run that hit its time limit", () => {
  it("makes the item not checked with the sentence, keeping Tirion's proposal as its reading", () => {
    expect(settleVerdict({ verdict: "VALID_TO_PORT", reason: "r" }, { ran: true, carried: true }, "timed_out")).toMatchObject({ verdict: null, reason: TEST_TIMED_OUT, checked: false, toPort: false, testSaid: null, reading: { verdict: "VALID_TO_PORT", reason: "r" } });
    expect(settleVerdict({ verdict: "ALREADY_FIXED", reason: "r" }, { ran: true }, "timed_out")).toMatchObject({ verdict: null, reason: TEST_TIMED_OUT, toPort: false, reading: { verdict: "ALREADY_FIXED" } });
    expect(TEST_TIMED_OUT).toBe("The contributor's test did not finish in 10 minutes on v13, so it was not checked.");
  });

  it("ends the verdict leg with that sentence, with no Reproduce step", async () => {
    const c = crew({ base: "timed_out" });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: null, reason: TEST_TIMED_OUT, toPort: false, checked: false, reading: { verdict: "VALID_TO_PORT" } });
    expect(c.calls.filter((call) => call.startsWith("reproduce"))).toEqual([]);
  });

  it("does not take a rewritten test that hit its limit for one that ran", () => {
    const out = settleVerdict({ verdict: "VALID_TO_PORT", reason: "r" }, { ran: true }, "pass", { ran: false, result: "timed_out" });
    expect(out).toMatchObject({ verdict: "NEEDS_DECISION", rewritten: false });
  });

  it("parks a port leg whose proof run did not finish, with the sentence", async () => {
    const error = await runLeg(deps(crew({ says: [{ kind: "proof_wrong", sentence: "No label." }], bases: ["timed_out"] })), ITEM, "port", {}).catch((e: unknown) => e);
    expect(((error as LegStopped).failure as Error).message).toBe(TEST_TIMED_OUT);
    const first = await runLeg(deps(crew({ bases: ["timed_out"] })), { ...ITEM, id: "pr:6970@aaaaaaa" }, "port", { proofFirst: true }).catch((e: unknown) => e);
    expect(((first as LegStopped).failure as Error).message).toBe(TEST_TIMED_OUT);
  });
});

describe("the end of the night in a leg", () => {
  it("leaves a leg where it is when its next step may not start, and resumes it from there", async () => {
    const c = crew();
    const refuse = (step: string): boolean => step !== "review";
    const error = await runLeg({ ...deps(c), mayStart: refuse }, ITEM, "port", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegStopped);
    expect((error as LegStopped).failure).toBeInstanceOf(NightEnded);
    expect((error as LegStopped).step).toBe("review");
    const record = store.load(legId(ITEM.id, "port"))!;
    expect(record.status).toBe("running");
    expect(record.failures).toBeUndefined();
    // The refused step never started, so it is no attempt.
    expect(record.starts["review"] ?? 0).toBe(0);
    expect(c.count("push")).toBe(0);
    const portCalls = c.calls.filter((call) => call.startsWith("port ")).length;

    const done = await runLeg(deps(c), ITEM, "port", {});
    expect(done.resumed).toBe(true);
    expect(c.calls.filter((call) => call.startsWith("port ")).length).toBe(portCalls);
    expect([c.count("commit"), c.count("push"), c.count("open_pr")]).toEqual([1, 1, 1]);
  });

  it("does not ask about a step that has nothing to do", async () => {
    const asked: string[] = [];
    await runLeg({ ...deps(crew()), mayStart: (step: string) => (asked.push(step), true) }, ITEM, "verdict", {});
    expect(asked).toEqual(["propose", "proof", "base_run", "compare", "decide"]);
  });

  it("keeps the time of the push in the leg's record, and not for a leg that pushed nothing", async () => {
    clock = new FakeClock("2026-12-21T19:02:11+05:30");
    const pushed = crew();
    await runLeg(deps(pushed), ITEM, "port", {});
    const at = store.load(legId(ITEM.id, "port"))!.pushedAt;
    expect(at).toBeDefined();
    expect(Date.parse(at!)).toBeGreaterThanOrEqual(Date.parse("2026-12-21T19:02:11+05:30"));
    const blocked = { ...ITEM, id: "pr:6970@bbbbbbb" };
    await runLeg(deps(crew({ green: false })), blocked, "port", {});
    expect(store.load(legId(blocked.id, "port"))!.pushedAt).toBeUndefined();
  });
});

describe("the verdict leg's decide step, with a fake crew", () => {
  const steps = (c: FakeCrew) => c.calls.filter((x) => !x.startsWith("propose"));
  it("base run passes and Tirion proposed ALREADY_FIXED: ALREADY_FIXED, with no Reproduce step", async () => {
    const c = crew({ verdict: "ALREADY_FIXED", reason: "Fixed in v13.", base: "pass" });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: "ALREADY_FIXED", reason: "Fixed in v13.", toPort: false, testSaid: "passes" });
    expect(steps(c)).toEqual(["proof 6970", "base 6970"]);
  });
  it("base run fails: VALID_TO_PORT, with no Reproduce step", async () => {
    const c = crew({ base: "fail" });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: "VALID_TO_PORT", toPort: true, carried: true });
    expect(steps(c)).toEqual(["proof 6970", "base 6970"]);
  });
  it("base run passes, Tirion proposed VALID_TO_PORT, the rewritten test fails: VALID_TO_PORT with a rewritten proof", async () => {
    const c = crew({ bases: ["pass", "fail"] });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: "VALID_TO_PORT", toPort: true, carried: false, rewritten: true, disagree: true });
    expect(steps(c)).toEqual(["proof 6970", "base 6970", "reproduce 6970", "base 6970"]);
    expect(c.tirionCalls.map((t) => t.key)).toContain("pr:6970@08e038d/verdict/reproduce/1");
  });
  it("base run passes, Tirion proposed VALID_TO_PORT, the rewritten test passes too: NEEDS_DECISION", async () => {
    const c = crew({ base: "pass" });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: "NEEDS_DECISION", toPort: false, rewritten: true, disagree: true });
    expect(out.reason).toBe(`The contributor's test and a rewritten test both pass on v13, but the code reading says the bug is still there: ${SCRIPT.reason}`);
    expect(steps(c)).toEqual(["proof 6970", "base 6970", "reproduce 6970", "base 6970"]);
  });
  it("base run passes, the rewritten test cannot run: NEEDS_DECISION", async () => {
    const c = crew({ bases: ["pass", "not_run"] });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: "NEEDS_DECISION", rewritten: false, disagree: true });
  });
  it("a proof that did not load or whose tests were all skipped: not checked, with the sentence and Tirion's reading", async () => {
    const sentence = "The tests did not run: Error: Cannot find module.";
    const c = crew({ verdict: "ALREADY_FIXED", reason: "Fixed in v13.", base: { result: "not_run", sentence } });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: null, reason: sentence, checked: false, toPort: false, testSaid: null, reading: { verdict: "ALREADY_FIXED", reason: "Fixed in v13." } });
    expect(steps(c)).toEqual(["proof 6970", "base 6970"]);
    expect(settleVerdict({ verdict: "VALID_TO_PORT", reason: "r" }, { ran: true }, { result: "not_run", sentence: "Every test was skipped, so none ran." })).toMatchObject({ verdict: null, reason: "Every test was skipped, so none ran.", toPort: false });
  });
  it("an answer with no readable verdict: not judged, no proof, never a port", async () => {
    const c = crew({ verdict: null, reason: NOT_JUDGED });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: null, judged: false, toPort: false, checked: false, reason: NOT_JUDGED });
    expect(steps(c)).toEqual([]);
  });
  it("no test could run: no verdict, with Tirion's reading kept", async () => {
    const c = crew({ base: "not_run" });
    const out = (await runLeg(deps(c), ITEM, "verdict", {})).output as VerdictOutput;
    expect(out).toMatchObject({ verdict: null, checked: false, reading: { verdict: "VALID_TO_PORT", reason: SCRIPT.reason } });
    expect(steps(c)).toEqual(["proof 6970", "base 6970"]);
  });
});

describe("look-before-act helpers", () => {
  it("commits once per marker", async () => {
    const c = crew();
    const first = await commitOnce(c, "port/1", "M: x", "Port 1");
    const second = await commitOnce(c, "port/1", "M: x", "Port 1");
    expect(first.created).toBe(true);
    expect(second).toEqual({ created: false, sha: first.sha });
    expect(c.count("commit")).toBe(1);
  });
  it("puts the trailers between the message and the marker, and a second run finds the marker and adds nothing", async () => {
    const c = crew();
    const trailers = ["Tirion-Session: sess_a", "Tirion-Session: sess_b"];
    const first = await commitOnce(c, "port/1", "Fresh-Branch-Leg: x", "Port 1", trailers);
    expect(c.commits.get("port/1")![0]!.message).toBe("Port 1\n\nTirion-Session: sess_a\nTirion-Session: sess_b\nFresh-Branch-Leg: x");
    const second = await commitOnce(c, "port/1", "Fresh-Branch-Leg: x", "Port 1", [...trailers, "Tirion-Session: sess_c"]);
    expect(second).toEqual({ created: false, sha: first.sha });
    expect(c.commits.get("port/1")).toHaveLength(1);
  });
  it("edits the issue once per marker", async () => {
    const c = crew();
    expect(await editIssueOnce(c, mergedMarker("x"), "x merged.")).toEqual({ edited: true });
    expect(await editIssueOnce(c, mergedMarker("x"), "x merged.")).toEqual({ edited: false });
    expect(c.issueBody).toContain("x merged. <!-- merged:x -->");
    expect(c.count("issue_edit")).toBe(1);
  });
});

describe("runLeg", () => {
  it("runs the verdict leg and never runs a finished leg again", async () => {
    const c = crew();
    const run = await runLeg(deps(c), ITEM, "verdict", {});
    expect(run.legId).toBe("pr:6970@08e038d/verdict");
    expect(run.output as VerdictOutput).toMatchObject({ verdict: "VALID_TO_PORT", toPort: true, checked: true });
    expect(c.tirionCalls.map((t) => t.key)).toEqual(["pr:6970@08e038d/verdict/propose/1", "pr:6970@08e038d/verdict/proof/1"]);
    const again = await runLeg(deps(c), ITEM, "verdict", {});
    expect(again.alreadyFinished).toBe(true);
    expect(c.tirionCalls).toHaveLength(2);
  });

  it("saves each leg run in Omega's file run store under the state folder, and keeps its id in the leg record", async () => {
    await runLeg(deps(crew()), ITEM, "verdict", {});
    const id = legId(ITEM.id, "verdict");
    const ids = store.load(id)?.omegaRuns ?? [];
    expect(ids).toHaveLength(1);
    expect(store.runStorePath).toBe(join(dir, "omega", "runs.json"));
    const saved = await new FileWorkflowRunStore(store.runStorePath).get(ids[0]!);
    expect(saved).toMatchObject({ id: ids[0], status: "succeeded", metadata: { legId: id, runId: id } });
  });

  it("keeps the Omega run of a leg that stopped, and the run that finished it after the restart", async () => {
    const c = crew();
    c.kill = { at: "push", when: "after" };
    await runLeg(deps(c), ITEM, "port", {}).catch(() => undefined);
    const id = legId(ITEM.id, "port");
    await runLeg(deps(c), ITEM, "port", {});
    const ids = store.load(id)?.omegaRuns ?? [];
    expect(ids.length).toBeGreaterThanOrEqual(1);
    const last = await new FileWorkflowRunStore(store.runStorePath).get(ids[ids.length - 1]!);
    expect(last?.status).toBe("succeeded");
  });

  it("finishes a leg whose run cannot be saved to the run store", async () => {
    writeFileSync(join(dir, "blocker"), "a file, not a folder");
    const blocked: CheckpointStore = { ...store, runStorePath: join(dir, "blocker", "omega", "runs.json") };
    const run = await runLeg({ ...deps(crew()), store: blocked }, ITEM, "verdict", {});
    expect(run.output as VerdictOutput).toMatchObject({ verdict: "VALID_TO_PORT" });
    expect(store.load(legId(ITEM.id, "verdict"))?.omegaRuns).toBeUndefined();
  });

  it("skips the proof for a verdict that no test can show", async () => {
    const c = crew({ verdict: "OBSOLETE_IN_V13" });
    const run = await runLeg(deps(c), ITEM, "verdict", {});
    expect(run.output as VerdictOutput).toMatchObject({ verdict: "OBSOLETE_IN_V13", toPort: false });
    expect(c.calls).toEqual(["propose 6970"]);
  });

  it("runs the port leg: one commit, one push, one draft pull request", async () => {
    const c = crew();
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, branch: "port/6970", prNumber: 2, checksGreen: true });
    expect(c.effects.map((e) => e.kind)).toEqual(["tirion", "commit", "push", "open_pr"]);
    expect(c.commits.get(portBranch(ITEM))?.[0]?.message).toContain(commitMarker(legId(ITEM.id, "port")));
    expect(c.remote.get("port/6970")).toBe(out.headSha);
  });

  it("cleans the draft pull request's title and body so the upstream title notifies no one", async () => {
    const c = crew();
    const sent: DraftPrRequest[] = [];
    const create = c.git.createDraftPr.bind(c.git);
    c.git.createDraftPr = async (request) => (sent.push(request), create(request));
    const noisy = { ...ITEM, title: "fix(sankey): thanks @knsv, closes #6969 and mermaid-js/mermaid#7000" };
    const out = (await runLeg(deps(c), noisy, "port", {})).output as PortOutput;
    expect(out.ready).toBe(true);
    expect(sent[0]!.title).toBe("Port 6970: fix(sankey): thanks knsv, closes PR 6969 and PR 7000");
    expect(sent[0]!.body).toContain("Ported from https://redirect.github.com/mermaid-js/mermaid/pull/6970: fix(sankey): thanks knsv, closes PR 6969 and PR 7000.");
    expect(sent[0]!.body).toContain("<!-- item:6970 -->");
    expect(c.commits.get("port/6970")![0]!.message).toContain("Fresh-Branch-Leg: 6970-08e038d-port");
  });

  it("writes the copy pull request body from the port's own facts, in order, with the notes of the review that stands", async () => {
    const c = crew({
      reviews: ["fix", "pass"],
      reviewNotes: ["Rename the variable."],
      notes: { decided: "Decided in D954 (https://github.com/fresh-branch/copy/issues/1).", body: ["Rewrote the v12 capture of sankey, because the Porter said: Fixture changed."] },
      facts: { upstream: "mermaid-js/mermaid", stat: " ganttDb.ts | 2 +-" },
      checks: [{ check: "lint", result: "pass", seconds: 7.2, sentence: "Lint found no error in 5 changed files." }],
    });
    const item = { ...ITEM, author: "EHel00", verdictSaid: { verdict: "VALID_TO_PORT" as const, reason: "The bug survives." } };
    await runLeg(deps(c), item, "port", {});
    const body = c.prs[0]!.body;
    const order = [
      "Ported from https://redirect.github.com/mermaid-js/mermaid/pull/6970: fix(sankey): prevent link thickness changes, by EHel00.",
      "The verdict: VALID_TO_PORT. The bug survives.",
      "Decided in D954",
      "ganttDb.ts | 2 +-",
      "- Lint found no error in 5 changed files. It took 7.2 seconds.",
      "- Rewrote the v12 capture of sankey",
      "### Reviewer's notes\n\n- Rename the variable.",
      "<!-- item:6970 -->",
    ].map((t) => body.indexOf(t));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("names the sessions in the port commit and ends the built part of the body with them", async () => {
    const c = crew({ sessions: ["sess_aaa111", "sess_bbb222"], facts: { upstream: "mermaid-js/mermaid", stat: " ganttDb.ts | 2 +-" }, checks: [{ check: "lint", result: "pass", seconds: 1, sentence: "Lint found no error." }] });
    await runLeg(deps(c), ITEM, "port", {});
    const message = c.commits.get("port/6970")![0]!.message;
    expect(message).toContain("\n\nTirion-Session: sess_aaa111\nTirion-Session: sess_bbb222\nFresh-Branch-Leg: 6970-08e038d-port");
    expect(isOurCommit(message)).toBe(true);
    const body = c.prs[0]!.body;
    expect(body).toContain("Built by Tirion in sessions sess_aaa111, sess_bbb222.");
    expect(body.indexOf("ganttDb.ts | 2 +-")).toBeLessThan(body.indexOf("Built by Tirion"));
    expect(body.indexOf("Built by Tirion")).toBeLessThan(body.indexOf("### Checks"));
  });

  it("commits as before and adds no built sentence when the port has no Tirion session", async () => {
    const c = crew();
    await runLeg(deps(c), ITEM, "port", {});
    expect(c.commits.get("port/6970")![0]!.message).toBe("Port 6970: fix(sankey): prevent link thickness changes\n\nFresh-Branch-Leg: 6970-08e038d-port");
    expect(c.prs[0]!.body).not.toContain("Built by Tirion");
  });

  it("opens a body with no empty headings for a port with no decision, capture or note", async () => {
    const c = crew();
    await runLeg(deps(c), ITEM, "port", {});
    expect(c.prs[0]!.body).not.toMatch(/### (v12 captures|Reviewer's notes|Files changed)/);
    expect(c.prs[0]!.body).toContain("Ported from https://redirect.github.com/mermaid-js/mermaid/pull/6970");
    expect(c.prs[0]!.body).not.toContain("Decided in");
  });

  it("writes the commit marker in letters, digits and dashes only", () => {
    expect(commitMarker("pr:7311@08e038d/port")).toBe("Fresh-Branch-Leg: 7311-08e038d-port");
    expect(commitMarker("pr:7311@08e038d/gate-2")).toBe("Fresh-Branch-Leg: 7311-08e038d-gate-2");
  });

  it("makes no side effect when the Examiner blocks the port or the Reviewer downgrades it", async () => {
    const blocked = crew({ green: false });
    const out = (await runLeg(deps(blocked), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, checksGreen: false, fixturesOutsideType: 2, headSha: null, blockedCheck: "render comparison" });
    expect(blocked.count("push") + blocked.count("commit") + blocked.count("open_pr")).toBe(0);
  });

  it("3. sends an Examiner block back to the Porter once, in the same worktree, with its sentence and what the check printed", async () => {
    const c = crew({ greens: [false, true] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, sentBack: true, checksGreen: true });
    expect(out.parkReason).toBeUndefined();
    expect(c.portNotes.map((p) => [p.name, p.from, p.tree, p.notes])).toEqual([
      ["port 6970", undefined, "fresh", []],
      ["send_back 6970", "examiner", "same", ["Two fixtures changed outside the diagram type.", "What the check printed:\na.svg\nb.svg"]],
    ]);
    // The Reviewer looks only at the examined port that passed.
    expect(c.calls.filter((call) => call.startsWith("review"))).toHaveLength(1);
    expect(c.count("commit")).toBe(1);
  });

  it("3. parks the port with the block's reason when the Examiner still blocks it after the one send-back", async () => {
    const c = crew({ green: false });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, sentBack: true, parkReason: "Two fixtures changed outside the diagram type." });
    expect(c.calls.filter((call) => call.startsWith("send_back"))).toHaveLength(1);
    expect(c.calls.filter((call) => call.startsWith("examine"))).toHaveLength(2);
    expect(c.calls.filter((call) => call.startsWith("review"))).toHaveLength(0);
  });

  it("3. gives the Porter only the sentence when the check printed nothing, and cuts a long output to its end", () => {
    expect(examinerNotes({ sentence: "Lint found errors." })).toEqual(["Lint found errors."]);
    expect(examinerNotes({ sentence: "s", output: "  " })).toEqual(["s"]);
    const long = examinerNotes({ sentence: "s", output: `${"x".repeat(5000)}END` })[1]!;
    expect(long.startsWith("What the check printed:\n...")).toBe(true);
    expect(long.endsWith("END")).toBe(true);
    expect(long.length).toBeLessThan(4100);
  });

  it("1. starts only the steps that run: a skipped step is finished as skipped and never started", async () => {
    const started: string[] = [];
    const skipped: string[] = [];
    const hooks = {
      stepStarted: (step: string) => void started.push(step),
      stepFinished: (step: string, _s: number, _o: unknown, info: { skipped: boolean }) => void (info.skipped ? skipped.push(step) : undefined),
    };
    await runLeg({ ...deps(crew({ green: false })), hooks }, ITEM, "port", {});
    expect(started).toEqual(["port", "examine", "send_back", "re_examine"]);
    expect(skipped).toEqual(["proof_again", "base_again", "port_again", "review", "review_send_back", "review_examine", "late_send_back", "late_examine", "re_review", "commit", "push", "open_pr"]);

    started.length = 0;
    skipped.length = 0;
    await runLeg({ ...deps(crew()), hooks }, ITEM, "verdict", {});
    expect(started).toEqual(["propose", "proof", "base_run", "compare", "decide"]);
    expect(skipped).toEqual(["reproduce", "reproduce_run"]);

    started.length = 0;
    skipped.length = 0;
    await runLeg({ ...deps(crew()), hooks }, ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: OK_GATE });
    expect(started).toEqual(["gate_decide"]);
    expect(skipped).toEqual(["repair", "examine", "send_back", "re_examine", "review", "review_send_back", "review_examine", "late_send_back", "late_examine", "re_review", "commit", "push"]);
  });

  it("makes no side effect when the Reviewer downgrades the port", async () => {
    const down = crew({ review: "decision" });
    const out = (await runLeg(deps(down), { ...ITEM, id: "pr:6970@08e038d" }, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, checksGreen: true });
    expect(down.count("commit")).toBe(0);
  });

  it("rewrites the proof once when the Porter says it is wrong, runs the base run again, then ports again", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "The cases leave out the label." }, { kind: "done" }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(c.calls.filter((n) => /^(port|proof|base)\b/.test(n))).toEqual(["port 6970", "proof 6970", "base 6970", "port 6970"]);
    expect(c.proofWrong).toEqual(["The cases leave out the label."]);
    expect(c.tirionCalls.map((t) => t.step)).toEqual(["port", "proof_again", "port_again"]);
    expect(out).toMatchObject({ ready: true, proofRedone: true });
    expect(out.decision).toBeUndefined();
  });

  it("makes the item NEEDS_DECISION with both sentences when the Porter says the proof is wrong twice", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "proof_wrong", sentence: "Still no label." }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, proofRedone: true, decision: "The port needs a decision: the proof was found wrong twice. First: No label. Second: Still no label." });
    expect(out.reason).toBe(out.decision);
    expect(c.calls.filter((n) => n.startsWith("examine"))).toEqual([]);
    expect(c.count("commit")).toBe(0);
    expect(c.count("push")).toBe(0);
  });

  it("uses the second Porter's NEEDS_DECISION after a rewritten proof", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "needs_decision", sentence: "It needs a v12 syntax change." }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out.decision).toBe("The port needs a decision: It needs a v12 syntax change.");
  });

  it("ends the port leg at once, with no retry and no check, when the Porter needs a decision", async () => {
    const c = crew({ says: [{ kind: "needs_decision", sentence: "Optional labels change v12 syntax." }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, decision: "The port needs a decision: Optional labels change v12 syntax." });
    expect(c.calls.filter((n) => /^(port|proof|base|examine|review)\b/.test(n))).toEqual(["port 6970"]);
    expect(c.count("commit")).toBe(0);
  });

  it("ends the leg with a decision when a send-back's Porter needs one", async () => {
    const c = crew({ green: false, says: [{ kind: "done" }, { kind: "needs_decision", sentence: "The block needs a public API change." }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out.decision).toBe("The port needs a decision: The block needs a public API change.");
    expect(c.calls.filter((n) => n.startsWith("examine"))).toHaveLength(1);
    expect(out.parkReason).toBeUndefined();
  });

  it("parks a leg whose rewritten proof did not run on the pin", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }], bases: ["not_run"] });
    const error = await runLeg(deps(c), ITEM, "port", {}).catch((e: unknown) => e);
    expect(((error as LegStopped).failure as Error).message).toBe(NO_FAILING_PROOF);
    // A run whose tests started but none ran parks with the sentence that says why.
    const loadError = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }], bases: [{ result: "not_run", sentence: "The tests did not run: Error: Cannot find module." }] });
    const parked = await runLeg(deps(loadError), { ...ITEM, id: "pr:6970@ccccccc" }, "port", {}).catch((e: unknown) => e);
    expect(((parked as LegStopped).failure as Error).message).toBe("The tests did not run: Error: Cannot find module.");
  });

  it("makes the item ALREADY_FIXED when the proof rewritten after PROOF_WRONG passes on the pin", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }], bases: ["pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ alreadyFixed: true, reason: REWRITTEN_PASSES, ready: false, proofRedone: true, proofWritten: true });
    expect(out.decision).toBeUndefined();
    expect(c.calls.filter((n) => /^(port|examine|review)\b/.test(n))).toEqual(["port 6970"]);
    expect(c.count("commit")).toBe(0);
  });

  it("records whether the rewritten proof kept every value, for the one-run box", async () => {
    const c = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "done" }], bases: ["fail"], carrieds: [false] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, proofWritten: true, carried: false });
    const kept = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "done" }], bases: ["fail"], carrieds: [true] });
    expect((await runLeg(deps(kept), { ...ITEM, id: "pr:6970@ddddddd" }, "port", {})).output).toMatchObject({ proofWritten: true, carried: true });
    // A port that wrote no proof of its own leaves the verdict's.
    const plain = (await runLeg(deps(crew()), { ...ITEM, id: "pr:6970@eeeeeee" }, "port", {})).output as PortOutput;
    expect(plain.proofWritten).toBeUndefined();
    expect(plain.proofCarried).toBeUndefined();
  });

  it("records the carried of the proof file saved when the port started, so a later round never uses the verdict's", async () => {
    // Round 2 after "Port 6970 again": the port leg was reset and writes no proof, but the saved proof was rewritten.
    const c: Crew = crew();
    const asked: number[] = [];
    c.proofCarried = async (it) => (asked.push(it.pr), false);
    const out = (await runLeg(deps(c as FakeCrew), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, proofCarried: false, carried: false });
    expect(out.proofWritten).toBeUndefined();
    expect(asked).toEqual([6970]);
    // A proof this leg wrote after PROOF_WRONG is the one carried, whatever was saved before.
    const rewritten: Crew = crew({ says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "done" }], bases: ["fail"], carrieds: [true] });
    rewritten.proofCarried = async () => false;
    expect((await runLeg(deps(rewritten as FakeCrew), { ...ITEM, id: "pr:6970@fffffff" }, "port", {})).output).toMatchObject({ proofWritten: true, carried: true, proofCarried: true });
    // Nothing recorded next to the proof: nothing is added.
    const none: Crew = crew();
    none.proofCarried = async () => null;
    expect(((await runLeg(deps(none as FakeCrew), { ...ITEM, id: "pr:6970@0000000" }, "port", {})).output as PortOutput).proofCarried).toBeUndefined();
  });

  it("parks the item with the Porter's sentence when it ends PORT: STUCK, never as a decision", async () => {
    const c = crew({ says: [{ kind: "stuck", sentence: "The capture tool hit its limit." }] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, parkReason: `${PORT_STUCK} The capture tool hit its limit.`, parkStep: "port" });
    expect(out.decision).toBeUndefined();
    expect(c.calls.filter((n) => n.startsWith("examine"))).toEqual([]);
    expect(c.count("commit")).toBe(0);
    // A send-back's Porter that is stuck parks there.
    const later = crew({ green: false, says: [{ kind: "done" }, { kind: "stuck", sentence: "It cannot run the capture." }] });
    const sent = (await runLeg(deps(later), { ...ITEM, id: "pr:6970@fffffff" }, "port", {})).output as PortOutput;
    expect(sent).toMatchObject({ parkReason: `${PORT_STUCK} It cannot run the capture.`, parkStep: "send_back" });
    expect(sent.decision).toBeUndefined();
  });

  it("parks a gate repair whose Porter is stuck, without checking or committing it", async () => {
    const c = crew({ says: [{ kind: "stuck", sentence: "The linter hit its limit." }] });
    const out = (await runLeg(deps(c), ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE })).output as GateOutput;
    expect(out).toMatchObject({ action: "park", sentences: [`${PORT_STUCK} The linter hit its limit.`] });
    expect(c.count("commit")).toBe(0);
  });

  it("stops a gate repair the Porter says needs a decision, without checking or committing it", async () => {
    const c = crew({ says: [{ kind: "needs_decision", sentence: "It needs a default change." }] });
    const out = (await runLeg(deps(c), ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE })).output as GateOutput;
    expect(out).toMatchObject({ action: "park", sentences: ["The port needs a decision: It needs a default change."] });
    expect(c.calls.filter((n) => n.startsWith("examine"))).toEqual([]);
    expect(c.count("commit")).toBe(0);
  });

  it("resumes a port leg killed just after the push without pushing, committing or porting again", async () => {
    const c = crew();
    c.kill = { at: "push", when: "after" };
    const error = await runLeg(deps(c), ITEM, "port", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegStopped);
    expect((error as LegStopped).step).toBe("push");
    const saved = store.load(legId(ITEM.id, "port"));
    expect(saved?.status).toBe("running");

    const run = await runLeg(deps(c), ITEM, "port", {});
    expect(run.resumed).toBe(true);
    expect((run.output as PortOutput).ready).toBe(true);
    expect([c.count("tirion"), c.count("commit"), c.count("push"), c.count("open_pr")]).toEqual([1, 1, 1, 1]);
    expect(store.load(legId(ITEM.id, "port"))?.starts).toMatchObject({ port: 1, commit: 1, push: 2, open_pr: 1 });
  });

  it("resumes a port leg killed after opening the pull request without opening a second one", async () => {
    const c = crew();
    c.kill = { at: "open_pr", when: "after" };
    await expect(runLeg(deps(c), ITEM, "port", {})).rejects.toThrow(/simulated kill after open_pr/);
    await runLeg(deps(c), ITEM, "port", {});
    expect(c.count("open_pr")).toBe(1);
    expect(c.prs).toHaveLength(1);
  });

  it("hands a failed gate back: repair, commit and push, with the Tirion attempt in the journal key", async () => {
    const c = crew();
    const port = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    const input = { attempt: 1, branch: port.branch, headSha: port.headSha, prNumber: port.prNumber, reading: NEW_ISSUES_GATE };
    const out = (await runLeg(deps(c), ITEM, "gate-1", input)).output as GateOutput;
    expect(out.action).toBe("handback");
    expect(out.headSha).not.toBe(port.headSha);
    expect(out.sentences[0]).toBe("SonarQube failed it on new issues (2, needs 0).");
    expect(c.calls).toContain("repair 6970");
    expect(c.tirionCalls.at(-1)?.key).toBe("pr:6970@08e038d/gate-1/repair/1");
    expect(c.count("push")).toBe(2);
  });

  it("4. checks a repair as a port: an Examiner block parks the item with nothing committed or pushed", async () => {
    const c = crew({ greens: [true, false] });
    const port = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    const input = { attempt: 1, branch: port.branch, headSha: port.headSha, prNumber: port.prNumber, reading: NEW_ISSUES_GATE };
    const out = (await runLeg(deps(c), ITEM, "gate-1", input)).output as GateOutput;
    expect(out).toMatchObject({ action: "park", examinerPassed: false, reviewerPassed: false, headSha: port.headSha });
    expect(out.sentences[0]).toContain("The Examiner blocked the repair on its render comparison check.");
    // The block went back to the Porter once, and the Examiner looked again.
    expect(out.sentBack).toBe(true);
    expect(c.portNotes.at(-1)).toMatchObject({ name: "send_back 6970", from: "examiner", tree: "same" });
    expect(c.calls.filter((call) => call.startsWith("examine"))).toHaveLength(3);
    expect(c.calls.filter((call) => call.startsWith("review"))).toHaveLength(1);
    expect([c.count("commit"), c.count("push")]).toEqual([1, 1]);
  });

  it("4. runs the Examiner and then the Reviewer on a repair before it is committed", async () => {
    const c = crew();
    const port = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    const input = { attempt: 1, branch: port.branch, headSha: port.headSha, prNumber: port.prNumber, reading: NEW_ISSUES_GATE };
    const out = (await runLeg(deps(c), ITEM, "gate-1", input)).output as GateOutput;
    expect(out).toMatchObject({ action: "handback", examinerPassed: true, reviewerPassed: true, sentBack: false });
    expect(c.calls.slice(-3)).toEqual(["repair 6970", "examine 6970", "review 6970"]);
  });

  it("5. gives the Porter SonarQube's new issues at their rule, file and line, and the uncovered new lines", async () => {
    const c = crew();
    const reading = { ...NEW_ISSUES_GATE, uncovered: [{ file: "packages/mermaid/src/diagrams/flowchart/flowDb.ts", uncoveredLines: 4, coverage: 50 }] };
    await runLeg(deps(c), ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading });
    const repair = c.portNotes.find((p) => p.name === "repair 6970")!;
    expect(repair.from).toBe("sonar");
    expect(repair.notes).toContain("SonarQube rule typescript:S1854 at packages/mermaid/src/diagrams/flowchart/flowDb.ts line 88: Remove this useless assignment to a local variable");
    expect(repair.notes).toContain("SonarQube found 4 new lines without a test in packages/mermaid/src/diagrams/flowchart/flowDb.ts (new-code coverage 50%). Add tests that run them.");
    expect(repairNotes(["x"], NEW_ISSUES_GATE)).toEqual(["x"]);
  });

  it("6. sends a FIX back to the Porter once with the Reviewer's note, examines the fix, and reviews again", async () => {
    const c = crew({ reviews: ["fix", "pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, sentBack: true, sentBackBy: ["reviewer"], downgraded: false });
    expect(c.portNotes.map((p) => [p.name, p.from, p.notes])).toEqual([
      ["port 6970", undefined, []],
      ["send_back 6970", "reviewer", ["Add the divergence entry for the new warning."]],
    ]);
    expect(c.calls.filter((call) => /^(send_back|examine|review)/.test(call))).toEqual(["examine 6970", "review 6970", "send_back 6970", "examine 6970", "review 6970"]);
  });

  it("6. makes a DECISION the item's verdict at once, with no send-back, and a repair likewise parks", async () => {
    const c = crew({ review: "decision" });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, sentBack: false, downgraded: true, reason: "The change goes further than the proof." });
    expect(out.parkReason).toBeUndefined();
    expect(c.calls.filter((call) => call.startsWith("send_back"))).toHaveLength(0);
    const gate = (await runLeg(deps(c), ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE })).output as GateOutput;
    expect(gate).toMatchObject({ action: "park", downgraded: true, reviewerPassed: false, sentBack: false, reviewerNote: "The change goes further than the proof." });
    expect(c.count("commit") + c.count("push")).toBe(0);
  });

  it("6. makes a DECISION at the second review the verdict too", async () => {
    const c = crew({ reviews: ["fix", "decision"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, sentBack: true, downgraded: true, reason: "The change goes further than the proof." });
    expect(out.parkReason).toBeUndefined();
  });

  it("4. parks the port when the Reviewer still asks for a change after its one send-back", async () => {
    const c = crew({ review: "fix" });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, downgraded: false, sentBackBy: ["reviewer"], parkReason: "The Reviewer still asks for a change: Add the divergence entry for the new warning.", parkStep: "re_review" });
    expect(c.calls.filter((call) => call.startsWith("send_back"))).toHaveLength(1);
    expect(c.count("commit")).toBe(0);
    const gate = (await runLeg(deps(c), ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE })).output as GateOutput;
    expect(gate).toMatchObject({ action: "park", examinerPassed: true, reviewerPassed: false, sentences: ["The Reviewer still asks for a change: Add the divergence entry for the new warning."] });
    expect(gate.downgraded).toBeUndefined();
  });

  it("4. (7035) uses the Examiner's unused send-back when it blocks the Reviewer's fix, then examines and reviews again", async () => {
    // The port passes the Examiner, the Reviewer sends it back, and the fix has lint errors.
    const c = crew({ greens: [true, false, true], reviews: ["fix", "pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, checksGreen: true, sentBack: true, sentBackBy: ["reviewer", "examiner"] });
    expect(out.parkReason).toBeUndefined();
    expect(c.portNotes.map((p) => [p.name, p.from, p.tree])).toEqual([
      ["port 6970", undefined, "fresh"],
      ["send_back 6970", "reviewer", "same"],
      ["send_back 6970", "examiner", "same"],
    ]);
    expect(c.portNotes.at(-1)!.notes[0]).toBe("Two fixtures changed outside the diagram type.");
    expect(c.tirionCalls.map((t) => t.step)).toEqual(["port", "review_send_back", "late_send_back"]);
    expect(c.calls.filter((call) => /^(send_back|examine|review)/.test(call))).toEqual(["examine 6970", "review 6970", "send_back 6970", "examine 6970", "send_back 6970", "examine 6970", "review 6970"]);
    expect(c.count("commit")).toBe(1);
  });

  it("4. parks the port when the Examiner's block of the Reviewer's fix stands after its own send-back", async () => {
    const c = crew({ greens: [true, false], reviews: ["fix", "pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, checksGreen: false, sentBackBy: ["reviewer", "examiner"], parkReason: "Two fixtures changed outside the diagram type.", parkStep: "late_examine" });
    expect(c.calls.filter((call) => call.startsWith("review"))).toHaveLength(1);
    expect(c.count("commit")).toBe(0);
  });

  it("4. parks without a second Examiner send-back when the Examiner already used its own before the Reviewer's", async () => {
    const c = crew({ greens: [false, true, false], reviews: ["fix", "pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: false, sentBackBy: ["examiner", "reviewer"], parkStep: "review_examine" });
    expect(c.tirionCalls.map((t) => t.step)).toEqual(["port", "send_back", "review_send_back"]);
  });

  it("4. gives a repair the Examiner's late send-back too", async () => {
    const c = crew({ greens: [true, true, false, true], reviews: ["pass", "fix", "pass"] });
    const port = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    const input = { attempt: 1, branch: port.branch, headSha: port.headSha, prNumber: port.prNumber, reading: NEW_ISSUES_GATE };
    const out = (await runLeg(deps(c), ITEM, "gate-1", input)).output as GateOutput;
    expect(out).toMatchObject({ action: "handback", examinerPassed: true, reviewerPassed: true, sentBackBy: ["reviewer", "examiner"] });
    expect(c.tirionCalls.map((t) => t.step).slice(-3)).toEqual(["repair", "review_send_back", "late_send_back"]);
  });

  it("4. gives the Examiner and the Reviewer one send-back each: an Examiner block does not use up the Reviewer's", async () => {
    const c = crew({ greens: [false, true, true], reviews: ["fix", "pass"] });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out).toMatchObject({ ready: true, sentBack: true, sentBackBy: ["examiner", "reviewer"] });
    expect(c.portNotes.map((p) => [p.name, p.from])).toEqual([
      ["port 6970", undefined],
      ["send_back 6970", "examiner"],
      ["send_back 6970", "reviewer"],
    ]);
    expect(c.tirionCalls.map((t) => t.step)).toEqual(["port", "send_back", "review_send_back"]);
    expect(c.calls.filter((call) => call.startsWith("examine"))).toHaveLength(3);
    // The Reviewer is given the item with what the leg knows about it.
    expect(c.reviewed).toHaveLength(2);
  });

  it("2. names the owner's decision in the commit message and the copy pull request body, with the rewritten captures", async () => {
    const c = crew({ notes: { decided: "Decided in D953 (https://github.com/fresh-branch/copy/issues/1).", body: ["Rewrote the v12 capture of class."] } });
    const out = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    expect(out.ready).toBe(true);
    expect(c.commits.get("port/6970")![0]!.message).toContain("\n\nDecided in D953 (https://github.com/fresh-branch/copy/issues/1).");
    expect(c.prs[0]!.body).toContain("Decided in D953 (https://github.com/fresh-branch/copy/issues/1).");
    expect(c.prs[0]!.body).toContain("Rewrote the v12 capture of class.");
    const repaired = crew({ notes: { decided: "Decided in D953 (u).", body: [] } });
    await runLeg({ ...deps(repaired), store: fileCheckpointStore(join(dir, "other")) }, ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE });
    expect(repaired.commits.get("port/6970")![0]!.message).toContain("Decided in D953 (u).");
  });

  it("passes or parks a gate without touching the branch", async () => {
    const c = crew();
    const base = { branch: "port/6970", headSha: "abc", prNumber: 2 };
    const pass = (await runLeg(deps(c), ITEM, "gate-1", { ...base, attempt: 1, reading: OK_GATE })).output as GateOutput;
    expect(pass).toMatchObject({ action: "pass", headSha: "abc" });
    const park = (await runLeg(deps(c), ITEM, "gate-3", { ...base, attempt: 3, reading: NEW_ISSUES_GATE })).output as GateOutput;
    expect(park.action).toBe("park");
    expect(c.effects).toEqual([]);
  });

  const mergeInput = {
    prNumber: 3,
    headSha: "8bd6ead",
    candidate: { pr: 6970, gatePassed: true, proofCarried: true, fixturesOutsideType: 0, checksGreen: true },
    ticks: { prs: [6970], oneRunBox: false },
    cap: 5,
    mergedSoFar: 0,
  };

  it("merges a ticked port and records it on the issue, once, across a kill after the merge", async () => {
    const c = crew();
    c.seedPr(3, "8bd6ead", "port/6970");
    c.kill = { at: "merge", when: "after" };
    await expect(runLeg(deps(c), ITEM, "merge", mergeInput)).rejects.toBeInstanceOf(LegStopped);
    const out = (await runLeg(deps(c), ITEM, "merge", mergeInput)).output as MergeOutput;
    expect(out).toMatchObject({ merged: true, reason: "ticked", alreadyMerged: true });
    expect(c.count("merge")).toBe(1);
    expect(c.count("issue_edit")).toBe(1);
    expect(c.issueBody).toContain(mergedMarker(ITEM.id));
  });

  it("1. marks a draft ready in its own step before merging with the head it was given", async () => {
    const c = crew();
    c.seedPr(3, "8bd6ead", "port/6970", true);
    const out = (await runLeg(deps(c), ITEM, "merge", mergeInput)).output as MergeOutput;
    expect(out.merged).toBe(true);
    expect(c.effects.map((e) => e.kind)).toEqual(["ready", "merge", "issue_edit"]);
    expect(store.load(legId(ITEM.id, "merge"))?.starts).toMatchObject({ check: 1, trial: 1, ready: 1, merge: 1 });
    const notDraft = crew();
    notDraft.seedPr(3, "8bd6ead", "port/6970", false);
    await runLeg({ ...deps(notDraft), store: fileCheckpointStore(join(dir, "other")) }, ITEM, "merge", mergeInput);
    expect(notDraft.effects.map((e) => e.kind)).toEqual(["merge", "issue_edit"]);
  });

  it("2. merges nothing when the trial merge with main conflicts or the proof fails there", async () => {
    const conflict = crew({ trial: "conflict" });
    conflict.seedPr(3, "8bd6ead", "port/6970");
    const out = (await runLeg(deps(conflict), ITEM, "merge", mergeInput)).output as MergeOutput;
    expect(out).toMatchObject({ merged: false, reason: "conflict", sentence: "port/6970 conflicts with main in flowDb.ts." });
    expect(conflict.calls).toContain("trial 6970 8bd6ead");
    expect(conflict.effects).toEqual([]);

    const failing = crew({ trial: "proof_fails" });
    failing.seedPr(3, "8bd6ead", "port/6970");
    const second = (await runLeg({ ...deps(failing), store: fileCheckpointStore(join(dir, "other")) }, ITEM, "merge", mergeInput)).output as MergeOutput;
    expect(second).toMatchObject({ merged: false, reason: "proof_failed" });
    expect(failing.effects).toEqual([]);
  });

  it("7. does not merge a tick whose pull request head moved after the report", async () => {
    const c = crew();
    c.seedPr(3, "f00dfee", "port/6970");
    const out = (await runLeg(deps(c), ITEM, "merge", mergeInput)).output as MergeOutput;
    expect(out).toMatchObject({ merged: false, reason: "head_changed", sentence: "port/6970 changed after the report." });
    expect(c.calls.some((call) => call.startsWith("trial"))).toBe(false);
    expect(c.effects).toEqual([]);
  });

  it("2. keeps the work the Reviewer sends back: the send-back runs in the same worktree, only a whole leg starts fresh", async () => {
    const c = crew({ reviews: ["fix", "pass"] });
    await runLeg(deps(c), ITEM, "port", {});
    expect(c.portNotes.map((p) => [p.name, p.tree])).toEqual([
      ["port 6970", "fresh"],
      ["send_back 6970", "same"],
    ]);
    const gate = crew({ reviews: ["fix", "pass"] });
    await runLeg({ ...deps(gate), store: fileCheckpointStore(join(dir, "other")) }, ITEM, "gate-1", { attempt: 1, branch: "port/6970", headSha: "abc", prNumber: 2, reading: NEW_ISSUES_GATE });
    // The SonarQube repair is not committed yet when the Reviewer sends it back, so the send-back must not wipe it.
    expect(gate.portNotes.map((p) => [p.name, p.tree])).toEqual([
      ["repair 6970", "fresh"],
      ["send_back 6970", "same"],
    ]);
    expect(gate.count("commit")).toBe(1);
  });

  it("1. ports a later round from main and commits it as a new commit, though the branch has the first round's", async () => {
    const c = crew();
    const first = (await runLeg(deps(c), ITEM, "port", {})).output as PortOutput;
    store.remove(legId(ITEM.id, "port"));
    const second = (await runLeg(deps(c), ITEM, "port", { round: 2 })).output as PortOutput;
    expect(c.portNotes.map((p) => p.tree)).toEqual(["fresh", "base"]);
    expect(c.count("commit")).toBe(2);
    expect(second.headSha).not.toBe(first.headSha);
    expect(c.commits.get("port/6970")!.map((m) => m.message.split("\n").at(-1))).toEqual([commitMarker(`${ITEM.id}/port`), commitMarker(`${ITEM.id}/port#round-2`)]);
  });

  it("1. runs a later merge attempt under its own leg id with the merge steps", async () => {
    const c = crew();
    c.seedPr(3, "8bd6ead", "port/6970");
    const run = await runLeg(deps(c), ITEM, "merge-2", mergeInput);
    expect(run.legId).toBe("pr:6970@08e038d/merge-2");
    expect(run.output).toMatchObject({ merged: true });
    expect(c.count("merge")).toBe(1);
  });

  it("4. runs the Proof step before a port-anyway of an item with no proof, and parks it when the test does not fail on the pin", async () => {
    const c = crew({ verdict: "NEEDS_DECISION" });
    const out = (await runLeg(deps(c), ITEM, "port", { proofFirst: true })).output as PortOutput;
    expect(out.ready).toBe(true);
    expect(c.calls.slice(0, 3)).toEqual(["proof 6970", "base 6970", "port 6970"]);
    const passing = crew({ verdict: "OBSOLETE_IN_V13", base: "pass" });
    const error = await runLeg({ ...deps(passing), store: fileCheckpointStore(join(dir, "other")) }, ITEM, "port", { proofFirst: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegStopped);
    expect((error as LegStopped).failure).toBeInstanceOf(ParkItem);
    expect(((error as LegStopped).failure as Error).message).toBe(NO_FAILING_PROOF);
    expect(passing.calls).not.toContain("port 6970");
  });

  it("merges nothing that no tick covers", async () => {
    const c = crew();
    c.seedPr(3, "8bd6ead", "port/6970");
    const out = (await runLeg(deps(c), ITEM, "merge", { ...mergeInput, ticks: { prs: [], oneRunBox: false } })).output as MergeOutput;
    expect(out).toMatchObject({ merged: false, reason: "not_ticked" });
    expect(c.effects).toEqual([]);
  });
});
