import { describe, expect, it } from "vitest";
import { supervise } from "../src/supervisor.js";
import type { Death, WorkerExit, WorkerHandle } from "../src/supervisor.js";

function harness(exits: WorkerExit[], extra: { shouldRestart?: () => boolean } = {}) {
  let ms = Date.parse("2026-12-21T22:17:58+05:30");
  const log: string[] = [];
  const deaths: Death[] = [];
  const startedAt: number[] = [];
  const seen: [number, number][] = [];
  let pid = 100;
  const deps = {
    start: (): WorkerHandle => {
      pid += 1;
      startedAt.push(ms);
      const exit = exits[startedAt.length - 1] ?? { code: 0, signal: null };
      return { pid, exited: Promise.resolve(exit) };
    },
    now: () => new Date(ms),
    sleep: async (n: number) => {
      ms += n;
    },
    log: (line: string) => log.push(line),
    recordDeath: (d: Death) => deaths.push(d),
    started: (h: WorkerHandle, restarts: number) => seen.push([h.pid, restarts]),
    ...extra,
  };
  return { deps, log, deaths, seen };
}

describe("supervise", () => {
  it("does nothing more when the worker ends on its own", async () => {
    const h = harness([{ code: 0, signal: null }]);
    const result = await supervise(h.deps, { maxRestarts: 3, restartDelayMs: 1000 });
    expect(result).toMatchObject({ starts: 1, finished: true, gaveUp: false, stopped: false, restarts: [] });
    expect(h.log).toEqual([]);
    expect(h.deaths).toEqual([]);
  });

  it("restarts a killed worker and logs the kill and the resume with the down time", async () => {
    const h = harness([{ code: null, signal: "SIGKILL" }, { code: 0, signal: null }]);
    const result = await supervise(h.deps, { maxRestarts: 3, restartDelayMs: 42_000 });
    expect(result.finished).toBe(true);
    expect(result.starts).toBe(2);
    expect(result.restarts).toEqual([{ killedAt: "2026-12-21T22:17:58.000+05:30", resumedAt: "2026-12-21T22:18:40.000+05:30", downSeconds: 42, pid: 101 }]);
    expect(h.log).toEqual([
      "22:17:58  Supervisor  kill  The worker 101 stopped by SIGKILL.",
      "22:18:40  Supervisor  resume  The worker 102 started again after 42 seconds down.",
    ]);
    expect(h.deaths).toEqual([{ t: "2026-12-21T22:17:58.000+05:30", pid: 101, code: null, signal: "SIGKILL" }]);
    expect(h.seen).toEqual([[101, 0], [102, 1]]);
  });

  it("restarts after a crash with an exit code too", async () => {
    const h = harness([{ code: 1, signal: null }, { code: 0, signal: null }]);
    await supervise(h.deps, { maxRestarts: 3, restartDelayMs: 0 });
    expect(h.log[0]).toContain("exited with code 1");
  });

  it("describes an exit with no code", async () => {
    const h = harness([{ code: null, signal: null }, { code: 0, signal: null }]);
    await supervise(h.deps, { maxRestarts: 3, restartDelayMs: 0 });
    expect(h.log[0]).toContain("exited with code unknown");
  });

  it("gives up after too many deaths and says so", async () => {
    const dead: WorkerExit = { code: 1, signal: null };
    const h = harness([dead, dead, dead]);
    const result = await supervise(h.deps, { maxRestarts: 2, restartDelayMs: 0 });
    expect(result).toMatchObject({ finished: false, gaveUp: true, starts: 3 });
    expect(h.log.at(-1)).toContain("died 3 times, so it is not started again");
  });

  it("leaves the worker stopped when the caller says it was stopped on purpose", async () => {
    const h = harness([{ code: null, signal: "SIGKILL" }], { shouldRestart: () => false });
    const result = await supervise(h.deps, { maxRestarts: 3, restartDelayMs: 0 });
    expect(result).toMatchObject({ stopped: true, finished: false, starts: 1 });
    expect(h.deaths).toHaveLength(1);
  });
});
