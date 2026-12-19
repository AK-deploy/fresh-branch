// Omega's own record of the night: for each leg run of the night, the output of `omega workflow evidence`, written
// beside the ledger as `runs/<date>/omega/<leg id with / replaced by _>.json`. A run that Omega cannot show costs one
// sentence in run.log; the rest are still written.
// Product design: section 5 "Omega's own record".
import { join } from "node:path";
import type { LegRecord } from "./checkpoints.js";
import type { LedgerLine } from "./ledger.js";
import type { Exec } from "./realDeps.js";
import { lines, withoutStop } from "./lineText.js";

/** The program that gives the evidence: `FRESH_BRANCH_OMEGA`, else `omega` on the PATH. */
export function omegaBinary(env: Record<string, string | undefined>): string {
  const named = env["FRESH_BRANCH_OMEGA"];
  return named && named.trim() !== "" ? named : "omega";
}

/** The file a leg's evidence is written to, inside the run folder's `omega` folder. */
export function evidenceFileName(legId: string): string {
  return `${legId.replaceAll("/", "_")}.json`;
}

/** A leg of the night and the Omega run to ask about. `runId` is null when Omega's run store holds none for it. */
export interface LegRunRef {
  legId: string;
  runId: string | null;
}

/**
 * The legs the night's ledger names, in the order they first appear, each with the id of its last Omega run from the
 * checkpoint records. The ledger's own `run` lines belong to no leg.
 */
export function legRunsOf(lines: readonly Pick<LedgerLine, "leg">[], records: readonly Pick<LegRecord, "legId" | "omegaRuns">[]): LegRunRef[] {
  const byLeg = new Map(records.map((record) => [record.legId, record]));
  const seen = new Set<string>();
  const found: LegRunRef[] = [];
  for (const line of lines) {
    if (line.leg === "run" || seen.has(line.leg)) continue;
    seen.add(line.leg);
    const runs = byLeg.get(line.leg)?.omegaRuns ?? [];
    found.push({ legId: line.leg, runId: runs[runs.length - 1] ?? null });
  }
  return found;
}

export interface EvidenceDeps {
  exec: Exec;
  makeDir(dir: string): void;
  writeFile(path: string, text: string): void;
  /** One plain sentence for run.log. */
  log(line: string): void;
}

export interface EvidenceJob {
  /** The `omega` program. */
  omega: string;
  /** The file run store the legs' runs were saved in. */
  runStorePath: string;
  /** The `omega` folder of the run folder. */
  outDir: string;
  legs: readonly LegRunRef[];
  /** Each command is stopped after this long. */
  timeoutMs?: number;
}

export interface EvidenceResult {
  written: string[];
  failed: string[];
}

function firstLine(text: string): string {
  return lines(text.trim())[0] ?? "";
}

/** Asks Omega for the evidence of each leg run and writes it. A failure for one run is logged and the next run goes on. */
export async function writeEvidence(deps: EvidenceDeps, job: EvidenceJob): Promise<EvidenceResult> {
  const result: EvidenceResult = { written: [], failed: [] };
  if (job.legs.length === 0) return result;
  deps.makeDir(job.outDir);
  for (const leg of job.legs) {
    if (leg.runId === null) {
      deps.log(`Omega has no saved run for the leg ${leg.legId}, so no evidence was written for it.`);
      result.failed.push(leg.legId);
      continue;
    }
    const args = ["workflow", "evidence", leg.runId, "--run-store", job.runStorePath, "--json"];
    const done = await deps.exec(job.omega, args, job.timeoutMs === undefined ? {} : { timeoutMs: job.timeoutMs });
    if (done.code !== 0) {
      const why = firstLine(done.stderr) || `the command ended with code ${done.code}`;
      deps.log(`Omega evidence for the leg ${leg.legId} could not be read: ${withoutStop(why)}.`);
      result.failed.push(leg.legId);
      continue;
    }
    const path = join(job.outDir, evidenceFileName(leg.legId));
    try {
      deps.writeFile(path, done.stdout.endsWith("\n") ? done.stdout : `${done.stdout}\n`);
    } catch (error) {
      deps.log(`Omega evidence for the leg ${leg.legId} could not be written to ${path}: ${withoutStop(error instanceof Error ? error.message : String(error))}.`);
      result.failed.push(leg.legId);
      continue;
    }
    result.written.push(path);
  }
  return result;
}
