// The morning decision issue, built from the ledger. No model writes any sentence here:
// every slot is a ledger value, a count of them, or a quote that a role recorded.
// Product design: section 7 "Morning report spec"; words from ui/issue/TEMPLATE.md.
import type { LedgerLine } from "./ledger.js";
import { accountTime, TIME_STATES, type MinutesByState } from "./timeStates.js";
import type { MergeStop, StoredItem } from "./storeFacts.js";
import { issueText } from "./textLint.js";
import { cutText, isSpace, lines, withoutStop } from "./lineText.js";

export const VERDICTS = ["VALID_TO_PORT", "NEEDS_DECISION", "ALREADY_FIXED", "OBSOLETE_IN_V13"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** The kinds of box a report can offer. The hidden id of each box starts with one of these. */
export const BOX_KINDS = ["merge", "port-anyway", "sweep-port", "retry", "own-merges", "cap"] as const;
export type BoxKind = (typeof BOX_KINDS)[number];
/**
 * The boxes whose hidden id names the upstream head the report judged, as `<pr>@<sha7>`: a tick on one counts only while
 * that head is still the pull request's head.
 */
export const HEAD_BOX_KINDS: readonly string[] = ["port-anyway", "sweep-port", "retry"];

/** How many boxes stay unfolded. */
export const MAX_SHOWN_BOXES = 7;
const MAX_TIMELINE_LINES = 12;

export type ItemState = "merged" | "open" | "closed" | "parked" | "over_cap" | "held" | "not_ported";
export type QuoteRole = "Verdict" | "Reviewer" | "Porter";

export interface GateScan {
  try: number;
  status: "failed" | "passed";
  condition?: string;
  value?: string;
  threshold?: string;
  file?: string;
  rule?: string;
  message?: string;
  /** Every failed condition and new issue of the scan. The single fields above are the first of each. */
  conditions?: ScanCondition[];
  issues?: ScanIssue[];
}

export interface ScanCondition {
  condition: string;
  value?: string;
  threshold?: string;
}

export interface ScanIssue {
  file?: string;
  rule?: string;
  message?: string;
}

export interface SummaryItem {
  pr: number;
  /** The ledger's id for the item, such as `pr:7610@08e038d`. */
  id: string;
  title?: string;
  diagramType?: string;
  /** ISO date the contributor opened the pull request. */
  openedDate?: string;
  authorHandle?: string;
  /** The number of the pull request in the copy. */
  copyPr?: number;
  /** What the Verdict role first said, and what the item ended as. */
  verdictRead?: Verdict;
  verdict?: Verdict;
  /** Words a role recorded about the verdict. Only Verdict, Reviewer and Porter words are ever quoted. */
  quote?: { text: string; role: QuoteRole };
  testSaid?: "fails" | "passes";
  baseError?: string;
  sweep?: { result: "agree" | "disagree" | "unrunnable"; said?: string };
  values?: number;
  kept?: number;
  proofRewritten: boolean;
  changedValues: { name: string; old: unknown; new: unknown }[];
  /** The report date the box was first offered on, when it was offered before and left unticked. */
  carriedFrom?: string;
  gate: GateScan[];
  gateStatus: "passed" | "parked" | "none";
  gateTries: number;
  state: ItemState;
  mergedBy?: "tick" | "one-run box";
  fixturesOutside: number;
  fixturesOutsideTypes?: Record<string, number>;
  /** The Examiner's check that blocked the port, and its reason. */
  blockedBy?: { check: string; reason: string };
  /** Why a leg was parked when the item failed outside SonarQube. */
  parkedReason?: string;
  /** The leg and the step where the item stopped, from its park line: `gate-1`, and `re_review` or null. */
  parkedAt?: { leg: string; step: string | null };
  /** The ticked port conflicted with the base branch after an earlier merge, so it is offered to be ported again. */
  mergeConflict?: boolean;
  /**
   * The last merge attempt ended without merging: a conflict with the base branch, a proof that failed on it, or a port
   * branch that changed (by a merge attempt, or outside Fresh Branch). The port is offered "Try again", never a merge.
   */
  mergeStopped?: MergeStop;
  pathsGone?: number;
  pathsTouched?: number;
  /** True when the verdict came from reading alone because no test could run. */
  readingOnly: boolean;
  /**
   * The owner answered the item's question, so it is no longer waiting on them. `decision` is the number of the decision
   * file the answer became, once the port was given one.
   */
  answered?: { decision?: number };
  /** The contributor's test passed on v13 while the code reading said the bug is still there; the reading's reason. */
  disagree?: { reading: string };
  /** No test could run, so the item got no verdict. The sentence says what Tirion read. */
  notChecked?: string;
  /** Tirion's verdict could not be read, so the item is not judged and is offered "Try again". The sentence says so. */
  notJudged?: string;
  /** The night ended with one of the item's legs left to resume next night: the sentence says before which step. */
  carriedOver?: string;
  /** The owner ticked a port of the item and no leg of it ran tonight, so the box is offered again. */
  tickedNotReached?: "port" | "retry";
  /** The night ended with the item's merge attempt refused before its merge step: the next night closes it and decides again. */
  recheck?: string;
  tirionMin?: number;
  /** Whole minutes the item took, from the time-state lines that name it. */
  minutes?: number;
  gateUrl?: string;
  proofJobUrl?: string;
  sessionUrl?: string;
  receiptUrl?: string;
  upstreamUrl?: string;
}

/**
 * Facts about an item that the ledger lines do not carry. They win over what the lines say. The id, when given, is the
 * item as tonight's queue has it, so it names the pull request's current head.
 */
export type ItemFacts = Partial<SummaryItem> & { pr: number };

/** What the report needs from outside the ledger lines. */
export interface RunContext {
  /** The run's date, such as `2026-12-21`. It is the first part of every hidden box id. */
  runId: string;
  queueTotal: number;
  mergeCap: number;
  mergeCapNext: number;
  nextStartHm: string;
  nextDate: string;
  /** The date of the report that was read back, such as `20 Dec`. */
  prevDate?: string;
  afterPin?: number;
  /** Why the kill timer could not pull the plug, from its own witness file. Absent when it did, or never tried. */
  plugNotPulled?: string;
  notReached?: number[];
  /** The item whose contributor's diagram failed at the pin and draws at the port. */
  pairPr?: number;
  /**
   * Tonight's queue. When given, a box that needs the item queued (port anyway, Try again) is offered only for an item in
   * it; when absent, every item counts as queued.
   */
  items?: ItemFacts[];
  /** What GitHub said at the night start about copy pull requests changed outside Fresh Branch, one sentence each. */
  outside?: string[];
  /**
   * Set when the night ran one pull request (`run --only-pr`): its queue says nothing about the other items, so every
   * item the store holds keeps its lines and boxes.
   */
  onlyPr?: number;
}

export interface Box {
  kind: BoxKind;
  pr: number | null;
  /** For a port-anyway, sweep-port or retry box: the item's upstream head, the part of its id after `@`. */
  head?: string;
  shown: boolean;
}

/** An open copy pull request of an older head of the upstream pull request. */
export interface Superseded {
  pr: number;
  copyPr: number;
  /** The head it was ported from, and the head the pull request has now. */
  head: string;
  now: string;
}

export interface KillFacts {
  hms: string;
  resumeHms?: string;
  downS?: number;
  item?: number;
  step: string;
  planned: boolean;
  stepsRedone: number;
  adoptedMin?: number;
  tirionLostMin: number;
}

export interface LedgerSummary {
  runId: string;
  /** Such as `21 Dec`. */
  reportDate: string;
  prevDate?: string;
  startedHm: string;
  endedHm: string;
  /** False when the run ended before its planned end without a `run.end` line. */
  finished: boolean;
  queueTotal: number;
  queue?: { added: number; left: number; addedPrs: number[] };
  counts: {
    checked: number;
    ported: number;
    merged: number;
    validToPort: number;
    needsDecision: number;
    alreadyFixed: number;
    obsolete: number;
    readingOnly: number;
    gateScanned: number;
    gateFirstPass: number;
    gateGreen: number;
    gateParked: number;
    overCap: number;
    sonarNewIssues: number;
    securityHotspots: number;
    notReached: number;
    afterPin: number;
  };
  items: SummaryItem[];
  refused: { pr: number; reason: string }[];
  notReached: number[];
  boxes: Box[];
  mergeCap: number;
  mergeCapNext: number;
  nextStartHm: string;
  nextDate: string;
  readback?: {
    tickedRead: number;
    ticksOffered: number;
    tickTime: string;
    /** True when there was no earlier report to read back. */
    noEarlier?: boolean;
    /** The one sentence for a read-back that failed: whose ticks could not be read, why, and that they count next night. */
    unread?: string;
    /** Sentences about single ticks, such as a pull request that changed since it was ticked. */
    notes?: string[];
    mergedByTick: number[];
    mergedByBox: number[];
  };
  kill?: KillFacts;
  /** Why the plug was not pulled, when the timer tried and could not. */
  plugNotPulled?: string;
  unplannedStops: { count: number; firstHm?: string; firstStep?: string; resumed: boolean };
  windowWait?: { minutes: number };
  wasted: { count: number; minutes: number };
  runMinutes: number;
  timeMinutes: MinutesByState;
  timeline: { hm: string; sentence: string }[];
  pairPr?: number;
  /** Open copy pull requests ported from a head the upstream pull request has since moved on from. */
  superseded: Superseded[];
  /** Copy pull requests that changed outside Fresh Branch, said once on the night it was found. */
  outside: string[];
  /**
   * What stands, whatever night did it, among the pull requests the headline counts (tonight's queue): how many there
   * are, how many have a verdict, how many were ported and how many merged.
   */
  standing?: { of: number; verdict: number; ported: number; merged: number };
  oldest?: number;
  longest?: number;
  quickest?: number;
}

// ---------------------------------------------------------------------------------------------
// Small helpers

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isVerdict(value: unknown): value is Verdict {
  return typeof value === "string" && (VERDICTS as readonly string[]).includes(value);
}

function hm(iso: string): string {
  return iso.slice(11, 16);
}

/** `2026-12-21` becomes `21 Dec`, or `21 Dec 2026` with the year. */
function dayLabel(iso: string, withYear: boolean): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const label = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ""}`;
  return withYear ? `${label} ${m[1]}` : label;
}

/** Whole minutes, halves going to the even number, as the ledger's own report rounds them. */
function wholeMinutes(value: number): number {
  const floor = Math.floor(value);
  const rest = value - floor;
  return rest > 0.5 || (rest === 0.5 && floor % 2 === 1) ? floor + 1 : floor;
}

function prOf(item: string | null): number | undefined {
  const m = item === null ? null : /^pr:(\d+)@/.exec(item);
  return m ? Number(m[1]) : undefined;
}

/** The text after `7304: NEEDS_DECISION. ` in a verdict sentence. */
function verdictReason(sentence: string, verdict: string): string | undefined {
  const marker = `${verdict}. `;
  const at = sentence.indexOf(marker);
  if (at < 0) return undefined;
  const rest = sentence.slice(at + marker.length).trim();
  return rest === "" ? undefined : rest;
}

function quotedIn(sentence: string): string | undefined {
  return /"([^"]+)"/.exec(sentence)?.[1];
}

/** `gate-1` from the leg id `pr:7035@6f071ef/gate-1`. */
function legName(leg: string): string {
  return leg.slice(leg.lastIndexOf("/") + 1);
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((v): v is number => typeof v === "number") : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : [];
}

/** The failed scan a `gate.failed` or `gate.parked` line carries. */
function failedScan(data: Record<string, unknown>, fallbackTry: number): GateScan {
  const conditions = records(data.conditions).map((c) => ({ condition: str(c.condition) ?? "a condition", value: str(c.value), threshold: str(c.threshold) }));
  const issues = records(data.issues).map((i) => ({ file: str(i.file), rule: str(i.rule), message: str(i.message) }));
  return {
    try: num(data.gate_try) ?? fallbackTry,
    status: "failed",
    condition: str(data.condition),
    value: str(data.value),
    threshold: str(data.threshold),
    file: str(data.file),
    rule: str(data.rule),
    message: str(data.message),
    ...(conditions.length ? { conditions } : {}),
    ...(issues.length ? { issues } : {}),
  };
}

function conditionsOf(g: GateScan): ScanCondition[] {
  if (g.conditions?.length) return g.conditions;
  return g.condition === undefined ? [] : [{ condition: g.condition, value: g.value, threshold: g.threshold }];
}

function issuesOf(g: GateScan): ScanIssue[] {
  if (g.issues?.length) return g.issues;
  return g.file === undefined && g.rule === undefined ? [] : [{ file: g.file, rule: g.rule, message: g.message }];
}

/**
 * The new issues SonarQube found on an item's port. A later try reads the same issue again, so tries are not added up:
 * the count is the most one scan reported, or the number of different issues the scans list, whichever is larger.
 */
function newIssueCount(item: SummaryItem): number {
  let most = 0;
  const listed = new Set<string>();
  for (const g of item.gate) {
    const found = g.status === "failed" ? conditionsOf(g).find((c) => /new issues/i.test(c.condition)) : undefined;
    if (!found) continue;
    most = Math.max(most, Number(found.value) || 0);
    for (const i of g.issues ?? []) listed.add(JSON.stringify([i.file, i.rule, i.message]));
  }
  return Math.max(most, listed.size);
}

function newItem(pr: number, id: string): SummaryItem {
  return {
    pr,
    id,
    proofRewritten: false,
    changedValues: [],
    gate: [],
    gateStatus: "none",
    gateTries: 0,
    state: "not_ported",
    fixturesOutside: 0,
    readingOnly: false,
  };
}

/** Per-item facts the lines build up, before the end-of-run rules are applied. */
interface Work {
  item: SummaryItem;
  downgradedTo?: Verdict;
  held: boolean;
  parked: boolean;
  /** The ledger read the gate as passed for the head that was pushed last, and no later line says otherwise. */
  gatePassed?: { try: number };
  /** The head the copy pull request has now: the one it was opened with, or the last repair pushed. */
  pushedHead?: string;
  /** A leg was parked after failing too often (not a SonarQube park). */
  stopped: boolean;
  merged: boolean;
  /** GitHub says the copy pull request was closed outside Fresh Branch. */
  closed: boolean;
  failed: GateScan[];
  /** Facts that came from the checkpoint store, not tonight's ledger: they never count toward tonight's figures. */
  stored: { verdict: boolean; copyPr: boolean; merged: boolean; gate: boolean };
}

// Which loud lines the timeline keeps when there are more than twelve: the first line of each
// kind, kinds ranked by how much the owner needs to know that they happened.
const TIMELINE_RANK = [
  "readback",
  "kill",
  "resume",
  "tirion.adopted",
  "gate.parked",
  "examiner.blocked",
  "window.wait",
  "network.wait",
  "cap.reached",
  "run.end",
  "merged",
  "merge.conflict",
  "sweep.disagree",
  "proof.disagree",
  "gate.failed",
  "proof.rewritten",
  "examiner.sent_back",
  "reviewer.sent_back",
  "reviewer.downgraded",
  "port.needs_decision",
  "proof.rejected",
  "gate.passed",
  "queue.changed",
  "verdict",
  "base.run",
];

function pickTimeline(lines: readonly LedgerLine[]): { hm: string; sentence: string }[] {
  const loud = lines.filter((line) => line.loud);
  const rank = (kind: string): number => {
    const at = TIMELINE_RANK.indexOf(kind);
    return at < 0 ? TIMELINE_RANK.length : at;
  };
  const seenKinds = new Set<string>();
  const firsts: LedgerLine[] = [];
  const others: LedgerLine[] = [];
  for (const line of loud) {
    if (seenKinds.has(line.kind)) others.push(line);
    else {
      seenKinds.add(line.kind);
      firsts.push(line);
    }
  }
  const byRank = (a: LedgerLine, b: LedgerLine): number => rank(a.kind) - rank(b.kind);
  const chosen = [...firsts.sort(byRank), ...others.sort(byRank)].slice(0, MAX_TIMELINE_LINES);
  return chosen
    .sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || loud.indexOf(a) - loud.indexOf(b))
    .map((line) => ({ hm: hm(line.t), sentence: line.sentence }));
}

/**
 * Adds what the checkpoint store says to the facts the lines built, where the lines say nothing. An item tonight's
 * ledger or context names with a head takes only the store's records for that head; an open copy pull request of an
 * older head is listed in `superseded` instead, once, unless the current head's port reuses it. An item named without a
 * head takes the records of its newest work. An item nobody names is added when its port stands open (not merged, not
 * closed) or, while it is queued, a park of it still stands. With `keepAll` (a night run for one pull request) every
 * item the store holds is added.
 */
function applyStored(
  works: ReadonlyMap<number, Work>,
  work: (pr: number, id?: string) => Work,
  factKeys: ReadonlyMap<number, ReadonlySet<string>>,
  stored: readonly StoredItem[],
  queued: (pr: number) => boolean,
  superseded: Superseded[],
  keepAll = false,
): void {
  const byPr = new Map<number, StoredItem[]>();
  for (const s of stored) byPr.set(s.pr, [...(byPr.get(s.pr) ?? []), s]);
  const chosen: StoredItem[] = [];
  for (const [pr, records] of byPr) {
    const named = works.get(pr)?.item.id;
    const head = named === undefined ? undefined : headOf(named);
    if (head === undefined) {
      chosen.push(records.reduce((a, b) => (b.workMs >= a.workMs ? b : a), records[0]!));
      continue;
    }
    const same = records.find((s) => s.id === named);
    if (same) chosen.push(same);
    // A copy pull request any head merged, or one closed, is out of date for nobody; one the current head reuses is its own.
    const done = new Set(records.filter((s) => s.merged || s.outside?.state === "closed").map((s) => s.copyPr));
    const listed = new Set<number>();
    for (const old of records) {
      const oldHead = headOf(old.id);
      if (old === same || oldHead === undefined || old.copyPr === undefined || done.has(old.copyPr)) continue;
      if (old.copyPr === same?.copyPr || listed.has(old.copyPr)) continue;
      listed.add(old.copyPr);
      superseded.push({ pr, copyPr: old.copyPr, head: oldHead, now: head });
    }
  }
  for (const s of chosen) {
    const have = works.get(s.pr);
    const closed = s.outside?.state === "closed";
    const standing = keepAll || (s.copyPr !== undefined && !s.merged && !closed) || (s.parked !== undefined && !s.merged && queued(s.pr));
    if (!have && !standing) continue;
    const w = work(s.pr, s.id);
    const item = w.item;
    const given = factKeys.get(s.pr) ?? new Set<string>();
    if (headOf(item.id) === undefined) item.id = s.id;
    if (item.title === undefined && s.title !== undefined) item.title = s.title;
    if (item.diagramType === undefined && s.diagramType !== undefined) item.diagramType = s.diagramType;
    if (item.openedDate === undefined && s.openedDate !== undefined) item.openedDate = s.openedDate;
    if (item.verdictRead === undefined && s.verdict) {
      item.verdictRead = s.verdict;
      w.stored.verdict = true;
    }
    // The test facts are the verdict leg's, whatever night it ran.
    if (item.testSaid === undefined && s.testSaid !== undefined) item.testSaid = s.testSaid;
    if (item.answered === undefined && s.answered !== undefined) item.answered = s.answered;
    if (item.copyPr === undefined && s.copyPr !== undefined) {
      item.copyPr = s.copyPr;
      w.stored.copyPr = true;
    }
    // A port that ended NEEDS_DECISION on an earlier night stays NEEDS_DECISION, with the port's question, until answered.
    if (s.decision && w.downgradedTo === undefined) {
      w.downgradedTo = "NEEDS_DECISION";
      item.quote = { text: s.decision.text, role: s.decision.role };
    } else if (w.stored.verdict && item.quote === undefined && s.verdictReason !== undefined && (s.verdict === "NEEDS_DECISION" || s.verdict === "OBSOLETE_IN_V13")) {
      // The question an earlier night's verdict asked stands until it is answered.
      item.quote = { text: s.verdictReason, role: "Verdict" };
    }
    if (s.notJudged !== undefined && item.notJudged === undefined && item.verdictRead === undefined) item.notJudged = s.notJudged;
    if (s.notChecked !== undefined && item.notChecked === undefined && item.notJudged === undefined && item.verdictRead === undefined) item.notChecked = s.notChecked;
    if (closed) w.closed = true;
    const headMoved = s.outside?.state === "head_changed";
    if (!s.merged && !closed) {
      if (s.mergeStop) item.mergeStopped ??= s.mergeStop.reason;
      if (headMoved) item.mergeStopped ??= "head_changed";
    }
    const gateLines = w.failed.length > 0 || w.gatePassed !== undefined || w.parked;
    // A gate pass is for the head it read: once the copy pull request has another head, it counts for nothing.
    if (!gateLines && !given.has("gate") && s.gate === "passed" && !headMoved) {
      w.gatePassed = { try: s.gateTries };
      w.stored.gate = true;
    }
    if (s.parked && !w.parked && !w.stopped && !w.held && !w.merged && !s.merged) {
      w.stopped = true;
      const where = s.parked.step ? `${s.parked.leg} (${s.parked.step})` : s.parked.leg;
      item.parkedReason ??= `parked at ${where}. ${s.parked.reason}`.trim();
      item.parkedAt ??= { leg: s.parked.leg, step: s.parked.step };
    }
    if (s.merged && !w.merged) {
      w.merged = true;
      w.stored.merged = true;
    }
  }
}

/**
 * Reduces ledger lines to the facts the report needs. `context` carries what the lines do not:
 * the queue size, the caps, the next run's time, and facts about items that this run did not
 * touch (a port from last night, say). Where the context names a value, it wins over the lines.
 *
 * Assumptions, stated so they can be changed in one place:
 * - A `kill` line is the timer's planned plug pull unless its data says `planned: false`.
 * - A port passed SonarQube only when the ledger has a `gate.passed` line for the head it last pushed. A copy
 *   pull request that was not parked, or whose gate was never read, passed nothing.
 * - A merge by "the one-run box" is told from a merge by a tick by the merged line's sentence.
 *
 * `stored` is what the checkpoint store holds (see `storedItems`): every night's work. An item tonight's ledger names,
 * a port with a copy pull request, and a park that still stands are reported with what the store says where the ledger
 * says nothing: the copy pull request and its gate, the park and its stage, and the test facts of the verdict leg
 * whatever night it ran. The figures that describe tonight (got a verdict, ported, merged) count tonight's lines only.
 */
export function summarise(lines: readonly LedgerLine[], context: RunContext, stored: readonly StoredItem[] = []): LedgerSummary {
  const works = new Map<number, Work>();
  const work = (pr: number, id?: string): Work => {
    let found = works.get(pr);
    if (!found) {
      found = {
        item: newItem(pr, id ?? `pr:${pr}`),
        held: false,
        parked: false,
        stopped: false,
        merged: false,
        closed: false,
        failed: [],
        stored: { verdict: false, copyPr: false, merged: false, gate: false },
      };
      works.set(pr, found);
    }
    return found;
  };

  const refused: { pr: number; reason: string }[] = [];
  let readback: LedgerSummary["readback"];
  let prevFromLine: string | undefined;
  let queue: LedgerSummary["queue"];
  let kill: KillFacts | undefined;
  let unplanned: LedgerSummary["unplannedStops"] = { count: 0, resumed: false };
  let windowWait: LedgerSummary["windowWait"];
  let capReached = false;
  let notReachedCount: number | undefined;
  let notReachedPrs: number[] = [];
  let tickedPrs: number[] = [];
  let retriedPrs: number[] = [];
  let runEnd: LedgerLine | undefined;
  let adoptedMin: number | undefined;
  const wasted = { count: 0, minutes: 0 };
  const mergedOrder: { pr: number; by: "tick" | "one-run box"; at: number }[] = [];

  for (const line of lines) {
    const pr = prOf(line.item);
    const w = pr === undefined ? undefined : work(pr, line.item ?? undefined);
    const data = line.data;
    switch (line.kind) {
      case "verdict": {
        const verdict = str(data.verdict);
        if (w && data.verdict === null && data.judged === false) w.item.notJudged = line.sentence.replace(/^\d+: (?:not judged\. )?/, "");
        else if (w && data.verdict === null) w.item.notChecked = line.sentence.replace(/^\d+: (?:not checked\. )?/, "");
        if (w && data.rewritten === true) w.item.proofRewritten = true;
        if (w && isVerdict(verdict)) {
          w.item.verdictRead = verdict;
          const reason = verdictReason(line.sentence, verdict);
          if (reason && (verdict === "NEEDS_DECISION" || verdict === "OBSOLETE_IN_V13")) {
            w.item.quote = { text: reason, role: "Verdict" };
          }
        }
        break;
      }
      case "reviewer.downgraded": {
        if (!w) break;
        const to = str(data.verdict) ?? /downgraded to (\w+)/.exec(line.sentence)?.[1];
        if (isVerdict(to)) w.downgradedTo = to;
        const said = str(data.reviewer_note) ?? quotedIn(line.sentence);
        if (said) w.item.quote = { text: said, role: "Reviewer" };
        break;
      }
      case "port.needs_decision": {
        // The Porter stopped: the item's verdict is NEEDS_DECISION whatever the Verdict read, and the Porter's reason is the quote.
        if (!w) break;
        w.downgradedTo = "NEEDS_DECISION";
        const said = str(data.reason) ?? line.sentence.replace(/^\d+: /, "");
        if (said) w.item.quote = { text: said, role: "Porter" };
        break;
      }
      case "port.already_fixed": {
        // The proof rewritten after the Porter found it wrong passes on the pin: the item is ALREADY_FIXED.
        if (!w) break;
        w.downgradedTo = "ALREADY_FIXED";
        w.item.testSaid = "passes";
        w.item.proofRewritten = true;
        break;
      }
      case "base.run": {
        const said = str(data.test_said);
        if (w && (said === "fails" || said === "passes")) w.item.testSaid = said;
        const error = str(data.base_error);
        if (w && error) w.item.baseError = error;
        break;
      }
      case "sweep.disagree":
        if (w) w.item.sweep = { result: "disagree" };
        break;
      case "proof.disagree":
        if (w) w.item.disagree = { reading: str(data.reason) ?? "" };
        break;
      case "proof.rewritten":
        if (w) {
          w.item.proofRewritten = true;
          w.item.kept = num(data.kept) ?? w.item.kept;
          w.item.values = num(data.values) ?? w.item.values;
        }
        break;
      case "port.ready":
        if (w) {
          const copy = num(data.copy_pr) ?? Number(/#(\d+)/.exec(line.sentence)?.[1] ?? "NaN");
          if (Number.isFinite(copy)) w.item.copyPr = copy;
          w.pushedHead = str(data.head_sha);
        }
        break;
      case "gate.passed":
        if (w) {
          // A pass is for the head the gate read. When the line names it and it is not the head last pushed, it counts for nothing.
          const read = str(data.head_sha);
          if (read === undefined || w.pushedHead === undefined || read === w.pushedHead) {
            w.gatePassed = { try: num(data.gate_tries) ?? Number(/try (\d+)/.exec(line.sentence)?.[1] ?? w.failed.length + 1) };
          }
        }
        break;
      case "gate.failed":
        if (w) {
          w.gatePassed = undefined;
          w.pushedHead = str(data.head_sha) ?? w.pushedHead;
          w.failed.push(failedScan(data, w.failed.length + 1));
        }
        break;
      case "gate.parked":
        if (w) {
          // A park on a failed gate is a failed scan too: the last try has no `gate.failed` line of its own.
          const scan = failedScan(data, w.failed.length + 1);
          const failed = str(data.condition) !== undefined || Array.isArray(data.conditions);
          if (failed && !w.failed.some((g) => g.try === scan.try)) w.failed.push(scan);
          w.parked = true;
          const gateLeg = legName(line.leg);
          if (gateLeg !== "" && w.item.parkedAt === undefined) w.item.parkedAt = { leg: gateLeg, step: null };
        }
        break;
      case "leg.left":
        if (w) {
          const step = str(data.step) ?? "its next step";
          // Step 0 of the next night closes a merge attempt that did not reach its merge step: it is not carried, the
          // next night's ticks decide again. One that merged goes on with its issue edit.
          const mergeLeg = /^merge(-\d+)?$/.test(legName(line.leg));
          if (data.next === "recheck" || (data.next === undefined && mergeLeg && step !== "issue_edit")) {
            w.item.recheck = `The night ended before ${step}. Re-checked next night against that night's ticks.`;
          } else if (data.reason === "last_stretch") {
            w.item.carriedOver = `No repair starts in the last ${num(data.minutes) ?? 30} minutes.`;
          } else {
            w.item.carriedOver = `The night ended before ${step}.`;
          }
        }
        break;
      case "tirion.stopped":
        if (w) w.item.carriedOver = `Tirion was stopped at ${str(data.step) ?? "its step"} at the end of the night.`;
        break;
      case "item.parked":
        if (w) {
          w.stopped = true;
          w.item.parkedReason = line.sentence.replace(/^\d+: /, "");
          w.item.parkedAt = { leg: legName(str(data.leg_id) ?? line.leg), step: str(data.step) ?? null };
        }
        break;
      case "merged":
        if (w) {
          w.merged = true;
          const by = str(data.merged_by) === "one-run box" || line.sentence.includes("one-run box") ? "one-run box" : "tick";
          w.item.mergedBy = by;
          mergedOrder.push({ pr: w.item.pr, by, at: Date.parse(line.t) });
        }
        break;
      case "merge.conflict":
        if (w) {
          w.item.mergeConflict = true;
          w.item.mergeStopped = "conflict";
        }
        break;
      case "examiner.blocked":
        if (w) {
          w.held = true;
          // A blocked port stops at its leg: it is listed under Parked with that stage and the Examiner's words, and offered a retry.
          if (w.item.parkedAt === undefined) w.item.parkedAt = { leg: legName(line.leg), step: null };
          w.item.parkedReason ??= line.sentence.replace(/^\d+: /, "");
          w.item.fixturesOutside = num(data.render_outside) ?? w.item.fixturesOutside;
          const check = str(data.check);
          if (check !== undefined || data.reason !== undefined) {
            w.item.blockedBy = { check: check ?? "Examiner", reason: str(data.reason) ?? "" };
          } else {
            const type = /outside (.+?)\.$/.exec(line.sentence)?.[1];
            if (type) w.item.diagramType = type;
          }
        }
        break;
      case "intake.refused": {
        const refusedPr = num(data.pr);
        if (refusedPr !== undefined) refused.push({ pr: refusedPr, reason: str(data.reason) ?? "" });
        break;
      }
      case "readback":
        readback = {
          tickedRead: num(data.ticked_read) ?? 0,
          ticksOffered: num(data.ticks_offered) ?? 0,
          tickTime: str(data.tick_time) ?? "",
          // `prev: null` is how the worker says no earlier report exists. A ledger without the field names one in its sentence.
          ...(data.prev === null ? { noEarlier: true } : {}),
          ...(typeof data.unread === "string" ? { unread: data.unread } : {}),
          ...(Array.isArray(data.notes) ? { notes: data.notes.filter((n): n is string => typeof n === "string") } : {}),
          mergedByTick: [],
          mergedByBox: [],
        };
        prevFromLine = /on the (.+?) report/.exec(line.sentence)?.[1];
        break;
      case "queue.changed": {
        const added = num(data.queue_new) ?? 0;
        const list = Array.isArray(data.new_prs) ? data.new_prs.filter((v): v is number => typeof v === "number") : [];
        queue = { added, left: num(data.queue_left) ?? 0, addedPrs: list };
        break;
      }
      case "kill": {
        const planned = data.planned !== false;
        const step = str(data.inflight_step) ?? "";
        if (!planned) {
          unplanned = {
            count: unplanned.count + 1,
            firstHm: unplanned.firstHm ?? hm(line.t),
            firstStep: unplanned.firstStep ?? step,
            resumed: unplanned.resumed,
          };
        } else if (!kill) {
          kill = {
            hms: str(data.kill_hms) ?? line.t.slice(11, 19),
            item: pr,
            step,
            planned,
            stepsRedone: num(data.steps_redone) ?? Number(/redone: (\d+)/.exec(line.sentence)?.[1] ?? "0"),
            tirionLostMin: num(data.tirion_lost_min) ?? 0,
          };
        }
        break;
      }
      case "resume":
        if (kill && kill.resumeHms === undefined) {
          kill.resumeHms = str(data.resume_hms) ?? line.t.slice(11, 19);
          kill.downS = num(data.down_s);
        }
        if (unplanned.count > 0) unplanned = { ...unplanned, resumed: true };
        break;
      case "tirion.adopted":
        adoptedMin = (adoptedMin ?? 0) + (num(data.adopted_min) ?? 0);
        break;
      case "tirion.wasted": {
        wasted.count += 1;
        const minutes = num(data.minutes) ?? Number(/after (\d+(?:\.\d+)?) min/.exec(line.sentence)?.[1] ?? "0");
        wasted.minutes += minutes;
        break;
      }
      case "window.wait": {
        const minutes = num(data.window_wait_min) ?? Number(/waited (\d+) min/.exec(line.sentence)?.[1] ?? "0");
        windowWait = { minutes };
        break;
      }
      case "cap.reached":
        capReached = true;
        break;
      case "run.end":
        runEnd = line;
        notReachedCount = num(data.not_reached);
        notReachedPrs = numbers(data.not_reached_prs);
        tickedPrs = numbers(data.not_reached_ticked);
        retriedPrs = numbers(data.not_reached_retried);
        break;
      default:
        break;
    }
  }
  if (kill && adoptedMin !== undefined) kill.adoptedMin = adoptedMin;

  // Facts from outside the ledger lines, then the end-of-run rules for each item.
  const factKeys = new Map<number, Set<string>>();
  // Tonight's queue: every item the ledger names, and every item the context lists. Without a list, every item counts.
  const inQueue = new Set<number>([...works.keys(), ...(context.items ?? []).map((facts) => facts.pr)]);
  // A night run for one pull request says nothing about the rest of the queue: every item counts as queued.
  const keepAll = context.onlyPr !== undefined;
  const queued = (pr: number): boolean => keepAll || context.items === undefined || inQueue.has(pr);
  for (const facts of context.items ?? []) {
    const w = work(facts.pr);
    const defined = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
    Object.assign(w.item, defined);
    factKeys.set(facts.pr, new Set(Object.keys(defined)));
  }
  const superseded: Superseded[] = [];
  applyStored(works, work, factKeys, stored, queued, superseded, keepAll);

  const sorted = [...refused].sort((a, b) => a.pr - b.pr);
  const times = lines.map((line) => Date.parse(line.t));
  const startIso = lines.length ? (lines[times.indexOf(Math.min(...times))] as LedgerLine).t : "";
  const lastIso = lines.length ? (lines[times.indexOf(Math.max(...times))] as LedgerLine).t : "";
  const endIso = runEnd?.t ?? lastIso;
  const account = lines.length ? accountTime(lines, startIso, endIso) : null;
  const timeMinutes: MinutesByState = account?.total ?? { tirion: 0, tests: 0, review: 0, waiting: 0, down: 0, window: 0, idle: 0 };

  for (const w of works.values()) {
    const item = w.item;
    const given = factKeys.get(item.pr) ?? new Set<string>();
    const misread = item.verdictRead === "ALREADY_FIXED" && item.testSaid === "fails";
    if (!given.has("verdict")) {
      // A port the Examiner blocked keeps its verdict: it stopped at a stage, it is not a question for the owner.
      item.verdict = w.downgradedTo ?? (misread ? "VALID_TO_PORT" : item.verdictRead);
    }
    if (item.verdictRead === undefined) item.verdictRead = item.verdict;
    // A port that asked again and has no pull request to show for the answer is a new question, still the owner's.
    if (w.downgradedTo === "NEEDS_DECISION" && item.copyPr === undefined) delete item.answered;
    item.readingOnly = item.verdict !== undefined && item.testSaid === undefined;
    if (!given.has("gate")) {
      item.gate = [...w.failed];
      if (w.parked) item.gateStatus = "parked";
      else if (w.gatePassed !== undefined) {
        item.gate.push({ try: w.gatePassed.try, status: "passed" });
        item.gateStatus = "passed";
      }
      item.gateTries = item.gate.length;
    }
    if (!given.has("state")) {
      item.state = w.merged ? "merged" : w.closed ? "closed" : w.parked || w.stopped || w.held ? "parked" : item.copyPr !== undefined ? "open" : "not_ported";
    }
    if (item.fixturesOutside > 0 && !w.held && !given.has("state") && item.state === "not_ported") item.state = "held";
    if (account && !given.has("minutes")) {
      const byState = account.byItem[item.id];
      // An item's own time is work and waiting on it; a window wait, a down spell or idleness is the run's.
      if (byState) item.minutes = wholeMinutes(byState.tirion + byState.tests + byState.review + byState.waiting);
    }
  }

  const items = [...works.values()].map((w) => w.item).sort((a, b) => a.pr - b.pr);
  for (const item of items) if (tickedPrs.includes(item.pr)) item.tickedNotReached = retriedPrs.includes(item.pr) ? "retry" : "port";
  // Tonight's figures count what tonight's ledger (or the context) says, never a fact the store carried over.
  const from = (i: SummaryItem): Work["stored"] => works.get(i.pr)!.stored;
  const checked = items.filter((i) => i.verdict !== undefined && !from(i).verdict);
  const ported = items.filter((i) => i.copyPr !== undefined && !from(i).copyPr);
  const scanTries = items.filter((i) => i.copyPr !== undefined && i.gateTries > 0 && !from(i).gate);
  const failedScans = items.flatMap((i) => i.gate.filter((g) => g.status === "failed"));
  const overCap = items.filter((i) => i.state === "over_cap");
  const notReached = context.notReached?.length ? context.notReached : notReachedPrs;

  const counts = {
    checked: checked.length,
    ported: ported.length,
    merged: items.filter((i) => i.state === "merged" && !from(i).merged).length,
    validToPort: checked.filter((i) => i.verdict === "VALID_TO_PORT").length,
    needsDecision: checked.filter((i) => i.verdict === "NEEDS_DECISION").length,
    alreadyFixed: checked.filter((i) => i.verdict === "ALREADY_FIXED").length,
    obsolete: checked.filter((i) => i.verdict === "OBSOLETE_IN_V13").length,
    readingOnly: checked.filter((i) => i.readingOnly).length,
    gateScanned: scanTries.length,
    gateFirstPass: scanTries.filter((i) => i.gate[0]?.status === "passed").length,
    gateGreen: scanTries.filter((i) => i.gateStatus === "passed").length,
    gateParked: items.filter((i) => i.gateStatus === "parked").length,
    overCap: overCap.length,
    sonarNewIssues: sum(items.map(newIssueCount)),
    securityHotspots: sum(failedScans.flatMap((g) => conditionsOf(g).filter((c) => /hotspot/i.test(c.condition))).map((c) => Number(c.value) || 0)),
    notReached: notReachedCount ?? notReached.length,
    afterPin: context.afterPin ?? 0,
  };
  // The headline counts what stands among tonight's queue, whatever night did it.
  const queueIds = new Set((context.items ?? []).map((facts) => facts.pr));
  const counted = context.items === undefined || keepAll ? items : items.filter((i) => queueIds.has(i.pr));
  const standing = {
    of: Math.max(context.queueTotal, counted.length),
    verdict: counted.filter((i) => i.verdict !== undefined).length,
    ported: counted.filter((i) => i.copyPr !== undefined).length,
    merged: counted.filter((i) => i.state === "merged").length,
  };

  const prevDate = context.prevDate ?? prevFromLine;
  if (readback) {
    mergedOrder.sort((a, b) => a.at - b.at);
    readback.mergedByTick = mergedOrder.filter((m) => m.by === "tick").map((m) => m.pr);
    readback.mergedByBox = mergedOrder.filter((m) => m.by === "one-run box").map((m) => m.pr);
  }

  const boxes = chooseBoxes(items, context, notReached.length > 0 || (notReachedCount ?? 0) > 0, capReached, queued);

  const dated = checked.filter((i) => i.openedDate !== undefined);
  const timed = checked.filter((i) => i.minutes !== undefined && i.minutes > 0);
  const pick = (list: SummaryItem[], better: (a: SummaryItem, b: SummaryItem) => boolean): number | undefined =>
    list.length ? list.reduce((a, b) => (better(b, a) ? b : a), list[0]!).pr : undefined;

  const runMinutes = wholeMinutes(sum(TIME_STATES.map((s) => timeMinutes[s])));
  return {
    runId: context.runId,
    reportDate: dayLabel(context.runId, false),
    prevDate,
    startedHm: startIso ? hm(startIso) : "",
    endedHm: runEnd ? (str(runEnd.data.ended_hm) ?? hm(runEnd.t)) : lastIso ? hm(lastIso) : "",
    finished: runEnd !== undefined,
    queueTotal: context.queueTotal,
    queue,
    counts,
    items,
    refused: sorted,
    notReached,
    boxes,
    mergeCap: context.mergeCap,
    mergeCapNext: context.mergeCapNext,
    nextStartHm: context.nextStartHm,
    nextDate: context.nextDate,
    readback,
    kill,
    plugNotPulled: context.plugNotPulled,
    unplannedStops: unplanned,
    windowWait,
    wasted,
    runMinutes,
    timeMinutes,
    timeline: pickTimeline(lines),
    pairPr: context.pairPr,
    superseded: superseded.sort((a, b) => a.pr - b.pr),
    outside: [...(context.outside ?? [])],
    standing,
    oldest: pick(dated, (a, b) => (a.openedDate as string) < (b.openedDate as string)),
    longest: pick(timed, (a, b) => (a.minutes as number) > (b.minutes as number)),
    quickest: pick(timed, (a, b) => (a.minutes as number) < (b.minutes as number)),
  };
}

/**
 * The boxes to offer, and which stay unfolded. Boxes are listed by kind, then by number. When there
 * are more than seven, one box of each kind is shown first and then the rest in turn, so no kind
 * is folded away entirely while another has several showing.
 */
/** The merge stops that need the port made again: everything else leaves the merge to be offered again. */
const PORT_AGAIN: readonly MergeStop[] = ["conflict", "proof_failed", "head_changed"];

function chooseBoxes(items: readonly SummaryItem[], context: RunContext, moreToDo: boolean, capReached: boolean, queued: (pr: number) => boolean = () => true): Box[] {
  const offered: Box[] = [];
  const add = (kind: BoxKind, pr: number | null): void => {
    const item = pr === null || !HEAD_BOX_KINDS.includes(kind) ? undefined : items.find((i) => i.pr === pr);
    const head = item ? headOf(item.id) : undefined;
    offered.push({ kind, pr, ...(head === undefined ? {} : { head }), shown: false });
  };
  const stopped = (i: SummaryItem): boolean => i.mergeConflict === true || (i.mergeStopped !== undefined && PORT_AGAIN.includes(i.mergeStopped));
  // Only an open copy pull request whose last merge attempt did not stop is offered a merge. A proof that ran out of
  // time or did not run on the trial merge showed nothing against the port, so its merge is offered again.
  for (const i of items) if (i.state === "open" && i.copyPr !== undefined && !stopped(i)) add("merge", i.pr);
  // The boxes below act only on an item in tonight's queue: once its upstream pull request closes, they are not offered.
  // A parked item is offered a retry, never a port-anyway: its port already started and stopped at a stage.
  // A question the owner already answered is never asked again.
  const unasked = (i: SummaryItem): boolean => queued(i.pr) && i.answered === undefined && i.copyPr === undefined && i.state !== "parked";
  for (const i of items) if (unasked(i) && i.verdict === "NEEDS_DECISION") add("port-anyway", i.pr);
  for (const i of items) if (unasked(i) && i.sweep?.result === "disagree") add("sweep-port", i.pr);
  // A parked item, a port whose merge stopped, and one whose verdict could not be read or that no test could check, is
  // offered "Try again"; the last two never a port-anyway.
  const retry = (i: SummaryItem): boolean =>
    i.state === "parked" || (stopped(i) && i.state !== "merged" && i.state !== "closed") || (i.verdict === undefined && (i.notJudged !== undefined || i.notChecked !== undefined));
  for (const i of items) if (queued(i.pr) && retry(i)) add("retry", i.pr);
  // A tick no leg was run for is offered again, as the kind it was, when nothing above offers the item a port or a retry.
  for (const i of items) {
    if (!i.tickedNotReached || offered.some((b) => b.pr === i.pr && b.kind !== "merge")) continue;
    add(i.tickedNotReached === "port" && i.verdict === "NEEDS_DECISION" ? "port-anyway" : i.tickedNotReached === "port" && i.sweep?.result === "disagree" ? "sweep-port" : "retry", i.pr);
  }
  const waiting = items.some((i) => i.verdict === "VALID_TO_PORT" && i.state !== "merged");
  if (context.mergeCap > 0 && (waiting || moreToDo)) add("own-merges", null);
  if (capReached || items.some((i) => i.state === "over_cap")) add("cap", null);

  const rounds = new Map<BoxKind, Box[]>();
  for (const box of offered) rounds.set(box.kind, [...(rounds.get(box.kind) ?? []), box]);
  let shown = 0;
  let round = 0;
  while (shown < MAX_SHOWN_BOXES) {
    let any = false;
    for (const kind of BOX_KINDS) {
      const box = rounds.get(kind)?.[round];
      if (!box) continue;
      any = true;
      if (shown < MAX_SHOWN_BOXES) {
        box.shown = true;
        shown += 1;
      }
    }
    if (!any) break;
    round += 1;
  }
  return offered;
}

// ---------------------------------------------------------------------------------------------
// The issue

export interface ReportImages {
  /** The strip PNG for the timeline fold. */
  stripUrl: string | null;
  /** The two-panel picture of the pair item. Without it the pair lines are left out. */
  pairUrl?: string;
}

export interface Issue {
  title: string;
  body: string;
}

export type StateWord = "Did not finish" | "Stopped early" | "Queue empty" | "Needs you" | "Nothing needs you";

/**
 * Text from the ledger or a role goes into Markdown, so nothing in it may open a tag, hide a marker, plant a box or
 * start a line of its own. Every piece of upstream or role text in the issue goes through this one function.
 */
function esc(text: string): string {
  return issueText(text);
}

/** The same for text that goes inside a code span. */
function escCode(text: string): string {
  return issueText(text, { inCode: true });
}

function list(values: readonly string[]): string {
  return values.length < 2 ? values.join("") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function word(count: number): string {
  return count === 0 ? "none" : String(count);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function copyLabel(item: SummaryItem): string {
  return item.copyPr === undefined ? String(item.pr) : `${item.pr} (#${item.copyPr})`;
}

export function stateWord(summary: LedgerSummary): StateWord {
  if (!summary.finished) return "Did not finish";
  if (summary.unplannedStops.count > 0 && summary.unplannedStops.resumed) return "Stopped early";
  if (summary.queueTotal === 0) return "Queue empty";
  return summary.boxes.length > 0 ? "Needs you" : "Nothing needs you";
}

function decisionsSentence(count: number): string {
  if (count === 0) return "No decisions today.";
  return count === 1 ? "1 decision is yours." : `${count} decisions are yours.`;
}

function leadLine(s: LedgerSummary, state: StateWord): string {
  if (state === "Queue empty") return "**Nothing was waiting.**";
  const c = s.counts;
  const head =
    state === "Did not finish" || state === "Stopped early"
      ? `Stopped at ${s.endedHm}. ${decisionsSentence(s.boxes.length)}`
      : decisionsSentence(s.boxes.length);
  const st = s.standing ?? { of: s.queueTotal, verdict: c.checked, ported: c.ported, merged: c.merged };
  const unreached = s.items.filter((i) => i.tickedNotReached).length;
  const again =
    unreached === 0 ? "" : unreached === 1 ? " 1 ticked port was not reached, so its box is offered again." : ` ${unreached} ticked ports were not reached, so their boxes are offered again.`;
  return (
    `**${head}** Of the ${plural(st.of, "pull request", "pull requests")} stranded by v13, ${st.verdict} ${st.verdict === 1 ? "has" : "have"} a verdict ` +
    `(${c.checked} new tonight), ${st.ported} ${st.ported === 1 ? "was" : "were"} ported and ${st.merged} merged.${again}`
  );
}

function byPr(s: LedgerSummary, pr: number | null): SummaryItem | undefined {
  return pr === null ? undefined : s.items.find((i) => i.pr === pr);
}

/** A diagram type worth printing: the ledger and the store write `unknown` for one nobody could name, which the report leaves out. */
function namedType(type: string | undefined): string | undefined {
  return type === undefined || type.trim() === "" || type.trim().toLowerCase() === "unknown" ? undefined : type;
}

function boxText(s: LedgerSummary, box: Box): string {
  const it = byPr(s, box.pr);
  const pr = box.pr ?? 0;
  const named = namedType(it?.diagramType);
  const type = named === undefined ? undefined : esc(named);
  switch (box.kind) {
    case "merge": {
      const inside = [it?.copyPr === undefined ? "" : `#${it.copyPr}`, type ?? ""].filter((part) => part !== "").join(", ");
      const head = inside ? `Merge ${pr} (${inside}).` : `Merge ${pr}.`;
      let kept = "";
      if (it?.kept !== undefined && it.values !== undefined) {
        const first = it.proofRewritten ? it.changedValues[0] : undefined;
        const change = first ? `, ${esc(first.name)} ${esc(String(first.new))} (was ${esc(String(first.old))})` : "";
        kept = ` ${it.kept} of ${it.values} values kept${change}.`;
      }
      const gate = it && it.gateTries > 1 ? ` SonarQube passed it on try ${it.gateTries}.` : "";
      const unticked = it?.carriedFrom ? ` Unticked on ${esc(it.carriedFrom)}.` : "";
      const last =
        it?.mergeStopped === "proof_timed_out"
          ? " Last time its proof did not finish on the base branch."
          : it?.mergeStopped === "proof_not_run"
            ? " Last time its proof did not run on the base branch."
            : "";
      return `${head}${kept}${gate}${unticked}${last}`;
    }
    case "port-anyway": {
      const head = `Port ${pr}${type ? ` (${type})` : ""} anyway`;
      if (it && it.state === "held") return `${head}. Held, below.`;
      const question = it?.quote ? questionOf(it.quote.text) : "";
      return question === "" ? `${head}.` : `${head}: ${question}`;
    }
    case "sweep-port": {
      const said = it?.sweep?.said?.split(" (checked")[0];
      const sweep = said ? `Mermaid's sweep says "${esc(said)}".` : "Mermaid's sweep says it is fixed.";
      return `Port ${pr}${type ? ` (${type})` : ""}. ${sweep} The contributor's test still fails.`;
    }
    case "retry":
      if (it?.mergeStopped === "conflict" || it?.mergeConflict === true) return `Port ${pr} again. It conflicts with the base branch after an earlier merge.`;
      if (it?.mergeStopped === "proof_failed") return `Port ${pr} again. Its proof failed on the base branch, so it was not merged.`;
      if (it?.mergeStopped === "head_changed") return `Port ${pr} again. Its port branch has a new head, so it was not merged.`;
      if (it?.notJudged !== undefined && it.state !== "parked") return `Try ${pr} again. Not judged, below.`;
      if (it?.notChecked !== undefined && it.state !== "parked") return `Try ${pr} again. Not checked, below.`;
      if (it?.tickedNotReached && it.state !== "parked") return `Try ${pr} again. Not reached, below.`;
      return `Try ${pr} again. Parked, below.`;
    case "own-merges":
      return `Let the next run merge up to ${s.mergeCap} of its own ports: every contributor's value kept, all three checks green.`;
    case "cap": {
      const over = s.items.filter((i) => i.state === "over_cap").map(copyLabel);
      const tail = over.length ? ` ${list(over)} passed and waited over the cap.` : "";
      return `Raise the merge cap from ${s.mergeCap} to ${s.mergeCapNext}.${tail}`;
    }
  }
}

/**
 * The first sentence of a text, read in one pass: it ends at `.`, `!` or `?` outside a code span, followed by white space
 * and a capital letter (or the end of the text), so `schedule.ts:203` or `e.g. this` do not end it.
 */
export function firstSentenceOf(text: string): string {
  const flat = lines(text).join(" ").trim();
  let inCode = false;
  for (let at = 0; at < flat.length; at += 1) {
    const ch = flat[at]!;
    if (ch === "`") inCode = !inCode;
    if (inCode || (ch !== "." && ch !== "!" && ch !== "?")) continue;
    let next = at + 1;
    if (next < flat.length && !isSpace(flat[next]!)) continue;
    while (next < flat.length && isSpace(flat[next]!)) next += 1;
    const after = flat[next];
    if (after === undefined || (after.toUpperCase() === after && after.toLowerCase() !== after)) return flat.slice(0, at + 1);
  }
  return flat;
}

/** The most characters a box's question may take: a longer one is cut at a sentence end or a word boundary and ends in "…". */
export const MAX_QUESTION_CHARS = 240;

/** The question a port-anyway box asks: the first sentence of the reason, without the Porter's lead-in, cleaned. */
function questionOf(text: string): string {
  const lead = "The port needs a decision:";
  const trimmed = text.trim();
  const body = trimmed.startsWith(lead) ? trimmed.slice(lead.length) : trimmed;
  const first = firstSentenceOf(body);
  const cut = cutText(first, MAX_QUESTION_CHARS);
  const sentence = esc(cut);
  if (sentence === "") return "";
  // A cut question ends in "…" and needs no full stop after it.
  return cut !== first || /[.!?]$/.test(sentence) ? sentence : `${withoutStop(sentence)}.`;
}

/** What follows `fb:` in a box's hidden marker: the run id, the kind and, for a box about one pull request, its number. */
export function boxId(runId: string, box: Pick<Box, "kind" | "pr" | "head">): string {
  const head = box.head !== undefined && box.pr !== null && HEAD_BOX_KINDS.includes(box.kind) ? `@${box.head}` : "";
  return `${runId}:${box.kind}${box.pr === null ? "" : `:${box.pr}`}${head}`;
}

/** The upstream head in an item id such as `pr:7035@6f071ef`, or undefined when the id names none. */
export function headOf(id: string): string | undefined {
  return /@([0-9a-f]{7,40})$/.exec(id)?.[1];
}

/** The box as a task-list line, ending in its hidden id. */
function boxLine(s: LedgerSummary, box: Box): string {
  return `- [ ] ${boxText(s, box)} <!-- fb:${boxId(s.runId, box)} -->`;
}

function misreadPrs(s: LedgerSummary): number[] {
  return s.items.filter((i) => i.verdictRead === "ALREADY_FIXED" && i.testSaid === "fails").map((i) => i.pr);
}

interface Bucket {
  label: string;
  text: string;
  empty: boolean;
}

/** `duplicated lines in new code (5.2%, needs 3%)`, one for each failed condition of a scan. */
function conditionClause(g: GateScan): string {
  return list(
    conditionsOf(g).map((c) => (c.value && c.threshold ? `${esc(c.condition)} (${esc(c.value)}, needs ${esc(c.threshold)})` : esc(c.condition))),
  );
}

function failedSentence(scans: readonly GateScan[]): string {
  const last = scans[scans.length - 1]!;
  const clause = conditionClause(last);
  if (scans.length === 1) return clause === "" ? "SonarQube failed it." : `SonarQube failed it on ${clause}.`;
  const failed = `SonarQube failed it ${scans.length} times`;
  if (clause === "") return `${failed}.`;
  const [only] = conditionsOf(last);
  const same = scans.every((g) => conditionsOf(g).length === 1 && conditionsOf(g)[0]!.condition === only!.condition);
  return same && only!.value && only!.threshold
    ? `${failed} on ${esc(only!.condition)}, last ${esc(only!.value)}, needs ${esc(only!.threshold)}.`
    : `${failed}. The last scan failed it on ${clause}.`;
}

function parkedText(parked: readonly SummaryItem[]): string {
  const failed = (i: SummaryItem): GateScan[] => i.gate.filter((g) => g.status === "failed");
  const isCoverage = (i: SummaryItem): boolean => {
    const conditions = failed(i).flatMap(conditionsOf);
    return conditions.length > 0 && conditions.every((c) => /coverage/i.test(c.condition));
  };
  if (parked.length >= 2 && parked.every(isCoverage)) {
    return `${list(parked.map(copyLabel))}, coverage short on each.`;
  }
  return parked
    .map((i) => {
      const scans = failed(i);
      const last = scans[scans.length - 1];
      if (scans.length === 0) return i.parkedReason ? `${copyLabel(i)}. ${esc(i.parkedReason)}` : `${copyLabel(i)}.`;
      if (scans.length > 1 && isCoverage(i)) {
        return (
          `${copyLabel(i)}. Its new-code coverage went ${scans.map((g) => esc(conditionsOf(g)[0]?.value ?? "")).join(", ")} ` +
          `on ${scans.length} SonarQube scans. It needs ${esc(conditionsOf(last!)[0]?.threshold ?? "")}.`
        );
      }
      return `${copyLabel(i)}. ${failedSentence(scans)}`;
    })
    .join(" ");
}

function buckets(s: LedgerSummary): Bucket[] {
  const parked = s.items.filter((i) => i.state === "parked");
  const held = s.items.filter((i) => i.fixturesOutside > 0 || i.blockedBy !== undefined);
  const rewritten = s.items.filter((i) => i.proofRewritten && !i.carriedFrom);
  const boxed = new Set(s.boxes.filter((b) => b.kind === "merge").map((b) => b.pr));
  const lost: string[] = [];
  if (s.wasted.count > 0) {
    lost.push(
      `${wholeMinutes(s.wasted.minutes)} Tirion minutes on ${plural(s.wasted.count, "attempt", "attempts")} that ended with nothing`,
    );
  }
  if (s.windowWait) lost.push(`${s.windowWait.minutes} min to the Claude window`);
  const unplanned = s.unplannedStops;
  return [
    { label: "Parked", text: parkedText(parked), empty: parked.length === 0 },
    {
      label: "Held",
      text: held
        .map((i) =>
          i.blockedBy && i.fixturesOutside === 0
            ? `${i.pr}. The Examiner's ${esc(i.blockedBy.check)} check failed. ${esc(i.blockedBy.reason)}`.trim()
            : `${i.pr}. Its port changed ${i.fixturesOutside} fixtures outside ${esc(namedType(i.diagramType) ?? "its diagram type")}.`,
        )
        .join(" "),
      empty: held.length === 0,
    },
    {
      label: "Rewritten",
      text:
        rewritten.length === 1 && rewritten[0]
          ? `${rewritten[0].pr}, ${boxed.has(rewritten[0].pr) ? "its box shows the change" : "held for a tick"}.`
          : `${list(rewritten.map((i) => String(i.pr)))}, ${rewritten.every((i) => boxed.has(i.pr)) ? "their boxes show the change" : "held for a tick"}.`,
      empty: rewritten.length === 0,
    },
    {
      label: "Lost",
      text: lost.length === 2 ? `${lost[0]}, and ${lost[1]}.` : `${lost[0] ?? ""}.`,
      empty: lost.length === 0,
    },
    { label: "Not reached", text: `${s.counts.notReached}.`, empty: s.counts.notReached === 0 },
    {
      label: "Unplanned stops",
      text: unplanned.count === 0 ? "none." : `${unplanned.count}, the first at ${esc(unplanned.firstHm ?? "")} during ${esc(unplanned.firstStep ?? "a step")}.`,
      empty: unplanned.count === 0,
    },
  ];
}

function wentWrong(s: LedgerSummary): string[] {
  const all = buckets(s);
  const misread = misreadPrs(s).map(String);
  let admission: string | undefined;
  let dropped: string | undefined;
  if (misread.length === 1) {
    admission = `The first reading was wrong once: it called ${misread[0]} already fixed, and the contributor's test still failed.`;
  } else if (misread.length === 2) {
    admission = `The first reading was wrong twice: it called ${list(misread)} already fixed, and both contributors' tests still failed.`;
  } else if (misread.length > 2) {
    admission = `The first reading was wrong ${misread.length} times: it called ${list(misread)} already fixed, and every contributor's test still failed.`;
  } else {
    // The worst non-empty bucket, an unplanned stop first, moves up as the admission.
    const order = ["Unplanned stops", "Parked", "Held", "Rewritten", "Lost", "Not reached"];
    const worst = order.map((label) => all.find((b) => b.label === label)).find((b) => b && !b.empty);
    if (worst) {
      admission = `${worst.label}: ${worst.text}`;
      dropped = worst.label;
    }
  }
  if (admission === undefined && all.every((b) => b.empty)) return ["Nothing."];
  const lines: string[] = [];
  if (admission !== undefined) lines.push(admission, "");
  for (const b of all) {
    if (b.label === dropped) continue;
    if (b.empty && b.label !== "Unplanned stops") continue;
    lines.push(`**${b.label}:** ${b.text}`);
  }
  return lines;
}

function secondsBetween(from: string, to: string): number {
  const toSeconds = (hms: string): number => {
    const [h = 0, m = 0, sec = 0] = hms.split(":").map(Number);
    return h * 3600 + m * 60 + sec;
  };
  return (toSeconds(to) - toSeconds(from) + 86400) % 86400;
}

/** The words between the first `(` of a line and its last `)`, as `/\((.+)\)/` reads them, or undefined. */
export function inParentheses(text: string): string | undefined {
  for (const line of lines(text)) {
    const open = line.indexOf("(");
    const close = line.lastIndexOf(")");
    if (open >= 0 && close > open + 1) return line.slice(open + 1, close);
  }
  return undefined;
}

function plugLine(k: KillFacts): string {
  const inside = inParentheses(k.step);
  const where = esc(inside ? `a ${inside}` : k.step || "a step");
  const head = `Plug pulled at ${esc(k.hms)}${k.planned ? " as planned" : ""}, during ${where}${k.item === undefined ? "" : ` on ${esc(String(k.item))}`}.`;
  if (k.resumeHms === undefined) return `${head} It did not come back before the run ended.`;
  const down = k.downS ?? secondsBetween(k.hms, k.resumeHms);
  const redone = k.stepsRedone === 0 ? "nothing redone" : `${plural(k.stepsRedone, "finished step", "finished steps")} redone`;
  const kept = k.adoptedMin ? `, ${k.adoptedMin} finished Tirion minutes kept${k.tirionLostMin > 0 ? `, ${k.tirionLostMin} lost` : ""}` : "";
  return `${head} Back in ${down} s, ${redone}${kept}.`;
}

function readBackLine(s: LedgerSummary): string {
  const r = s.readback;
  if (!r) return "**Read back:** first run, nothing to read.";
  if (r.unread) return `**Read back:** ${esc(r.unread)}`;
  if (r.noEarlier) return "**Read back:** no earlier report.";
  const notes = (r.notes ?? []).map((n) => ` ${esc(n)}`).join("");
  return `${readBackHead(s, r)}${notes}`;
}

function readBackHead(s: LedgerSummary, r: NonNullable<LedgerSummary["readback"]>): string {
  const prev = s.prevDate ?? "previous";
  if (r.tickedRead === 0) return `**Read back:** no boxes ticked on the ${esc(prev)} report. Nothing merged.`;
  const head = `**Read back:** ${r.tickedRead} of ${r.ticksOffered} ticked on the ${esc(prev)} report, at ${esc(r.tickTime)}.`;
  const byTick = r.mergedByTick.map(String);
  const byBox = r.mergedByBox.map(String);
  if (byTick.length && byBox.length) return `${head} Your ticks merged ${list(byTick)}, then the one-run box merged ${list(byBox)}.`;
  if (byTick.length) return `${head} Your ticks merged ${list(byTick)}.`;
  if (byBox.length) return `${head} The one-run box merged ${list(byBox)}.`;
  return head;
}

function queueLine(s: LedgerSummary): string | undefined {
  if (!s.queue) return undefined;
  const prev = s.prevDate ?? "the last report";
  const first = s.queue.addedPrs.slice(0, 3);
  const numbers = s.queue.added > 0 && first.length ? ` (${first.join(" ")})` : "";
  return `**Queue:** ${word(s.queue.added)} new since ${prev}${numbers}, ${word(s.queue.left)} left.`;
}

/** The item's end state in plain words, from a fixed list. */
function endWord(i: SummaryItem): string {
  if (i.state === "merged") return "merged";
  if (i.state === "open") return "open";
  if (i.state === "closed") return "closed";
  if (i.state === "parked") return "parked";
  if (i.state === "held") return "held";
  if (i.state === "over_cap") return "over the cap";
  if (i.verdict === "ALREADY_FIXED") return "already fixed";
  if (i.verdict === "OBSOLETE_IN_V13") return "obsolete";
  if (i.answered) return "not ported";
  return i.readingOnly ? "reading only" : "needs a decision";
}

function extremesLine(s: LedgerSummary): string | undefined {
  const o = byPr(s, s.oldest ?? null);
  const l = byPr(s, s.longest ?? null);
  const q = byPr(s, s.quickest ?? null);
  if (s.counts.checked < 3 || !o || !l || !q) return undefined;
  const tries = l.gateTries > 0 ? ` over ${plural(l.gateTries, "try", "tries")}` : "";
  return (
    `Oldest: ${o.pr}, opened ${dayLabel(o.openedDate ?? "", true)}, ${endWord(o)}. ` +
    `Longest: ${l.pr}, ${l.minutes} min${tries}, ${endWord(l)}. ` +
    `Quickest: ${q.pr}, ${q.minutes} min, ${endWord(q)}.`
  );
}

function firstErrorLine(error: string): string {
  return (lines(error)[0] ?? "").replace(/:$/, "");
}

function pairLines(s: LedgerSummary, images: ReportImages): string[] {
  const pair = byPr(s, s.pairPr ?? null);
  if (!pair || !images.pairUrl) return [];
  const misread = misreadPrs(s);
  let clause = "";
  if (misread.includes(pair.pr)) clause = misread.length === 1 ? ", the one misread" : `, one of the ${misread.length === 2 ? "two" : misread.length} misread`;
  const was = pair.baseError ? ` (was "${esc(firstErrorLine(pair.baseError))}" on v13)` : "";
  const pairType = namedType(pair.diagramType);
  const type = pairType ? ` ${esc(pairType)}` : "";
  return [
    `${pair.pr}${clause}, draws after the port${was}.`,
    "",
    `![${pair.pr}, the contributor's${type} diagram: a parse error at the pin, drawn after the port](${images.pairUrl})`,
  ];
}

// ---- Folds

function fold(summary: string, rows: readonly string[]): string[] {
  return [`<details><summary>${summary}</summary>`, "", ...rows, "", "</details>"];
}

/** A link to a web address from the ledger; an address that could end the link early or hold markup is left out. */
function link(label: string, url: string | undefined): string | undefined {
  return url && /^https?:\/\/[^\s<>`()[\]]+$/.test(url) ? `[${label}](${url})` : undefined;
}

function joinParts(parts: readonly (string | undefined | false)[]): string {
  return parts.filter((p): p is string => typeof p === "string" && p !== "").join(" · ");
}

/** The error with its caret line dropped and a long middle elided. */
function errorText(error: string): string {
  const rows = lines(error).filter((row) => !/^-*\^$/.test(row.trim()));
  if (rows.length > 2) return `${(rows[0] ?? "").replace(/:$/, "")} … ${rows[rows.length - 1] ?? ""}`;
  return rows.join(" ");
}

function readAs(i: SummaryItem): string | undefined {
  if (i.verdictRead === undefined || i.verdictRead === i.verdict) return undefined;
  return i.verdictRead === "ALREADY_FIXED" && i.testSaid === "fails"
    ? `read as ${i.verdictRead}, the test said otherwise`
    : `read as ${i.verdictRead}`;
}

function keptText(i: SummaryItem): string | undefined {
  return i.kept !== undefined && i.values !== undefined ? `values kept ${i.kept} of ${i.values}` : undefined;
}

function titleOf(i: SummaryItem): string | undefined {
  return i.title === undefined ? undefined : esc(i.title);
}

const STATE_WORDS: Record<ItemState, string> = {
  merged: "merged",
  open: "open",
  closed: "closed outside Fresh Branch",
  parked: "parked",
  over_cap: "over the cap",
  held: "held",
  not_ported: "not ported",
};

const MERGE_STOP_WORDS: Record<MergeStop, string> = {
  conflict: "not merged, it conflicts with the base branch",
  proof_failed: "not merged, its proof failed on the base branch",
  proof_timed_out: "not merged, its proof did not finish on the base branch",
  proof_not_run: "not merged, its proof did not run on the base branch",
  head_changed: "not merged, its port branch has a new head",
};

/** The decision file an item's question was answered with. */
function answeredText(i: SummaryItem): string | undefined {
  if (!i.answered) return undefined;
  return i.answered.decision === undefined ? "answered by your tick" : `answered D${i.answered.decision}`;
}

function portedRow(i: SummaryItem): string {
  const failedTries = i.gate.filter((g) => g.status === "failed").map((g) => String(g.try));
  const gate =
    i.gateStatus === "passed"
      ? `SonarQube passed on try ${i.gateTries}`
      : failedTries.length
        ? `SonarQube failed on ${failedTries.length === 1 ? "try" : "tries"} ${list(failedTries)}`
        : undefined;
  return joinParts([
    `${i.pr} → #${i.copyPr} ${STATE_WORDS[i.state]}`,
    i.state === "open" && i.mergeStopped !== undefined ? MERGE_STOP_WORDS[i.mergeStopped] : undefined,
    titleOf(i),
    answeredText(i),
    i.testSaid === "fails" ? "test fails on v13, passes on the port" : undefined,
    readAs(i),
    keptText(i),
    gate,
    i.tirionMin === undefined ? undefined : `${wholeMinutes(i.tirionMin)} min of Tirion`,
    i.authorHandle && `credit \`${escCode(i.authorHandle)}\``,
    link("gate", i.gateUrl),
    link("proof job", i.proofJobUrl),
    link("session", i.sessionUrl),
    link("upstream", i.upstreamUrl),
  ]);
}

function sweepClause(i: SummaryItem): string | undefined {
  if (!i.sweep) return undefined;
  if (i.sweep.result === "disagree") return "the sweep says fixed, waits for a tick";
  return i.sweep.result === "agree" ? "sweep agrees" : "sweep could not be checked";
}

function unportedRow(i: SummaryItem): string {
  const test = i.testSaid === "fails" ? `test fails on v13${i.baseError ? `: "${esc(errorText(i.baseError))}"` : ""}` : undefined;
  return joinParts([
    `${i.pr} not ported`,
    titleOf(i),
    answeredText(i),
    test,
    readAs(i),
    sweepClause(i),
    keptText(i),
    link("receipt", i.receiptUrl),
    link("upstream", i.upstreamUrl),
  ]);
}

function decisionRow(i: SummaryItem): string {
  if (i.disagree) {
    // Both facts: what the tests showed, and what the code reading says.
    const rewritten = i.proofRewritten ? "the contributor's test and a rewritten test pass on v13" : "the contributor's test passes on v13";
    const reading = i.disagree.reading === "" ? "the code reading says the bug is still there" : `the code reading says the bug is still there: "${esc(i.disagree.reading)}" (Verdict)`;
    return joinParts([String(i.pr), titleOf(i), rewritten, reading, link("receipt", i.receiptUrl), link("upstream", i.upstreamUrl)]);
  }
  const test = i.testSaid === "fails" ? "test fails on v13" : i.readingOnly ? "reading only, the test could not run" : undefined;
  let detail: string | undefined;
  if (i.quote) detail = `"${esc(i.quote.text)}" (${i.quote.role})`;
  else if (i.fixturesOutside > 0) {
    const split = Object.entries(i.fixturesOutsideTypes ?? {}).map(([type, n]) => `${n} in ${esc(type)}`);
    detail = `port changes ${i.fixturesOutside} fixtures outside ${esc(namedType(i.diagramType) ?? "its diagram type")}${split.length ? `, ${split.join(", ")}` : ""}`;
  }
  return joinParts([String(i.pr), titleOf(i), test, readAs(i), detail, link("receipt", i.receiptUrl), link("upstream", i.upstreamUrl)]);
}

function fixedRow(i: SummaryItem): string {
  const sweep = i.sweep ? (i.sweep.result === "agree" ? "sweep agrees" : i.sweep.result === "disagree" ? "sweep disagrees" : "sweep could not be checked") : undefined;
  return joinParts([
    String(i.pr),
    titleOf(i),
    i.testSaid === "passes" ? "test passes on v13" : i.readingOnly ? "reading only" : undefined,
    sweep,
    keptText(i),
    link("receipt", i.receiptUrl),
    link("upstream", i.upstreamUrl),
  ]);
}

function obsoleteRow(i: SummaryItem): string {
  return joinParts([
    String(i.pr),
    titleOf(i),
    i.quote && `"${esc(i.quote.text)}" (${i.quote.role})`,
    i.pathsGone !== undefined && i.pathsTouched !== undefined ? `${i.pathsGone} of ${i.pathsTouched} files it changes are gone` : undefined,
    link("receipt", i.receiptUrl),
    link("upstream", i.upstreamUrl),
  ]);
}

function verdictFold(s: LedgerSummary, verdict: Verdict): string[] {
  // An item whose question the owner answered is work to port, not a question: it is listed with the ports, as is one
  // with a copy pull request and no verdict line this night.
  const heading = (i: SummaryItem): Verdict | undefined => {
    if (i.verdict === "NEEDS_DECISION" && i.answered) return "VALID_TO_PORT";
    return i.verdict ?? (i.copyPr === undefined ? undefined : "VALID_TO_PORT");
  };
  const rows = s.items.filter((i) => heading(i) === verdict);
  let suffix = "";
  // The counts are of the rows under the heading, and a pass is a gate the ledger read as passed.
  if (verdict === "VALID_TO_PORT") {
    suffix = `: ${rows.filter((i) => i.copyPr !== undefined).length} ported, ${rows.filter((i) => i.gateStatus === "passed").length} passed SonarQube, ${rows.filter((i) => i.state === "merged").length} merged`;
  }
  if (verdict === "ALREADY_FIXED" && rows.length > 0) {
    const checked = rows.filter((i) => !i.readingOnly).length;
    if (checked === rows.length) suffix = rows.length === 2 ? ": both checked by the contributor's test" : rows.length === 1 ? ": checked by the contributor's test" : `: all ${rows.length} checked by the contributor's test`;
    else if (checked > 0) suffix = `: ${checked} of ${rows.length} checked by the contributor's test`;
  }
  if (verdict === "OBSOLETE_IN_V13" && rows.length > 0 && rows.every((i) => i.readingOnly)) suffix = ": reading only";
  const row = (i: SummaryItem): string => {
    if (verdict === "VALID_TO_PORT") return i.copyPr === undefined ? unportedRow(i) : portedRow(i);
    if (verdict === "NEEDS_DECISION") return decisionRow(i);
    return verdict === "ALREADY_FIXED" ? fixedRow(i) : obsoleteRow(i);
  };
  return fold(`${verdict} (${rows.length})${suffix}`, rows.length ? rows.map(row) : ["None."]);
}

function bucketFold(s: LedgerSummary): string[] {
  const parked = s.items.filter((i) => i.state === "parked");
  const over = s.items.filter((i) => i.state === "over_cap");
  const heads = `Parked (${parked.length}) · Over the cap (${over.length}) · Refused (${s.refused.length}) · After the pin (${s.counts.afterPin}) · Not reached (${s.counts.notReached})`;
  const lastCondition = (i: SummaryItem): string => {
    const last = i.gate.filter((g) => g.status === "failed").pop();
    return esc(list((last ? conditionsOf(last) : []).map((c) => c.condition)) || "gate");
  };
  // Each parked item names the leg and the step where it stopped, from its park line, and its SonarQube tries when it had any.
  const parkedWhere = (i: SummaryItem): string => {
    const at = i.parkedAt ? `, parked at ${esc(i.parkedAt.leg)}${i.parkedAt.step ? ` (${esc(i.parkedAt.step)})` : ""}` : "";
    const tries = i.gateTries > 0 ? `, ${plural(i.gateTries, "try", "tries")}, ${lastCondition(i)}` : "";
    return `${copyLabel(i)}${at}${tries}`;
  };
  const generated = s.refused.length > 0 && s.refused.every((r) => r.reason === "generated_file");
  const generatedClause = generated ? (s.refused.length === 1 ? ", it changes generated files" : s.refused.length === 2 ? ", both change generated files" : ", each changes generated files") : "";
  const notChecked = s.items.filter((i) => i.notChecked !== undefined && i.verdict === undefined);
  const notCheckedHead = notChecked.length > 0 ? ` · Not checked (${notChecked.length})` : "";
  const notCheckedRows = notChecked.map((i) => `Not checked: ${i.pr}. ${esc(i.notChecked ?? "")}`);
  const notJudged = s.items.filter((i) => i.notJudged !== undefined && i.verdict === undefined);
  const notJudgedHead = notJudged.length > 0 ? ` · Not judged (${notJudged.length})` : "";
  const notJudgedRows = notJudged.map((i) => `Not judged: ${i.pr}. ${esc(i.notJudged ?? "")}`);
  const carried = s.items.filter((i) => i.carriedOver !== undefined && i.state !== "merged" && i.state !== "parked");
  const carriedHead = carried.length > 0 ? ` · Carried to the next night (${carried.length})` : "";
  const carriedRows = carried.map((i) => `Carried to the next night: ${i.pr}. ${esc(i.carriedOver ?? "")}`);
  const recheck = s.items.filter((i) => i.recheck !== undefined && i.state !== "merged");
  const recheckHead = recheck.length > 0 ? ` · Re-checked next night (${recheck.length})` : "";
  const recheckRows = recheck.map((i) => `Merge ${i.pr}: ${esc(i.recheck ?? "")}`);
  const supersededHead = s.superseded.length > 0 ? ` · Superseded (${s.superseded.length})` : "";
  const supersededRows = s.superseded.map(
    (o) => `Superseded: ${o.pr} (#${o.copyPr}). It was ported from ${esc(o.head)}, and the pull request is now at ${esc(o.now)}, so the copy pull request is out of date and is not offered a merge.`,
  );
  return fold(`${heads}${notCheckedHead}${notJudgedHead}${carriedHead}${recheckHead}${supersededHead}`, [
    ...notCheckedRows,
    ...notJudgedRows,
    ...carriedRows,
    ...recheckRows,
    ...supersededRows,
    `Parked: ${parked.length ? list(parked.map(parkedWhere)) : "none"}`,
    `Over the cap: ${over.length ? list(over.map(copyLabel)) : "none"}`,
    `Refused: ${s.refused.length ? `${list(s.refused.map((r) => String(r.pr)))}${generatedClause}` : "none"}`,
    `After the pin: ${word(s.counts.afterPin)}`,
    `Not reached: ${s.notReached.length ? s.notReached.map((n) => esc(String(n))).join(", ") : s.counts.notReached > 0 ? `${s.counts.notReached}, not listed` : "none"}`,
  ]);
}

/** The new issues one scan's row lists; the rest are counted. */
const MAX_ISSUES_PER_SCAN = 5;

function sonarFold(s: LedgerSummary): string[] {
  const c = s.counts;
  const scans = s.items.flatMap((i) => i.gate.map((g) => ({ i, g })));
  const fails = scans.filter((x) => x.g.status === "failed");
  const hit = new Set(fails.map((x) => x.i.pr));
  const summary = `SonarQube: ${plural(c.gateScanned, "port", "ports")} scanned, ${c.gateFirstPass} passed first time, ${plural(c.sonarNewIssues, "new issue", "new issues")}`;
  if (fails.length === 0) return fold(summary, ["No scan raised a condition."]);
  const rows = fails.map(({ i, g }) => {
    const conditions = conditionsOf(g).map((x) => (x.value && x.threshold ? `${esc(x.condition)} ${esc(x.value)}, needs ${esc(x.threshold)}` : esc(x.condition)));
    const issues = issuesOf(g);
    const more = issues.length - MAX_ISSUES_PER_SCAN;
    return joinParts([
      `${i.pr} try ${g.try}: ${conditions.join("; ") || "failed"}`,
      ...issues.slice(0, MAX_ISSUES_PER_SCAN).flatMap((x) => [x.file && `\`${escCode(x.file)}\``, x.rule && `${esc(x.rule)}${x.message ? ` "${esc(x.message)}"` : ""}`]),
      more > 0 && `and ${plural(more, "more new issue", "more new issues")}`,
    ]);
  });
  // A hotspot condition is a share reviewed, such as `0%`, not a count, so no number of hotspots is claimed for it.
  const hotspotFailed = fails.some(({ g }) => conditionsOf(g).some((x) => /hotspot/i.test(x.condition)));
  return fold(summary, [
    `The gate raised a condition on ${hit.size} of ${plural(c.gateScanned, "port", "ports")}, in ${fails.length} of ${plural(scans.length, "scan", "scans")}.`,
    "",
    ...rows,
    `New security hotspots: ${c.securityHotspots === 0 && hotspotFailed ? "waiting for your review" : word(c.securityHotspots)}`,
  ]);
}

const STATE_NAMES: Record<keyof MinutesByState, string> = {
  tirion: "Tirion working",
  tests: "Local tests",
  window: "Claude window wait",
  review: "Review",
  idle: "Idle",
  waiting: "Waiting only",
  down: "Down",
};

function timeFold(s: LedgerSummary): string[] {
  const minutes = (state: keyof MinutesByState): number =>
    state === "window" && s.windowWait ? s.windowWait.minutes : wholeMinutes(s.timeMinutes[state]);
  const order = [...TIME_STATES].sort((a, b) => s.timeMinutes[b] - s.timeMinutes[a]);
  return fold(`Where the ${s.runMinutes} min went`, order.map((state) => `${STATE_NAMES[state]}: ${minutes(state)} min`));
}

function timelineFold(s: LedgerSummary, images: ReportImages): string[] {
  const plug = s.kill ? `, with the plug pulled at ${s.kill.hms}` : "";
  const alt = `The night on one clock, ${s.startedHm} to ${s.endedHm} IST${plug}`;
  const rows = s.timeline.map((t) => `${t.hm}  ${esc(t.sentence)}`);
  return fold(`Timeline, ${plural(s.timeline.length, "line", "lines")}, all times IST`, [...(images.stripUrl === null ? [] : [`![${alt}](${images.stripUrl})`, ""]), ...(rows.length ? rows : ["No events."])]);
}

/** The morning issue: a title and GitHub Markdown, built only from the summary and two image links. */
export function renderIssue(summary: LedgerSummary, images: ReportImages): Issue {
  const s = summary;
  const state = stateWord(s);
  const out: string[] = [];

  out.push(leadLine(s, state), "");

  if (s.boxes.length === 0) {
    out.push("No boxes to tick today.", "");
  } else {
    out.push(`The next run reads these boxes at ${s.nextStartHm} IST on ${s.nextDate}. An unticked box changes nothing.`, "");
    for (const box of s.boxes.filter((b) => b.shown)) out.push(boxLine(s, box));
    const folded = s.boxes.filter((b) => !b.shown);
    if (folded.length) {
      out.push("", `<details><summary>${plural(folded.length, "more decision", "more decisions")}</summary>`, "");
      for (const box of folded) out.push(boxLine(s, box));
      out.push("", "</details>");
    }
    out.push("");
  }

  // "Nothing." stands only when nothing at all went wrong: a plug that was not pulled is something.
  const wrong = wentWrong(s);
  const nothing = wrong.length === 1 && wrong[0] === "Nothing.";
  out.push("### Went wrong", "");
  if (!(nothing && s.plugNotPulled !== undefined)) out.push(...wrong, "");
  if (s.kill?.planned) out.push(plugLine(s.kill), "");
  if (s.plugNotPulled !== undefined) out.push(`The plug was not pulled: ${esc(withoutStop(s.plugNotPulled))}.`, "");

  out.push("### Done", "", readBackLine(s));
  if (s.outside.length > 0) out.push(`**Outside Fresh Branch:** ${s.outside.map(esc).join(" ")}`);
  const queue = queueLine(s);
  if (queue) out.push(queue);
  out.push("");
  const extremes = extremesLine(s);
  if (extremes) out.push(extremes, "");
  const pair = pairLines(s, images);
  if (pair.length) out.push(...pair, "");

  out.push(...timelineFold(s, images));
  for (const verdict of VERDICTS) out.push(...verdictFold(s, verdict));
  out.push(...bucketFold(s), ...sonarFold(s), ...timeFold(s));

  return { title: `Report, ${s.reportDate}: ${state}`, body: `${out.join("\n")}\n` };
}
