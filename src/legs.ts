// The legs: each item is a series of short Omega workflow runs with fixed ids, `<item>/verdict`, `<item>/port`,
// `<item>/gate-<n>` and `<item>/merge` (a later merge attempt is `<item>/merge-<n>`). Every step calls the crew
// through one `Crew` interface, so tests pass fakes. A "Port N again" tick starts the item's next round: its port, gate
// and merge legs run again under the same ids, with the round in Omega's run id and in the commit marker, so nothing
// an earlier round journaled or committed is taken for this round's work.
// Each side effect (commit, push, open pull request, merge, issue edit) is alone in its own step, marked idempotent
// in Omega's tool journal, and looks before it acts, so a step run again after a kill changes nothing twice.
// Product design: section 5 "Legs, resume and the ledger" and the role table.
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  FileWorkflowRunStore,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
} from "@future-agi/omega-core";
import type { AgentWorkflow, AgentWorkflowCheckpoint, AgentWorkflowStreamEvent } from "@future-agi/omega-core";
import type { CheckpointStore, LegRecord } from "./checkpoints.js";
import { decide, describeUncovered, mergeAllowed } from "./gate.js";
import type { Decision, MergeAnswer, MergeCandidate, Ticks } from "./gate.js";
import { mergeOnce, openDraftPrOnce, pushOnce, readyOnce } from "./gitOps.js";
import type { GitOps } from "./gitOps.js";
import type { Role } from "./ledger.js";
import type { ExamCheck } from "./examiner.js";
import type { GateResult, NewIssue, UncoveredFile } from "./sonar.js";
import type { TimeState } from "./timeStates.js";
import { ParkItem } from "./failures.js";
import { cleanOutgoing } from "./textLint.js";
import { journalKey } from "./tirion.js";

export type Verdict = "ALREADY_FIXED" | "VALID_TO_PORT" | "NEEDS_DECISION" | "OBSOLETE_IN_V13";

/** One queued pull request, as Intake handed it on. */
export interface Item {
  /** `pr:<number>@<pin sha7>`. */
  id: string;
  pr: number;
  title: string;
  /** When the pull request was opened upstream; the queue runs oldest first. */
  createdAt: string;
  diagramType: string;
  /** True when GitHub still did not say whether the pull request conflicts, after it was asked again. */
  mergeableUnknown?: true;
}

export type LegName = "verdict" | "port" | `gate-${number}` | "merge" | `merge-${number}`;

/** The leg of merge attempt `n`: `merge`, then `merge-2`, `merge-3`. */
export function mergeLeg(n: number): "merge" | `merge-${number}` {
  return n <= 1 ? "merge" : `merge-${n}`;
}

function isMergeLeg(leg: string): boolean {
  return leg === "merge" || /^merge-\d+$/.test(leg);
}

/** The sentence an item is parked with when a port-anyway's Proof step cannot write a test that fails on the pin. */
export const NO_FAILING_PROOF = "The Proof step could not write a test that fails on the pin and passes after the port.";

/** Which Tirion call this is: the journal key is `<item>/<leg>/<attempt>`. */
export interface TirionCall {
  item: string;
  leg: string;
  step: string;
  attempt: number;
  key: string;
}

/** A SonarQube result for one head commit. */
export interface GateReading {
  gate: GateResult;
  issues: NewIssue[];
  /** New lines without a test, by file. Read only when the gate failed. */
  uncovered?: UncoveredFile[];
}

/** Who sent the port back to the Porter: SonarQube's failed gate, or the Reviewer. */
export type RepairSource = "sonar" | "reviewer";

/**
 * Where a Porter call works. `fresh`: a new worktree at the port branch's head, or at the pin when the copy has none.
 * `same`: the worktree as the last step left it, uncommitted work included (a send-back). `main`: a new worktree whose
 * files are the copy's current main, on top of the port branch's head (the first port of a later round).
 */
export type PortTree = "fresh" | "same" | "main";

/** The trial merge of a port branch with the copy's current main, and the proof run on it. */
export interface TrialMerge {
  outcome: "clean" | "conflict";
  proof: "pass" | "fail" | "not_run";
  sentence: string;
}

/** Everything the legs do to the world. The program wires the real modules; tests pass fakes. */
export interface Crew {
  /** Push, draft pull request and merge on the copy. Always used through the look-before-act helpers. */
  git: GitOps;
  /** Tirion in ask mode proposes a verdict. */
  proposeVerdict(item: Item, call: TirionCall): Promise<{ verdict: Verdict; reason: string }>;
  /** Tirion in build mode writes the contributor's test in the v13 layout. */
  writeProof(item: Item, call: TirionCall): Promise<{ carried: boolean; kept: number; values: number }>;
  /**
   * Tirion in build mode writes a spec that fails on the untouched pin because of the bug, when the contributor's test
   * passes there but the code reading says the bug is still there. The spec it writes becomes the item's proof.
   */
  reproduceProof(item: Item, call: TirionCall): Promise<{ kept: number; values: number }>;
  /** The Examiner runs the proof on the untouched pin. */
  baseRun(item: Item): Promise<"pass" | "fail" | "not_run">;
  /**
   * Tirion in build mode ports the change, or repairs it when `notes` carry what SonarQube or the Reviewer said.
   * `tree` says where it works; the default is a fresh worktree.
   */
  port(item: Item, call: TirionCall, notes: readonly string[], from?: RepairSource, tree?: PortTree): Promise<void>;
  /**
   * Removes one of the item's worktrees (`git worktree remove --force`, then `git worktree prune`) to free disk, and logs
   * it. A failure is logged, never thrown. The proof file stays, so a later leg can make the worktree again.
   */
  releaseWorktree(item: Item, which: "verdict" | "port"): Promise<void>;
  /** The Examiner's checks on the port. */
  examine(item: Item): Promise<{ green: boolean; fixturesOutsideType: number; sentence: string; check?: string; checks?: ExamCheck[] }>;
  /** The Reviewer passes the port or downgrades it to NEEDS_DECISION. */
  review(item: Item): Promise<{ outcome: "pass" | "downgraded"; note: string }>;
  /** The commit on the local branch whose message carries `marker`, or null. */
  findCommit(branch: string, marker: string): Promise<string | null>;
  /** Commits the worktree's changes on the branch and returns the new commit. */
  commit(branch: string, message: string): Promise<string>;
  /** The SonarQube result for this head, or null while CI or the scan has not finished. */
  readGate(headSha: string): Promise<GateReading | null>;
  /** The Examiner merges `headSha` with the copy's current main in a scratch worktree and runs the proof there. */
  trialMerge(item: Item, headSha: string): Promise<TrialMerge>;
  /** The commit SonarQube's newest analysis of main read, or null when there is none. */
  mainAnalysis(): Promise<string | null>;
  /** The decision issue's body. */
  readIssue(): Promise<string>;
  editIssue(body: string): Promise<void>;
}

/** Who does each step, and which time state the worker is in while it runs (none: the state does not change). */
export const STEP_INFO: Readonly<Record<string, { role: Role; state?: TimeState; sideEffect?: boolean }>> = {
  propose: { role: "Verdict", state: "tirion" },
  proof: { role: "Proof", state: "tirion" },
  base_run: { role: "Examiner", state: "tests" },
  compare: { role: "Verdict" },
  reproduce: { role: "Proof", state: "tirion" },
  reproduce_run: { role: "Examiner", state: "tests" },
  decide: { role: "Verdict" },
  port: { role: "Porter", state: "tirion" },
  examine: { role: "Examiner", state: "tests" },
  review: { role: "Reviewer", state: "review" },
  send_back: { role: "Porter", state: "tirion" },
  re_examine: { role: "Examiner", state: "tests" },
  re_review: { role: "Reviewer", state: "review" },
  trial: { role: "Examiner", state: "tests" },
  ready: { role: "Gate", sideEffect: true },
  commit: { role: "Gate", sideEffect: true },
  push: { role: "Gate", sideEffect: true },
  open_pr: { role: "Gate", sideEffect: true },
  gate_decide: { role: "Gate" },
  repair: { role: "Porter", state: "tirion" },
  check: { role: "Gate" },
  merge: { role: "Gate", sideEffect: true },
  issue_edit: { role: "Clerk", sideEffect: true },
};

export function legId(item: string, leg: string): string {
  return `${item}/${leg}`;
}

export function portBranch(item: Item): string {
  return `port/${item.pr}`;
}

/**
 * The trailer that ties a commit to the leg that made it, in letters, digits and dashes only so that no outgoing
 * text cleaning changes it: the leg `pr:7311@08e038d/port` gives `Fresh-Branch-Leg: 7311-08e038d-port`.
 */
export function commitMarker(id: string): string {
  const tag = id.replace(/^pr:/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `Fresh-Branch-Leg: ${tag}`;
}

/** The hidden line that says the issue already records this merge. */
export function mergedMarker(item: string): string {
  return `<!-- merged:${item} -->`;
}

/** Commit unless the branch already has a commit carrying this marker. */
export async function commitOnce(
  crew: Crew,
  branch: string,
  marker: string,
  message: string,
): Promise<{ created: boolean; sha: string }> {
  const existing = await crew.findCommit(branch, marker);
  if (existing) return { created: false, sha: existing };
  return { created: true, sha: await crew.commit(branch, `${message}\n\n${marker}`) };
}

/** Add a line to the decision issue unless the issue already carries its marker. */
export async function editIssueOnce(crew: Crew, marker: string, line: string): Promise<{ edited: boolean }> {
  const body = await crew.readIssue();
  if (body.includes(marker)) return { edited: false };
  await crew.editIssue(`${body.replace(/\n*$/, "")}\n\n${line} ${marker}\n`);
  return { edited: true };
}

// ---- Step outputs, as the worker reads them ----

export interface VerdictOutput {
  /** Null when nothing could be checked: the item is listed as "not checked" with no verdict. */
  verdict: Verdict | null;
  reason: string;
  checked: boolean;
  toPort: boolean;
  testSaid: "passes" | "fails" | null;
  carried: boolean;
  /** What Tirion proposed from reading the code, before any test ran. */
  reading?: { verdict: Verdict; reason: string };
  /** The contributor's test passed on the pin while the code reading said the bug is still there. */
  disagree?: boolean;
  /** The proof is a spec the Reproduce step wrote, and it ran on the pin. A port-anyway ports with it. */
  rewritten?: boolean;
}

/** What the compare step says: whether the contributor's test and the code reading disagree. */
export interface CompareOutput {
  disagree: boolean;
  /** Tirion's reason for its proposal. */
  reason: string;
}

export interface PortOutput {
  ready: boolean;
  reason: string;
  branch: string;
  headSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  carried: boolean;
  fixturesOutsideType: number;
  checksGreen: boolean;
  /** The Examiner's check that failed, when it blocked the port. */
  blockedCheck?: string | null;
  /** The Reviewer sent the port back to the Porter once. */
  sentBack?: boolean;
  /** The Reviewer did not pass the port, even after the send-back. */
  downgraded?: boolean;
}

export interface GateOutput {
  action: Decision["action"];
  attempt: number;
  sentences: string[];
  /** The head the next gate reads: the repaired commit after a hand-back, else the head that was read. */
  headSha: string;
  /** For a repair: whether the Examiner and the Reviewer passed it. Absent when nothing was repaired. */
  examinerPassed?: boolean;
  reviewerPassed?: boolean;
  sentBack?: boolean;
  /** The Reviewer did not pass the repair, so the item was parked. */
  downgraded?: boolean;
  reviewerNote?: string;
}

export interface MergeOutput {
  merged: boolean;
  /** `conflict`: the trial merge with main conflicted. `proof_failed`: the proof did not pass on the trial merge. */
  reason: MergeAnswer["reason"] | "already_merged" | "conflict" | "proof_failed";
  sentence: string;
}

export interface GateLegInput {
  item: Item;
  attempt: number;
  branch: string;
  headSha: string;
  prNumber: number;
  reading: GateReading;
}

export interface MergeLegInput {
  item: Item;
  prNumber: number;
  headSha: string;
  candidate: MergeCandidate;
  ticks: Ticks;
  cap: number;
  mergedSoFar: number;
}

// ---- Workflow definitions ----

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Args = Record<string, unknown>;

const ITEM = { item: "{{input.item}}" };

function step(id: string, args: Record<string, string>) {
  return { id, step: toolStep(id, id, { arguments: args }) };
}

const node = (id: string): string => `{{nodes.${id}.content}}`;

/** The Examiner, the Reviewer, one send-back to the Porter, and both checks again. Port legs and gate repairs share them. */
function checkSteps(base: Record<string, string>) {
  return [
    step("examine", base),
    step("review", { ...base, examine: node("examine") }),
    step("send_back", { ...base, review: node("review") }),
    step("re_examine", { ...base, examine: node("examine"), send_back: node("send_back") }),
    step("re_review", { ...base, review: node("review"), send_back: node("send_back"), re_examine: node("re_examine") }),
  ];
}

/** The input fields a leg reads besides its item. */
interface LegOptions {
  /** The item's round: 1, then one more for each "Port N again" tick. */
  round?: number;
  /** A port-anyway of an item with no proof: the Proof step and the base run come first. */
  proofFirst?: boolean;
}

function roundOf(input: unknown): number {
  const round = (input as LegOptions | null)?.round;
  return typeof round === "number" && Number.isInteger(round) && round > 1 ? round : 1;
}

function workflowFor(leg: LegName, options: LegOptions): AgentWorkflow {
  const steps = (() => {
    if (leg === "verdict") {
      return [
        step("propose", ITEM),
        step("proof", { ...ITEM, proposed: "{{nodes.propose.content}}" }),
        step("base_run", { ...ITEM, proof: "{{nodes.proof.content}}" }),
        step("compare", { proposed: node("propose"), proof: node("proof"), base: node("base_run") }),
        step("reproduce", { ...ITEM, compare: node("compare") }),
        step("reproduce_run", { ...ITEM, reproduce: node("reproduce") }),
        step("decide", { proposed: node("propose"), proof: node("proof"), base: node("base_run"), reproduce: node("reproduce"), rerun: node("reproduce_run") }),
      ];
    }
    if (leg === "port") {
      const first = options.proofFirst
        ? [step("proof", ITEM), step("base_run", { ...ITEM, proof: node("proof") })]
        : [];
      return [
        ...first,
        step("port", options.proofFirst ? { ...ITEM, base: node("base_run") } : ITEM),
        ...checkSteps(ITEM),
        step("commit", { ...ITEM, review: node("re_review") }),
        step("push", { ...ITEM, commit: node("commit") }),
        step("open_pr", { ...ITEM, commit: node("commit"), examine: node("re_examine"), review: node("re_review"), send_back: node("send_back") }),
      ];
    }
    if (isMergeLeg(leg)) {
      const IN = { input: "{{input}}" };
      return [
        step("check", IN),
        step("trial", { ...IN, answer: node("check") }),
        step("ready", { ...IN, answer: node("check"), trial: node("trial") }),
        step("merge", { ...IN, answer: node("check"), trial: node("trial") }),
        step("issue_edit", { ...IN, merge: node("merge") }),
      ];
    }
    const GATE = { input: "{{input}}", decision: node("gate_decide") };
    return [
      step("gate_decide", { input: "{{input}}" }),
      step("repair", GATE),
      ...checkSteps(GATE),
      step("commit", { ...GATE, review: node("re_review") }),
      step("push", { ...GATE, commit: node("commit"), examine: node("re_examine"), review: node("re_review"), send_back: node("send_back") }),
    ];
  })();
  const last = steps[steps.length - 1]!.id;
  return defineWorkflow({
    id: `fresh-branch-${leg.startsWith("gate-") ? "gate" : isMergeLeg(leg) ? "merge" : leg}${options.proofFirst && leg === "port" ? "-with-proof" : ""}`,
    name: `Fresh Branch ${leg} leg`,
    steps: [inputStep(), ...steps.map((s) => s.step), outputStep("final", { inputFrom: `nodes.${last}.content` })],
  }).workflow;
}

const PROVABLE: ReadonlySet<Verdict> = new Set(["ALREADY_FIXED", "VALID_TO_PORT"]);

export type BaseResult = "pass" | "fail" | "not_run";

/** The sentence a not-checked item's verdict line carries. */
export const NOT_CHECKED = "No test could run, so the item is not checked.";

/** The ledger sentence when the contributor's test passes on the pin but the code reading says the bug is still there. */
export const DISAGREE_SENTENCE = "the contributor's test passes on v13, but the code reading says the bug is still there";

/** True when the contributor's test passed on the pin while Tirion read the bug as still there. Pure. */
export function disagrees(proposed: { verdict: Verdict }, proof: { ran: boolean }, base: BaseResult): boolean {
  return proposed.verdict === "VALID_TO_PORT" && proof.ran && base === "pass";
}

/** The reason a verdict carries when it differs from Tirion's proposal: what the tests showed, then Tirion's reading. */
function overruled(shown: string, proposed: { reason: string }): string {
  return proposed.reason === "" ? shown : `${shown} Tirion's reading: ${proposed.reason}`;
}

/**
 * The verdict that stands once the proof and the base run are in, and, when the two disagreed, the rewritten test and
 * its own base run. The reason never contradicts the verdict: when the verdict is not the one Tirion proposed, it is
 * the program's own sentence about what the tests showed, followed by Tirion's reading. Pure.
 */
export function settleVerdict(
  proposed: { verdict: Verdict; reason: string },
  proof: { ran: boolean; carried?: boolean },
  base: BaseResult,
  rewrite: { ran: boolean; result: BaseResult } = { ran: false, result: "not_run" },
): VerdictOutput {
  const reading = { verdict: proposed.verdict, reason: proposed.reason };
  if (!PROVABLE.has(proposed.verdict)) {
    return { verdict: proposed.verdict, reason: proposed.reason, checked: false, toPort: false, testSaid: null, carried: false, reading };
  }
  const carried = proof.carried === true;
  if (!proof.ran || base === "not_run") {
    return { verdict: null, reason: NOT_CHECKED, checked: false, toPort: false, testSaid: null, carried, reading };
  }
  if (base === "fail") {
    const reason = proposed.verdict === "VALID_TO_PORT" ? proposed.reason : overruled("The contributor's test fails on v13 untouched, so the bug is still there.", proposed);
    return { verdict: "VALID_TO_PORT", reason, checked: carried, toPort: true, testSaid: "fails", carried, reading };
  }
  if (!disagrees(proposed, proof, base)) {
    return { verdict: "ALREADY_FIXED", reason: proposed.reason, checked: carried, toPort: false, testSaid: "passes", carried, reading };
  }
  // The contributor's test passes on the pin, but Tirion read the bug as still there.
  if (rewrite.ran && rewrite.result === "fail") {
    // The rewritten proof is not the contributor's own, so the port waits for its own tick.
    return { verdict: "VALID_TO_PORT", reason: proposed.reason, checked: false, toPort: true, testSaid: "fails", carried: false, reading, disagree: true, rewritten: true };
  }
  const rewritten = rewrite.ran && rewrite.result === "pass";
  const shown = rewritten
    ? "The contributor's test and a rewritten test both pass on v13, but the code reading says the bug is still there"
    : "The contributor's test passes on v13 and no rewritten test could run, but the code reading says the bug is still there";
  return {
    verdict: "NEEDS_DECISION",
    reason: proposed.reason === "" ? `${shown}.` : `${shown}: ${proposed.reason}`,
    checked: false,
    toPort: false,
    testSaid: "passes",
    carried: false,
    reading,
    disagree: true,
    rewritten,
  };
}

interface ToolSpec {
  name: string;
  run: (args: Args) => Promise<unknown> | unknown;
}

type Exam = { green: boolean; fixturesOutsideType: number; sentence: string; check?: string; checks?: ExamCheck[] } | { skipped: true };
type Review = { outcome: "pass" | "downgraded" | "blocked" | "skipped"; note: string };
type SendBack = { sent: boolean; note: string };

function withoutChecks(exam: Exam): Exam {
  return "skipped" in exam ? exam : { ...exam, checks: [] };
}

function isGreen(exam: Exam): exam is Exclude<Exam, { skipped: true }> & { green: true } {
  return !("skipped" in exam) && exam.green;
}

/**
 * The tools behind `checkSteps`. `active` says whether there is anything to check (a gate leg checks only a repair).
 * The Reviewer's first "no" sends the work back to the Porter once with the Reviewer's note, as a repair in the same
 * worktree: the work sent back, committed or not, stays. Then the Examiner and the Reviewer look again, and a second
 * "no" stands as a downgrade.
 */
function checkTools(crew: Crew, item: (a: Args) => Item, call: (step: string) => TirionCall, active: (a: Args) => boolean): ToolSpec[] {
  const look = async (a: Args, exam: Exam): Promise<Review> => {
    if ("skipped" in exam) return { outcome: "skipped", note: "" };
    if (!exam.green) return { outcome: "blocked", note: exam.sentence };
    return crew.review(item(a));
  };
  return [
    { name: "examine", run: async (a): Promise<Exam> => (active(a) ? crew.examine(item(a)) : { skipped: true }) },
    { name: "review", run: (a) => look(a, a.examine as Exam) },
    {
      name: "send_back",
      run: async (a): Promise<SendBack> => {
        const review = a.review as Review;
        if (review.outcome !== "downgraded") return { sent: false, note: "" };
        await crew.port(item(a), call("send_back"), [review.note], "reviewer", "same");
        return { sent: true, note: review.note };
      },
    },
    // Without a send-back the first examination stands; its check lines were written once already.
    { name: "re_examine", run: async (a) => ((a.send_back as SendBack).sent ? crew.examine(item(a)) : withoutChecks(a.examine as Exam)) },
    { name: "re_review", run: (a) => ((a.send_back as SendBack).sent ? look(a, a.re_examine as Exam) : a.review) },
  ];
}

function toolsFor(leg: LegName, id: string, crew: Crew, call: (step: string) => TirionCall, round = 1): ToolSpec[] {
  const item = (args: Args): Item => (args.item ?? (args.input as Args).item) as Item;
  if (leg === "verdict") {
    return [
      { name: "propose", run: (a) => crew.proposeVerdict(item(a), call("propose")) },
      {
        name: "proof",
        run: async (a) => {
          const proposed = a.proposed as { verdict: Verdict };
          if (!PROVABLE.has(proposed.verdict)) return { ran: false };
          return { ran: true, ...(await crew.writeProof(item(a), call("proof"))) };
        },
      },
      {
        name: "base_run",
        run: async (a) => ({ result: (a.proof as { ran: boolean }).ran ? await crew.baseRun(item(a)) : "not_run" }),
      },
      {
        name: "compare",
        run: (a): CompareOutput => {
          const proposed = a.proposed as { verdict: Verdict; reason: string };
          return { disagree: disagrees(proposed, a.proof as { ran: boolean }, (a.base as { result: BaseResult }).result), reason: proposed.reason };
        },
      },
      {
        // Only when the two disagree: Tirion writes a spec that shows the bug on the pin.
        name: "reproduce",
        run: async (a) => ((a.compare as CompareOutput).disagree ? { ran: true, ...(await crew.reproduceProof(item(a), call("reproduce"))) } : { ran: false }),
      },
      {
        name: "reproduce_run",
        run: async (a) => ({ result: (a.reproduce as { ran: boolean }).ran ? await crew.baseRun(item(a)) : "not_run" }),
      },
      {
        name: "decide",
        run: (a) => {
          const reproduce = a.reproduce as { ran: boolean };
          const rerun = (a.rerun as { result: BaseResult }).result;
          return settleVerdict(
            a.proposed as { verdict: Verdict; reason: string },
            a.proof as { ran: boolean; carried?: boolean },
            (a.base as { result: BaseResult }).result,
            { ran: reproduce.ran && rerun !== "not_run", result: rerun },
          );
        },
      },
    ];
  }
  if (leg === "port") {
    return [
      // Run only on a port-anyway of an item whose verdict wrote no proof: the Examiner needs a spec to run.
      { name: "proof", run: async (a) => ({ ran: true, ...(await crew.writeProof(item(a), call("proof"))) }) },
      {
        name: "base_run",
        run: async (a) => {
          const result = await crew.baseRun(item(a));
          if (result !== "fail") throw new ParkItem(NO_FAILING_PROOF);
          return { result };
        },
      },
      // A later round starts from the copy's current main, on top of the port branch.
      { name: "port", run: async (a) => (await crew.port(item(a), call("port"), [], undefined, round > 1 ? "main" : "fresh"), { done: true }) },
      ...checkTools(crew, item, call, () => true),
      {
        name: "commit",
        run: async (a) => {
          const review = a.review as Review;
          if (review.outcome !== "pass") return { skipped: true, sha: null };
          const it = item(a);
          return commitOnce(crew, portBranch(it), commitMarker(id), `Port ${it.pr}: ${it.title}`);
        },
      },
      {
        name: "push",
        run: async (a) => {
          const sha = (a.commit as { sha: string | null }).sha;
          if (!sha) return { skipped: true };
          return pushOnce(crew.git, portBranch(item(a)), sha);
        },
      },
      {
        name: "open_pr",
        run: async (a): Promise<PortOutput> => {
          const it = item(a);
          const sha = (a.commit as { sha: string | null }).sha;
          const examine = a.examine as { green: boolean; fixturesOutsideType: number; check?: string };
          const review = a.review as Review;
          const base = {
            branch: portBranch(it),
            fixturesOutsideType: examine.fixturesOutsideType,
            checksGreen: examine.green,
            blockedCheck: examine.green ? null : (examine.check ?? null),
            carried: false,
            sentBack: (a.send_back as SendBack).sent,
            downgraded: review.outcome === "downgraded",
          };
          if (!sha) return { ...base, ready: false, reason: review.note, headSha: null, prNumber: null, prUrl: null };
          // The title carries the upstream title, so it is cleaned as the body is: nothing in it may notify anyone.
          const opened = await openDraftPrOnce(crew.git, it.pr, {
            head: portBranch(it),
            base: "main",
            title: cleanOutgoing(`Port ${it.pr}: ${it.title}`),
            body: cleanOutgoing(`The port of item ${it.id}, made by Tirion and checked by the Examiner.`),
          });
          return { ...base, ready: true, reason: opened.sentence, headSha: sha, prNumber: opened.pr.number, prUrl: opened.pr.url };
        },
      },
    ];
  }
  if (isMergeLeg(leg)) {
    return [
      {
        name: "check",
        run: async (a): Promise<MergeAnswer> => {
          const input = a.input as MergeLegInput;
          // The tick covers the head the report offered. A branch that moved since is not what the owner ticked.
          const live = await crew.git.viewPr(input.prNumber);
          if (live.state === "OPEN" && live.headSha !== input.headSha) {
            return { allowed: false, reason: "head_changed", sentence: `port/${input.item.pr} changed after the report.` };
          }
          return mergeAllowed(input.candidate, input.ticks, input.cap, input.mergedSoFar);
        },
      },
      {
        name: "trial",
        run: async (a) => {
          const input = a.input as MergeLegInput;
          if (!(a.answer as MergeAnswer).allowed) return { skipped: true };
          return crew.trialMerge(input.item, input.headSha);
        },
      },
      {
        name: "ready",
        run: async (a) => {
          const trial = a.trial as TrialMerge | { skipped: true };
          if (!(a.answer as MergeAnswer).allowed || !trialPassed(trial)) return { skipped: true };
          return readyOnce(crew.git, (a.input as MergeLegInput).prNumber);
        },
      },
      {
        name: "merge",
        run: async (a): Promise<MergeOutput> => {
          const input = a.input as MergeLegInput;
          const answer = a.answer as MergeAnswer;
          if (!answer.allowed) return { merged: false, reason: answer.reason, sentence: answer.sentence };
          const trial = a.trial as TrialMerge;
          if (trial.outcome === "conflict") return { merged: false, reason: "conflict", sentence: trial.sentence };
          if (trial.proof !== "pass") return { merged: false, reason: "proof_failed", sentence: trial.sentence };
          const done = await mergeOnce(crew.git, input.prNumber, input.headSha);
          return { merged: true, reason: done.outcome === "merged" ? answer.reason : "already_merged", sentence: done.sentence };
        },
      },
      {
        name: "issue_edit",
        run: async (a): Promise<MergeOutput> => {
          const input = a.input as MergeLegInput;
          const merge = a.merge as MergeOutput;
          if (merge.merged) {
            await editIssueOnce(crew, mergedMarker(input.item.id), `${input.item.pr} merged here as pull request ${input.prNumber}.`);
          }
          return merge;
        },
      },
    ];
  }
  type GateDecision = Decision & { attempt: number };
  const notes = (d: GateDecision): string[] =>
    d.action === "handback" ? [...d.conditions, ...d.issues] : d.action === "park" ? d.sentences : [];
  const handback = (a: Args): boolean => (a.decision as GateDecision).action === "handback";
  return [
    {
      name: "gate_decide",
      run: (a): GateDecision => {
        const input = a.input as GateLegInput;
        return { ...decide(input.attempt, input.reading.gate, input.reading.issues), attempt: input.attempt };
      },
    },
    {
      name: "repair",
      run: async (a) => {
        const decision = a.decision as GateDecision;
        if (decision.action !== "handback") return { skipped: true };
        const input = a.input as GateLegInput;
        await crew.port(input.item, call("repair"), repairNotes(notes(decision), input.reading), "sonar", "fresh");
        return { done: true };
      },
    },
    // A repair is checked as a port is, before anything is committed or pushed.
    ...checkTools(crew, item, call, handback),
    {
      name: "commit",
      run: async (a) => {
        const input = a.input as GateLegInput;
        if (!handback(a) || (a.review as Review).outcome !== "pass") return { skipped: true, sha: null };
        return commitOnce(crew, input.branch, commitMarker(id), `Repair ${input.item.pr} after gate try ${input.attempt}`);
      },
    },
    {
      name: "push",
      run: async (a): Promise<GateOutput> => {
        const input = a.input as GateLegInput;
        const decision = a.decision as GateDecision;
        const sha = (a.commit as { sha: string | null }).sha;
        if (sha) await pushOnce(crew.git, input.branch, sha);
        const out = { action: decision.action, attempt: input.attempt, sentences: notes(decision), headSha: sha ?? input.headSha };
        if (decision.action !== "handback") return out;
        const exam = a.examine as Exam;
        const review = a.review as Review;
        const sentBack = (a.send_back as SendBack).sent;
        if (review.outcome === "pass") return { ...out, examinerPassed: true, reviewerPassed: true, sentBack };
        if (!isGreen(exam)) {
          const check = "check" in exam && exam.check ? ` on its ${exam.check} check` : "";
          return { ...out, action: "park", sentences: [`The Examiner blocked the repair${check}. ${review.note}`.trim()], examinerPassed: false, reviewerPassed: false, sentBack };
        }
        return {
          ...out,
          action: "park",
          sentences: [`The Reviewer did not pass the repair. "${review.note}"`],
          examinerPassed: true,
          reviewerPassed: false,
          sentBack,
          downgraded: true,
          reviewerNote: review.note,
        };
      },
    },
  ];
}

function trialPassed(trial: TrialMerge | { skipped: true }): boolean {
  return !("skipped" in trial) && trial.outcome === "clean" && trial.proof === "pass";
}

/** What the Porter is told after a failed gate: each failed condition, each new issue at its rule, file and line, and each file with new lines no test runs. */
export function repairNotes(gateNotes: readonly string[], reading: GateReading): string[] {
  return [...gateNotes, ...(reading.uncovered ?? []).map(describeUncovered)];
}

// ---- Running a leg ----

export interface LegHooks {
  stepStarted?(step: string, superstep: number): void | Promise<void>;
  stepFinished?(step: string, superstep: number, output: unknown): void | Promise<void>;
}

export interface LegDeps {
  crew: Crew;
  store: CheckpointStore;
  now: () => Date;
  hooks?: LegHooks;
}

export interface LegRun {
  legId: string;
  output: unknown;
  /** True when the leg had finished before and nothing was run. */
  alreadyFinished: boolean;
  /** True when the leg continued from a saved checkpoint. */
  resumed: boolean;
}

/** Raised when a leg stops before its end. Its record stays "running", so the next start resumes it. */
export class LegStopped extends Error {
  constructor(
    readonly legId: string,
    readonly step: string | null,
    reason: string,
    /** The error the step itself threw, when there was one. */
    readonly failure: unknown = null,
  ) {
    super(`The leg ${legId} stopped${step ? ` during ${step}` : ""}: ${reason}`);
    this.name = "LegStopped";
  }
}

const journals = new Map<string, FileOmegaDurableTaskJournalStore>();
function journalStore(path: string): FileOmegaDurableTaskJournalStore {
  let store = journals.get(path);
  if (!store) {
    store = new FileOmegaDurableTaskJournalStore(path);
    journals.set(path, store);
  }
  return store;
}

// Omega's run store for the legs: one JSON file under `<root>/state/omega/`. `omega workflow evidence` reads it at the end of the night.
const runStores = new Map<string, FileWorkflowRunStore>();
function runStoreAt(path: string): FileWorkflowRunStore {
  let store = runStores.get(path);
  if (!store) {
    store = new FileWorkflowRunStore(path);
    runStores.set(path, store);
  }
  return store;
}

function contentOf(output: unknown): unknown {
  if (typeof output === "object" && output !== null && "content" in output) return (output as { content: unknown }).content;
  return output;
}

/**
 * Runs one leg to its end. A finished leg is never run again: its saved output is returned. A leg whose record is
 * still "running" continues from its last saved checkpoint, so the steps before it are not repeated.
 */
export async function runLeg(deps: LegDeps, item: Item, leg: LegName, input: Record<string, unknown>): Promise<LegRun> {
  const id = legId(item.id, leg);
  const saved = deps.store.load(id);
  if (saved?.status === "finished") return { legId: id, output: saved.output, alreadyFinished: true, resumed: false };

  const record: LegRecord = saved ?? {
    legId: id,
    item: item.id,
    leg,
    status: "running",
    input: { ...input, item },
    checkpoint: null,
    output: null,
    starts: {},
    inflightStep: null,
    updatedAt: deps.now().toISOString(),
  };
  const save = (): void => {
    record.updatedAt = deps.now().toISOString();
    deps.store.save(record);
  };
  save();

  const call = (stepId: string): TirionCall => {
    const attempt = record.starts[stepId] ?? 1;
    return { item: item.id, leg, step: stepId, attempt, key: journalKey(item.id, `${leg}/${stepId}`, attempt) };
  };
  let lastError: unknown = null;
  const round = roundOf(record.input);
  // A later round keeps the leg id but runs under its own Omega run id and commit marker.
  const runId = round > 1 ? `${id}#round-${round}` : id;
  const tools = new ToolRegistry();
  for (const spec of toolsFor(leg, runId, deps.crew, call, round)) {
    tools.register(
      tool<Record<string, Json>, Json>({
        name: spec.name,
        description: `The ${spec.name} step of the ${leg} leg.`,
        inputSchema: {},
        annotations: { idempotent: true },
        execute: async (args: Record<string, Json>) => {
          try {
            return (await spec.run(args)) as Json;
          } catch (error) {
            lastError = error;
            throw error;
          }
        },
      }),
    );
  }

  const onEvent = async (event: AgentWorkflowStreamEvent): Promise<void> => {
    if (event.path && event.path.length > 0) return;
    const stepId = event.nodeId ?? event.step?.nodeId;
    if (event.kind === "workflow.step.started" && stepId && stepId in STEP_INFO) {
      record.starts[stepId] = (record.starts[stepId] ?? 0) + 1;
      record.inflightStep = stepId;
      save();
      await deps.hooks?.stepStarted?.(stepId, event.superstep ?? 0);
    } else if (event.kind === "workflow.step.finished" && stepId && stepId in STEP_INFO) {
      await deps.hooks?.stepFinished?.(stepId, event.superstep ?? event.step?.superstep ?? 0, contentOf(event.step?.output ?? event.output));
    } else if (event.kind === "workflow.checkpointed" && event.checkpoint && event.checkpoint.phase !== "failed") {
      // A failed run leaves the last good checkpoint in place, as a kill would.
      record.checkpoint = event.checkpoint;
      record.inflightStep = null;
      save();
    }
  };

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: { store: journalStore(deps.store.journalPath), runId },
    onEvent,
  });
  const workflow = workflowFor(leg, { proofFirst: (record.input as LegOptions | null)?.proofFirst === true });
  const runInput = { input: record.input as Json };
  const resumed = record.checkpoint !== null;
  let result;
  try {
    result = resumed
      ? await runner.resume(workflow, runInput, { checkpoint: record.checkpoint as AgentWorkflowCheckpoint })
      : await runner.run(workflow, runInput);
  } catch (error) {
    throw new LegStopped(id, record.inflightStep, error instanceof Error ? error.message : String(error), lastError ?? error);
  }
  // The run goes to Omega's run store whatever its status, so `omega workflow evidence` can show it. The store is a
  // record for the morning: a leg never fails because it could not be written.
  try {
    await runStoreAt(deps.store.runStorePath).save({ workflow, input: runInput, run: result, metadata: { legId: id, runId } });
    if (!record.omegaRuns?.includes(result.id)) record.omegaRuns = [...(record.omegaRuns ?? []), result.id];
    save();
  } catch {
    // Without the run in the store the evidence step says that this leg has none.
  }
  if (result.status !== "succeeded") {
    const failed = result.steps.find((s) => s.status === "failed");
    const reason = typeof result.output === "object" && result.output !== null && "error" in result.output ? String(result.output.error) : result.status;
    throw new LegStopped(id, failed?.nodeId ?? record.inflightStep, reason, lastError);
  }
  record.status = "finished";
  record.output = result.output;
  record.inflightStep = null;
  save();
  return { legId: id, output: result.output, alreadyFinished: false, resumed };
}
