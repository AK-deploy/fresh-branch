// The run ids of reports whose ticks a run has already read and acted on, saved as `<root>/state/consumed-reports.json`.
// A report's ticks are used once: when posting the next report fails, `last-report.json` still names the old report,
// and without this list its one-run box, cap and retry ticks would apply a second night.
// Product design: section 7 "Checkboxes and read-back".
import { join } from "node:path";
import { stateDir } from "./checkpoints.js";
import { asLastReport } from "./lastReport.js";
import type { LastReport } from "./lastReport.js";
import { mkdirp, readJson, writeJson } from "./runFolder.js";

export function consumedPath(root: string): string {
  return join(stateDir(root), "consumed-reports.json");
}

/** The run ids whose ticks were used. A missing or unreadable file means none were. */
export function readConsumed(root: string): string[] {
  let value: unknown;
  try {
    value = readJson<unknown>(consumedPath(root));
  } catch {
    return [];
  }
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function save(root: string, ids: readonly string[]): void {
  mkdirp(stateDir(root));
  writeJson(consumedPath(root), ids);
}

/** Records that a run read and acted on the ticks of this report. Saying so twice changes nothing. */
export function markConsumed(root: string, runId: string): void {
  const ids = readConsumed(root);
  if (!ids.includes(runId)) save(root, [...ids, runId]);
}

/** A report posted under this run id is a new report, so the ticks on it count once more. */
export function clearConsumed(root: string, runId: string): void {
  const ids = readConsumed(root);
  if (ids.includes(runId)) save(root, ids.filter((id) => id !== runId));
}

// Reports whose ticks a night could not read (the decision issue could not be reached), saved as
// `<root>/state/unread-reports.json`. The next report replaces the issue body, so the next read-back finds their ticks in
// the issue's edit history, which holds the full body of each revision.

export function unreadPath(root: string): string {
  return join(stateDir(root), "unread-reports.json");
}

/** The records of reports whose ticks are still to be read, oldest first. A missing or unreadable file means none. */
export function readUnread(root: string): LastReport[] {
  let value: unknown;
  try {
    value = readJson<unknown>(unreadPath(root));
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.map(asLastReport).filter((report): report is LastReport => report !== null);
}

/** Records that the ticks of this report were not read. Saying so twice changes nothing. */
export function markUnread(root: string, report: LastReport): void {
  const reports = readUnread(root);
  if (reports.some((r) => r.runId === report.runId)) return;
  mkdirp(stateDir(root));
  writeJson(unreadPath(root), [...reports, report]);
}

/** Forgets these reports once their ticks were read. */
export function clearUnread(root: string, runIds: readonly string[]): void {
  const reports = readUnread(root);
  const left = reports.filter((r) => !runIds.includes(r.runId));
  if (left.length === reports.length) return;
  mkdirp(stateDir(root));
  writeJson(unreadPath(root), left);
}
