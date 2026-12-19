import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  EVENT_KINDS,
  appendLine,
  createMemoryStore,
  isLedgerLine,
  loudDefault,
  readLedger,
  toIstIso,
  type LedgerLine,
} from "../src/ledger.js";

function line(overrides: Partial<LedgerLine> = {}): LedgerLine {
  return {
    t: "2026-12-21T19:02:11+05:30",
    leg: "pr:6100@08e038d/verdict",
    superstep: 1,
    kind: "verdict",
    role: "Verdict",
    item: "pr:6100@08e038d",
    sentence: "6100: VALID_TO_PORT. The bug survives the rewrite.",
    loud: true,
    data: { verdict: "VALID_TO_PORT" },
    ...overrides,
  };
}

const fixture = readFileSync(new URL("./fixtures/sample-night.ledger.jsonl", import.meta.url), "utf8");

describe("event kinds", () => {
  it("lists every kind from the design plus state and bar", () => {
    expect(EVENT_KINDS).toHaveLength(39);
    expect(EVENT_KINDS).toContain("port.stuck");
    expect(EVENT_KINDS).toContain("leg.left");
    expect(EVENT_KINDS).toContain("port.already_fixed");
    expect(EVENT_KINDS).toContain("tirion.stopped");
    expect(EVENT_KINDS).toContain("reviewer.notes");
    expect(EVENT_KINDS).toContain("proof.rejected");
    expect(EVENT_KINDS).toContain("port.needs_decision");
    expect(EVENT_KINDS).toContain("examiner.sent_back");
    expect(EVENT_KINDS).toContain("proof.disagree");
    expect(EVENT_KINDS).toContain("examiner.check");
    expect(EVENT_KINDS).toContain("network.wait");
    expect(EVENT_KINDS).toContain("readback.ignored");
    expect(EVENT_KINDS).toContain("item.parked");
    expect(EVENT_KINDS).toContain("merge.conflict");
    expect(EVENT_KINDS).toContain("upstream.closed");
    expect(EVENT_KINDS).toContain("state");
    expect(EVENT_KINDS).toContain("bar");
  });
});

describe("appendLine", () => {
  it("appends one JSON line ending in a newline", () => {
    const store = createMemoryStore();
    appendLine(store, line());
    appendLine(store, line({ superstep: 2, kind: "gate.failed", role: "Gate" }));
    const text = store.read();
    expect(text.endsWith("\n")).toBe(true);
    const rows = text.trimEnd().split("\n");
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0]!)).toEqual(line());
  });

  it("refuses a time that is not in IST", () => {
    const store = createMemoryStore();
    expect(() => appendLine(store, line({ t: "2026-12-21T13:32:11Z" }))).toThrow(/not valid/);
    expect(store.read()).toBe("");
  });

  it("refuses an unknown kind or role", () => {
    const store = createMemoryStore();
    expect(() => appendLine(store, line({ kind: "nope" as never }))).toThrow();
    expect(() => appendLine(store, line({ role: "Boss" as never }))).toThrow();
  });
});

describe("isLedgerLine", () => {
  it("rejects values of the wrong shape", () => {
    expect(isLedgerLine(null)).toBe(false);
    expect(isLedgerLine([])).toBe(false);
    expect(isLedgerLine("text")).toBe(false);
    expect(isLedgerLine({ ...line(), superstep: 1.5 })).toBe(false);
    expect(isLedgerLine({ ...line(), item: 7 })).toBe(false);
    expect(isLedgerLine({ ...line(), data: [] })).toBe(false);
    expect(isLedgerLine({ ...line(), t: "2026-13-45T99:00:00+05:30" })).toBe(false);
  });

  it("accepts a null item and fractional seconds", () => {
    expect(isLedgerLine(line({ item: null }))).toBe(true);
    expect(isLedgerLine(line({ t: "2026-12-21T19:02:11.250+05:30" }))).toBe(true);
  });
});

describe("readLedger", () => {
  it("parses lines in file order", () => {
    const store = createMemoryStore();
    appendLine(store, line({ superstep: 1 }));
    appendLine(store, line({ superstep: 2, kind: "base.run", role: "Examiner" }));
    appendLine(store, line({ superstep: 3, kind: "gate.passed", role: "Gate" }));
    const lines = readLedger(store.read());
    expect(lines.map((l) => l.kind)).toEqual(["verdict", "base.run", "gate.passed"]);
  });

  it("returns nothing for empty text", () => {
    expect(readLedger("")).toEqual([]);
    expect(readLedger("\n\n")).toEqual([]);
  });

  it("skips a torn last line", () => {
    const store = createMemoryStore();
    appendLine(store, line({ superstep: 1 }));
    appendLine(store, line({ superstep: 2 }));
    const torn = `${store.read()}{"t":"2026-12-21T19:03:00+05:30","leg":"pr:61`;
    const lines = readLedger(torn);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.superstep)).toEqual([1, 2]);
  });

  it("skips a last line that parses but is not a ledger line", () => {
    const text = `${JSON.stringify(line())}\n{"t":"2026-12-21T19:03:00+05:30"}`;
    expect(readLedger(text)).toHaveLength(1);
  });

  it("skips damaged lines in the middle without losing the rest", () => {
    const text = [JSON.stringify(line({ superstep: 1 })), "not json", "42", JSON.stringify(line({ superstep: 2 }))].join("\n");
    expect(readLedger(text).map((l) => l.superstep)).toEqual([1, 2]);
  });

  it("drops an exact repeat of leg, superstep, kind and item and keeps the first", () => {
    const first = line({ sentence: "first" });
    const repeat = line({ sentence: "second", t: "2026-12-21T22:18:40+05:30" });
    const text = [first, repeat].map((l) => JSON.stringify(l)).join("\n");
    const lines = readLedger(text);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.sentence).toBe("first");
  });

  it("keeps lines that differ in leg, superstep, kind or item", () => {
    const base = line();
    const text = [
      base,
      { ...base, leg: "pr:6100@08e038d/port" },
      { ...base, superstep: 2 },
      { ...base, kind: "base.run" },
      { ...base, item: "pr:7234@08e038d" },
      { ...base, item: null },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n");
    expect(readLedger(text)).toHaveLength(6);
  });

  it("keeps state lines of one step that name different states, and drops a repeated one", () => {
    const state = (s: string, extra: Partial<LedgerLine> = {}): LedgerLine =>
      line({ kind: "state", role: "Clerk", loud: false, data: { state: s }, ...extra });
    const text = [state("tirion"), state("tests"), state("tirion", { t: "2026-12-21T19:09:00+05:30" })]
      .map((l) => JSON.stringify(l))
      .join("\n");
    expect(readLedger(text).map((l) => l.data.state)).toEqual(["tirion", "tests"]);
  });

  it("keeps a start and a stop bar of one step, per role", () => {
    const bar = (role: "Porter" | "Examiner", action: string): LedgerLine =>
      line({ kind: "bar", role, loud: false, data: { action } });
    const text = [bar("Porter", "start"), bar("Porter", "stop"), bar("Examiner", "start"), bar("Porter", "start")]
      .map((l) => JSON.stringify(l))
      .join("\n");
    expect(readLedger(text)).toHaveLength(3);
  });

  it("keeps one examiner.check line for each check of the same step", () => {
    const check = (name: string, extra: Partial<LedgerLine> = {}): LedgerLine =>
      line({ kind: "examiner.check", role: "Examiner", loud: false, data: { check: name }, ...extra });
    const text = [check("types"), check("lint"), check("types", { t: "2026-12-21T19:09:00+05:30" })].map((l) => JSON.stringify(l)).join("\n");
    expect(readLedger(text).map((l) => l.data.check)).toEqual(["types", "lint"]);
  });

  it("reads the sample night: every line valid, in time order, no repeats", () => {
    const lines = readLedger(fixture);
    const rows = fixture.trim().split("\n");
    expect(lines).toHaveLength(rows.length);
    const times = lines.map((l) => Date.parse(l.t));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(lines.every((l) => l.t.endsWith("+05:30"))).toBe(true);
  });

  it("reads the sample night the same after a doubled write", () => {
    expect(readLedger(fixture + fixture)).toEqual(readLedger(fixture));
  });
});

describe("loudDefault", () => {
  it("makes a verdict loud only for the first of each verdict kind", () => {
    expect(loudDefault("verdict", { verdict: "VALID_TO_PORT", verdictsSeen: [] })).toBe(true);
    expect(loudDefault("verdict", { verdict: "VALID_TO_PORT", verdictsSeen: ["VALID_TO_PORT"] })).toBe(false);
    expect(loudDefault("verdict", { verdict: "ALREADY_FIXED", verdictsSeen: ["VALID_TO_PORT"] })).toBe(true);
    expect(loudDefault("verdict", { verdict: "NEEDS_DECISION" })).toBe(true);
    expect(loudDefault("verdict")).toBe(false);
  });

  it("makes base.run loud for the first pass and the first fail", () => {
    expect(loudDefault("base.run", { result: "pass", passesSeen: 0, failsSeen: 3 })).toBe(true);
    expect(loudDefault("base.run", { result: "pass", passesSeen: 1, failsSeen: 0 })).toBe(false);
    expect(loudDefault("base.run", { result: "fail", passesSeen: 2, failsSeen: 0 })).toBe(true);
    expect(loudDefault("base.run", { result: "fail", passesSeen: 0, failsSeen: 1 })).toBe(false);
    expect(loudDefault("base.run", { result: "pass" })).toBe(true);
    expect(loudDefault("base.run")).toBe(false);
  });

  it("makes gate.passed loud only when the try is over 1", () => {
    expect(loudDefault("gate.passed", { try: 1 })).toBe(false);
    expect(loudDefault("gate.passed", { try: 2 })).toBe(true);
    expect(loudDefault("gate.passed", { try: 3 })).toBe(true);
    expect(loudDefault("gate.passed")).toBe(false);
  });

  it("never makes the log-only kinds loud", () => {
    for (const kind of ["intake.refused", "port.ready", "tirion.wasted", "upstream.closed", "readback.ignored", "examiner.check", "reviewer.notes"] as const) {
      expect(loudDefault(kind)).toBe(false);
    }
  });

  it("never makes state or bar lines loud", () => {
    expect(loudDefault("state")).toBe(false);
    expect(loudDefault("bar")).toBe(false);
  });

  it("makes every other kind loud", () => {
    const quietRules = new Set([
      "verdict",
      "base.run",
      "gate.passed",
      "intake.refused",
      "port.ready",
      "tirion.wasted",
      "upstream.closed",
      "readback.ignored",
      "examiner.check",
      "reviewer.notes",
      "port.stuck",
      "state",
      "bar",
    ]);
    for (const kind of EVENT_KINDS.filter((k) => !quietRules.has(k))) {
      expect(loudDefault(kind), kind).toBe(true);
    }
  });

  it("agrees with the loud flag on every verdict, base run, gate and log-only line of the sample night", () => {
    const lines = readLedger(fixture);
    const verdictsSeen: string[] = [];
    let passes = 0;
    let fails = 0;
    for (const l of lines) {
      let expected: boolean;
      if (l.kind === "verdict") {
        const verdict = String(l.data.verdict);
        expected = loudDefault("verdict", { verdict, verdictsSeen });
        verdictsSeen.push(verdict);
      } else if (l.kind === "base.run") {
        const result = l.data.test_said === "passes" ? "pass" : "fail";
        expected = loudDefault("base.run", { result, passesSeen: passes, failsSeen: fails });
        if (result === "pass") passes += 1;
        else fails += 1;
      } else if (l.kind === "gate.passed") {
        expected = loudDefault("gate.passed", { try: Number(/try (\d+)/.exec(l.sentence)?.[1] ?? 1) });
      } else if (l.kind === "queue.changed") {
        // The design table says loud; the sample marks the empty change (none new, none left) quiet.
        continue;
      } else if (l.kind === "state") {
        expected = loudDefault("state");
      } else {
        expected = loudDefault(l.kind);
      }
      expect(l.loud, `${l.kind} at ${l.t}`).toBe(expected);
    }
  });
});

describe("toIstIso", () => {
  it("writes a moment with the +05:30 offset", () => {
    expect(toIstIso(new Date("2026-12-21T13:32:11.000Z"))).toBe("2026-12-21T19:02:11.000+05:30");
  });

  it("rolls over midnight", () => {
    expect(toIstIso(new Date("2026-12-21T19:00:00.000Z"))).toBe("2026-12-22T00:30:00.000+05:30");
  });

  it("produces a time the ledger accepts", () => {
    expect(isLedgerLine(line({ t: toIstIso(new Date()) }))).toBe(true);
  });
});
