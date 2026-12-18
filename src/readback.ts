// Reading the morning issue back: which boxes the owner ticked, and what the next run does about them.
// Product design: section 7 "Checkboxes and read-back".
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
    const m = TASK_LINE.exec(raw);
    if (!m) continue;
    const [, mark, date, kind, pr] = m as unknown as [string, string, string, string, string | undefined];
    if (!boxKinds.includes(kind)) continue;
    const needsPr = NEEDS_PR.has(kind);
    if (needsPr !== (pr !== undefined)) continue;
    ticks.push({
      id: `${date}:${kind}${pr === undefined ? "" : `:${pr}`}`,
      kind: kind as BoxKind,
      pr: pr === undefined ? null : Number(pr),
      ticked: mark !== " ",
    });
  }
  return ticks;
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
