// Folding the supervisor's record of deaths and the timer's witness file into ledger lines, by the worker that
// starts after each death. The worker stays the only writer of the ledger; the other two keep their own files.
// Product design: section 6 "The timer (Q2)" and section 5 "One writer per file".
import { appendLine, readLedger, toIstIso } from "./ledger.js";
import type { LedgerLine, LedgerStore } from "./ledger.js";
import type { Death } from "./supervisor.js";
import { readWitnesses } from "./timer.js";
import { lines } from "./lineText.js";

export function readDeaths(text: string): Death[] {
  const deaths: Death[] = [];
  for (const raw of lines(text)) {
    if (raw.trim() === "") continue;
    try {
      const value = JSON.parse(raw) as Partial<Death>;
      if (typeof value.t === "string" && typeof value.pid === "number") {
        deaths.push({ t: value.t, pid: value.pid, code: value.code ?? null, signal: value.signal ?? null });
      }
    } catch {
      continue;
    }
  }
  return deaths;
}

/** The step a worker was in when it died: the last bar that started and did not stop. */
export function inflightFrom(lines: readonly LedgerLine[], before: string): { step: string; item: string | null } | null {
  const open = new Map<string, LedgerLine>();
  for (const line of lines) {
    if (line.kind !== "bar" || Date.parse(line.t) > Date.parse(before)) continue;
    const key = `${line.leg}|${String(line.data.step ?? "")}`;
    if (line.data.action === "start") open.set(key, line);
    else open.delete(key);
  }
  const last = [...open.values()].pop();
  return last ? { step: String(last.data.step), item: last.item } : null;
}

/**
 * Appends a `kill` line and the down and idle time-state lines for every death that the ledger does not yet record.
 * `now` is when this worker started, so it is the moment the run was back. Returns how many deaths were recorded.
 */
export function recordKills(ledger: LedgerStore, deathsText: string, witnessText: string, now: Date): number {
  const lines = readLedger(ledger.read());
  const known = new Set(lines.filter((l) => l.kind === "kill").map((l) => String(l.data.kill_at ?? "")));
  const witnesses = readWitnesses(witnessText);
  let superstep = Math.max(0, ...lines.filter((l) => l.leg === "run").map((l) => l.superstep));
  let recorded = 0;
  const next = (): number => {
    superstep += 1;
    return superstep;
  };
  for (const death of readDeaths(deathsText)) {
    if (known.has(death.t)) continue;
    const witness = witnesses.find((w) => w.killed && w.pid === death.pid);
    const inflight = inflightFrom(lines, death.t);
    const step = witness?.step ?? inflight?.step ?? "an unknown step";
    const killHms = death.t.slice(11, 19);
    const backIso = toIstIso(now);
    const downS = Math.max(0, Math.round((now.getTime() - Date.parse(death.t)) / 1000));
    const base = { leg: "run", role: "Supervisor" as const, item: inflight?.item ?? null };
    appendLine(ledger, {
      ...base,
      t: death.t,
      superstep: next(),
      kind: "kill",
      sentence: `Killed ${killHms} during ${step}. Back ${backIso.slice(11, 19)}.`,
      loud: true,
      data: { kill_at: death.t, kill_hms: killHms, inflight_step: step, planned: witness !== undefined, down_s: downS },
    });
    appendLine(ledger, { ...base, role: "Clerk", item: null, t: death.t, superstep: next(), kind: "state", sentence: "Time state: down.", loud: false, data: { state: "down" } });
    appendLine(ledger, { ...base, role: "Clerk", item: null, t: backIso, superstep: next(), kind: "state", sentence: "Time state: idle.", loud: false, data: { state: "idle" } });
    recorded += 1;
  }
  return recorded;
}
