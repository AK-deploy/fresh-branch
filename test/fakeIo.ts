// A fake outside world for the command tests: a clock that moves only when someone sleeps, scripted programs,
// and a worker starter whose processes end when the test says so.
import type { Exec, ExecResult, Io } from "../src/realDeps.js";
import type { WorkerExit, WorkerHandle } from "../src/supervisor.js";

export const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });
export const fail = (code: number, stderr = "failed"): ExecResult => ({ code, stdout: "", stderr });

export interface FakeIo extends Io {
  outs: string[];
  errs: string[];
  execCalls: { file: string; args: string[]; cwd?: string }[];
  killed: { pid: number; signal: string }[];
  started: { args: string[]; env: Record<string, string> }[];
  /** The timer processes the program started. */
  timers: { args: string[]; env: Record<string, string> }[];
  /** The worker pids the machine was asked to stay awake for. */
  awake: number[];
  advance(ms: number): void;
  /** The command lines of the processes the fake machine runs, by process id. A process leaves when it is killed. */
  running: Map<number, string>;
}

export interface FakeIoOptions {
  env?: Record<string, string | undefined>;
  start?: string;
  /** The operating system the fake runs on. Default "linux". */
  platform?: string;
  exec?: (file: string, args: string[], cwd: string | undefined) => ExecResult | Promise<ExecResult>;
  /** The default branch `gh repo view` names when the exec answers it with nothing. Default "main". */
  defaultBranch?: string;
  getJson?: Io["getJson"];
  /** Called for each worker start with its number (from 1); returns that worker's exit. */
  worker?: (n: number, args: string[], io: FakeIo) => Promise<WorkerExit> | WorkerExit;
  /** Called for each timer start with its number (from 1); returns that timer's exit. Default: the timer ends at once. */
  timer?: (n: number, args: string[], io: FakeIo) => Promise<WorkerExit> | WorkerExit;
  onSleep?: (calls: number, io: FakeIo) => void;
  onKill?: (pid: number, io: FakeIo) => void;
}

export function fakeIo(root: string, o: FakeIoOptions = {}): FakeIo {
  let ms = Date.parse(o.start ?? "2026-12-21T19:00:00+05:30");
  let sleeps = 0;
  let workers = 0;
  let timers = 0;
  const exec: Exec = async (file, args, opts) => {
    io.execCalls.push({ file, args, cwd: opts?.cwd });
    const answer = o.exec ? await o.exec(file, args, opts?.cwd) : ok();
    // `gh repo view <repo> --json defaultBranchRef` names the default branch unless a test says otherwise.
    if (file === "gh" && args[0] === "repo" && args[1] === "view" && answer.code === 0 && answer.stdout === "") {
      return ok(JSON.stringify({ defaultBranchRef: { name: o.defaultBranch ?? "main" } }));
    }
    return answer;
  };
  const running = new Map<number, string>();
  const io: FakeIo = {
    root,
    running,
    program: "/app/cli.js",
    processes: {
      alive: (pid) => running.has(pid),
      inspect: (pid) => (running.has(pid) ? { startedAt: ms, command: running.get(pid)! } : null),
      killGroup: () => undefined,
    },
    env: o.env ?? {},
    outs: [],
    errs: [],
    execCalls: [],
    killed: [],
    started: [],
    timers: [],
    awake: [],
    platform: o.platform ?? "linux",
    keepAwake: (pid) => void io.awake.push(pid),
    out: (line) => void io.outs.push(line),
    err: (line) => void io.errs.push(line),
    now: () => new Date(ms),
    sleep: async (n) => {
      sleeps += 1;
      ms += n;
      o.onSleep?.(sleeps, io);
    },
    advance: (n) => {
      ms += n;
    },
    exec,
    getJson: o.getJson ?? (async () => ({})),
    startWorker: (args, env): WorkerHandle => {
      workers += 1;
      io.started.push({ args, env });
      running.set(1000 + workers, `node ${io.program} ${args.join(" ")}`);
      const exit = o.worker ? o.worker(workers, args, io) : { code: 0, signal: null };
      return { pid: 1000 + workers, exited: Promise.resolve(exit) };
    },
    startTimer: (args, env): WorkerHandle => {
      timers += 1;
      io.timers.push({ args, env });
      running.set(2000 + timers, `node ${io.program} ${args.join(" ")}`);
      const exit = o.timer ? o.timer(timers, args, io) : { code: 0, signal: null };
      return { pid: 2000 + timers, exited: Promise.resolve(exit) };
    },
    kill: (pid, signal) => {
      io.killed.push({ pid, signal });
      running.delete(pid);
      o.onKill?.(pid, io);
    },
  };
  return io;
}
