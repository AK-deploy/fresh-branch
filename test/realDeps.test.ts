import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { spawn } from "node:child_process";
import { ghCommandRunner, httpGetJson, nodeExec, nodeWorker, realIo, shellFrom, sonarFetchJson, tirionSpawnFrom, toolRunner } from "../src/realDeps.js";
import type { Exec } from "../src/realDeps.js";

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

  it("shellFrom gives only code and output", async () => {
    expect(await shellFrom(fake(2, "x"))("vitest", ["run"], "/w")).toEqual({ code: 2, stdout: "x" });
  });

  it("tirionSpawnFrom splits the command line into program and arguments, and refuses an empty one", async () => {
    const exec = fake(0, "{}");
    expect(await tirionSpawnFrom(exec)(["tirion", "--prompt", "@p"], { A: "1" }, "/w")).toEqual({ code: 0, stdout: "{}" });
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

describe("realIo", () => {
  it("wires the real clock, streams and worker starter", async () => {
    const io = realIo("/root", { A: "1" }, "/path/cli.js");
    expect(io.root).toBe("/root");
    expect(io.env).toEqual({ A: "1" });
    expect(Math.abs(io.now().getTime() - Date.now())).toBeLessThan(1000);
    await io.sleep(1);
    expect(typeof io.out).toBe("function");
    expect(typeof io.err).toBe("function");
    expect(typeof io.kill).toBe("function");
    expect(typeof io.startWorker).toBe("function");
    expect(typeof io.getJson).toBe("function");
  });
});
