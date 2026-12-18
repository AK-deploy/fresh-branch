// Intake and the read-back at the start of a run: the queue from the upstream's open pull requests, and the owner's
// ticks from the decision issue. Reads only; nothing here writes to GitHub.
// Product design: section 5 (Intake) and section 7 "Checkboxes and read-back".
import { itemId, orderQueue, queueRule, refusal } from "./intake.js";
import type { PullRecord, QueueOptions } from "./intake.js";
import type { GitHubReader } from "./github.js";
import type { GitOps, ToolRunner } from "./gitOps.js";
import { legId } from "./legs.js";
import type { GateOutput, Item, LegName, PortOutput, VerdictOutput } from "./legs.js";
import { MAX_ATTEMPTS } from "./gate.js";
import type { Ticks } from "./gate.js";
import type { CheckpointStore } from "./checkpoints.js";
import { parseTicks, nextRunActions } from "./readback.js";
import type { SonarClient } from "./sonar.js";
import type { MergeTick } from "./worker.js";
import type { SavedQueue } from "./runFolder.js";

const REFUSAL_SENTENCES: Record<string, string> = {
  generated_file: "Changes generated files under docs/config/setup.",
  scripts: "Changes scripts.",
  settings: "Changes settings.",
  dependencies: "Changes dependencies.",
};

export function refusalSentence(code: string): string {
  return REFUSAL_SENTENCES[code] ?? "Not allowed.";
}

/** The diagram type, read from the changed paths: the folder after `diagrams/`. */
export function diagramTypeOf(files: readonly string[]): string {
  for (const file of files) {
    const m = /(?:^|\/)diagrams\/([^/]+)\//.exec(file.replaceAll("\\", "/"));
    if (m?.[1]) return m[1];
  }
  return "unknown";
}

export function toItem(pull: PullRecord, pin: string): Item {
  return { id: itemId(pull, pin), pr: pull.number, title: pull.title, createdAt: pull.createdAt, diagramType: diagramTypeOf(pull.files) };
}

/** The queue rule, then the refusals, then oldest first. */
export async function buildQueue(reader: GitHubReader, upstream: string, pin: string, rule: QueueOptions, onlyPr?: number): Promise<SavedQueue> {
  if (onlyPr !== undefined) {
    // A named pull request skips the queue rule, so a drill can work any one item. The refusals still apply.
    const pull = await reader.getPull(upstream, onlyPr);
    const code = refusal(pull, rule);
    return code ? { items: [], refused: [{ pr: pull.number, reason: code }], total: 0 } : { items: [toItem(pull, pin)], refused: [], total: 1 };
  }
  const pulls = await reader.listOpenPulls(upstream);
  const eligible = orderQueue(pulls.filter((pull) => queueRule(pull, rule)));
  const refused: SavedQueue["refused"] = [];
  const accepted: PullRecord[] = [];
  for (const pull of eligible) {
    const code = refusal(pull, rule);
    if (code) refused.push({ pr: pull.number, reason: code });
    else accepted.push(pull);
  }
  return { items: accepted.map((pull) => toItem(pull, pin)), refused, total: accepted.length };
}

export interface ReadBack {
  tickedRead: number;
  ticksOffered: number;
  /** HH:MM of the issue's last edit, the best time GitHub gives for a tick. */
  tickTime: string;
  merges: MergeTick[];
  ticks: Ticks;
  raiseCap: boolean;
}

export interface ReadBackDeps {
  tools: ToolRunner;
  reader: GitHubReader;
  git: GitOps;
  sonar: SonarClient;
  /** The checkpoint store the nights share: what the Examiner and the Reviewer said is read from it. */
  store: Pick<CheckpointStore, "load">;
}

/** What the checkpoint store records about a port's checks, at the last head this program pushed. */
export interface RecordedChecks {
  /** The last head the Examiner and the Reviewer checked and this program pushed; null when nothing was pushed. */
  headSha: string | null;
  examinerPassed: boolean;
  reviewerPassed: boolean;
  downgraded: boolean;
  proofCarried: boolean;
  fixturesOutsideType: number;
}

/** Reads an item's verdict, port and gate legs from the store. Pure apart from the reads. */
export function recordedChecks(store: Pick<CheckpointStore, "load">, item: Item): RecordedChecks {
  const finished = (leg: LegName): unknown => {
    const record = store.load(legId(item.id, leg));
    return record?.status === "finished" ? record.output : null;
  };
  const verdict = finished("verdict") as VerdictOutput | null;
  const port = finished("port") as PortOutput | null;
  const out: RecordedChecks = {
    headSha: null,
    examinerPassed: false,
    reviewerPassed: false,
    downgraded: port?.downgraded === true,
    proofCarried: verdict?.carried === true,
    fixturesOutsideType: port?.fixturesOutsideType ?? 0,
  };
  if (!port?.ready || port.headSha === null) return out;
  // A port is opened only after the Examiner was green and the Reviewer passed it.
  Object.assign(out, { headSha: port.headSha, examinerPassed: true, reviewerPassed: true });
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const gate = finished(`gate-${attempt}`) as GateOutput | null;
    if (!gate) break;
    if (gate.examinerPassed !== undefined) out.examinerPassed = gate.examinerPassed;
    if (gate.reviewerPassed !== undefined) out.reviewerPassed = gate.reviewerPassed;
    if (gate.downgraded === true) out.downgraded = true;
    out.headSha = gate.headSha;
    if (gate.action !== "handback") break;
  }
  return out;
}

export interface ReadBackConfig {
  copy: string;
  upstream: string;
  project: string;
  issue: number;
  pin: string;
}

/**
 * Reads the decision issue and finds the ports the owner ticked. A port is a candidate only while its copy pull
 * request is open, and its gate counts as passed only when SonarQube says so for the head GitHub reports now.
 * Its checks count as green only when the store records the Examiner and the Reviewer passing that same head and
 * SonarQube passed it. The tick is for the head the report offered (the last head recorded), so a branch that moved
 * since is caught by the merge leg.
 */
export async function readBack(config: ReadBackConfig, deps: ReadBackDeps): Promise<ReadBack> {
  const raw = await deps.tools("gh", ["issue", "view", String(config.issue), "--repo", config.copy, "--json", "body,updatedAt"]);
  const issue = JSON.parse(raw) as { body?: string; updatedAt?: string };
  const ticks = parseTicks(issue.body ?? "");
  const actions = nextRunActions(ticks);
  const tickTime = typeof issue.updatedAt === "string" ? istHm(issue.updatedAt) : "00:00";

  const merges: MergeTick[] = [];
  for (const pr of actions.merges) {
    const copyPr = await deps.git.findPrByHead(`port/${pr}`);
    if (!copyPr || copyPr.state !== "OPEN") continue;
    const pull = await deps.reader.getPull(config.upstream, pr);
    const analysis = await deps.sonar.prAnalysis(config.project, copyPr.number, copyPr.headSha);
    const item = toItem(pull, config.pin);
    const recorded = recordedChecks(deps.store, item);
    const gatePassed = analysis?.qualityGateStatus === "OK";
    const sameHead = recorded.headSha === copyPr.headSha;
    merges.push({
      item,
      prNumber: copyPr.number,
      headSha: recorded.headSha ?? copyPr.headSha,
      candidate: {
        pr,
        gatePassed,
        proofCarried: recorded.proofCarried,
        fixturesOutsideType: recorded.fixturesOutsideType,
        checksGreen: sameHead && recorded.examinerPassed && recorded.reviewerPassed && gatePassed,
        downgraded: recorded.downgraded,
      },
      tickTime,
    });
  }
  return {
    tickedRead: ticks.filter((t) => t.ticked).length,
    ticksOffered: ticks.length,
    tickTime,
    merges,
    ticks: { prs: actions.merges, oneRunBox: actions.oneRunBox },
    raiseCap: actions.raiseCap,
  };
}

/** `2026-12-20T08:12:00Z` as HH:MM on the IST clock. */
export function istHm(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "00:00";
  return new Date(ms + 330 * 60_000).toISOString().slice(11, 16);
}
