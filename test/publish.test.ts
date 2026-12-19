import { describe, expect, it } from "vitest";
import { DEFAULT_SELF_REPO, nodePublishFiles, publishRun, selfRepoOf, stripUrlOf } from "../src/publish.js";
import type { PublishFiles } from "../src/publish.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../src/realDeps.js";
import { fail, ok } from "./fakeIo.js";

const REPO = "AkashKumar7902/fresh-branch";
const URL = `https://github.com/${REPO}.git`;
const REQUEST = { root: "/self", date: "2026-12-21", repo: REPO, baseBranch: "main" };
const PUSHED = "b".repeat(40);
const NOTHING = { said: ["The run of 2026-12-21 is already on main, so nothing was committed and no pull request was opened."], sha: null };

interface Call {
  file: string;
  args: string[];
  cwd: string | undefined;
}

/** Scripted answers by a regex on "file args". Anything else succeeds with no output. */
function world(answers: [RegExp, ExecResult][] = []) {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, opts) => {
    calls.push({ file, args, cwd: opts?.cwd });
    const line = `${file} ${args.join(" ")}`;
    for (const [pattern, answer] of answers) if (pattern.test(line)) return answer;
    return ok();
  };
  const copies: [string, string][] = [];
  const removed: string[] = [];
  const files: PublishFiles = {
    makeTempDir: () => "/tmp/publish",
    copyDir: (from, to) => void copies.push([from, to]),
    removeDir: (dir) => void removed.push(dir),
  };
  const text = (): string[] => calls.map((c) => `${c.file} ${c.args.join(" ")}`);
  return { calls, exec, files, copies, removed, text };
}

describe("selfRepoOf", () => {
  it("is the program's own repository unless the environment names another", () => {
    expect(selfRepoOf({})).toBe(DEFAULT_SELF_REPO);
    expect(DEFAULT_SELF_REPO).toBe("AkashKumar7902/fresh-branch");
    expect(selfRepoOf({ FRESH_BRANCH_SELF_REPO: "me/mine" })).toBe("me/mine");
    expect(() => selfRepoOf({ FRESH_BRANCH_SELF_REPO: "not a repo" })).toThrow("must be written owner/repo");
  });
});

describe("publishRun", () => {
  it("commits the run folder on its own branch from main, pushes only that branch and opens the pull request", async () => {
    const w = world([[/^gh pr create/, ok("https://github.com/AkashKumar7902/fresh-branch/pull/9\n")], [/^git status/, ok("A  runs/2026-12-21/ledger.jsonl\n")], [/^git rev-parse/, ok(`${PUSHED}\n`)]]);
    const published = await publishRun(w.exec, REQUEST, w.files);
    // The commit that was pushed is the one the picture is linked by.
    expect(published.sha).toBe(PUSHED);
    expect(published.said).toEqual([
      "Committed the run folder runs/2026-12-21 and pushed the branch runs/2026-12-21 to AkashKumar7902/fresh-branch.",
      "Opened a pull request for runs/2026-12-21 on AkashKumar7902/fresh-branch: https://github.com/AkashKumar7902/fresh-branch/pull/9",
    ]);
    expect(w.text()).toEqual([
      `gh pr list --repo ${REPO} --head runs/2026-12-21 --state all --json number,url,state,headRefOid --limit 10`,
      `git ls-remote --heads ${URL} refs/heads/runs/2026-12-21`,
      `git fetch ${URL} refs/heads/main`,
      "git -c core.hooksPath=/dev/null worktree add -B runs/2026-12-21 /tmp/publish/tree FETCH_HEAD",
      "git add -f -- runs/2026-12-21",
      "git status --porcelain -- runs/2026-12-21",
      "git -c core.hooksPath=/dev/null commit -m Add the run of 2026-12-21",
      "git rev-parse HEAD",
      `git -c core.hooksPath=/dev/null push ${URL} HEAD:refs/heads/runs/2026-12-21`,
      "git worktree remove --force /tmp/publish/tree",
      `gh pr list --repo ${REPO} --head runs/2026-12-21 --state all --json number,url,state,headRefOid --limit 10`,
      `gh pr create --repo ${REPO} --head runs/2026-12-21 --base main --title Run of 2026-12-21 --body ${w.calls.find((c) => c.args[1] === "create")!.args.at(-1)}`,
    ]);
    // The branch is made in a worktree of its own, so the checkout and the run folder on disk are untouched.
    expect(w.copies).toEqual([["/self/runs/2026-12-21", "/tmp/publish/tree/runs/2026-12-21"]]);
    expect(w.removed).toEqual(["/tmp/publish"]);
    expect(w.calls.find((c) => c.args.includes("commit"))!.cwd).toBe("/tmp/publish/tree");
    // Nothing names main as a target, and nothing forces.
    const push = w.text().filter((line) => line.includes(" push "));
    expect(push).toHaveLength(1);
    expect(push[0]).not.toMatch(/main|--force|\+/);
  });

  it("fetches the self repository's default branch and opens the pull request against it, whatever its name", async () => {
    const w = world([[/^gh pr create/, ok("https://github.com/AkashKumar7902/fresh-branch/pull/9\n")], [/^git status/, ok("A  runs/2026-12-21/ledger.jsonl\n")]]);
    await publishRun(w.exec, { ...REQUEST, baseBranch: "develop" }, w.files);
    const lines = w.text();
    expect(lines).toContain(`git fetch ${URL} refs/heads/develop`);
    expect(lines.some((line) => line.startsWith(`gh pr create --repo ${REPO} --head runs/2026-12-21 --base develop `))).toBe(true);
    expect(lines.some((line) => line.includes("main"))).toBe(false);
    const merged = world([[/^gh pr list/, ok(JSON.stringify([{ number: 3, url: "u", state: "MERGED" }]))]]);
    expect(await publishRun(merged.exec, { ...REQUEST, baseBranch: "develop" }, merged.files)).toEqual({ said: ["The run of 2026-12-21 is already on develop, so nothing was committed and no pull request was opened."], sha: null });
  });

  it("does nothing when an open pull request already holds the run", async () => {
    const head = "d".repeat(40);
    const w = world([[/^gh pr list/, ok(JSON.stringify([{ number: 3, url: "u", state: "CLOSED" }, { number: 7, url: "u", state: "OPEN", headRefOid: head }]))]]);
    // Nothing is pushed, so the picture is linked by the head of that pull request's branch.
    expect(await publishRun(w.exec, REQUEST, w.files)).toEqual({ said: ["Pull request 7 already holds the run of 2026-12-21 on AkashKumar7902/fresh-branch, so nothing was pushed or opened."], sha: head });
    expect(w.calls).toHaveLength(1);
  });

  it("reads the head of the branch from GitHub when the pull request list does not give it", async () => {
    const head = "e".repeat(40);
    const w = world([[/^gh pr list/, ok(JSON.stringify([{ number: 7, url: "u", state: "OPEN" }]))], [/^git ls-remote/, ok(`${head}\trefs/heads/runs/2026-12-21\n`)]]);
    expect((await publishRun(w.exec, REQUEST, w.files)).sha).toBe(head);
    const gone = world([[/^gh pr list/, ok(JSON.stringify([{ number: 7, url: "u", state: "OPEN" }]))]]);
    expect((await publishRun(gone.exec, REQUEST, gone.files)).sha).toBeNull();
  });

  it("5. pushes the branch again and opens a new pull request when the one found was closed and its branch deleted", async () => {
    const w = world([
      [/^gh pr list/, ok(JSON.stringify([{ number: 2, url: "u", state: "CLOSED" }]))],
      [/^git status/, ok("A  runs/2026-12-21/ledger.jsonl\n")],
      [/^gh pr create/, ok("https://github.com/AkashKumar7902/fresh-branch/pull/5\n")],
      [/^git rev-parse/, ok(`${PUSHED}\n`)],
    ]);
    const { said, sha } = await publishRun(w.exec, REQUEST, w.files);
    expect(sha).toBe(PUSHED);
    expect(said).toEqual([
      "Pull request 2 for the run of 2026-12-21 was closed, so the branch runs/2026-12-21 is pushed again and a new pull request opens.",
      "Committed the run folder runs/2026-12-21 and pushed the branch runs/2026-12-21 to AkashKumar7902/fresh-branch.",
      "Opened a pull request for runs/2026-12-21 on AkashKumar7902/fresh-branch: https://github.com/AkashKumar7902/fresh-branch/pull/5",
    ]);
    expect(said.join(" ")).not.toContain("already holds");
    expect(w.text().filter((line) => line.includes(" push "))).toHaveLength(1);
    expect(w.text().filter((line) => line.startsWith("gh pr create"))).toHaveLength(1);
  });

  it("5. does not count a merged pull request as holding the run either", async () => {
    // The run is on main already, so the worktree finds nothing to commit.
    const w = world([[/^gh pr list/, ok(JSON.stringify([{ number: 3, url: "u", state: "MERGED" }]))]]);
    expect(await publishRun(w.exec, REQUEST, w.files)).toEqual(NOTHING);
  });

  it("opens only the pull request when the branch is already on GitHub", async () => {
    const sha = "c".repeat(40);
    const w = world([[/^git ls-remote/, ok(`${sha}\trefs/heads/runs/2026-12-21\n`)], [/^gh pr create/, ok("https://example.test/pull/4\n")]]);
    const { said, sha: linked } = await publishRun(w.exec, REQUEST, w.files);
    // The branch was pushed earlier, so the picture is linked by its head.
    expect(linked).toBe(sha);
    expect(said[0]).toBe("The branch runs/2026-12-21 is already on AkashKumar7902/fresh-branch, so nothing was committed or pushed.");
    expect(said[1]).toContain("Opened a pull request for runs/2026-12-21");
    expect(w.text().some((line) => /^git (-c core.hooksPath=\/dev\/null )?(fetch|commit|push|worktree)/.test(line))).toBe(false);
  });

  it("does not take another branch for its own, and does not open a second pull request that appeared meanwhile", async () => {
    let lists = 0;
    const w = world([
      [/^git ls-remote/, ok(`${"c".repeat(40)}\trefs/heads/runs/2026-12-21-extra\n`)],
      [/^git status/, ok("A  x\n")],
      [/^gh pr list/, { get code() { return 0; }, get stdout() { lists += 1; return lists === 1 ? "[]" : JSON.stringify([{ number: 11, url: "u", state: "OPEN" }]); }, stderr: "" }],
    ]);
    const { said } = await publishRun(w.exec, REQUEST, w.files);
    expect(w.text().some((line) => line.includes(" push "))).toBe(true);
    expect(said.at(-1)).toBe("Pull request 11 already holds the run of 2026-12-21 on AkashKumar7902/fresh-branch, so none was opened.");
    expect(w.text().some((line) => line.startsWith("gh pr create"))).toBe(false);
  });

  it("commits and opens nothing when the run folder is already on main, and still removes its worktree", async () => {
    const w = world([[/^git status/, ok("")]]);
    expect(await publishRun(w.exec, REQUEST, w.files)).toEqual(NOTHING);
    expect(w.text().some((line) => /^(git commit|git push|gh pr create)/.test(line))).toBe(false);
    expect(w.text().at(-1)).toBe("git worktree remove --force /tmp/publish/tree");
    expect(w.removed).toEqual(["/tmp/publish"]);
  });

  it("stops at the step that failed, says which, and cleans up", async () => {
    const w = world([[/ push /, fail(128, "remote: Permission denied\nmore")], [/^git status/, ok("A  x\n")]]);
    await expect(publishRun(w.exec, REQUEST, w.files)).rejects.toThrow('The command "git push https://github.com/AkashKumar7902/fresh-branch.git" failed with code 128: remote: Permission denied');
    expect(w.text().some((line) => line.startsWith("gh pr create"))).toBe(false);
    expect(w.removed).toEqual(["/tmp/publish"]);
    const noLookup = world([[/^gh pr list/, fail(1, "")]]);
    await expect(publishRun(noLookup.exec, REQUEST, noLookup.files)).rejects.toThrow("failed with code 1");
  });
});

describe("the real files", () => {
  it("makes a folder, copies a run folder into it and removes it", () => {
    const base = nodePublishFiles.makeTempDir();
    const from = mkdtempSync(join(tmpdir(), "fresh-branch-from-"));
    try {
      mkdirSync(join(from, "prompts"), { recursive: true });
      writeFileSync(join(from, "prompts", "a.md"), "hello");
      nodePublishFiles.copyDir(from, join(base, "tree", "runs", "2026-12-21"));
      expect(readFileSync(join(base, "tree", "runs", "2026-12-21", "prompts", "a.md"), "utf8")).toBe("hello");
      nodePublishFiles.removeDir(base);
      expect(existsSync(base)).toBe(false);
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("stripUrlOf", () => {
  it("links to the PNG by the commit that holds it, so the link outlives the run branch", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(stripUrlOf(REPO, "2026-12-21", sha)).toBe(`https://raw.githubusercontent.com/${REPO}/${sha}/runs/2026-12-21/strip.png`);
  });
});
