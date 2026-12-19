import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLedger, type LedgerLine } from "../src/ledger.js";
import { ITEM_WIDTH, ROLE_WIDTH, formatLog, formatLogLine } from "../src/runLog.js";

function line(overrides: Partial<LedgerLine> = {}): LedgerLine {
  return {
    t: "2026-12-21T19:09:23+05:30",
    leg: "pr:6100@08e038d/verdict",
    superstep: 1,
    kind: "verdict",
    role: "Verdict",
    item: "pr:6100@08e038d",
    sentence: "6100: VALID_TO_PORT. The bug survives the rewrite in the moved file.",
    loud: true,
    data: {},
    ...overrides,
  };
}

describe("formatLogLine", () => {
  it("writes time, role, item and sentence in fixed columns", () => {
    const text = formatLogLine(line());
    expect(text).toBe(
      `19:09:23  ${"Verdict".padEnd(ROLE_WIDTH)}  ${"pr:6100@08e038d".padEnd(ITEM_WIDTH)}  6100: VALID_TO_PORT. The bug survives the rewrite in the moved file.`,
    );
  });

  it("keeps the sentence in the same column whatever the role", () => {
    const a = formatLogLine(line({ role: "Gate" }));
    const b = formatLogLine(line({ role: "Supervisor" }));
    expect(a.indexOf("6100:")).toBe(b.indexOf("6100:"));
  });

  it("leaves the item column blank for a line with no item", () => {
    const text = formatLogLine(line({ item: null, role: "Clerk", sentence: "Ended 01:23. 62 not reached." }));
    expect(text).toBe(`19:09:23  ${"Clerk".padEnd(ROLE_WIDTH)}  ${" ".repeat(ITEM_WIDTH)}  Ended 01:23. 62 not reached.`);
  });

  it("uses the time as written, after midnight too", () => {
    expect(formatLogLine(line({ t: "2026-12-22T00:12:45+05:30" })).startsWith("00:12:45  ")).toBe(true);
  });

  it("cuts an item that is too long and puts line breaks in the sentence on one line", () => {
    const text = formatLogLine(line({ item: "pr:123456789@0123456789abcdef", sentence: "two\nlines\t here" }));
    expect(text).toContain("pr:123456789@012  two lines here");
    expect(text).not.toMatch(/[\n\t]/);
  });

  it("drops trailing blanks when the sentence is empty", () => {
    expect(formatLogLine(line({ sentence: "" })).endsWith(" ")).toBe(false);
  });

  it("shows a placeholder when the time cannot be read", () => {
    expect(formatLogLine(line({ t: "garbled" })).startsWith("--:--:--  ")).toBe(true);
  });

  it("is plain text: no tabs, no escape codes", () => {
    const lines = readLedger(readFileSync(new URL("./fixtures/sample-night.ledger.jsonl", import.meta.url), "utf8"));
    for (const l of lines) {
      expect(formatLogLine(l)).toMatch(/^[\x20-\x7e\u00a0-\uffff]+$/);
    }
  });
});

describe("formatLog", () => {
  it("leaves out state and bar lines and joins the rest with newlines", () => {
    const text = formatLog([
      line(),
      line({ kind: "state", role: "Clerk", sentence: "Time state: idle.", loud: false }),
      line({ kind: "bar", loud: false }),
      line({ kind: "gate.failed", role: "Gate", superstep: 2 }),
    ]);
    expect(text.split("\n")).toHaveLength(2);
  });

  it("gives one row per event on the sample night", () => {
    const lines = readLedger(readFileSync(new URL("./fixtures/sample-night.ledger.jsonl", import.meta.url), "utf8"));
    const events = lines.filter((l) => l.kind !== "state");
    const rows = formatLog(lines).split("\n");
    expect(rows).toHaveLength(events.length);
    expect(rows[0]).toContain("Read back: 3 of 4 ticked on the 20 Dec report at 08:12.");
    expect(rows.some((r) => r.includes("Killed 22:17:58 during port (Tirion call)"))).toBe(true);
  });
});
