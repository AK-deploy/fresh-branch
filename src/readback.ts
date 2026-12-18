// Reading the morning issue back: which boxes the owner ticked, and what the next run does about them.
// Product design: section 7 "Checkboxes and read-back".
import type { IssueEdit } from "./github.js";
import type { LastReport } from "./lastReport.js";
import { BOX_KINDS, type BoxKind } from "./report.js";

export interface Tick {
  /** What follows `fb:` in the hidden marker, such as `2026-12-21:merge:7311`. */
  id: string;
  kind: BoxKind;
  /** The pull request the box is about; null for the boxes that name none. */
  pr: number | null;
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

const TASK_LINE = /^\s*[-*+]\s+\[([ xX])\]\s.*<!--\s*fb:([0-9]{4}-[0-9]{2}-[0-9]{2}):([a-z-]+)(?::([0-9]+))?\s*-->\s*$/;
const boxKinds: readonly string[] = BOX_KINDS;
const NEEDS_PR: ReadonlySet<string> = new Set(["merge", "port-anyway", "sweep-port", "retry"]);

/**
 * Every task-list line that carries a hidden box id, with whether it is ticked. A line whose id
 * is malformed, names a kind this program never offers, or lacks a pull request number that its
 * kind needs is skipped, so nothing typed into the issue can start an action.
 */
export function parseTicks(issueBody: string): Tick[] {
  const ticks: Tick[] = [];
  for (const raw of issueBody.split(/\r?\n/)) {
    const tick = parseLine(raw);
    if (tick) ticks.push(tick);
  }
  return ticks;
}

function parseLine(raw: string): Tick | null {
  const m = TASK_LINE.exec(raw);
  if (!m) return null;
  const [, mark, date, kind, pr] = m as unknown as [string, string, string, string, string | undefined];
  if (!boxKinds.includes(kind)) return null;
  const needsPr = NEEDS_PR.has(kind);
  if (needsPr !== (pr !== undefined)) return null;
  return {
    id: `${date}:${kind}${pr === undefined ? "" : `:${pr}`}`,
    kind: kind as BoxKind,
    pr: pr === undefined ? null : Number(pr),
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
 * For each box id, the newest edit that ticked it: an edit whose diff adds the box's line ticked and does not also
 * remove it ticked. A box no edit in the history ticked is left out.
 */
export function whoTicked(edits: readonly IssueEdit[]): Map<string, Ticker> {
  const found = new Map<string, Ticker>();
  const newestFirst = edits
    .map((edit, order) => ({ edit, order, ms: Date.parse(edit.editedAt) }))
    .sort((a, b) => (Number.isNaN(b.ms) ? 0 : b.ms) - (Number.isNaN(a.ms) ? 0 : a.ms) || a.order - b.order);
  for (const { edit } of newestFirst) {
    const added: Tick[] = [];
    const removed = new Set<string>();
    for (const raw of edit.diff.split(/\r?\n/)) {
      const sign = raw[0];
      if (sign !== "+" && sign !== "-") continue;
      const tick = parseLine(raw.slice(1));
      if (!tick || !tick.ticked) continue;
      if (sign === "+") added.push(tick);
      else removed.add(tick.id);
    }
    for (const tick of added) {
      if (removed.has(tick.id) || found.has(tick.id)) continue;
      found.set(tick.id, { login: edit.login, at: edit.editedAt });
    }
  }
  return found;
}

/** A ticked box that counts: the owner ticked it on the report this run was offered. */
export interface CountedTick {
  marker: string;
  kind: BoxKind;
  pr: number | null;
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
}

/**
 * Splits the ticked boxes into those that count and those that do not. A box counts only when its marker is in the
 * offered list of the last report with that report's run id, and the edit that ticked it was made by the owner.
 * A box ticked on an older report, typed by hand or never offered is ignored; so is a tick by anyone else, and a
 * tick whose editor the history does not show.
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
    const skip = (reason: string): void => {
      ignored.push({ ...base, login: by?.login ?? null, time: by?.at ?? null, reason });
    };
    if (!input.last) {
      skip("No report was recorded as offered, so no box counts.");
    } else if (!tick.id.startsWith(`${input.last.runId}:`)) {
      skip(`It was ticked on a report of another run, not the one from ${input.last.runDate}.`);
    } else if (!offered.has(tick.id)) {
      skip(`The report from ${input.last.runDate} did not offer this box.`);
    } else if (!by || by.login === null) {
      skip("GitHub's edit history does not show who ticked it.");
    } else if (by.login.toLowerCase() !== input.owner.toLowerCase()) {
      skip(`${by.login} ticked it, and only ${input.owner} counts.`);
    } else {
      counted.push({ ...base, login: by.login, time: by.at });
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
