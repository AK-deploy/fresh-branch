// The kill timer, the outside witness. It writes its own file, with the time and the step, before it sends SIGKILL,
// so the kill can be told from a crash. The worker never writes this file.
// Product design: section 6 "The timer (Q2)" and "One writer per file".
import { readLedger } from "./ledger.js";
import type { LedgerLine } from "./ledger.js";
import { toIstIso } from "./ledger.js";

/** What the timer wrote down before it killed the worker. One JSON line per kill. */
export interface Witness {
  /** ISO time with the +05:30 offset. */
  killed_at: string;
  /** The clock time, HH:MM:SS. */
  kill_hms: string;
  pid: number;
  /** The step that had just started, as the legs name it. */
  step: string;
  signal: "SIGKILL";
}

export interface TimerDeps {
  kill(pid: number, signal: "SIGKILL"): void;
  /** Appends text to the witness file. */
  append(path: string, text: string): void;
  now(): Date;
}

/** Writes the witness line first, then sends SIGKILL. If the write fails, nothing is killed. */
export function fireKill(deps: TimerDeps, witnessPath: string, pid: number, step: string): Witness {
  const at = toIstIso(deps.now());
  const witness: Witness = { killed_at: at, kill_hms: at.slice(11, 19), pid, step, signal: "SIGKILL" };
  deps.append(witnessPath, `${JSON.stringify(witness)}\n`);
  deps.kill(pid, "SIGKILL");
  return witness;
}

/** Reads witness text back. A line that is torn or not a witness is skipped. */
export function readWitnesses(text: string): Witness[] {
  const found: Witness[] = [];
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    try {
      const value = JSON.parse(raw) as Partial<Witness>;
      if (typeof value.killed_at === "string" && typeof value.pid === "number" && typeof value.step === "string") {
        found.push({ killed_at: value.killed_at, kill_hms: value.kill_hms ?? value.killed_at.slice(11, 19), pid: value.pid, step: value.step, signal: "SIGKILL" });
      }
    } catch {
      continue;
    }
  }
  return found;
}

export interface StepWatch {
  /** The ledger text as it stands now. */
  readLedger(): string;
  sleep(ms: number): Promise<void>;
  now(): Date;
}

/** The ledger's bar lines where a step from the list started, and, when `since` is given, at or after that moment. */
function startLines(ledgerText: string, steps: readonly string[], since?: Date): LedgerLine[] {
  return readLedger(ledgerText).filter(
    (line) => line.kind === "bar" && line.data.action === "start" && steps.includes(String(line.data.step)) && (since === undefined || Date.parse(line.t) >= since.getTime()),
  );
}

/** How many times a step from the list has started, from the ledger's bar lines. */
export function stepStarts(ledgerText: string, steps: readonly string[]): number {
  return startLines(ledgerText, steps).length;
}

/**
 * Waits until one more of the steps has started than had when the wait began, and returns the step's name.
 * With `since`, the starts before that moment are not counted, so a start that came before the wait began still counts
 * when it is at or after `since`. Returns null when `timeoutMs` passes first.
 */
export async function waitForStep(
  watch: StepWatch,
  steps: readonly string[],
  opts: { pollMs: number; timeoutMs: number; cancelled?: () => boolean; since?: Date },
): Promise<string | null> {
  const before = opts.since === undefined ? startLines(watch.readLedger(), steps).length : 0;
  const deadline = watch.now().getTime() + opts.timeoutMs;
  for (;;) {
    const starts = startLines(watch.readLedger(), steps, opts.since);
    if (starts.length > before) return String(starts[before]!.data.step);
    if (watch.now().getTime() >= deadline || opts.cancelled?.()) return null;
    await watch.sleep(opts.pollMs);
  }
}

/** Waits for the step to start, then writes the witness and kills the worker. Null when the step never started. */
export async function killAtStep(
  deps: TimerDeps & StepWatch,
  witnessPath: string,
  pid: number,
  steps: readonly string[],
  opts: { pollMs: number; timeoutMs: number; cancelled?: () => boolean; since?: Date },
): Promise<Witness | null> {
  const step = await waitForStep(deps, steps, opts);
  if (step === null) return null;
  return fireKill(deps, witnessPath, pid, step);
}
