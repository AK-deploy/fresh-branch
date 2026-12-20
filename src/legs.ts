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
import { NightEnded, ParkItem } from "./failures.js";
import { cleanOutgoing } from "./textLint.js";
import { journalKey } from "./tirion.js";
import type { OwnerAnswer } from "./decisions.js";
import type { ReviewAnswer } from "./reviewer.js";
import { portBody } from "./prBody.js";
import { sessionTrailers } from "./sessions.js";
import { trimEndOf, trimOf } from "./lineText.js";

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
  /** The login of the pull request's author upstream. Absent from a queue saved before it was kept. */
  author?: string;
  /** True when GitHub still did not say whether the pull request conflicts, after it was asked again. */
  mergeableUnknown?: true;
  /** On port and gate legs: the verdict the item's verdict leg ended with, for the Reviewer. */
  verdictSaid?: { verdict: Verdict | null; reason: string };
  /** On a port leg the owner's port-anyway or sweep-port tick started: the owner's answer to the item's question. */
  ownerAnswer?: OwnerAnswer;
}

export type LegName = "verdict" | "port" | `gate-${number}` | "merge" | `merge-${number}`;

/** The leg of merge attempt `n`: `merge`, then `merge-2`, `merge-3`. */
export function mergeLeg(n: number): "merge" | `merge-${number}` {
  return n <= 1 ? "merge" : `merge-${n}`;
}

/** True for `merge`, `merge-2`, `merge-3` and so on. */
export function isMergeLeg(leg: string): boolean {
  return leg === "merge" || /^merge-\d+$/.test(leg);
}

/** The sentence an item is parked with when a port-anyway's Proof step cannot write a test that fails on the pin. */
export const NO_FAILING_PROOF = "The Proof step could not write a test that fails on the pin and passes after the port.";

/** How long one run of the project's tests may take, in milliseconds. A run that passes it is `timed_out`. */
export const TEST_TIMEOUT_MS = 10 * 60_000;

/** The sentence for a test run that did not finish in time: a verdict leg's item is not checked, and a port is blocked. */
export const TEST_TIMED_OUT = `The contributor's test did not finish in ${TEST_TIMEOUT_MS / 60_000} minutes on v13, so it was not checked.`;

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

/** Who sent the port back to the Porter: SonarQube's failed gate, the Examiner's block, or the Reviewer. */
export type RepairSource = "sonar" | "examiner" | "reviewer";

/**
 * Where a Porter call works. `fresh`: a new worktree at the port branch's head, or at the pin when the copy has none.
 * `same`: the worktree as the last step left it, uncommitted work included (a send-back). `base`: a new worktree whose
 * files are the copy's current base branch, on top of the port branch's head (the first port of a later round).
 */
export type PortTree = "fresh" | "same" | "base";

/**
 * What the Porter said on its last line, `PORT: DONE`, `PORT: PROOF_WRONG <sentence>` or `PORT: NEEDS_DECISION <sentence>`.
 * `proof_wrong`: the proof spec tests something other than the bug. `needs_decision`: making the proof pass needs a v12
 * syntax or default change, public API, or loosening an existing test.
 */
export type PortSaid = { kind: "done" } | { kind: "proof_wrong"; sentence: string } | { kind: "needs_decision"; sentence: string } | { kind: "stuck"; sentence: string };

/** The start of the reason an item is parked with when the Porter ended `PORT: STUCK <sentence>`. */
export const PORT_STUCK = "The Porter could not go on:";

/** The reason of an ALREADY_FIXED verdict when a proof rewritten after `PORT: PROOF_WRONG` passes on the pin. */
export const REWRITTEN_PASSES = "The rewritten proof passes on v13 untouched.";

/** The reason a verdict carries when Tirion's answer had no verdict this program can read: the item is not judged. */
export const NOT_JUDGED = "Tirion gave no verdict in a form this program can read, so the item is not judged.";

/** A Porter's last line that stops the work: everything but `done`. */
export type PortStop = Exclude<PortSaid, { kind: "done" }>;

/** The start of the reason an item carries when the Porter stopped for a decision. */
export const PORT_NEEDS_DECISION = "The port needs a decision:";

/** The trial merge of a port branch with the copy's current base branch, and the proof run on it. */
export interface TrialMerge {
  outcome: "clean" | "conflict";
  proof: "pass" | "fail" | "not_run" | "timed_out";
  sentence: string;
}

/** Everything the legs do to the world. The program wires the real modules; tests pass fakes. */
export interface Crew {
  /** The copy's default branch: the base every port branch, pull request and merge is made against. */
  baseBranch: string;
  /** Push, draft pull request and merge on the copy. Always used through the look-before-act helpers. */
  git: GitOps;
  /** Tirion in ask mode proposes a verdict. A null verdict: its answer could not be read, so the item is not judged. */
  proposeVerdict(item: Item, call: TirionCall): Promise<{ verdict: Verdict | null; reason: string }>;
  /** Tirion in build mode writes the contributor's test in the v13 layout. */
  writeProof(item: Item, call: TirionCall, wrong?: string): Promise<{ carried: boolean; kept: number; values: number }>;
  /**
   * Tirion in build mode writes a spec that fails on the untouched pin because of the bug, when the contributor's test
   * passes there but the code reading says the bug is still there. The spec it writes becomes the item's proof.
   */
  reproduceProof(item: Item, call: TirionCall): Promise<{ kept: number; values: number }>;
  /**
   * Whether the proof saved for the item kept every value the contributor added, as recorded next to it when it was
   * saved. Null when nothing was recorded (no proof, or one saved before this was kept).
   */
  proofCarried?(item: Item): Promise<boolean | null>;
  /**
   * The Examiner runs the proof on the untouched pin. A `not_run` with a sentence: the tests were started but none ran
   * to a result (a load error, no test, all skipped), and the sentence says why.
   */
  baseRun(item: Item): Promise<BaseResult | BaseReading>;
  /**
   * Tirion in build mode ports the change, or repairs it when `notes` carry what SonarQube or the Reviewer said.
   * `tree` says where it works; the default is a fresh worktree. It answers with the Porter's last line; nothing
   * (or `done`) means the work is finished as before.
   */
  port(item: Item, call: TirionCall, notes: readonly string[], from?: RepairSource, tree?: PortTree): Promise<PortSaid | void>;
  /**
   * Removes one of the item's worktrees (`git worktree remove --force`, then `git worktree prune`) to free disk, and logs
   * it. A failure is logged, never thrown. The proof file stays, so a later leg can make the worktree again.
   */
  releaseWorktree(item: Item, which: "verdict" | "port"): Promise<void>;
  /** The Examiner's checks on the port. `output`: what the blocking checks printed, for the Porter. */
  examine(item: Item): Promise<{ green: boolean; fixturesOutsideType: number; sentence: string; check?: string; checks?: ExamCheck[]; output?: string }>;
  /**
   * The Reviewer passes the port, asks the Porter for a fix, or says a maintainer must decide. `exam` is the examination
   * that ran on this tree just before; its check sentences go in the Reviewer's prompt.
   */
  review(item: Item, exam?: { checks?: readonly ExamCheck[] }): Promise<ReviewAnswer>;
  /**
   * What the commit message and the copy pull request body add for this port: the owner's decision ("Decided in D<n>
   * (<issue URL>).") and the v12 captures the program rewrote. Nothing when there is neither.
   */
  outgoingNotes?(item: Item): Promise<{ decided?: string; body: string[] }>;
  /** What the copy pull request body says about the change: the upstream repository, and `git diff --stat <base>` of the port. */
  portFacts?(item: Item): Promise<{ upstream: string; stat: string }>;
  /**
   * The Tirion session ids of the item's port-leg Porter calls (the first call and its send-backs), in the order they started,
   * read from the journal and the calls' logs. Empty when the journal has no such call or no log names a session.
   */
  portSessions?(item: Item): Promise<string[]>;
  /** The commit on the local branch whose message carries `marker`, or null. */
  findCommit(branch: string, marker: string): Promise<string | null>;
  /** Commits the worktree's changes on the branch and returns the new commit. */
  commit(branch: string, message: string): Promise<string>;
  /** The SonarQube result for this head, or null while CI or the scan has not finished. */
  readGate(headSha: string): Promise<GateReading | null>;
  /** The Examiner merges `headSha` with the copy's current base branch in a scratch worktree and runs the proof there. */
  trialMerge(item: Item, headSha: string): Promise<TrialMerge>;
  /** The commit SonarQube's newest analysis of the base branch read, or null when there is none. */
  baseAnalysis(): Promise<string | null>;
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
  proof_again: { role: "Proof", state: "tirion" },
  base_again: { role: "Examiner", state: "tests" },
  port_again: { role: "Porter", state: "tirion" },
  examine: { role: "Examiner", state: "tests" },
  review: { role: "Reviewer", state: "review" },
  send_back: { role: "Porter", state: "tirion" },
  re_examine: { role: "Examiner", state: "tests" },
  review_send_back: { role: "Porter", state: "tirion" },
  review_examine: { role: "Examiner", state: "tests" },
  late_send_back: { role: "Porter", state: "tirion" },
  late_examine: { role: "Examiner", state: "tests" },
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
  const tag = trimOf(id.replace(/^pr:/, "").replace(/[^A-Za-z0-9]+/g, "-"), "-");
  return `Fresh-Branch-Leg: ${tag}`;
}

/** The hidden line that says the issue already records this merge. */
export function mergedMarker(item: string): string {
  return `<!-- merged:${item} -->`;
}

/**
 * Commit unless the branch already has a commit carrying this marker. `trailers` are lines that go between the message and
 * the marker, so the marker stays the last line.
 */
export async function commitOnce(
  crew: Crew,
  branch: string,
  marker: string,
  message: string,
  trailers: readonly string[] = [],
): Promise<{ created: boolean; sha: string }> {
  const existing = await crew.findCommit(branch, marker);
  if (existing) return { created: false, sha: existing };
  return { created: true, sha: await crew.commit(branch, `${message}\n\n${[...trailers, marker].join("\n")}`) };
}

/** The merge commit of a merged pull request, as GitHub reports it. A read that fails leaves it out: it only adds to the record. */
async function mergeCommitOf(crew: Crew, prNumber: number): Promise<{ mergeCommit?: string }> {
  try {
    const pr = await crew.git.viewPr(prNumber);
    return pr.mergeCommit ? { mergeCommit: pr.mergeCommit } : {};
  } catch {
    return {};
  }
}

/** Add a line to the decision issue unless the issue already carries its marker. */
export async function editIssueOnce(crew: Crew, marker: string, line: string): Promise<{ edited: boolean }> {
  const body = await crew.readIssue();
  if (body.includes(marker)) return { edited: false };
  await crew.editIssue(`${trimEndOf(body, "\n")}\n\n${line} ${marker}\n`);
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
  /** False when Tirion's answer had no readable verdict: the item is not judged, and is offered "Try again". */
  judged?: false;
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
  /** The Examiner or the Reviewer sent the port back to the Porter. */
  sentBack?: boolean;
  /** Who sent the port back, in order: each sends back at most once. */
  sentBackBy?: ("examiner" | "reviewer")[];
  /** The Reviewer said a maintainer must decide: the verdict becomes NEEDS_DECISION with its note. */
  downgraded?: boolean;
  /**
   * The Examiner still blocked the port after its send-back, or the Reviewer still asked for a change after its own: the
   * item is parked with this reason.
   */
  parkReason?: string;
  /**
   * The step the park is recorded at: the examination whose block stands (`re_examine`, `review_examine` or
   * `late_examine`), or `re_review` for the Reviewer.
   */
  parkStep?: string;
  /** The Porter stopped and the item needs a decision: this is the reason, "The port needs a decision: ...". */
  decision?: string;
  /** The proof was written again after the Porter found it wrong, so the verdict worktree was made again. */
  proofRedone?: boolean;
  /**
   * The port leg wrote the proof itself (a port-anyway with no proof, or a rewrite after `PORT: PROOF_WRONG`): `carried`
   * then says whether that proof kept every contributor value, and it stands in for the verdict's.
   */
  proofWritten?: boolean;
  /**
   * Whether the proof file this leg ported with kept every contributor value: the `carried` of the proof it wrote, else
   * the one recorded next to the saved proof when the leg started its port. The one-run box reads this before anything
   * else, so a port leg reset by "Port N again" never falls back to the verdict's earlier result.
   */
  proofCarried?: boolean;
  /** The proof rewritten after `PORT: PROOF_WRONG` passes on the untouched pin: the verdict is ALREADY_FIXED. */
  alreadyFixed?: boolean;
  /** The copy pull request an earlier round opened, closed or merged since, which this port did not reuse. */
  closedPr?: number;
  /** The Porter ended `PORT: STUCK`: nothing was examined, and `reason` is the Porter's sentence. */
  stuck?: boolean;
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
  /** Who sent the repair back, in order. */
  sentBackBy?: ("examiner" | "reviewer")[];
  /** The Reviewer said a maintainer must decide, so the item was parked. */
  downgraded?: boolean;
  reviewerNote?: string;
}

export interface MergeOutput {
  merged: boolean;
  /**
   * `conflict`: the trial merge with the base branch conflicted. `proof_failed`: the proof did not pass on the trial merge.
   * `night_ended`: an earlier night left the attempt unfinished, and a later night closed it without merging.
   */
  reason: MergeAnswer["reason"] | "conflict" | "proof_failed" | "proof_timed_out" | "proof_not_run" | "night_ended";
  sentence: string;
  /** The merge step found the pull request already merged, as after a lost answer. `reason` is still what covered it. */
  alreadyMerged?: true;
  /** For `head_changed`: the head the copy pull request had when the attempt read it. */
  liveHead?: string;
  /** The commit the merge made on the base branch, as GitHub reports it after the merge. Absent when it could not be read. */
  mergeCommit?: string;
}

/** How a trial merge's proof that did not pass stops the merge: failed, ran out of time, or did not run. */
export const PROOF_STOPS: Record<Exclude<TrialMerge["proof"], "pass">, "proof_failed" | "proof_timed_out" | "proof_not_run"> = {
  fail: "proof_failed",
  timed_out: "proof_timed_out",
  not_run: "proof_not_run",
};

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
  /** When the owner ticked, as HH:MM, so a later night that finishes the leg can still say it. */
  tickTime?: string;
}

// ---- Workflow definitions ----

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Args = Record<string, unknown>;

const ITEM = { item: "{{input.item}}" };

function step(id: string, args: Record<string, string>) {
  return { id, step: toolStep(id, id, { arguments: args }) };
}

const node = (id: string): string => `{{nodes.${id}.content}}`;

/**
 * The checks, in order: the Examiner, its one send-back and its second look; the Reviewer, its one send-back, the
 * Examiner once more on that fix; the Examiner's own send-back when that look blocked and it had not used it, and its
 * look after it; then the Reviewer's second look. Port legs and gate repairs share them.
 */
export const CHECK_STEPS = ["examine", "send_back", "re_examine", "review", "review_send_back", "review_examine", "late_send_back", "late_examine", "re_review"] as const;

/** Every check step's output, for a step that reads them all. */
const CHECKED: Record<string, string> = Object.fromEntries(CHECK_STEPS.map((id) => [id, node(id)]));

/** Each check step reads the ones before it, so they run one after another. */
function checkSteps(base: Record<string, string>) {
  return CHECK_STEPS.map((id, at) => step(id, { ...base, ...Object.fromEntries(CHECK_STEPS.slice(0, at).map((before) => [before, node(before)])) }));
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
      // A Porter that finds the proof wrong has it written once more, run on the pin, and ports again in a fresh worktree.
      // A port-anyway's own Proof step is read at the end too: its proof stands in for the verdict's.
      const PORTED = {
        ...ITEM,
        port: node("port"),
        proof_again: node("proof_again"),
        base_again: node("base_again"),
        port_again: node("port_again"),
        ...(options.proofFirst ? { first_proof: node("proof") } : {}),
      };
      return [
        ...first,
        step("port", options.proofFirst ? { ...ITEM, base: node("base_run") } : ITEM),
        step("proof_again", { ...ITEM, port: node("port") }),
        step("base_again", { ...ITEM, proof: node("proof_again") }),
        step("port_again", { ...ITEM, port: node("port"), base: node("base_again") }),
        ...checkSteps(PORTED),
        step("commit", { ...ITEM, re_review: node("re_review") }),
        step("push", { ...ITEM, commit: node("commit") }),
        step("open_pr", { ...PORTED, ...CHECKED, commit: node("commit") }),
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
    const REPAIRED = { ...GATE, repair: node("repair") };
    return [
      step("gate_decide", { input: "{{input}}" }),
      step("repair", GATE),
      ...checkSteps(REPAIRED),
      step("commit", { ...GATE, re_review: node("re_review") }),
      step("push", { ...REPAIRED, ...CHECKED, commit: node("commit") }),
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

export type BaseResult = "pass" | "fail" | "not_run" | "timed_out";

/** A base run's result with the sentence a `not_run` carries when the tests started but none ran to a result. */
export interface BaseReading {
  result: BaseResult;
  sentence?: string;
}

/** A base run's answer as a reading. Pure. */
export function baseReading(answer: BaseResult | BaseReading): BaseReading {
  return typeof answer === "string" ? { result: answer } : answer;
}

/** The sentence a not-checked item's verdict line carries. */
export const NOT_CHECKED = "No test could run, so the item is not checked.";

/** The ledger sentence when the contributor's test passes on the pin but the code reading says the bug is still there. */
export const DISAGREE_SENTENCE = "the contributor's test passes on v13, but the code reading says the bug is still there";

/** True when the contributor's test passed on the pin while Tirion read the bug as still there. Pure. */
export function disagrees(proposed: { verdict: Verdict | null }, proof: { ran: boolean }, base: BaseResult): boolean {
  return proposed.verdict === "VALID_TO_PORT" && proof.ran && base === "pass";
}

/** The reason a verdict carries when it differs from Tirion's proposal: what the tests showed, then Tirion's reading. */
function overruled(shown: string, proposed: { reason: string }): string {
  return proposed.reason === "" ? shown : `${shown} Tirion's reading: ${proposed.reason}`;
}

/** The rewrite of a test that did not happen: it did not run, so it has no result. */
const NO_REWRITE: { ran: boolean; result: BaseResult } = { ran: false, result: "not_run" };

/**
 * The verdict that stands once the proof and the base run are in, and, when the two disagreed, the rewritten test and
 * its own base run. The reason never contradicts the verdict: when the verdict is not the one Tirion proposed, it is
 * the program's own sentence about what the tests showed, followed by Tirion's reading. Pure.
 */
export function settleVerdict(
  proposed: { verdict: Verdict | null; reason: string },
  proof: { ran: boolean; carried?: boolean },
  baseAnswer: BaseResult | BaseReading,
  rewrite: { ran: boolean; result: BaseResult } = NO_REWRITE,
): VerdictOutput {
  if (proposed.verdict === null) {
    // Nothing was judged: the item is offered "Try again", never a port.
    return { verdict: null, reason: proposed.reason || NOT_JUDGED, checked: false, toPort: false, testSaid: null, carried: false, judged: false };
  }
  const reading = { verdict: proposed.verdict, reason: proposed.reason };
  if (!PROVABLE.has(proposed.verdict)) {
    return { verdict: proposed.verdict, reason: proposed.reason, checked: false, toPort: false, testSaid: null, carried: false, reading };
  }
  const carried = proof.carried === true;
  const { result: base, sentence } = baseReading(baseAnswer);
  if (proof.ran && base === "not_run" && sentence !== undefined) {
    // The tests started, but none ran to a result: that shows nothing, so the item is not checked and is offered "Try again".
    return { verdict: null, reason: sentence, checked: false, toPort: false, testSaid: null, carried, reading };
  }
  if (!proof.ran || base === "not_run") {
    return { verdict: null, reason: NOT_CHECKED, checked: false, toPort: false, testSaid: null, carried, reading };
  }
  if (base === "timed_out") {
    // The test never finished: nothing was shown, so the item is not checked and is offered "Try again".
    return { verdict: null, reason: TEST_TIMED_OUT, checked: false, toPort: false, testSaid: null, carried, reading };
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

/**
 * One step's tool. `skip` says, from the step's input, that the step has nothing to do: it returns the step's output
 * and the step never starts, so it writes no bar and no timer can fire on it. Undefined means the step runs.
 */
interface ToolSpec {
  name: string;
  skip?: (args: Args) => unknown;
  run: (args: Args) => Promise<unknown> | unknown;
}

type Exam = { green: boolean; fixturesOutsideType: number; sentence: string; check?: string; checks?: ExamCheck[]; output?: string } | { skipped: true };
type Review = { outcome: "pass" | "fix" | "decision" | "blocked" | "skipped"; note: string; notes?: string[] };
type SendBack = { sent: boolean; note: string; by?: "examiner" | "reviewer"; said?: PortStop };

/** What a Porter step adds to its output: its last line, only when it stopped the work. */
function saidField(said: PortSaid | void): { said?: PortStop } {
  return !said || said.kind === "done" ? {} : { said };
}

/** The Porter's stopping line in a step's output, or null when the step finished its work (or did not run). */
function saidIn(output: unknown): PortStop | null {
  const said = typeof output === "object" && output !== null ? (output as { said?: PortStop }).said : undefined;
  return said ?? null;
}

/**
 * The reason the item needs a decision, when the Porter stopped the work: it said so on its first attempt or on the one
 * made after a rewritten proof, said the proof was wrong twice, or stopped a send-back or a gate repair. Null otherwise. Pure.
 */
export function stopOf(a: Args): string | null {
  const first = saidIn(a.port);
  const again = saidIn(a.port_again);
  if (first?.kind === "needs_decision") return `${PORT_NEEDS_DECISION} ${first.sentence}`;
  if (first?.kind === "proof_wrong") {
    if (again?.kind === "proof_wrong") return `${PORT_NEEDS_DECISION} the proof was found wrong twice. First: ${first.sentence} Second: ${again.sentence}`;
    if (again?.kind === "needs_decision") return `${PORT_NEEDS_DECISION} ${again.sentence}`;
  }
  const later = saidIn(a.send_back) ?? saidIn(a.review_send_back) ?? saidIn(a.late_send_back) ?? saidIn(a.repair);
  return later === null || later.kind === "stuck" ? null : `${PORT_NEEDS_DECISION} ${later.sentence}`;
}

/**
 * The reason the item is parked when a Porter ended `PORT: STUCK <sentence>`: it cannot do something that is no
 * question for a maintainer. Null when no Porter call said so. Pure.
 */
export function stuckOf(a: Args): string | null {
  const stuck = [a.port, a.port_again, a.send_back, a.review_send_back, a.late_send_back, a.repair].map(saidIn).find((said) => said?.kind === "stuck");
  return stuck ? `${PORT_STUCK} ${stuck.sentence}` : null;
}

/** True when the proof rewritten after `PORT: PROOF_WRONG` passed on the untouched pin. Pure. */
function rewrittenPasses(a: Args): boolean {
  return saidIn(a.port)?.kind === "proof_wrong" && (a.base_again as { result?: BaseResult } | undefined)?.result === "pass";
}

/** True when the Porter stopped the work, for a decision or because it is stuck: nothing more is checked. Pure. */
function halted(a: Args): boolean {
  return stopOf(a) !== null || stuckOf(a) !== null;
}

/** The longest piece of a check's output the Porter is shown, in characters. */
const OUTPUT_FOR_PORTER = 4000;

/** What the Porter is told after an Examiner block: the block's sentence, then what the check printed. Pure. */
export function examinerNotes(exam: { sentence: string; output?: string }): string[] {
  const printed = (exam.output ?? "").trim();
  if (printed === "") return [exam.sentence];
  const shown = printed.length > OUTPUT_FOR_PORTER ? `...${printed.slice(-OUTPUT_FOR_PORTER)}` : printed;
  return [exam.sentence, `What the check printed:\n${shown}`];
}

function withoutChecks(exam: Exam): Exam {
  return "skipped" in exam ? exam : { ...exam, checks: [] };
}


function wasSent(output: unknown): boolean {
  return (output as SendBack | undefined)?.sent === true;
}

/** Who sent the work back, in order. The Examiner's send-back comes either before the Reviewer's or after it. */
function sentBackBy(a: Args): ("examiner" | "reviewer")[] {
  return [
    ...(wasSent(a.send_back) ? ["examiner" as const] : []),
    ...(wasSent(a.review_send_back) ? ["reviewer" as const] : []),
    ...(wasSent(a.late_send_back) ? ["examiner" as const] : []),
  ];
}

/** The examination the Reviewer reads first: the second look after the Examiner's send-back, else the first. */
function examined(a: Args): Exam {
  return (wasSent(a.send_back) ? a.re_examine : a.examine) as Exam;
}

/** The examination that stands: after the Examiner's late send-back, else after the Reviewer's, else the one the Reviewer read. */
function lastExam(a: Args): Exam | undefined {
  if (wasSent(a.late_send_back)) return a.late_examine as Exam | undefined;
  return (wasSent(a.review_send_back) ? a.review_examine : examined(a)) as Exam | undefined;
}

/** The step of the examination that stands, as `lastExam` reads it. */
function standingExamStep(a: Args): string {
  if (wasSent(a.late_send_back)) return "late_examine";
  return wasSent(a.review_send_back) ? "review_examine" : "re_examine";
}

/** The check sentences of the last examination, each with its seconds. Pure. */
export function lastChecks(a: Args): string[] {
  const last = lastExam(a);
  return last === undefined || "skipped" in last ? [] : (last.checks ?? []).map((c) => `${c.sentence} It took ${c.seconds} seconds.`);
}

/** How the checks ended, from every check step's output. Pure. */
export type ChecksEnd =
  | { kind: "stopped"; reason: string }
  | { kind: "stuck"; reason: string }
  | { kind: "pass" }
  | { kind: "blocked"; exam: Exclude<Exam, { skipped: true }> }
  | { kind: "decision"; note: string }
  | { kind: "fix_again"; note: string }
  | { kind: "skipped" };

export function checksEnd(a: Args): ChecksEnd {
  const stopped = stopOf(a);
  if (stopped !== null) return { kind: "stopped", reason: stopped };
  const stuck = stuckOf(a);
  if (stuck !== null) return { kind: "stuck", reason: stuck };
  const review = a.re_review as Review;
  if (review.outcome === "pass") return { kind: "pass" };
  if (review.outcome === "decision") return { kind: "decision", note: review.note };
  if (review.outcome === "fix") return { kind: "fix_again", note: review.note };
  // The last examination stands: the one after a send-back, or the one carried to it.
  const exam = lastExam(a) ?? ({ skipped: true } as const);
  if ("skipped" in exam) return { kind: "skipped" };
  return { kind: "blocked", exam };
}

/** The sentence an item is parked with when the Reviewer still asks for a change after its one send-back. */
export function stillAsks(note: string): string {
  return `The Reviewer still asks for a change: ${note}`;
}

/**
 * The tools behind `checkSteps`. `active` says whether there is anything to check (a gate leg checks only a repair).
 * The Examiner and the Reviewer each send the work back once per port leg or repair, as a repair in the same worktree:
 * the work sent back, committed or not, stays.
 * - Examine; blocked: back to the Porter with the check's sentence and what it printed, then examine again. A block
 *   that stands parks the item.
 * - Review; `FIX`: back to the Porter with the note, then examine again. A block there goes back to the Porter on the
 *   Examiner's own send-back when it has not used it, and is examined again; a block that stands parks. Then review
 *   again. A second `FIX` parks the item. `DECISION` at either review: the verdict becomes NEEDS_DECISION with the note.
 * A send-back the Porter stopped is not looked at again: the item needs a decision. A Reviewer who has nothing to look
 * at (nothing checked, or the Examiner blocked) does not start.
 */
function checkTools(crew: Crew, item: (a: Args) => Item, call: (step: string) => TirionCall, active: (a: Args) => boolean): ToolSpec[] {
  const noReview = (exam: Exam): Review | undefined => {
    if ("skipped" in exam) return { outcome: "skipped", note: "" };
    if (!exam.green) return { outcome: "blocked", note: exam.sentence };
    return undefined;
  };
  const stopped = halted;
  const NOT_SENT: SendBack = { sent: false, note: "" };
  return [
    { name: "examine", skip: (a) => (active(a) ? undefined : { skipped: true }), run: (a): Promise<Exam> => crew.examine(item(a)) },
    {
      name: "send_back",
      skip: (a) => {
        const exam = a.examine as Exam;
        return "skipped" in exam || exam.green ? NOT_SENT : undefined;
      },
      run: async (a): Promise<SendBack> => {
        const exam = a.examine as Exclude<Exam, { skipped: true }>;
        const said = await crew.port(item(a), call("send_back"), examinerNotes(exam), "examiner", "same");
        return { sent: true, note: exam.sentence, by: "examiner", ...saidField(said) };
      },
    },
    // Without a send-back the first examination stands; its check lines were written once already.
    { name: "re_examine", skip: (a) => (wasSent(a.send_back) && !stopped(a) ? undefined : withoutChecks(a.examine as Exam)), run: (a) => crew.examine(item(a)) },
    {
      name: "review",
      skip: (a) => (stopped(a) ? { outcome: "skipped", note: "" } : noReview(examined(a))),
      run: (a) => crew.review(item(a), examined(a) as { checks?: ExamCheck[] }),
    },
    {
      name: "review_send_back",
      skip: (a) => ((a.review as Review).outcome === "fix" ? undefined : NOT_SENT),
      run: async (a): Promise<SendBack> => {
        const review = a.review as Review;
        const said = await crew.port(item(a), call("review_send_back"), [review.note], "reviewer", "same");
        return { sent: true, note: review.note, by: "reviewer", ...saidField(said) };
      },
    },
    {
      name: "review_examine",
      skip: (a) => (wasSent(a.review_send_back) && !stopped(a) ? undefined : withoutChecks(examined(a))),
      run: (a) => crew.examine(item(a)),
    },
    {
      // The Examiner blocked the Reviewer's fix and has its own send-back left: the work goes back once more.
      name: "late_send_back",
      skip: (a) => {
        if (!wasSent(a.review_send_back) || wasSent(a.send_back) || stopped(a)) return NOT_SENT;
        const exam = a.review_examine as Exam;
        return "skipped" in exam || exam.green ? NOT_SENT : undefined;
      },
      run: async (a): Promise<SendBack> => {
        const exam = a.review_examine as Exclude<Exam, { skipped: true }>;
        const said = await crew.port(item(a), call("late_send_back"), examinerNotes(exam), "examiner", "same");
        return { sent: true, note: exam.sentence, by: "examiner", ...saidField(said) };
      },
    },
    {
      name: "late_examine",
      skip: (a) => (wasSent(a.late_send_back) && !stopped(a) ? undefined : withoutChecks(a.review_examine as Exam)),
      run: (a) => crew.examine(item(a)),
    },
    {
      name: "re_review",
      skip: (a) => (wasSent(a.review_send_back) && !stopped(a) ? noReview(lastExam(a) as Exam) : a.review),
      run: (a) => crew.review(item(a), lastExam(a) as { checks?: ExamCheck[] }),
    },
  ];
}

/** The commit message of a port or a repair: the title line, and the owner's decision when there is one. */
async function messageWith(crew: Crew, it: Item, title: string): Promise<string> {
  const decided = (await crew.outgoingNotes?.(it))?.decided;
  return decided ? `${title}\n\n${decided}` : title;
}

function toolsFor(leg: LegName, id: string, crew: Crew, call: (step: string) => TirionCall, round = 1): ToolSpec[] {
  const item = (args: Args): Item => (args.item ?? (args.input as Args).item) as Item;
  if (leg === "verdict") {
    return [
      { name: "propose", run: (a) => crew.proposeVerdict(item(a), call("propose")) },
      {
        name: "proof",
        skip: (a) => {
          const verdict = (a.proposed as { verdict: Verdict | null }).verdict;
          return verdict !== null && PROVABLE.has(verdict) ? undefined : { ran: false };
        },
        run: async (a) => ({ ran: true, ...(await crew.writeProof(item(a), call("proof"))) }),
      },
      {
        name: "base_run",
        skip: (a) => ((a.proof as { ran: boolean }).ran ? undefined : { result: "not_run" }),
        run: async (a) => baseReading(await crew.baseRun(item(a))),
      },
      {
        name: "compare",
        run: (a): CompareOutput => {
          const proposed = a.proposed as { verdict: Verdict | null; reason: string };
          return { disagree: disagrees(proposed, a.proof as { ran: boolean }, (a.base as { result: BaseResult }).result), reason: proposed.reason };
        },
      },
      {
        // Only when the two disagree: Tirion writes a spec that shows the bug on the pin.
        name: "reproduce",
        skip: (a) => ((a.compare as CompareOutput).disagree ? undefined : { ran: false }),
        run: async (a) => ({ ran: true, ...(await crew.reproduceProof(item(a), call("reproduce"))) }),
      },
      {
        name: "reproduce_run",
        skip: (a) => ((a.reproduce as { ran: boolean }).ran ? undefined : { result: "not_run" }),
        run: async (a) => baseReading(await crew.baseRun(item(a))),
      },
      {
        name: "decide",
        run: (a) => {
          const reproduce = a.reproduce as { ran: boolean };
          const rerun = (a.rerun as { result: BaseResult }).result;
          return settleVerdict(
            a.proposed as { verdict: Verdict | null; reason: string },
            a.proof as { ran: boolean; carried?: boolean },
            a.base as BaseReading,
            { ran: reproduce.ran && rerun !== "not_run" && rerun !== "timed_out", result: rerun },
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
          const { result, sentence } = baseReading(await crew.baseRun(item(a)));
          if (result === "timed_out") throw new ParkItem(TEST_TIMED_OUT);
          if (result === "not_run" && sentence !== undefined) throw new ParkItem(sentence);
          if (result !== "fail") throw new ParkItem(NO_FAILING_PROOF);
          return { result };
        },
      },
      // A later round starts from the copy's current base branch, on top of the port branch.
      {
        name: "port",
        run: async (a) => {
          const said = saidField(await crew.port(item(a), call("port"), [], undefined, round > 1 ? "base" : "fresh"));
          // The proof this port carries is the one saved now: its recorded `carried` is kept with the step.
          const saved = (await crew.proofCarried?.(item(a))) ?? null;
          return { done: true, ...said, ...(saved === null ? {} : { proofCarried: saved }) };
        },
      },
      // The Porter said the proof tests something other than the bug: the proof is written once more with its sentence.
      {
        name: "proof_again",
        skip: (a) => (saidIn(a.port)?.kind === "proof_wrong" ? undefined : { ran: false }),
        run: async (a) => ({ ran: true, ...(await crew.writeProof(item(a), call("proof_again"), (saidIn(a.port) as PortStop).sentence)) }),
      },
      {
        name: "base_again",
        skip: (a) => ((a.proof as { ran: boolean }).ran ? undefined : { result: "not_run" }),
        run: async (a) => {
          const { result, sentence } = baseReading(await crew.baseRun(item(a)));
          if (result === "timed_out") throw new ParkItem(TEST_TIMED_OUT);
          // The rewritten proof passes on the untouched pin: the bug is not there, so the item is ALREADY_FIXED.
          if (result === "pass") return { result };
          if (result === "not_run" && sentence !== undefined) throw new ParkItem(sentence);
          if (result !== "fail") throw new ParkItem(NO_FAILING_PROOF);
          return { result };
        },
      },
      {
        name: "port_again",
        skip: (a) => ((a.base as { result: BaseResult }).result === "fail" ? undefined : { ran: false }),
        run: async (a) => ({ ran: true, ...saidField(await crew.port(item(a), call("port_again"), [], undefined, round > 1 ? "base" : "fresh")) }),
      },
      ...checkTools(crew, item, call, (a) => !halted(a) && !rewrittenPasses(a)),
      {
        name: "commit",
        skip: (a) => ((a.re_review as Review).outcome === "pass" ? undefined : { skipped: true, sha: null }),
        run: async (a) => {
          const it = item(a);
          const sessions = (await crew.portSessions?.(it)) ?? [];
          return commitOnce(crew, portBranch(it), commitMarker(id), await messageWith(crew, it, `Port ${it.pr}: ${it.title}`), sessionTrailers(sessions));
        },
      },
      {
        name: "push",
        skip: (a) => ((a.commit as { sha: string | null }).sha ? undefined : { skipped: true }),
        run: (a) => pushOnce(crew.git, portBranch(item(a)), (a.commit as { sha: string }).sha),
      },
      {
        name: "open_pr",
        // Nothing was committed: the step only reports why, and opens nothing.
        skip: (a) => ((a.commit as { sha: string | null }).sha ? undefined : portOutcome(a)),
        run: async (a): Promise<PortOutput> => {
          const it = item(a);
          const sha = (a.commit as { sha: string }).sha;
          const base = portOutcome(a);
          const notes = await crew.outgoingNotes?.(it);
          const facts = await crew.portFacts?.(it);
          const sessions = (await crew.portSessions?.(it)) ?? [];
          const body = portBody({
            sessions,
            pr: it.pr,
            upstream: facts?.upstream ?? "",
            title: it.title,
            ...(it.author === undefined ? {} : { author: it.author }),
            verdict: it.verdictSaid ?? null,
            ...(notes?.decided ? { decided: notes.decided } : {}),
            stat: facts?.stat ?? "",
            checks: lastChecks(a),
            captures: notes?.body ?? [],
            notes: (a.re_review as Review).notes ?? [],
          });
          // The title carries the upstream title, so it is cleaned as the body is: nothing in it may notify anyone.
          const opened = await openDraftPrOnce(crew.git, it.pr, {
            head: portBranch(it),
            base: crew.baseBranch,
            title: cleanOutgoing(`Port ${it.pr}: ${it.title}`),
            body: cleanOutgoing(body),
          });
          return { ...base, ready: true, reason: opened.sentence, headSha: sha, prNumber: opened.pr.number, prUrl: opened.pr.url, ...(opened.closed ? { closedPr: opened.closed.number } : {}) };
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
            return { allowed: false, reason: "head_changed", sentence: `port/${input.item.pr} changed after the report.`, ...(live.headSha ? { liveHead: live.headSha } : {}) };
          }
          return mergeAllowed(input.candidate, input.ticks, input.cap, input.mergedSoFar);
        },
      },
      {
        name: "trial",
        skip: (a) => ((a.answer as MergeAnswer).allowed ? undefined : { skipped: true }),
        run: (a) => {
          const input = a.input as MergeLegInput;
          return crew.trialMerge(input.item, input.headSha);
        },
      },
      {
        name: "ready",
        skip: (a) => ((a.answer as MergeAnswer).allowed && trialPassed(a.trial as TrialMerge | { skipped: true }) ? undefined : { skipped: true }),
        run: (a) => readyOnce(crew.git, (a.input as MergeLegInput).prNumber),
      },
      {
        name: "merge",
        skip: (a): MergeOutput | undefined => {
          const answer = a.answer as MergeAnswer;
          if (!answer.allowed) return { merged: false, reason: answer.reason, sentence: answer.sentence, ...(answer.liveHead ? { liveHead: answer.liveHead } : {}) };
          const trial = a.trial as TrialMerge;
          if (trial.outcome === "conflict") return { merged: false, reason: "conflict", sentence: trial.sentence };
          // Only a proof that ran and failed says the proof failed; one that ran out of time or did not run says so.
          if (trial.proof !== "pass") return { merged: false, reason: PROOF_STOPS[trial.proof], sentence: trial.sentence };
          return undefined;
        },
        run: async (a): Promise<MergeOutput> => {
          const input = a.input as MergeLegInput;
          const done = await mergeOnce(crew.git, input.prNumber, input.headSha);
          return { merged: true, reason: (a.answer as MergeAnswer).reason, sentence: done.sentence, ...(done.outcome === "already_merged" ? { alreadyMerged: true as const } : {}) };
        },
      },
      {
        name: "issue_edit",
        skip: (a) => ((a.merge as MergeOutput).merged ? undefined : a.merge),
        run: async (a): Promise<MergeOutput> => {
          const input = a.input as MergeLegInput;
          await editIssueOnce(crew, mergedMarker(input.item.id), `${input.item.pr} merged here as pull request ${input.prNumber}.`);
          return { ...(a.merge as MergeOutput), ...(await mergeCommitOf(crew, input.prNumber)) };
        },
      },
    ];
  }
  type GateDecision = Decision & { attempt: number };
  const notes = (d: GateDecision): string[] =>
    d.action === "handback" ? [...d.conditions, ...d.issues] : d.action === "park" ? d.sentences : [];
  const handback = (a: Args): boolean => (a.decision as GateDecision).action === "handback";

  /** What a gate leg ends with, once its repair is committed (`sha`) or not (null). Pure. */
  const gateOutcome = (a: Args, sha: string | null): GateOutput => {
    const input = a.input as GateLegInput;
    const decision = a.decision as GateDecision;
    const out = { action: decision.action, attempt: input.attempt, sentences: notes(decision), headSha: sha ?? input.headSha };
    if (decision.action !== "handback") return out;
    const by = sentBackBy(a);
    const sent = { sentBack: by.length > 0, ...(by.length > 0 ? { sentBackBy: by } : {}) };
    const end = checksEnd(a);
    switch (end.kind) {
      // The Porter stopped the repair (for a decision, or stuck): nothing was checked or committed, and the item is parked.
      case "stopped":
      case "stuck":
        return { ...out, action: "park", sentences: [end.reason], examinerPassed: false, reviewerPassed: false, ...sent };
      case "pass":
        return { ...out, examinerPassed: true, reviewerPassed: true, ...sent };
      case "fix_again":
        return { ...out, action: "park", sentences: [stillAsks(end.note)], examinerPassed: true, reviewerPassed: false, ...sent };
      case "decision":
        return { ...out, action: "park", sentences: [`The Reviewer did not pass the repair. "${end.note}"`], examinerPassed: true, reviewerPassed: false, ...sent, downgraded: true, reviewerNote: end.note };
      default: {
        const exam = end.kind === "blocked" ? end.exam : null;
        const check = exam?.check ? ` on its ${exam.check} check` : "";
        return { ...out, action: "park", sentences: [`The Examiner blocked the repair${check}. ${exam?.sentence ?? ""}`.trim()], examinerPassed: false, reviewerPassed: false, ...sent };
      }
    }
  };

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
      skip: (a) => (handback(a) ? undefined : { skipped: true }),
      run: async (a) => {
        const decision = a.decision as GateDecision;
        const input = a.input as GateLegInput;
        const said = await crew.port(input.item, call("repair"), repairNotes(notes(decision), input.reading), "sonar", "fresh");
        return { done: true, ...saidField(said) };
      },
    },
    // A repair is checked as a port is, before anything is committed or pushed.
    ...checkTools(crew, item, call, (a) => handback(a) && !halted(a)),
    {
      name: "commit",
      skip: (a) => (handback(a) && (a.re_review as Review).outcome === "pass" ? undefined : { skipped: true, sha: null }),
      run: async (a) => {
        const input = a.input as GateLegInput;
        return commitOnce(crew, input.branch, commitMarker(id), await messageWith(crew, input.item, `Repair ${input.item.pr} after gate try ${input.attempt}`));
      },
    },
    {
      name: "push",
      // Nothing was committed: the step only reports the gate's outcome, and pushes nothing.
      skip: (a) => ((a.commit as { sha: string | null }).sha ? undefined : gateOutcome(a, null)),
      run: async (a): Promise<GateOutput> => {
        const input = a.input as GateLegInput;
        const sha = (a.commit as { sha: string }).sha;
        await pushOnce(crew.git, input.branch, sha);
        return gateOutcome(a, sha);
      },
    },
  ];
}

/** What a port leg reports, apart from the pull request it opened: the Examiner's and the Reviewer's last word. Pure. */
function portOutcome(a: Args): PortOutput {
  const it = (a.item ?? (a.input as Args).item) as Item;
  const again = a.proof_again as { ran?: boolean; carried?: boolean } | undefined;
  const first = a.first_proof as { ran?: boolean; carried?: boolean } | undefined;
  const proofRedone = again?.ran === true ? { proofRedone: true } : {};
  // The proof this leg wrote, newest first: its `carried` is recorded, and the one-run box reads it.
  const written = again?.ran === true ? again : first?.ran === true ? first : null;
  const carried = written?.carried === true;
  const proofWritten = written === null ? {} : { proofWritten: true };
  // The proof file the port carries: the one this leg wrote, else the one saved when its port started.
  const saved = (a.port as { proofCarried?: unknown } | undefined)?.proofCarried;
  const proofCarried = written !== null ? { proofCarried: carried } : typeof saved === "boolean" ? { proofCarried: saved } : {};
  const by = sentBackBy(a);
  const sent = { sentBack: by.length > 0, ...(by.length > 0 ? { sentBackBy: by } : {}) };
  const nothingChecked = {
    branch: portBranch(it),
    fixturesOutsideType: 0,
    checksGreen: false,
    blockedCheck: null,
    carried,
    ...sent,
    downgraded: false,
    ready: false,
    headSha: null,
    prNumber: null,
    prUrl: null,
    ...proofRedone,
    ...proofWritten,
    ...proofCarried,
  };
  // The rewritten proof passes on the untouched pin: the bug is not there, so nothing is ported.
  if (rewrittenPasses(a)) return { ...nothingChecked, reason: REWRITTEN_PASSES, alreadyFixed: true };
  const end = checksEnd(a);
  // The Porter stopped the work: nothing was examined, and the item needs a decision.
  if (end.kind === "stopped") return { ...nothingChecked, reason: end.reason, decision: end.reason };
  // The Porter is stuck: the item is parked with its sentence at the step that said it, and offered "Try again".
  if (end.kind === "stuck") return { ...nothingChecked, reason: end.reason, parkReason: end.reason, parkStep: stuckStep(a), stuck: true };
  // The last examination: after a send-back when there was one, else the one the Reviewer read.
  const examine = lastExam(a) as { green: boolean; fixturesOutsideType: number; check?: string; sentence: string };
  const review = a.re_review as Review;
  // A block has gone back to the Porter once already, so a block that stands parks the item; so does a second FIX.
  const parked =
    end.kind === "blocked"
      ? { parkReason: examine.sentence, parkStep: standingExamStep(a) }
      : end.kind === "fix_again"
        ? { parkReason: stillAsks(end.note), parkStep: "re_review" }
        : {};
  return {
    branch: portBranch(it),
    fixturesOutsideType: examine.fixturesOutsideType,
    checksGreen: examine.green,
    blockedCheck: examine.green ? null : (examine.check ?? null),
    carried,
    ...sent,
    downgraded: end.kind === "decision",
    ready: false,
    reason: review.note,
    headSha: null,
    prNumber: null,
    prUrl: null,
    ...parked,
    ...proofRedone,
    ...proofWritten,
    ...proofCarried,
  };
}

/** The port leg's step whose Porter ended `PORT: STUCK`. Pure. */
function stuckStep(a: Args): string {
  return (["port", "port_again", "send_back", "review_send_back", "late_send_back"] as const).find((step) => saidIn(a[step])?.kind === "stuck") ?? "port";
}

function trialPassed(trial: TrialMerge | { skipped: true }): boolean {
  return !("skipped" in trial) && trial.outcome === "clean" && trial.proof === "pass";
}

/** What the Porter is told after a failed gate: each failed condition, each new issue at its rule, file and line, and each file with new lines no test runs. */
export function repairNotes(gateNotes: readonly string[], reading: GateReading): string[] {
  return [...gateNotes, ...(reading.uncovered ?? []).map(describeUncovered)];
}

// ---- Running a leg ----

/**
 * What a leg tells the worker about its steps. `stepStarted` is called only for a step that really starts; a step
 * that has nothing to do is finished with `skipped: true` and was never started, so it gets no bar.
 */
export interface LegHooks {
  stepStarted?(step: string, superstep: number): void | Promise<void>;
  stepFinished?(step: string, superstep: number, output: unknown, info: { skipped: boolean }): void | Promise<void>;
}

export interface LegDeps {
  crew: Crew;
  store: CheckpointStore;
  now: () => Date;
  hooks?: LegHooks;
  /**
   * Asked before a step that has work to do starts. False when the step must not start (the night's end has come, or
   * a gate repair would start too near it): the leg is left where it is, resumable, and throws `NightEnded`.
   */
  mayStart?: (step: string) => boolean;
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
  // Omega starts a step before its tool runs; the bar starts only once the tool knows the step has work to do.
  const superstepOf = new Map<string, number>();
  const begun = new Set<string>();
  const skipped = new Set<string>();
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
            const nothingToDo = spec.skip?.(args);
            if (nothingToDo !== undefined) {
              skipped.add(spec.name);
              return nothingToDo as Json;
            }
            if (deps.mayStart && !deps.mayStart(spec.name)) {
              // The step never started: it is not an attempt, and the next start runs it as if for the first time.
              record.starts[spec.name] = Math.max(0, (record.starts[spec.name] ?? 1) - 1);
              save();
              throw new NightEnded(`The ${spec.name} step of ${id} would have started too near the end of the night, so the leg is left where it is.`);
            }
            skipped.delete(spec.name);
            begun.add(spec.name);
            await deps.hooks?.stepStarted?.(spec.name, superstepOf.get(spec.name) ?? 0);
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
      superstepOf.set(stepId, event.superstep ?? 0);
      begun.delete(stepId);
      skipped.delete(stepId);
    } else if (event.kind === "workflow.step.finished" && stepId && stepId in STEP_INFO) {
      const superstep = event.superstep ?? event.step?.superstep ?? 0;
      const wasSkipped = skipped.has(stepId);
      // A step whose result Omega took from its journal ran no tool here; it did run, so its bar still starts.
      if (!wasSkipped && !begun.has(stepId)) await deps.hooks?.stepStarted?.(stepId, superstep);
      const content = contentOf(event.step?.output ?? event.output);
      await deps.hooks?.stepFinished?.(stepId, superstep, content, { skipped: wasSkipped });
      // The push time is kept in the leg's record, so SonarQube's 90 minutes count across restarts and nights.
      const pushedNothing = typeof content === "object" && content !== null && (content as { skipped?: unknown }).skipped === true;
      if (stepId === "push" && !wasSkipped && !pushedNothing && record.pushedAt === undefined) {
        record.pushedAt = deps.now().toISOString();
        save();
      }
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
