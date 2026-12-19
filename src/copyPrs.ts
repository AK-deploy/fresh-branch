// At the night start, what GitHub says about every copy pull request the store holds as open. A pull request merged,
// closed or given a new head outside Fresh Branch is written to the store once, as a `copy-pr` record next to the port,
// and its sentence goes to that night's report. Later reports read the record: no Merge box for a pull request that is
// not open. Product design: section 5 "Legs, resume and the ledger" and section 7 "Morning report spec".
import type { CheckpointStore } from "./checkpoints.js";
import { legId } from "./legs.js";
import { COPY_PR_LEG, storedItems } from "./storeFacts.js";
import type { CopyPrOutside } from "./storeFacts.js";

/** What `gh pr view --json state,mergedAt,headRefOid` says about a pull request. */
export interface CopyPrView {
  state: string;
  mergedAt: string | null;
  headRefOid: string | null;
}

/** Reads one copy pull request from GitHub. */
export type ViewCopyPr = (prNumber: number) => Promise<CopyPrView>;

/** The `gh` arguments that read one pull request of the copy. */
export function copyPrViewArgs(copy: string, prNumber: number): string[] {
  return ["pr", "view", String(prNumber), "--repo", copy, "--json", "state,mergedAt,headRefOid"];
}

/** The answer of `gh pr view --json state,mergedAt,headRefOid`. Throws when it is not that. */
export function parseCopyPrView(text: string): CopyPrView {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.state !== "string") throw new Error("GitHub's answer about the copy pull request has no state.");
  return {
    state: raw.state.toUpperCase(),
    mergedAt: typeof raw.mergedAt === "string" && raw.mergedAt !== "" ? raw.mergedAt : null,
    headRefOid: typeof raw.headRefOid === "string" && raw.headRefOid !== "" ? raw.headRefOid : null,
  };
}

function sameHead(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/**
 * How the copy pull request changed outside Fresh Branch, or null when it is open at the head the store knows. Pure.
 * `knownHead` is the head Fresh Branch last pushed; without it a new head cannot be told.
 */
export function outsideChange(view: CopyPrView, prNumber: number, knownHead: string | undefined): CopyPrOutside | null {
  if (view.state === "MERGED" || view.mergedAt !== null) {
    return { state: "merged", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} was merged outside Fresh Branch.` };
  }
  if (view.state === "CLOSED") return { state: "closed", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} was closed outside Fresh Branch.` };
  if (knownHead !== undefined && view.headRefOid !== null && !sameHead(view.headRefOid, knownHead)) {
    return { state: "head_changed", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} has a new head that Fresh Branch did not push.` };
  }
  return null;
}

/**
 * Reads the state of every copy pull request the store holds as open (not merged, not known closed) and records each
 * change once. Returns the sentences for tonight's report, in pull request order. A pull request already recorded with
 * a new head is read again: it may since have been merged or closed, or moved on once more. A read that fails stops the
 * check: what was recorded before it stands, with its sentences, and the rest are read next night.
 */
export async function checkCopyPrs(store: Pick<CheckpointStore, "list" | "load" | "save">, view: ViewCopyPr, now: () => Date): Promise<{ sentences: string[]; failed?: unknown }> {
  const sentences: string[] = [];
  for (const s of storedItems(store)) {
    if (s.copyPr === undefined || s.merged || s.outside?.state === "closed") continue;
    let read: CopyPrView;
    try {
      read = await view(s.copyPr);
    } catch (error) {
      return { sentences, failed: error };
    }
    const change = outsideChange(read, s.copyPr, s.outside?.headSha ?? s.copyHead);
    if (!change) continue;
    const port = store.load(legId(s.id, "port"));
    store.save({
      legId: legId(s.id, COPY_PR_LEG),
      item: s.id,
      leg: COPY_PR_LEG,
      status: "finished",
      input: port?.input ?? null,
      checkpoint: null,
      output: change,
      starts: {},
      inflightStep: null,
      updatedAt: now().toISOString(),
    });
    sentences.push(change.sentence);
  }
  return { sentences };
}
