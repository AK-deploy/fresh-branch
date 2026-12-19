// Process groups and the watchdog. The process table and the timers are injected, so tests use a fake table.
// Product design: section 5 "Tirion is journaled the same way".
import { execFileSync } from "node:child_process";
import { PS } from "./systemTools.js";

/** The signals this program sends to a Tirion process group. */
export type GroupSignal = "SIGTERM" | "SIGKILL";

/** What the process table says about one process: when it started and its whole command line. */
export interface ProcessInfo {
  /** Milliseconds since the epoch. The system keeps whole seconds. */
  startedAt: number;
  command: string;
}

/** The operating system's process table, as far as this program needs it. */
export interface ProcessTable {
  /** True when a process with this id exists and this program may signal it. A process that refuses the look is not ours. */
  alive(pid: number): boolean;
  /**
   * When the process started and its command line, or null when `ps` says no process has this id. "unknown" when `ps` could
   * not be run or its answer could not be read: that says nothing about whether the process is there.
   */
  inspect(pid: number): ProcessInfo | null | "unknown";
  /**
   * Sends the signal to the whole process group that the process leads. A group that is already gone is not an error.
   * Returns "refused" when the system does not let this program signal it, which means the process is not ours; it never throws for that.
   */
  killGroup(pid: number, signal: GroupSignal): "refused" | void;
}

/** Timers that can be cancelled, so a watchdog that is not needed leaves nothing pending. */
export interface Timers {
  after(ms: number, fire: () => void): () => void;
}

/** How long a Tirion run may pass its own `--timeout` before the watchdog stops it. */
export const WATCHDOG_GRACE_SEC = 120;
/** How long a group has to leave after SIGTERM before it gets SIGKILL. */
export const KILL_GRACE_MS = 10_000;

export interface ProcessExit {
  code: number | null;
  signal: string | null;
}

export interface RunningProcess {
  pid: number;
  exited: Promise<ProcessExit>;
}

type KillFn = (pid: number, signal: NodeJS.Signals | 0) => void;

/**
 * Reads `ps -o lstart=,command= -p <pid>`: the text it prints, or null when there is no such process (`ps` ends with 1 and
 * prints nothing). It throws when `ps` could not be run, ran out of time or failed in any other way.
 */
export type PsFn = (pid: number) => string | null;

/**
 * The locale is UTF-8, so `ps` prints a path with letters outside ASCII as it is. Under `LC_ALL=C` macOS prints each such byte
 * as `M-` and a character, and the path of a real worker no longer matches.
 */
export const PS_LOCALE = "en_US.UTF-8";

export const nodePs: PsFn = (pid) => {
  try {
    return execFileSync(PS, ["-o", "lstart=,command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 5000,
      env: { ...process.env, LC_ALL: PS_LOCALE },
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string | Buffer | null };
    if (failure.status === 1 && String(failure.stdout ?? "").trim() === "") return null;
    throw error;
  }
};

/**
 * A text as `ps` prints it under a locale that is not UTF-8: each byte outside ASCII becomes `M-` and the character of the
 * byte with its high bit off (`é` is `M-CM-)`), or `M-^` and a letter for the lowest ones. A path is compared both ways.
 */
export function psEscaped(text: string): string {
  let out = "";
  for (const byte of Buffer.from(text, "utf8")) {
    if (byte < 0x80) {
      out += String.fromCharCode(byte);
      continue;
    }
    const low = byte & 0x7f;
    out += low < 0x20 ? `M-^${String.fromCharCode(low + 0x40)}` : `M-${String.fromCharCode(low)}`;
  }
  return out;
}

/** The start of a `ps -o lstart=` line, such as `Mon Dec 21 19:00:03 2026 `, with the space after it. */
const PS_START = /^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})\s+/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Reads one line of `ps -o lstart=,command=`, such as `Mon Dec 21 19:00:03 2026 /usr/bin/tirion run`. Null when it does not fit. */
export function parsePs(text: string): ProcessInfo | null {
  const line = text.split("\n").find((l) => l.trim() !== "");
  if (line === undefined) return null;
  // The start is read with a pattern of fixed parts; the command is the rest of the line, read without a pattern.
  const trimmed = line.trim();
  const m = PS_START.exec(trimmed);
  if (!m) return null;
  const command = trimmed.slice(m[0].length);
  if (/[\r\u2028\u2029]/.test(command)) return null;
  const month = MONTHS.indexOf(m[1]!);
  if (month < 0) return null;
  // `ps` prints the start in the machine's own time zone, which is the zone this program reads it in.
  const startedAt = new Date(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime();
  return Number.isNaN(startedAt) ? null : { startedAt, command };
}

const refused = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "EPERM";

/** The real table, over `process.kill` and `ps`. A negative id reaches the process group. */
export function nodeProcessTable(kill: KillFn = (pid, signal) => void process.kill(pid, signal), ps: PsFn = nodePs): ProcessTable {
  return {
    alive(pid) {
      try {
        kill(pid, 0);
        return true;
      } catch {
        // ESRCH: gone. EPERM: it belongs to someone else, so it is not ours.
        return false;
      }
    },
    inspect(pid) {
      let text: string | null;
      try {
        text = ps(pid);
      } catch {
        return "unknown";
      }
      if (text === null) return null;
      // A process that is there but whose line cannot be read is not a process that is gone.
      return parsePs(text) ?? "unknown";
    },
    killGroup(pid, signal) {
      try {
        kill(-pid, signal);
      } catch (error) {
        if (refused(error)) return "refused";
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
  };
}

export const nodeTimers: Timers = {
  after(ms, fire) {
    const handle = setTimeout(fire, ms);
    return () => clearTimeout(handle);
  },
};

/** The sentence for a signal the system refused: the process is not this program's own. */
export function refusedSentence(pid: number, signal: GroupSignal): string {
  return `The system did not let ${signal} reach the process ${pid}, so it is not ours and was left alone.`;
}

/**
 * SIGTERM to each group, then SIGKILL to the ones still there after ten seconds. A group the system refuses to signal
 * is not ours: it is left alone and said in `say`. Returns the ids that refused.
 */
export async function terminateGroups(
  pids: readonly number[],
  table: ProcessTable,
  sleep: (ms: number) => Promise<void>,
  say: (sentence: string) => void = () => undefined,
): Promise<number[]> {
  const left: number[] = [];
  if (pids.length === 0) return left;
  for (const pid of pids) {
    if (table.killGroup(pid, "SIGTERM") === "refused") {
      left.push(pid);
      say(refusedSentence(pid, "SIGTERM"));
    }
  }
  await sleep(KILL_GRACE_MS);
  for (const pid of pids) {
    if (left.includes(pid) || !table.alive(pid)) continue;
    if (table.killGroup(pid, "SIGKILL") === "refused") {
      left.push(pid);
      say(refusedSentence(pid, "SIGKILL"));
    }
  }
  return left;
}

/**
 * Waits for a Tirion process to exit. When it is still running after its `--timeout` plus 120 seconds, its process
 * group gets SIGTERM, and SIGKILL ten seconds later if it is still there, and the run is reported as timed out.
 */
export async function watchRun(
  proc: RunningProcess,
  timeoutSec: number,
  deps: { table: ProcessTable; timers: Timers; /** Where a refused signal is said. */ log?: (sentence: string) => void },
  /** The night's own limit: the run is stopped after this many milliseconds when that comes before its own limit. */
  stopAfterMs?: number,
): Promise<{ code: number; timedOut: boolean; nightEnded?: boolean }> {
  let finished = false;
  const exit = proc.exited.then((value) => {
    finished = true;
    return value;
  });
  let cancelLimit: () => void = () => undefined;
  const ownMs = (timeoutSec + WATCHDOG_GRACE_SEC) * 1000;
  const nightFirst = stopAfterMs !== undefined && stopAfterMs < ownMs;
  const limit = new Promise<"limit">((resolve) => {
    cancelLimit = deps.timers.after(nightFirst ? Math.max(0, stopAfterMs) : ownMs, () => resolve("limit"));
  });
  const first = await Promise.race([exit.then(() => "exit" as const), limit]);
  cancelLimit();
  if (first === "exit") return { code: (await exit).code ?? 1, timedOut: false };

  const signal = (which: GroupSignal): void => {
    if (deps.table.killGroup(proc.pid, which) === "refused") deps.log?.(refusedSentence(proc.pid, which));
  };
  signal("SIGTERM");
  let cancelGrace: () => void = () => undefined;
  const grace = new Promise<void>((resolve) => {
    cancelGrace = deps.timers.after(KILL_GRACE_MS, resolve);
  });
  await Promise.race([exit, grace]);
  cancelGrace();
  if (!finished) signal("SIGKILL");
  return { code: (await exit).code ?? 1, timedOut: true, ...(nightFirst ? { nightEnded: true } : {}) };
}
