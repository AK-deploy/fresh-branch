// What the checkpoint store says about each item, for the report: every night's work, not only tonight's ledger.
// A port opened on an earlier night, its gate result, a park that still stands and the test facts of a verdict leg that
// ran on an earlier night are read from the leg records the nights share. Reads only.
// Product design: section 5 "Legs, resume and the ledger" and section 7 "Morning report spec".
import type { CheckpointStore, LegRecord } from "./checkpoints.js";
import { MAX_ATTEMPTS } from "./gate.js";
import { isMergeLeg } from "./legs.js";
import type { GateOutput, Item, MergeOutput, PortOutput, VerdictOutput } from "./legs.js";
import type { Verdict } from "./report.js";

/** One item as the store has it. */
export interface StoredItem {
  pr: number;
  /** The item id, such as `pr:7035@6f071ef`. */
  id: string;
  title?: string;
  diagramType?: string;
  /** ISO date the contributor opened the pull request. */
  openedDate?: string;
  /** What the verdict leg said; null when no test could check the item; absent when the leg has not finished. */
  verdict?: Verdict | null;
  /** What the contributor's test said on v13 untouched, from the verdict leg, whatever night it ran. */
  testSaid?: "fails" | "passes";
  /** True when the verdict leg finished and its base run ran (the test passed or failed on v13). */
  baseRan: boolean;
  /** The copy pull request the port leg opened. */
  copyPr?: number;
  /** The last gate leg's result: passed, failed (handed back), or none read yet. */
  gate: "passed" | "failed" | "none";
  /** Gate legs that finished. */
  gateTries: number;
  /** The leg and step the item is parked at, and why. Absent when nothing is parked. */
  parked?: { leg: string; step: string | null; reason: string };
  /** True when a merge attempt merged the port, or GitHub says its copy pull request was merged outside Fresh Branch. */
  merged: boolean;
  /**
   * The port leg ended NEEDS_DECISION: the Porter stopped for a decision (role Porter, its `The port needs a decision:`
   * sentence) or the Reviewer said one is needed (role Reviewer, its note).
   */
  decision?: { text: string; role: "Porter" | "Reviewer" };
  /** The verdict leg finished but Tirion's verdict could not be read: what it said instead. */
  notJudged?: string;
  /** The newest merge attempt ended without merging, and why. Absent when none did, or a later one merged. */
  mergeStop?: { reason: MergeStop; sentence: string };
  /** The head the copy pull request should be at: the last repair a gate leg pushed, else the port's own. */
  copyHead?: string;
  /** What GitHub said at a night start about the copy pull request, when it changed outside Fresh Branch. */
  outside?: CopyPrOutside;
  /** The newest write among the item's records, in milliseconds. */
  updatedMs: number;
}

/** How a merge attempt can end without merging and leave the port to be tried again. */
export type MergeStop = "conflict" | "proof_failed" | "head_changed";
const MERGE_STOPS: readonly string[] = ["conflict", "proof_failed", "head_changed"];

/** The leg name of the record a night start writes when a copy pull request changed outside Fresh Branch. */
export const COPY_PR_LEG = "copy-pr";

/** The output of a `copy-pr` record: how the copy pull request changed outside Fresh Branch. */
export interface CopyPrOutside {
  state: "merged" | "closed" | "head_changed";
  prNumber: number;
  /** The head GitHub reported. */
  headSha: string | null;
  /** The sentence the report says once, such as `#45 was closed outside Fresh Branch.` */
  sentence: string;
}

/** 1 for `merge`, n for `merge-n`. */
function mergeNumber(leg: string): number {
  return Number(/^merge-(\d+)$/.exec(leg)?.[1] ?? "1");
}

/** A finished record's output, or null. */
function outputOf<T>(record: LegRecord | undefined): T | null {
  return record?.status === "finished" ? (record.output as T | null) : null;
}

function parkOf(record: LegRecord): { leg: string; step: string | null; reason: string } {
  return { leg: record.leg, step: record.parked?.step ?? null, reason: record.parked?.reason ?? "" };
}

/** The item a record was made for: the one its input carries, else what its id says. */
function itemOf(records: readonly LegRecord[], id: string): Pick<Item, "pr"> & Partial<Item> {
  for (const record of records) {
    const item = (record.input as { item?: Item } | null)?.item;
    if (item && typeof item.pr === "number") return item;
  }
  return { pr: Number(/^pr:(\d+)@/.exec(id)?.[1] ?? "NaN") };
}

/**
 * Every item the store holds a leg for, as the report needs it. `asOfMs`, when given, leaves out records written after
 * it, so a report rendered again later shows what the store held when its night ended.
 */
export function storedItems(store: Pick<CheckpointStore, "list">, asOfMs?: number): StoredItem[] {
  const byItem = new Map<string, LegRecord[]>();
  for (const record of store.list()) {
    const at = Date.parse(record.updatedAt);
    if (asOfMs !== undefined && !Number.isNaN(at) && at > asOfMs) continue;
    byItem.set(record.item, [...(byItem.get(record.item) ?? []), record]);
  }
  const out: StoredItem[] = [];
  for (const [id, records] of byItem) {
    const leg = (name: string): LegRecord | undefined => records.find((r) => r.leg === name);
    const item = itemOf(records, id);
    if (!Number.isFinite(item.pr)) continue;
    const stored: StoredItem = { pr: item.pr, id, baseRan: false, gate: "none", gateTries: 0, merged: false, updatedMs: Math.max(...records.map((r) => Date.parse(r.updatedAt) || 0)) };
    if (item.title !== undefined) stored.title = item.title;
    if (item.diagramType !== undefined) stored.diagramType = item.diagramType;
    if (typeof item.createdAt === "string") stored.openedDate = item.createdAt.slice(0, 10);

    const verdictLeg = leg("verdict");
    const verdict = outputOf<VerdictOutput>(verdictLeg);
    if (verdict && verdict.verdict === null && verdict.judged === false) stored.notJudged = verdict.reason;
    if (verdict) {
      stored.verdict = verdict.verdict;
      if (verdict.testSaid === "fails" || verdict.testSaid === "passes") {
        stored.testSaid = verdict.testSaid;
        stored.baseRan = true;
      }
    }
    if (verdictLeg?.status === "parked") stored.parked = parkOf(verdictLeg);

    const portLeg = leg("port");
    const port = outputOf<PortOutput>(portLeg);
    if (portLeg?.status === "parked") stored.parked = parkOf(portLeg);
    else if (port?.parkReason !== undefined) stored.parked = { leg: "port", step: port.parkStep ?? null, reason: port.parkReason };
    else if (port?.decision !== undefined) stored.decision = { text: port.decision, role: "Porter" };
    else if (port?.downgraded === true && !port.ready) stored.decision = { text: port.reason, role: "Reviewer" };
    else if (port?.ready && port.prNumber !== null) {
      stored.copyPr = port.prNumber;
      if (port.headSha) stored.copyHead = port.headSha;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const gateLeg = leg(`gate-${attempt}`);
        if (!gateLeg) break;
        if (gateLeg.status === "parked") {
          stored.parked = parkOf(gateLeg);
          break;
        }
        const gate = outputOf<GateOutput>(gateLeg);
        if (!gate) break;
        stored.gateTries = attempt;
        if (gate.headSha) stored.copyHead = gate.headSha;
        if (gate.action === "pass") stored.gate = "passed";
        else if (gate.action === "park") stored.parked = { leg: gateLeg.leg, step: null, reason: gate.sentences.join(" ") };
        else stored.gate = "failed";
        if (gate.action !== "handback") break;
      }
    }
    stored.merged = records.some((r) => isMergeLeg(r.leg) && outputOf<MergeOutput>(r)?.merged === true);
    // The newest merge attempt that finished says how merging stands: a conflict, a failed proof or a changed head waits
    // for "Try again"; a later attempt that merged ends it.
    const merges = records.filter((r) => isMergeLeg(r.leg) && r.status === "finished").sort((a, b) => mergeNumber(a.leg) - mergeNumber(b.leg));
    const lastMerge = outputOf<MergeOutput>(merges[merges.length - 1]);
    if (lastMerge && !lastMerge.merged && MERGE_STOPS.includes(lastMerge.reason)) stored.mergeStop = { reason: lastMerge.reason as MergeStop, sentence: lastMerge.sentence };
    // What GitHub said about the copy pull request, when it is the one the store knows.
    const outside = outputOf<CopyPrOutside>(leg(COPY_PR_LEG));
    if (outside && stored.copyPr !== undefined && outside.prNumber === stored.copyPr) {
      stored.outside = outside;
      if (outside.state === "merged") stored.merged = true;
    }
    out.push(stored);
  }
  return out.sort((a, b) => a.pr - b.pr || a.updatedMs - b.updatedMs);
}
