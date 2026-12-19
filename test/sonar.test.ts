import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { READ_ONLY_PATHS, sonarClient, type FetchJson } from "../src/sonar.js";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
}

interface Call {
  path: string;
  params: Record<string, string>;
}

function fake(respond: (call: Call) => unknown) {
  const calls: Call[] = [];
  const fetchJson: FetchJson = async (path, params) => {
    const call = { path, params };
    calls.push(call);
    return respond(call);
  };
  return { client: sonarClient(fetchJson), calls };
}

const PROJECT = "AkashKumar7902_fresh-branch";

describe("prAnalysis", () => {
  it("returns the entry whose commit is the head", async () => {
    const { client, calls } = fake(() => fixture("sonar-pull-requests.json"));
    const found = await client.prAnalysis(PROJECT, 2, "2913d57e5e3c3304c41c316d4841dba613925408");
    expect(found).toEqual({
      key: "2",
      sha: "2913d57e5e3c3304c41c316d4841dba613925408",
      analysisDate: "2026-12-21T19:42:07+0530",
      qualityGateStatus: "OK",
    });
    expect(calls).toEqual([{ path: "api/project_pull_requests/list", params: { project: PROJECT } }]);
  });

  it("returns null while SonarQube has analysed a different head", async () => {
    const { client } = fake(() => fixture("sonar-pull-requests.json"));
    expect(await client.prAnalysis(PROJECT, 3, "ffffffffffffffffffffffffffffffffffffffff")).toBeNull();
  });

  it("returns null for a pull request with no analysis or no entry", async () => {
    const { client } = fake(() => fixture("sonar-pull-requests.json"));
    expect(await client.prAnalysis(PROJECT, 4, "2913d57e5e3c3304c41c316d4841dba613925408")).toBeNull();
    expect(await client.prAnalysis(PROJECT, 99, "2913d57e5e3c3304c41c316d4841dba613925408")).toBeNull();
  });

  it("does not take another pull request's entry that has the same head", async () => {
    const { client } = fake(() => fixture("sonar-pull-requests.json"));
    expect(await client.prAnalysis(PROJECT, 3, "2913d57e5e3c3304c41c316d4841dba613925408")).toBeNull();
  });

  it("reads a status it does not know as NONE and a missing list as empty", async () => {
    const odd = { pullRequests: [{ key: "5", commit: { sha: "abc" }, status: { qualityGateStatus: "WARN" } }, { key: "6", commit: { sha: "abc" } }] };
    const { client } = fake(() => odd);
    expect((await client.prAnalysis(PROJECT, 5, "abc"))?.qualityGateStatus).toBe("NONE");
    expect((await client.prAnalysis(PROJECT, 6, "abc"))?.analysisDate).toBeNull();
    const empty = fake(() => ({}));
    expect(await empty.client.prAnalysis(PROJECT, 5, "abc")).toBeNull();
  });
});

describe("gate", () => {
  it("lists only the failed conditions", async () => {
    const { client, calls } = fake(() => fixture("sonar-gate-error.json"));
    const result = await client.gate(PROJECT, 3);
    expect(result).toEqual({
      status: "ERROR",
      failed: [
        { metric: "new_violations", value: "2", threshold: "0", comparator: "GT" },
        { metric: "new_coverage", value: "70.3", threshold: "80", comparator: "LT" },
      ],
    });
    expect(calls).toEqual([{ path: "api/qualitygates/project_status", params: { projectKey: PROJECT, pullRequest: "3" } }]);
  });

  it("reads OK and NONE", async () => {
    expect(await fake(() => fixture("sonar-gate-ok.json")).client.gate(PROJECT, 2)).toEqual({ status: "OK", failed: [] });
    expect(await fake(() => fixture("sonar-gate-none.json")).client.gate(PROJECT, 2)).toEqual({ status: "NONE", failed: [] });
  });

  it("fills in a condition that lacks fields", async () => {
    const body = { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR" }] } };
    const result = await fake(() => body).client.gate(PROJECT, 2);
    expect(result.failed).toEqual([{ metric: "unknown", value: "", threshold: "", comparator: "" }]);
  });

  it("refuses an answer that is not a JSON object", async () => {
    await expect(fake(() => "oops").client.gate(PROJECT, 2)).rejects.toThrow(/not a JSON object/);
    await expect(fake(() => [1]).client.gate(PROJECT, 2)).rejects.toThrow(/not a JSON object/);
    await expect(fake(() => ({})).client.gate(PROJECT, 2)).rejects.toThrow(/not a JSON object/);
  });
});

describe("newIssues", () => {
  const pages = (call: Call) => fixture(call.params["p"] === "2" ? "sonar-issues-page2.json" : "sonar-issues-page1.json");

  it("reads every page and strips the project key from the file", async () => {
    const { client, calls } = fake(pages);
    const issues = await client.newIssues(PROJECT, 3);
    expect(issues).toEqual([
      {
        rule: "typescript:S1854",
        file: "packages/mermaid/src/diagrams/flowchart/flowDb.ts",
        line: 214,
        message: 'Remove this useless assignment to variable "count".',
      },
      {
        rule: "typescript:S3776",
        file: "packages/mermaid/src/diagrams/flowchart/flowDb.ts",
        line: 301,
        message: "Refactor this function to reduce its Cognitive Complexity from 18 to the 15 allowed.",
      },
      { rule: "typescript:S2208", file: "packages/mermaid/src/diagrams/flowchart/index.ts", line: null, message: "Do not use wildcard imports." },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      path: "api/issues/search",
      params: { componentKeys: PROJECT, pullRequest: "3", resolved: "false", inNewCodePeriod: "true", p: "1", ps: "500" },
    });
  });

  it("stops after one page when the paging block is missing", async () => {
    const { client, calls } = fake(() => ({ issues: [] }));
    expect(await client.newIssues(PROJECT, 3)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("keeps a component that has no project prefix and fills in missing fields", async () => {
    const { client } = fake(() => ({ issues: [{ component: "other:file.ts" }, {}] }));
    expect(await client.newIssues(PROJECT, 3)).toEqual([
      { rule: "unknown", file: "other:file.ts", line: null, message: "" },
      { rule: "unknown", file: "", line: null, message: "" },
    ]);
  });
});

describe("uncovered", () => {
  it("lists the files with uncovered new lines and skips the rest", async () => {
    const { client, calls } = fake(() => fixture("sonar-component-tree.json"));
    const files = await client.uncovered(PROJECT, 3);
    expect(files).toEqual([
      { file: "packages/mermaid/src/diagrams/gantt/ganttRenderer.js", uncoveredLines: 12, coverage: 70.3 },
      { file: "packages/mermaid/src/diagrams/class/classDb.ts", uncoveredLines: 5, coverage: 58 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      path: "api/measures/component_tree",
      params: {
        component: PROJECT,
        pullRequest: "3",
        metricKeys: "new_uncovered_lines,new_coverage",
        qualifiers: "FIL",
        p: "1",
        ps: "500",
      },
    });
  });

  it("falls back to the key when the component has no path, and to null coverage", async () => {
    const body = { components: [{ key: `${PROJECT}:src/a.ts`, measures: [{ metric: "new_uncovered_lines", value: "3" }, { metric: "new_coverage", value: "" }] }] };
    const files = await fake(() => body).client.uncovered(PROJECT, 1);
    expect(files).toEqual([{ file: "src/a.ts", uncoveredLines: 3, coverage: null }]);
  });

  it("returns nothing when the answer has no components", async () => {
    expect(await fake(() => ({})).client.uncovered(PROJECT, 1)).toEqual([]);
  });
});

describe("lastAnalysis", () => {
  it("reads the newest analysis of the named branch and the commit it read", async () => {
    const { client, calls } = fake(() => ({ analyses: [{ key: "A1", date: "2026-12-21T20:00:00+0000", revision: "abc123" }] }));
    expect(await client.lastAnalysis(PROJECT, "develop")).toEqual({ sha: "abc123", date: "2026-12-21T20:00:00+0000" });
    expect(calls[0]).toEqual({ path: "api/project_analyses/search", params: { project: PROJECT, branch: "develop", ps: "1" } });
    await client.lastAnalysis(PROJECT, "main");
    expect(calls[1]!.params["branch"]).toBe("main");
  });

  it("gives null when the branch was never analysed", async () => {
    expect(await fake(() => ({ analyses: [] })).client.lastAnalysis(PROJECT, "develop")).toBeNull();
  });
});

describe("read-only guarantee", () => {
  it("only ever calls the five read endpoints", async () => {
    const { client, calls } = fake((call) => {
      if (call.path === "api/project_pull_requests/list") return { pullRequests: [] };
      if (call.path === "api/qualitygates/project_status") return fixture("sonar-gate-ok.json");
      return {};
    });
    await client.prAnalysis(PROJECT, 1, "a");
    await client.gate(PROJECT, 1);
    await client.newIssues(PROJECT, 1);
    await client.uncovered(PROJECT, 1);
    await client.lastAnalysis(PROJECT, "develop");
    expect(new Set(calls.map((c) => c.path))).toEqual(new Set(READ_ONLY_PATHS));
  });

  it("names no endpoint that changes an issue or a hotspot", () => {
    for (const path of READ_ONLY_PATHS) {
      expect(path).not.toMatch(/do_transition|change_status|set_|assign|add_comment|bulk_change|delete/);
    }
  });
});
