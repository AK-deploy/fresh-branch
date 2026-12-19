import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { KILL_GRACE_MS, PS_LOCALE, WATCHDOG_GRACE_SEC, nodeProcessTable, nodePs, nodeTimers, parsePs, psEscaped, refusedSentence, terminateGroups, watchRun } from "../src/processes.js";
import type { GroupSignal, ProcessExit, ProcessTable, Timers } from "../src/processes.js";
import { LONG, grows } from "./fast.js";

describe("parsePs on long hostile text", () => {
  it("reads the start and the command as before", () => {
    expect(parsePs("\n  Mon Dec 21 19:00:03 2026   /usr/bin/tirion run  --x  \n")).toEqual({
      startedAt: new Date(2026, 11, 21, 19, 0, 3).getTime(),
      command: "/usr/bin/tirion run  --x",
    });
    expect(parsePs("Mon Dec 21 19:00:03 2026")).toBeNull();
    expect(parsePs("Mon Dec 21 19:00:03 2026 a\rb")).toBeNull();
    expect(parsePs("Mon Xyz 21 19:00:03 2026 a")).toBeNull();
  });

  it("is quick on a command with a long run of spaces inside it, or after the year", () => {
    const value = grows((n) => [parsePs(`Mon Dec 21 19:00:03 2026 a${" ".repeat(n)}b`), parsePs(`Mon Dec 21 19:00:03 2026${" ".repeat(n)}`)]);
    expect(value[0]?.command).toBe(`a${" ".repeat(LONG)}b`);
    expect(value[1]).toBeNull();
  });
});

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
    inspect: () => ({ startedAt: 0, command: "tirion" }),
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
      inspect: (pid) => (gone.has(pid) ? null : { startedAt: 0, command: "tirion" }),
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

  it("leaves a group the system refuses to signal alone, says so, and does not throw", async () => {
    const errno = (code: string) => Object.assign(new Error(code), { code });
    const sent: [number, unknown][] = [];
    // Group 1 belongs to someone else: any signal to it is refused. Group 2 is ours and ignores SIGTERM.
    const table = nodeProcessTable((pid, signal) => {
      sent.push([pid, signal]);
      if (pid === -1) throw errno("EPERM");
    });
    const said: string[] = [];
    const refused = await terminateGroups([1, 2], table, async () => undefined, (s) => void said.push(s));
    expect(refused).toEqual([1]);
    expect(said).toEqual([refusedSentence(1, "SIGTERM")]);
    expect(said[0]).toBe("The system did not let SIGTERM reach the process 1, so it is not ours and was left alone.");
    // The refused group gets no second signal; the other one still gets SIGKILL.
    expect(sent.filter(([, s]) => s === "SIGKILL")).toEqual([[-2, "SIGKILL"]]);
  });

  it("says a refused SIGKILL too, and reports it", async () => {
    const said: string[] = [];
    const table: ProcessTable = {
      alive: () => true,
      inspect: () => ({ startedAt: 0, command: "tirion" }),
      killGroup: (_pid, signal) => (signal === "SIGKILL" ? "refused" : undefined),
    };
    expect(await terminateGroups([9], table, async () => undefined, (s) => void said.push(s))).toEqual([9]);
    expect(said).toEqual([refusedSentence(9, "SIGKILL")]);
  });

  it("stays quiet about refusals when it is given nowhere to say them", async () => {
    const table: ProcessTable = { alive: () => true, inspect: () => null, killGroup: () => "refused" };
    expect(await terminateGroups([9], table, async () => undefined)).toEqual([9]);
  });

  it("says a refused watchdog signal and still reports the run as timed out", async () => {
    const p = fakeProcess(["SIGKILL"]);
    const said: string[] = [];
    const table: ProcessTable = { ...p.table, killGroup: (pid, signal) => (p.table.killGroup(pid, signal), signal === "SIGKILL" ? undefined : "refused") };
    const timers = new FakeTimers();
    const done = watchRun(p.running, 0, { table, timers, log: (s) => void said.push(s) });
    await flush();
    timers.pending[0]!.fire();
    await flush();
    timers.pending[1]!.fire();
    expect(await done).toMatchObject({ timedOut: true });
    expect(said).toEqual([refusedSentence(500, "SIGTERM")]);
  });
});

describe("the real process table and timers", () => {
  const errno = (code: string) => Object.assign(new Error(code), { code });

  it("sees a process that is there and one that is not, and counts a refused look as not ours", () => {
    expect(nodeProcessTable().alive(process.pid)).toBe(true);
    expect(nodeProcessTable().alive(2 ** 30)).toBe(false);
    expect(nodeProcessTable(() => { throw errno("EPERM"); }).alive(1)).toBe(false);
  });

  it("does not throw when a signal is refused, and says so in what it returns", () => {
    const table = nodeProcessTable(() => { throw errno("EPERM"); });
    expect(table.killGroup(1, "SIGTERM")).toBe("refused");
    expect(table.killGroup(1, "SIGKILL")).toBe("refused");
  });

  it("reads the start and the command line of a process from ps", () => {
    const table = nodeProcessTable(() => undefined, (pid) => (pid === 7 ? "Mon Dec 21 19:00:03 2026 /usr/local/bin/tirion exec --json  \n" : null));
    expect(table.inspect(7)).toEqual({ startedAt: new Date(2026, 11, 21, 19, 0, 3).getTime(), command: "/usr/local/bin/tirion exec --json" });
    expect(table.inspect(8)).toBeNull();
    // A line that cannot be read is not a process that is gone.
    expect(nodeProcessTable(() => undefined, () => "nonsense").inspect(7)).toBe("unknown");
  });

  it("says unknown, not gone, when ps could not be run or timed out", () => {
    const failing = (error: unknown) => nodeProcessTable(() => undefined, () => { throw error; });
    expect(failing(Object.assign(new Error("spawn ps ENOENT"), { code: "ENOENT" })).inspect(7)).toBe("unknown");
    expect(failing(Object.assign(new Error("spawnSync ps ETIMEDOUT"), { code: "ETIMEDOUT", status: null })).inspect(7)).toBe("unknown");
    expect(failing(new Error("odd")).inspect(7)).toBe("unknown");
  });

  it("runs ps under a UTF-8 locale", () => {
    expect(PS_LOCALE).toBe("en_US.UTF-8");
  });

  it("writes a path as the C locale's ps prints it", () => {
    expect(psEscaped("dé café/cli.js")).toBe("dM-CM-) cafM-CM-)/cli.js");
    expect(psEscaped("/app/cli.js")).toBe("/app/cli.js");
    // A byte whose low seven bits are a control character gets the caret form.
    expect(psEscaped("\u0100")).toBe("M-DM-^@");
  });

  it("reads a path with letters outside ASCII from the real ps as it is", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)", "dé café/cli.js"], { stdio: "ignore" });
    try {
      const pid = child.pid!;
      let text: string | null = null;
      try {
        text = nodePs(pid);
      } catch {
        return;
      }
      // Where there is no ps or no such locale, nothing is claimed; macOS keeps the path whole under UTF-8.
      if (text !== null && process.platform === "darwin") expect(parsePs(text)?.command).toContain("dé café/cli.js");
    } finally {
      child.kill();
    }
  });

  it("parses the start in the shapes ps prints it, and refuses a line that does not fit", () => {
    expect(parsePs("Tue Jan  5 03:04:05 2027 node a.js")).toEqual({ startedAt: new Date(2027, 0, 5, 3, 4, 5).getTime(), command: "node a.js" });
    expect(parsePs("\n\nTue Jan  5 03:04:05 2027 node a.js\nsecond line")?.command).toBe("node a.js");
    expect(parsePs("")).toBeNull();
    expect(parsePs("Tue Foo  5 03:04:05 2027 node a.js")).toBeNull();
    expect(parsePs("Tue Jan  5 03:04:05 2027")).toBeNull();
  });

  it("asks the real ps about this process, and about none that is not there", () => {
    const text = nodePs(process.pid);
    // A machine with no ps leaves this process unseen; where there is one, it shows this one starting before now.
    if (text !== null) {
      const info = parsePs(text);
      expect(info).not.toBeNull();
      expect(info!.startedAt).toBeLessThanOrEqual(Date.now());
      expect(info!.command).toContain("node");
    }
    expect(nodePs(2 ** 30)).toBeNull();
  });

  it("signals the group by the negative process id, and ignores a group that is already gone", () => {
    const calls: [number, unknown][] = [];
    nodeProcessTable((pid, signal) => void calls.push([pid, signal])).killGroup(77, "SIGTERM");
    expect(calls).toEqual([[-77, "SIGTERM"]]);
    expect(() => nodeProcessTable(() => { throw errno("ESRCH"); }).killGroup(77, "SIGKILL")).not.toThrow();
    expect(() => nodeProcessTable(() => { throw errno("EINVAL"); }).killGroup(77, "SIGKILL")).toThrow("EINVAL");
    expect(nodeProcessTable(() => { throw errno("ESRCH"); }).killGroup(77, "SIGKILL")).toBeUndefined();
  });

  it("fires a timer, and a cancelled one never fires", async () => {
    let fired = 0;
    nodeTimers.after(1, () => void (fired += 1));
    nodeTimers.after(1, () => void (fired += 10))();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fired).toBe(1);
  });
});
