// The ledger: one JSON line per event, appended by the worker and read by the Clerk.
// Product design: section 5 "Legs, resume and the ledger" and section 6 "Event types".
import { jsonLine, lines } from "./lineText.js";

export const ROLES = [
  "Intake",
  "Verdict",
  "Proof",
  "Porter",
  "Examiner",
  "Reviewer",
  "Gate",
  "Clerk",
  "Supervisor",
] as const;
export type Role = (typeof ROLES)[number];

/** The kinds that appear only in the log and never on the strip: the four of the design, and the ticks the read-back ignored. */
export const LOG_ONLY_KINDS = ["intake.refused", "port.ready", "tirion.wasted", "upstream.closed", "readback.ignored", "examiner.check", "reviewer.notes", "port.stuck"] as const;

export const EVENT_KINDS = [
  "readback",
  "queue.changed",
  "merged",
  "merge.conflict", // a ticked port conflicts with the base branch after an earlier merge, so it waits to be ported again
  "verdict",
  "proof.rewritten",
  "proof.disagree", // the contributor's test passes on the pin, but the code reading says the bug is still there
  "proof.rejected", // the Porter found the proof wrong: it tests something other than the bug
  "port.needs_decision", // the Porter stopped because the port needs a decision, so the item's verdict is NEEDS_DECISION
  "port.already_fixed", // the proof rewritten after the Porter found it wrong passes on the pin, so the item's verdict is ALREADY_FIXED
  "base.run",
  "sweep.disagree",
  "examiner.blocked",
  "examiner.sent_back", // the Examiner blocked a port, so it went back to the Porter once
  "reviewer.sent_back",
  "reviewer.downgraded",
  "gate.failed",
  "gate.passed",
  "gate.parked",
  "item.parked", // a leg failed too often for the item, which waits for a person
  "kill",
  "resume",
  "tirion.adopted",
  "window.wait",
  "tirion.stopped", // a Tirion call still ran at the end of the night plus ten minutes, so it was stopped and its leg left to resume
  "leg.left", // the night ended before a leg's next step could start, so the leg is left to resume next night
  "network.wait", // one line per network outage the worker waited through, written when it ends
  "cap.reached",
  "run.end",
  ...LOG_ONLY_KINDS,
  "state", // a time-state change
  "bar", // a role started or stopped working
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface LedgerLine {
  /** ISO time with the +05:30 offset. */
  t: string;
  leg: string;
  superstep: number;
  kind: EventKind;
  role: Role;
  item: string | null;
  sentence: string;
  loud: boolean;
  data: Record<string, unknown>;
}

/** Where ledger text lives. Tests use memory; the program uses a file. */
export interface LedgerStore {
  append(text: string): void;
  read(): string;
}

const IST_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?\+05:30$/;

const kindSet: ReadonlySet<string> = new Set(EVENT_KINDS);
const roleSet: ReadonlySet<string> = new Set(ROLES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when the value has the shape of a ledger line, with a time written in IST. */
export function isLedgerLine(value: unknown): value is LedgerLine {
  if (!isRecord(value)) return false;
  return (
    typeof value.t === "string" &&
    IST_TIME.test(value.t) &&
    !Number.isNaN(Date.parse(value.t)) &&
    typeof value.leg === "string" &&
    typeof value.superstep === "number" &&
    Number.isInteger(value.superstep) &&
    typeof value.kind === "string" &&
    kindSet.has(value.kind) &&
    typeof value.role === "string" &&
    roleSet.has(value.role) &&
    (value.item === null || typeof value.item === "string") &&
    typeof value.sentence === "string" &&
    typeof value.loud === "boolean" &&
    isRecord(value.data)
  );
}

/** A store that keeps its text in memory. */
export function createMemoryStore(initial = ""): LedgerStore {
  let text = initial;
  return {
    append(more) {
      text += more;
    },
    read() {
      return text;
    },
  };
}

/** Appends one JSON line. Refuses a line that the reader would not accept. */
export function appendLine(store: LedgerStore, line: LedgerLine): void {
  if (!isLedgerLine(line)) {
    throw new Error("The ledger line is not valid: it needs an IST time, a known kind and role, and every field.");
  }
  store.append(`${jsonLine(line)}\n`);
}

function discriminator(line: LedgerLine): string {
  // A step may change time state, or start and stop a bar, several times; those
  // lines differ by what they say, so only an identical repeat is dropped.
  if (line.kind === "state") return String(line.data.state ?? "");
  if (line.kind === "bar") return `${line.role}/${String(line.data.action ?? "")}`;
  // One examination writes a line for each check.
  if (line.kind === "examiner.check") return String(line.data.check ?? "");
  return "";
}

function repeatKey(line: LedgerLine): string {
  return JSON.stringify([line.leg, line.superstep, line.kind, line.item, discriminator(line)]);
}

/**
 * Parses ledger text into lines, in file order. A torn last line (a write cut short
 * by a kill) and any other line that is not a valid ledger line are skipped. An exact
 * repeat of (leg, superstep, kind, item) is dropped and the first one kept.
 */
export function readLedger(text: string): LedgerLine[] {
  const seen = new Set<string>();
  const read: LedgerLine[] = [];
  for (const raw of lines(text)) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isLedgerLine(parsed)) continue;
    const key = repeatKey(parsed);
    if (seen.has(key)) continue;
    seen.add(key);
    read.push(parsed);
  }
  return read;
}

/** What the loud rule needs to know about the events already logged this run. */
export interface LoudContext {
  /** verdict: the verdict kind of this line, such as VALID_TO_PORT. */
  verdict?: string;
  /** verdict: verdict kinds that already had a line. */
  verdictsSeen?: readonly string[];
  /** base.run: whether the contributor's test passed or failed on the untouched pin. */
  result?: "pass" | "fail";
  /** base.run: how many earlier base runs passed and failed. */
  passesSeen?: number;
  failsSeen?: number;
  /** gate.passed: the try that passed, counting from 1. */
  try?: number;
}

const logOnly: ReadonlySet<string> = new Set(LOG_ONLY_KINDS);

/** The loud rule from the section 6 table. */
export function loudDefault(kind: EventKind, context: LoudContext = {}): boolean {
  if (logOnly.has(kind)) return false;
  switch (kind) {
    case "state":
    case "bar":
      return false;
    case "verdict":
      return context.verdict !== undefined && !(context.verdictsSeen ?? []).includes(context.verdict);
    case "base.run":
      if (context.result === "pass") return (context.passesSeen ?? 0) === 0;
      if (context.result === "fail") return (context.failsSeen ?? 0) === 0;
      return false;
    case "gate.passed":
      return (context.try ?? 1) > 1;
    default:
      return true;
  }
}

/** Formats a moment as an ISO string with the +05:30 offset. */
export function toIstIso(date: Date): string {
  const shifted = new Date(date.getTime() + 330 * 60_000);
  return shifted.toISOString().replace(/Z$/, "+05:30");
}
