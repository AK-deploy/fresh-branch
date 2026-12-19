// The last step of a run: the run folder goes onto a branch `runs/<date>` of the program's own repository, and a pull
// request opens for it. Each step looks first, so a second try repeats nothing. Nothing is ever pushed to the default branch.
// Product design: section 6 "The run" (the run folder goes into the default branch through a pull request, never a direct commit).
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remoteUrlOf, withoutHooksFor } from "./gitOps.js";
import type { Exec } from "./realDeps.js";

export const DEFAULT_SELF_REPO = "AkashKumar7902/fresh-branch";

/** The program's own repository: `FRESH_BRANCH_SELF_REPO`, or the default. */
export function selfRepoOf(env: Record<string, string | undefined>): string {
  const repo = env["FRESH_BRANCH_SELF_REPO"] || DEFAULT_SELF_REPO;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`FRESH_BRANCH_SELF_REPO must be written owner/repo, not "${repo}".`);
  return repo;
}

/** Where GitHub serves the strip picture of a run, by the commit that holds it, so the link outlives the branch `runs/<date>`. */
export function stripUrlOf(repo: string, date: string, sha: string): string {
  return `https://raw.githubusercontent.com/${repo}/${sha}/runs/${date}/strip.png`;
}

/** The files this step touches outside git, so a test can replace them. */
export interface PublishFiles {
  makeTempDir(): string;
  copyDir(from: string, to: string): void;
  removeDir(dir: string): void;
}

export const nodePublishFiles: PublishFiles = {
  makeTempDir: () => mkdtempSync(join(tmpdir(), "fresh-branch-publish-")),
  copyDir: (from, to) => cpSync(from, to, { recursive: true }),
  removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
};

export interface PublishRequest {
  /** The checkout of the program's own repository, which holds `runs/<date>/`. */
  root: string;
  date: string;
  /** The program's own repository, written owner/repo. */
  repo: string;
  /** The self repository's default branch, which the run folder's pull request goes to. */
  baseBranch: string;
}

interface PullInfo {
  number: number;
  url: string;
  state: string;
  /** The commit the pull request's branch points at, when GitHub says. */
  headRefOid?: string;
}

/** What a publish did: one sentence for each step, and the commit that holds the run folder (null when none does). */
export interface Published {
  said: string[];
  sha: string | null;
}

/** Whether GitHub says the pull request is open. Closed and merged ones do not count. */
export function isOpen(pull: PullInfo): boolean {
  return pull.state.toUpperCase() === "OPEN";
}

/**
 * Puts the run folder on `runs/<date>` and opens a pull request for it. Returns what was done and what was found, one
 * sentence each, and the commit the run folder is in: the one pushed now, else the head of the branch that was already there.
 */
export async function publishRun(rawExec: Exec, request: PublishRequest, files: PublishFiles = nodePublishFiles): Promise<Published> {
  // The commit and the push of the run folder skip the developer hooks, like every other git command of the program.
  const exec = withoutHooksFor(rawExec);
  const { root, date, repo, baseBranch } = request;
  const branch = `runs/${date}`;
  const ref = `refs/heads/${branch}`;
  const url = remoteUrlOf(repo);
  const said: string[] = [];

  const run = async (file: string, args: string[], cwd: string): Promise<string> => {
    const result = await exec(file, args, { cwd });
    if (result.code !== 0) throw new Error(`The command "${file} ${args.slice(0, 2).join(" ")}" failed with code ${result.code}: ${result.stderr.trim().split("\n")[0] ?? ""}`.trim());
    return result.stdout;
  };

  /** The newest pull request from the run's branch, open or not. */
  async function findPull(): Promise<PullInfo | null> {
    const out = (await run("gh", ["pr", "list", "--repo", repo, "--head", branch, "--state", "all", "--json", "number,url,state,headRefOid", "--limit", "10"], root)).trim();
    const list = out === "" ? [] : (JSON.parse(out) as PullInfo[]);
    return list.sort((a, b) => b.number - a.number)[0] ?? null;
  }

  // Only an open pull request holds the run. A closed one (its branch perhaps deleted) holds nothing: the branch is
  // pushed again and a new pull request opens.
  /** The commit the branch `runs/<date>` points at on GitHub, or null when the branch is not there. */
  async function remoteHead(): Promise<string | null> {
    const line = (await run("git", ["ls-remote", "--heads", url, ref], root)).split("\n").map((l) => l.trim().split(/\s+/)).find((parts) => parts[1] === ref);
    return line?.[0] || null;
  }

  const existing = await findPull();
  if (existing && isOpen(existing)) {
    // Nothing is pushed, so the link names the head of the pull request's own branch.
    return { said: [`Pull request ${existing.number} already holds the run of ${date} on ${repo}, so nothing was pushed or opened.`], sha: existing.headRefOid || (await remoteHead()) };
  }
  if (existing && existing.state.toUpperCase() === "CLOSED") {
    said.push(`Pull request ${existing.number} for the run of ${date} was closed, so the branch ${branch} is pushed again and a new pull request opens.`);
  }

  let sha = await remoteHead();
  if (sha !== null) {
    said.push(`The branch ${branch} is already on ${repo}, so nothing was committed or pushed.`);
  } else {
    // The branch is made in a worktree of its own from the default branch, so the person's checkout and the run folder on disk stay as they are.
    await run("git", ["fetch", url, `refs/heads/${baseBranch}`], root);
    const base = files.makeTempDir();
    const tree = join(base, "tree");
    try {
      await run("git", ["worktree", "add", "-B", branch, tree, "FETCH_HEAD"], root);
      files.copyDir(join(root, "runs", date), join(tree, "runs", date));
      await run("git", ["add", "-f", "--", `runs/${date}`], tree);
      if ((await run("git", ["status", "--porcelain", "--", `runs/${date}`], tree)).trim() === "") {
        return { said: [`The run of ${date} is already on ${baseBranch}, so nothing was committed and no pull request was opened.`], sha: null };
      }
      await run("git", ["commit", "-m", `Add the run of ${date}`], tree);
      sha = (await run("git", ["rev-parse", "HEAD"], tree)).trim() || null;
      // The target is spelled out as the run's own branch and never forced, so the default branch cannot be named here.
      await run("git", ["push", url, `HEAD:${ref}`], tree);
      said.push(`Committed the run folder runs/${date} and pushed the branch ${branch} to ${repo}.`);
    } finally {
      await exec("git", ["worktree", "remove", "--force", tree], { cwd: root });
      files.removeDir(base);
    }
  }

  const raced = await findPull();
  if (raced && isOpen(raced)) return { said: [...said, `Pull request ${raced.number} already holds the run of ${date} on ${repo}, so none was opened.`], sha };
  const body = `The run folder runs/${date}: the ledger, the log, the report and the strip. The secret scan found nothing before this was committed.`;
  const out = await run("gh", ["pr", "create", "--repo", repo, "--head", branch, "--base", baseBranch, "--title", `Run of ${date}`, "--body", body], root);
  return { said: [...said, `Opened a pull request for ${branch} on ${repo}: ${out.trim()}`], sha };
}
