// At the night start, what GitHub says about every copy pull request the store holds as open. A pull request merged,
// closed or given a new head outside Fresh Branch is written to the store once, as a `copy-pr` record next to the port,
// and its sentence goes to that night's report. Later reports read the record: no Merge box for a pull request that is
// not open. Product design: section 5 "Legs, resume and the ledger" and section 7 "Morning report spec".
import type { CheckpointStore } from "./checkpoints.js";
import { legId } from "./legs.js";
import { COPY_PR_LEG, sameHead, storedItems } from "./storeFacts.js";
import type { CopyPrOutside, StoredItem } from "./storeFacts.js";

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

/**
 * How the copy pull request changed outside Fresh Branch, or null when it is open at a head the store knows. Pure.
 * `known` is every head Fresh Branch pushed to it (or the one it pushed last); without one a new head cannot be told.
 */
export function outsideChange(view: CopyPrView, prNumber: number, known: string | readonly string[] | undefined): CopyPrOutside | null {
  const heads = known === undefined ? [] : typeof known === "string" ? [known] : known;
  if (view.state === "MERGED" || view.mergedAt !== null) {
    return { state: "merged", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} was merged outside Fresh Branch.` };
  }
  if (view.state === "CLOSED") return { state: "closed", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} was closed outside Fresh Branch.` };
  if (heads.length > 0 && view.headRefOid !== null && !heads.some((head) => sameHead(view.headRefOid!, head))) {
    return { state: "head_changed", prNumber, headSha: view.headRefOid, sentence: `#${prNumber} has a new head that Fresh Branch did not push.` };
  }
  return null;
}

/**
 * Reads the state of every copy pull request the store holds as open (not merged, not known closed) and records each
 * change once. One copy pull request can carry the ports of several heads of an upstream pull request (`port/N` is
 * reused): it is read once, every head this program pushed to it counts as its own, a merge any of them made here is
 * its own, and the change is recorded on the newest of them. A pull request whose merge attempt here reached its merge
 * step is not read: that merge is this program's. Returns the sentences for tonight's report, in pull request order. A
 * pull request already recorded with a new head is read again: it may since have been merged or closed, or moved on
 * once more. A read that fails stops the check: what was recorded before it stands, with its sentences, and the rest
 * are read next night.
 */
export async function checkCopyPrs(store: Pick<CheckpointStore, "list" | "load" | "save">, view: ViewCopyPr, now: () => Date): Promise<{ sentences: string[]; failed?: unknown }> {
  const sentences: string[] = [];
  const byCopy = new Map<number, StoredItem[]>();
  for (const s of storedItems(store)) {
    if (s.copyPr !== undefined) byCopy.set(s.copyPr, [...(byCopy.get(s.copyPr) ?? []), s]);
  }
  for (const [copyPr, group] of [...byCopy].sort((a, b) => a[0] - b[0])) {
    if (group.some((s) => s.merged || s.mergingHere || s.outside?.state === "closed")) continue;
    const s = group.reduce((a, b) => (b.workMs >= a.workMs ? b : a), group[0]!);
    const known = [...group.flatMap((g) => g.pushedHeads), ...(s.copyHead ? [s.copyHead] : []), ...(s.outside?.headSha ? [s.outside.headSha] : [])];
    let read: CopyPrView;
    try {
      read = await view(copyPr);
    } catch (error) {
      return { sentences, failed: error };
    }
    const change = outsideChange(read, copyPr, known);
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
