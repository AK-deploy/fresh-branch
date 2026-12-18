// The Gate's side effects on the copy: push, draft pull request, merge. Each sits behind one small interface.
// Every `...Once` helper checks whether the step already happened and then does nothing, so a resumed step is safe.
// Product design: section 5, "Legs, resume and the ledger" (side effects look before they act).
import { lintOutgoing } from "./textLint.js";

/** Runs `git` or `gh` with these arguments and returns its standard output. A failed command rejects. */
export type ToolRunner = (tool: "git" | "gh", args: string[]) => Promise<string>;

export type PrState = "OPEN" | "CLOSED" | "MERGED";

export interface PrInfo {
  number: number;
  url: string;
  state: PrState;
  /** The commit the pull request's branch points at. */
  headSha: string;
  body: string;
}

export interface DraftPrRequest {
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface GitOps {
  /** The commit the branch has on the copy, or null when the branch is not there. */
  lsRemoteBranch(branch: string): Promise<string | null>;
  /** The newest pull request, open or not, whose head is this branch. Null when there is none. */
  findPrByHead(branch: string): Promise<PrInfo | null>;
  createDraftPr(request: DraftPrRequest): Promise<PrInfo>;
  prState(number: number): Promise<PrState>;
  /** Squash-merges only if the pull request's head is still `headSha`. Never uses admin rights. */
  mergeSquash(number: number, headSha: string): Promise<void>;
  /** Pushes `sha` to the branch on the copy. Never forces. */
  push(branch: string, sha: string): Promise<void>;
}

export interface GitOpsConfig {
  /** The copy, written owner/name. */
  repo: string;
  /** Name of the git remote for the copy. Default "origin". */
  remote?: string;
}

/** The hidden line that ties a draft pull request to its item. */
export function itemMarker(pr: number): string {
  return `<!-- item:${pr} -->`;
}

function parsePrState(value: unknown): PrState {
  if (value === "OPEN" || value === "CLOSED" || value === "MERGED") return value;
  throw new Error(`GitHub gave the pull request state ${JSON.stringify(value)}, which is not open, closed or merged.`);
}

function parsePr(raw: unknown): PrInfo {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== "object" || o === null || typeof o["number"] !== "number") {
    throw new Error("GitHub gave a pull request without a number.");
  }
  return {
    number: o["number"],
    url: typeof o["url"] === "string" ? o["url"] : "",
    state: parsePrState(o["state"]),
    headSha: typeof o["headRefOid"] === "string" ? o["headRefOid"] : "",
    body: typeof o["body"] === "string" ? o["body"] : "",
  };
}

const PR_FIELDS = "number,url,state,headRefOid,body";

export function gitOps(run: ToolRunner, config: GitOpsConfig): GitOps {
  const remote = config.remote ?? "origin";
  const repo = config.repo;

  async function viewPr(number: number): Promise<PrInfo> {
    const out = await run("gh", ["pr", "view", String(number), "--repo", repo, "--json", PR_FIELDS]);
    return parsePr(JSON.parse(out));
  }

  return {
    async lsRemoteBranch(branch) {
      const ref = `refs/heads/${branch}`;
      const out = await run("git", ["ls-remote", "--heads", remote, ref]);
      for (const line of out.split("\n")) {
        const [sha, name] = line.trim().split(/\s+/);
        if (name === ref && sha) return sha;
      }
      return null;
    },

    async findPrByHead(branch) {
      const out = await run("gh", ["pr", "list", "--repo", repo, "--head", branch, "--state", "all", "--json", PR_FIELDS, "--limit", "10"]);
      const list = JSON.parse(out) as unknown;
      if (!Array.isArray(list) || list.length === 0) return null;
      const prs = list.map(parsePr).sort((a, b) => b.number - a.number);
      return prs[0] ?? null;
    },

    async createDraftPr(request) {
      const out = await run("gh", [
        "pr", "create", "--repo", repo, "--draft",
        "--head", request.head, "--base", request.base,
        "--title", request.title, "--body", request.body,
      ]);
      const match = /\/pull\/(\d+)\s*$/.exec(out.trim());
      if (!match) throw new Error(`GitHub did not say which pull request it opened: "${out.trim()}".`);
      return viewPr(Number(match[1]));
    },

    async prState(number) {
      const out = await run("gh", ["pr", "view", String(number), "--repo", repo, "--json", "state"]);
      return parsePrState((JSON.parse(out) as Record<string, unknown>)["state"]);
    },

    async mergeSquash(number, headSha) {
      await run("gh", ["pr", "merge", String(number), "--repo", repo, "--squash", "--match-head-commit", headSha]);
    },

    async push(branch, sha) {
      await run("git", ["push", remote, `${sha}:refs/heads/${branch}`]);
    },
  };
}

/** Push `sha` to `branch` unless the branch is already there at that commit. */
export async function pushOnce(ops: GitOps, branch: string, sha: string): Promise<{ pushed: boolean; sentence: string }> {
  const remoteSha = await ops.lsRemoteBranch(branch);
  if (remoteSha === sha) {
    return { pushed: false, sentence: `The branch ${branch} is already on the copy at this commit, so nothing was pushed.` };
  }
  await ops.push(branch, sha);
  return { pushed: true, sentence: `Pushed the branch ${branch} to the copy.` };
}

/**
 * Open the draft pull request unless one with this item's marker already exists for the branch.
 * The marker is added to the body when the caller left it out. Text that would notify someone upstream is refused.
 */
export async function openDraftPrOnce(
  ops: GitOps,
  pr: number,
  request: DraftPrRequest,
): Promise<{ created: boolean; pr: PrInfo; sentence: string }> {
  const marker = itemMarker(pr);
  const existing = await ops.findPrByHead(request.head);
  if (existing) {
    if (!existing.body.includes(marker)) {
      throw new Error(
        `Pull request ${existing.number} on the copy already has the head ${request.head} but does not carry the marker for item ${pr}.`,
      );
    }
    return { created: false, pr: existing, sentence: `Pull request ${existing.number} is already open for item ${pr}, so no second one was made.` };
  }
  const body = request.body.includes(marker) ? request.body : `${request.body}\n\n${marker}\n`;
  const findings = [...lintOutgoing(request.title), ...lintOutgoing(body)];
  if (findings.length > 0) {
    const list = findings.map((f) => f.text).join(", ");
    throw new Error(`The draft pull request for item ${pr} would notify someone upstream (${list}), so it was not opened.`);
  }
  const created = await ops.createDraftPr({ ...request, body });
  return { created: true, pr: created, sentence: `Opened draft pull request ${created.number} for item ${pr}.` };
}

export type MergeOutcome = "merged" | "already_merged";

/** Squash-merge unless the pull request is already merged. A closed pull request is never merged. */
export async function mergeOnce(ops: GitOps, number: number, headSha: string): Promise<{ outcome: MergeOutcome; sentence: string }> {
  const state = await ops.prState(number);
  if (state === "MERGED") {
    return { outcome: "already_merged", sentence: `Pull request ${number} is already merged, so nothing was done.` };
  }
  if (state === "CLOSED") {
    throw new Error(`Pull request ${number} is closed without a merge, so it was not merged.`);
  }
  await ops.mergeSquash(number, headSha);
  return { outcome: "merged", sentence: `Merged pull request ${number} as one squash commit.` };
}
