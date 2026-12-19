import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import type { CheckpointStore, LegRecord } from "../src/checkpoints.js";
import { adoptionKey, fileJournal } from "../src/journal.js";
import type { JournalEntry, JournalStore } from "../src/journal.js";
import { createMemoryStore, readLedger } from "../src/ledger.js";
import type { LedgerStore } from "../src/ledger.js";
import { legId } from "../src/legs.js";
import type { Item } from "../src/legs.js";
import { DEFAULT_ORPHAN_WAIT_MIN, ORPHAN_CHECK_MS, ORPHAN_EXTRA_STEP_MS, ORPHAN_EXTRA_WAIT_MS, START_SLACK_MS, callState, orphanWaitMin, resolveOrphans } from "../src/orphans.js";
import type { OrphanDeps } from "../src/orphans.js";
import type { GroupSignal, ProcessInfo, ProcessTable } from "../src/processes.js";
import { accountTime } from "../src/timeStates.js";
import { FakeClock } from "./fakeCrew.js";

const START = "2026-12-21T19:00:00+05:30";
const PID = 4242;
const item: Item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix flow arrows", createdAt: "2026-01-01T00:00:00Z", diagramType: "flowchart" };

/** What a process that is the journal's Tirion looks like in the table: it started with the entry, and its command line holds `tirion`. */
const TIRION: ProcessInfo = { startedAt: Date.parse("2026-12-21T13:00:01.000Z"), command: "/usr/local/bin/tirion exec --json" };

/**
 * The process table of the test: a process leaves at a time the test sets, or on a signal, and never otherwise.
 * `looks` says what the table shows for a process that is there; by default it is the journal's Tirion.
 */
class FakeTable implements ProcessTable {
  signals: { pid: number; signal: GroupSignal }[] = [];
  private gone = new Set<number>();
  constructor(
    private clock: FakeClock,
    private exitsAt: Record<number, number> = {},
    private ignoresTerm: number[] = [],
    private looks: Record<number, ProcessInfo> = {},
    /** Process ids the system refuses to signal, or to look at with signal 0. */
    private refuses: number[] = [],
  ) {}
  alive(pid: number): boolean {
    if (this.refuses.includes(pid)) return false;
    return this.inspect(pid) !== null;
  }
  inspect(pid: number): ProcessInfo | null {
    if (this.gone.has(pid)) return null;
    const at = this.exitsAt[pid];
    if (at !== undefined && this.clock.ms >= at) return null;
    return this.looks[pid] ?? TIRION;
  }
  killGroup(pid: number, signal: GroupSignal): "refused" | void {
    this.signals.push({ pid, signal });
    if (this.refuses.includes(pid)) return "refused";
    if (signal === "SIGKILL" || !this.ignoresTerm.includes(pid)) this.gone.add(pid);
  }
}

/** A Tirion log whose run lasted `minutes`. */
function log(status: string | null, minutes = 12): string {
  const t0 = Date.parse("2026-12-21T13:00:00Z");
  const lines = [
    { type: "stream_header", ts_unix_ms: t0, data: { session_id: "ses_dead" } },
    { type: "text_delta", ts_unix_ms: t0 + 1000, data: { text: "VERDICT: NEEDS_DECISION\nREASON: Public API." } },
  ];
  if (status) lines.push({ type: "run_outcome", ts_unix_ms: t0 + minutes * 60_000, data: { outcome: { status } } } as never);
  return lines.map((l) => JSON.stringify(l)).join("\n");
}

let root: string;
let checkpoints: CheckpointStore;
let journal: JournalStore;
let ledger: LedgerStore;
let clock: FakeClock;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fb-orphans-"));
  checkpoints = fileCheckpointStore(stateDir(root));
  journal = fileJournal(join(stateDir(root), "tirion"));
  ledger = createMemoryStore();
  clock = new FakeClock(START);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function leg(over: Partial<LegRecord> = {}): LegRecord {
  const record: LegRecord = { legId: legId(item.id, "verdict"), item: item.id, leg: "verdict", status: "running", input: { item }, checkpoint: null, output: null, starts: { propose: 1 }, inflightStep: "propose", updatedAt: "2026-12-21T13:00:00.000Z", ...over };
  checkpoints.save(record);
  return record;
}

function entry(over: Partial<JournalEntry> = {}): JournalEntry {
  const call = { item: item.id, leg: "verdict", step: "propose", attempt: 1 };
  const made: JournalEntry = { ...call, key: `${item.id}/verdict/propose/1`, pid: PID, startedAt: "2026-12-21T13:00:00.000Z", worktree: "/wt/pr-7311-verdict", logPath: journal.logPath(call), model: "claude-sonnet-5-5", promptFile: "/p.md", ...over };
  journal.write(made);
  return made;
}

function deps(table: ProcessTable, files: Record<string, string> = {}, over: Partial<OrphanDeps> = {}): OrphanDeps & { logged: string[] } {
  const logged: string[] = [];
  return { journal, checkpoints, ledger, table, clock, exists: () => true, readFile: (path) => files[path] ?? null, log: (line) => void logged.push(line), waitMin: 20, logged, ...over };
}

const lines = (kind?: string) => readLedger(ledger.read()).filter((l) => kind === undefined || l.kind === kind);

describe("an orphan Tirion that still runs", () => {
  it("is waited for, then killed with SIGTERM and SIGKILL, and its minutes count as down", async () => {
    leg();
    const e = entry();
    const table = new FakeTable(clock, {}, [PID]);
    const report = await resolveOrphans(deps(table, { [e.logPath]: log(null) }));

    // Looked at every 15 seconds for 20 minutes, then ten seconds between SIGTERM and SIGKILL.
    expect(clock.sleeps.slice(0, -1).every((ms) => ms === ORPHAN_CHECK_MS)).toBe(true);
    expect(clock.sleeps.slice(0, -1)).toHaveLength(80);
    expect(clock.sleeps.at(-1)).toBe(10_000);
    expect(table.signals).toEqual([{ pid: PID, signal: "SIGTERM" }, { pid: PID, signal: "SIGKILL" }]);
    expect(report).toMatchObject({ killed: 1, waitedMs: 1_210_000, wasted: 1 });

    const states = lines("state");
    expect(states.map((l) => l.data.state)).toEqual(["down", "idle"]);
    const account = accountTime(lines(), START, clock.now());
    expect(account.total.down).toBeCloseTo(20 + 10 / 60, 5);
  });

  it("is waited for only as long as it runs, and its result is then looked at", async () => {
    leg();
    const e = entry();
    const table = new FakeTable(clock, { [PID]: clock.ms + 50_000 });
    const d = deps(table, { [e.logPath]: log("completed", 12) });
    const report = await resolveOrphans(d);
    expect(clock.sleeps).toEqual([15_000, 15_000, 15_000, 15_000]);
    expect(table.signals).toEqual([]);
    expect(report.killed).toBe(0);
    expect(report.adopted.has(adoptionKey(e))).toBe(true);
    expect(d.logged.join("\n")).toContain("still running, so no new call starts");
    expect(d.logged.join("\n")).toContain("has ended after 1 min");
  });

  it("never starts a new call itself, and waits the number of minutes the setting gives", async () => {
    leg();
    entry();
    const table = new FakeTable(clock);
    await resolveOrphans(deps(table, {}, { waitMin: 1 }));
    expect(clock.sleeps.filter((ms) => ms === ORPHAN_CHECK_MS)).toHaveLength(4);
  });
});

describe("a Tirion that is no longer running", () => {
  it("is adopted when its log holds an ok outcome and its worktree is there, with the minutes saved", async () => {
    leg();
    const e = entry();
    const table = new FakeTable(clock, { [PID]: 0 });
    const report = await resolveOrphans(deps(table, { [e.logPath]: log("completed", 12) }));

    expect(clock.sleeps).toEqual([]);
    expect(lines("state")).toEqual([]);
    expect(report.wasted).toBe(0);
    expect(report.adopted.get(adoptionKey(e))).toMatchObject({ step: "propose", finalText: "VERDICT: NEEDS_DECISION\nREASON: Public API.", minutesSaved: 12 });
    const adopted = lines("tirion.adopted");
    expect(adopted).toHaveLength(1);
    expect(adopted[0]).toMatchObject({ role: "Verdict", item: item.id, data: { adopted_min: 12, step: "propose" } });
    expect(adopted[0]!.sentence).toContain("12 min saved");
    expect(lines("tirion.wasted")).toEqual([]);
    expect(journal.list()[0]).toMatchObject({ classification: "ok" });
    expect(journal.list()[0]!.endedAt).toBeDefined();
    // The leg's record is untouched: the step is run again by the resume, and takes the adopted result.
    expect(checkpoints.load(legId(item.id, "verdict"))!.wasted).toBeUndefined();
  });

  it("is not adopted when the worktree is gone: the minutes are lost and the step runs again", async () => {
    leg();
    const e = entry();
    const d = deps(new FakeTable(clock, { [PID]: 0 }), { [e.logPath]: log("completed", 12) }, { exists: () => false });
    const report = await resolveOrphans(d);
    expect(report.adopted.size).toBe(0);
    expect(report.wasted).toBe(1);
    expect(lines("tirion.wasted")).toHaveLength(1);
    expect(lines("tirion.adopted")).toEqual([]);
  });

  it("becomes a new attempt when its log has no outcome, with the lost minutes in the ledger and the log", async () => {
    leg();
    const e = entry();
    const d = deps(new FakeTable(clock, { [PID]: 0 }), { [e.logPath]: log(null) });
    const report = await resolveOrphans(d);
    expect(report).toMatchObject({ wasted: 1, killed: 0 });
    expect(report.adopted.size).toBe(0);
    const wasted = lines("tirion.wasted");
    expect(wasted).toHaveLength(1);
    expect(wasted[0]).toMatchObject({ role: "Verdict", item: item.id, loud: false, data: { step: "propose", wasted: 1 } });
    expect(wasted[0]!.sentence).toContain("runs again in a new session");
    expect(wasted[0]!.data.minutes).toBe(Math.round(((Date.parse("2026-12-21T13:00:01Z") - Date.parse(e.startedAt)) / 60_000) * 10) / 10);
    expect(d.logged.join("\n")).toContain("left no whole result");
    expect(checkpoints.load(legId(item.id, "verdict"))!.wasted).toEqual({ propose: 1 });
    expect(journal.list()[0]!.endedAt).toBeDefined();
  });

  it("becomes a new attempt when there is no log at all, or the run failed", async () => {
    leg();
    entry({ pid: null });
    expect((await resolveOrphans(deps(new FakeTable(clock)))).wasted).toBe(1);
    expect(clock.sleeps).toEqual([]);

    const failed = entry({ attempt: 2, key: "k2", startedAt: "2026-12-21T13:05:00.000Z" });
    const second = await resolveOrphans(deps(new FakeTable(clock), { [failed.logPath]: log("failed") }));
    expect(second.wasted).toBe(1);
    expect(checkpoints.load(legId(item.id, "verdict"))!.wasted).toEqual({ propose: 2 });
  });
});

describe("a process table that could not be read", () => {
  /** `ps` fails for every process, while `kill(pid, 0)` shows the process alive until `exitsAt`. */
  function unreadable(exitsAt: number): ProcessTable & { signals: { pid: number; signal: GroupSignal }[] } {
    const signals: { pid: number; signal: GroupSignal }[] = [];
    return { signals, alive: () => clock.ms < exitsAt, inspect: () => "unknown", killGroup: (pid, signal) => void signals.push({ pid, signal }) };
  }

  it("is not gone while kill says the process is alive, and is gone when it is not", () => {
    const e = entry();
    expect(callState(unreadable(Infinity), e)).toBe("unknown");
    expect(callState(unreadable(0), e)).toBe("gone");
    expect(callState(unreadable(Infinity), { ...e, pid: null })).toBe("gone");
  });

  it("is waited for like a running call, with a line in the log, and no new call starts beside it", async () => {
    leg();
    const e = entry();
    const table = unreadable(clock.ms + 50_000);
    const d = deps(table, { [e.logPath]: log(null) });
    const report = await resolveOrphans(d);
    expect(clock.sleeps).toEqual([15_000, 15_000, 15_000, 15_000]);
    expect(table.signals).toEqual([]);
    expect(report.killed).toBe(0);
    expect(lines("state").map((l) => l.data.state)).toEqual(["down", "idle"]);
    const said = d.logged.join("\n");
    expect(said).toContain(`The process ${PID} in the journal for ${item.id} at propose is running but the process table could not be read for it`);
    expect(said.split("could not be read for it")).toHaveLength(2);
    expect(said).toContain("has ended after 1 min");
  });

  it("is waited for in 5 minute steps for 20 more minutes when it cannot be read at the deadline, and the item is parked, not run beside it", async () => {
    leg();
    const e = entry();
    const table = unreadable(Infinity);
    const d = deps(table, { [e.logPath]: log(null) }, { waitMin: 1 });
    const report = await resolveOrphans(d);
    expect(table.signals).toEqual([]);
    expect(report).toMatchObject({ killed: 0, wasted: 0, parked: 1 });
    expect(clock.sleeps).toEqual([15_000, 15_000, 15_000, 15_000, ...Array<number>(4).fill(ORPHAN_EXTRA_STEP_MS)]);
    expect(ORPHAN_EXTRA_STEP_MS).toBe(5 * 60_000);
    expect(ORPHAN_EXTRA_WAIT_MS).toBe(20 * 60_000);
    const record = checkpoints.load(legId(item.id, "verdict"))!;
    expect(record.status).toBe("parked");
    expect(record.parked?.reason).toContain("Could not tell whether Tirion was still running");
    expect(record.wasted).toBeUndefined();
    const parked = lines("item.parked");
    expect(parked).toHaveLength(1);
    expect(parked[0]!.sentence).toContain("Could not tell whether Tirion was still running");
    expect(lines("tirion.wasted")).toEqual([]);
    expect(lines("state").map((l) => l.data.state)).toEqual(["down", "idle"]);
    expect(journal.list()[0]!.endedAt).toBeDefined();
    expect(d.logged.join("\n")).not.toContain("so it was stopped");
  });

  it("goes on as for a call that ended when it can be read as gone during the longer wait", async () => {
    leg();
    const e = entry();
    // Unreadable until seven minutes into the longer wait, then gone.
    const goneAt = clock.ms + 60_000 + 7 * 60_000;
    const table: ProcessTable = { alive: () => clock.ms < goneAt, inspect: () => (clock.ms < goneAt ? "unknown" : null), killGroup: () => undefined };
    const d = deps(table, { [e.logPath]: log(null) }, { waitMin: 1 });
    const report = await resolveOrphans(d);
    expect(report).toMatchObject({ killed: 0, wasted: 1, parked: 0 });
    expect(clock.sleeps.slice(4)).toEqual([ORPHAN_EXTRA_STEP_MS, ORPHAN_EXTRA_STEP_MS]);
    expect(checkpoints.load(legId(item.id, "verdict"))!.status).toBe("running");
    expect(lines("item.parked")).toEqual([]);
    expect(d.logged.join("\n")).toContain("has ended after");
  });

  it("stops a call that is read as ours during the longer wait, and does not park the item", async () => {
    leg();
    const e = entry();
    const base = new FakeTable(clock, {}, [], {});
    const until = clock.ms + 60_000;
    // Read as ours while the wait runs, unreadable at the deadline, and ours again at the next look.
    const table: ProcessTable = {
      alive: (pid) => base.alive(pid),
      inspect: (pid) => (clock.ms === until ? "unknown" : base.inspect(pid)),
      killGroup: (pid, signal) => base.killGroup(pid, signal),
    };
    const d = deps(table, { [e.logPath]: log(null) }, { waitMin: 1 });
    const report = await resolveOrphans(d);
    expect(report).toMatchObject({ killed: 1, parked: 0, wasted: 1 });
    expect(base.signals[0]).toEqual({ pid: PID, signal: "SIGTERM" });
    expect(lines("item.parked")).toEqual([]);
  });

  it("says a call that ended just before the last look has ended, and never that it was left running", async () => {
    leg();
    const e = entry();
    // Read as ours by the first two looks, and gone by the one at the deadline.
    let reads = 0;
    const table: ProcessTable = { alive: () => reads < 2, inspect: () => (++reads <= 2 ? TIRION : null), killGroup: () => undefined };
    const d = deps(table, { [e.logPath]: log(null) }, { waitMin: 0 });
    const report = await resolveOrphans(d);
    const said = d.logged.join("\n");
    expect(said).toContain("The Tirion call from the killed worker has ended after");
    expect(said).not.toContain("left alone");
    expect(said).not.toContain("could not be read from the process table");
    expect(report).toMatchObject({ killed: 0, parked: 0, wasted: 1 });
  });
});

describe("a process id in the journal that is no longer that Tirion", () => {
  const entryAt = "2026-12-21T13:00:00.000Z";
  const at = (offsetMs: number): ProcessInfo => ({ startedAt: Date.parse(entryAt) + offsetMs, command: "/usr/local/bin/tirion exec --json" });

  it("counts as Tirion only when it is alive, has `tirion` in its command line and started within five seconds of the entry", () => {
    const table = (info: ProcessInfo | null, refuses = false): ProcessTable => ({ alive: () => !refuses && info !== null, inspect: () => info, killGroup: () => undefined });
    const e = entry();
    expect(START_SLACK_MS).toBe(5000);
    expect(callState(table(at(0)), e)).toBe("ours");
    expect(callState(table(at(-60_000)), e)).toBe("ours");
    expect(callState(table(at(5000)), e)).toBe("ours");
    expect(callState(table(at(5001)), e)).toBe("foreign");
    expect(callState(table({ ...at(0), command: "/usr/sbin/cupsd -l" }), e)).toBe("foreign");
    expect(callState(table(at(0), true), e)).toBe("foreign");
    expect(callState(table(null), e)).toBe("gone");
    expect(callState(table(at(0)), { ...e, pid: null })).toBe("gone");
    expect(callState(table(at(0)), { ...e, startedAt: "not a time" })).toBe("foreign");
  });

  it("after a reboot is not waited for or signalled: the entry is closed as lost and the leg is resumed", async () => {
    leg();
    const e = entry();
    // The id now belongs to another program that started long after the entry.
    const other: ProcessInfo = { startedAt: Date.parse(entryAt) + 3_600_000, command: "/usr/bin/node /srv/app.js" };
    const table = new FakeTable(clock, {}, [], { [PID]: other });
    const d = deps(table, { [e.logPath]: log(null) });
    const report = await resolveOrphans(d);
    expect(clock.sleeps).toEqual([]);
    expect(table.signals).toEqual([]);
    expect(report).toMatchObject({ killed: 0, waitedMs: 0, wasted: 1 });
    expect(lines("state")).toEqual([]);
    expect(lines("tirion.wasted")).toHaveLength(1);
    expect(checkpoints.load(legId(item.id, "verdict"))!.wasted).toEqual({ propose: 1 });
    expect(journal.list()[0]!.endedAt).toBeDefined();
    expect(d.logged.join("\n")).toContain(`The process ${PID} in the journal for ${item.id} at propose is not the Tirion call that started there, so it is treated as gone.`);
  });

  it("says it once, however many times the wait looks", async () => {
    leg();
    const e = entry();
    const e2 = entry({ attempt: 2, key: "k2", pid: 4343 });
    // The second entry is ours and runs a minute; the first has been reused by another program.
    const table = new FakeTable(clock, { 4343: clock.ms + 60_000 }, [], { [PID]: { startedAt: 0, command: "/bin/sh" }, 4343: at(0) });
    const d = deps(table, { [e.logPath]: log(null), [e2.logPath]: log(null) });
    await resolveOrphans(d);
    expect(d.logged.filter((l) => l.includes("is not the Tirion call that started there"))).toHaveLength(1);
    expect(clock.sleeps.filter((ms) => ms === ORPHAN_CHECK_MS)).toHaveLength(4);
    expect(table.signals).toEqual([]);
  });

  it("does not wait 20 minutes for a process the system will not let it signal", async () => {
    leg();
    const e = entry();
    const table = new FakeTable(clock, {}, [], {}, [PID]);
    const d = deps(table, { [e.logPath]: log(null) });
    const report = await resolveOrphans(d);
    expect(clock.sleeps).toEqual([]);
    expect(table.signals).toEqual([]);
    expect(report.wasted).toBe(1);
  });

  it("does not throw when the system refuses the signal for a Tirion that was ours when it was looked at, and says it", async () => {
    leg();
    const e = entry();
    // The table calls the process ours while the wait runs; when it is signalled, the system refuses.
    const base = new FakeTable(clock);
    const table: ProcessTable = { alive: (pid) => base.alive(pid), inspect: (pid) => base.inspect(pid), killGroup: (pid, signal) => (base.killGroup(pid, signal), "refused") };
    const d = deps(table, { [e.logPath]: log(null) }, { waitMin: 1 });
    const report = await resolveOrphans(d);
    expect(report.killed).toBe(0);
    expect(report.wasted).toBe(1);
    expect(d.logged.join("\n")).toContain("so it is not ours and was left alone");
    expect(journal.list()[0]!.endedAt).toBeDefined();
  });
});

describe("what is left alone", () => {
  it("does nothing when every entry has an end, or there are none", async () => {
    expect((await resolveOrphans(deps(new FakeTable(clock)))).wasted).toBe(0);
    leg();
    entry({ endedAt: "2026-12-21T13:20:00.000Z", exitCode: 0, classification: "ok" });
    const report = await resolveOrphans(deps(new FakeTable(clock)));
    expect(report).toMatchObject({ wasted: 0, killed: 0, waitedMs: 0 });
    expect(report.adopted.size).toBe(0);
    expect(ledger.read()).toBe("");
  });

  it("only closes an entry whose step has finished or whose leg is not there, with no ledger line", async () => {
    entry();
    leg({ status: "finished", inflightStep: null });
    const other = entry({ item: "pr:1@abc", key: "other", attempt: 1 });
    const report = await resolveOrphans(deps(new FakeTable(clock, { [PID]: 0 }), { [other.logPath]: log("completed") }));
    expect(report.adopted.size).toBe(0);
    expect(ledger.read()).toBe("");
    expect(journal.list().every((e) => e.endedAt !== undefined && e.classification === "failed")).toBe(true);
  });

  it("keeps the step's name when the item cannot be read from the record", async () => {
    leg({ input: {} });
    const e = entry();
    await resolveOrphans(deps(new FakeTable(clock, { [PID]: 0 }), { [e.logPath]: log("completed") }));
    expect(lines("tirion.adopted")[0]!.sentence.startsWith(`${item.id}:`)).toBe(true);
  });
});

describe("the wait setting", () => {
  it("is 20 minutes unless FRESH_BRANCH_ORPHAN_WAIT_MIN says another number of zero or more", () => {
    expect(DEFAULT_ORPHAN_WAIT_MIN).toBe(20);
    expect(orphanWaitMin({})).toBe(20);
    expect(orphanWaitMin({ FRESH_BRANCH_ORPHAN_WAIT_MIN: "" })).toBe(20);
    expect(orphanWaitMin({ FRESH_BRANCH_ORPHAN_WAIT_MIN: "5" })).toBe(5);
    expect(orphanWaitMin({ FRESH_BRANCH_ORPHAN_WAIT_MIN: "0" })).toBe(0);
    expect(orphanWaitMin({ FRESH_BRANCH_ORPHAN_WAIT_MIN: "soon" })).toBe(20);
    expect(orphanWaitMin({ FRESH_BRANCH_ORPHAN_WAIT_MIN: "-3" })).toBe(20);
  });
});
