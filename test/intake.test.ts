import { describe, expect, it } from "vitest";
import { isTestFile, itemId, orderQueue, queueRule, refusal, type PullRecord } from "../src/intake.js";

const opts = { pinDate: "2025-12-04T00:00:00Z", sweepLogins: ["mermaid-sweep"] };

function pr(overrides: Partial<PullRecord> = {}): PullRecord {
  return {
    number: 100,
    title: "fix: something",
    author: "outsider",
    authorType: "User",
    isDraft: false,
    createdAt: "2025-09-21T08:30:00Z",
    mergeable: "CONFLICTING",
    additions: 40,
    deletions: 12,
    files: ["src/a.ts", "src/a.spec.ts"],
    linkedIssues: [{ number: 1, state: "OPEN", labels: ["Ready for agent"] }],
    isMaintainer: false,
    ...overrides,
  };
}

describe("queueRule", () => {
  it("accepts an outside, conflicting, small PR with a test and a triaged open issue", () => {
    expect(queueRule(pr(), opts)).toBe(true);
  });

  it("accepts the other default label in any letter case", () => {
    const issue = { number: 2, state: "OPEN" as const, labels: ["status: approved"] };
    expect(queueRule(pr({ linkedIssues: [issue] }), opts)).toBe(true);
  });

  it("accepts an issue closed by the sweep", () => {
    const issue = { number: 3, state: "CLOSED" as const, labels: [], closedByLogin: "mermaid-sweep" };
    expect(queueRule(pr({ linkedIssues: [issue] }), opts)).toBe(true);
  });

  it("rejects an issue closed by someone else, or by no one known", () => {
    const byPerson = { number: 3, state: "CLOSED" as const, labels: ["Ready for agent"], closedByLogin: "person" };
    const unknown = { number: 4, state: "CLOSED" as const, labels: ["Ready for agent"] };
    expect(queueRule(pr({ linkedIssues: [byPerson] }), opts)).toBe(false);
    expect(queueRule(pr({ linkedIssues: [unknown] }), opts)).toBe(false);
  });

  it("rejects a sweep closure when no sweep logins are given", () => {
    const issue = { number: 3, state: "CLOSED" as const, labels: [], closedByLogin: "mermaid-sweep" };
    expect(queueRule(pr({ linkedIssues: [issue] }), { pinDate: opts.pinDate })).toBe(false);
  });

  it("rejects an open issue with no matching label, and a PR with no issue", () => {
    const issue = { number: 5, state: "OPEN" as const, labels: ["Type: Bug"] };
    expect(queueRule(pr({ linkedIssues: [issue] }), opts)).toBe(false);
    expect(queueRule(pr({ linkedIssues: [] }), opts)).toBe(false);
  });

  it("uses the labels it is given instead of the defaults", () => {
    const issue = { number: 5, state: "OPEN" as const, labels: ["Type: Bug"] };
    expect(queueRule(pr({ linkedIssues: [issue] }), { ...opts, labels: ["Type: Bug"] })).toBe(true);
    expect(queueRule(pr(), { ...opts, labels: ["Type: Bug"] })).toBe(false);
  });

  it("passes when any one linked issue qualifies", () => {
    const bad = { number: 5, state: "OPEN" as const, labels: [] };
    const good = { number: 6, state: "OPEN" as const, labels: ["Status: Approved"] };
    expect(queueRule(pr({ linkedIssues: [bad, good] }), opts)).toBe(true);
  });

  it("rejects maintainers, bots and drafts", () => {
    expect(queueRule(pr({ isMaintainer: true }), opts)).toBe(false);
    expect(queueRule(pr({ authorType: "Bot" }), opts)).toBe(false);
    expect(queueRule(pr({ isDraft: true }), opts)).toBe(false);
  });

  it("rejects a PR that is not open, and treats a missing state as open", () => {
    expect(queueRule(pr({ state: "CLOSED" }), opts)).toBe(false);
    expect(queueRule(pr({ state: "MERGED" }), opts)).toBe(false);
    expect(queueRule(pr({ state: "OPEN" }), opts)).toBe(true);
  });

  it("rejects a PR created on or after the pin date, as a string or a Date", () => {
    expect(queueRule(pr({ createdAt: "2025-12-04T00:00:00Z" }), opts)).toBe(false);
    expect(queueRule(pr({ createdAt: "2025-12-05T00:00:00Z" }), opts)).toBe(false);
    expect(queueRule(pr(), { ...opts, pinDate: new Date("2025-09-01T00:00:00Z") })).toBe(false);
    expect(queueRule(pr(), { ...opts, pinDate: new Date("2025-12-04T00:00:00Z") })).toBe(true);
  });

  it("rejects a date it cannot read", () => {
    expect(queueRule(pr({ createdAt: "not a date" }), opts)).toBe(false);
    expect(queueRule(pr(), { ...opts, pinDate: "not a date" })).toBe(false);
  });

  it("needs the PR to be in conflict, or not yet known to be", () => {
    expect(queueRule(pr({ mergeable: "MERGEABLE" }), opts)).toBe(false);
    expect(queueRule(pr({ mergeable: "UNKNOWN" }), opts)).toBe(true);
  });

  it("allows exactly 200 changed lines by default and not 201", () => {
    expect(queueRule(pr({ additions: 150, deletions: 50 }), opts)).toBe(true);
    expect(queueRule(pr({ additions: 150, deletions: 51 }), opts)).toBe(false);
  });

  it("honours a different line limit", () => {
    expect(queueRule(pr({ additions: 40, deletions: 12 }), { ...opts, maxLines: 51 })).toBe(false);
    expect(queueRule(pr({ additions: 40, deletions: 12 }), { ...opts, maxLines: 52 })).toBe(true);
  });

  it("needs a changed test file", () => {
    expect(queueRule(pr({ files: ["src/a.ts"] }), opts)).toBe(false);
    expect(queueRule(pr({ files: [] }), opts)).toBe(false);
  });
});

describe("isTestFile", () => {
  it.each([
    "src/a.spec.ts",
    "a.test.ts",
    "packages/x/__tests__/render.ts",
    "cypress/e2e/flow.cy.ts",
    "packages/mermaid/cypress/platform/x.html",
    "tests/helper.js",
    "packages/x/tests/helper.js",
    "./tests/helper.js",
    "packages\\x\\tests\\helper.js",
  ])("counts %s as a test file", (path) => {
    expect(isTestFile(path)).toBe(true);
  });

  it.each(["src/a.ts", "src/mytests/a.ts", "src/spec.ts", "src/a.spec.js", "docs/tests.md", "src/contest.ts"])(
    "does not count %s",
    (path) => {
      expect(isTestFile(path)).toBe(false);
    },
  );
});

describe("refusal", () => {
  it("returns null for ordinary source and test files", () => {
    expect(refusal(pr(), opts)).toBeNull();
    expect(refusal({ files: [] })).toBeNull();
  });

  it.each([
    ["docs/config/setup/api.md", "generated_file"],
    ["packages/x/generated/parser.ts", "generated_file"],
    ["generated/a.ts", "generated_file"],
    ["scripts/build.ts", "scripts"],
    ["packages/x/scripts/fix.mjs", "scripts"],
    [".husky/pre-commit", "scripts"],
    ["tools/release.sh", "scripts"],
    [".github/workflows/ci.yml", "settings"],
    [".vscode/settings.json", "settings"],
    ["sonar-project.properties", "settings"],
    [".eslintrc.cjs", "settings"],
    ["eslint.config.js", "settings"],
    ["eslint.config.mjs", "settings"],
    [".prettierrc", "settings"],
    ["prettier.config.cjs", "settings"],
    ["package.json", "dependencies"],
    ["packages/x/package.json", "dependencies"],
    ["package-lock.json", "dependencies"],
    ["pnpm-lock.yaml", "dependencies"],
    ["yarn.lock", "dependencies"],
  ])("refuses %s as %s", (path, code) => {
    expect(refusal({ files: ["src/a.ts", path] })).toBe(code);
  });

  it("does not refuse look-alike paths", () => {
    for (const path of ["docs/config/other.md", "src/generated.ts", "src/scriptsy/a.ts", "src/eslint.ts", "docs/package.md"]) {
      expect(refusal({ files: [path] })).toBeNull();
    }
  });

  it("reports the first code when several apply", () => {
    expect(refusal({ files: ["package.json", ".github/ci.yml", "scripts/a.ts", "generated/a.ts"] })).toBe("generated_file");
    expect(refusal({ files: ["package.json", ".github/ci.yml", "scripts/a.ts"] })).toBe("scripts");
    expect(refusal({ files: ["package.json", ".github/ci.yml"] })).toBe("settings");
  });
});

describe("orderQueue", () => {
  it("puts the oldest first and breaks ties by number", () => {
    const list = [
      pr({ number: 9, createdAt: "2025-09-02T00:00:00Z" }),
      pr({ number: 7, createdAt: "2025-09-03T00:00:00Z" }),
      pr({ number: 5, createdAt: "2025-09-02T00:00:00Z" }),
      pr({ number: 3, createdAt: "2025-08-01T00:00:00Z" }),
    ];
    expect(orderQueue(list).map((p) => p.number)).toEqual([3, 5, 9, 7]);
  });

  it("compares moments, not text, and leaves its input alone", () => {
    const list = [
      pr({ number: 2, createdAt: "2025-09-02T01:00:00+05:30" }),
      pr({ number: 1, createdAt: "2025-09-02T00:00:00Z" }),
    ];
    expect(orderQueue(list).map((p) => p.number)).toEqual([2, 1]);
    expect(list.map((p) => p.number)).toEqual([2, 1]);
  });

  it("falls back to the number when a date cannot be read", () => {
    const list = [pr({ number: 4, createdAt: "bad" }), pr({ number: 2, createdAt: "worse" })];
    expect(orderQueue(list).map((p) => p.number)).toEqual([2, 4]);
  });

  it("returns an empty queue for an empty list", () => {
    expect(orderQueue([])).toEqual([]);
  });
});

describe("itemId", () => {
  it("joins the number and the pin when the upstream head is not known", () => {
    expect(itemId(pr({ number: 6970 }), "08e038d")).toBe("pr:6970@08e038d");
  });

  it("uses seven characters of the upstream pull request's head, so a new head gives new legs", () => {
    expect(itemId(pr({ number: 6970, headSha: "1a2b3c4d5e6f" }), "08e038d")).toBe("pr:6970@1a2b3c4");
    expect(itemId(pr({ number: 6970, headSha: "not-a-sha" }), "08e038d")).toBe("pr:6970@08e038d");
  });
});
