// The supervisor: restarts the worker if it dies, and logs `kill` and `resume` lines with the down time.
// It never touches the ledger; it keeps its own log and its own record of deaths, so the worker stays the only writer.
// Product design: section 6 "Setup" (a supervisor that restarts the worker if it dies).
import { toIstIso } from "./ledger.js";

export interface WorkerExit {
  code: number | null;
  signal: string | null;
}

/** A running worker process, as the supervisor sees it. */
export interface WorkerHandle {
  pid: number;
  exited: Promise<WorkerExit>;
}

/** One death, written to the supervisor's own record. */
export interface Death {
  /** ISO time with the +05:30 offset. */
  t: string;
  pid: number;
  code: number | null;
  signal: string | null;
}

export interface SupervisorDeps {
  /** Starts a worker. The same call serves the first start and every restart. */
  start(): WorkerHandle;
  now(): Date;
  sleep(ms: number): Promise<void>;
  /** Appends one plain text line to the supervisor's log. */
  log(line: string): void;
  recordDeath(death: Death): void;
  /** Called after every start, with the number of restarts so far, so a timer can watch the new worker. */
  started?(handle: WorkerHandle, restarts: number): void;
  /** Asked after each death. When it answers false the worker is left stopped, because the caller stopped it on purpose. */
  shouldRestart?(): boolean;
}

export interface SupervisorOptions {
  /** Give up after this many restarts. */
  maxRestarts: number;
  /** Wait this long between a death and the next start. */
  restartDelayMs: number;
}

export interface Restart {
  killedAt: string;
  resumedAt: string;
  downSeconds: number;
  pid: number;
}

export interface SupervisorResult {
  starts: number;
  restarts: Restart[];
  /** True when the worker ended on its own with exit code 0. */
  finished: boolean;
  /** True when the supervisor stopped restarting because the limit was reached. */
  gaveUp: boolean;
  /** True when the caller stopped the worker on purpose, so it was not started again. */
  stopped: boolean;
  lastExit: WorkerExit;
}

function logLine(at: Date, kind: "kill" | "resume", sentence: string): string {
  return `${toIstIso(at).slice(11, 19)}  Supervisor  ${kind}  ${sentence}`;
}

function describeExit(exit: WorkerExit): string {
  if (exit.signal) return `stopped by ${exit.signal}`;
  return `exited with code ${exit.code ?? "unknown"}`;
}

/** Runs the worker until it ends on its own, restarting it each time it dies. */
export async function supervise(deps: SupervisorDeps, opts: SupervisorOptions): Promise<SupervisorResult> {
  const restarts: Restart[] = [];
  let handle = deps.start();
  let starts = 1;
  deps.started?.(handle, 0);
  for (;;) {
    const exit = await handle.exited;
    if (exit.code === 0 && exit.signal === null) {
      return { starts, restarts, finished: true, gaveUp: false, stopped: false, lastExit: exit };
    }
    const diedAt = deps.now();
    deps.recordDeath({ t: toIstIso(diedAt), pid: handle.pid, code: exit.code, signal: exit.signal });
    deps.log(logLine(diedAt, "kill", `The worker ${handle.pid} ${describeExit(exit)}.`));
    if (deps.shouldRestart && !deps.shouldRestart()) {
      return { starts, restarts, finished: false, gaveUp: false, stopped: true, lastExit: exit };
    }
    if (restarts.length >= opts.maxRestarts) {
      deps.log(logLine(deps.now(), "kill", `The worker has died ${restarts.length + 1} times, so it is not started again.`));
      return { starts, restarts, finished: false, gaveUp: true, stopped: false, lastExit: exit };
    }
    await deps.sleep(opts.restartDelayMs);
    const deadPid = handle.pid;
    handle = deps.start();
    starts += 1;
    const resumedAt = deps.now();
    const downSeconds = Math.max(0, Math.round((resumedAt.getTime() - diedAt.getTime()) / 1000));
    restarts.push({ killedAt: toIstIso(diedAt), resumedAt: toIstIso(resumedAt), downSeconds, pid: deadPid });
    deps.log(logLine(resumedAt, "resume", `The worker ${handle.pid} started again after ${downSeconds} seconds down.`));
    deps.started?.(handle, restarts.length);
  }
}
