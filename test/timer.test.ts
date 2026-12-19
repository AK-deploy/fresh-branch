import { describe, expect, it } from "vitest";
import { createMemoryStore, appendLine } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { fireKill, killAtStep, parseWorkerPid, plugNotPulled, readWitnesses, stepStarts, waitForStep } from "../src/timer.js";

const bar = (step: string, action: "start" | "stop", n: number): LedgerLine => ({
  t: "2026-12-21T20:00:00+05:30",
  leg: "pr:1@abc1234/port",
  superstep: n,
  kind: "bar",
  role: "Gate",
  item: "pr:1@abc1234",
  sentence: `Gate ${action} ${step}.`,
  loud: false,
  data: { action, step },
});

const PROGRAM = "/app/cli.js";

/** A fake process table of the test: the command lines of the processes that run, by id. */
function harness(workerPid: number | null = 4242, table: Record<number, string> = { 4242: `node ${PROGRAM} worker --date 2026-12-21` }) {
  const store = createMemoryStore();
  const state = { workerPid, table: { ...table } as Record<number, string> };
  let ms = Date.parse("2026-12-21T20:00:00+05:30");
  const written: { path: string; text: string }[] = [];
  const killed: { pid: number; signal: string }[] = [];
  const order: string[] = [];
  let sleeps = 0;
  const deps = {
    kill: (pid: number, signal: "SIGKILL") => {
      order.push("kill");
      killed.push({ pid, signal });
    },
    append: (path: string, text: string) => {
      order.push("write");
      written.push({ path, text });
    },
    now: () => new Date(ms),
    workerPid: () => state.workerPid,
    commandOf: (pid: number): string | null | undefined => state.table[pid] ?? null,
    program: PROGRAM,
    readLedger: () => store.read(),
    sleep: async (n: number) => {
      sleeps += 1;
      ms += n;
      if (sleeps === 2) appendLine(store, bar("push", "start", 5));
    },
  };
  return { store, deps, written, killed, order, state, sleeps: () => sleeps };
}

describe("fireKill", () => {
  it("kills the worker named in the run folder now, and writes the witness line after the kill", () => {
    const h = harness();
    const witness = fireKill(h.deps, "w.jsonl", "push");
    expect(h.order).toEqual(["kill", "write"]);
    expect(h.killed).toEqual([{ pid: 4242, signal: "SIGKILL" }]);
    expect(witness).toMatchObject({ pid: 4242, step: "push", signal: "SIGKILL", kill_hms: "20:00:00", killed: true });
    expect(readWitnesses(h.written[0]!.text)).toEqual([witness]);
  });

  it("follows the worker id as it changes between two kills", () => {
    const h = harness(4242, { 4242: `node ${PROGRAM} worker`, 4300: `node ${PROGRAM} worker --restarted` });
    h.state.workerPid = 4300;
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ pid: 4300, killed: true });
    expect(h.killed).toEqual([{ pid: 4300, signal: "SIGKILL" }]);
  });

  it("records no kill when the worker has left: a dead id is never signalled", () => {
    const h = harness(4242, {});
    const witness = fireKill(h.deps, "w.jsonl", "push");
    expect(h.killed).toEqual([]);
    expect(witness).toMatchObject({ pid: 4242, killed: false, reason: "the worker 4242 was no longer running" });
    expect(readWitnesses(h.written[0]!.text)).toEqual([witness]);
  });

  it("does not signal a process that is not this program's worker, such as a reused id", () => {
    for (const command of ["/usr/sbin/cupsd", `node ${PROGRAM} timer --date x`, `node /other/cli.js worker`, `node ${PROGRAM} workers`]) {
      const h = harness(4242, { 4242: command });
      expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ killed: false, reason: "the process 4242 is not this program's worker" });
      expect(h.killed).toEqual([]);
    }
  });

  it("knows its worker by a path with letters outside ASCII, as ps prints it in either locale", () => {
    const program = "/Users/a/dé café/cli.js";
    for (const shown of [program, "/Users/a/dM-CM-) cafM-CM-)/cli.js"]) {
      const h = harness(4242, { 4242: `node ${shown} worker --date x` });
      h.deps.program = program;
      expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ pid: 4242, killed: true });
      expect(h.killed).toEqual([{ pid: 4242, signal: "SIGKILL" }]);
    }
    const other = harness(4242, { 4242: "node /Users/a/other/cli.js worker" });
    other.deps.program = program;
    expect(fireKill(other.deps, "w.jsonl", "push")).toMatchObject({ killed: false });
  });

  it("does not kill, and says why, when the process table could not be read", () => {
    const h = harness();
    h.deps.commandOf = () => undefined;
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ pid: 4242, killed: false, reason: "the process table could not be read for the process 4242, so it was not killed" });
    expect(h.killed).toEqual([]);
  });

  it("says so when no worker id was written", () => {
    const h = harness(null);
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ pid: null, killed: false, reason: "the supervisor had not written a worker id" });
    expect(h.killed).toEqual([]);
  });

  it("writes a witness line that says the kill could not be made, and never the line of a kill", () => {
    const h = harness();
    h.deps.kill = () => {
      throw Object.assign(new Error("no"), { code: "EPERM" });
    };
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ killed: false, reason: "the system did not let the worker 4242 be killed" });
    h.deps.kill = () => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    };
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ killed: false, reason: "the signal to the worker 4242 failed (ESRCH)" });
    h.deps.kill = () => {
      throw new Error("odd");
    };
    expect(fireKill(h.deps, "w.jsonl", "push")).toMatchObject({ killed: false, reason: "the signal to the worker 4242 failed" });
    expect(h.written.every((w) => !readWitnesses(w.text).some((x) => x.killed))).toBe(true);
  });

  it("lets a failure to write the witness through", () => {
    const h = harness();
    h.deps.append = () => {
      throw new Error("disk full");
    };
    expect(() => fireKill(h.deps, "w.jsonl", "push")).toThrow("disk full");
  });
});

describe("the worker id file", () => {
  it("is one whole number", () => {
    expect(parseWorkerPid("4242\n")).toBe(4242);
    for (const text of [null, "", "abc", "12 34", "-5", "0", "4242x"]) expect(parseWorkerPid(text)).toBeNull();
  });
});

describe("why the plug was not pulled", () => {
  const failed = (reason: string) => JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: null, step: "push", killed: false, reason });
  const done = JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: 1, step: "push" });

  it("is the last reason when no kill was made, and nothing when one was or none was tried", () => {
    expect(plugNotPulled(`${failed("first")}\n${failed("second")}\n`)).toBe("second");
    expect(plugNotPulled(`${failed("first")}\n${done}\n`)).toBeUndefined();
    expect(plugNotPulled("")).toBeUndefined();
  });

  it("reads an old witness line as a kill, and a failed line without a reason with a plain one", () => {
    expect(readWitnesses(`${done}\n`)[0]).toMatchObject({ killed: true });
    const bare = JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: null, step: "push", killed: false });
    expect(readWitnesses(`${bare}\n`)[0]!.reason).toBe("the reason was not written");
    // A line with no worker id is a witness only when it says the kill was not made.
    expect(readWitnesses(`${JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: null, step: "push" })}\n`)).toEqual([]);
  });
});

describe("readWitnesses", () => {
  it("skips torn lines and lines that are not witnesses", () => {
    const good = JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: 1, step: "push" });
    expect(readWitnesses(`${good}\n{"killed_at":\n\n{"other":1}\nnot json\n`)).toEqual([
      { killed_at: "2026-12-21T20:00:00+05:30", kill_hms: "20:00:00", pid: 1, step: "push", signal: "SIGKILL", killed: true },
    ]);
  });
});

describe("waiting for a step", () => {
  it("counts only starts of the named steps", () => {
    const h = harness();
    appendLine(h.store, bar("push", "start", 1));
    appendLine(h.store, bar("push", "stop", 2));
    appendLine(h.store, bar("commit", "start", 3));
    expect(stepStarts(h.store.read(), ["push"])).toBe(1);
    expect(stepStarts(h.store.read(), ["push", "commit"])).toBe(2);
  });

  it("returns the step once one more has started than when the wait began", async () => {
    const h = harness();
    appendLine(h.store, bar("push", "start", 1)); // an earlier start does not count
    const step = await waitForStep(h.deps, ["push"], { pollMs: 100, timeoutMs: 60_000 });
    expect(step).toBe("push");
    expect(h.sleeps()).toBe(2);
  });

  it("with `since`, counts the starts at or after it, even when they came before the wait began", async () => {
    const h = harness();
    appendLine(h.store, bar("push", "start", 1));
    const since = new Date("2026-12-21T20:00:00+05:30");
    expect(await waitForStep(h.deps, ["push"], { pollMs: 100, timeoutMs: 60_000, since })).toBe("push");
    expect(h.sleeps()).toBe(0);
    // A start before `since` is an earlier night's, and is not counted.
    const h2 = harness();
    appendLine(h2.store, bar("push", "start", 1));
    const later = new Date("2026-12-21T20:00:01+05:30");
    expect(await waitForStep(h2.deps, ["push"], { pollMs: 100, timeoutMs: 500, since: later })).toBeNull();
  });

  it("gives up at the timeout, and when it is cancelled", async () => {
    const h = harness();
    expect(await waitForStep(h.deps, ["open_pr"], { pollMs: 1000, timeoutMs: 2500 })).toBeNull();
    const h2 = harness();
    expect(await waitForStep(h2.deps, ["open_pr"], { pollMs: 1000, timeoutMs: 60_000, cancelled: () => true })).toBeNull();
    expect(h2.sleeps()).toBe(0);
  });

  it("kills at the step and returns the witness, or kills nothing when the step never starts", async () => {
    const h = harness();
    const witness = await killAtStep(h.deps, "w.jsonl", ["push"], { pollMs: 100, timeoutMs: 60_000 });
    expect(witness?.step).toBe("push");
    expect(h.killed).toEqual([{ pid: 4242, signal: "SIGKILL" }]);
    const h2 = harness();
    expect(await killAtStep(h2.deps, "w.jsonl", ["merge"], { pollMs: 1000, timeoutMs: 1500 })).toBeNull();
    expect(h2.killed).toEqual([]);
  });
});
