// Loads the three-item night from test/fixtures/night-three-items.json into items, scripts and a merge tick.
import { readFileSync } from "node:fs";
import type { Item, Verdict } from "../src/legs.js";
import type { MergeTick } from "../src/worker.js";
import { NEW_ISSUES_GATE, OK_GATE } from "./fakeCrew.js";
import type { ItemScript } from "./fakeCrew.js";

interface RawItem extends Item {
  verdict: Verdict;
  reason: string;
  gates: ("failed" | "passed")[];
}

interface Raw {
  started_at: string;
  ended_at: string;
  items: RawItem[];
  merge: Item & { copy_pr: number; head_sha: string; tick_time: string };
}

const raw = JSON.parse(readFileSync(new URL("./fixtures/night-three-items.json", import.meta.url), "utf8")) as Raw;

export const START = raw.started_at;
export const END = raw.ended_at;

export const ITEMS: Item[] = raw.items.map(({ id, pr, title, createdAt, diagramType }) => ({ id, pr, title, createdAt, diagramType }));

export function scripts(): Record<number, ItemScript> {
  const out: Record<number, ItemScript> = {};
  for (const item of raw.items) {
    out[item.pr] = {
      verdict: item.verdict,
      reason: item.reason,
      base: "fail",
      gates: item.gates.map((g) => (g === "failed" ? NEW_ISSUES_GATE : OK_GATE)),
    };
  }
  return out;
}

const m = raw.merge;
export const MERGE_ITEM: Item = { id: m.id, pr: m.pr, title: m.title, createdAt: m.createdAt, diagramType: m.diagramType };
export const MERGE_TICK: MergeTick = {
  item: MERGE_ITEM,
  prNumber: m.copy_pr,
  headSha: m.head_sha,
  candidate: { pr: m.pr, gatePassed: true, proofCarried: true, fixturesOutsideType: 0, checksGreen: true },
  tickTime: m.tick_time,
};
