// From the ledger and its summary to what the strip draws. Pure: no clock, no files.
// Product design: section 8 "The strip spec" and section 14 "Data available from the ledger".
import type { LedgerLine } from "./ledger.js";
import type { LedgerSummary } from "./report.js";
import { STRIP_ROLES } from "./strip.js";
import type { StripBar, StripSummary } from "./strip.js";

export const DEFAULT_MACHINE = "M1 MacBook Air, 8 GB, lid open, on mains";

const rowRoles: readonly string[] = STRIP_ROLES;
const NOT_DRAWN = new Set(["state", "bar"]);

function ms(iso: string): number {
  return Date.parse(iso);
}

function hmsOf(iso: string): string {
  return iso.slice(11, 19);
}

/** Bars from the `bar` lines: each start with its stop, or with the end of the run when the worker was killed first. */
export function barsFrom(lines: readonly LedgerLine[], runEnd: string): StripBar[] {
  const bars: StripBar[] = [];
  const open = new Map<string, LedgerLine>();
  const keyOf = (line: LedgerLine): string => `${line.leg}|${String(line.data.step ?? "")}`;
  const close = (start: LedgerLine, end: string): void => {
    if (!rowRoles.includes(start.role)) return;
    bars.push({ role: start.role, start: start.t, end, kind: "work", item: start.item });
  };
  for (const line of lines) {
    if (line.kind !== "bar") continue;
    const key = keyOf(line);
    if (line.data.action === "start") {
      const stale = open.get(key);
      if (stale) close(stale, line.t); // a step started again after a kill: the first try ended at the restart
      open.set(key, line);
    } else if (line.data.action === "stop") {
      const start = open.get(key);
      if (start) {
        close(start, line.t);
        open.delete(key);
      }
    }
  }
  // A kill cuts bars short at the kill line; any bar still open after that ends with the run.
  const killLine = lines.find((line) => line.kind === "kill");
  for (const start of open.values()) close(start, killLine && ms(killLine.t) >= ms(start.t) ? killLine.t : runEnd);

  // Waiting on SonarQube: the waiting state is drawn as a wait bar on the Gate row.
  const states = lines.filter((line) => line.kind === "state");
  states.forEach((line, i) => {
    if (line.data.state !== "waiting" || line.item === null) return;
    const next = states[i + 1];
    bars.push({ role: "Gate", start: line.t, end: next ? next.t : runEnd, kind: "wait", item: line.item });
  });

  // A Tirion attempt that ended without a result is drawn as wasted: the nearest earlier bar of that item and role.
  for (const wasted of lines.filter((line) => line.kind === "tirion.wasted")) {
    const earlier = bars.filter((b) => b.kind === "work" && b.item === wasted.item && b.role === wasted.role && ms(b.end) <= ms(wasted.t));
    const last = earlier.sort((a, b) => ms(b.end) - ms(a.end))[0];
    if (last) last.kind = "wasted";
  }
  return bars.filter((b) => ms(b.end) > ms(b.start)).sort((a, b) => ms(a.start) - ms(b.start));
}

/**
 * Everything the strip reads, from the ledger lines and the summary built from them.
 * `machine` is the sentence under the strip; it is the only thing here that does not come from the ledger.
 */
export function stripSummaryFrom(lines: readonly LedgerLine[], summary: LedgerSummary, machine: string = DEFAULT_MACHINE): StripSummary {
  const first = lines[0]?.t ?? "";
  const runEnd = lines.find((line) => line.kind === "run.end")?.t ?? lines[lines.length - 1]?.t ?? first;
  const kill = lines.find((line) => line.kind === "kill");
  const resume = lines.find((line) => line.kind === "resume" && (kill ? ms(line.t) >= ms(kill.t) : true));
  const windowWait = lines.find((line) => line.kind === "window.wait");

  const strip: StripSummary = {
    run: {
      started_at: first,
      ended_at: runEnd,
      started_hm: summary.startedHm,
      ended_hm: summary.endedHm,
      report_date: summary.reportDate,
      run_minutes: summary.runMinutes,
      machine,
    },
    items: summary.items.map((item) => {
      const entry: StripSummary["items"][number] = { id: item.id, pr: item.pr };
      if (item.verdict) entry.verdict = item.verdict;
      if (item.carriedFrom) entry.carried_from = item.carriedFrom;
      return entry;
    }),
    events: lines
      .filter((line) => !NOT_DRAWN.has(line.kind))
      .map((line) => ({ t: line.t, hm: line.t.slice(11, 16), role: line.role, item: line.item, kind: line.kind, loud: line.loud, sentence: line.sentence })),
    bars: barsFrom(lines, runEnd),
    totals: { boxes: summary.boxes.map((box) => ({ kind: box.kind, pr: box.pr })) },
  };

  if (kill) {
    const down = resume ? Math.round((ms(resume.t) - ms(kill.t)) / 1000) : undefined;
    strip.kill = {
      kill_at: kill.t,
      kill_hms: hmsOf(kill.t),
      inflight_step: String(kill.data.inflight_step ?? summary.kill?.step ?? ""),
      ...(resume ? { resume_at: resume.t, resume_hms: hmsOf(resume.t) } : {}),
      ...(typeof resume?.data.down_s === "number" ? { down_s: resume.data.down_s } : down !== undefined ? { down_s: down } : {}),
    };
  }
  if (windowWait) {
    const minutes = Number(windowWait.data.window_wait_min ?? 0);
    const resetAt = new Date(ms(windowWait.t) + minutes * 60_000 + 330 * 60_000).toISOString();
    strip.window_wait = { reset_hms: resetAt.slice(11, 19) };
  }
  return strip;
}
