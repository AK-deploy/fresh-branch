// Time accounting: at every instant the worker is in exactly one of seven states.
// Product design: section 6 "Time accounting".
import type { LedgerLine } from "./ledger.js";

export const TIME_STATES = ["tirion", "tests", "review", "waiting", "down", "window", "idle"] as const;
export type TimeState = (typeof TIME_STATES)[number];

export type MinutesByState = Record<TimeState, number>;

export interface TimeAccount {
  /** Minutes per state over the whole run. They sum to the run length. */
  total: MinutesByState;
  /** Minutes per state for each item that a state line named. */
  byItem: Record<string, MinutesByState>;
}

const MS_PER_MINUTE = 60_000;
const stateSet: ReadonlySet<string> = new Set(TIME_STATES);

function isTimeState(value: unknown): value is TimeState {
  return typeof value === "string" && stateSet.has(value);
}

function emptyMinutes(): MinutesByState {
  return { tirion: 0, tests: 0, review: 0, waiting: 0, down: 0, window: 0, idle: 0 };
}

function toMs(value: string | Date): number {
  const ms = typeof value === "string" ? Date.parse(value) : value.getTime();
  if (Number.isNaN(ms)) throw new Error("The run start or end is not a valid time.");
  return ms;
}

/**
 * Minutes per time state between runStart and runEnd, from the `state` lines.
 * A state line puts the worker in that state from its time until the next state line.
 * Before the first state line, and when no line says otherwise, the worker is idle.
 * A state line before the start sets the state the run starts in; one after the end is ignored.
 */
export function accountTime(lines: readonly LedgerLine[], runStart: string | Date, runEnd: string | Date): TimeAccount {
  const start = toMs(runStart);
  const end = toMs(runEnd);
  const total = emptyMinutes();
  const byItem: Record<string, MinutesByState> = {};
  if (end <= start) return { total, byItem };

  const changes = lines
    .filter((line) => line.kind === "state" && isTimeState(line.data.state))
    .map((line, order) => ({ at: Date.parse(line.t), order, state: line.data.state as TimeState, item: line.item }))
    .sort((a, b) => a.at - b.at || a.order - b.order);

  let cursor = start;
  let state: TimeState = "idle";
  let item: string | null = null;

  const close = (until: number): void => {
    const minutes = (until - cursor) / MS_PER_MINUTE;
    if (minutes <= 0) return;
    total[state] += minutes;
    if (item !== null) {
      byItem[item] ??= emptyMinutes();
      byItem[item][state] += minutes;
    }
    cursor = until;
  };

  for (const change of changes) {
    if (change.at >= end) break;
    close(Math.max(change.at, start));
    state = change.state;
    item = change.item;
  }
  close(end);
  return { total, byItem };
}
