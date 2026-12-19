import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ghIssueHistory, ghReader, parseRepo, readDefaultBranch } from "../src/github.js";
import { itemId, queueRule } from "../src/intake.js";

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

interface Call {
  args: string[];
}

function fakeRunner(respond: (args: string[]) => string) {
  const calls: Call[] = [];
  const run = async (args: string[]) => {
    calls.push({ args });
    return respond(args);
  };
  return { run, calls };
}

function queryOf(args: string[]): string {
  return args.find((arg) => arg.startsWith("query=")) ?? "";
}

describe("ghIssueHistory", () => {
  it("reads the edits of the issue as GitHub recorded them, newest first", async () => {
    const { run, calls } = fakeRunner(() => fixture("github-issue-edits.json"));
    const edits = await ghIssueHistory(run).issueEdits("fresh-branch/copy", 1);
    expect(edits.map((e) => [e.login, e.editedAt])).toEqual([
      ["fresh-branch", "2026-12-20T02:42:00Z"],
      ["helper-bob", "2026-12-20T02:30:00Z"],
      ["fresh-branch", "2026-12-20T02:20:00Z"],
      ["fresh-branch", "2026-12-20T01:55:00Z"],
      ["fresh-branch", "2026-12-20T00:30:00Z"],
    ]);
    expect(edits[1]!.body).toContain("- [x] Merge 7311 (#3).");
    expect(edits[1]!.body).toContain("# Report, 20 Dec");
    expect(calls).toHaveLength(1);
    expect(queryOf(calls[0]!.args)).toContain("userContentEdits");
    expect(queryOf(calls[0]!.args)).toContain("editor { login }");
    expect(calls[0]!.args).toEqual(expect.arrayContaining(["owner=fresh-branch", "name=copy", "number=1"]));
  });

  it("reads GitHub's real answer: each node holds the whole body at that revision, newest first", async () => {
    const { run } = fakeRunner(() => fixture("user-content-edits.real.json"));
    const edits = await ghIssueHistory(run).issueEdits("AkashKumar7902/fresh-branch-lab", 1);
    expect(edits.map((e) => e.editedAt)).toEqual(["2026-12-18T12:27:41Z", "2026-12-18T12:27:38Z", "2026-12-18T12:21:56Z"]);
    expect(edits[0]!.body).toBe("Report\n\n- [x] Merge 1. <!-- fb:test:merge:1 -->\n- [ ] Merge 2. <!-- fb:test:merge:2 -->");
    expect(edits[2]!.body).toBe("The first run writes here.");
  });

  it("follows the pages, and keeps an edit whose editor GitHub no longer names", async () => {
    const page = (cursor: string | null, login: string | null, next: boolean) =>
      JSON.stringify({ data: { repository: { issue: { userContentEdits: { nodes: [{ editor: login ? { login } : null, editedAt: "2026-12-20T01:00:00Z", diff: null }], pageInfo: { hasNextPage: next, endCursor: cursor } } } } } });
    const { run, calls } = fakeRunner((args) => (args.includes("after=c1") ? page(null, null, false) : page("c1", "fresh-branch", true)));
    const edits = await ghIssueHistory(run).issueEdits("fresh-branch/copy", 1);
    expect(edits).toEqual([
      { login: "fresh-branch", editedAt: "2026-12-20T01:00:00Z", body: "" },
      { login: null, editedAt: "2026-12-20T01:00:00Z", body: "" },
    ]);
    expect(calls).toHaveLength(2);
  });

  it("says so when the issue is not there, or GitHub answers with an error", async () => {
    const none = fakeRunner(() => JSON.stringify({ data: { repository: { issue: null } } }));
    await expect(ghIssueHistory(none.run).issueEdits("a/b", 9)).rejects.toThrow("Issue 9 was not found in a/b.");
    const bad = fakeRunner(() => JSON.stringify({ errors: [{ message: "Bad credentials" }] }));
    await expect(ghIssueHistory(bad.run).issueEdits("a/b", 9)).rejects.toThrow("Bad credentials");
  });

  it("reads the owner from the repository", async () => {
    const { run, calls } = fakeRunner(() => fixture("github-repo.json"));
    expect(await ghIssueHistory(run).repoOwner("fresh-branch/copy")).toBe("fresh-branch");
    expect(calls[0]!.args).toEqual(["api", "repos/fresh-branch/copy"]);
    await expect(ghIssueHistory(fakeRunner(() => "{}").run).repoOwner("a/b")).rejects.toThrow("GitHub did not name the owner of a/b.");
  });
});

describe("readDefaultBranch", () => {
  const answering = (text: string) => {
    const calls: string[][] = [];
    return { calls, run: async (args: string[]) => (calls.push(args), text) };
  };

  it("reads the branch with gh repo view --json defaultBranchRef, whatever its name", async () => {
    const develop = answering(JSON.stringify({ defaultBranchRef: { name: "develop" } }));
    expect(await readDefaultBranch(develop.run, "AkashKumar7902/fresh-branch-mermaid-copy")).toBe("develop");
    expect(develop.calls).toEqual([["repo", "view", "AkashKumar7902/fresh-branch-mermaid-copy", "--json", "defaultBranchRef"]]);
    expect(await readDefaultBranch(answering(JSON.stringify({ defaultBranchRef: { name: "main" } })).run, "a/b")).toBe("main");
  });

  it("has no default name: an answer with no branch names the repository in its error", async () => {
    for (const text of ["{}", JSON.stringify({ defaultBranchRef: null }), JSON.stringify({ defaultBranchRef: { name: "" } }), JSON.stringify({ defaultBranchRef: { name: 3 } }), "null", "not json", ""]) {
      await expect(readDefaultBranch(answering(text).run, "a/b")).rejects.toThrow("GitHub did not name the default branch of a/b.");
    }
    await expect(readDefaultBranch(answering("{}").run, "nope")).rejects.toThrow("is not written as owner/name");
  });
});

describe("parseRepo", () => {
  it("splits owner and name", () => {
    expect(parseRepo("mermaid-js/mermaid")).toEqual({ owner: "mermaid-js", name: "mermaid" });
  });

  it.each(["mermaid", "a/b/c", "", "/x", "x/"])("rejects %j", (text) => {
    expect(() => parseRepo(text)).toThrow(/owner\/name/);
  });
});

describe("ghReader.getPull", () => {
  it("maps a GitHub pull response to a plain record", async () => {
    const { run, calls } = fakeRunner(() => fixture("github-pull.json"));
    const record = await ghReader(run).getPull("mermaid-js/mermaid", 6970);
    expect(record).toEqual({
      number: 6970,
      title: "fix(sankey): prevent link thickness changes with showValues",
      author: "faeezshaikh",
      authorType: "User",
      isDraft: false,
      createdAt: "2025-09-21T08:30:00Z",
      mergeable: "CONFLICTING",
      additions: 40,
      deletions: 12,
      files: [
        "packages/mermaid/src/diagrams/sankey/sankeyRenderer.ts",
        "packages/mermaid/src/diagrams/sankey/sankey.spec.ts",
      ],
      linkedIssues: [
        { number: 6632, state: "OPEN", labels: ["Status: Approved", "Type: Bug / Error"] },
        {
          number: 6001,
          state: "CLOSED",
          labels: [],
          closedByLogin: "mermaid-sweep",
          sweepComment: "No longer reproduces on Mermaid v13 (checked on commit edc081520c).",
        },
      ],
      isMaintainer: false,
      state: "OPEN",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(calls[0]!.args).toContain("owner=mermaid-js");
    expect(calls[0]!.args).toContain("name=mermaid");
    expect(calls[0]!.args).toContain("number=6970");
  });

  it("produces a record the queue rule accepts", async () => {
    const { run } = fakeRunner(() => fixture("github-pull.json"));
    const record = await ghReader(run).getPull("mermaid-js/mermaid", 6970);
    const opts = { pinDate: "2025-12-04T00:00:00Z", sweepLogins: ["mermaid-sweep"] };
    expect(queueRule(record, opts)).toBe(true);
    expect(itemId(record, "08e038d")).toBe("pr:6970@08e038d");
  });

  it("fails clearly when the pull request is missing", async () => {
    const { run } = fakeRunner(() => JSON.stringify({ data: { repository: { pullRequest: null } } }));
    await expect(ghReader(run).getPull("a/b", 1)).rejects.toThrow("Pull request 1 was not found in a/b.");
  });

  it("fails clearly on a bad repository name before running anything", async () => {
    const { run, calls } = fakeRunner(() => "{}");
    await expect(ghReader(run).getPull("nonsense", 1)).rejects.toThrow(/owner\/name/);
    expect(calls).toHaveLength(0);
  });

  it("reports GitHub errors, and an answer with no data", async () => {
    const errors = fakeRunner(() => JSON.stringify({ errors: [{ message: "Bad credentials" }, {}] }));
    await expect(ghReader(errors.run).getPull("a/b", 1)).rejects.toThrow("Bad credentials; unknown");
    const empty = fakeRunner(() => "{}");
    await expect(ghReader(empty.run).getPull("a/b", 1)).rejects.toThrow("without any data");
  });
});

describe("ghReader.getIssue", () => {
  it("maps a closed issue with the sweep's comment", async () => {
    const { run, calls } = fakeRunner(() => fixture("github-issue-closed.json"));
    const issue = await ghReader(run).getIssue("mermaid-js/mermaid", 6001);
    expect(issue).toEqual({
      number: 6001,
      state: "CLOSED",
      labels: ["Type: Bug / Error"],
      closedByLogin: "mermaid-sweep",
      sweepComment: "No longer reproduces on Mermaid v13 (checked on commit edc081520c).",
    });
    expect(calls[0]!.args).toContain("number=6001");
  });

  it("maps an open issue without closing details, even if it was closed once", async () => {
    const body = JSON.parse(fixture("github-issue-closed.json"));
    body.data.repository.issue.state = "OPEN";
    const { run } = fakeRunner(() => JSON.stringify(body));
    expect(await ghReader(run).getIssue("a/b", 6001)).toEqual({
      number: 6001,
      state: "OPEN",
      labels: ["Type: Bug / Error"],
    });
  });

  it("keeps a closed issue with no known closer, or with no comment from the closer", async () => {
    const body = JSON.parse(fixture("github-issue-closed.json"));
    body.data.repository.issue.closedEvents = { nodes: [{ actor: null }] };
    const noCloser = fakeRunner(() => JSON.stringify(body));
    expect(await ghReader(noCloser.run).getIssue("a/b", 6001)).toEqual({
      number: 6001,
      state: "CLOSED",
      labels: ["Type: Bug / Error"],
    });
    body.data.repository.issue.closedEvents = { nodes: [{ actor: { login: "maintainer" } }] };
    const noComment = fakeRunner(() => JSON.stringify(body));
    expect(await ghReader(noComment.run).getIssue("a/b", 6001)).toEqual({
      number: 6001,
      state: "CLOSED",
      labels: ["Type: Bug / Error"],
      closedByLogin: "maintainer",
    });
  });

  it("copes with missing connections", async () => {
    const { run } = fakeRunner(() => JSON.stringify({ data: { repository: { issue: { number: 9, state: "CLOSED" } } } }));
    expect(await ghReader(run).getIssue("a/b", 9)).toEqual({ number: 9, state: "CLOSED", labels: [] });
  });

  it("fails clearly when the issue is missing", async () => {
    const { run } = fakeRunner(() => JSON.stringify({ data: { repository: { issue: null } } }));
    await expect(ghReader(run).getIssue("a/b", 4)).rejects.toThrow("Issue 4 was not found in a/b.");
  });
});

describe("ghReader.listOpenPulls", () => {
  function listRunner() {
    return fakeRunner((args) => {
      if (args.includes("after=files-cursor-1")) return fixture("github-files-page2.json");
      if (args.includes("after=pulls-cursor-1")) return fixture("github-pulls-page2.json");
      return fixture("github-pulls-page1.json");
    });
  }

  it("follows both page cursors and maps every pull request", async () => {
    const { run, calls } = listRunner();
    const pulls = await ghReader(run).listOpenPulls("mermaid-js/mermaid");
    expect(pulls.map((p) => p.number)).toEqual([7001, 7002, 7003]);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.args.some((arg) => arg.startsWith("after="))).toBe(false);
  });

  it("maps bots, maintainers, unknown merge states and deleted authors", async () => {
    const pulls = await ghReader(listRunner().run).listOpenPulls("mermaid-js/mermaid");
    expect(pulls[0]).toMatchObject({
      author: "dependabot",
      authorType: "Bot",
      isDraft: true,
      isMaintainer: true,
      mergeable: "UNKNOWN",
      files: ["package.json"],
      linkedIssues: [],
    });
    expect(pulls[1]).toMatchObject({
      author: "ghost",
      authorType: "User",
      isMaintainer: false,
      mergeable: "UNKNOWN",
      linkedIssues: [],
      files: ["src/a.ts", "src/b.ts", "test/b.test.ts"],
    });
    expect(pulls[2]).toMatchObject({ isMaintainer: true, mergeable: "MERGEABLE", files: [] });
  });

  it("returns an empty list for a repository with no open pull requests", async () => {
    const body = { data: { repository: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false } } } } };
    const { run } = fakeRunner(() => JSON.stringify(body));
    expect(await ghReader(run).listOpenPulls("a/b")).toEqual([]);
  });
});

describe("read-only guarantee", () => {
  it("only ever calls gh api graphql with a query, never a mutation or another method", async () => {
    const { run, calls } = fakeRunner((args) => {
      if (args.includes("after=files-cursor-1")) return fixture("github-files-page2.json");
      if (args.includes("after=pulls-cursor-1")) return fixture("github-pulls-page2.json");
      if (queryOf(args).includes("pullRequests(")) return fixture("github-pulls-page1.json");
      if (queryOf(args).includes("issue(number")) return fixture("github-issue-closed.json");
      return fixture("github-pull.json");
    });
    const reader = ghReader(run);
    await reader.listOpenPulls("a/b");
    await reader.getPull("a/b", 6970);
    await reader.getIssue("a/b", 6001);
    expect(calls.length).toBeGreaterThan(3);
    for (const { args } of calls) {
      expect(args.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
      expect(queryOf(args).startsWith("query=query")).toBe(true);
      expect(queryOf(args)).not.toMatch(/mutation/i);
      expect(args).not.toContain("-X");
      expect(args).not.toContain("--method");
    }
  });
});
