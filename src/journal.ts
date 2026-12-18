// The Tirion journal: one JSON file per Tirion call under `<root>/state/tirion/`, written before the call starts and
// completed when it ends. After a kill the next worker reads the files with no end to find calls that still run.
// Product design: section 5 "Tirion is journaled the same way".
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./checkpoints.js";
import type { TirionClass } from "./tirion.js";

/** Which call a journal entry is for. The attempt counts the starts of the step. */
export interface JournalCall {
  item: string;
  leg: string;
  step: string;
  attempt: number;
}

export interface JournalEntry extends JournalCall {
  /** `<item>/<leg>/<step>/<attempt>`. */
  key: string;
  /** The process id of Tirion, which leads its own process group; null until it has started. */
  pid: number | null;
  /** ISO time the call started. */
  startedAt: string;
  worktree: string;
  /** Where Tirion's JSONL output is written. */
  logPath: string;
  model: string;
  promptFile: string;
  /** ISO time the call ended. Absent while the call runs, or when the worker was killed before it could say. */
  endedAt?: string;
  exitCode?: number | null;
  classification?: TirionClass;
}

export interface JournalStore {
  /** Writes the entry whole, replacing the file of the same call. */
  write(entry: JournalEntry): void;
  /** Every entry, oldest start first. */
  list(): JournalEntry[];
  /** The log file of a call. */
  logPath(call: JournalCall): string;
}

/** The step a Tirion call belongs to, without its attempt: what an adopted result is matched on. */
export function adoptionKey(call: Pick<JournalCall, "item" | "leg" | "step">): string {
  return `${call.item}/${call.leg}/${call.step}`;
}

function stem(call: JournalCall): string {
  return `${adoptionKey(call).replace(/[^\w.-]+/g, "_")}-${call.attempt}`;
}

/** The file name of a call's journal entry: `<leg key>-<attempt>.json`. */
export function journalFileName(call: JournalCall): string {
  return `${stem(call)}.json`;
}

function isEntry(value: unknown): value is JournalEntry {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.key === "string" &&
    typeof o.item === "string" &&
    typeof o.leg === "string" &&
    typeof o.step === "string" &&
    typeof o.attempt === "number" &&
    (o.pid === null || typeof o.pid === "number") &&
    typeof o.startedAt === "string" &&
    typeof o.worktree === "string" &&
    typeof o.logPath === "string"
  );
}

/** A journal in files. Every write goes to a temporary file first and is renamed into place. */
export function fileJournal(dir: string): JournalStore {
  mkdirSync(dir, { recursive: true });
  return {
    write(entry) {
      writeAtomic(join(dir, journalFileName(entry)), `${JSON.stringify(entry, null, 2)}\n`);
    },
    list() {
      const entries: JournalEntry[] = [];
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue; // temporary files and logs are not entries
        try {
          const parsed: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
          if (isEntry(parsed)) entries.push(parsed);
        } catch {
          continue; // a file that is not JSON is not an entry
        }
      }
      return entries.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.key.localeCompare(b.key));
    },
    logPath(call) {
      return join(dir, `${stem(call)}.jsonl`);
    },
  };
}
