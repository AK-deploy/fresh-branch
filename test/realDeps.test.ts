import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { spawn } from "node:child_process";
import { STOP_SIGNALS, detachedTirionSpawn, ghCommandRunner, holdAwake, httpGetJson, nodeExec, nodeWorker, realIo, runningGroupIds, shellFrom, sonarFetchJson, stopCommandsOnSignals, stopRunningGroups, tirionSpawnFrom, toolRunner, trackGroup } from "../src/realDeps.js";
import type { DetachedDeps, Exec } from "../src/realDeps.js";

const pidExists = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const groupExists = (pgid: number): boolean => pidExists(-pgid);

/** True once the check turns false, looked at for up to two seconds. */
async function goneSoon(exists: () => boolean): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (!exists()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

describe("nodeExec", () => {
  it("runs a program and gives its output", async () => {
    const result = await nodeExec(process.execPath, ["-e", "process.stdout.write('hello')"]);
    expect(result).toMatchObject({ code: 0, stdout: "hello" });
  });

  it("gives the exit code and the error words of a program that fails", async () => {
    const result = await nodeExec(process.execPath, ["-e", "process.stderr.write('bad');process.exit(3)"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("bad");
  });

  it("stops a program at its time limit and says it timed out", async () => {
    const started = Date.now();
    const result = await nodeExec(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(20_000);
    const quick = await nodeExec(process.execPath, ["-e", "process.stdout.write('ok')"], { timeoutMs: 20_000 });
    expect(quick).toMatchObject({ code: 0, stdout: "ok" });
    expect(quick.timedOut).toBeUndefined();
    const fails = await nodeExec(process.execPath, ["-e", "process.exit(3)"], { timeoutMs: 20_000 });
    expect(fails.code).toBe(3);
    expect(fails.timedOut).toBeUndefined();
  });

  it("stops a shell and the background helper it started, and returns at the limit", async () => {
    const started = Date.now();
    const result = await nodeExec("sh", ["-c", "sleep 30 & echo $!; echo $$; sleep 30"], { timeoutMs: 1000 });
    expect(Date.now() - started).toBeLessThan(7000);
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
    const [helper, leader] = result.stdout.trim().split("\n").map(Number) as [number, number];
    expect(await goneSoon(() => groupExists(leader))).toBe(true);
    expect(await goneSoon(() => pidExists(helper))).toBe(true);
  }, 15_000);

  it("stops a forked busy worker that holds the output pipes, and leaves nothing running", async () => {
    const main = [
      "const { spawn } = require('node:child_process');",
      "const w = spawn(process.execPath, ['-e', 'while(true){}'], { stdio: ['ignore', 'inherit', 'inherit'] });",
      "console.log(w.pid); console.log(process.pid);",
      "setInterval(() => {}, 1000);",
    ].join("");
    const started = Date.now();
    const result = await nodeExec(process.execPath, ["-e", main], { timeoutMs: 1000 });
    expect(Date.now() - started).toBeLessThan(7000);
    expect(result.timedOut).toBe(true);
    const [worker, leader] = result.stdout.trim().split("\n").map(Number) as [number, number];
    expect(await goneSoon(() => groupExists(leader))).toBe(true);
    expect(await goneSoon(() => pidExists(worker))).toBe(true);
  }, 15_000);

  it("kills with SIGKILL a program that ignores SIGTERM, five seconds after the limit", async () => {
    const script = "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000);";
    const started = Date.now();
    const result = await nodeExec(process.execPath, ["-e", script], { timeoutMs: 500 });
    const took = Date.now() - started;
    expect(result.timedOut).toBe(true);
    expect(took).toBeGreaterThanOrEqual(4500);
    expect(took).toBeLessThan(6500);
    expect(await goneSoon(() => groupExists(Number(result.stdout.trim())))).toBe(true);
  }, 15_000);

  it("kills with SIGKILL a helper that ignores SIGTERM and holds no pipe, after its leader has left", async () => {
    const result = await nodeExec("sh", ["-c", "(trap '' TERM; exec sleep 30 >/dev/null 2>&1) & echo $!; sleep 30"], { timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(await goneSoon(() => pidExists(Number(result.stdout.trim())))).toBe(true);
  }, 15_000);

  it("keeps the output a program wrote before its time limit", async () => {
    const result = await nodeExec(process.execPath, ["-e", "process.stdout.write('before');process.stderr.write('warn');setInterval(() => {}, 1000)"], { timeoutMs: 700 });
    expect(result).toMatchObject({ timedOut: true, stdout: "before", stderr: "warn" });
  });

  it("stops a program that writes more than the output cap", async () => {
    const script = "const chunk = Buffer.alloc(1 << 20, 97); (function w() { while (process.stdout.write(chunk)) {} process.stdout.once('drain', w); })();";
    const result = await nodeExec(process.execPath, ["-e", script], { maxOutputBytes: 4 * 1024 * 1024 });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("more output");
    expect(result.stdout.length).toBeLessThanOrEqual(4 * 1024 * 1024);
  }, 15_000);

  it("gives a plain sentence for a program that cannot be run", async () => {
    const result = await nodeExec("/", []);
    expect(result.code).not.toBe(0);
    expect(result.stderr).not.toBe("");
  });

  it("gives code 127 for a program that is not there, and passes the folder and extra environment", async () => {
    expect((await nodeExec("fresh-branch-no-such-program", [])).code).toBe(127);
    const out = await nodeExec(process.execPath, ["-e", "process.stdout.write(process.cwd()+'|'+process.env.FB_TEST)"], { cwd: process.cwd(), env: { FB_TEST: "yes" } });
    expect(out.stdout).toBe(`${process.cwd()}|yes`);
  });
});

describe("the wrappers around exec", () => {
  const fake = (code: number, stdout = "out", stderr = "oops\nmore"): Exec & { calls: unknown[][] } => {
    const calls: unknown[][] = [];
    const exec = (async (file: string, args: string[], opts?: unknown) => {
      calls.push([file, args, opts]);
      return { code, stdout, stderr };
    }) as Exec & { calls: unknown[][] };
    exec.calls = calls;
    return exec;
  };

  it("toolRunner returns standard output, runs in the folder, and rejects with the first line of the error", async () => {
    const ok = fake(0);
    expect(await toolRunner(ok, "/work")("git", ["status"])).toBe("out");
    expect(ok.calls[0]).toEqual(["git", ["status"], { cwd: "/work" }]);
    await expect(toolRunner(fake(1))("gh", ["pr", "list", "--repo", "x"])).rejects.toThrow('"gh pr list --repo" failed with code 1: oops');
    // The hook switch in front of a git command is left out of the sentence.
    await expect(toolRunner(fake(1))("git", ["-c", "core.hooksPath=/dev/null", "push", "origin", "a:b"])).rejects.toThrow('"git push origin a:b" failed with code 1: oops');
  });

  it("toolRunner writes the folders of this machine as words in the sentence of a failed command", async () => {
    const roots = { root: "/Users/ann/fb", worktrees: "/Users/ann/fb-trees", home: "/Users/ann" };
    const failing: Exec = async () => ({ code: 128, stdout: "", stderr: "fatal: cannot open /Users/ann/fb/copy/.git\nmore" });
    await expect(toolRunner(failing, undefined, roots)("git", ["-C", "/Users/ann/fb-trees/pr-1", "status"])).rejects.toThrow(
      'The command "git -C <worktrees>/pr-1 status" failed with code 128: fatal: cannot open <root>/copy/.git',
    );
    await expect(toolRunner(failing)("git", ["-C", "/Users/ann/fb-trees/pr-1", "status"])).rejects.toThrow("/Users/ann/fb-trees/pr-1");
  });

  it("toolRunner runs a tool in another folder with a time limit when asked", async () => {
    const exec = fake(0);
    await toolRunner(exec, "/work")("pnpm", ["install"], { cwd: "/wt/pr-1", timeoutMs: 600_000 });
    expect(exec.calls[0]).toEqual(["pnpm", ["install"], { cwd: "/wt/pr-1", timeoutMs: 600_000 }]);
  });

  it("ghCommandRunner runs gh", async () => {
    const exec = fake(0);
    await ghCommandRunner(toolRunner(exec))(["api", "x"]);
    expect(exec.calls[0]![0]).toBe("gh");
  });

  it("shellFrom gives the code, the output and the error output, and passes the time limit on", async () => {
    const exec = fake(2, "x");
    expect(await shellFrom(exec)("vitest", ["run"], "/w")).toMatchObject({ code: 2, stdout: "x" });
    await shellFrom(exec)("tsx", ["a.ts"], "/w", { timeoutMs: 5 });
    expect(exec.calls[0]).toEqual(["vitest", ["run"], { cwd: "/w" }]);
    expect(exec.calls[1]).toEqual(["tsx", ["a.ts"], { cwd: "/w", timeoutMs: 5 }]);
    const hung: Exec = async () => ({ code: 1, stdout: "", stderr: "", timedOut: true });
    expect(await shellFrom(hung)("vitest", ["run"], "/w", { timeoutMs: 5 })).toMatchObject({ code: 1, timedOut: true });
  });

  it("tirionSpawnFrom splits the command line into program and arguments, and refuses an empty one", async () => {
    const exec = fake(0, "{}");
    expect(await tirionSpawnFrom(exec)(["tirion", "--prompt", "@p"], { A: "1" }, "/w")).toMatchObject({ code: 0, stdout: "{}" });
    expect(exec.calls[0]).toEqual(["tirion", ["--prompt", "@p"], { cwd: "/w", env: { A: "1" } }]);
    await expect(tirionSpawnFrom(exec)([], {}, "/w")).rejects.toThrow("empty");
  });
});

describe("httpGetJson and sonarFetchJson", () => {
  it("reads JSON and sends the accept header", async () => {
    let seen: { url: string; headers?: Record<string, string> } | null = null;
    const get = httpGetJson(async (url, init) => {
      seen = { url, headers: init?.headers };
      return { ok: true, status: 200, json: async () => ({ a: 1 }) };
    });
    expect(await get("https://x.test/a", { extra: "1" })).toEqual({ a: 1 });
    expect(seen!.headers).toMatchObject({ accept: "application/json", extra: "1" });
  });

  it("says which host and path refused it", async () => {
    const get = httpGetJson(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    await expect(get("https://x.test/a/b")).rejects.toThrow("x.test answered 404 for /a/b");
  });

  it("builds a SonarQube URL with its query, and a bearer token only when given", async () => {
    const calls: { url: string; headers?: Record<string, string> }[] = [];
    const getJson = async (url: string, headers?: Record<string, string>) => {
      calls.push({ url, headers });
      return {};
    };
    await sonarFetchJson(getJson)("api/project_pull_requests/list", { project: "a_b" });
    await sonarFetchJson(getJson, "tok", "https://sonar.test")("api/x", { p: "1" });
    expect(calls[0]).toEqual({ url: "https://sonarcloud.io/api/project_pull_requests/list?project=a_b", headers: {} });
    expect(calls[1]).toEqual({ url: "https://sonar.test/api/x?p=1", headers: { authorization: "Bearer tok" } });
  });
});

describe("nodeWorker", () => {
  function fakeSpawn() {
    const child = Object.assign(new EventEmitter(), { pid: 321 });
    const calls: unknown[][] = [];
    const spawnFn = ((file: string, args: string[], opts: unknown) => {
      calls.push([file, args, opts]);
      return child;
    }) as unknown as typeof spawn;
    return { child, calls, spawnFn };
  }

  it("gives the pid and resolves with the exit code or signal", async () => {
    const f = fakeSpawn();
    const handle = nodeWorker("node", ["cli.js", "worker"], { A: "1" }, f.spawnFn);
    expect(handle.pid).toBe(321);
    expect((f.calls[0]![2] as { env: Record<string, string> }).env["A"]).toBe("1");
    f.child.emit("exit", null, "SIGKILL");
    expect(await handle.exited).toEqual({ code: null, signal: "SIGKILL" });
  });

  it("resolves with 127 when the process cannot start", async () => {
    const f = fakeSpawn();
    const handle = nodeWorker("node", [], {}, f.spawnFn);
    f.child.emit("error", new Error("nope"));
    expect(await handle.exited).toEqual({ code: 127, signal: null });
  });

  it("gives pid -1 when there is none", () => {
    const child = Object.assign(new EventEmitter(), { pid: undefined });
    expect(nodeWorker("node", [], {}, (() => child) as unknown as typeof spawn).pid).toBe(-1);
  });
});

describe("detachedTirionSpawn", () => {
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  function fakes(logText = "{}", errText: string | null = "") {
    const child = Object.assign(new EventEmitter(), { pid: 777 as number | undefined });
    const spawned: { file: string; args: string[]; opts: Record<string, unknown> }[] = [];
    const opened: string[] = [];
    const closed: number[] = [];
    const dirs: string[] = [];
    const signals: string[] = [];
    const timers: { ms: number; fire: () => void }[] = [];
    const deps: Partial<DetachedDeps> = {
      spawnFn: (file, args, opts) => {
        spawned.push({ file, args, opts });
        return child;
      },
      openLog: (path) => (opened.push(path), 10 + opened.length),
      closeLog: (fd) => void closed.push(fd),
      readLog: (path) => {
        if (!path.endsWith(".err")) return logText;
        if (errText === null) throw new Error("ENOENT");
        return errText;
      },
      makeDir: (dir) => void dirs.push(dir),
      table: { alive: () => true, inspect: () => ({ startedAt: 0, command: "tirion" }), killGroup: (_pid, signal) => void (signals.push(signal), signal === "SIGTERM" && child.emit("exit", null, "SIGTERM")) },
      timers: { after: (ms, fire) => (timers.push({ ms, fire }), () => undefined) },
    };
    return { child, spawned, opened, closed, dirs, signals, timers, deps };
  }

  it("starts Tirion in its own process group with its output in the log file, tells the journal the pid and gives the log back", async () => {
    const f = fakes('{"type":"run_outcome"}');
    const started: number[] = [];
    const run = detachedTirionSpawn(f.deps)(["tirion", "--prompt", "@p"], { A: "1" }, "/wt/x", { logPath: "/state/tirion/a.jsonl", timeoutSec: 60, started: (pid) => void started.push(pid) });
    await flush();
    expect(f.spawned).toHaveLength(1);
    expect(f.spawned[0]).toMatchObject({ file: "tirion", args: ["--prompt", "@p"], opts: { cwd: "/wt/x", detached: true, stdio: ["ignore", 11, 12] } });
    expect((f.spawned[0]!.opts.env as Record<string, string>).A).toBe("1");
    expect(f.dirs).toEqual(["/state/tirion"]);
    expect(f.opened).toEqual(["/state/tirion/a.jsonl", "/state/tirion/a.jsonl.err"]);
    expect(f.closed).toEqual([11, 12]);
    expect(started).toEqual([777]);
    expect(f.timers[0]!.ms).toBe((60 + 120) * 1000);
    f.child.emit("exit", 0, null);
    expect(await run).toEqual({ code: 0, stdout: '{"type":"run_outcome"}', stderr: "", timedOut: false });
  });

  it("gives back Tirion's error output from the .err file, and none when that file cannot be read", async () => {
    for (const [errText, said] of [["warning: stopped early", "warning: stopped early"], [null, ""]] as const) {
      const f = fakes("{}", errText);
      const run = detachedTirionSpawn(f.deps)(["tirion"], {}, "/w", { logPath: "/l.jsonl", timeoutSec: 10, started: () => undefined });
      await flush();
      f.child.emit("exit", 1, null);
      expect(await run).toMatchObject({ code: 1, stderr: said });
    }
  });

  it("stops a run that passes its timeout plus 120 seconds, and says it timed out", async () => {
    const f = fakes();
    const run = detachedTirionSpawn(f.deps)(["tirion"], {}, "/w", { logPath: "/l.jsonl", timeoutSec: 10, started: () => undefined });
    await flush();
    f.timers[0]!.fire();
    expect(await run).toMatchObject({ timedOut: true });
    expect(f.signals).toEqual(["SIGTERM"]);
  });

  it("stops a run at the night's end plus ten minutes, which comes before its own limit, and says the night ended", async () => {
    const f = fakes();
    const run = detachedTirionSpawn({ ...f.deps, now: () => 1_000 })(["tirion"], {}, "/w", { logPath: "/l.jsonl", timeoutSec: 1800, stopAtMs: 1_000 + 600_000, started: () => undefined });
    await flush();
    expect(f.timers[0]!.ms).toBe(600_000);
    f.timers[0]!.fire();
    expect(await run).toMatchObject({ timedOut: true, nightEnded: true });
    expect(f.signals).toEqual(["SIGTERM"]);
  });

  it("gives code 127 when the program cannot start, and refuses an empty command line or no log", async () => {
    const f = fakes();
    f.child.pid = undefined;
    const run = detachedTirionSpawn(f.deps)(["nope"], {}, "/w", { logPath: "/l.jsonl", timeoutSec: 1, started: () => undefined });
    await flush();
    f.child.emit("error", new Error("ENOENT"));
    expect(await run).toEqual({ code: 127, stdout: "" });
    await expect(detachedTirionSpawn(f.deps)([], {}, "/w", { logPath: "/l", timeoutSec: 1, started: () => undefined })).rejects.toThrow("empty");
    await expect(detachedTirionSpawn(f.deps)(["tirion"], {}, "/w")).rejects.toThrow("needs a log file");
  });

  it("runs a real program detached and reads what it wrote", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fb-detached-"));
    try {
      let pid = 0;
      const run = await detachedTirionSpawn()([process.execPath, "-e", "process.stdout.write('{\"type\":\"ok\"}\\n');process.stderr.write('warn');process.exit(3)"], {}, dir, { logPath: join(dir, "state", "a.jsonl"), timeoutSec: 30, started: (p) => void (pid = p) });
      expect(run).toEqual({ code: 3, stdout: '{"type":"ok"}\n', stderr: "warn", timedOut: false });
      expect(pid).toBeGreaterThan(0);
      expect(readFileSync(join(dir, "state", "a.jsonl"), "utf8")).toBe('{"type":"ok"}\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("holdAwake", () => {
  it("starts caffeinate on the worker's pid, apart from this process, and does not fail when the program is missing", () => {
    const child = Object.assign(new EventEmitter(), { unref: () => void (unrefs += 1) });
    let unrefs = 0;
    const calls: unknown[][] = [];
    const spawnFn = ((file: string, args: string[], opts: unknown) => {
      calls.push([file, args, opts]);
      return child;
    }) as unknown as typeof spawn;
    holdAwake(4242, spawnFn);
    expect(calls).toEqual([["/usr/bin/caffeinate", ["-dimsu", "-w", "4242"], { stdio: "ignore", detached: true }]]);
    expect(unrefs).toBe(1);
    expect(() => child.emit("error", new Error("not found"))).not.toThrow();
  });
});

describe("realIo", () => {
  it("wires the real clock, streams and worker starter", async () => {
    expect(typeof realIo("/r", {}, "/c.js").tirion).toBe("function");
    expect(realIo("/r", {}, "/c.js").processes?.alive(process.pid)).toBe(true);
    const io = realIo("/root", { A: "1" }, "/path/cli.js");
    expect(io.root).toBe("/root");
    expect(io.env).toEqual({ A: "1" });
    expect(Math.abs(io.now().getTime() - Date.now())).toBeLessThan(1000);
    await io.sleep(1);
    expect(typeof io.out).toBe("function");
    expect(typeof io.err).toBe("function");
    expect(typeof io.kill).toBe("function");
    expect(typeof io.startWorker).toBe("function");
    expect(typeof io.startTimer).toBe("function");
    expect(typeof io.getJson).toBe("function");
    expect(io.platform).toBe(process.platform);
    expect(typeof io.keepAwake).toBe("function");
  });
});

describe("stopping the commands on Ctrl-C", () => {
  it("keeps the group of a running command and forgets it when the command ends", async () => {
    expect(runningGroupIds()).toEqual([]);
    const run = nodeExec(process.execPath, ["-e", "setTimeout(() => {}, 300)"]);
    expect(runningGroupIds()).toHaveLength(1);
    await run;
    expect(runningGroupIds()).toEqual([]);
    const untrack = trackGroup(99_999);
    expect(runningGroupIds()).toEqual([99_999]);
    untrack();
    expect(runningGroupIds()).toEqual([]);
  });

  it("sends SIGTERM to each running group, and skips one that is gone", () => {
    const first = trackGroup(41_001);
    const second = trackGroup(41_002);
    const sent: [number, string][] = [];
    const stopped = stopRunningGroups((pgid, signal) => {
      if (pgid === 41_001) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      sent.push([pgid, signal]);
    });
    expect(sent).toEqual([[41_002, "SIGTERM"]]);
    expect(stopped).toEqual([41_002]);
    first();
    second();
  });

  it("stops a real detached command that is still running", async () => {
    const run = nodeExec("sh", ["-c", "sleep 30"]);
    const [pgid] = runningGroupIds();
    expect(pgid).toBeDefined();
    expect(groupExists(pgid!)).toBe(true);
    expect(stopRunningGroups()).toEqual([pgid]);
    const result = await run;
    expect(result.code).not.toBe(0);
    expect(await goneSoon(() => groupExists(pgid!))).toBe(true);
  });

  it("stops the group of a detached Tirion run while it runs, and forgets it after", async () => {
    const child = Object.assign(new EventEmitter(), { pid: 777 as number | undefined });
    const deps: Partial<DetachedDeps> = {
      spawnFn: () => child,
      openLog: () => 5,
      closeLog: () => undefined,
      readLog: () => "{}",
      makeDir: () => undefined,
      table: { alive: () => true, inspect: () => ({ startedAt: 0, command: "tirion" }), killGroup: () => undefined },
      timers: { after: () => () => undefined },
    };
    const run = detachedTirionSpawn(deps)(["tirion"], {}, "/wt", { logPath: "/state/a.jsonl", timeoutSec: 60, started: () => undefined });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(runningGroupIds()).toEqual([777]);
    child.emit("exit", 0, null);
    await run;
    expect(runningGroupIds()).toEqual([]);
  });

  it("sends SIGTERM to the groups and exits on SIGINT, SIGTERM and SIGHUP, but does not listen for SIGKILL", () => {
    const handlers = new Map<string, () => void>();
    const exits: number[] = [];
    let stops = 0;
    stopCommandsOnSignals({ on: (signal, listener) => void handlers.set(signal, listener), exit: (code) => void exits.push(code) }, () => void (stops += 1));
    expect([...handlers.keys()].sort()).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    expect(STOP_SIGNALS.map(([signal]) => signal)).not.toContain("SIGKILL");
    handlers.get("SIGINT")!();
    handlers.get("SIGTERM")!();
    handlers.get("SIGHUP")!();
    expect(stops).toBe(3);
    expect(exits).toEqual([130, 143, 129]);
  });
});
