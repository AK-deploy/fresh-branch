// The run folder: where one night's files live, the settings the night ran with, and the ledger that also writes the log.
// Product design: section 6 "Setup" and section 9 "In the run folders".
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFileStore } from "./ledgerFile.js";
import { readLedger } from "./ledger.js";
import type { LedgerStore } from "./ledger.js";
import { formatLogLine } from "./runLog.js";
import type { Item } from "./legs.js";
import type { RunContext } from "./report.js";

export interface RunPaths {
  dir: string;
  ledger: string;
  log: string;
  report: string;
  strip: string;
  /** The picture of the strip, rendered from `strip` at the end of the night; absent when it could not be rendered. */
  stripPng: string;
  /** What the night ran with: the copy, the upstream, the SonarQube project, the pin. */
  info: string;
  /** The queue as Intake handed it on, written once so a restart works the same queue. */
  queue: string;
  /** The facts the report needs that the ledger lines do not carry. */
  context: string;
  /** What the read-back at the start found: the boxes offered, the ticks that counted and those ignored, and what was done. */
  readback: string;
  /** The supervisor's own record of deaths. */
  deaths: string;
  /** The kill timer's own witness file. */
  witness: string;
  /** The process id of the worker the supervisor started last. The supervisor rewrites it at every start; the timer reads it when it kills. */
  workerPid: string;
  supervisorLog: string;
  prompts: string;
}

export function runPaths(root: string, date: string): RunPaths {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`The run date ${JSON.stringify(date)} is not written as yyyy-mm-dd.`);
  return runPathsIn(join(root, "runs", date));
}

/** The same paths for a run folder that is already named, such as `runs/2026-12-21`. */
export function runPathsIn(dir: string): RunPaths {
  return {
    dir,
    ledger: join(dir, "ledger.jsonl"),
    log: join(dir, "run.log"),
    report: join(dir, "report.md"),
    strip: join(dir, "strip.svg"),
    stripPng: join(dir, "strip.png"),
    info: join(dir, "run.json"),
    queue: join(dir, "queue.json"),
    context: join(dir, "context.json"),
    readback: join(dir, "readback.json"),
    deaths: join(dir, "deaths.jsonl"),
    witness: join(dir, "witness.jsonl"),
    workerPid: join(dir, "worker.pid"),
    supervisorLog: join(dir, "supervisor.log"),
    prompts: join(dir, "prompts"),
  };
}

/** What the night ran with. Nothing secret is kept here: the tokens come from the environment only. */
export interface RunInfo {
  date: string;
  /** The copy, written owner/name. */
  copy: string;
  upstream: string;
  /** The SonarQube project key of the copy. */
  project: string;
  /** The number of the decision issue on the copy. */
  issue: number;
  /** Seven characters of the pin commit. */
  pin: string;
}

export function mkdirp(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Writes the id of the worker just started, whole or not at all, so the timer never reads half of it. */
export function writeWorkerPid(paths: Pick<RunPaths, "workerPid">, pid: number): void {
  const temp = `${paths.workerPid}.tmp`;
  writeFileSync(temp, `${pid}\n`, "utf8");
  renameSync(temp, paths.workerPid);
}

/** Reads a JSON file, or null when it is not there. */
export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export interface SavedQueue {
  items: Item[];
  refused: { pr: number; reason: string }[];
  total: number;
  /** The copy's default branch, read once at the start of the night and reused by every restart. Absent in a queue saved before it was kept. */
  baseBranch?: string;
  /** The night's end as an ISO time, worked out once when the night started and used by every restart. Absent in a queue saved before it was kept. */
  endAt?: string;
}

export type SavedContext = RunContext;

/** The ledger store the worker uses: every line is appended to the ledger file and, as one plain sentence, to the run log. */
export function ledgerWithLog(paths: RunPaths): LedgerStore {
  mkdirp(paths.dir);
  const ledger = createFileStore(paths.ledger);
  const log = createFileStore(paths.log);
  return {
    read: () => ledger.read(),
    append(text) {
      ledger.append(text);
      const lines = readLedger(text.endsWith("\n") ? text : `${text}\n`);
      // `readLedger` drops repeats within one text only; a single appended line is never a repeat of itself.
      for (const line of lines) log.append(`${formatLogLine(line)}\n`);
    },
  };
}
