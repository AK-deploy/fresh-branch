import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LedgerLine } from "../src/ledger.js";
import { readLedger } from "../src/ledger.js";
import { TIME_STATES, accountTime } from "../src/timeStates.js";

function state(t: string, s: string, item: string | null = null): LedgerLine {
  return {
    t,
    leg: "run",
    superstep: 1,
    kind: "state",
    role: "Clerk",
    item,
    sentence: `Time state: ${s}.`,
    loud: false,
    data: { state: s },
  };
}

const sum = (m: Record<string, number>): number => Object.values(m).reduce((a, b) => a + b, 0);

describe("accountTime", () => {
  const start = "2026-12-21T19:00:00+05:30";
  const end = "2026-12-21T20:00:00+05:30";

  it("lists the seven states", () => {
    expect([...TIME_STATES].sort()).toEqual(["down", "idle", "review", "tests", "tirion", "waiting", "window"]);
  });

  it("counts a run with no state lines as idle", () => {
    const { total, byItem } = accountTime([], start, end);
    expect(total.idle).toBe(60);
    expect(sum(total)).toBe(60);
    expect(byItem).toEqual({});
  });

  it("puts each instant in exactly one state, idle before the first line", () => {
    const lines = [
      state("2026-12-21T19:10:00+05:30", "tirion", "pr:1@a"),
      state("2026-12-21T19:40:00+05:30", "tests", "pr:1@a"),
      state("2026-12-21T19:45:00+05:30", "waiting", null),
    ];
    const { total, byItem } = accountTime(lines, start, end);
    expect(total).toEqual({ idle: 10, tirion: 30, tests: 5, waiting: 15, review: 0, down: 0, window: 0 });
    expect(sum(total)).toBe(60);
    expect(byItem["pr:1@a"]).toMatchObject({ tirion: 30, tests: 5 });
    expect(Object.keys(byItem)).toEqual(["pr:1@a"]);
  });

  it("takes the state in force at the start from a line before it", () => {
    const lines = [state("2026-12-21T18:00:00+05:30", "window"), state("2026-12-21T19:20:00+05:30", "idle")];
    const { total } = accountTime(lines, start, end);
    expect(total.window).toBe(20);
    expect(total.idle).toBe(40);
  });

  it("ignores state lines after the end and other kinds of line", () => {
    const other: LedgerLine = { ...state("2026-12-21T19:30:00+05:30", "tirion"), kind: "verdict" };
    const lines = [other, state("2026-12-21T20:30:00+05:30", "down")];
    const { total } = accountTime(lines, start, end);
    expect(total.idle).toBe(60);
    expect(sum(total)).toBe(60);
  });

  it("ignores a state line that names an unknown state", () => {
    const { total } = accountTime([state("2026-12-21T19:10:00+05:30", "napping")], start, end);
    expect(total.idle).toBe(60);
  });

  it("orders lines by time, and by file order at the same instant", () => {
    const lines = [
      state("2026-12-21T19:30:00+05:30", "tests"),
      state("2026-12-21T19:10:00+05:30", "tirion"),
      state("2026-12-21T19:30:00+05:30", "review"),
    ];
    const { total } = accountTime(lines, start, end);
    expect(total).toMatchObject({ idle: 10, tirion: 20, tests: 0, review: 30 });
  });

  it("accepts Date arguments", () => {
    const { total } = accountTime([], new Date(start), new Date(end));
    expect(total.idle).toBe(60);
  });

  it("returns zeros when the run has no length", () => {
    const { total } = accountTime([state(start, "tirion")], start, start);
    expect(sum(total)).toBe(0);
  });

  it("rejects a start or end that is not a time", () => {
    expect(() => accountTime([], "yesterday", end)).toThrow(/not a valid time/);
  });

  describe("on the sample night", () => {
    const lines = readLedger(readFileSync(new URL("./fixtures/sample-night.ledger.jsonl", import.meta.url), "utf8"));
    const expected = JSON.parse(
      readFileSync(new URL("./fixtures/sample-night.expected.json", import.meta.url), "utf8"),
    ) as {
      run_start: string;
      run_end: string;
      run_seconds: number;
      time_states_min: Record<string, number>;
    };
    const { total, byItem } = accountTime(lines, expected.run_start, expected.run_end);

    it("sums to the run length", () => {
      expect(sum(total)).toBeCloseTo(expected.run_seconds / 60, 6);
    });

    it("matches the minutes the design's sample reports for each state", () => {
      for (const s of TIME_STATES) {
        // The sample paints whole seconds and rounds each state to 0.1 min, so allow that much.
        expect(Math.abs(total[s] - expected.time_states_min[s]!), s).toBeLessThanOrEqual(0.11);
      }
    });

    it("keeps a split per item that adds up to no more than the run", () => {
      const items = Object.keys(byItem);
      expect(items.length).toBeGreaterThan(5);
      const all = items.reduce((acc, item) => acc + sum(byItem[item]!), 0);
      expect(all).toBeLessThanOrEqual(sum(total) + 1e-9);
      expect(byItem["pr:7611@08e038d"]!.down).toBeCloseTo(0.7, 1);
    });
  });
});
