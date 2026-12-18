// The legs: each item is a series of short Omega workflow runs with fixed ids, `<item>/verdict`, `<item>/port`,
// `<item>/gate-<n>` and `<item>/merge`. Every step calls the crew through one `Crew` interface, so tests pass fakes.
// Each side effect (commit, push, open pull request, merge, issue edit) is alone in its own step, marked idempotent
// in Omega's tool journal, and looks before it acts, so a step run again after a kill changes nothing twice.
// Product design: section 5 "Legs, resume and the ledger" and the role table.
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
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
import { decide, mergeAllowed } from "./gate.js";
import type { Decision, MergeAnswer, MergeCandidate, Ticks } from "./gate.js";
import { mergeOnce, openDraftPrOnce, pushOnce } from "./gitOps.js";
import type { GitOps } from "./gitOps.js";
import type { Role } from "./ledger.js";
import type { GateResult, NewIssue } from "./sonar.js";
import type { TimeState } from "./timeStates.js";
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
}

export type LegName = "verdict" | "port" | `gate-${number}` | "merge";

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
}

/** Everything the legs do to the world. The program wires the real modules; tests pass fakes. */
export interface Crew {
  /** Push, draft pull request and merge on the copy. Always used through the look-before-act helpers. */
  git: GitOps;
  /** Tirion in ask mode proposes a verdict. */
  proposeVerdict(item: Item, call: TirionCall): Promise<{ verdict: Verdict; reason: string }>;
  /** Tirion in build mode writes the contributor's test in the v13 layout. */
  writeProof(item: Item, call: TirionCall): Promise<{ carried: boolean; kept: number; values: number }>;
  /** The Examiner runs the proof on the untouched pin. */
  baseRun(item: Item): Promise<"pass" | "fail" | "not_run">;
  /** Tirion in build mode ports the change, or repairs it when `notes` carry what SonarQube said. */
  port(item: Item, call: TirionCall, notes: readonly string[]): Promise<void>;
  /** The Examiner's checks on the port. */
  examine(item: Item): Promise<{ green: boolean; fixturesOutsideType: number; sentence: string; check?: string }>;
  /** The Reviewer passes the port or downgrades it to NEEDS_DECISION. */
  review(item: Item): Promise<{ outcome: "pass" | "downgraded"; note: string }>;
  /** The commit on the local branch whose message carries `marker`, or null. */
  findCommit(branch: string, marker: string): Promise<string | null>;
  /** Commits the worktree's changes on the branch and returns the new commit. */
  commit(branch: string, message: string): Promise<string>;
  /** The SonarQube result for this head, or null while CI or the scan has not finished. */
  readGate(headSha: string): Promise<GateReading | null>;
  /** The decision issue's body. */
  readIssue(): Promise<string>;
  editIssue(body: string): Promise<void>;
}

/** Who does each step, and which time state the worker is in while it runs (none: the state does not change). */
export const STEP_INFO: Readonly<Record<string, { role: Role; state?: TimeState; sideEffect?: boolean }>> = {
  propose: { role: "Verdict", state: "tirion" },
  proof: { role: "Proof", state: "tirion" },
  base_run: { role: "Examiner", state: "tests" },
  decide: { role: "Verdict" },
  port: { role: "Porter", state: "tirion" },
  examine: { role: "Examiner", state: "tests" },
  review: { role: "Reviewer", state: "review" },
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
}

export interface GateOutput {
  action: Decision["action"];
  attempt: number;
  sentences: string[];
  /** The head the next gate reads: the repaired commit after a hand-back, else the head that was read. */
  headSha: string;
}

export interface MergeOutput {
  merged: boolean;
  reason: MergeAnswer["reason"] | "already_merged";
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

function workflowFor(leg: LegName): AgentWorkflow {
  const steps = (() => {
    if (leg === "verdict") {
      return [
        step("propose", ITEM),
        step("proof", { ...ITEM, proposed: "{{nodes.propose.content}}" }),
        step("base_run", { ...ITEM, proof: "{{nodes.proof.content}}" }),
        step("decide", { proposed: "{{nodes.propose.content}}", proof: "{{nodes.proof.content}}", base: "{{nodes.base_run.content}}" }),
      ];
    }
    if (leg === "port") {
      return [
        step("port", ITEM),
        step("examine", ITEM),
        step("review", { ...ITEM, examine: "{{nodes.examine.content}}" }),
        step("commit", { ...ITEM, review: "{{nodes.review.content}}" }),
        step("push", { ...ITEM, commit: "{{nodes.commit.content}}" }),
        step("open_pr", { ...ITEM, commit: "{{nodes.commit.content}}", examine: "{{nodes.examine.content}}", review: "{{nodes.review.content}}" }),
      ];
    }
    if (leg === "merge") {
      return [
        step("check", { input: "{{input}}" }),
        step("merge", { input: "{{input}}", answer: "{{nodes.check.content}}" }),
        step("issue_edit", { input: "{{input}}", merge: "{{nodes.merge.content}}" }),
      ];
    }
    return [
      step("gate_decide", { input: "{{input}}" }),
      step("repair", { input: "{{input}}", decision: "{{nodes.gate_decide.content}}" }),
      step("commit", { input: "{{input}}", decision: "{{nodes.gate_decide.content}}" }),
      step("push", { input: "{{input}}", decision: "{{nodes.gate_decide.content}}", commit: "{{nodes.commit.content}}" }),
    ];
  })();
  const last = steps[steps.length - 1]!.id;
  return defineWorkflow({
    id: `fresh-branch-${leg.startsWith("gate-") ? "gate" : leg}`,
    name: `Fresh Branch ${leg} leg`,
    steps: [inputStep(), ...steps.map((s) => s.step), outputStep("final", { inputFrom: `nodes.${last}.content` })],
  }).workflow;
}

const PROVABLE: ReadonlySet<Verdict> = new Set(["ALREADY_FIXED", "VALID_TO_PORT"]);

/** The verdict that stands once the proof and the base run are in. Pure. */
export function settleVerdict(
  proposed: { verdict: Verdict; reason: string },
  proof: { ran: boolean; carried?: boolean },
  base: "pass" | "fail" | "not_run",
): VerdictOutput {
  if (!PROVABLE.has(proposed.verdict)) {
    return { verdict: proposed.verdict, reason: proposed.reason, checked: false, toPort: false, testSaid: null, carried: false };
  }
  const carried = proof.carried === true;
  if (!proof.ran || base === "not_run") {
    return { verdict: null, reason: "No test could run, so the item is not checked.", checked: false, toPort: false, testSaid: null, carried };
  }
  if (base === "pass") {
    return { verdict: "ALREADY_FIXED", reason: proposed.reason, checked: carried, toPort: false, testSaid: "passes", carried };
  }
  return { verdict: "VALID_TO_PORT", reason: proposed.reason, checked: carried, toPort: true, testSaid: "fails", carried };
}

interface ToolSpec {
  name: string;
  run: (args: Args) => Promise<unknown> | unknown;
}

function toolsFor(leg: LegName, id: string, crew: Crew, call: (step: string) => TirionCall): ToolSpec[] {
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
        name: "decide",
        run: (a) =>
          settleVerdict(
            a.proposed as { verdict: Verdict; reason: string },
            a.proof as { ran: boolean; carried?: boolean },
            (a.base as { result: "pass" | "fail" | "not_run" }).result,
          ),
      },
    ];
  }
  if (leg === "port") {
    type Review = { outcome: "pass" | "downgraded" | "blocked"; note: string };
    return [
      { name: "port", run: async (a) => (await crew.port(item(a), call("port"), []), { done: true }) },
      { name: "examine", run: (a) => crew.examine(item(a)) },
      {
        name: "review",
        run: async (a): Promise<Review> => {
          const examine = a.examine as { green: boolean; sentence: string };
          if (!examine.green) return { outcome: "blocked", note: examine.sentence };
          return crew.review(item(a));
        },
      },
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
  if (leg === "merge") {
    return [
      {
        name: "check",
        run: (a) => {
          const input = a.input as MergeLegInput;
          return mergeAllowed(input.candidate, input.ticks, input.cap, input.mergedSoFar);
        },
      },
      {
        name: "merge",
        run: async (a): Promise<MergeOutput> => {
          const input = a.input as MergeLegInput;
          const answer = a.answer as MergeAnswer;
          if (!answer.allowed) return { merged: false, reason: answer.reason, sentence: answer.sentence };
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
        await crew.port((a.input as GateLegInput).item, call("repair"), notes(decision));
        return { done: true };
      },
    },
    {
      name: "commit",
      run: async (a) => {
        const input = a.input as GateLegInput;
        if ((a.decision as GateDecision).action !== "handback") return { skipped: true, sha: null };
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
        return { action: decision.action, attempt: input.attempt, sentences: notes(decision), headSha: sha ?? input.headSha };
      },
    },
  ];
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
  const tools = new ToolRegistry();
  for (const spec of toolsFor(leg, id, deps.crew, call)) {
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
    journal: { store: journalStore(deps.store.journalPath), runId: id },
    onEvent,
  });
  const workflow = workflowFor(leg);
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
