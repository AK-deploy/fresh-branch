import { describe, expect, it } from "vitest";
import { ParkItem } from "../src/failures.js";
import {
  bodyHash,
  gitArgs,
  gitOps,
  issueOps,
  itemMarker,
  postReportOnce,
  mergeOnce,
  openDraftPrOnce,
  pushOnce,
  readyOnce,
  remoteUrlOf,
  isOurCommit,
  type CommitInfo,
  type DraftPrRequest,
  type GitOps,
  type PrInfo,
  withoutHookOptions,
  withoutHooks,
  withoutHooksFor,
  type ToolRunner,
} from "../src/gitOps.js";
import { LONG, grows } from "./fast.js";

describe("bodyHash on long hostile text", () => {
  it("ignores trailing white space as before, and is quick on a long run of it that does not end the body", () => {
    expect(bodyHash("a\r\n\n  \t")).toBe(bodyHash("a"));
    expect(grows((n) => bodyHash(`${" ".repeat(n)}x`))).not.toBe(bodyHash("x"));
  });
});

const ROOTS = { root: "/Users/ann/fb", worktrees: "/Users/ann/fb-trees", home: "/Users/ann" };
const SHA = "2913d57e5e3c3304c41c316d4841dba613925408";
const OTHER = "0000000000000000000000000000000000000001";

interface Call {
  tool: "git" | "gh" | "pnpm";
  args: string[];
}

function fakeRunner(respond: (call: Call) => string) {
  const calls: Call[] = [];
  const run: ToolRunner = async (tool, args) => {
    const call = { tool, args };
    calls.push(call);
    return respond(call);
  };
  return { run, calls };
}

const prJson = (over: Record<string, unknown> = {}) => ({
  number: 2,
  url: "https://github.com/fresh-branch/copy/pull/2",
  state: "OPEN",
  headRefOid: SHA,
  body: `Port the fix.\n\n${itemMarker(6970)}\n`,
  ...over,
});

describe("itemMarker", () => {
  it("is a hidden comment naming the item", () => {
    expect(itemMarker(6970)).toBe("<!-- item:6970 -->");
  });
});

describe("gitOps over a command runner", () => {
  const config = { repo: "fresh-branch/copy", roots: ROOTS };

  it("lsRemoteBranch reads the sha of the exact branch", async () => {
    const { run, calls } = fakeRunner(() => `${SHA}\trefs/heads/port/6970\n`);
    expect(await gitOps(run, config).lsRemoteBranch("port/6970")).toBe(SHA);
    expect(calls).toEqual([{ tool: "git", args: ["ls-remote", "--heads", "origin", "refs/heads/port/6970"] }]);
  });

  it("lsRemoteBranch returns null when the branch is not there", async () => {
    const empty = fakeRunner(() => "");
    expect(await gitOps(empty.run, config).lsRemoteBranch("port/1")).toBeNull();
    const other = fakeRunner(() => `${SHA}\trefs/heads/port/10\n`);
    expect(await gitOps(other.run, config).lsRemoteBranch("port/1")).toBeNull();
  });

  it("gives the remote URL of a repository, and reads and pushes to that URL instead of origin", async () => {
    const url = remoteUrlOf("me/empty");
    expect(url).toBe("https://github.com/me/empty.git");
    const { run, calls } = fakeRunner(() => `${SHA}\trefs/heads/port/6970\n`);
    const ops = gitOps(run, { repo: "me/empty", remote: url, roots: ROOTS });
    expect(await ops.lsRemoteBranch("port/6970")).toBe(SHA);
    await ops.push("port/6970", SHA);
    await ops.fetchBranch("port/6970");
    expect(calls.map((c) => c.args)).toEqual([
      ["ls-remote", "--heads", url, "refs/heads/port/6970"],
      ["-c", "core.hooksPath=/dev/null", "push", url, `${SHA}:refs/heads/port/6970`],
      ["fetch", url, "refs/heads/port/6970"],
    ]);
    expect(calls.some((c) => c.args.includes("origin"))).toBe(false);
  });
  it("lsRemoteBranch uses the configured remote", async () => {
    const { run, calls } = fakeRunner(() => "");
    await gitOps(run, { ...config, remote: "copy" }).lsRemoteBranch("port/1");
    expect(calls[0]!.args).toContain("copy");
  });

  it("findPrByHead returns the newest pull request or null", async () => {
    const { run, calls } = fakeRunner(() => JSON.stringify([prJson({ number: 2 }), prJson({ number: 5, state: "CLOSED" })]));
    const found = await gitOps(run, config).findPrByHead("port/6970");
    expect(found).toMatchObject({ number: 5, state: "CLOSED", headSha: SHA });
    expect(calls[0]!.tool).toBe("gh");
    expect(calls[0]!.args).toEqual(expect.arrayContaining(["pr", "list", "--head", "port/6970", "--state", "all"]));
    const none = fakeRunner(() => "[]");
    expect(await gitOps(none.run, config).findPrByHead("port/1")).toBeNull();
  });

  it("findPrByHead fills in a missing body and url, and rejects an odd state", async () => {
    const sparse = fakeRunner(() => JSON.stringify([{ number: 3, state: "OPEN" }]));
    expect(await gitOps(sparse.run, config).findPrByHead("b")).toEqual({ number: 3, url: "", state: "OPEN", headSha: "", body: "", isDraft: false });
    const odd = fakeRunner(() => JSON.stringify([prJson({ state: "DRAFT" })]));
    await expect(gitOps(odd.run, config).findPrByHead("b")).rejects.toThrow(/not open, closed or merged/);
    const noNumber = fakeRunner(() => JSON.stringify([null]));
    await expect(gitOps(noNumber.run, config).findPrByHead("b")).rejects.toThrow(/without a number/);
  });

  it("createDraftPr opens a draft and reads it back", async () => {
    const { run, calls } = fakeRunner((call) =>
      call.args[1] === "create" ? "https://github.com/fresh-branch/copy/pull/7\n" : JSON.stringify(prJson({ number: 7 })),
    );
    const created = await gitOps(run, config).createDraftPr({ head: "port/6970", base: "main", title: "Port", body: "Body" });
    expect(created.number).toBe(7);
    const create = calls[0]!.args;
    expect(create).toEqual(expect.arrayContaining(["--draft", "--head", "port/6970", "--base", "main", "--title", "Port", "--body", "Body"]));
    expect(calls[1]!.args.slice(0, 3)).toEqual(["pr", "view", "7"]);
  });

  it("createDraftPr writes the folders of this machine as words in the title and the body", async () => {
    const { run, calls } = fakeRunner((call) =>
      call.args[1] === "create" ? "https://github.com/fresh-branch/copy/pull/7\n" : JSON.stringify(prJson({ number: 7 })),
    );
    await gitOps(run, config).createDraftPr({ head: "h", base: "main", title: "Port in /Users/ann/fb", body: "see /Users/ann/fb-trees/pr-1/x" });
    expect(calls[0]!.args).toEqual(expect.arrayContaining(["--title", "Port in <root>", "--body", "see <worktrees>/pr-1/x"]));
  });

  it("createDraftPr writes a folder after a JSON escape as a word too", async () => {
    const { run, calls } = fakeRunner((call) =>
      call.args[1] === "create" ? "https://github.com/fresh-branch/copy/pull/7\n" : JSON.stringify(prJson({ number: 7 })),
    );
    await gitOps(run, config).createDraftPr({ head: "h", base: "main", title: "t", body: "at x\\n/Users/ann/fb-trees/pr-1\\n/Users/ann/.cache" });
    expect(calls[0]!.args).toContain("at x\\n<worktrees>/pr-1\\n~/.cache");
  });

  it("createDraftPr fails when gh does not print a pull request address", async () => {
    const { run } = fakeRunner(() => "done");
    await expect(gitOps(run, config).createDraftPr({ head: "h", base: "main", title: "t", body: "b" })).rejects.toThrow(/did not say/);
  });

  it("prState reads the state", async () => {
    const { run } = fakeRunner(() => JSON.stringify({ state: "MERGED" }));
    expect(await gitOps(run, config).prState(2)).toBe("MERGED");
  });

  it("mergeSquash squashes, pins the head and never asks for admin", async () => {
    const { run, calls } = fakeRunner(() => "");
    await gitOps(run, config).mergeSquash(2, SHA);
    expect(calls[0]!.args).toEqual(["pr", "merge", "2", "--repo", "fresh-branch/copy", "--squash", "--match-head-commit", SHA]);
    expect(calls[0]!.args).not.toContain("--admin");
  });

  it("push sends one commit to one branch and never forces", async () => {
    const { run, calls } = fakeRunner(() => "");
    await gitOps(run, config).push("port/6970", SHA);
    expect(calls).toEqual([{ tool: "git", args: ["-c", "core.hooksPath=/dev/null", "push", "origin", `${SHA}:refs/heads/port/6970`] }]);
    expect(calls[0]!.args.join(" ")).not.toMatch(/force|-f\b|\+/);
  });

  it("fetches one branch, tells ancestry from a count and lists the commits between two heads", async () => {
    const { run, calls } = fakeRunner((call) => {
      if (call.args[0] === "rev-list") return call.args[2] === SHA ? "0\n" : "2\n";
      if (call.args[0] === "log") return `${OTHER}\x1fForeign fix\n\x1e\n${SHA}\x1fPort 1\n\nFresh-Branch-Leg: 1-abc-port\n\x1e\n`;
      return "";
    });
    const ops = gitOps(run, config);
    await ops.fetchBranch("port/1");
    expect(calls[0]).toEqual({ tool: "git", args: ["fetch", "origin", "refs/heads/port/1"] });
    expect(await ops.isAncestor(SHA, OTHER)).toBe(true);
    expect(await ops.isAncestor(OTHER, SHA)).toBe(false);
    expect(calls[1]!.args).toEqual(["rev-list", "--count", SHA, `^${OTHER}`]);
    const commits = await ops.commitsBetween(SHA, OTHER);
    expect(calls.at(-1)!.args.slice(-2)).toEqual([OTHER, `^${SHA}`]);
    expect(commits.map((c) => c.sha)).toEqual([OTHER, SHA]);
    expect(commits.map((c) => isOurCommit(c.message))).toEqual([false, true]);
  });
});

/** An in-memory GitOps that counts what was done, for the look-before-act helpers. */
function fakeOps(state: {
  remote?: string | null;
  pr?: PrInfo | null;
  prState?: PrInfo["state"];
  /** Pairs written `ancestor>tip`. */
  ancestry?: string[];
  /** What commitsBetween answers. */
  between?: CommitInfo[];
  draft?: boolean;
}) {
  const done: string[] = [];
  const ops: GitOps = {
    async lsRemoteBranch() {
      return state.remote ?? null;
    },
    async findPrByHead() {
      return state.pr ?? null;
    },
    async createDraftPr(request: DraftPrRequest) {
      done.push(`create:${request.body}`);
      return { number: 9, url: "u", state: "OPEN", headSha: SHA, body: request.body };
    },
    async prState() {
      return state.prState ?? "OPEN";
    },
    async viewPr(number) {
      return { number, url: "", state: state.prState ?? "OPEN", headSha: SHA, body: "", isDraft: state.draft ?? false };
    },
    async markReady(number) {
      done.push(`ready:${number}`);
    },
    async mergeSquash(number, headSha) {
      done.push(`merge:${number}:${headSha}`);
    },
    async push(branch, sha) {
      done.push(`push:${branch}:${sha}`);
    },
    async fetchBranch(branch) {
      done.push(`fetch:${branch}`);
    },
    async isAncestor(ancestor, tip) {
      return ancestor === tip || (state.ancestry ?? []).includes(`${ancestor}>${tip}`);
    },
    async commitsBetween() {
      return state.between ?? [];
    },
  };
  return { ops, done };
}

describe("pushOnce", () => {
  const ours: CommitInfo = { sha: OTHER, message: "Port 1\n\nFresh-Branch-Leg: 1-abc-port" };
  const foreign: CommitInfo = { sha: OTHER, message: "A fix by hand" };

  it("pushes when the branch is missing, or fast-forward when the remote is behind our commit", async () => {
    const missing = fakeOps({ remote: null });
    expect(await pushOnce(missing.ops, "port/1", SHA)).toMatchObject({ pushed: true });
    expect(missing.done).toEqual([`push:port/1:${SHA}`]);
    const behind = fakeOps({ remote: OTHER, ancestry: [`${OTHER}>${SHA}`] });
    expect((await pushOnce(behind.ops, "port/1", SHA)).pushed).toBe(true);
    expect(behind.done).toEqual(["fetch:port/1", `push:port/1:${SHA}`]);
  });

  it("parks the item when the remote has a commit that is not ours, and never forces", async () => {
    const other = fakeOps({ remote: OTHER, between: [foreign] });
    const error = await pushOnce(other.ops, "port/1", SHA).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ParkItem);
    expect((error as Error).message).toBe("Someone else pushed to port/1.");
    expect(other.done).toEqual(["fetch:port/1"]);
  });

  it("does nothing when the remote already holds our commit, and refuses a remote that went another way", async () => {
    const ahead = fakeOps({ remote: OTHER, between: [ours], ancestry: [`${SHA}>${OTHER}`] });
    expect(await pushOnce(ahead.ops, "port/1", SHA)).toMatchObject({ pushed: false });
    expect(ahead.done).toEqual(["fetch:port/1"]);
    const split = fakeOps({ remote: OTHER, between: [ours] });
    await expect(pushOnce(split.ops, "port/1", SHA)).rejects.toThrow(/nothing was forced/);
    expect(split.done).toEqual(["fetch:port/1"]);
  });

  it("does nothing when the branch is already at the same commit", async () => {
    const same = fakeOps({ remote: SHA });
    const result = await pushOnce(same.ops, "port/1", SHA);
    expect(result.pushed).toBe(false);
    expect(result.sentence).toMatch(/already on the copy/);
    expect(same.done).toEqual([]);
  });
});

describe("openDraftPrOnce", () => {
  const request: DraftPrRequest = { head: "port/6970", base: "main", title: "Port the sankey fix", body: "Port the fix." };

  it("opens the draft with the hidden marker added", async () => {
    const { ops, done } = fakeOps({ pr: null });
    const result = await openDraftPrOnce(ops, 6970, request);
    expect(result.created).toBe(true);
    expect(done).toHaveLength(1);
    expect(done[0]).toContain("<!-- item:6970 -->");
  });

  it("does not add the marker twice", async () => {
    const { ops, done } = fakeOps({ pr: null });
    await openDraftPrOnce(ops, 6970, { ...request, body: `Text\n${itemMarker(6970)}` });
    expect(done[0]!.split("<!-- item:6970 -->")).toHaveLength(2);
  });

  it("does nothing when a pull request with the marker already exists", async () => {
    const { ops, done } = fakeOps({ pr: { number: 2, url: "u", state: "OPEN", headSha: SHA, body: `x ${itemMarker(6970)}` } });
    const result = await openDraftPrOnce(ops, 6970, request);
    expect(result).toMatchObject({ created: false });
    expect(result.pr.number).toBe(2);
    expect(done).toEqual([]);
  });

  it("never reuses a merged or closed pull request: a new draft is opened and the old one is named", async () => {
    for (const state of ["MERGED", "CLOSED"] as const) {
      const { ops, done } = fakeOps({ pr: { number: 2, url: "u", state, headSha: SHA, body: itemMarker(6970) } });
      const result = await openDraftPrOnce(ops, 6970, request);
      expect(result.created).toBe(true);
      expect(result.closed?.number).toBe(2);
      expect(result.sentence).toContain(`pull request 2 was ${state === "MERGED" ? "merged" : "closed"}, so it was not reused.`);
      expect(done).toHaveLength(1);
    }
  });

  it("opens a new draft next to a closed pull request that does not carry the marker", async () => {
    const { ops, done } = fakeOps({ pr: { number: 4, url: "u", state: "CLOSED", headSha: SHA, body: "someone else" } });
    expect((await openDraftPrOnce(ops, 6970, request)).created).toBe(true);
    expect(done).toHaveLength(1);
  });

  it("refuses to open a second pull request next to one without the marker", async () => {
    const { ops, done } = fakeOps({ pr: { number: 4, url: "u", state: "OPEN", headSha: SHA, body: "someone else" } });
    await expect(openDraftPrOnce(ops, 6970, request)).rejects.toThrow(/does not carry the marker for item 6970/);
    expect(done).toEqual([]);
  });

  it("refuses text that would notify someone upstream", async () => {
    const { ops, done } = fakeOps({ pr: null });
    await expect(openDraftPrOnce(ops, 6970, { ...request, body: "Fixes #8514 thanks @someone" })).rejects.toThrow(/notify someone upstream/);
    await expect(openDraftPrOnce(ops, 6970, { ...request, title: "Port #12" })).rejects.toThrow(/#12/);
    expect(done).toEqual([]);
  });
});

describe("readyOnce (point 1)", () => {
  it("marks a draft ready, and leaves a pull request that is not a draft alone", async () => {
    const draft = fakeOps({ draft: true });
    expect(await readyOnce(draft.ops, 2)).toMatchObject({ changed: true, sentence: "Marked pull request 2 ready for review." });
    expect(draft.done).toEqual(["ready:2"]);
    const open = fakeOps({});
    expect((await readyOnce(open.ops, 2)).changed).toBe(false);
    expect(open.done).toEqual([]);
  });

  it("looks with gh pr view and acts with gh pr ready on the copy", async () => {
    const { run, calls } = fakeRunner(() => JSON.stringify(prJson({ isDraft: true })));
    const ops = gitOps(run, { repo: "fresh-branch/copy", roots: ROOTS });
    expect((await ops.viewPr(2)).isDraft).toBe(true);
    expect(calls[0]!.args).toContain("number,url,state,headRefOid,body,isDraft,mergeCommit");
    await ops.markReady(2);
    expect(calls[1]).toEqual({ tool: "gh", args: ["pr", "ready", "2", "--repo", "fresh-branch/copy"] });
  });

  it("reads the merge commit of a merged pull request, and none before the merge", async () => {
    const merged = gitOps(fakeRunner(() => JSON.stringify(prJson({ state: "MERGED", mergeCommit: { oid: "abc1234def" } }))).run, { repo: "fresh-branch/copy", roots: ROOTS });
    expect((await merged.viewPr(2)).mergeCommit).toBe("abc1234def");
    const open = gitOps(fakeRunner(() => JSON.stringify(prJson({ mergeCommit: null }))).run, { repo: "fresh-branch/copy", roots: ROOTS });
    expect(await open.viewPr(2)).not.toHaveProperty("mergeCommit");
  });
});

describe("mergeOnce", () => {
  it("merges an open pull request at the given head", async () => {
    const { ops, done } = fakeOps({ prState: "OPEN" });
    expect(await mergeOnce(ops, 2, SHA)).toMatchObject({ outcome: "merged" });
    expect(done).toEqual([`merge:2:${SHA}`]);
  });

  it("does nothing when the pull request is already merged", async () => {
    const { ops, done } = fakeOps({ prState: "MERGED" });
    expect(await mergeOnce(ops, 2, SHA)).toMatchObject({ outcome: "already_merged" });
    expect(done).toEqual([]);
  });

  it("refuses a pull request closed without a merge", async () => {
    const { ops, done } = fakeOps({ prState: "CLOSED" });
    await expect(mergeOnce(ops, 2, SHA)).rejects.toThrow(/closed without a merge/);
    expect(done).toEqual([]);
  });
});

describe("posting the report", () => {
  const config = { repo: "fresh-branch/copy" };
  /** An issue that keeps the body it is given, behind the real gh calls. */
  function issue(body: string) {
    const state = { body, edits: 0 };
    const { run, calls } = fakeRunner((call) => {
      if (call.args[1] === "view") return JSON.stringify({ body: state.body });
      state.body = call.args[call.args.indexOf("--body") + 1]!;
      state.edits += 1;
      return "";
    });
    return { state, calls, ops: issueOps(run, config) };
  }

  it("hashes a body without its line ends or trailing blank lines", () => {
    expect(bodyHash("a\r\nb\n\n")).toBe(bodyHash("a\nb"));
    expect(bodyHash("a\nb")).not.toBe(bodyHash("a\nc"));
    expect(bodyHash("")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reads and replaces the body of the issue through gh", async () => {
    const { ops, calls, state } = issue("old");
    expect(await ops.readBody(1)).toBe("old");
    await ops.replaceBody(1, "new");
    expect(state.body).toBe("new");
    expect(calls.map((c) => c.args.slice(0, 5))).toEqual([["issue", "view", "1", "--repo", "fresh-branch/copy"], ["issue", "edit", "1", "--repo", "fresh-branch/copy"]]);
  });

  it("reads an issue with no body as empty", async () => {
    const { run } = fakeRunner(() => "{}");
    expect(await issueOps(run, config).readBody(1)).toBe("");
  });

  it("replaces the body, looking first, and writes nothing when the body already is the report", async () => {
    const { ops, state } = issue("An earlier report, and a merged line added to it");
    const first = await postReportOnce(ops, 1, "The report\n");
    expect(first).toMatchObject({ posted: true, sentence: "Replaced the body of issue 1 with the report." });
    expect(first.hash).toBe(bodyHash("The report"));
    expect(state.body).toBe("The report\n");
    const second = await postReportOnce(ops, 1, "The report\n");
    expect(second).toMatchObject({ posted: false, hash: first.hash, sentence: "The report is already the body of issue 1, so nothing was written." });
    expect(state.edits).toBe(1);
    // GitHub may hand the same text back with Windows line ends; that is still the same report.
    state.body = "The report\r\n";
    expect((await postReportOnce(ops, 1, "The report\n")).posted).toBe(false);
    expect(state.edits).toBe(1);
  });
});

describe("the developer hooks of the copy", () => {
  const OFF = ["-c", "core.hooksPath=/dev/null"];

  it("puts the hook switch in front of every git command that can fire a hook", () => {
    for (const args of [
      ["commit", "-m", "x"],
      ["push", "origin", "a:b"],
      ["merge", "--no-commit", "origin/main"],
      ["rebase", "main"],
      ["checkout", "--force", "-B", "b", "c"],
      ["worktree", "add", "--detach", "/d", "c"],
      ["-C", "/d", "commit", "--allow-empty", "-m", "x"],
    ]) {
      expect(gitArgs(args)).toEqual([...OFF, ...args]);
    }
  });

  it("leaves commands that fire no hook, and commands that already have the switch, as they were", () => {
    for (const args of [["ls-remote", "--heads", "origin"], ["worktree", "list", "--porcelain"], ["-C", "/d", "rev-parse", "HEAD"], ["--version"], []]) {
      expect(gitArgs(args)).toEqual(args);
    }
    const once = gitArgs(["push", "origin", "a:b"]);
    expect(gitArgs(once)).toEqual(once);
    expect(withoutHookOptions(once)).toEqual(["push", "origin", "a:b"]);
    expect(withoutHookOptions(["status"])).toEqual(["status"]);
  });

  it("wraps a tools runner so git commands skip hooks and gh and pnpm are untouched", async () => {
    const { run, calls } = fakeRunner(() => "");
    const wrapped = withoutHooks(run);
    await wrapped("git", ["commit", "-m", "x"]);
    await wrapped("git", ["status"]);
    await wrapped("gh", ["pr", "merge", "1"]);
    await wrapped("pnpm", ["checkout"]);
    expect(calls.map((c) => c.args)).toEqual([[...OFF, "commit", "-m", "x"], ["status"], ["pr", "merge", "1"], ["checkout"]]);
  });

  it("wraps a program-and-arguments runner the same way and passes the rest through", async () => {
    const seen: [string, string[], string][] = [];
    const wrapped = withoutHooksFor(async (file: string, args: string[], cwd: string) => void seen.push([file, args, cwd]));
    await wrapped("git", ["push", "u", "HEAD:r"], "/tree");
    await wrapped("gh", ["push"], "/tree");
    expect(seen).toEqual([["git", [...OFF, "push", "u", "HEAD:r"], "/tree"], ["gh", ["push"], "/tree"]]);
  });

  it("gives every push the hook switch, however the push is asked for", async () => {
    const { run, calls } = fakeRunner(() => "");
    await pushOnce(gitOps(run, { repo: "fresh-branch/copy", roots: ROOTS }), "port/1", SHA);
    const pushes = calls.filter((c) => c.args.includes("push"));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.args.slice(0, 2)).toEqual(OFF);
  });
});
