import { describe, expect, it } from "vitest";
import type { GitHubReader } from "../src/github.js";
import type { GitOps, PrInfo } from "../src/gitOps.js";
import type { PullRecord } from "../src/intake.js";
import { buildQueue, diagramTypeOf, istHm, readBack, recordedChecks, refusalSentence, toItem } from "../src/queue.js";
import type { SonarClient } from "../src/sonar.js";
import type { LegRecord } from "../src/checkpoints.js";
import type { GateOutput, PortOutput } from "../src/legs.js";

function pull(number: number, over: Partial<PullRecord> = {}): PullRecord {
  return {
    number,
    title: `Fix ${number}`,
    author: "alice",
    authorType: "User",
    isDraft: false,
    createdAt: `2025-01-${String(number % 28 + 1).padStart(2, "0")}T00:00:00Z`,
    mergeable: "CONFLICTING",
    additions: 10,
    deletions: 2,
    files: ["packages/mermaid/src/diagrams/flowchart/flowDb.ts", "packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts"],
    linkedIssues: [{ number: 1, state: "OPEN", labels: ["Ready for agent"] }],
    isMaintainer: false,
    ...over,
  };
}

const rule = { pinDate: "2026-01-01T00:00:00Z" };

function reader(pulls: PullRecord[]): GitHubReader {
  return {
    listOpenPulls: async () => pulls,
    getPull: async (_repo, n) => {
      const found = pulls.find((p) => p.number === n);
      if (!found) throw new Error("not found");
      return found;
    },
    getIssue: async () => ({ number: 1, state: "OPEN", labels: [] }),
  };
}

describe("buildQueue", () => {
  it("keeps the pull requests the queue rule accepts, oldest first, and sets refused ones aside", async () => {
    const pulls = [
      pull(10, { createdAt: "2025-03-01T00:00:00Z" }),
      pull(11, { createdAt: "2025-02-01T00:00:00Z" }),
      pull(12, { files: ["docs/config/setup/x.md", "a.spec.ts"] }),
      pull(13, { isDraft: true }),
      pull(14, { mergeable: "MERGEABLE" }),
    ];
    const queue = await buildQueue(reader(pulls), "up/stream", "08e038d", rule);
    expect(queue.items.map((i) => i.pr)).toEqual([11, 10]);
    expect(queue.items[0]).toMatchObject({ id: "pr:11@08e038d", diagramType: "flowchart" });
    expect(queue.refused).toEqual([{ pr: 12, reason: "generated_file" }]);
    expect(queue.total).toBe(2);
  });

  it("takes one named pull request without the queue rule, unless it is refused", async () => {
    const pulls = [pull(20, { mergeable: "MERGEABLE" }), pull(21, { files: [".github/workflows/x.yml"] })];
    const named = await buildQueue(reader(pulls), "up/stream", "08e038d", rule, 20);
    expect(named.items.map((i) => i.pr)).toEqual([20]);
    const refused = await buildQueue(reader(pulls), "up/stream", "08e038d", rule, 21);
    expect(refused).toEqual({ items: [], refused: [{ pr: 21, reason: "settings" }], total: 0 });
  });
});

describe("small helpers", () => {
  it("reads the diagram type from the changed paths", () => {
    expect(diagramTypeOf(["README.md", "packages/mermaid/src/diagrams/sankey/x.ts"])).toBe("sankey");
    expect(diagramTypeOf(["a\\diagrams\\gantt\\b.ts"])).toBe("gantt");
    expect(diagramTypeOf(["README.md"])).toBe("unknown");
  });

  it("makes an item from a pull request", () => {
    expect(toItem(pull(5), "abc1234")).toMatchObject({ id: "pr:5@abc1234", pr: 5, title: "Fix 5" });
  });

  it("has a sentence for each refusal code and a fallback", () => {
    expect(refusalSentence("scripts")).toBe("Changes scripts.");
    expect(refusalSentence("other")).toBe("Not allowed.");
  });

  it("writes an instant as the IST clock, and 00:00 for nonsense", () => {
    expect(istHm("2026-12-20T02:42:00Z")).toBe("08:12");
    expect(istHm("nonsense")).toBe("00:00");
  });
});

describe("recordedChecks", () => {
  const item = toItem(pull(6970), "08e038d");
  const store = (records: Record<string, unknown>) => ({
    load: (id: string): LegRecord | null => {
      const leg = id.split("/")[1]!;
      return leg in records ? { legId: id, item: item.id, leg, status: "finished", input: {}, checkpoint: null, output: records[leg], starts: {}, inflightStep: null, updatedAt: "" } : null;
    },
  });
  const port = { ready: true, headSha: "a1", fixturesOutsideType: 1 };

  it("follows each repaired head through the gate legs", () => {
    const out = recordedChecks(store({ port, "gate-1": { action: "handback", headSha: "a2", examinerPassed: true, reviewerPassed: true }, "gate-2": { action: "pass", headSha: "a2" } }), item);
    expect(out).toEqual({ headSha: "a2", examinerPassed: true, reviewerPassed: true, downgraded: false, proofCarried: false, fixturesOutsideType: 1 });
  });

  it("records a repair the Reviewer downgraded, and a port that never opened", () => {
    expect(recordedChecks(store({ port, "gate-1": { action: "park", headSha: "a1", examinerPassed: true, reviewerPassed: false, downgraded: true } }), item)).toMatchObject({ reviewerPassed: false, downgraded: true });
    expect(recordedChecks(store({ port: { ready: false, headSha: null, downgraded: true } }), item)).toMatchObject({ headSha: null, examinerPassed: false, downgraded: true });
  });
});

describe("readBack", () => {
  const body = [
    "- [x] Merge 6970 <!-- fb:2026-12-20:merge:6970 -->",
    "- [x] Merge 7311 <!-- fb:2026-12-20:merge:7311 -->",
    "- [ ] Merge 7500 <!-- fb:2026-12-20:merge:7500 -->",
    "- [x] Raise the cap <!-- fb:2026-12-20:cap -->",
  ].join("\n");

  const config = { copy: "c/c", upstream: "u/u", project: "p", issue: 1, pin: "08e038d" };
  const HEAD = "h".repeat(40);
  const info = (number: number, state: PrInfo["state"] = "OPEN", headSha = HEAD): PrInfo => ({ number, url: "", state, headSha, body: "" });

  /** A checkpoint store holding finished legs, by `<pr>/<leg>`. */
  type Records = Record<string, unknown>;
  const storeOf = (records: Records) => ({
    load: (id: string): LegRecord | null => {
      const m = /^pr:(\d+)@08e038d\/(.+)$/.exec(id);
      const output = m ? records[`${m[1]}/${m[2]}`] : undefined;
      if (output === undefined) return null;
      return { legId: id, item: "", leg: m![2]!, status: "finished", input: {}, checkpoint: null, output, starts: {}, inflightStep: null, updatedAt: "" };
    },
  });
  const ported = (headSha = HEAD, more: Partial<PortOutput> = {}): PortOutput => ({
    ready: true, reason: "", branch: "port/6970", headSha, prNumber: 2, prUrl: "", carried: false, fixturesOutsideType: 0, checksGreen: true, ...more,
  });
  const portedBoth: Records = { "6970/port": ported(), "6970/verdict": { carried: true }, "7311/port": ported() };

  function deps(open: Record<number, PrInfo>, gate: "OK" | "ERROR", issue: unknown = { body, updatedAt: "2026-12-20T02:42:00Z" }, records: Records = portedBoth) {
    const git = { findPrByHead: async (branch: string) => open[Number(branch.split("/")[1])] ?? null } as unknown as GitOps;
    const sonar = { prAnalysis: async () => ({ key: "1", sha: "s", analysisDate: null, qualityGateStatus: gate }) } as unknown as SonarClient;
    return { tools: async () => JSON.stringify(issue), reader: reader([pull(6970), pull(7311), pull(7500)]), git, sonar, store: storeOf(records) };
  }

  it("finds ticked ports whose copy pull request is open and reads the gate", async () => {
    const back = await readBack(config, deps({ 6970: info(2), 7311: info(3) }, "OK"));
    expect(back).toMatchObject({ tickedRead: 3, ticksOffered: 4, tickTime: "08:12", raiseCap: true, ticks: { prs: [6970, 7311], oneRunBox: false } });
    expect(back.merges.map((m) => [m.item.pr, m.prNumber, m.candidate.gatePassed])).toEqual([[6970, 2, true], [7311, 3, true]]);
    expect(back.merges[0]!.tickTime).toBe("08:12");
  });

  it("does not offer a port that is not open any more, or has no pull request", async () => {
    const back = await readBack(config, deps({ 6970: info(2, "MERGED") }, "OK"));
    expect(back.merges).toEqual([]);
  });

  it("does not count a gate SonarQube has not passed", async () => {
    const back = await readBack(config, deps({ 6970: info(2) }, "ERROR"));
    expect(back.merges[0]!.candidate.gatePassed).toBe(false);
  });

  it("takes checksGreen from the recorded Examiner, Reviewer and SonarQube, never as a given", async () => {
    const green = await readBack(config, deps({ 6970: info(2) }, "OK"));
    expect(green.merges[0]!.candidate).toMatchObject({ checksGreen: true, gatePassed: true, proofCarried: true });
    const noGate = await readBack(config, deps({ 6970: info(2) }, "ERROR"));
    expect(noGate.merges[0]!.candidate.checksGreen).toBe(false);
    const nothingRecorded = await readBack(config, deps({ 6970: info(2) }, "OK", undefined, {}));
    expect(nothingRecorded.merges[0]!.candidate.checksGreen).toBe(false);
    const repairBlocked: GateOutput = { action: "park", attempt: 1, sentences: [], headSha: HEAD, examinerPassed: false, reviewerPassed: false };
    const blocked = await readBack(config, deps({ 6970: info(2) }, "OK", undefined, { "6970/port": ported(), "6970/gate-1": repairBlocked }));
    expect(blocked.merges[0]!.candidate.checksGreen).toBe(false);
  });

  it("offers the head the report offered, so a branch that moved since is not what the tick covers", async () => {
    const moved = await readBack(config, deps({ 6970: info(2, "OPEN", "m".repeat(40)) }, "OK"));
    expect(moved.merges[0]!.headSha).toBe(HEAD);
    expect(moved.merges[0]!.candidate.checksGreen).toBe(false);
  });

  it("copes with an issue that has no body or time", async () => {
    const back = await readBack(config, deps({}, "OK", {}));
    expect(back).toMatchObject({ tickedRead: 0, ticksOffered: 0, tickTime: "00:00", merges: [] });
  });
});
