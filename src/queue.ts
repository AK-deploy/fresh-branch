// Intake and the read-back at the start of a run: the queue from the upstream's open pull requests, and the owner's
// ticks from the decision issue. Reads only; nothing here writes to GitHub.
// Product design: section 5 (Intake) and section 7 "Checkboxes and read-back".
import { DIAGRAM_TYPES, canonicalType } from "./diagramTypes.js";
import { itemId, orderQueue, queueRule, refusal } from "./intake.js";
import type { PullRecord, QueueOptions } from "./intake.js";
import type { GitHubReader, IssueEdit, IssueHistory } from "./github.js";
import type { GitOps, PrInfo, ToolRunner } from "./gitOps.js";
import type { LastReport, OfferedBox } from "./lastReport.js";
import { PORT_NEEDS_DECISION, legId } from "./legs.js";
import type { GateOutput, Item, LegName, PortOutput, VerdictOutput } from "./legs.js";
import type { OwnerAnswer } from "./decisions.js";
import { MAX_ATTEMPTS } from "./gate.js";
import type { Ticks } from "./gate.js";
import type { CheckpointStore, LegRecord } from "./checkpoints.js";
import { judgeTicks, parseTicks } from "./readback.js";
import type { BoxKind } from "./report.js";
import type { SonarClient } from "./sonar.js";
import type { MergeTick } from "./worker.js";
import { COPY_PR_LEG } from "./storeFacts.js";
import type { SavedQueue } from "./runFolder.js";

const REFUSAL_SENTENCES: Record<string, string> = {
  generated_file: "Changes generated files under docs/config/setup.",
  scripts: "Changes scripts.",
  settings: "Changes settings.",
  dependencies: "Changes dependencies.",
};

export function refusalSentence(code: string): string {
  return REFUSAL_SENTENCES[code] ?? "Not allowed.";
}

/**
 * A Langium folder name as a type: the name itself when it is a known type, else the part before its first dash when
 * that is one (`railroad-abnf` is `railroad`), else null.
 */
function langiumType(dir: string): string | null {
  if (DIAGRAM_TYPES.has(canonicalType(dir))) return dir;
  const before = dir.split("-")[0] ?? "";
  return before !== dir && DIAGRAM_TYPES.has(canonicalType(before)) ? before : null;
}

/**
 * The diagram type, read from the changed paths: the folder after `diagrams/` (v12), or the Langium folder of the
 * parser, `packages/parser/src/language/<dir>/` or `packages/parser/tests/<dir>.test.ts`. The first file that names one wins.
 */
export function diagramTypeOf(files: readonly string[]): string {
  for (const file of files) {
    const path = file.replaceAll("\\", "/");
    const m = /(?:^|\/)diagrams\/([^/]+)\//.exec(path);
    if (m?.[1] && isTypeName(m[1])) return m[1];
    const langium = /(?:^|\/)packages\/parser\/(?:src\/language\/([^/]+)\/|tests\/([^/]+)\.test\.ts$)/.exec(path);
    const dir = langium?.[1] ?? langium?.[2];
    const type = dir ? langiumType(dir) : null;
    if (type && isTypeName(type)) return type;
  }
  return "unknown";
}

/**
 * A diagram type is a word of letters, digits and dashes that starts with a letter. A path can hold anything else
 * (git allows line breaks in one), and the type goes into prompts, branch text and the morning issue.
 */
export function isTypeName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9-]*$/.test(name);
}

export function toItem(pull: PullRecord, pin: string): Item {
  const item: Item = { id: itemId(pull, pin), pr: pull.number, title: pull.title, createdAt: pull.createdAt, diagramType: diagramTypeOf(pull.files), author: pull.author };
  if (pull.mergeable === "UNKNOWN") item.mergeableUnknown = true;
  return item;
}

/** The sentence for a pull request that stays in the queue because GitHub never said whether it conflicts. */
export function mergeableUnknownSentence(pr: number): string {
  return `${pr}: GitHub still did not say whether it conflicts, so it stays in the queue marked "mergeable unknown".`;
}

/** How many more times a pull request with an unknown merge state is fetched, and how long the program waits before each. */
export const UNKNOWN_REFETCHES = 2;
export const UNKNOWN_WAIT_MS = 5000;

/**
 * GitHub works out whether a pull request conflicts when it is asked, so the first answer can be "unknown". Each such
 * pull request is fetched again, up to two more times with 5 seconds before each, until it has an answer. One that
 * never does is returned as it is, still unknown.
 */
export async function settleMergeable(reader: GitHubReader, upstream: string, pulls: readonly PullRecord[], rule: QueueOptions, sleep: (ms: number) => Promise<void>): Promise<PullRecord[]> {
  const settled = [...pulls];
  // Only a pull request the rule would accept if it conflicted is worth asking about again.
  const worthAsking = (pull: PullRecord): boolean => pull.mergeable === "UNKNOWN" && queueRule({ ...pull, mergeable: "CONFLICTING" }, rule);
  for (let round = 0; round < UNKNOWN_REFETCHES; round += 1) {
    const unknown = settled.map((pull, index) => ({ pull, index })).filter(({ pull }) => worthAsking(pull));
    if (unknown.length === 0) break;
    await sleep(UNKNOWN_WAIT_MS);
    for (const { pull, index } of unknown) settled[index] = await reader.getPull(upstream, pull.number);
  }
  return settled;
}

/** The commit date of the pin, as the copy clone's own git reports it. A date git cannot give is an error: the run date is never used instead. */
export async function pinDateOf(tools: ToolRunner, pin: string, env: Record<string, string | undefined>): Promise<string> {
  const given = env["FRESH_BRANCH_PIN_DATE"];
  if (given) {
    if (Number.isNaN(Date.parse(given))) throw new Error(`FRESH_BRANCH_PIN_DATE is "${given}", which is not a date.`);
    return given;
  }
  let out: string;
  try {
    out = (await tools("git", ["show", "-s", "--format=%cI", pin])).trim();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`The commit date of the pin ${pin} could not be read from the copy, so the queue has no cutoff. Set FRESH_BRANCH_PIN_DATE to give one. ${why}`);
  }
  if (Number.isNaN(Date.parse(out))) {
    throw new Error(`The copy gave "${out}" as the commit date of the pin ${pin}, which is not a date, so the queue has no cutoff. Set FRESH_BRANCH_PIN_DATE to give one.`);
  }
  return out;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The queue rule, then the refusals, then oldest first. `sleep` is the clock's, so a test can pass a fake. */
export async function buildQueue(reader: GitHubReader, upstream: string, pin: string, rule: QueueOptions, onlyPr?: number, sleep: (ms: number) => Promise<void> = realSleep): Promise<SavedQueue> {
  if (onlyPr !== undefined) {
    // A named pull request skips the queue rule, so a drill can work any one item. The refusals still apply.
    const pull = await reader.getPull(upstream, onlyPr);
    const code = refusal(pull, rule);
    return code ? { items: [], refused: [{ pr: pull.number, reason: code }], total: 0 } : { items: [toItem(pull, pin)], refused: [], total: 1 };
  }
  const pulls = await settleMergeable(reader, upstream, await reader.listOpenPulls(upstream), rule, sleep);
  const eligible = orderQueue(pulls.filter((pull) => queueRule(pull, rule)));
  const refused: SavedQueue["refused"] = [];
  const accepted: PullRecord[] = [];
  for (const pull of eligible) {
    const code = refusal(pull, rule);
    if (code) refused.push({ pr: pull.number, reason: code });
    else accepted.push(pull);
  }
  return { items: accepted.map((pull) => toItem(pull, pin)), refused, total: accepted.length };
}

/** The kinds of box that ask for an item to be worked tonight. A pull request one of them names stays in the queue. */
const CARRY_KINDS: ReadonlySet<string> = new Set((["port-anyway", "sweep-port", "retry"] satisfies BoxKind[]));

/**
 * Keeps the pull requests the last report offered. A pull request named by a "Port anyway", sweep-port or "Try again"
 * box stays in the queue until it closes or changes, whatever its issue's labels do: it is added when it is still open,
 * not a draft, not by a maintainer or a bot, still conflicting (or not yet known), and not refused. The label, size,
 * test-file and linked-issue parts of the queue rule do not apply. The added items follow the live ones, oldest first.
 * One that is closed, merged or no longer conflicting is dropped without a word. Errors from `getPull` are not caught.
 */
export async function carryOffered(reader: GitHubReader, upstream: string, pin: string, rule: QueueOptions, last: LastReport | null, queue: SavedQueue): Promise<SavedQueue> {
  if (!last) return queue;
  const have = new Set(queue.items.map((item) => item.pr));
  const wanted: number[] = [];
  for (const box of last.offered) {
    if (box.pr === null || !CARRY_KINDS.has(box.kind) || have.has(box.pr) || wanted.includes(box.pr)) continue;
    wanted.push(box.pr);
  }
  if (wanted.length === 0) return queue;
  const refused = [...queue.refused];
  const carried: PullRecord[] = [];
  for (const number of wanted) {
    const pull = await reader.getPull(upstream, number);
    if (pull.state !== undefined && pull.state !== "OPEN") continue;
    if (pull.isDraft || pull.isMaintainer || pull.authorType === "Bot" || pull.mergeable === "MERGEABLE") continue;
    const code = refusal(pull, rule);
    if (code) {
      if (!refused.some((r) => r.pr === pull.number)) refused.push({ pr: pull.number, reason: code });
    } else carried.push(pull);
  }
  if (carried.length === 0 && refused.length === queue.refused.length) return queue;
  const items = [...queue.items, ...orderQueue(carried).map((pull) => toItem(pull, pin))];
  return { ...queue, items, refused, total: queue.total + carried.length };
}

/** The merge cap a run starts with, and what the cap box adds. */
export const BASE_MERGE_CAP = 5;
export const CAP_STEP = 3;

/** One thing the read-back did, or did not do, for a ticked box. */
export interface ReadbackAction {
  action: BoxKind;
  pr: number | null;
  taken: boolean;
  sentence: string;
}

/** What `runs/<date>/readback.json` holds. */
export interface ReadbackRecord {
  /** The report that was read back; null when none was recorded. */
  runId: string | null;
  runDate: string | null;
  /** The owner of the copy, whose ticks count; null when no box was ticked and nobody was asked. */
  owner: string | null;
  offered: OfferedBox[];
  ticked: { marker: string; login: string; time: string }[];
  ignored: { marker: string; login: string | null; time: string | null; reason: string }[];
  actions: ReadbackAction[];
  /** Earlier reports whose ticks a night could not read, read this time from the issue's edit history. */
  alsoRead?: string[];
}

export interface ReadBack {
  /** Ticked boxes that count. */
  tickedRead: number;
  /** Boxes the last report offered. */
  ticksOffered: number;
  /** HH:MM of the newest tick that counts, from the edit that made it; 00:00 when none counts. */
  tickTime: string;
  merges: MergeTick[];
  ticks: Ticks;
  raiseCap: boolean;
  /** The merge cap for this run only: the base cap, or the cap the cap box offered. */
  cap: number;
  /** HH:MM of the owner's tick on the one-run box, or null when it was not ticked. */
  ownMergesTime: string | null;
  /** Parked items to try again, all in tonight's queue. */
  retries: number[];
  /** Items to port although the verdict or the sweep said otherwise, all in tonight's queue. */
  portAnyway: number[];
  /** The owner's answer each of those ticks is: who ticked, when, in which issue, and the question it answers. */
  answers?: OwnerAnswer[];
  /** Sentences the report gives with its read-back line, such as a tick whose pull request changed since it was ticked. */
  notes?: string[];
  /** Set when the decision issue could not be read: the date of the report whose ticks wait, and why. */
  unread?: { runDate: string; reason: string } | null;
  record: ReadbackRecord;
}

export interface ReadBackDeps {
  tools: ToolRunner;
  reader: GitHubReader;
  git: GitOps;
  sonar: SonarClient;
  /** The owner and the edit history of the decision issue. */
  history: IssueHistory;
  /** The checkpoint store the nights share: what the Examiner and the Reviewer said is read from it. */
  store: Pick<CheckpointStore, "load">;
  /** Tonight's queue, which the boxes about a port or a retry must name an item of. */
  items: readonly Item[];
  /** What the last report offered, or null when none was saved. */
  last: LastReport | null;
  /** The run ids of reports whose ticks an earlier run already used. Their ticks never count again. */
  consumed?: readonly string[];
  /**
   * Earlier reports whose ticks a night could not read. Their ticks are read from the issue's edit history: the newest
   * revision of the body that carries their boxes, with the edits up to it saying who ticked.
   */
  unread?: readonly LastReport[];
}

/** The sentence for a tick whose pull request has a new head since the report that offered the box. */
export function changedSinceTickSentence(pr: number): string {
  return `${pr} changed since you ticked it; its new head is judged first.`;
}

/**
 * The newest revision of the issue body that carries a box of this report, and the edits up to it, oldest edits
 * included. Null when no revision carries one.
 */
export function reportRevision(edits: readonly IssueEdit[], runId: string): { body: string; edits: IssueEdit[] } | null {
  const marker = `fb:${runId}:`;
  const ms = (edit: IssueEdit): number => {
    const at = Date.parse(edit.editedAt);
    return Number.isNaN(at) ? -Infinity : at;
  };
  let newest: IssueEdit | null = null;
  for (const edit of edits) if (edit.body.includes(marker) && (newest === null || ms(edit) > ms(newest))) newest = edit;
  if (newest === null) return null;
  const until = ms(newest);
  return { body: newest.body, edits: edits.filter((edit) => ms(edit) <= until) };
}

/** What the checkpoint store records about a port's checks, at the last head this program pushed. */
export interface RecordedChecks {
  /** The last head the Examiner and the Reviewer checked and this program pushed; null when nothing was pushed. */
  headSha: string | null;
  examinerPassed: boolean;
  reviewerPassed: boolean;
  downgraded: boolean;
  proofCarried: boolean;
  fixturesOutsideType: number;
}

/** Reads an item's verdict, port and gate legs from the store. Pure apart from the reads. */
export function recordedChecks(store: Pick<CheckpointStore, "load">, item: Item): RecordedChecks {
  const finished = (leg: LegName): unknown => {
    const record = store.load(legId(item.id, leg));
    return record?.status === "finished" ? record.output : null;
  };
  const verdict = finished("verdict") as VerdictOutput | null;
  const port = finished("port") as PortOutput | null;
  const out: RecordedChecks = {
    headSha: null,
    examinerPassed: false,
    reviewerPassed: false,
    downgraded: port?.downgraded === true,
    // The proof file the port carries decides: its `carried` as recorded with the port leg, which a later round records
    // again from the saved proof file. A port leg from before that record falls back to a proof it wrote itself (a
    // port-anyway's, or one rewritten after PROOF_WRONG), and then to the verdict's.
    proofCarried: typeof port?.proofCarried === "boolean" ? port.proofCarried : port?.proofWritten === true ? port.carried === true : verdict?.carried === true,
    fixturesOutsideType: port?.fixturesOutsideType ?? 0,
  };
  if (!port?.ready || port.headSha === null) return out;
  // A port is opened only after the Examiner was green and the Reviewer passed it.
  Object.assign(out, { headSha: port.headSha, examinerPassed: true, reviewerPassed: true });
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const gate = finished(`gate-${attempt}`) as GateOutput | null;
    if (!gate) break;
    if (gate.examinerPassed !== undefined) out.examinerPassed = gate.examinerPassed;
    if (gate.reviewerPassed !== undefined) out.reviewerPassed = gate.reviewerPassed;
    if (gate.downgraded === true) out.downgraded = true;
    out.headSha = gate.headSha;
    if (gate.action !== "handback") break;
  }
  return out;
}

export interface ReadBackConfig {
  copy: string;
  upstream: string;
  project: string;
  issue: number;
  pin: string;
}

/** The port's copy pull request as a merge candidate, with its gate and checks read from SonarQube and the store. */
async function mergeTickFor(
  config: ReadBackConfig,
  deps: Pick<ReadBackDeps, "sonar" | "store">,
  item: Item,
  copyPr: PrInfo,
  headSha: string,
  tickTime: string,
): Promise<MergeTick> {
  const analysis = await deps.sonar.prAnalysis(config.project, copyPr.number, copyPr.headSha);
  const recorded = recordedChecks(deps.store, item);
  const gatePassed = analysis?.qualityGateStatus === "OK";
  const sameHead = recorded.headSha === copyPr.headSha;
  return {
    item,
    prNumber: copyPr.number,
    headSha,
    candidate: {
      pr: item.pr,
      gatePassed,
      proofCarried: recorded.proofCarried,
      fixturesOutsideType: recorded.fixturesOutsideType,
      checksGreen: sameHead && recorded.examinerPassed && recorded.reviewerPassed && gatePassed,
      downgraded: recorded.downgraded,
    },
    tickTime,
  };
}

/**
 * A port this run made, as a candidate for the one-run box. Null while its copy pull request is not open. The head is
 * the one GitHub reports now, since the box was ticked before this port existed.
 */
export async function ownMergeTick(config: ReadBackConfig, deps: Pick<ReadBackDeps, "git" | "sonar" | "store">, item: Item, tickTime: string): Promise<MergeTick | null> {
  const copyPr = await deps.git.findPrByHead(`port/${item.pr}`);
  if (!copyPr || copyPr.state !== "OPEN") return null;
  return mergeTickFor(config, deps, item, copyPr, copyPr.headSha, tickTime);
}

/**
 * Reads the decision issue once and decides which ticks count. A box counts only when the last report offered it for
 * its own run and the owner of the copy ticked it, as the issue's edit history shows; every other tick is listed as
 * ignored. A merge counts only while its copy pull request is open and still at the head the report offered. Its gate
 * counts as passed only when SonarQube says so for the head GitHub reports now, and its checks as green only when the
 * store records the Examiner and the Reviewer passing that head. The one-run box and the cap box are for this run only:
 * nothing here is saved as a standing permission.
 */
export async function readBack(config: ReadBackConfig, deps: ReadBackDeps): Promise<ReadBack> {
  const raw = await deps.tools("gh", ["issue", "view", String(config.issue), "--repo", config.copy, "--json", "body"]);
  const issue = JSON.parse(raw) as { body?: string };
  const ticks = parseTicks(issue.body ?? "");
  // A report whose ticks a night could not read was replaced by the next one; its ticks are in the edit history.
  const earlier = (deps.unread ?? []).filter((report) => report.runId !== deps.last?.runId);
  const anyTicked = ticks.some((t) => t.ticked) || earlier.length > 0;
  const owner = anyTicked ? await deps.history.repoOwner(config.copy) : null;
  const edits = anyTicked ? await deps.history.issueEdits(config.copy, config.issue) : [];
  const used = (runId: string): boolean => (deps.consumed ?? []).includes(runId);
  const judged = judgeTicks({ ticks, edits, owner: owner ?? "", last: deps.last, consumed: deps.last !== null && used(deps.last.runId) });
  const counted = [...judged.counted];
  const ignored = [...judged.ignored];
  const offeredBoxes = [...(deps.last?.offered ?? [])];
  const alsoRead: string[] = [];
  for (const report of earlier) {
    alsoRead.push(report.runId);
    const revision = reportRevision(edits, report.runId);
    if (!revision) continue;
    const old = judgeTicks({ ticks: parseTicks(revision.body), edits: revision.edits, owner: owner ?? "", last: report, consumed: used(report.runId) });
    counted.push(...old.counted);
    ignored.push(...old.ignored);
    offeredBoxes.push(...report.offered);
  }

  const queued = new Set(deps.items.map((item) => item.pr));
  const notes: string[] = [];
  /** True when the tick names a head that is no longer the pull request's head in tonight's queue. */
  const changed = (tick: (typeof counted)[number]): boolean => {
    if (!tick.head || tick.pr === null) return false;
    const item = deps.items.find((i) => i.pr === tick.pr);
    const now = item ? /@([0-9a-f]+)$/.exec(item.id)?.[1] : undefined;
    return now !== undefined && !now.startsWith(tick.head) && !tick.head.startsWith(now);
  };
  const actions: ReadbackAction[] = [];
  const merges: MergeTick[] = [];
  /** The raw time of the tick each merge in `merges` was made for. */
  const mergeTickTimes = new Map<number, string>();
  const retries: number[] = [];
  const portAnyway: number[] = [];
  const answers: OwnerAnswer[] = [];
  let raiseCap = false;
  let ownMergesTime: string | null = null;
  const act = (action: BoxKind, pr: number | null, taken: boolean, sentence: string): void => {
    actions.push({ action, pr, taken, sentence });
  };

  for (const tick of counted) {
    const at = istHm(tick.time);
    const pr = tick.pr;
    if ((tick.kind === "port-anyway" || tick.kind === "sweep-port" || tick.kind === "retry") && changed(tick)) {
      // The contributor pushed after the report: the owner never saw this revision, so the tick waits for its verdict.
      const sentence = changedSinceTickSentence(pr!);
      act(tick.kind, pr, false, sentence);
      if (!notes.includes(sentence)) notes.push(sentence);
      continue;
    }
    switch (tick.kind) {
      case "merge": {
        // The same port ticked on two reports, or in two edits, is merged once, at the time of its first tick.
        const earlier = merges.find((m) => m.candidate.pr === pr);
        if (earlier) {
          const first = mergeTickTimes.get(pr!) ?? tick.time;
          if (Date.parse(tick.time) < Date.parse(first)) {
            earlier.tickTime = at;
            mergeTickTimes.set(pr!, tick.time);
          }
          break;
        }
        const offered = offeredBoxes.find((box) => box.marker === tick.marker);
        const copyPr = await deps.git.findPrByHead(`port/${pr}`);
        if (!copyPr || copyPr.state !== "OPEN") {
          act(tick.kind, pr, false, `${pr}: its copy pull request is not open, so nothing was merged.`);
        } else if (!offered?.headSha || copyPr.headSha !== offered.headSha) {
          act(tick.kind, pr, false, `${pr}: the port branch is no longer at the head the report offered, so it was not merged.`);
        } else {
          const item = deps.items.find((i) => i.pr === pr) ?? toItem(await deps.reader.getPull(config.upstream, pr!), config.pin);
          merges.push(await mergeTickFor(config, deps, item, copyPr, offered.headSha, at));
          mergeTickTimes.set(pr!, tick.time);
          act(tick.kind, pr, true, `${pr}: merged first this run if the head is still the one offered and the checks are green.`);
        }
        break;
      }
      case "port-anyway":
      case "sweep-port":
        if (queued.has(pr!)) {
          if (!portAnyway.includes(pr!)) {
            portAnyway.push(pr!);
            const item = deps.items.find((i) => i.pr === pr)!;
            answers.push({ pr: pr!, login: tick.login, at: tick.time, url: issueUrl(config), question: decisionQuestion(deps.store, item) });
          }
          act(tick.kind, pr, true, `${pr}: the port leg is queued although the ${tick.kind === "sweep-port" ? "sweep" : "verdict"} said otherwise.`);
        } else {
          act(tick.kind, pr, false, `${pr}: it is not in tonight's queue, so nothing was queued.`);
        }
        break;
      case "retry":
        if (queued.has(pr!)) {
          if (!retries.includes(pr!)) retries.push(pr!);
          act(tick.kind, pr, true, `${pr}: its attempts are reset and it is queued again.`);
        } else {
          act(tick.kind, pr, false, `${pr}: it is not in tonight's queue, so nothing was reset.`);
        }
        break;
      case "own-merges":
        ownMergesTime = at;
        break;
      case "cap":
        raiseCap = true;
        break;
    }
  }
  const cap = raiseCap ? (deps.last?.mergeCapNext ?? BASE_MERGE_CAP + CAP_STEP) : BASE_MERGE_CAP;
  if (ownMergesTime !== null) {
    act("own-merges", null, true, `This run may merge up to ${cap} of its own ports whose proof is carried, with no fixture changed outside the diagram type and all three checks green. It ends with this run.`);
  }
  if (raiseCap) act("cap", null, true, `The merge cap is ${cap} for this run only.`);

  const newest = counted.reduce<string | null>((best, tick) => (best === null || Date.parse(tick.time) > Date.parse(best) ? tick.time : best), null);
  return {
    tickedRead: counted.length,
    ticksOffered: offeredBoxes.length,
    tickTime: newest === null ? "00:00" : istHm(newest),
    merges,
    ticks: { prs: merges.map((m) => m.candidate.pr), oneRunBox: ownMergesTime !== null },
    raiseCap,
    cap,
    ownMergesTime,
    retries,
    portAnyway,
    answers,
    notes,
    record: {
      runId: deps.last?.runId ?? null,
      runDate: deps.last?.runDate ?? null,
      owner,
      offered: deps.last?.offered ?? [],
      ticked: counted.map((t) => ({ marker: t.marker, login: t.login, time: t.time })),
      ignored: ignored.map((t) => ({ marker: t.marker, login: t.login, time: t.time, reason: t.reason })),
      actions,
      ...(alsoRead.length > 0 ? { alsoRead } : {}),
    },
  };
}

/**
 * Gives the owner's "Port N again" tick a fresh start for one pull request: its port, gate and merge legs are
 * forgotten, whatever they ended in, and so is any other parked leg. When a port leg was there, the item moves to its
 * next round (kept on the verdict leg), so the next port is built from the copy's current base branch on top of `port/N`,
 * with new Omega run ids and commit markers, and gated again. Failure and wasted-attempt counts on legs that stay are
 * zeroed. Returns the legs it removed.
 */
export function resetAttempts(store: Pick<CheckpointStore, "list" | "save" | "remove">, pr: number): string[] {
  const mine = store.list().filter((record) => record.item.startsWith(`pr:${pr}@`));
  // What GitHub said about the old copy pull request goes too: the next port opens or reuses its own.
  const portWork = (record: LegRecord): boolean => record.leg === "port" || /^(?:gate|merge)-\d+$/.test(record.leg) || record.leg === "merge" || record.leg === COPY_PR_LEG;
  // A verdict leg whose verdict could not be read judged nothing, and one no test could check (none ran, or it ran out
  // of time) showed nothing, so "Try again" runs it again.
  const notJudged = (record: LegRecord): boolean => record.leg === "verdict" && record.status === "finished" && (record.output as VerdictOutput | null)?.verdict === null;
  const drop = mine.filter((record) => record.status === "parked" || portWork(record) || notJudged(record));
  const dropped = new Set(drop.map((record) => record.legId));
  const nextRound = mine.some((record) => record.leg === "port");
  for (const record of mine) {
    if (dropped.has(record.legId)) continue;
    const bump = nextRound && record.leg === "verdict";
    if (!bump && record.failures === undefined && record.wasted === undefined) continue;
    store.save({ ...record, failures: 0, wasted: {}, ...(bump ? { round: (record.round ?? 1) + 1 } : {}) });
  }
  for (const id of dropped) store.remove(id);
  return [...dropped];
}

/** The decision issue's address on GitHub. */
export function issueUrl(config: Pick<ReadBackConfig, "copy" | "issue">): string {
  return `https://github.com/${config.copy}/issues/${config.issue}`;
}

/** True when the item's last port leg ended NEEDS_DECISION: the Porter stopped for a decision, or the Reviewer said one is needed. */
export function portEndedNeedsDecision(store: Pick<CheckpointStore, "load">, item: Pick<Item, "id">): boolean {
  const record = store.load(legId(item.id, "port"));
  if (record?.status !== "finished") return false;
  const out = record.output as PortOutput | null;
  return out?.decision !== undefined || out?.downgraded === true;
}

/**
 * The question a port-anyway tick answers: why the item needs a decision. The last port leg's reason when it ended
 * NEEDS_DECISION, else the verdict's reason.
 */
export function decisionQuestion(store: Pick<CheckpointStore, "load">, item: Pick<Item, "id">): string {
  if (portEndedNeedsDecision(store, item)) {
    const out = store.load(legId(item.id, "port"))!.output as PortOutput;
    if (out.decision !== undefined) return out.decision.replace(`${PORT_NEEDS_DECISION} `, "").trim();
    return out.reason;
  }
  const verdict = store.load(legId(item.id, "verdict"))?.output as VerdictOutput | null | undefined;
  return verdict?.reason ?? "";
}

/**
 * The owner's port-anyway ticks on items whose last port leg ended NEEDS_DECISION start the item's next round, as a
 * "Port N again" tick does. Returns the pull requests that started one.
 */
export function portAgainForAnswers(store: Pick<CheckpointStore, "list" | "load" | "save" | "remove">, items: readonly Item[], portAnyway: readonly number[]): number[] {
  const again: number[] = [];
  for (const pr of portAnyway) {
    const item = items.find((i) => i.pr === pr);
    if (!item || !portEndedNeedsDecision(store, item)) continue;
    resetAttempts(store, pr);
    again.push(pr);
  }
  return again;
}

/** `2026-12-20T08:12:00Z` as HH:MM on the IST clock. */
export function istHm(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "00:00";
  return new Date(ms + 330 * 60_000).toISOString().slice(11, 16);
}
