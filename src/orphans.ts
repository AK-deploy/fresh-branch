// After a kill, Tirion may still run. Before any new Tirion call the worker looks at the journal: it waits for a call
// that still runs (never two Tirions at once), then adopts a finished result whose worktree is whole, or counts the
// minutes as lost and lets the step run again as a new attempt. Product design: section 5 "Tirion is journaled the same way".
import type { CheckpointStore } from "./checkpoints.js";
import { adoptionKey } from "./journal.js";
import type { JournalEntry, JournalStore } from "./journal.js";
import { appendLine, loudDefault, readLedger, toIstIso } from "./ledger.js";
import type { EventKind, LedgerLine, LedgerStore, Role } from "./ledger.js";
import { STEP_INFO, legId } from "./legs.js";
import type { Item } from "./legs.js";
import { terminateGroups } from "./processes.js";
import type { ProcessTable } from "./processes.js";
import { formatLogLine } from "./runLog.js";
import { adoptable, classify, parseJsonl } from "./tirion.js";
import type { TirionResult } from "./tirion.js";

/** How long to wait for an orphan Tirion before it is killed, unless the setting says otherwise. */
export const DEFAULT_ORPHAN_WAIT_MIN = 20;
/** How often a running orphan is looked at. */
export const ORPHAN_CHECK_MS = 15_000;
/** A call the process table could not be read for at the deadline is looked at this often... */
export const ORPHAN_EXTRA_STEP_MS = 5 * 60_000;
/** ...for this much longer, and the item is parked when it still cannot be read. */
export const ORPHAN_EXTRA_WAIT_MS = 20 * 60_000;

/** The wait in minutes from `FRESH_BRANCH_ORPHAN_WAIT_MIN`; a value that is not a number of zero or more is ignored. */
export function orphanWaitMin(env: Record<string, string | undefined>): number {
  const raw = env["FRESH_BRANCH_ORPHAN_WAIT_MIN"];
  if (raw === undefined || raw.trim() === "") return DEFAULT_ORPHAN_WAIT_MIN;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_ORPHAN_WAIT_MIN;
}

/** A finished Tirion result taken as it stands: the step it belongs to takes its text instead of calling Tirion. */
export interface Adoption {
  item: string;
  leg: string;
  step: string;
  finalText: string;
  minutesSaved: number;
}

export interface OrphanDeps {
  journal: JournalStore;
  checkpoints: CheckpointStore;
  ledger: LedgerStore;
  table: ProcessTable;
  clock: { now(): Date; sleep(ms: number): Promise<void> };
  /** True when the folder is still there. */
  exists(path: string): boolean;
  /** The file's text, or null when it is not there. */
  readFile(path: string): string | null;
  /** Where a log-only line goes. */
  log?: (line: string) => void;
  waitMin: number;
}

export interface OrphanReport {
  /** By `adoptionKey` of the step. */
  adopted: Map<string, Adoption>;
  wasted: number;
  waitedMs: number;
  /** Orphans still running when the wait ended, which were stopped. */
  killed: number;
  /** Items parked because the process table could not tell whether their call still ran. */
  parked: number;
}

const MINUTE = 60_000;

/** How long after the journal's `startedAt` a process may have started and still be that call: the system keeps whole seconds. */
export const START_SLACK_MS = 5000;

/**
 * Whether the process the journal names is still this entry's Tirion: it is alive, its command line holds `tirion`, and it
 * started no later than the entry's `startedAt` plus five seconds. A process id can be reused after a reboot, so
 * anything else counts as gone. "foreign" is a process that is there but is not the entry's. "unknown" is a process that
 * `kill(pid, 0)` shows alive but that `ps` could not be read for: it may be the call, so it is waited for like one.
 */
export function callState(table: ProcessTable, entry: JournalEntry): "ours" | "foreign" | "gone" | "unknown" {
  if (entry.pid === null) return "gone";
  const info = table.inspect(entry.pid);
  if (info === null) return "gone";
  if (info === "unknown") return table.alive(entry.pid) ? "unknown" : "gone";
  if (!table.alive(entry.pid)) return "foreign";
  const began = Date.parse(entry.startedAt);
  if (!info.command.includes("tirion") || Number.isNaN(began) || info.startedAt > began + START_SLACK_MS) return "foreign";
  return "ours";
}

function tenths(ms: number): number {
  return Math.round((Math.max(ms, 0) / MINUTE) * 10) / 10;
}

/** Looks at every journal entry with no end, as the first thing a worker does. */
export async function resolveOrphans(deps: OrphanDeps): Promise<OrphanReport> {
  const { journal, checkpoints, ledger, table, clock } = deps;
  const report: OrphanReport = { adopted: new Map(), wasted: 0, waitedMs: 0, killed: 0, parked: 0 };
  const open = journal.list().filter((entry) => entry.endedAt === undefined);
  if (open.length === 0) return report;

  let superstep = Math.max(0, ...readLedger(ledger.read()).filter((l) => l.leg === "run").map((l) => l.superstep));
  const write = (kind: EventKind, role: Role, item: string | null, sentence: string, data: Record<string, unknown>): LedgerLine => {
    superstep += 1;
    const line: LedgerLine = { t: toIstIso(clock.now()), leg: "run", superstep, kind, role, item, sentence, loud: loudDefault(kind), data };
    appendLine(ledger, line);
    return line;
  };
  const say = (sentence: string): void => {
    deps.log?.(formatLogLine({ t: toIstIso(clock.now()), leg: "run", superstep: 0, kind: "state", role: "Supervisor", item: null, sentence, loud: false, data: {} }));
  };
  const state = (next: "down" | "idle"): void => void write("state", "Clerk", null, `Time state: ${next}.`, { state: next });

  // 1. A call that still runs is waited for; no new Tirion call starts meanwhile.
  const noticed = new Set<string>();
  const unreadNoticed = new Set<string>();
  /** Each entry's state, read once; a call is read once per look, so one look never says two things about it. */
  const look = (entries: readonly JournalEntry[]): { entry: JournalEntry; state: ReturnType<typeof callState> }[] =>
    entries.map((entry) => {
      const state = callState(table, entry);
      if (state === "foreign" && !noticed.has(entry.key)) {
        noticed.add(entry.key);
        say(`The process ${entry.pid} in the journal for ${entry.item} at ${entry.step} is not the Tirion call that started there, so it is treated as gone.`);
      }
      if (state === "unknown" && !unreadNoticed.has(entry.key)) {
        unreadNoticed.add(entry.key);
        say(`The process ${entry.pid} in the journal for ${entry.item} at ${entry.step} is running but the process table could not be read for it, so it is treated as the Tirion call that started there.`);
      }
      return { entry, state };
    });
  const stillThere = (state: ReturnType<typeof callState>): boolean => state === "ours" || state === "unknown";
  const running = (): JournalEntry[] => look(open).filter((r) => stillThere(r.state)).map((r) => r.entry);
  /** Items whose call could not be told apart from a running one, even after the longer wait: they are parked below. */
  const unreadable = new Map<string, number>();
  const waitedFor = running();
  if (waitedFor.length > 0) {
    const began = clock.now().getTime();
    const deadline = began + deps.waitMin * MINUTE;
    state("down");
    say(`A Tirion call from the killed worker is still running, so no new call starts. Waiting up to ${deps.waitMin} min for it.`);
    while (running().length > 0 && clock.now().getTime() < deadline) {
      await clock.sleep(Math.min(ORPHAN_CHECK_MS, Math.max(deadline - clock.now().getTime(), 1)));
    }
    // One look decides at the deadline: a call that ended before it is said to have ended, and one read as the call is stopped.
    const final = look(waitedFor);
    const ours = final.filter((r) => r.state === "ours").map((r) => r.entry);
    let unread = final.filter((r) => r.state === "unknown").map((r) => r.entry);
    if (ours.length === 0 && unread.length === 0) {
      say(`The Tirion call from the killed worker has ended after ${tenths(clock.now().getTime() - began)} min.`);
    }
    for (const r of final.filter((f) => !stillThere(f.state))) {
      if (ours.length + unread.length > 0) say(`The Tirion call for ${r.entry.item} at ${r.entry.step} has ended after ${tenths(clock.now().getTime() - began)} min.`);
    }
    // Only a process that was read as the call is stopped. One that could not be read may be the call, so it is waited for.
    const stop = async (entries: JournalEntry[]): Promise<void> => {
      const refused = await terminateGroups(entries.map((entry) => entry.pid as number), table, (ms) => clock.sleep(ms), say);
      report.killed += entries.length - refused.length;
    };
    if (ours.length > 0) {
      await stop(ours);
      say(`A Tirion call from the killed worker was still running after ${deps.waitMin} min, so it was stopped.`);
    }
    if (unread.length > 0) {
      const extraDeadline = clock.now().getTime() + ORPHAN_EXTRA_WAIT_MS;
      say(`The process table could not be read for a Tirion call from the killed worker, so it is treated as still running and waited for in ${ORPHAN_EXTRA_STEP_MS / MINUTE} min steps for up to ${ORPHAN_EXTRA_WAIT_MS / MINUTE} more min.`);
      while (unread.length > 0 && clock.now().getTime() < extraDeadline) {
        await clock.sleep(Math.min(ORPHAN_EXTRA_STEP_MS, Math.max(extraDeadline - clock.now().getTime(), 1)));
        const again = look(unread);
        const nowOurs = again.filter((r) => r.state === "ours").map((r) => r.entry);
        if (nowOurs.length > 0) {
          await stop(nowOurs);
          say(`A Tirion call from the killed worker was read from the process table after all, and it was still running, so it was stopped.`);
        }
        for (const r of again.filter((a) => !stillThere(a.state))) {
          say(`The Tirion call for ${r.entry.item} at ${r.entry.step} has ended after ${tenths(clock.now().getTime() - began)} min.`);
        }
        unread = again.filter((r) => r.state === "unknown").map((r) => r.entry);
      }
      for (const entry of unread) {
        unreadable.set(entry.key, Math.round((clock.now().getTime() - began) / MINUTE));
        say(`The process ${entry.pid} in the journal for ${entry.item} at ${entry.step} could not be read from the process table after ${tenths(clock.now().getTime() - began)} min, so no second call starts for it and the item is parked.`);
      }
    }
    report.waitedMs = clock.now().getTime() - began;
    state("idle");
  }

  // 2. Each call that has ended is adopted when its result is whole, or counted as lost.
  for (const entry of open) {
    const now = clock.now();
    const record = checkpoints.load(legId(entry.item, entry.leg));
    const item = (record?.input as { item?: Item } | undefined)?.item;
    const name = item ? String(item.pr) : entry.item;
    const role: Role = STEP_INFO[entry.step]?.role ?? "Gate";
    const close = (classification: JournalEntry["classification"]): void => {
      journal.write({ ...entry, endedAt: now.toISOString(), exitCode: null, classification });
    };

    // A step that has finished or been parked since needs nothing from this call.
    if (!record || record.status !== "running" || record.inflightStep !== entry.step) {
      close("failed");
      continue;
    }

    // A call that could not be told from a running one is not run again beside it: the item waits for a person.
    const waitedMin = unreadable.get(entry.key);
    if (waitedMin !== undefined) {
      const reason = `Could not tell whether Tirion was still running after ${waitedMin} min, so a second call was not started.`;
      checkpoints.save({ ...record, status: "parked", parked: { step: entry.step, reason }, inflightStep: null, updatedAt: now.toISOString() });
      write("item.parked", role, entry.item, `${name}: parked at ${record.leg} (${entry.step}). ${reason}`, { leg_id: record.legId, step: entry.step, reason });
      report.parked += 1;
      close("failed");
      continue;
    }

    const result: TirionResult = parseJsonl(deps.readFile(entry.logPath) ?? "");
    const classification = classify(result);
    if (adoptable(result, deps.exists(entry.worktree))) {
      const ranMs = result.startedAt !== null && result.endedAt !== null ? result.endedAt - result.startedAt : (result.endedAt ?? now.getTime()) - Date.parse(entry.startedAt);
      const minutes = tenths(ranMs);
      report.adopted.set(adoptionKey(entry), { item: entry.item, leg: entry.leg, step: entry.step, finalText: result.finalText, minutesSaved: minutes });
      write("tirion.adopted", role, entry.item, `${name}: the killed worker's Tirion call at ${entry.step} had finished, so its result is taken as it stands. ${minutes} min saved.`, { adopted_min: minutes, leg_id: record.legId, step: entry.step });
      close(classification);
      continue;
    }

    const minutes = tenths((result.endedAt ?? now.getTime()) - Date.parse(entry.startedAt));
    const wasted = { ...(record.wasted ?? {}) };
    wasted[entry.step] = (wasted[entry.step] ?? 0) + 1;
    checkpoints.save({ ...record, wasted });
    report.wasted += 1;
    const line = write("tirion.wasted", role, entry.item, `${name}: the killed worker's Tirion call at ${entry.step} left no whole result after ${minutes} min, so it runs again in a new session.`, { minutes, classification, leg_id: record.legId, step: entry.step, wasted: wasted[entry.step] });
    deps.log?.(formatLogLine(line));
    close(classification);
  }
  return report;
}
