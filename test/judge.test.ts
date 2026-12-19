import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatJudge, judgeReplay, listCopyPulls, listGateStatuses, recordedHeads } from "../src/judge.js";
import { readLedger } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import type { RunContext } from "../src/report.js";
import { summarise } from "../src/report.js";

const read = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const lines = readLedger(read("sample-night.ledger.jsonl"));
const context = JSON.parse(read("sample-night.context.json")) as RunContext;
const ported = summarise(lines, context).items.filter((i) => i.copyPr !== undefined);

/** A GitHub that tells the truth about the sample night. */
function truthfulPulls(): Record<string, unknown>[] {
  return ported.map((item) => ({
    number: item.copyPr,
    state: item.state === "merged" ? "closed" : "open",
    merged_at: item.state === "merged" ? "2026-12-21T20:00:00Z" : null,
    head: { ref: `port/${item.pr}`, sha: "a".repeat(40) },
  }));
}

function truthfulGates(): Record<string, unknown> {
  return {
    pullRequests: ported
      .filter((i) => i.gateStatus !== "none")
      .map((i) => ({ key: String(i.copyPr), status: { qualityGateStatus: i.gateStatus === "passed" ? "OK" : "ERROR" } })),
  };
}

const input = { lines, context, copy: "fresh-branch/copy", project: "fresh-branch_copy" };

describe("judgeReplay", () => {
  it("finds no mismatch when GitHub and SonarQube say what the ledger says", async () => {
    const report = await judgeReplay(input, async () => truthfulPulls(), async () => truthfulGates());
    expect(ported.length).toBeGreaterThan(0);
    expect(report.rows.length).toBeGreaterThanOrEqual(ported.length * 2);
    expect(report.mismatches).toBe(0);
    expect(formatJudge(report).trimEnd().endsWith("Mismatches: 0")).toBe(true);
  });

  it("counts a merge GitHub does not show, a wrong branch and a wrong gate", async () => {
    const pulls = truthfulPulls();
    const merged = pulls.find((p) => p["merged_at"] !== null)!;
    merged["merged_at"] = null;
    (pulls[0]!["head"] as { ref: string }).ref = "port/0";
    const gates = truthfulGates() as { pullRequests: { status: { qualityGateStatus: string } }[] };
    gates.pullRequests[0]!.status.qualityGateStatus = gates.pullRequests[0]!.status.qualityGateStatus === "OK" ? "ERROR" : "OK";
    const report = await judgeReplay(input, async () => pulls, async () => gates);
    expect(report.rows.filter((r) => !r.ok).map((r) => r.check).sort()).toEqual(expect.arrayContaining(["branch", "gate", "merge"]));
    expect(report.mismatches).toBeGreaterThanOrEqual(3);
    expect(formatJudge(report)).toContain("MISMATCH");
  });

  it("counts a pull request that does not exist as a mismatch", async () => {
    const report = await judgeReplay(input, async () => [], async () => truthfulGates());
    expect(report.rows.some((r) => r.found === "no such pull request")).toBe(true);
    expect(report.mismatches).toBeGreaterThan(0);
  });

  it("counts a read that fails as a mismatch, with the reason, never a pass", async () => {
    const report = await judgeReplay(
      input,
      async () => {
        throw new Error("api.github.com answered 403 for /repos");
      },
      async () => {
        throw new Error("sonarcloud.io answered 500 for /api");
      },
    );
    expect(report.rows.every((r) => !r.ok)).toBe(true);
    expect(report.rows.some((r) => r.found.includes("403"))).toBe(true);
    expect(report.rows.some((r) => r.found.includes("500"))).toBe(true);
  });

  it("checks a recorded head against the pull request's head, or its commit list", async () => {
    const item = ported[0]!;
    const withHead: LedgerLine[] = [
      ...lines,
      { t: "2026-12-21T23:00:00+05:30", leg: "x", superstep: 99, kind: "port.ready", role: "Gate", item: item.id, sentence: `${item.pr}: pushed.`, loud: false, data: { pr_number: item.copyPr, head_sha: "b".repeat(40) } },
    ];
    const get = async (url: string) => (url.includes("/commits") ? [{ sha: "b".repeat(40) }] : truthfulPulls());
    const found = await judgeReplay({ ...input, lines: withHead }, get, async () => truthfulGates());
    const row = found.rows.find((r) => r.check === "head")!;
    expect(row).toMatchObject({ claimed: "bbbbbbb", ok: true });
    const missing = await judgeReplay({ ...input, lines: withHead }, async (url) => (url.includes("/commits") ? [] : truthfulPulls()), async () => truthfulGates());
    expect(missing.rows.find((r) => r.check === "head")!.ok).toBe(false);
    const broken = await judgeReplay({ ...input, lines: withHead }, async (url) => {
      if (url.includes("/commits")) throw new Error("boom");
      return truthfulPulls();
    }, async () => truthfulGates());
    expect(broken.rows.find((r) => r.check === "head")!.found).toContain("boom");
  });
});

describe("recordedHeads", () => {
  it("keeps only port.ready lines that carry a number and a sha", () => {
    const base = { t: "2026-12-21T20:00:00+05:30", leg: "x", superstep: 1, role: "Gate" as const, item: null, sentence: "s", loud: false };
    const heads = recordedHeads([
      { ...base, kind: "port.ready", data: { pr_number: 6, head_sha: "abc" } },
      { ...base, kind: "port.ready", data: {} },
      { ...base, kind: "port.ready", data: { pr_number: 7, head_sha: "" } },
      { ...base, kind: "verdict", data: { pr_number: 8, head_sha: "def" } },
    ]);
    expect([...heads]).toEqual([[6, "abc"]]);
  });
});

describe("the list reads", () => {
  it("pages GitHub until a short page, and skips entries without a number", async () => {
    const urls: string[] = [];
    const full = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, head: { ref: "r", sha: "s" } }));
    const get = async (url: string) => {
      urls.push(url);
      return url.endsWith("page=1") ? full : [{ number: "x" }, { number: 101, merged_at: "2026-12-21T00:00:00Z", head: {} }];
    };
    const pulls = await listCopyPulls(get, "a/b");
    expect(pulls.size).toBe(101);
    expect(urls).toHaveLength(2);
    expect(pulls.get(101)).toMatchObject({ merged: true, headRef: "" });
    expect((await listCopyPulls(async () => ({ not: "a list" }), "a/b")).size).toBe(0);
  });

  it("reads the gate status of each pull request SonarQube lists", async () => {
    const map = await listGateStatuses(async () => ({ pullRequests: [{ key: "2", status: { qualityGateStatus: "OK" } }, { key: "x" }, { key: "3" }] }), "p");
    expect([...map]).toEqual([[2, "OK"], [3, "NONE"]]);
    expect((await listGateStatuses(async () => "nonsense", "p")).size).toBe(0);
  });
});
