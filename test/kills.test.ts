import { describe, expect, it } from "vitest";
import { inflightFrom, readDeaths, recordKills } from "../src/kills.js";
import { appendLine, createMemoryStore, readLedger } from "../src/ledger.js";
import type { LedgerLine, LedgerStore } from "../src/ledger.js";

const item = "pr:7611@08e038d";
const bar = (step: string, action: "start" | "stop", t: string, superstep: number): LedgerLine => ({
  t,
  leg: `${item}/port`,
  superstep,
  kind: "bar",
  role: "Porter",
  item,
  sentence: `Porter ${action} ${step}.`,
  loud: false,
  data: { action, step },
});

function ledgerWith(...lines: LedgerLine[]): LedgerStore {
  const store = createMemoryStore();
  for (const line of lines) appendLine(store, line);
  return store;
}

const death = (t: string, pid: number) => JSON.stringify({ t, pid, code: null, signal: "SIGKILL" });

describe("readDeaths", () => {
  it("reads the supervisor's record and skips torn lines", () => {
    const text = `${death("2026-12-21T22:17:58.000+05:30", 5)}\n{"t":\nnot json\n{"pid":1}\n\n`;
    expect(readDeaths(text)).toEqual([{ t: "2026-12-21T22:17:58.000+05:30", pid: 5, code: null, signal: "SIGKILL" }]);
  });

  it("fills a missing code and signal with null", () => {
    expect(readDeaths(JSON.stringify({ t: "x", pid: 2 }))).toEqual([{ t: "x", pid: 2, code: null, signal: null }]);
  });
});

describe("inflightFrom", () => {
  it("gives the last step that started and did not stop before the death", () => {
    const lines = [bar("port", "start", "2026-12-21T22:00:00+05:30", 1), bar("port", "stop", "2026-12-21T22:10:00+05:30", 2), bar("examine", "start", "2026-12-21T22:12:00+05:30", 3), bar("review", "start", "2026-12-21T22:20:00+05:30", 4)];
    expect(inflightFrom(lines, "2026-12-21T22:15:00+05:30")).toEqual({ step: "examine", item });
    expect(inflightFrom(lines, "2026-12-21T21:00:00+05:30")).toBeNull();
  });
});

describe("recordKills", () => {
  const killedAt = "2026-12-21T22:17:58.000+05:30";
  const back = new Date("2026-12-21T22:18:40+05:30");

  it("writes a kill line and the down and idle states for a death the ledger does not know", () => {
    const ledger = ledgerWith(bar("port", "start", "2026-12-21T22:10:00+05:30", 1));
    expect(recordKills(ledger, death(killedAt, 9), "", back)).toBe(1);
    const lines = readLedger(ledger.read());
    const kill = lines.find((l) => l.kind === "kill")!;
    expect(kill).toMatchObject({ role: "Supervisor", item, loud: true, data: { inflight_step: "port", planned: false, down_s: 42 } });
    expect(kill.sentence).toBe("Killed 22:17:58 during port. Back 22:18:40.");
    expect(lines.filter((l) => l.kind === "state").map((l) => l.data.state)).toEqual(["down", "idle"]);
  });

  it("names the step the timer's own witness gave, and marks the kill as planned", () => {
    const ledger = ledgerWith(bar("port", "start", "2026-12-21T22:10:00+05:30", 1));
    const witness = JSON.stringify({ killed_at: killedAt, pid: 9, step: "push" });
    recordKills(ledger, death(killedAt, 9), witness, back);
    const kill = readLedger(ledger.read()).find((l) => l.kind === "kill")!;
    expect(kill.data).toMatchObject({ inflight_step: "push", planned: true });
  });

  it("does not call a death planned because of a witness line that says the kill was not made", () => {
    const ledger = ledgerWith(bar("port", "start", "2026-12-21T22:10:00+05:30", 1));
    const witness = JSON.stringify({ killed_at: killedAt, pid: 9, step: "push", killed: false, reason: "the worker 9 was no longer running" });
    recordKills(ledger, death(killedAt, 9), witness, back);
    const kill = readLedger(ledger.read()).find((l) => l.kind === "kill")!;
    expect(kill.data).toMatchObject({ inflight_step: "port", planned: false });
  });

  it("records a death only once, however often a worker starts", () => {
    const ledger = createMemoryStore();
    expect(recordKills(ledger, death(killedAt, 9), "", back)).toBe(1);
    expect(recordKills(ledger, death(killedAt, 9), "", back)).toBe(0);
    expect(readLedger(ledger.read()).filter((l) => l.kind === "kill")).toHaveLength(1);
  });

  it("says an unknown step when nothing shows where the worker was", () => {
    const ledger = createMemoryStore();
    recordKills(ledger, death(killedAt, 9), "", back);
    expect(readLedger(ledger.read()).find((l) => l.kind === "kill")!.sentence).toContain("an unknown step");
  });

  it("records nothing when there were no deaths", () => {
    const ledger = createMemoryStore();
    expect(recordKills(ledger, "", "", back)).toBe(0);
    expect(ledger.read()).toBe("");
  });
});
