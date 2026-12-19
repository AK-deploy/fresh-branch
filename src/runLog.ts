// The run log: one plain text line per ledger line.
// Product design: section 6 "Event types" (every event is one log line).
import type { LedgerLine } from "./ledger.js";

export const ROLE_WIDTH = 10; // "Supervisor" is the longest role
export const ITEM_WIDTH = 16; // "pr:7998@08e038d" is 15

const CLOCK = /T(\d{2}:\d{2}:\d{2})/;

function fit(text: string, width: number): string {
  return text.length > width ? text.slice(0, width) : text.padEnd(width);
}

/** `HH:MM:SS  Role  item  sentence`, with the time as written in `t` (IST) and fixed column widths. */
export function formatLogLine(line: LedgerLine): string {
  const clock = CLOCK.exec(line.t)?.[1] ?? "--:--:--";
  const sentence = line.sentence.replace(/\s+/g, " ").trim();
  return `${clock}  ${fit(line.role, ROLE_WIDTH)}  ${fit(line.item ?? "", ITEM_WIDTH)}  ${sentence}`.trimEnd();
}

/** The log for several lines, one per row. Time-state and bar lines are for the strip and the sums, so they are left out. */
export function formatLog(lines: readonly LedgerLine[]): string {
  return lines
    .filter((line) => line.kind !== "state" && line.kind !== "bar")
    .map(formatLogLine)
    .join("\n");
}
