// The worker loop: one night of legs. Ticked merges first, then items oldest first. One Tirion job runs at a time,
// because legs run one after another; while a port waits on CI or SonarQube the next item's verdict runs, and gate
// results are polled once a minute through the injected clock. Every event and state change is a ledger line.
// On start the queue is rebuilt from the checkpoint store, and unfinished legs continue from their last saved step.
// A failure of one item never ends the night: the leg is tried again (at most twice, counted in the checkpoint
// store), then the item is parked. A Claude window limit is waited out; a Tirion attempt that ended with nothing is
// run again in a new session. A network failure (`isTransient`) is no fault of the item: the worker waits, 30 s
// doubling to 5 min, and tries the same step again, with one `network.wait` line per outage; an outage longer than
// 45 minutes stops new work for the night. Only a whole-night cause (`NightStopped`) leaves `runNight` as an error.
// Product design: section 5 "Legs, resume and the ledger" and section 6 "Order".
import type { CheckpointStore, LegRecord } from "./checkpoints.js";
import { NightEnded, NightStopped, ParkItem, ReviewerStopped, TirionStopped, firstSentence, isTransient } from "./failures.js";
import { MAX_ATTEMPTS, failedScanData } from "./gate.js";
import type { MergeCandidate, Ticks } from "./gate.js";
import { appendLine, loudDefault, readLedger, toIstIso } from "./ledger.js";
import type { EventKind, LedgerStore, Role } from "./ledger.js";
import { DISAGREE_SENTENCE, LegStopped, NOT_CHECKED, STEP_INFO, isMergeLeg, legId, mergeLeg, runLeg } from "./legs.js";
import { LONG_OUTAGE_MS, nextNetworkWait, outageMinutes, waitSentence } from "./network.js";
import type { ExamCheck } from "./examiner.js";
import { formatLogLine } from "./runLog.js";
import type { CompareOutput, Crew, GateLegInput, GateOutput, Item, LegName, MergeLegInput, MergeOutput, PortOutput, VerdictOutput } from "./legs.js";
import type { TimeState } from "./timeStates.js";
import type { OwnerAnswer } from "./decisions.js";
import { withoutStop } from "./lineText.js";

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

/** A port from an earlier run that the owner's ticks may let merge. */
export interface MergeTick {
  item: Item;
  prNumber: number;
  headSha: string;
  candidate: MergeCandidate;
  /** When the owner ticked, as HH:MM, for the ledger sentence. */
  tickTime: string;
}

export interface NightDeps {
  crew: Crew;
  store: CheckpointStore;
  ledger: LedgerStore;
  clock: Clock;
  /** Where a log-only line goes (a gate read that failed, a leg tried again). Default: nowhere. */
  log?: (line: string) => void;
  /**
   * For the one-run box: the merge candidate for a port this run made, or null when its pull request is not open.
   * Without it the box merges nothing.
   */
  ownMergeTick?: (item: Item) => Promise<MergeTick | null>;
  /**
   * Reads what GitHub says about the copy pull requests and records what changed outside Fresh Branch. Called once,
   * after step 0 has settled the merge attempts an earlier night left and the ticked merges have run, so a merge this
   * program made is recorded before GitHub is asked.
   */
  readCopyPrs?: () => Promise<void>;
}

export interface NightOptions {
  /** The queue as Intake handed it on. The worker runs it oldest first. */
  items: readonly Item[];
  merges?: readonly MergeTick[];
  ticks?: Ticks;
  mergeCap?: number;
  /** Pull requests to port although the verdict or the sweep said not to, as the owner ticked. */
  portAnyway?: readonly number[];
  /** Pull requests whose "Try N again" box the owner ticked: one no leg is run for is reported as such. */
  retries?: readonly number[];
  /** The owner's answers those ticks carry: who ticked, when, where, and the question answered. */
  answers?: readonly OwnerAnswer[];
  endAt: Date;
  /** No new port starts this many minutes before `endAt`, and no gate repair either. */
  stopNewPortsMin: number;
  /** No new verdict leg starts this many minutes before `endAt`. Default 5. */
  stopNewVerdictsMin?: number;
  /** How often gate results are read. Default once a minute. */
  pollMs?: number;
}

export type ItemPhase =
  | { kind: "verdict" }
  | { kind: "port" }
  | {
      kind: "wait";
      attempt: number;
      branch: string;
      headSha: string;
      prNumber: number;
      nextPoll: number;
      pushedAt?: number;
      /** The leg whose push made this head: its record keeps the time spent waiting for the gate. */
      pushedBy: string;
      /** The time already spent waiting for this head's gate on earlier nights and runs, in milliseconds. */
      waitedMs: number;
    }
  | { kind: "done"; why: "verdict" | "not_ready" | "passed" | "parked" };

export interface NightSummary {
  /** Legs this call ran or continued, in order. */
  legsRun: string[];
  /** Legs that were continued from a saved checkpoint. */
  resumed: string[];
  merged: number;
  /** Items with a verdict or a port still to run of which no leg ran this night. */
  notReached: string[];
  phases: Record<string, ItemPhase["kind"] | `done:${string}`>;
  /** Legs this call parked. */
  parked: string[];
}

const MINUTE = 60_000;
/** A leg that fails for the item's own reason is tried again at most this often, across restarts. */
export const MAX_ITEM_RETRIES = 2;
/** Tirion attempts on one step that may end with nothing before the item is parked. */
export const MAX_WASTED = 3;
/** How long to wait for the Claude window when Tirion gave no reset time. */
export const WINDOW_WAIT_MS = 15 * MINUTE;
/** How long the next merge waits for SonarQube's analysis of the base branch at the new head, read once a minute. */
export const BASE_ANALYSIS_WAIT_MS = 15 * MINUTE;
/**
 * How long the worker waits for SonarQube to give a passed or failed gate on a pushed head before the item is parked.
 * Only time while a night was running counts, from the first poll of that head, added up across restarts and nights in
 * the record of the leg that pushed.
 */
export const GATE_WAIT_LIMIT_MS = 90 * MINUTE;
/** The Reviewer runs that may fail (error, time-out, usage limit) before the item is parked. */
export const MAX_REVIEWER_FAILURES = 3;
/** The Reviewer runs that may end well with no answer line before the item is parked: one try, and one more. */
export const MAX_REVIEWER_NO_ANSWER = 2;
/** No new verdict leg starts this many minutes before the end of the night. */
export const STOP_VERDICTS_MIN = 5;

/** Oldest first; the pull request number breaks a tie. */
export function oldestFirst(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.pr - b.pr);
}

/**
 * Where an item stands, from the checkpoint store alone. A leg that is still "running" counts as not finished.
 * `forcePort` names the pull requests the owner asked to have ported despite the verdict.
 *
 * The port, gate and merge legs are read first: an item with a port leg is followed whatever its verdict, so a port the
 * owner forced on an earlier night is still waited for and gated. The verdict decides only whether a port starts: it
 * starts when the verdict says to port, when the owner ticked port-anyway tonight, or when an earlier round of the item
 * had a port that a "Try N again" tick cleared.
 */
export function phaseFromStore(store: CheckpointStore, item: Item, now: number, pollMs: number, forcePort: ReadonlySet<number> = new Set()): ItemPhase {
  const finished = (leg: LegName): LegRecord | null => {
    const record = store.load(legId(item.id, leg));
    return record?.status === "finished" ? record : null;
  };
  const parked = (leg: LegName): boolean => store.load(legId(item.id, leg))?.status === "parked";
  const PARKED: ItemPhase = { kind: "done", why: "parked" };
  const portRecord = store.load(legId(item.id, "port"));
  if (!portRecord) {
    if (parked("verdict")) return PARKED;
    const verdict = finished("verdict");
    if (!verdict) return { kind: "verdict" };
    const portedBefore = (verdict.round ?? 1) > 1;
    if (!(verdict.output as VerdictOutput).toPort && !forcePort.has(item.pr) && !portedBefore) return { kind: "done", why: "verdict" };
    return { kind: "port" };
  }
  if (portRecord.status === "parked") return PARKED;
  if (portRecord.status !== "finished") return { kind: "port" };
  const port = portRecord;
  const out = port.output as PortOutput;
  if (out.parkReason !== undefined) return PARKED;
  if (!out.ready || out.headSha === null || out.prNumber === null) return { kind: "done", why: "not_ready" };
  let headSha = out.headSha;
  // When the head being waited for was pushed: the port leg's push, then each repair's. A record from before the push was kept says when it ended.
  const pushTime = (record: LegRecord): number => Date.parse(record.pushedAt ?? record.updatedAt);
  let pushedBy: LegRecord = port;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (parked(`gate-${attempt}`)) return PARKED;
    const gate = finished(`gate-${attempt}`);
    if (!gate) {
      const pushedAt = pushTime(pushedBy);
      return { kind: "wait", attempt, branch: out.branch, headSha, prNumber: out.prNumber, nextPoll: now + pollMs, ...(Number.isNaN(pushedAt) ? {} : { pushedAt }), pushedBy: pushedBy.legId, waitedMs: pushedBy.gateWaitMs ?? 0 };
    }
    const result = gate.output as GateOutput;
    if (result.action === "pass") return { kind: "done", why: "passed" };
    if (result.action === "park") return { kind: "done", why: "parked" };
    headSha = result.headSha;
    pushedBy = gate;
  }
  return { kind: "done", why: "parked" };
}

/** How the loud rule names a verdict line that carries no verdict. */
const NOT_CHECKED_KEY = "not checked";
/** How the loud rule names a verdict line whose verdict could not be read. */
const NOT_JUDGED_KEY = "not judged";

/**
 * The line for an item no test could check, such as `7155: not checked. No test could run. Tirion's reading: VALID_TO_PORT, <reason>.`
 * When the tests started and showed nothing (they ran out of time, or none ran to a result), that reason stands in for
 * "No test could run."
 */
export function notCheckedSentence(item: Pick<Item, "pr">, v: Pick<VerdictOutput, "reading"> & { reason?: string }): string {
  const reason = v.reading ? withoutStop(v.reading.reason.trim()) : "";
  const reading = v.reading ? ` Tirion's reading: ${v.reading.verdict}${reason === "" ? "" : `, ${reason}`}.` : "";
  const why = v.reason === undefined || v.reason.trim() === "" || v.reason === NOT_CHECKED ? "No test could run." : `${withoutStop(v.reason.trim())}.`;
  return `${item.pr}: not checked. ${why}${reading}`;
}

/** The item's round: 1, and one more for each "Port N again" tick. It is kept on the verdict leg's record. */
export function itemRound(store: Pick<CheckpointStore, "load">, item: Item): number {
  return store.load(legId(item.id, "verdict"))?.round ?? 1;
}

/** The item's merge attempts in order: `merge`, `merge-2`, ... up to the first that is not in the store. */
export function mergeAttempts(store: Pick<CheckpointStore, "load">, item: Pick<Item, "id">): LegRecord[] {
  const out: LegRecord[] = [];
  for (let n = 1; ; n += 1) {
    const record = store.load(legId(item.id, mergeLeg(n)));
    if (!record) return out;
    out.push(record);
  }
}

/** True when one of the item's merge attempts merged its port. */
export function itemMerged(store: Pick<CheckpointStore, "load">, item: string): boolean {
  return mergeAttempts(store, { id: item }).some((r) => r.status === "finished" && (r.output as MergeOutput | null)?.merged === true);
}

const NO_PROOF_VERDICTS: ReadonlySet<string> = new Set(["NEEDS_DECISION", "OBSOLETE_IN_V13"]);

/** How a merge attempt an earlier night left unfinished is closed. */
export const NIGHT_ENDED_MERGE = "not merged: the night ended";

/**
 * Merges made tonight, read from the store: finished merge attempts that merged and that tonight's ledger names.
 * A restart counts them before any new merge, so it cannot merge past the cap.
 */
export function mergesTonight(store: Pick<CheckpointStore, "list">, legsTonight: ReadonlySet<string>): number {
  return store.list().filter((r) => isMergeLeg(r.leg) && legsTonight.has(r.legId) && r.status === "finished" && (r.output as MergeOutput | null)?.merged === true).length;
}

function hms(date: Date, withSeconds: boolean): string {
  return toIstIso(date).slice(11, withSeconds ? 19 : 16);
}

/** Runs the night until the queue is done or `endAt` passes. A leg that stops throws, as a killed worker would. */
export async function runNight(deps: NightDeps, opts: NightOptions): Promise<NightSummary> {
  const { crew, store, ledger, clock } = deps;
  const pollMs = opts.pollMs ?? MINUTE;
  const endAt = opts.endAt.getTime();
  const stopPortsAt = endAt - opts.stopNewPortsMin * MINUTE;
  const stopVerdictsAt = endAt - (opts.stopNewVerdictsMin ?? STOP_VERDICTS_MIN) * MINUTE;
  const items = oldestFirst(opts.items);
  /** Per item and head: the time up to which its gate wait has been added to the record. */
  const gateWaitFrom = new Map<string, number>();
  const summary: NightSummary = { legsRun: [], resumed: [], merged: 0, notReached: [], phases: {}, parked: [] };

  // What earlier lines already said, so a restart neither repeats a run superstep nor re-marks a first verdict as loud.
  const earlier = readLedger(ledger.read());
  let runSuperstep = Math.max(0, ...earlier.filter((l) => l.leg === "run").map((l) => l.superstep));
  const verdictsSeen = new Set(earlier.filter((l) => l.kind === "verdict").map((l) => (l.data.verdict === null ? NOT_CHECKED_KEY : String(l.data.verdict))));
  let passesSeen = earlier.filter((l) => l.kind === "base.run" && l.data.test_said === "passes").length;
  let failsSeen = earlier.filter((l) => l.kind === "base.run" && l.data.test_said === "fails").length;
  let state: TimeState | null = null;
  const tickTimes = new Map((opts.merges ?? []).map((tick) => [tick.item.id, tick.tickTime]));
  const forcePort: ReadonlySet<number> = new Set(opts.portAnyway ?? []);
  /** Ports this night made, which the one-run box may merge. A port an earlier night made is not one of them. */
  const ownPorts = new Set(earlier.filter((l) => l.kind === "port.ready" && l.item !== null).map((l) => l.item as string));
  /** Legs this night's ledger named when the run started. Step 0 closes the merge attempts that are not among them. */
  const legsTonight = new Set(earlier.map((l) => l.leg));
  /** Legs this night's ledger names now: a merge attempt among them was made for tonight, by this run or before a restart. */
  const tonightLegs = (): Set<string> => new Set(readLedger(ledger.read()).map((l) => l.leg));
  /** Every merge recorded tonight in the store, read afresh at each merge decision. */
  const mergesNow = (): number => mergesTonight(store, tonightLegs());

  const write = (line: {
    kind: EventKind;
    role: Role;
    item: Item | null;
    leg?: string;
    superstep?: number;
    sentence: string;
    data?: Record<string, unknown>;
    loud?: boolean;
  }): void => {
    const leg = line.leg ?? "run";
    const superstep = line.superstep ?? (runSuperstep += 1);
    appendLine(ledger, {
      t: toIstIso(clock.now()),
      leg,
      superstep,
      kind: line.kind,
      role: line.role,
      item: line.item?.id ?? null,
      sentence: line.sentence,
      loud: line.loud ?? loudDefault(line.kind),
      data: line.data ?? {},
    });
    if (line.kind === "port.ready" && line.item) ownPorts.add(line.item.id);
  };
  const setState = (next: TimeState, item: Item | null, leg?: string, superstep?: number): void => {
    if (state === next) return;
    state = next;
    write({ kind: "state", role: "Clerk", item, leg, superstep, sentence: `Time state: ${next}.`, data: { state: next } });
  };

  const stepEvents = (item: Item, leg: string, step: string, superstep: number, output: unknown): void => {
    const at = { item, leg, superstep };
    if (step === "decide") {
      const v = output as VerdictOutput;
      const said = v.verdict ?? (v.judged === false ? NOT_JUDGED_KEY : NOT_CHECKED_KEY);
      const loud = loudDefault("verdict", { verdict: said, verdictsSeen: [...verdictsSeen] });
      verdictsSeen.add(said);
      if (v.verdict === null && v.judged === false) {
        const sentence = `${item.pr}: not judged. ${v.reason}`;
        log("Verdict", item, sentence);
        write({ ...at, kind: "verdict", role: "Verdict", sentence, data: { verdict: null, checked: false, judged: false }, loud });
        return;
      }
      if (v.verdict === null) {
        const sentence = notCheckedSentence(item, v);
        log("Verdict", item, sentence);
        const reading = v.reading ? { proposed: v.reading.verdict, reason: v.reading.reason } : {};
        write({ ...at, kind: "verdict", role: "Verdict", sentence, data: { verdict: null, checked: false, not_checked: v.reason, ...reading }, loud });
        return;
      }
      const differs = v.reading !== undefined && v.reading.verdict !== v.verdict ? { proposed: v.reading.verdict } : {};
      const rewritten = v.rewritten ? { rewritten: true } : {};
      write({ ...at, kind: "verdict", role: "Verdict", sentence: `${item.pr}: ${v.verdict}. ${v.reason}`, data: { verdict: v.verdict, checked: v.checked, ...differs, ...rewritten }, loud });
    } else if (step === "compare") {
      const compare = output as CompareOutput;
      if (!compare.disagree) return;
      write({ ...at, kind: "proof.disagree", role: "Verdict", sentence: `${item.pr}: ${DISAGREE_SENTENCE}.`, data: { test_said: "passes", proposed: "VALID_TO_PORT", reason: compare.reason } });
    } else if (step === "port" || step === "port_again") {
      // A Porter that found the proof wrong says why; the proof is written again once, so the ledger keeps each sentence.
      const said = (output as { said?: { kind: string; sentence?: string } } | null)?.said;
      if (said?.kind !== "proof_wrong") return;
      const reason = said.sentence ?? "";
      write({ ...at, kind: "proof.rejected", role: "Porter", sentence: `${item.pr}: the Porter found the proof wrong. ${reason}`, data: { reason, attempt: step === "port" ? 1 : 2 } });
    } else if (step === "base_run" || step === "reproduce_run") {
      const result = (output as { result: string }).result;
      if (result !== "pass" && result !== "fail") return;
      const testSaid = result === "pass" ? "passes" : "fails";
      const loud = loudDefault("base.run", { result, passesSeen, failsSeen });
      if (result === "pass") passesSeen += 1;
      else failsSeen += 1;
      const whose = step === "base_run" ? "the contributor's test" : "the rewritten test";
      const rewritten = step === "reproduce_run" ? { rewritten: true } : {};
      write({ ...at, kind: "base.run", role: "Examiner", sentence: `${item.pr}: ${whose} ${testSaid} on v13 untouched.`, data: { test_said: testSaid, ...rewritten }, loud });
    } else if (step === "open_pr") {
      const port = output as PortOutput;
      if (port.alreadyFixed === true) {
        write({ ...at, kind: "port.already_fixed", role: "Examiner", sentence: `${item.pr}: ALREADY_FIXED. ${port.reason}`, data: { verdict: "ALREADY_FIXED", test_said: "passes", rewritten: true } });
      } else if (port.decision !== undefined) {
        write({ ...at, kind: "port.needs_decision", role: "Porter", sentence: `${item.pr}: ${port.decision}`, data: { verdict: "NEEDS_DECISION", reason: port.decision } });
      } else if (port.ready) {
        const closed = port.closedPr === undefined ? "" : ` #${port.closedPr} was closed, so it was not reused.`;
        write({ ...at, kind: "port.ready", role: "Gate", sentence: `${item.pr}: pushed ${port.branch}, opened #${port.prNumber} as a draft.${closed}`, data: { pr_number: port.prNumber, head_sha: port.headSha, ...(port.closedPr === undefined ? {} : { closed_pr: port.closedPr }) } });
      } else if (port.stuck === true) {
        // The Porter stopped, not the Examiner: its sentence is the line, and the park line follows.
        write({ ...at, kind: "port.stuck", role: "Porter", sentence: `${item.pr}: ${port.reason}`, data: { reason: port.reason, step: port.parkStep ?? null } });
      } else if (!port.checksGreen) {
        const check = port.blockedCheck ?? null;
        const by = check ? `the Examiner's ${check} check` : "the Examiner";
        write({ ...at, kind: "examiner.blocked", role: "Examiner", sentence: `${item.pr}: blocked by ${by}. ${port.reason}`, data: { check, reason: port.reason, render_outside: port.fixturesOutsideType } });
      } else if (port.downgraded) {
        write({ ...at, kind: "reviewer.downgraded", role: "Reviewer", sentence: `${item.pr}: downgraded to NEEDS_DECISION. "${port.reason}"`, data: { reviewer_note: port.reason } });
      }
      // A Reviewer who still asks for a change parks the item: its park line says so.
    } else if (step === "examine" || step === "re_examine" || step === "review_examine" || step === "late_examine") {
      for (const c of (output as { checks?: ExamCheck[] }).checks ?? []) {
        write({ ...at, kind: "examiner.check", role: "Examiner", sentence: `${item.pr}: ${c.sentence} It took ${c.seconds} seconds.`, data: { ...c.data, check: c.check, result: c.result, seconds: c.seconds } });
      }
    } else if (step === "re_review") {
      // The Reviewer's small points: written once, from the review that stands, and they never send the port back.
      const notes = (output as { notes?: string[] } | null)?.notes ?? [];
      if (notes.length > 0) write({ ...at, kind: "reviewer.notes", role: "Reviewer", sentence: `${item.pr}: the Reviewer made ${notes.length === 1 ? "1 note" : `${notes.length} notes`}: ${notes.join(" ")}`, data: { notes } });
    } else if (step === "send_back" || step === "review_send_back" || step === "late_send_back") {
      const sent = output as { sent: boolean; note: string; by?: "examiner" | "reviewer" };
      if (!sent.sent) return;
      if (sent.by === "examiner") {
        write({ ...at, kind: "examiner.sent_back", role: "Examiner", sentence: `${item.pr}: sent back to the Porter once. ${sent.note}`, data: { reason: sent.note } });
        return;
      }
      write({ ...at, kind: "reviewer.sent_back", role: "Reviewer", sentence: `${item.pr}: sent back once. "${sent.note}"`, data: { reviewer_note: sent.note } });
    } else if (step === "issue_edit") {
      const merge = output as MergeOutput;
      if (merge.reason === "conflict") {
        write({ ...at, kind: "merge.conflict", role: "Gate", sentence: `${item.pr}: not merged. ${merge.sentence} Port it again from the report.`, data: { pr: item.pr } });
        return;
      }
      if (merge.reason === "proof_failed" || merge.reason === "proof_timed_out" || merge.reason === "proof_not_run") {
        log("Examiner", item, `${item.pr}: not merged. ${merge.sentence}`);
        return;
      }
      if (merge.reason === "head_changed") {
        log("Gate", item, `${item.pr}: not merged. ${merge.sentence}`);
        return;
      }
      if (!merge.merged) return;
      const input = store.load(leg)?.input as MergeLegInput;
      // What covered it is in the leg's input ticks: a tick naming the pull request comes before the one-run box.
      const by = input.ticks.prs.includes(item.pr) ? "it" : "the one-run box";
      // A leg an earlier night started keeps that night's tick time in its input.
      const tickTime = tickTimes.get(item.id) ?? input.tickTime ?? "";
      write({ ...at, kind: "merged", role: "Gate", sentence: `${item.pr} merged here. You ticked ${by} at ${tickTime}.`, data: { tick_time: tickTime } });
    } else if (step === "push" && leg.includes("/gate-")) {
      const gate = output as GateOutput;
      // The leg's input holds the reading it decided on: a failed try says what failed, whether it was handed back or parked.
      const reading = (store.load(leg)?.input as Partial<GateLegInput> | undefined)?.reading;
      const failed = reading ? failedScanData(reading.gate, reading.issues) : {};
      if (gate.action === "pass") {
        write({ ...at, kind: "gate.passed", role: "Gate", sentence: `${item.pr}: SonarQube passed it on try ${gate.attempt}.`, data: { gate_tries: gate.attempt, head_sha: gate.headSha }, loud: loudDefault("gate.passed", { try: gate.attempt }) });
      } else if (gate.action === "handback") {
        write({ ...at, kind: "gate.failed", role: "Gate", sentence: `${item.pr}: ${gate.sentences[0] ?? "SonarQube failed it."}`, data: { gate_try: gate.attempt, sentences: gate.sentences, head_sha: gate.headSha, ...failed } });
      } else {
        if (gate.downgraded) {
          write({ ...at, kind: "reviewer.downgraded", role: "Reviewer", sentence: `${item.pr}: downgraded to NEEDS_DECISION. "${gate.reviewerNote ?? ""}"`, data: { reviewer_note: gate.reviewerNote ?? "" } });
        }
        write({ ...at, kind: "gate.parked", role: "Gate", sentence: gate.attempt >= MAX_ATTEMPTS ? `${item.pr}: parked after ${MAX_ATTEMPTS} tries.` : `${item.pr}: parked. ${gate.sentences.join(" ")}`, data: { gate_try: gate.attempt, head_sha: gate.headSha, ...failed } });
      }
    }
  };

  /** Items whose leg was left where it is because of the night's end: nothing more of theirs starts tonight. */
  const deferred = new Set<string>();
  /** No step starts at or after the end, and no gate repair in the last stretch before it. */
  const mayStartStep = (step: string): boolean => {
    const now = clock.now().getTime();
    return now < endAt && !(step === "repair" && now >= stopPortsAt);
  };
  const stepStartedAt = new Map<string, number>();
  // A leg run again after a failure repeats its step supersteps; its state lines take a run superstep instead, so
  // the reader does not drop them as repeats and the time accounting stays right.
  const retried = new Set<string>();
  const leg = async (item: Item, name: LegName, input: Record<string, unknown>): Promise<unknown> => {
    const id = legId(item.id, name);
    const run = await runLeg({ crew, store, now: () => clock.now(), mayStart: mayStartStep, hooks: {
      stepStarted(step, superstep) {
        stepStartedAt.set(id, clock.now().getTime());
        const info = STEP_INFO[step]!;
        if (info.state) {
          if (retried.has(id)) setState(info.state, item);
          else setState(info.state, item, id, superstep);
        }
        write({ kind: "bar", role: info.role, item, leg: id, superstep, sentence: `${info.role} started ${step}.`, data: { action: "start", step } });
      },
      stepFinished(step, superstep, output, { skipped }) {
        const info = STEP_INFO[step]!;
        // A skipped step never started, so it has no bar to stop; what it reports still goes to the ledger.
        if (!skipped) write({ kind: "bar", role: info.role, item, leg: id, superstep, sentence: `${info.role} finished ${step}.`, data: { action: "stop", step } });
        stepEvents(item, id, step, superstep, output);
      },
    } }, item, name, input);
    if (!run.alreadyFinished) summary.legsRun.push(id);
    if (run.resumed) summary.resumed.push(id);
    return run.output;
  };

  const log = (role: Role, item: Item | null, sentence: string): void => {
    deps.log?.(formatLogLine({ t: toIstIso(clock.now()), leg: "run", superstep: 0, kind: "state", role, item: item?.id ?? null, sentence, loud: false, data: {} }));
  };
  const roleOf = (step: string | null): Role => (step ? STEP_INFO[step]?.role : undefined) ?? "Gate";

  /** Parks a leg: it is not run again this night, and the item waits for a person. */
  const park = (record: LegRecord, item: Item, step: string | null, reason: string): void => {
    record.status = "parked";
    record.parked = { step, reason };
    record.inflightStep = null;
    record.updatedAt = clock.now().toISOString();
    store.save(record);
    summary.parked.push(record.legId);
    const where = step ? `${record.leg} (${step})` : record.leg;
    write({ kind: "item.parked", role: "Gate", item, leg: record.legId, sentence: `${item.pr}: parked at ${where}. ${reason}`, data: { leg_id: record.legId, step, reason } });
  };

  /** The network outage the worker is waiting through, if any. One outage is one `network.wait` line. */
  let outage: { startedAt: number; waitedUntil: number; wait: number | null; item: Item | null; step: string | null; stateBefore: TimeState | null } | null = null;
  /** Set when one outage passed 45 minutes: no new work starts for the rest of the night. */
  let stopNewWork = false;

  /** The outage, if any, has ended: its one ledger line is written with the minutes it was waited through. */
  const outageOver = (): void => {
    if (!outage) return;
    const ended = outage;
    outage = null;
    const minutes = outageMinutes(ended.startedAt, ended.waitedUntil);
    const outOfTime = ended.waitedUntil >= endAt;
    const what = ended.step ?? "the step";
    const forItem = ended.item ? ` for ${ended.item.pr}` : "";
    const sentence = outOfTime ? `Network: waited ${minutes} min, until the end of the night, to run ${what}${forItem} again.` : `Network: waited ${minutes} min, then ${what} ran again${forItem}.`;
    write({ kind: "network.wait", role: roleOf(ended.step), item: ended.item, sentence, data: { network_wait_min: minutes, step: ended.step, stopped_new_work: stopNewWork } });
    if (state === "waiting" && ended.stateBefore !== null && ended.stateBefore !== "waiting") setState(ended.stateBefore, ended.item);
  };

  /**
   * Waits once through a network failure, in the `waiting` time state. The first failure of an outage waits 30 s, and
   * each wait after doubles, to at most 5 min. False when the night's end time came first.
   */
  const networkWait = async (item: Item | null, step: string | null, error: unknown): Promise<boolean> => {
    const now = clock.now().getTime();
    outage ??= { startedAt: now, waitedUntil: now, wait: null, item, step, stateBefore: state };
    outage.wait = nextNetworkWait(outage.wait);
    log(roleOf(step), item, waitSentence(`${item ? `${item.pr}: ` : ""}${step ?? "The step"}`, outage.wait, error));
    setState("waiting", item);
    const until = Math.min(now + outage.wait, endAt);
    if (until > now) await clock.sleep(until - now);
    outage.waitedUntil = clock.now().getTime();
    if (!stopNewWork && outage.waitedUntil - outage.startedAt > LONG_OUTAGE_MS) {
      stopNewWork = true;
      log(roleOf(step), item, `The network has been out for more than ${LONG_OUTAGE_MS / MINUTE} minutes, so no new work starts tonight.`);
    }
    if (outage.waitedUntil >= endAt) {
      outageOver();
      return false;
    }
    return true;
  };

  /** Runs a read again through network failures. `ok: false` when the night ended first; other failures are thrown. */
  const throughNetwork = async <T>(item: Item | null, step: string, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    for (;;) {
      try {
        const value = await fn();
        outageOver();
        return { ok: true, value };
      } catch (error) {
        if (error instanceof NightStopped || !isTransient(error)) {
          outageOver();
          throw error;
        }
        if (!(await networkWait(item, step, error))) return { ok: false };
      }
    }
  };

  type Outcome = { kind: "done"; output: unknown } | { kind: "parked" } | { kind: "out_of_time" };

  /**
   * Runs a leg until it finishes, is parked, or the night ends during a window wait. An item failure runs the leg
   * again from its last saved step at most twice; a window limit waits for the reset; a Tirion attempt that ended
   * with nothing runs the step again in a new session. A network failure waits and runs the same step again, without
   * counting toward the item's tries. A whole-night cause is thrown on.
   */
  const runLegGuarded = async (item: Item, name: LegName, input: Record<string, unknown>): Promise<Outcome> => {
    const id = legId(item.id, name);
    for (;;) {
      let error: unknown;
      try {
        const output = await leg(item, name, input);
        outageOver();
        return { kind: "done", output };
      } catch (caught) {
        error = caught;
      }
      const failure = error instanceof LegStopped ? (error.failure ?? error) : error;
      if (failure instanceof NightStopped) throw error;
      if (failure instanceof NightEnded) {
        // The leg stays "running" where it is, and the next night resumes it. Nothing is counted against the item.
        outageOver();
        const at = error instanceof LegStopped ? error.step : (store.load(id)?.inflightStep ?? null);
        if (failure.stoppedTirion) {
          write({ kind: "tirion.stopped", role: roleOf(at), item, leg: id, sentence: `${item.pr}: Tirion was still working at ${at ?? "the step"} at the end of the night, so it was stopped and ${id} is left to resume next night.`, data: { leg_id: id, step: at } });
        } else if (at === "repair" && clock.now().getTime() < endAt) {
          // The repair rule refused it, not the end: the next night resumes the leg at its repair.
          const minutes = opts.stopNewPortsMin;
          write({ kind: "leg.left", role: roleOf(at), item, leg: id, sentence: `${item.pr}: No repair starts in the last ${minutes} minutes, so ${id} is left to resume next night.`, data: { leg_id: id, step: at, reason: "last_stretch", minutes, next: "resume" } });
        } else if (isMergeLeg(name) && at !== "issue_edit") {
          // Step 0 of the next night closes a merge attempt that did not reach its merge step; that night's ticks decide again.
          const step = at ?? "the next step";
          write({ kind: "leg.left", role: roleOf(at), item, leg: id, sentence: `${item.pr}: the night ended before ${step}, so ${id} is re-checked next night against that night's ticks.`, data: { leg_id: id, step: at, next: "recheck" } });
        } else {
          const step = at ?? "the next step";
          write({ kind: "leg.left", role: roleOf(at), item, leg: id, sentence: `${item.pr}: the night ended before ${step}, so ${id} is left to resume next night.`, data: { leg_id: id, step: at, next: "resume" } });
        }
        return { kind: "out_of_time" };
      }
      retried.add(id);
      if (isTransient(failure)) {
        const at = error instanceof LegStopped ? error.step : (store.load(id)?.inflightStep ?? null);
        if (!(await networkWait(item, at, failure))) return { kind: "out_of_time" };
        continue;
      }
      outageOver();
      const record = store.load(id);
      if (!record) throw error;
      const step = error instanceof LegStopped ? error.step : record.inflightStep;
      const now = clock.now().getTime();

      if (failure instanceof ParkItem) {
        park(record, item, step, failure.message);
        return { kind: "parked" };
      }

      if (failure instanceof ReviewerStopped) {
        const tries = { failed: 0, noAnswer: 0, ...(record.reviewer ?? {}) };
        if (failure.kind === "no_answer") tries.noAnswer += 1;
        else tries.failed += 1;
        record.reviewer = tries;
        store.save(record);
        const spent = failure.kind === "no_answer" ? tries.noAnswer >= MAX_REVIEWER_NO_ANSWER : tries.failed >= MAX_REVIEWER_FAILURES;
        if (spent) {
          park(record, item, step, `The Reviewer could not run: ${withoutStop(failure.message)}.`);
          return { kind: "parked" };
        }
        if (failure.kind === "no_answer") {
          log("Reviewer", item, `${item.pr}: the Reviewer gave no PASS, FIX or DECISION line, so it runs once more.`);
          continue;
        }
        // A Reviewer that could not run waits as long as Tirion's window limit does.
        const resetAt = failure.resetAt !== null && failure.resetAt > now ? failure.resetAt : now + WINDOW_WAIT_MS;
        const until = Math.min(resetAt, endAt);
        const minutes = Math.round((until - now) / MINUTE);
        if (failure.kind === "window_limit") {
          const resetHm = hms(new Date(resetAt), false);
          write({ kind: "window.wait", role: "Reviewer", item, sentence: `Claude window: waited ${minutes} min, until ${resetHm}, then ${step ?? "the step"} ran again for ${item.pr}.`, data: { window_wait_min: minutes, reset_hm: resetHm, leg_id: id, step } });
          setState("window", item);
        } else {
          log("Reviewer", item, `${item.pr}: the Reviewer could not run (${withoutStop(failure.message)}), so it runs again in ${minutes} min.`);
          setState("waiting", item);
        }
        if (until > now) await clock.sleep(until - now);
        if (clock.now().getTime() >= endAt) return { kind: "out_of_time" };
        continue;
      }

      if (failure instanceof TirionStopped && failure.classification === "window_limit") {
        const resetAt = failure.resetAt !== null && failure.resetAt > now ? failure.resetAt : now + WINDOW_WAIT_MS;
        const until = Math.min(resetAt, endAt);
        const minutes = Math.round((until - now) / MINUTE);
        const resetHm = hms(new Date(resetAt), false);
        write({ kind: "window.wait", role: roleOf(step), item, sentence: `Claude window: waited ${minutes} min, until ${resetHm}, then ${step ?? "the step"} ran again for ${item.pr}.`, data: { window_wait_min: minutes, reset_hm: resetHm, leg_id: id, step } });
        setState("window", item);
        if (until > now) await clock.sleep(until - now);
        if (clock.now().getTime() >= endAt) return { kind: "out_of_time" };
        continue;
      }

      if (failure instanceof TirionStopped && (failure.classification === "provider_dropped" || failure.classification === "timed_out")) {
        const key = step ?? "tirion";
        const wasted = { ...(record.wasted ?? {}) };
        wasted[key] = (wasted[key] ?? 0) + 1;
        record.wasted = wasted;
        store.save(record);
        const minutes = Math.round(((now - (stepStartedAt.get(id) ?? now)) / MINUTE) * 10) / 10;
        const what = failure.classification === "provider_dropped" ? "Claude Code stopped before it answered" : "Tirion timed out";
        write({ kind: "tirion.wasted", role: roleOf(step), item, sentence: `${item.pr}: ${what} at ${key} after ${minutes} min, so it runs again in a new session.`, data: { minutes, classification: failure.classification, leg_id: id, step: key, wasted: wasted[key] } });
        if (wasted[key]! >= MAX_WASTED) {
          park(record, item, step, `Tirion ended ${MAX_WASTED} attempts at ${key} with nothing.`);
          return { kind: "parked" };
        }
        continue;
      }

      record.failures = (record.failures ?? 0) + 1;
      const reason = firstSentence(failure);
      if (record.failures > MAX_ITEM_RETRIES) {
        park(record, item, step, reason);
        return { kind: "parked" };
      }
      store.save(record);
      log(roleOf(step), item, `${item.pr}: ${id} failed at ${step ?? "its start"} on try ${record.failures}, so it runs again. ${reason}`);
    }
  };

  /** Removes a worktree to free disk. The crew logs it; a failure there never reaches the night. */
  const release = async (item: Item, which: "verdict" | "port"): Promise<void> => {
    await crew.releaseWorktree(item, which);
  };

  /**
   * The worktrees a leg's end frees. The verdict worktree goes when the verdict leg finishes (a port-anyway's own Proof
   * step makes one again, so that port leg frees it too). The port worktree goes when the port was never pushed, or when
   * a gate leg ended with a pass or a park. A parked leg frees both. A night that ran out of time frees nothing.
   */
  const tidy = async (item: Item, name: LegName, outcome: Outcome): Promise<void> => {
    if (outcome.kind === "out_of_time") return;
    if (outcome.kind === "parked") {
      await release(item, "verdict");
      await release(item, "port");
      return;
    }
    if (name === "verdict") await release(item, "verdict");
    else if (name === "port") {
      // Only a port-anyway of an item with no proof wrote a proof in the verdict worktree during this leg.
      const proofFirst = (store.load(legId(item.id, name))?.input as { proofFirst?: boolean } | undefined)?.proofFirst === true;
      const out = outcome.output as PortOutput;
      // A proof written again after the Porter found it wrong made the verdict worktree too.
      if (proofFirst || out.proofRedone === true) await release(item, "verdict");
      if (!out.ready) await release(item, "port");
    } else if (name.startsWith("gate-")) {
      const action = (outcome.output as GateOutput).action;
      if (action === "pass" || action === "park") await release(item, "port");
    }
  };

  const runGuarded = async (item: Item, name: LegName, input: Record<string, unknown>): Promise<Outcome> => {
    let outcome = await runLegGuarded(item, name, input);
    // A port the Examiner still blocked after its one send-back, or the Reviewer still asked to change after its own, is parked with the reason.
    const ported = outcome.kind === "done" && name === "port" ? (outcome.output as PortOutput) : null;
    const parkReason = ported?.parkReason;
    if (parkReason !== undefined) {
      const record = store.load(legId(item.id, name));
      if (record) park(record, item, ported?.parkStep ?? "re_examine", parkReason);
      outcome = { kind: "parked" };
    }
    await tidy(item, name, outcome);
    return outcome;
  };

  // 0. A merge attempt an earlier night left unfinished is closed: it was made under that night's ticks and cap, so it
  // never resumes with them. Its item is judged again against tonight's ticks and cap. When its merge step started or
  // returned, GitHub is asked first: a copy pull request that is merged is finished as merged (the leg resumes with only
  // its issue edit left); one that is open or closed is closed as before. Until GitHub answers, the leg waits.
  /** Merge legs whose copy pull request could not be read: neither closed nor resumed tonight. */
  const heldMerges = new Set<string>();
  for (const record of store.list().filter((r) => r.status === "running" && isMergeLeg(r.leg) && !legsTonight.has(r.legId))) {
    const input = record.input as { item: Item; prNumber?: number };
    const item = input.item;
    const mergeRan = (record.starts["merge"] ?? 0) > 0 || (record.starts["issue_edit"] ?? 0) > 0;
    if (mergeRan && typeof input.prNumber === "number") {
      const prNumber = input.prNumber;
      let state: string | null = null;
      try {
        const read = await throughNetwork(item, "the read of its copy pull request", () => crew.git.viewPr(prNumber));
        if (read.ok) {
          state = read.value.state;
          if (state === "MERGED") {
            const commit = read.value.mergeCommit ? ` as ${read.value.mergeCommit.slice(0, 7)}` : "";
            log("Gate", item, `${item.pr}: pull request ${prNumber} was merged${commit} before the night ended, so ${record.leg} goes on with its issue edit.`);
            continue;
          }
        }
      } catch (error) {
        if (error instanceof NightStopped) throw error;
        log("Gate", item, `${item.pr}: pull request ${prNumber} could not be read, so ${record.leg} waits for the next start. ${firstSentence(error)}`);
      }
      if (state === null) {
        heldMerges.add(record.legId);
        continue;
      }
    }
    const output: MergeOutput = { merged: false, reason: "night_ended", sentence: NIGHT_ENDED_MERGE };
    store.save({ ...record, status: "finished", output, inflightStep: null, updatedAt: clock.now().toISOString() });
    log("Gate", item, `${item.pr}: ${record.leg} ${NIGHT_ENDED_MERGE}, so tonight's ticks and cap decide again.`);
  }

  // 1. Legs a kill cut short continue first, from their last saved step.
  for (const record of store.list().filter((r) => r.status === "running" && !heldMerges.has(r.legId))) {
    // A resumed leg checks the end as every other step does: past it, the leg waits for the next night.
    if (clock.now().getTime() >= endAt) break;
    const item = (record.input as { item: Item }).item;
    const step = record.inflightStep ?? "the start of the leg";
    const savedStep = (record.checkpoint as { superstep?: number } | null)?.superstep ?? -1;
    write({ kind: "resume", role: "Supervisor", item, leg: record.legId, superstep: savedStep + 1, sentence: `Resumed ${item.pr} at ${step}, attempt ${(record.starts[step] ?? 0) + 1}.`, data: { resume_hms: hms(clock.now(), true), inflight_step: step } });
    if ((await runGuarded(item, record.leg as LegName, {})).kind === "out_of_time") deferred.add(item.id);
  }

  /**
   * After a merge, the next one waits until SonarQube's newest analysis of the base branch is at its new head, read once
   * a minute for up to 15 minutes. False when it did not arrive: no more merges run this night.
   */
  const baseAnalysed = async (): Promise<boolean> => {
    const base = crew.baseBranch;
    const deadline = clock.now().getTime() + BASE_ANALYSIS_WAIT_MS;
    let head: string | null = null;
    try {
      const read = await throughNetwork(null, `the read of ${base}`, () => crew.git.lsRemoteBranch(base));
      if (!read.ok) return false;
      head = read.value;
      for (;;) {
        if (head !== null) {
          const analysis = await throughNetwork(null, `the read of SonarQube's analysis of ${base}`, () => crew.baseAnalysis());
          if (!analysis.ok) return false;
          if (analysis.value === head) return true;
        }
        const now = clock.now().getTime();
        if (now + MINUTE >= endAt) {
          // No merge may start at or after the end, so the wait stops there rather than run past it.
          log("Gate", null, `The night ends before SonarQube's analysis of ${base} could be read again, so no more merges run tonight.`);
          return false;
        }
        if (now + MINUTE > deadline) break;
        // The trial before this wait left the state at tests; the next trial sets tests again itself.
        setState("waiting", null);
        await clock.sleep(MINUTE);
      }
    } catch (error) {
      if (error instanceof NightStopped) throw error;
      log("Gate", null, `SonarQube's analysis of ${base} could not be read, so no more merges run tonight. ${firstSentence(error)}`);
      return false;
    }
    const at = head === null ? "" : ` at ${head.slice(0, 7)}`;
    log("Gate", null, `SonarQube did not analyse ${base}${at} within ${BASE_ANALYSIS_WAIT_MS / MINUTE} minutes, so no more merges run tonight.`);
    return false;
  };

  /**
   * Where an item's merges stand. `merged`: an attempt merged it. `tried`: its newest attempt was made tonight and did
   * not merge, so tonight's tick is used up. `new`: a merge tick or the one-run box starts the next attempt, since an
   * attempt that ended without merging (conflict, failed proof, gate not passed, head changed) blocks nothing later.
   */
  const nextMerge = (item: Item): { kind: "merged" | "tried" } | { kind: "new"; leg: LegName } => {
    const attempts = mergeAttempts(store, item);
    if (attempts.some((r) => r.status === "finished" && (r.output as MergeOutput | null)?.merged === true)) return { kind: "merged" };
    const last = attempts.at(-1);
    if (last && tonightLegs().has(last.legId)) return { kind: "tried" };
    return { kind: "new", leg: mergeLeg(attempts.length + 1) };
  };

  // 2. Ticked merges, up to the cap. Each waits for the base branch's own analysis after the merge before it. Every merge
  // recorded tonight counts, from the store, at each merge decision: one made by a leg resumed from an earlier night, one
  // made before a restart and one made by this run all count alike, so the cap and the wait for the base branch's
  // analysis never depend on whether a restart happened.
  const cap = opts.mergeCap ?? 0;
  let mergedSoFar = mergesNow();
  let overCap = 0;
  let awaitBase = mergedSoFar > 0;
  /** Set when a merge cannot go on tonight: the base branch was not analysed, or the night ran out. */
  let mergesStopped = false;
  /** Items whose merge leg has been counted or tried, so none is counted twice after a restart. */
  const mergeSeen = new Set<string>();
  for (const tick of opts.merges ?? []) {
    const next = nextMerge(tick.item);
    if (next.kind !== "new") {
      // Already counted: a merge tonight is in the store's count, and one from an earlier night is not tonight's.
      mergeSeen.add(tick.item.id);
      continue;
    }
    mergedSoFar = mergesNow();
    if (mergedSoFar >= cap) {
      overCap += 1;
      continue;
    }
    awaitBase ||= mergedSoFar > 0;
    if (stopNewWork) {
      mergesStopped = true;
      break;
    }
    if (awaitBase) {
      if (!(await baseAnalysed())) {
        mergesStopped = true;
        break;
      }
      awaitBase = false;
    }
    if (clock.now().getTime() >= endAt) {
      mergesStopped = true;
      break;
    }
    mergeSeen.add(tick.item.id);
    const outcome = await runGuarded(tick.item, next.leg, { prNumber: tick.prNumber, headSha: tick.headSha, candidate: tick.candidate, ticks: opts.ticks ?? { prs: [], oneRunBox: false }, cap, mergedSoFar, round: itemRound(store, tick.item), tickTime: tick.tickTime });
    if (outcome.kind === "done" && (outcome.output as MergeOutput).merged) {
      mergedSoFar += 1;
      awaitBase = true;
    }
    if (outcome.kind === "out_of_time") {
      mergesStopped = true;
      break;
    }
  }
  mergedSoFar = mergesNow();
  summary.merged = mergedSoFar;
  if (overCap > 0) write({ kind: "cap.reached", role: "Gate", item: null, sentence: `Merge cap ${cap} reached. ${overCap} wait.`, data: { merge_cap: cap, over_cap: overCap } });

  // The copy pull requests are read once the merges this program made are recorded.
  if (deps.readCopyPrs) {
    try {
      await deps.readCopyPrs();
    } catch (error) {
      if (error instanceof NightStopped) throw error;
      log("Gate", null, `The copy pull requests could not be read from GitHub, so the store keeps what it says. ${firstSentence(error)}`);
    }
  }

  // 3. The queue, rebuilt from the store. A gate wait an earlier night left open is read first, even when tonight's
  // queue no longer lists its item.
  const queued = new Set(items.map((item) => item.id));
  const startNow = clock.now().getTime();
  for (const record of store.list()) {
    if (record.leg !== "port" || record.status !== "finished" || queued.has(record.item)) continue;
    const item = (record.input as { item?: Item }).item;
    if (!item || phaseFromStore(store, item, startNow, pollMs, forcePort).kind !== "wait") continue;
    queued.add(item.id);
    items.unshift(item);
  }
  const phases = new Map<string, ItemPhase>(
    items.map((item) => {
      const phase = phaseFromStore(store, item, startNow, pollMs, forcePort);
      return [item.id, phase.kind === "wait" ? { ...phase, nextPoll: startNow } : phase];
    }),
  );
  /**
   * The port leg's input: the item's round, and for a port-anyway of an item whose verdict wrote no proof
   * (NEEDS_DECISION, OBSOLETE_IN_V13), that the Proof step runs first.
   */
  const portInput = (item: Item): Record<string, unknown> => {
    const verdict = store.load(legId(item.id, "verdict"))?.output as VerdictOutput | null | undefined;
    // A disagreement whose rewritten test ran already has its proof: the port uses it as it is.
    // A port that starts although the verdict said not to port is the owner's: tonight's tick, or a retry of an earlier one.
    const forced = forcePort.has(item.pr) || verdict?.toPort === false;
    const proofFirst = forced && verdict?.verdict != null && NO_PROOF_VERDICTS.has(verdict.verdict) && verdict.rewritten !== true;
    return { round: itemRound(store, item), ...(proofFirst ? { proofFirst: true } : {}) };
  };
  const refresh = (item: Item): void => {
    phases.set(item.id, phaseFromStore(store, item, clock.now().getTime(), pollMs, forcePort));
  };
  const answers = new Map((opts.answers ?? []).map((answer) => [answer.pr, answer]));
  /** The item as a port or gate leg carries it: with its verdict for the Reviewer, and on a port leg the owner's answer. */
  const legItem = (item: Item, port: boolean): Item => {
    const verdict = store.load(legId(item.id, "verdict"))?.output as VerdictOutput | null | undefined;
    const answer = port && forcePort.has(item.pr) ? answers.get(item.pr) : undefined;
    return { ...item, ...(verdict ? { verdictSaid: { verdict: verdict.verdict, reason: verdict.reason } } : {}), ...(answer ? { ownerAnswer: answer } : {}) };
  };

  /**
   * The one-run box: ports this night made whose gate passed are merged up to the cap, when the box was ticked and
   * the Gate's own check allows it (proof carried, no fixture outside the diagram type, all three checks green).
   * Ports an earlier night made are never covered; they wait for their own tick.
   */
  let ownOverCap = 0;
  const ownMerges = async (): Promise<void> => {
    if (!opts.ticks?.oneRunBox || !deps.ownMergeTick || mergesStopped || stopNewWork) return;
    const tickOf = deps.ownMergeTick;
    for (const item of items) {
      const phase = phases.get(item.id)!;
      if (phase.kind !== "done" || phase.why !== "passed" || !ownPorts.has(item.id) || mergeSeen.has(item.id)) continue;
      const next = nextMerge(item);
      if (next.kind !== "new") {
        mergeSeen.add(item.id);
        continue;
      }
      mergedSoFar = mergesNow();
      if (mergedSoFar >= cap) {
        mergeSeen.add(item.id);
        ownOverCap += 1;
        continue;
      }
      awaitBase ||= mergedSoFar > 0;
      mergeSeen.add(item.id);
      let tick: MergeTick | null;
      try {
        const read = await throughNetwork(item, "the read of its copy pull request", () => tickOf(item));
        if (!read.ok) {
          mergesStopped = true;
          return;
        }
        tick = read.value;
      } catch (error) {
        if (error instanceof NightStopped) throw error;
        log("Gate", item, `${item.pr}: its copy pull request could not be read, so the one-run box does not cover it. ${firstSentence(error)}`);
        continue;
      }
      if (!tick) continue;
      if (awaitBase) {
        if (!(await baseAnalysed())) {
          mergesStopped = true;
          return;
        }
        awaitBase = false;
      }
      if (clock.now().getTime() >= endAt) {
        mergesStopped = true;
        return;
      }
      tickTimes.set(item.id, tick.tickTime);
      const outcome = await runGuarded(tick.item, next.leg, { prNumber: tick.prNumber, headSha: tick.headSha, candidate: tick.candidate, ticks: opts.ticks, cap, mergedSoFar, round: itemRound(store, tick.item), tickTime: tick.tickTime });
      if (outcome.kind === "done" && (outcome.output as MergeOutput).merged) {
        mergedSoFar += 1;
        awaitBase = true;
      }
      if (outcome.kind === "out_of_time") {
        mergesStopped = true;
        return;
      }
    }
  };
  /** Gate reads in a row that failed for a reason that is not the network, per item. */
  const pollFailures = new Map<string, number>();

  /** Parks an item at the gate it waits on: the leg's record is made when it has none, and the item's worktrees are freed. */
  const parkGate = async (item: Item, phase: Extract<ItemPhase, { kind: "wait" }>, reason: string): Promise<void> => {
    const name: LegName = `gate-${phase.attempt}`;
    const id = legId(item.id, name);
    const record: LegRecord = store.load(id) ?? {
      legId: id,
      item: item.id,
      leg: name,
      status: "running",
      input: { attempt: phase.attempt, branch: phase.branch, headSha: phase.headSha, prNumber: phase.prNumber, round: itemRound(store, item), item },
      checkpoint: null,
      output: null,
      starts: {},
      inflightStep: null,
      updatedAt: clock.now().toISOString(),
    };
    park(record, item, null, reason);
    await tidy(item, name, { kind: "parked" });
    refresh(item);
  };

  // A restart after a kill may find a port that passed its gate before the kill and was not merged yet.
  await ownMerges();

  for (;;) {
    const now = clock.now().getTime();
    if (now >= endAt) break;

    // Gate results due for a read: a result that has arrived starts that item's gate leg.
    // A read that fails on the network waits through the outage and reads again; it never parks the item.
    let ranGate = false;
    let outOfTime = false;
    for (const item of items) {
      const phase = phases.get(item.id)!;
      if (phase.kind !== "wait" || phase.nextPoll > now || deferred.has(item.id)) continue;
      let reading: Awaited<ReturnType<Crew["readGate"]>>;
      try {
        const read = await throughNetwork(item, "the gate read", () => crew.readGate(phase.headSha));
        if (!read.ok) {
          outOfTime = true;
          break;
        }
        reading = read.value;
        pollFailures.delete(item.id);
      } catch (error) {
        if (error instanceof NightStopped) throw error;
        const count = (pollFailures.get(item.id) ?? 0) + 1;
        pollFailures.set(item.id, count);
        const reason = firstSentence(error);
        if (count > MAX_ITEM_RETRIES) {
          await parkGate(item, phase, `The gate result could not be read ${count} times in a row. ${reason}`);
          pollFailures.delete(item.id);
          continue;
        }
        log("Gate", item, `${item.pr}: the gate result could not be read, so it is read again at the next poll. ${reason}`);
        phases.set(item.id, { ...phase, nextPoll: clock.now().getTime() + pollMs });
        continue;
      }
      if (!reading) {
        // No passed or failed gate yet. The time waited since the last read is added to the pushing leg's record, so a
        // night that ended in between, or a restart, never counts toward SonarQube's 90 minutes.
        const readAt = clock.now().getTime();
        const key = `${item.id}@${phase.headSha}`;
        // The wait counts from the first poll of this head, not from the push or the night's start: time spent on other
        // legs or in a network outage before the first poll is not SonarQube's. Later polls add the time since the one before.
        const since = gateWaitFrom.get(key) ?? readAt;
        const waitedMs = phase.waitedMs + Math.max(0, readAt - since);
        gateWaitFrom.set(key, readAt);
        const pusher = store.load(phase.pushedBy);
        // The record's write time is left as it was: a report rendered again for an earlier night still reads it.
        if (pusher) store.save({ ...pusher, gateWaitMs: waitedMs, gateFirstPollAt: pusher.gateFirstPollAt ?? new Date(readAt).toISOString() });
        if (waitedMs >= GATE_WAIT_LIMIT_MS) {
          await parkGate(item, phase, `SonarQube had not analysed ${phase.headSha.slice(0, 7)} after ${GATE_WAIT_LIMIT_MS / MINUTE} minutes of waiting.`);
          continue;
        }
        phases.set(item.id, { ...phase, waitedMs, nextPoll: readAt + pollMs });
        continue;
      }
      const gateOutcome = await runGuarded(legItem(item, false), `gate-${phase.attempt}`, { attempt: phase.attempt, branch: phase.branch, headSha: phase.headSha, prNumber: phase.prNumber, round: itemRound(store, item), reading });
      if (gateOutcome.kind === "out_of_time") deferred.add(item.id);
      refresh(item);
      ranGate = true;
      break;
    }
    if (outOfTime) break;
    if (ranGate) {
      await ownMerges();
      continue;
    }

    // Otherwise the oldest item with a verdict or port to run. No new port starts near the end, and no new work
    // starts at all after an outage longer than 45 minutes.
    const next = stopNewWork ? undefined : items.find((item) => {
      const kind = phases.get(item.id)!.kind;
      if (deferred.has(item.id)) return false;
      return (kind === "verdict" && now < stopVerdictsAt) || (kind === "port" && now < stopPortsAt);
    });
    if (next) {
      const kind = phases.get(next.id)!.kind as "verdict" | "port";
      const outcome = await runGuarded(kind === "port" ? legItem(next, true) : next, kind, kind === "port" ? portInput(next) : {});
      if (outcome.kind === "out_of_time") deferred.add(next.id);
      refresh(next);
      continue;
    }

    // Nothing to start: wait for the next gate read, or stop.
    const waits = items.filter((item) => !deferred.has(item.id)).map((item) => phases.get(item.id)!).filter((p): p is Extract<ItemPhase, { kind: "wait" }> => p.kind === "wait");
    if (waits.length === 0) break;
    setState("waiting", null);
    const until = Math.min(endAt, ...waits.map((w) => w.nextPoll));
    await clock.sleep(Math.max(until - now, 1));
  }

  setState("idle", null);
  mergedSoFar = mergesNow();
  summary.merged = mergedSoFar;
  if (ownOverCap > 0 && overCap === 0) write({ kind: "cap.reached", role: "Gate", item: null, sentence: `Merge cap ${cap} reached. ${ownOverCap} wait.`, data: { merge_cap: cap, over_cap: ownOverCap } });
  // Work is left over for an item when it still has a verdict or a port to run and no leg of it ran this night: a
  // ticked port is in the port phase from the start, so its phase alone says nothing about having been reached.
  const ran = tonightLegs();
  const untouched = items.filter((item) => {
    const kind = phases.get(item.id)!.kind;
    return (kind === "verdict" || kind === "port") && ![...ran].some((leg) => leg.startsWith(`${item.id}/`));
  });
  summary.notReached = untouched.map((item) => item.id);
  const triedAgain = new Set(opts.retries ?? []);
  for (const item of items) {
    const phase = phases.get(item.id)!;
    summary.phases[item.id] = phase.kind === "done" ? `done:${phase.why}` : phase.kind;
  }
  const notReachedPrs = untouched.map((item) => item.pr);
  const unreached = {
    not_reached: notReachedPrs.length,
    not_reached_prs: notReachedPrs,
    not_reached_ticked: notReachedPrs.filter((pr) => forcePort.has(pr) || triedAgain.has(pr)),
    not_reached_retried: notReachedPrs.filter((pr) => triedAgain.has(pr)),
  };
  write({ kind: "run.end", role: "Clerk", item: null, sentence: `Ended ${hms(clock.now(), false)}. ${notReachedPrs.length} not reached.`, data: { ended_hm: hms(clock.now(), false), ...unreached } });
  return summary;
}
