// Reading the morning issue back: which boxes the owner ticked, and what the next run does about them.
// Product design: section 7 "Checkboxes and read-back".
import type { IssueEdit } from "./github.js";
import type { LastReport } from "./lastReport.js";
import { BOX_KINDS, HEAD_BOX_KINDS, type BoxKind } from "./report.js";
import { lines } from "./lineText.js";

export interface Tick {
  /** What follows `fb:` in the hidden marker, such as `2026-12-21:merge:7311` or `2026-12-21:retry:7035@6f071ef`. */
  id: string;
  kind: BoxKind;
  /** The pull request the box is about; null for the boxes that name none. */
  pr: number | null;
  /**
   * For a port-anyway, sweep-port or retry box: the head of the upstream pull request the report judged (the part of
   * the item id after `@`). Null on a box that names none, as reports before it did.
   */
  head?: string;
  ticked: boolean;
}

export interface NextRunActions {
  /** Pull requests whose ports the next run merges, in the order they appear. */
  merges: number[];
  /** Parked items to try again. */
  retries: number[];
  /** Items to port although the verdict or the sweep said otherwise. */
  portAnyway: number[];
  /** True when the owner raised the merge cap. */
  raiseCap: boolean;
  /** True when the owner let the next run merge up to the cap of its own ports. */
  oneRunBox: boolean;
}

// The run id is a date in a real report, but GitHub's own recorded fixtures use other words, so any word without a colon is read.
// The box is one line: its text holds no comment marker of its own, and its hidden id is the last thing on the line.
// A line is read in parts: the box, the first comment on the line, and the hidden id inside it.
const TASK_BOX = /^\s*[-*+]\s+\[([ xX])\]\s/;
const RUN_ID = /^[\dA-Za-z][\w.-]*$/;
const KIND = /^[a-z-]+$/;
const PR_AND_HEAD = /^(\d+)(?:@([\da-f]{7,40}))?$/;

/** The parts of a task-list line with a hidden box id: the mark, the run id, the kind, the pull request and the head. */
type TaskParts = [string, string, string, string, string | undefined, string | undefined];

function taskParts(raw: string): TaskParts | null {
  const box = TASK_BOX.exec(raw);
  if (!box) return null;
  const rest = raw.slice(box[0].length);
  const open = rest.indexOf("<!--");
  if (open < 0) return null;
  const text = rest.slice(0, open);
  if (text.includes("-->") || /[\n\r\u2028\u2029]/.test(text)) return null;
  const comment = rest.slice(open + 4).trimEnd();
  if (!comment.endsWith("-->")) return null;
  const id = comment.slice(0, -3).trim();
  if (!id.startsWith("fb:")) return null;
  const [date = "", kind = "", prPart, ...more] = id.slice(3).split(":");
  if (more.length > 0 || !RUN_ID.test(date) || !KIND.test(kind)) return null;
  if (prPart === undefined) return [box[0], box[1]!, date, kind, undefined, undefined];
  const pr = PR_AND_HEAD.exec(prPart);
  return pr ? [box[0], box[1]!, date, kind, pr[1], pr[2]] : null;
}
const boxKinds: readonly string[] = BOX_KINDS;
const NEEDS_PR: ReadonlySet<string> = new Set(["merge", "port-anyway", "sweep-port", "retry"]);

/**
 * Every task-list line that carries a hidden box id, with whether it is ticked. A line whose id
 * is malformed, names a kind this program never offers, or lacks a pull request number that its
 * kind needs is skipped, so nothing typed into the issue can start an action.
 */
export function parseTicks(issueBody: string): Tick[] {
  const ticks: Tick[] = [];
  for (const raw of lines(issueBody)) {
    const tick = parseLine(raw);
    if (tick) ticks.push(tick);
  }
  return ticks;
}

function parseLine(raw: string): Tick | null {
  const m = taskParts(raw);
  if (!m) return null;
  const [, mark, date, kind, pr, head] = m;
  if (!boxKinds.includes(kind)) return null;
  const needsPr = NEEDS_PR.has(kind);
  if (needsPr !== (pr !== undefined)) return null;
  if (head !== undefined && !HEAD_BOX_KINDS.includes(kind)) return null;
  return {
    id: `${date}:${kind}${pr === undefined ? "" : `:${pr}`}${head === undefined ? "" : `@${head}`}`,
    kind: kind as BoxKind,
    pr: pr === undefined ? null : Number(pr),
    ...(head === undefined ? {} : { head }),
    ticked: mark !== " ",
  };
}

/** Who ticked a box, and when. */
export interface Ticker {
  login: string | null;
  /** The time of the edit, as GitHub wrote it. */
  at: string;
}

/**
 * Which boxes a body ticks: id to ticked. Only a box line itself counts (`- [x] ... <!-- fb:... -->` on one line). A
 * box id on more than one line is ticked only when every one of its lines is, so a line added by someone else cannot
 * tick it.
 */
function tickedIn(body: string): Map<string, boolean> {
  const state = new Map<string, boolean>();
  for (const tick of parseTicks(body)) state.set(tick.id, (state.get(tick.id) ?? true) && tick.ticked);
  return state;
}

/**
 * For each box id, the edit that ticked it. GitHub's history gives the full body at each revision, newest first, so the
 * revisions are put oldest first and each is compared with the one before it. The tick is the latest revision where the
 * box is ticked and the revision before had it unticked or absent. A box that is unticked (or gone) in the newest
 * revision is left out, and so is a box no revision ticked.
 */
export function whoTicked(edits: readonly IssueEdit[]): Map<string, Ticker> {
  const found = new Map<string, Ticker>();
  // GitHub lists newest first, so reversing first keeps that order for edits with the same time.
  const oldestFirst = edits
    .map((edit, order) => ({ edit, order, ms: Date.parse(edit.editedAt) }))
    .reverse()
    .sort((a, b) => (Number.isNaN(a.ms) ? -Infinity : a.ms) - (Number.isNaN(b.ms) ? -Infinity : b.ms) || 0);
  let before = new Map<string, boolean>();
  for (const { edit } of oldestFirst) {
    const now = tickedIn(edit.body);
    for (const [id, ticked] of now) {
      if (ticked && !before.get(id)) found.set(id, { login: edit.login, at: edit.editedAt });
      else if (!ticked) found.delete(id);
    }
    for (const id of before.keys()) if (!now.has(id)) found.delete(id);
    before = now;
  }
  return found;
}

/** A ticked box that counts: the owner ticked it on the report this run was offered. */
export interface CountedTick {
  marker: string;
  kind: BoxKind;
  pr: number | null;
  /** The upstream head the box was offered for, when its marker names one. */
  head?: string;
  login: string;
  time: string;
}

/** A ticked box that does not count, and the plain sentence that says why. */
export interface IgnoredTick {
  marker: string;
  kind: BoxKind;
  pr: number | null;
  login: string | null;
  time: string | null;
  reason: string;
}

export interface JudgeInput {
  ticks: readonly Tick[];
  edits: readonly IssueEdit[];
  /** The login of the owner of the copy. */
  owner: string;
  /** What the last report offered; null when none was recorded. */
  last: LastReport | null;
  /** True when an earlier run already read and acted on the ticks of that report, so none of them count again. */
  consumed?: boolean;
}

/**
 * Splits the ticked boxes into those that count and those that do not. A box counts only when its marker is in the
 * offered list of the last report with that report's run id, and the edit that ticked it was made by the owner.
 * A box ticked on an older report, typed by hand or never offered is ignored; so is a tick by anyone else, and a
 * tick whose editor the history does not show. When the report's ticks were already used by an earlier run, none counts.
 */
export function judgeTicks(input: JudgeInput): { counted: CountedTick[]; ignored: IgnoredTick[] } {
  const counted: CountedTick[] = [];
  const ignored: IgnoredTick[] = [];
  const who = whoTicked(input.edits);
  const offered = new Set(input.last?.offered.map((box) => box.marker) ?? []);
  const seen = new Set<string>();
  for (const tick of input.ticks) {
    if (!tick.ticked || seen.has(tick.id)) continue;
    seen.add(tick.id);
    const by = who.get(tick.id);
    const base = { marker: tick.id, kind: tick.kind, pr: tick.pr };
    const head = tick.head === undefined ? {} : { head: tick.head };
    const skip = (reason: string): void => {
      ignored.push({ ...base, login: by?.login ?? null, time: by?.at ?? null, reason });
    };
    if (!input.last) {
      skip("No report was recorded as offered, so no box counts.");
    } else if (!tick.id.startsWith(`${input.last.runId}:`)) {
      skip(`It was ticked on a report of another run, not the one from ${input.last.runDate}.`);
    } else if (input.consumed) {
      skip(`An earlier run already used the ticks on the report from ${input.last.runDate}, so they do not count again.`);
    } else if (!offered.has(tick.id)) {
      skip(`The report from ${input.last.runDate} did not offer this box.`);
    } else if (!by || by.login === null) {
      skip("GitHub's edit history does not show who ticked it.");
    } else if (by.login.toLowerCase() !== input.owner.toLowerCase()) {
      skip(`${by.login} ticked it, and only ${input.owner} counts.`);
    } else {
      counted.push({ ...base, ...head, login: by.login, time: by.at });
    }
  }
  return { counted, ignored };
}

/**
 * What the next run does for the ticked boxes. `offered` is the list of ids the report offered;
 * when it is given, a ticked box whose id is not in it is ignored. Repeats count once.
 */
export function nextRunActions(ticks: readonly Tick[], offered?: readonly string[]): NextRunActions {
  const known = offered === undefined ? undefined : new Set(offered);
  const actions: NextRunActions = { merges: [], retries: [], portAnyway: [], raiseCap: false, oneRunBox: false };
  const push = (into: number[], pr: number | null): void => {
    if (pr !== null && !into.includes(pr)) into.push(pr);
  };
  for (const tick of ticks) {
    if (!tick.ticked) continue;
    if (known && !known.has(tick.id)) continue;
    switch (tick.kind) {
      case "merge":
        push(actions.merges, tick.pr);
        break;
      case "retry":
        push(actions.retries, tick.pr);
        break;
      case "port-anyway":
      case "sweep-port":
        push(actions.portAnyway, tick.pr);
        break;
      case "cap":
        actions.raiseCap = true;
        break;
      case "own-merges":
        actions.oneRunBox = true;
        break;
    }
  }
  return actions;
}
