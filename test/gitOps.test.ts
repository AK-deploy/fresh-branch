import { describe, expect, it } from "vitest";
import {
  gitOps,
  itemMarker,
  mergeOnce,
  openDraftPrOnce,
  pushOnce,
  type DraftPrRequest,
  type GitOps,
  type PrInfo,
  type ToolRunner,
} from "../src/gitOps.js";

const SHA = "2913d57e5e3c3304c41c316d4841dba613925408";
const OTHER = "0000000000000000000000000000000000000001";

interface Call {
  tool: "git" | "gh";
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
  const config = { repo: "fresh-branch/copy" };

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
    expect(await gitOps(sparse.run, config).findPrByHead("b")).toEqual({ number: 3, url: "", state: "OPEN", headSha: "", body: "" });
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
    expect(calls).toEqual([{ tool: "git", args: ["push", "origin", `${SHA}:refs/heads/port/6970`] }]);
    expect(calls[0]!.args.join(" ")).not.toMatch(/force|-f\b|\+/);
  });
});

/** An in-memory GitOps that counts what was done, for the look-before-act helpers. */
function fakeOps(state: { remote?: string | null; pr?: PrInfo | null; prState?: PrInfo["state"] }) {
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
    async mergeSquash(number, headSha) {
      done.push(`merge:${number}:${headSha}`);
    },
    async push(branch, sha) {
      done.push(`push:${branch}:${sha}`);
    },
  };
  return { ops, done };
}

describe("pushOnce", () => {
  it("pushes when the branch is missing or at another commit", async () => {
    const missing = fakeOps({ remote: null });
    expect(await pushOnce(missing.ops, "port/1", SHA)).toMatchObject({ pushed: true });
    expect(missing.done).toEqual([`push:port/1:${SHA}`]);
    const behind = fakeOps({ remote: OTHER });
    expect((await pushOnce(behind.ops, "port/1", SHA)).pushed).toBe(true);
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

  it("does nothing, even for a merged pull request with the marker", async () => {
    const { ops, done } = fakeOps({ pr: { number: 2, url: "u", state: "MERGED", headSha: SHA, body: itemMarker(6970) } });
    expect((await openDraftPrOnce(ops, 6970, request)).created).toBe(false);
    expect(done).toEqual([]);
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
