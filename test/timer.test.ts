import { describe, expect, it } from "vitest";
import { createMemoryStore, appendLine } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { fireKill, killAtStep, readWitnesses, stepStarts, waitForStep } from "../src/timer.js";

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

function harness() {
  const store = createMemoryStore();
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
    readLedger: () => store.read(),
    sleep: async (n: number) => {
      sleeps += 1;
      ms += n;
      if (sleeps === 2) appendLine(store, bar("push", "start", 5));
    },
  };
  return { store, deps, written, killed, order, sleeps: () => sleeps };
}

describe("fireKill", () => {
  it("writes the witness line before it sends SIGKILL", () => {
    const h = harness();
    const witness = fireKill(h.deps, "w.jsonl", 4242, "push");
    expect(h.order).toEqual(["write", "kill"]);
    expect(h.killed).toEqual([{ pid: 4242, signal: "SIGKILL" }]);
    expect(witness).toMatchObject({ pid: 4242, step: "push", signal: "SIGKILL", kill_hms: "20:00:00" });
    expect(readWitnesses(h.written[0]!.text)).toEqual([witness]);
  });

  it("kills nothing when the witness cannot be written", () => {
    const h = harness();
    h.deps.append = () => {
      throw new Error("disk full");
    };
    expect(() => fireKill(h.deps, "w.jsonl", 1, "push")).toThrow("disk full");
    expect(h.killed).toEqual([]);
  });
});

describe("readWitnesses", () => {
  it("skips torn lines and lines that are not witnesses", () => {
    const good = JSON.stringify({ killed_at: "2026-12-21T20:00:00+05:30", pid: 1, step: "push" });
    expect(readWitnesses(`${good}\n{"killed_at":\n\n{"other":1}\nnot json\n`)).toEqual([
      { killed_at: "2026-12-21T20:00:00+05:30", kill_hms: "20:00:00", pid: 1, step: "push", signal: "SIGKILL" },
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
    const witness = await killAtStep(h.deps, "w.jsonl", 77, ["push"], { pollMs: 100, timeoutMs: 60_000 });
    expect(witness?.step).toBe("push");
    expect(h.killed).toEqual([{ pid: 77, signal: "SIGKILL" }]);
    const h2 = harness();
    expect(await killAtStep(h2.deps, "w.jsonl", 77, ["merge"], { pollMs: 1000, timeoutMs: 1500 })).toBeNull();
    expect(h2.killed).toEqual([]);
  });
});
