// The checkpoint store: one JSON file per leg under <root>/state/, each written atomically. Every night shares it, so
// a leg finished on one night (a verdict, a pushed port, a gate try) is never run again on the next, and a gate wait
// left open is picked up. Attempt counts live in the same records. The worker rebuilds its queue from these files at
// every start, and a leg that was cut short resumes from the last checkpoint saved here. Product design: section 5 "Legs, resume and the ledger".
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** "parked": the leg failed too often for this item and is not run again this night. */
export type LegStatus = "running" | "finished" | "parked";

/** What the store keeps about one leg. */
export interface LegRecord {
  /** `<item>/<leg>`, for example `pr:7311@08e038d/gate-1`. */
  legId: string;
  item: string;
  leg: string;
  status: LegStatus;
  /** The input the leg was started with. A resume runs with the same input. */
  input: unknown;
  /** The last Omega checkpoint saved for the leg, or null before the first one. */
  checkpoint: unknown;
  /** The leg's output once it has finished, else null. */
  output: unknown;
  /** How often each step has been started, across resumes. The Tirion journal key uses it as the attempt. */
  starts: Record<string, number>;
  /** The step that was running when the record was last written, or null. */
  inflightStep: string | null;
  /** ISO time of the last write. */
  updatedAt: string;
  /** How often the leg has failed for a reason of the item's own, across restarts. */
  failures?: number;
  /** Tirion attempts per step that ended with nothing (Claude Code stopped, or a time-out), across restarts. */
  wasted?: Record<string, number>;
  /**
   * On the verdict leg only: the item's round, 1 when absent. A "Port N again" tick starts the next round, whose port,
   * gate and merge legs run under new Omega run ids and commit markers.
   */
  round?: number;
  /** When the leg's push step pushed, as an ISO time. The wait for SonarQube's gate on that head starts here at the earliest. */
  pushedAt?: string;
  /**
   * The milliseconds the worker has spent waiting for SonarQube's gate on the head this leg pushed, added up across
   * restarts and nights. Only time while a night was running counts; the item is parked at 90 minutes.
   */
  gateWaitMs?: number;
  /** When SonarQube's gate on the head this leg pushed was first polled, as an ISO time. The wait counts from here. */
  gateFirstPollAt?: string;
  /** Reviewer runs that gave no answer, across restarts: runs that failed, and runs that ended well with no answer line. */
  reviewer?: { failed: number; noAnswer: number };
  /** Why the leg was parked: the step and the first sentence of the error. */
  parked?: { step: string | null; reason: string } | null;
  /** The ids Omega gave the leg's runs in its run store, oldest first. A start after a kill adds one. */
  omegaRuns?: string[];
}

export interface CheckpointStore {
  /** The folder that holds the leg files. */
  readonly dir: string;
  /** The file Omega's tool journal is kept in. */
  readonly journalPath: string;
  /** The file Omega's run store for the legs is kept in. `omega workflow evidence` reads it through `--run-store`. */
  readonly runStorePath: string;
  save(record: LegRecord): void;
  load(legId: string): LegRecord | null;
  /** Every leg record, oldest write first. */
  list(): LegRecord[];
  /** Forgets a leg record. Nothing happens when there is none. */
  remove(legId: string): void;
}

/** The one folder every night shares for leg checkpoints, attempt counts and gate waits: `<root>/state`. */
export function stateDir(root: string): string {
  return join(root, "state");
}

/** Writes the whole text to a temporary file next to the target, then renames it into place. */
export function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
}

const SUFFIX = ".leg.json";

/** The file name for a leg id. It can be turned back into the id. */
export function legFileName(legId: string): string {
  return `${encodeURIComponent(legId)}${SUFFIX}`;
}

function isLegRecord(value: unknown): value is LegRecord {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.legId === "string" &&
    typeof o.item === "string" &&
    typeof o.leg === "string" &&
    (o.status === "running" || o.status === "finished" || o.status === "parked") &&
    typeof o.starts === "object" &&
    o.starts !== null &&
    typeof o.updatedAt === "string"
  );
}

function readRecord(path: string): LegRecord | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const parsed = JSON.parse(text) as unknown;
  if (!isLegRecord(parsed)) throw new Error(`The checkpoint file ${path} does not hold a leg record.`);
  return parsed;
}

/** A store backed by files in `dir`. The folder is made on first use. */
export function fileCheckpointStore(dir: string): CheckpointStore {
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    journalPath: join(dir, "tool-journal.jsonl"),
    runStorePath: join(dir, "omega", "runs.json"),
    save(record) {
      writeAtomic(join(dir, legFileName(record.legId)), `${JSON.stringify(record)}\n`);
    },
    load(legId) {
      return readRecord(join(dir, legFileName(legId)));
    },
    list() {
      const records: LegRecord[] = [];
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(SUFFIX)) continue; // temporary files left by a kill are ignored
        const record = readRecord(join(dir, name));
        if (record) records.push(record);
      }
      return records.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.legId.localeCompare(b.legId));
    },
    remove(legId) {
      try {
        unlinkSync(join(dir, legFileName(legId)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
  };
}
