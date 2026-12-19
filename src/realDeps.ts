// The real adapters: processes and HTTP behind the small interfaces the rest of the program uses.
// Each is a thin wrapper around a primitive that tests can replace (an exec function, a fetch function).
import { execFile, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { nodeProcessTable, nodeTimers, watchRun } from "./processes.js";
import type { ProcessExit, ProcessTable, Timers } from "./processes.js";
import type { Shell } from "./crew.js";
import { withoutHookOptions } from "./gitOps.js";
import { scrubLocal } from "./localPaths.js";
import type { LocalRoots } from "./localPaths.js";
import type { ToolRunner } from "./gitOps.js";
import type { CommandRunner } from "./github.js";
import type { FetchJson } from "./sonar.js";
import type { TirionSpawn } from "./tirion.js";
import type { WorkerHandle } from "./supervisor.js";
import { CAFFEINATE } from "./systemTools.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** True when the program was stopped because it passed its time limit. */
  timedOut?: boolean;
}

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** The program and everything it started are stopped after this long, and the run says it timed out. Default: no limit. */
  timeoutMs?: number;
}

/** Runs a program to its end. It never rejects: a program that cannot start gives code 127. */
export type Exec = (file: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

const MAX_BUFFER = 256 * 1024 * 1024;

export const nodeExec: Exec = (file, args, opts = {}) =>
  new Promise((resolve) => {
    const limited = opts.timeoutMs !== undefined && opts.timeoutMs > 0;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    // A program with a time limit leads its own process group, so its helpers (a test runner's workers) stop with it.
    const child = execFile(file, args, { cwd: opts.cwd, env: opts.env ? { ...process.env, ...opts.env } : process.env, maxBuffer: MAX_BUFFER, encoding: "utf8", ...(limited ? { detached: true } : {}) }, (error, stdout, stderr) => {
      if (timer) clearTimeout(timer);
      if (!error) return resolve({ code: 0, stdout, stderr });
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return resolve({ code: 127, stdout, stderr: `${file} was not found.` });
      resolve({ code: typeof code === "number" ? code : 1, stdout, stderr: stderr || error.message, ...(timedOut ? { timedOut: true } : {}) });
    });
    if (limited) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          if (child.pid === undefined) throw new Error("no pid");
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, opts.timeoutMs);
    }
  });

/** `git`, `gh` and `pnpm` as one function. A command that fails rejects, with the program's own words. */
export function toolRunner(exec: Exec, cwd?: string, roots?: LocalRoots): ToolRunner {
  return async (tool, args, opts = {}) => {
    const where = opts.cwd ?? cwd;
    const options: ExecOptions = {};
    if (where) options.cwd = where;
    if (opts.timeoutMs !== undefined) options.timeoutMs = opts.timeoutMs;
    const result = await exec(tool, args, options);
    if (result.code !== 0) {
      const sentence = `The command "${tool} ${withoutHookOptions(args).slice(0, 3).join(" ")}" failed with code ${result.code}: ${result.stderr.trim().split("\n")[0] ?? ""}`.trim();
      // The sentence reaches park reasons and the report, so the folders of this machine are written as words.
      throw new Error(roots ? scrubLocal(sentence, roots) : sentence);
    }
    return result.stdout;
  };
}

/** `gh` alone, for the read-only GitHub reader. */
export function ghCommandRunner(tools: ToolRunner): CommandRunner {
  return (args) => tools("gh", args);
}

export function shellFrom(exec: Exec): Shell {
  return async (command, args, cwd, opts = {}) => {
    const result = await exec(command, args, opts.timeoutMs === undefined ? { cwd } : { cwd, timeoutMs: opts.timeoutMs });
    return { code: result.code, stdout: result.stdout, stderr: result.stderr, ...(result.timedOut ? { timedOut: true } : {}) };
  };
}

/** Tirion's own command line, run to its end. Its exit code and its standard output come back as they are. */
export function tirionSpawnFrom(exec: Exec): TirionSpawn {
  return async (argv, env, cwd) => {
    const [file, ...rest] = argv;
    if (!file) throw new Error("The Tirion command line is empty.");
    const result = await exec(file, rest, { cwd, env });
    return { code: result.code, stdout: result.stdout, stderr: result.stderr };
  };
}

/** The part of a child process that the detached Tirion spawn uses. */
export interface ChildLike {
  pid?: number;
  once(event: string, listener: (...args: any[]) => void): unknown;
}

export interface DetachedDeps {
  spawnFn(file: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined>; detached: true; stdio: ["ignore", number, number] }): ChildLike;
  openLog(path: string): number;
  closeLog(fd: number): void;
  readLog(path: string): string;
  makeDir(dir: string): void;
  table: ProcessTable;
  timers: Timers;
  /** The clock, in milliseconds since the epoch. Default: `Date.now`. */
  now?: () => number;
}

function realDetached(): DetachedDeps {
  return {
    spawnFn: (file, args, opts) => spawn(file, args, opts),
    openLog: (path) => openSync(path, "w"),
    closeLog: (fd) => closeSync(fd),
    readLog: (path) => readFileSync(path, "utf8"),
    makeDir: (dir) => void mkdirSync(dir, { recursive: true }),
    table: nodeProcessTable(),
    timers: nodeTimers,
  };
}

/**
 * Tirion as a process of its own, in its own process group, so it outlives a worker that is killed. Its output goes to
 * the log file the journal names, and the file is read once the process has ended. The watchdog stops a run that passes
 * its `--timeout` plus 120 seconds.
 */
export function detachedTirionSpawn(over: Partial<DetachedDeps> = {}): TirionSpawn {
  const d = { ...realDetached(), ...over };
  return async (argv, env, cwd, hooks) => {
    const [file, ...rest] = argv;
    if (!file) throw new Error("The Tirion command line is empty.");
    if (!hooks) throw new Error("A detached Tirion run needs a log file, and none was given.");
    d.makeDir(dirname(hooks.logPath));
    const out = d.openLog(hooks.logPath);
    const err = d.openLog(`${hooks.logPath}.err`);
    let child: ChildLike;
    try {
      child = d.spawnFn(file, rest, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", out, err] });
    } finally {
      d.closeLog(out);
      d.closeLog(err);
    }
    const exited = new Promise<ProcessExit>((resolve) => {
      child.once("error", () => resolve({ code: 127, signal: null }));
      child.once("exit", (code: number | null, signal: string | null) => resolve({ code, signal }));
    });
    if (child.pid === undefined) return { code: (await exited).code ?? 127, stdout: "" };
    hooks.started(child.pid);
    const stopAfterMs = hooks.stopAtMs === undefined ? undefined : hooks.stopAtMs - (d.now ?? Date.now)();
    const done = await watchRun({ pid: child.pid, exited }, hooks.timeoutSec, { table: d.table, timers: d.timers }, stopAfterMs);
    let stderr = "";
    try {
      stderr = d.readLog(`${hooks.logPath}.err`);
    } catch {
      // Without the error output the run is read from its standard output alone.
    }
    return { code: done.code, stdout: d.readLog(hooks.logPath), stderr, timedOut: done.timedOut, ...(done.nightEnded ? { nightEnded: true } : {}) };
  };
}

/** A public read: a URL in, parsed JSON out. A reply that is not a success rejects with a plain sentence. */
export type GetJson = (url: string, headers?: Record<string, string>) => Promise<unknown>;

export type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export function httpGetJson(fetchFn: FetchFn): GetJson {
  return async (url, headers = {}) => {
    const response = await fetchFn(url, { headers: { accept: "application/json", ...headers } });
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status} for ${new URL(url).pathname}.`);
    return response.json();
  };
}

export const SONAR_BASE = "https://sonarcloud.io";

/** SonarQube's Web API. A token is sent only when given; the judge's reads need none. */
export function sonarFetchJson(getJson: GetJson, token?: string, base: string = SONAR_BASE): FetchJson {
  return (path, params) => {
    const url = new URL(`${base}/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return getJson(url.toString(), token ? { authorization: `Bearer ${token}` } : {});
  };
}

/** Everything the commands touch outside the run folder. The program wires real ones; tests pass fakes. */
export interface Io {
  /** The folder that holds `runs/`. */
  root: string;
  env: Record<string, string | undefined>;
  /** The path of this program's command line entry. A worker's command line holds it. */
  program: string;
  out(line: string): void;
  err(line: string): void;
  now(): Date;
  sleep(ms: number): Promise<void>;
  exec: Exec;
  getJson: GetJson;
  /** Starts the worker as its own process with these arguments of the program. */
  startWorker(args: string[], env: Record<string, string>): WorkerHandle;
  /** Starts the kill timer as its own process with these arguments of the program. */
  startTimer(args: string[], env: Record<string, string>): WorkerHandle;
  kill(pid: number, signal: "SIGKILL"): void;
  /** The operating system, as `process.platform` names it: "darwin" on a Mac. */
  platform: string;
  /** Keeps the machine awake for as long as this process lives. Only the Mac has the program for it. */
  keepAwake(pid: number): void;
  /** Starts Tirion detached, with a log file. Without it, Tirion runs through `exec` and is not journaled in a process group. */
  tirion?: TirionSpawn;
  /** The process table, to see whether a Tirion from a killed worker still runs. */
  processes?: ProcessTable;
}

type SpawnFn = typeof spawn;

/** `caffeinate -dimsu -w <pid>`: the machine stays awake until that process ends. A machine without the program carries on. */
export function holdAwake(pid: number, spawnFn: SpawnFn = spawn): void {
  const child = spawnFn(CAFFEINATE, ["-dimsu", "-w", String(pid)], { stdio: "ignore", detached: true });
  child.once("error", () => undefined);
  child.unref();
}

/** The real Io: the process's own streams, clock, child processes and network. */
export function realIo(root: string, env: Record<string, string | undefined>, program: string): Io {
  return {
    root,
    env,
    program,
    out: (line) => void process.stdout.write(`${line}\n`),
    err: (line) => void process.stderr.write(`${line}\n`),
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    exec: nodeExec,
    // A request that hangs fails after a minute with a time-out, which the worker waits through like any network failure.
    getJson: httpGetJson((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) })),
    startWorker: (args, extra) => nodeWorker(process.execPath, [program, ...args], extra),
    startTimer: (args, extra) => nodeWorker(process.execPath, [program, ...args], extra),
    kill: (pid, signal) => void process.kill(pid, signal),
    platform: process.platform,
    keepAwake: (pid) => holdAwake(pid),
    tirion: detachedTirionSpawn(),
    processes: nodeProcessTable(),
  };
}

/** Starts a long-lived worker process. Its output goes to the parent's own streams. */
export function nodeWorker(file: string, args: string[], env: Record<string, string>, spawnFn: SpawnFn = spawn): WorkerHandle {
  const child = spawnFn(file, args, { env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("error", () => resolve({ code: 127, signal: null }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { pid: child.pid ?? -1, exited };
}
