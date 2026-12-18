// Process groups and the watchdog. The process table and the timers are injected, so tests use a fake table.
// Product design: section 5 "Tirion is journaled the same way".

/** The signals this program sends to a Tirion process group. */
export type GroupSignal = "SIGTERM" | "SIGKILL";

/** The operating system's process table, as far as this program needs it. */
export interface ProcessTable {
  /** True when a process with this id exists. */
  alive(pid: number): boolean;
  /** Sends the signal to the whole process group that the process leads. A group that is already gone is not an error. */
  killGroup(pid: number, signal: GroupSignal): void;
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

/** The real table, over `process.kill`. A negative id reaches the process group. */
export function nodeProcessTable(kill: KillFn = (pid, signal) => void process.kill(pid, signal)): ProcessTable {
  return {
    alive(pid) {
      try {
        kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
      }
    },
    killGroup(pid, signal) {
      try {
        kill(-pid, signal);
      } catch (error) {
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

/** SIGTERM to each group, then SIGKILL to the ones still there after ten seconds. */
export async function terminateGroups(pids: readonly number[], table: ProcessTable, sleep: (ms: number) => Promise<void>): Promise<void> {
  if (pids.length === 0) return;
  for (const pid of pids) table.killGroup(pid, "SIGTERM");
  await sleep(KILL_GRACE_MS);
  for (const pid of pids) if (table.alive(pid)) table.killGroup(pid, "SIGKILL");
}

/**
 * Waits for a Tirion process to exit. When it is still running after its `--timeout` plus 120 seconds, its process
 * group gets SIGTERM, and SIGKILL ten seconds later if it is still there, and the run is reported as timed out.
 */
export async function watchRun(
  proc: RunningProcess,
  timeoutSec: number,
  deps: { table: ProcessTable; timers: Timers },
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

  deps.table.killGroup(proc.pid, "SIGTERM");
  let cancelGrace: () => void = () => undefined;
  const grace = new Promise<void>((resolve) => {
    cancelGrace = deps.timers.after(KILL_GRACE_MS, resolve);
  });
  await Promise.race([exit, grace]);
  cancelGrace();
  if (!finished) deps.table.killGroup(proc.pid, "SIGKILL");
  return { code: (await exit).code ?? 1, timedOut: true, ...(nightFirst ? { nightEnded: true } : {}) };
}
