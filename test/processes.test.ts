import { describe, expect, it } from "vitest";
import { KILL_GRACE_MS, WATCHDOG_GRACE_SEC, nodeProcessTable, nodeTimers, terminateGroups, watchRun } from "../src/processes.js";
import type { GroupSignal, ProcessExit, ProcessTable, Timers } from "../src/processes.js";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeTimers implements Timers {
  pending: { ms: number; fire: () => void; cancelled: boolean }[] = [];
  after(ms: number, fire: () => void): () => void {
    const timer = { ms, fire, cancelled: false };
    this.pending.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }
}

/** A process table with one process, which leaves on the signals the test names. */
function fakeProcess(leavesOn: GroupSignal[]) {
  let exit!: (value: ProcessExit) => void;
  const exited = new Promise<ProcessExit>((resolve) => {
    exit = resolve;
  });
  const signals: GroupSignal[] = [];
  const table: ProcessTable = {
    alive: () => true,
    killGroup(_pid, signal) {
      signals.push(signal);
      if (leavesOn.includes(signal)) exit({ code: null, signal });
    },
  };
  return { running: { pid: 500, exited }, exit, signals, table };
}

describe("the watchdog", () => {
  it("lets a run that ends in time go, and cancels its timer", async () => {
    const p = fakeProcess([]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 60, { table: p.table, timers });
    await flush();
    expect(timers.pending[0]!.ms).toBe((60 + WATCHDOG_GRACE_SEC) * 1000);
    p.exit({ code: 0, signal: null });
    expect(await done).toEqual({ code: 0, timedOut: false });
    expect(timers.pending[0]!.cancelled).toBe(true);
    expect(p.signals).toEqual([]);
  });

  it("stops a run that passes its timeout plus 120 seconds with SIGTERM, and calls it timed out", async () => {
    const p = fakeProcess(["SIGTERM"]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 60, { table: p.table, timers });
    await flush();
    timers.pending[0]!.fire();
    expect(await done).toEqual({ code: 1, timedOut: true });
    expect(p.signals).toEqual(["SIGTERM"]);
    expect(timers.pending[1]!.cancelled).toBe(true);
  });

  it("sends SIGKILL ten seconds after SIGTERM when the group is still there", async () => {
    const p = fakeProcess(["SIGKILL"]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 0, { table: p.table, timers });
    await flush();
    expect(timers.pending[0]!.ms).toBe(120_000);
    timers.pending[0]!.fire();
    await flush();
    expect(p.signals).toEqual(["SIGTERM"]);
    expect(timers.pending[1]!.ms).toBe(KILL_GRACE_MS);
    timers.pending[1]!.fire();
    expect(await done).toMatchObject({ timedOut: true });
    expect(p.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});

describe("the night's own limit on a run", () => {
  it("stops a run at the night's limit when that comes before its own timeout, and says the night ended", async () => {
    const p = fakeProcess(["SIGTERM"]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 1800, { table: p.table, timers }, 5000);
    await flush();
    expect(timers.pending[0]!.ms).toBe(5000);
    timers.pending[0]!.fire();
    expect(await done).toEqual({ code: 1, timedOut: true, nightEnded: true });
    expect(p.signals).toEqual(["SIGTERM"]);
  });

  it("keeps the run's own timeout when the night's limit is later", async () => {
    const p = fakeProcess(["SIGTERM"]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 60, { table: p.table, timers }, 10_000_000);
    await flush();
    expect(timers.pending[0]!.ms).toBe((60 + WATCHDOG_GRACE_SEC) * 1000);
    timers.pending[0]!.fire();
    expect(await done).toEqual({ code: 1, timedOut: true });
  });

  it("stops at once when the night's limit has already passed", async () => {
    const p = fakeProcess(["SIGTERM"]);
    const timers = new FakeTimers();
    const done = watchRun(p.running, 1800, { table: p.table, timers }, -5);
    await flush();
    expect(timers.pending[0]!.ms).toBe(0);
    timers.pending[0]!.fire();
    expect(await done).toMatchObject({ timedOut: true, nightEnded: true });
  });
});

describe("terminating groups", () => {
  it("sends SIGTERM to all, waits ten seconds and sends SIGKILL only to those still alive", async () => {
    const gone = new Set<number>();
    const sent: [number, GroupSignal][] = [];
    const table: ProcessTable = {
      alive: (pid) => !gone.has(pid),
      killGroup(pid, signal) {
        sent.push([pid, signal]);
        if (pid === 1 || signal === "SIGKILL") gone.add(pid);
      },
    };
    const sleeps: number[] = [];
    await terminateGroups([1, 2], table, async (ms) => void sleeps.push(ms));
    expect(sent).toEqual([[1, "SIGTERM"], [2, "SIGTERM"], [2, "SIGKILL"]]);
    expect(sleeps).toEqual([10_000]);
  });

  it("does nothing for no groups", async () => {
    const sleeps: number[] = [];
    await terminateGroups([], nodeProcessTable(() => undefined), async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([]);
  });
});

describe("the real process table and timers", () => {
  const errno = (code: string) => Object.assign(new Error(code), { code });

  it("sees a process that is there and one that is not, and counts a refused look as there", () => {
    expect(nodeProcessTable().alive(process.pid)).toBe(true);
    expect(nodeProcessTable().alive(2 ** 30)).toBe(false);
    expect(nodeProcessTable(() => { throw errno("EPERM"); }).alive(1)).toBe(true);
  });

  it("signals the group by the negative process id, and ignores a group that is already gone", () => {
    const calls: [number, unknown][] = [];
    nodeProcessTable((pid, signal) => void calls.push([pid, signal])).killGroup(77, "SIGTERM");
    expect(calls).toEqual([[-77, "SIGTERM"]]);
    expect(() => nodeProcessTable(() => { throw errno("ESRCH"); }).killGroup(77, "SIGKILL")).not.toThrow();
    expect(() => nodeProcessTable(() => { throw errno("EINVAL"); }).killGroup(77, "SIGKILL")).toThrow("EINVAL");
  });

  it("fires a timer, and a cancelled one never fires", async () => {
    let fired = 0;
    nodeTimers.after(1, () => void (fired += 1));
    nodeTimers.after(1, () => void (fired += 10))();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fired).toBe(1);
  });
});
