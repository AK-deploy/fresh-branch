// The Gate's side effects on the copy: push, draft pull request, merge. Each sits behind one small interface.
// Every `...Once` helper checks whether the step already happened and then does nothing, so a resumed step is safe.
// Product design: section 5, "Legs, resume and the ledger" (side effects look before they act).
import { createHash } from "node:crypto";
import { ParkItem } from "./failures.js";
import { scrubLocal } from "./localPaths.js";
import type { LocalRoots } from "./localPaths.js";
import { lintOutgoing } from "./textLint.js";

/** Where a tool runs and how long it may take. Default: the runner's own folder, no time limit. */
export interface ToolOptions {
  cwd?: string;
  timeoutMs?: number;
}

/** Runs `git`, `gh` or `pnpm` with these arguments and returns its standard output. A failed command rejects. */
export type ToolRunner = (tool: "git" | "gh" | "pnpm", args: string[], opts?: ToolOptions) => Promise<string>;

/** The git options that switch the copy's developer hooks off. The Examiner, the copy's CI and SonarQube are the gates. */
export const NO_HOOKS: readonly string[] = ["-c", "core.hooksPath=/dev/null"];

const HOOK_COMMANDS = new Set(["commit", "push", "merge", "rebase", "checkout", "switch", "cherry-pick", "revert", "am", "pull", "clone"]);

/** The git subcommand of an argument list, skipping the options that come before it (`-C <dir>`, `-c <key=value>`). */
function gitSubcommand(args: string[]): { name: string; next: string | undefined } {
  let i = 0;
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "-C" || arg === "-c" || arg === "--git-dir" || arg === "--work-tree") i += 2;
    else if (arg.startsWith("-")) i += 1;
    else return { name: arg, next: args[i + 1] };
  }
  return { name: "", next: undefined };
}

/**
 * The one place that decides whether a git command runs without the developer hooks. A command that can fire a hook
 * (commit, push, merge, rebase, checkout and their kin, and `worktree add`, which checks a tree out) gets
 * `-c core.hooksPath=/dev/null` in front. Every other command comes back as it was. Adding it twice does nothing.
 */
export function gitArgs(args: string[]): string[] {
  if (args[0] === NO_HOOKS[0] && args[1] === NO_HOOKS[1]) return args;
  const { name, next } = gitSubcommand(args);
  const canFire = HOOK_COMMANDS.has(name) || (name === "worktree" && next === "add");
  return canFire ? [...NO_HOOKS, ...args] : args;
}

/** The arguments as the person gave them: without the hook options this module put in front, for messages. */
export function withoutHookOptions(args: string[]): string[] {
  return args[0] === NO_HOOKS[0] && args[1] === NO_HOOKS[1] ? args.slice(2) : args;
}

/** A tools runner whose git commands never fire the copy's hooks. Wrap a runner once, where it is first used. */
export function withoutHooks(run: ToolRunner): ToolRunner {
  return (tool, args, opts) => (tool === "git" ? run(tool, gitArgs(args), opts) : run(tool, args, opts));
}

/** The same for a command runner that takes the program's name, as the crew's shell and the publish step do. */
export function withoutHooksFor<A extends unknown[], R>(run: (file: string, args: string[], ...rest: A) => R): (file: string, args: string[], ...rest: A) => R {
  return (file, args, ...rest) => run(file, file === "git" ? gitArgs(args) : args, ...rest);
}

/** The trailer every commit of this program carries. A commit without it is someone else's. */
export const LEG_TRAILER = "Fresh-Branch-Leg:";

export function isOurCommit(message: string): boolean {
  return message.split("\n").some((line) => line.trim().startsWith(LEG_TRAILER));
}

export interface CommitInfo {
  sha: string;
  message: string;
}

export type PrState = "OPEN" | "CLOSED" | "MERGED";

export interface PrInfo {
  number: number;
  url: string;
  state: PrState;
  /** The commit the pull request's branch points at. */
  headSha: string;
  body: string;
  /** True while the pull request is a draft, which GitHub refuses to merge. */
  isDraft?: boolean;
  /** The commit the merge made on the base branch, once the pull request is merged. */
  mergeCommit?: string;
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
  /** The pull request as GitHub reports it now. */
  viewPr(number: number): Promise<PrInfo>;
  /** Marks a draft pull request ready for review. */
  markReady(number: number): Promise<void>;
  /** Squash-merges only if the pull request's head is still `headSha`. Never uses admin rights. */
  mergeSquash(number: number, headSha: string): Promise<void>;
  /** Pushes `sha` to the branch on the copy. Never forces. */
  push(branch: string, sha: string): Promise<void>;
  /** Fetches the branch from the copy, so its commits can be read here. */
  fetchBranch(branch: string): Promise<void>;
  /** Whether `ancestor` is `tip` or comes before it. */
  isAncestor(ancestor: string, tip: string): Promise<boolean>;
  /** The commits reachable from `tip` but not from `base`, newest first. */
  commitsBetween(base: string, tip: string): Promise<CommitInfo[]>;
}

export interface GitOpsConfig {
  /** The copy, written owner/name. */
  repo: string;
  /** Name of the git remote for the copy, or its URL. Default "origin". */
  remote?: string;
  /** The folders of this machine; a title or body that goes to GitHub has them written as words. Always given, so none is forgotten. */
  roots: LocalRoots;
}

/** What the decision issue's reads and writes need: only the copy. */
export type IssueOpsConfig = Pick<GitOpsConfig, "repo">;

/** The URL git pushes to and reads for a repository written owner/name. */
export function remoteUrlOf(repo: string): string {
  return `https://github.com/${repo}.git`;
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
    isDraft: o["isDraft"] === true,
    ...mergeCommitOf(o["mergeCommit"]),
  };
}

/** GitHub's `mergeCommit` field, `{ oid }` once merged and null before. */
function mergeCommitOf(value: unknown): { mergeCommit?: string } {
  const oid = typeof value === "object" && value !== null ? (value as Record<string, unknown>)["oid"] : undefined;
  return typeof oid === "string" && oid !== "" ? { mergeCommit: oid } : {};
}

const PR_FIELDS = "number,url,state,headRefOid,body,isDraft,mergeCommit";

export function gitOps(rawRun: ToolRunner, config: GitOpsConfig): GitOps {
  const run = withoutHooks(rawRun);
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
      const local = (text: string): string => scrubLocal(text, config.roots);
      const out = await run("gh", [
        "pr", "create", "--repo", repo, "--draft",
        "--head", request.head, "--base", request.base,
        "--title", local(request.title), "--body", local(request.body),
      ]);
      const match = /\/pull\/(\d+)\s*$/.exec(out.trim());
      if (!match) throw new Error(`GitHub did not say which pull request it opened: "${out.trim()}".`);
      return viewPr(Number(match[1]));
    },

    async prState(number) {
      const out = await run("gh", ["pr", "view", String(number), "--repo", repo, "--json", "state"]);
      return parsePrState((JSON.parse(out) as Record<string, unknown>)["state"]);
    },

    viewPr,

    async markReady(number) {
      await run("gh", ["pr", "ready", String(number), "--repo", repo]);
    },

    async mergeSquash(number, headSha) {
      await run("gh", ["pr", "merge", String(number), "--repo", repo, "--squash", "--match-head-commit", headSha]);
    },

    async push(branch, sha) {
      await run("git", ["push", remote, `${sha}:refs/heads/${branch}`]);
    },

    async fetchBranch(branch) {
      await run("git", ["fetch", remote, `refs/heads/${branch}`]);
    },

    async isAncestor(ancestor, tip) {
      // Counting the commits of `ancestor` that `tip` lacks never exits non-zero, unlike `merge-base --is-ancestor`.
      const out = await run("git", ["rev-list", "--count", ancestor, `^${tip}`]);
      return out.trim() === "0";
    },

    async commitsBetween(base, tip) {
      const out = await run("git", ["log", "--format=%H%x1f%B%x1e", tip, `^${base}`]);
      const commits: CommitInfo[] = [];
      for (const entry of out.split("\x1e")) {
        const [sha = "", message = ""] = entry.split("\x1f");
        if (sha.trim() !== "") commits.push({ sha: sha.trim(), message: message.trim() });
      }
      return commits;
    },
  };
}

/** The sentence an item is parked with when its port branch carries a commit that is not ours. */
export function foreignPushSentence(branch: string): string {
  return `Someone else pushed to ${branch}.`;
}

/**
 * Pushes `sha` to `branch`, looking first, and never forces. The remote at `sha`: done. No remote branch, or the
 * remote behind `sha`: a fast-forward push. A remote commit `sha` lacks that is not ours: the item is parked
 * (`ParkItem`). The remote already past `sha` with our own commits: done, nothing pushed. Anything else rejects.
 */
export async function pushOnce(ops: GitOps, branch: string, sha: string): Promise<{ pushed: boolean; sentence: string }> {
  const remoteSha = await ops.lsRemoteBranch(branch);
  if (remoteSha === sha) {
    return { pushed: false, sentence: `The branch ${branch} is already on the copy at this commit, so nothing was pushed.` };
  }
  if (remoteSha !== null) {
    await ops.fetchBranch(branch);
    if (!(await ops.isAncestor(remoteSha, sha))) {
      const missing = await ops.commitsBetween(sha, remoteSha);
      if (missing.some((commit) => !isOurCommit(commit.message))) throw new ParkItem(foreignPushSentence(branch));
      if (await ops.isAncestor(sha, remoteSha)) {
        return { pushed: false, sentence: `The branch ${branch} on the copy already holds this commit, so nothing was pushed.` };
      }
      throw new Error(`The branch ${branch} on the copy went another way from this commit, so nothing was pushed and nothing was forced.`);
    }
  }
  await ops.push(branch, sha);
  return { pushed: true, sentence: `Pushed the branch ${branch} to the copy.` };
}

/**
 * Open the draft pull request unless an open one with this item's marker already exists for the branch. Only an open
 * pull request is reused: when the newest for the branch is closed or merged, a new draft is opened and `closed` names
 * the old one. The marker is added to the body when the caller left it out. Text that would notify someone upstream is
 * refused.
 */
export async function openDraftPrOnce(
  ops: GitOps,
  pr: number,
  request: DraftPrRequest,
): Promise<{ created: boolean; pr: PrInfo; sentence: string; closed?: PrInfo }> {
  const marker = itemMarker(pr);
  const newest = await ops.findPrByHead(request.head);
  const existing = newest?.state === "OPEN" ? newest : null;
  const closed = newest && newest.state !== "OPEN" ? newest : null;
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
  if (closed) {
    const was = closed.state === "MERGED" ? "merged" : "closed";
    return { created: true, pr: created, closed, sentence: `Opened draft pull request ${created.number} for item ${pr}; pull request ${closed.number} was ${was}, so it was not reused.` };
  }
  return { created: true, pr: created, sentence: `Opened draft pull request ${created.number} for item ${pr}.` };
}

/** Marks the pull request ready for review unless it already is. GitHub refuses to merge a draft. */
export async function readyOnce(ops: GitOps, number: number): Promise<{ changed: boolean; sentence: string }> {
  const pr = await ops.viewPr(number);
  if (pr.isDraft !== true) return { changed: false, sentence: `Pull request ${number} is not a draft, so nothing was changed.` };
  await ops.markReady(number);
  return { changed: true, sentence: `Marked pull request ${number} ready for review.` };
}

/** The decision issue on the copy: reading and replacing its text. */
export interface IssueOps {
  readBody(number: number): Promise<string>;
  replaceBody(number: number, body: string): Promise<void>;
}

export function issueOps(run: ToolRunner, config: IssueOpsConfig): IssueOps {
  return {
    async readBody(number) {
      const out = await run("gh", ["issue", "view", String(number), "--repo", config.repo, "--json", "body"]);
      const body = (JSON.parse(out) as Record<string, unknown>)["body"];
      return typeof body === "string" ? body : "";
    },
    async replaceBody(number, body) {
      await run("gh", ["issue", "edit", String(number), "--repo", config.repo, "--body", body]);
    },
  };
}

/** A hash of an issue body that ignores the line ends GitHub may rewrite and trailing blank lines. */
export function bodyHash(body: string): string {
  return createHash("sha256").update(body.replaceAll("\r\n", "\n").trimEnd()).digest("hex");
}

/**
 * Replaces the body of the decision issue with the report, looking first: when the hash of the body there is already
 * the hash of the report, nothing is written. Anything an earlier step added to the issue is replaced with the rest.
 */
export async function postReportOnce(ops: IssueOps, issue: number, body: string): Promise<{ posted: boolean; hash: string; sentence: string }> {
  const hash = bodyHash(body);
  if (bodyHash(await ops.readBody(issue)) === hash) {
    return { posted: false, hash, sentence: `The report is already the body of issue ${issue}, so nothing was written.` };
  }
  await ops.replaceBody(issue, body);
  return { posted: true, hash, sentence: `Replaced the body of issue ${issue} with the report.` };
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
