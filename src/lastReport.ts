// What the last posted report offered, saved as `<root>/state/last-report.json` so the next run can tell which ticks
// are real: a box counts only if this record lists it for the same run.
// Product design: section 7 "Checkboxes and read-back".
import { join } from "node:path";
import { stateDir } from "./checkpoints.js";
import { BOX_KINDS, boxId } from "./report.js";
import type { BoxKind, LedgerSummary } from "./report.js";
import { mkdirp, readJson, writeJson } from "./runFolder.js";

export interface OfferedBox {
  /** What follows `fb:` in the hidden marker, such as `2026-12-21:merge:7311`. */
  marker: string;
  kind: BoxKind;
  pr: number | null;
  /** For a merge box: the head of the copy's pull request when the box was offered. Null when none was found. */
  headSha: string | null;
}

export interface LastReport {
  runId: string;
  /** The date of the run that posted the report, such as `2026-12-21`. */
  runDate: string;
  /** The merge cap the report said was in force, and the cap its cap box offered. */
  mergeCap: number;
  mergeCapNext: number;
  offered: OfferedBox[];
}

export function lastReportPath(root: string): string {
  return join(stateDir(root), "last-report.json");
}

/** The record of a report: every box it offered, shown or folded. `heads` holds the head of each ported pull request. */
export function lastReportFrom(summary: LedgerSummary, runDate: string, heads: ReadonlyMap<number, string>): LastReport {
  return {
    runId: summary.runId,
    runDate,
    mergeCap: summary.mergeCap,
    mergeCapNext: summary.mergeCapNext,
    offered: summary.boxes.map((box) => ({
      marker: boxId(summary.runId, box),
      kind: box.kind,
      pr: box.pr,
      headSha: box.kind === "merge" && box.pr !== null ? (heads.get(box.pr) ?? null) : null,
    })),
  };
}

const boxKinds: readonly string[] = BOX_KINDS;

function isOffered(value: unknown): value is OfferedBox {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return typeof o["marker"] === "string" && typeof o["kind"] === "string" && boxKinds.includes(o["kind"]) && (o["pr"] === null || typeof o["pr"] === "number") && (o["headSha"] === null || typeof o["headSha"] === "string");
}

/** The saved record, or null when there is none or it is not a record of this shape. Nothing then counts. */
export function readLastReport(root: string): LastReport | null {
  let value: unknown;
  try {
    value = readJson<unknown>(lastReportPath(root));
  } catch {
    return null;
  }
  return asLastReport(value);
}

/** The value as a report record, or null when it is not one. */
export function asLastReport(value: unknown): LastReport | null {
  if (typeof value !== "object" || value === null) return null;
  const o = value as Record<string, unknown>;
  if (typeof o["runId"] !== "string" || typeof o["runDate"] !== "string" || typeof o["mergeCap"] !== "number" || typeof o["mergeCapNext"] !== "number") return null;
  if (!Array.isArray(o["offered"]) || !o["offered"].every(isOffered)) return null;
  return { runId: o["runId"], runDate: o["runDate"], mergeCap: o["mergeCap"], mergeCapNext: o["mergeCapNext"], offered: o["offered"] };
}

export function writeLastReport(root: string, report: LastReport): void {
  mkdirp(stateDir(root));
  writeJson(lastReportPath(root), report);
}
