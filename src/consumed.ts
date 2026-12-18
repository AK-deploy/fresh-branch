// The run ids of reports whose ticks a run has already read and acted on, saved as `<root>/state/consumed-reports.json`.
// A report's ticks are used once: when posting the next report fails, `last-report.json` still names the old report,
// and without this list its one-run box, cap and retry ticks would apply a second night.
// Product design: section 7 "Checkboxes and read-back".
import { join } from "node:path";
import { stateDir } from "./checkpoints.js";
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
