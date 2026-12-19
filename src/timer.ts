// The kill timer, the outside witness. It writes its own file, with the time and the step, once the kill was made,
// so the kill can be told from a crash. A kill that could not be made is a line in the same file that says so.
// The worker never writes this file.
// The timer kills the worker the supervisor started last: it reads that worker's id from the run folder at the moment of
// the kill and checks that the process is this program's worker before it signals it.
// Product design: section 6 "The timer (Q2)" and "One writer per file".
import { readLedger } from "./ledger.js";
import type { LedgerLine } from "./ledger.js";
import { toIstIso } from "./ledger.js";
import { jsonLine, lines } from "./lineText.js";
import { psEscaped } from "./processes.js";

/** What the timer wrote down about a kill. One JSON line per try. */
export interface Witness {
  /** ISO time with the +05:30 offset. */
  killed_at: string;
  /** The clock time, HH:MM:SS. */
  kill_hms: string;
  /** The worker that was killed; null when no worker could be named. */
  pid: number | null;
  /** The step that had just started, as the legs name it. */
  step: string;
  signal: "SIGKILL";
  /** False when the kill could not be made. A line written before this field existed was a kill. */
  killed: boolean;
  /** Why the kill could not be made, in plain words, with no full stop at the end. Only when `killed` is false. */
  reason?: string;
}

export interface TimerDeps {
  kill(pid: number, signal: "SIGKILL"): void;
  /** Appends text to the witness file. */
  append(path: string, text: string): void;
  now(): Date;
  /** The id of the worker the supervisor started last, read from the run folder now; null when none is written or it is not a number. */
  workerPid(): number | null;
  /** The whole command line of the process, null when no such process is running, or undefined when the process table could not be read. */
  commandOf(pid: number): string | null | undefined;
  /** The path of this program's command line entry, which a worker's command line holds. */
  program: string;
}

/** Reads the worker id the supervisor wrote: one whole number, nothing else. */
export function parseWorkerPid(text: string | null): number | null {
  if (text === null) return null;
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const pid = Number(trimmed);
  return pid > 0 ? pid : null;
}

/** Why this process may not be killed as the worker, or null when it is this program's worker. */
function notTheWorker(deps: TimerDeps, pid: number): string | null {
  const command = deps.commandOf(pid);
  if (command === undefined) return `the process table could not be read for the process ${pid}, so it was not killed`;
  if (command === null) return `the worker ${pid} was no longer running`;
  // The path is looked for as it is and as `ps` prints it where it does not print UTF-8, so a folder such as `dé café` still matches.
  const holdsProgram = command.includes(deps.program) || command.includes(psEscaped(deps.program));
  if (!holdsProgram || !/(^|\s)worker(\s|$)/.test(command)) return `the process ${pid} is not this program's worker`;
  return null;
}

/**
 * Kills the worker the supervisor started last, and writes the witness line only after the kill was made. The worker's id
 * is read now, not when the timer started, and the process must be alive and be this program's worker. A kill that could
 * not be made is a witness line that says why, and nothing else is signalled.
 */
export function fireKill(deps: TimerDeps, witnessPath: string, step: string): Witness {
  const at = toIstIso(deps.now());
  const base = { killed_at: at, kill_hms: at.slice(11, 19), step, signal: "SIGKILL" as const };
  const failed = (pid: number | null, reason: string): Witness => {
    const witness: Witness = { ...base, pid, killed: false, reason };
    deps.append(witnessPath, `${jsonLine(witness)}\n`);
    return witness;
  };
  const pid = deps.workerPid();
  if (pid === null) return failed(null, "the supervisor had not written a worker id");
  const refusal = notTheWorker(deps, pid);
  if (refusal !== null) return failed(pid, refusal);
  try {
    deps.kill(pid, "SIGKILL");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return failed(pid, code === "EPERM" ? `the system did not let the worker ${pid} be killed` : `the signal to the worker ${pid} failed${code ? ` (${code})` : ""}`);
  }
  const witness: Witness = { ...base, pid, killed: true };
  deps.append(witnessPath, `${jsonLine(witness)}\n`);
  return witness;
}

/** Reads witness text back. A line that is torn or not a witness is skipped. */
export function readWitnesses(text: string): Witness[] {
  const found: Witness[] = [];
  for (const raw of lines(text)) {
    if (raw.trim() === "") continue;
    try {
      const value = JSON.parse(raw) as Partial<Witness>;
      const killed = value.killed !== false;
      const pidOk = typeof value.pid === "number" || (!killed && value.pid === null);
      if (typeof value.killed_at === "string" && pidOk && typeof value.step === "string") {
        found.push({
          killed_at: value.killed_at,
          kill_hms: value.kill_hms ?? value.killed_at.slice(11, 19),
          pid: value.pid ?? null,
          step: value.step,
          signal: "SIGKILL",
          killed,
          ...(!killed ? { reason: typeof value.reason === "string" ? value.reason : "the reason was not written" } : {}),
        });
      }
    } catch {
      continue;
    }
  }
  return found;
}

/**
 * The reason the plug was not pulled, from the witness file: the last line that says the kill could not be made, when no
 * line says a kill was made. Undefined when there is nothing to say.
 */
export function plugNotPulled(witnessText: string): string | undefined {
  const all = readWitnesses(witnessText);
  if (all.some((w) => w.killed)) return undefined;
  return all.at(-1)?.reason;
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

/** Waits for the step to start, then kills the worker and writes the witness. Null when the step never started. */
export async function killAtStep(
  deps: TimerDeps & StepWatch,
  witnessPath: string,
  steps: readonly string[],
  opts: { pollMs: number; timeoutMs: number; cancelled?: () => boolean; since?: Date },
): Promise<Witness | null> {
  const step = await waitForStep(deps, steps, opts);
  if (step === null) return null;
  return fireKill(deps, witnessPath, step);
}
