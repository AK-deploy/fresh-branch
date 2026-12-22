import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GitHubReader } from "../src/github.js";
import type { GitOps, PrInfo, ToolRunner } from "../src/gitOps.js";
import type { PullRecord } from "../src/intake.js";
import type { SavedQueue } from "../src/runFolder.js";
import { buildQueue, carryOffered, decisionQuestion, diagramTypeOf, isTypeName, issueUrl, istHm, mergeableUnknownSentence, ownMergeTick, pinDateOf, portEndedNeedsDecision, readBack, recordedChecks, refusalSentence, resetAttempts, toItem } from "../src/queue.js";
import type { ReadBackDeps } from "../src/queue.js";
import type { SonarClient } from "../src/sonar.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileCheckpointStore } from "../src/checkpoints.js";
import type { LegRecord } from "../src/checkpoints.js";
import { ghIssueHistory } from "../src/github.js";
import type { IssueEdit, IssueHistory } from "../src/github.js";
import type { LastReport } from "../src/lastReport.js";
import type { GateOutput, Item, PortOutput } from "../src/legs.js";

const recorded = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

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

describe("carryOffered", () => {
  const offer = (...boxes: [string, number | null][]): LastReport => ({
    runId: "2026-12-20",
    runDate: "2026-12-20",
    mergeCap: 5,
    mergeCapNext: 8,
    offered: boxes.map(([kind, pr]) => ({ marker: `2026-12-20:${kind}:${pr}`, kind: kind as LastReport["offered"][number]["kind"], pr, headSha: null })),
  });
  const empty: SavedQueue = { items: [], refused: [], total: 0 };
  /** A reader that counts the pull requests it was asked for. */
  function counting(pulls: PullRecord[]) {
    const asked: number[] = [];
    const base = reader(pulls);
    return { asked, reader: { ...base, getPull: async (repo: string, n: number) => (asked.push(n), base.getPull(repo, n)) } as GitHubReader };
  }
  // No label, no linked issue and no test file: the queue rule would take none of them.
  const bare = (n: number, over: Partial<PullRecord> = {}): PullRecord => pull(n, { linkedIssues: [], files: ["a.ts"], additions: 900, ...over });
  const boxes = offer(["port-anyway", 6100], ["retry", 8183], ["port-anyway", 7106], ["merge", 7513]);

  it("carries each pull request a port, sweep or retry box named, oldest first, and not a merge box's", async () => {
    const pulls = [bare(6100, { createdAt: "2025-05-01T00:00:00Z" }), bare(8183, { createdAt: "2025-03-01T00:00:00Z" }), bare(7106, { createdAt: "2025-04-01T00:00:00Z" }), bare(7513)];
    const { reader: r, asked } = counting(pulls);
    const queue = await carryOffered(r, "up/stream", "08e038d", rule, boxes, empty);
    expect(queue.items.map((i) => i.pr)).toEqual([8183, 7106, 6100]);
    expect(queue.items[0]).toMatchObject({ id: "pr:8183@08e038d" });
    expect(queue.total).toBe(3);
    expect(asked.sort()).toEqual([6100, 7106, 8183]);
  });

  it("puts the carried items after the live ones, counts all, and does not read or repeat one already queued", async () => {
    const live = await buildQueue(reader([pull(10)]), "up/stream", "08e038d", rule);
    const { reader: r, asked } = counting([bare(6100), bare(10)]);
    const queue = await carryOffered(r, "up/stream", "08e038d", rule, offer(["port-anyway", 6100], ["retry", 10], ["sweep-port", 6100]), live);
    expect(queue.items.map((i) => i.pr)).toEqual([10, 6100]);
    expect(queue.total).toBe(2);
    expect(asked).toEqual([6100]);
  });

  it("drops a closed, merged, draft, mergeable, maintainer or bot pull request without a word, and lists a refused one", async () => {
    const pulls = [
      bare(1, { state: "CLOSED" }),
      bare(2, { state: "MERGED" }),
      bare(3, { isDraft: true }),
      bare(4, { mergeable: "MERGEABLE" }),
      bare(5, { isMaintainer: true }),
      bare(6, { authorType: "Bot" }),
      bare(7, { files: ["docs/config/setup/x.md"] }),
      bare(8, { mergeable: "UNKNOWN" }),
    ];
    const queue = await carryOffered(reader(pulls), "up/stream", "08e038d", rule, offer(...pulls.map((p): [string, number] => ["retry", p.number])), empty);
    expect(queue.items.map((i) => i.pr)).toEqual([8]);
    expect(queue.items[0]!.mergeableUnknown).toBe(true);
    expect(queue.refused).toEqual([{ pr: 7, reason: "generated_file" }]);
    expect(queue.total).toBe(1);
  });

  it("does not list a refusal twice when the live queue already refused it", async () => {
    const refusedLive: SavedQueue = { items: [], refused: [{ pr: 7, reason: "generated_file" }], total: 0 };
    const queue = await carryOffered(reader([bare(7, { files: ["docs/config/setup/x.md"] })]), "up/stream", "08e038d", rule, offer(["retry", 7]), refusedLive);
    expect(queue).toEqual(refusedLive);
  });

  it("gives the queue back as it is, and asks for nothing, with no last report or none of those boxes", async () => {
    const { reader: r, asked } = counting([bare(7513)]);
    const live: SavedQueue = { items: [toItem(pull(10), "08e038d")], refused: [], total: 1 };
    expect(await carryOffered(r, "up/stream", "08e038d", rule, null, live)).toBe(live);
    expect(await carryOffered(r, "up/stream", "08e038d", rule, offer(["merge", 7513], ["cap", null]), live)).toBe(live);
    expect(asked).toEqual([]);
  });

  it("does not catch an error from getPull", async () => {
    await expect(carryOffered(reader([]), "up/stream", "08e038d", rule, offer(["retry", 99]), empty)).rejects.toThrow("not found");
  });
});
describe("a pull request whose merge state is unknown", () => {
  /** A reader whose getPull answers from a script: the merge state for each fetch of a pull request, the last one repeating. */
  function scripted(pulls: PullRecord[], later: Record<number, PullRecord["mergeable"][]>) {
    const fetched: number[] = [];
    const base = reader(pulls);
    const r: GitHubReader = {
      ...base,
      getPull: async (_repo, n) => {
        fetched.push(n);
        const states = later[n] ?? ["UNKNOWN"];
        const seen = fetched.filter((x) => x === n).length;
        return { ...pulls.find((p) => p.number === n)!, mergeable: states[Math.min(seen, states.length) - 1]! };
      },
    };
    return { reader: r, fetched };
  }

  it("is fetched again after 5 seconds, and queued when it turns out to conflict", async () => {
    const sleeps: number[] = [];
    const { reader: r, fetched } = scripted([pull(30, { mergeable: "UNKNOWN" }), pull(31)], { 30: ["CONFLICTING"] });
    const queue = await buildQueue(r, "up/stream", "08e038d", rule, undefined, async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([5000]);
    expect(fetched).toEqual([30]);
    expect(queue.items.map((i) => i.pr).sort()).toEqual([30, 31]);
    expect(queue.items.find((i) => i.pr === 30)!.mergeableUnknown).toBeUndefined();
  });

  it("is dropped when the second fetch says it merges cleanly", async () => {
    const sleeps: number[] = [];
    const { reader: r, fetched } = scripted([pull(32, { mergeable: "UNKNOWN" })], { 32: ["UNKNOWN", "MERGEABLE"] });
    const queue = await buildQueue(r, "up/stream", "08e038d", rule, undefined, async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([5000, 5000]);
    expect(fetched).toEqual([32, 32]);
    expect(queue.items).toEqual([]);
  });

  it("stays in the queue, marked, after two more fetches 5 seconds apart still say unknown", async () => {
    const sleeps: number[] = [];
    const { reader: r, fetched } = scripted([pull(33, { mergeable: "UNKNOWN" }), pull(34, { mergeable: "UNKNOWN", isDraft: true })], {});
    const queue = await buildQueue(r, "up/stream", "08e038d", rule, undefined, async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([5000, 5000]);
    // Two more fetches, no third; a draft is not asked about at all, since it could not be queued either way.
    expect(fetched).toEqual([33, 33]);
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ pr: 33, mergeableUnknown: true });
    expect(queue.total).toBe(1);
    expect(mergeableUnknownSentence(33)).toBe('33: GitHub still did not say whether it conflicts, so it stays in the queue marked "mergeable unknown".');
  });

  it("does not wait when nothing is unknown", async () => {
    const sleeps: number[] = [];
    await buildQueue(reader([pull(35)]), "up/stream", "08e038d", rule, undefined, async (ms) => void sleeps.push(ms));
    expect(sleeps).toEqual([]);
  });

  it("needs no clock of its own when there is nothing to wait for", async () => {
    const queue = await buildQueue(reader([pull(36)]), "up/stream", "08e038d", rule);
    expect(queue.items.map((i) => i.pr)).toEqual([36]);
  });
});

describe("pinDateOf", () => {
  const runner = (answer: string | Error) => {
    const calls: { tool: string; args: string[] }[] = [];
    const tools: ToolRunner = async (tool, args) => {
      calls.push({ tool, args });
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { tools, calls };
  };

  it("is the pin commit's committer date, read from the copy clone", async () => {
    const { tools, calls } = runner("2026-01-30T09:15:00+01:00\n");
    expect(await pinDateOf(tools, "08e038d", {})).toBe("2026-01-30T09:15:00+01:00");
    expect(calls).toEqual([{ tool: "git", args: ["show", "-s", "--format=%cI", "08e038d"] }]);
  });

  it("is whatever FRESH_BRANCH_PIN_DATE says, without asking git", async () => {
    const { tools, calls } = runner("2026-01-30T09:15:00+01:00");
    expect(await pinDateOf(tools, "08e038d", { FRESH_BRANCH_PIN_DATE: "2025-12-04T00:00:00Z" })).toBe("2025-12-04T00:00:00Z");
    expect(calls).toEqual([]);
    await expect(pinDateOf(tools, "08e038d", { FRESH_BRANCH_PIN_DATE: "last week" })).rejects.toThrow('FRESH_BRANCH_PIN_DATE is "last week", which is not a date.');
  });

  it("is an error, never the run date, when git cannot give a date", async () => {
    await expect(pinDateOf(runner(new Error("bad object")).tools, "08e038d", {})).rejects.toThrow(/commit date of the pin 08e038d could not be read.*FRESH_BRANCH_PIN_DATE.*bad object/);
    await expect(pinDateOf(runner("").tools, "08e038d", {})).rejects.toThrow('gave "" as the commit date of the pin 08e038d');
    await expect(pinDateOf(runner("yesterday").tools, "08e038d", {})).rejects.toThrow("which is not a date");
    await expect(pinDateOf(runner("x").tools, "08e038d", { FRESH_BRANCH_PIN_DATE: "" })).rejects.toThrow("not a date");
  });
});

describe("small helpers", () => {
  it("reads the diagram type from the changed paths", () => {
    expect(diagramTypeOf(["README.md", "packages/mermaid/src/diagrams/sankey/x.ts"])).toBe("sankey");
    expect(diagramTypeOf(["a\\diagrams\\gantt\\b.ts"])).toBe("gantt");
    expect(diagramTypeOf(["README.md"])).toBe("unknown");
  });

  it("takes a name that is not a word of letters, digits and dashes for no type, so a path cannot plant text", () => {
    const hostile = "packages/mermaid/src/diagrams/flow\n- [x] ok <!-- fb:2026-12-21:own-merges -->\n/x.spec.ts";
    expect(diagramTypeOf([hostile])).toBe("unknown");
    expect(diagramTypeOf(["packages/mermaid/src/diagrams/9lives/x.ts", "a/diagrams/with space/x.ts", "a/diagrams/a_b/x.ts"])).toBe("unknown");
    // A later file that names a proper type still wins, and a dash and digits are allowed inside a name.
    expect(diagramTypeOf([hostile, "packages/mermaid/src/diagrams/c4/x.ts"])).toBe("c4");
    expect(diagramTypeOf(["packages/mermaid/src/diagrams/state-v2/x.ts"])).toBe("state-v2");
    expect(isTypeName("flow")).toBe(true);
    expect(isTypeName("flow\n")).toBe(false);
    expect(isTypeName("")).toBe(false);
    expect(toItem({ number: 1, title: "t", createdAt: "2026-01-01T00:00:00Z", files: [hostile], author: "a", mergeable: "MERGEABLE" } as unknown as PullRecord, "08e038d").diagramType).toBe("unknown");
  });

  it("reads the type of the five pull requests that showed unknown, from Langium's paths", () => {
    const cases: [string, string[], string][] = [
      ["7106", [".changeset/lucky-cases-switch.md", "packages/parser/src/language/architecture/architecture.langium", "packages/parser/tests/architecture.test.ts"], "architecture"],
      ["8524", [".changeset/treemap-trailing-whitespace.md", "packages/parser/src/language/treemap/treemap.langium", "packages/parser/tests/treemap.test.ts"], "treemap"],
      ["8831", [".changeset/treemap-trailing-whitespace.md", "packages/parser/src/language/treemap/treemap.langium", "packages/parser/tests/treemap.test.ts"], "treemap"],
      ["8578", [".changeset/radar-keyword-prefixes.md", "docs/syntax/radar.md", "packages/mermaid/src/docs/syntax/radar.md", "packages/parser/src/language/radar/tokenBuilder.ts", "packages/parser/tests/radar.test.ts"], "radar"],
      ["8797", [".changeset/railroad-abnf-terminator.md", "packages/parser/src/language/railroad-abnf/tokenBuilder.ts", "packages/parser/tests/railroad-abnf.test.ts"], "railroad"],
    ];
    for (const [pr, files, type] of cases) expect(diagramTypeOf(files), pr).toBe(type);
  });

  it("reads a Langium test file alone, a dash suffix of an unknown part as nothing, and a v12 folder first", () => {
    expect(diagramTypeOf(["packages/parser/tests/railroad-abnf.test.ts"])).toBe("railroad");
    expect(diagramTypeOf(["packages/parser/tests\\pie.test.ts"])).toBe("pie");
    expect(diagramTypeOf(["packages/parser/src/language/nosuch-abnf/a.ts", "packages/parser/tests/nosuch.test.ts", "packages/parser/src/language/common/a.ts"])).toBe("unknown");
    expect(diagramTypeOf(["packages/parser/tests/pie.test.ts", "packages/mermaid/src/diagrams/sankey/x.ts"])).toBe("pie");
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

  it("takes the carried of a proof the port leg wrote itself over the verdict's, for the one-run box", () => {
    expect(recordedChecks(store({ verdict: { carried: true }, port }), item).proofCarried).toBe(true);
    expect(recordedChecks(store({ verdict: { carried: true }, port: { ...port, proofWritten: true, carried: false } }), item).proofCarried).toBe(false);
    expect(recordedChecks(store({ verdict: { carried: false }, port: { ...port, proofWritten: true, carried: true } }), item).proofCarried).toBe(true);
  });

  it("takes the carried recorded with the saved proof file over anything else, so a reset port leg never falls back to the verdict's", () => {
    // Round 1 rewrote the proof after PROOF_WRONG and dropped a value; "Port 6970 again" reset the port leg; round 2 ran no
    // proof step of its own but recorded the saved proof's carried when its port started.
    expect(recordedChecks(store({ verdict: { carried: true }, port: { ...port, proofCarried: false } }), item).proofCarried).toBe(false);
    expect(recordedChecks(store({ verdict: { carried: true }, port: { ...port, proofWritten: true, carried: true, proofCarried: false } }), item).proofCarried).toBe(false);
    expect(recordedChecks(store({ verdict: { carried: false }, port: { ...port, proofCarried: true } }), item).proofCarried).toBe(true);
    // A port leg from before that record still falls back as it did.
    expect(recordedChecks(store({ verdict: { carried: true }, port: { ...port, proofCarried: "yes" } }), item).proofCarried).toBe(true);
  });

  it("records a repair the Reviewer downgraded, and a port that never opened", () => {
    expect(recordedChecks(store({ port, "gate-1": { action: "park", headSha: "a1", examinerPassed: true, reviewerPassed: false, downgraded: true } }), item)).toMatchObject({ reviewerPassed: false, downgraded: true });
    expect(recordedChecks(store({ port: { ready: false, headSha: null, downgraded: true } }), item)).toMatchObject({ headSha: null, examinerPassed: false, downgraded: true });
  });
});

describe("readBack", () => {
  const config = { copy: "fresh-branch/copy", upstream: "u/u", project: "p", issue: 1, pin: "08e038d" };
  const HEAD = "h".repeat(40);
  /** The report of 20 Dec: what it offered, and the head each merge box offered. */
  const last: LastReport = {
    runId: "2026-12-20",
    runDate: "2026-12-20",
    mergeCap: 5,
    mergeCapNext: 8,
    offered: [
      { marker: "2026-12-20:merge:6970", kind: "merge", pr: 6970, headSha: HEAD },
      { marker: "2026-12-20:merge:7311", kind: "merge", pr: 7311, headSha: HEAD },
      { marker: "2026-12-20:merge:7500", kind: "merge", pr: 7500, headSha: HEAD },
      { marker: "2026-12-20:own-merges", kind: "own-merges", pr: null, headSha: null },
      { marker: "2026-12-20:cap", kind: "cap", pr: null, headSha: null },
    ],
  };
  /** The decision issue as gh gave it, its edit history as GraphQL gave it, and the repository as the API gave it. */
  const issueBody = recorded("github-report-issue.json");
  const history = ghIssueHistory(async (args) => (args[1] === "graphql" ? recorded("github-issue-edits.json") : recorded("github-repo.json")));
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

  function deps(open: Record<number, PrInfo>, gate: "OK" | "ERROR", issue: string = issueBody, records: Records = portedBoth, more: Partial<ReadBackDeps> = {}): ReadBackDeps {
    const git = { findPrByHead: async (branch: string) => open[Number(branch.split("/")[1])] ?? null } as unknown as GitOps;
    const sonar = { prAnalysis: async () => ({ key: "1", sha: "s", analysisDate: null, qualityGateStatus: gate }) } as unknown as SonarClient;
    return { tools: async () => issue, reader: reader([pull(6970), pull(7311), pull(7500)]), git, sonar, history, store: storeOf(records), items: [], last, ...more };
  }

  it("counts what the owner ticked on the offered report and reads the gate", async () => {
    const back = await readBack(config, deps({ 6970: info(2), 7311: info(3) }, "OK"));
    expect(back).toMatchObject({ tickedRead: 3, ticksOffered: 5, tickTime: "08:12", raiseCap: true, cap: 8, ownMergesTime: "07:25", ticks: { prs: [6970], oneRunBox: true } });
    expect(back.merges.map((m) => [m.item.pr, m.prNumber, m.headSha, m.candidate.gatePassed])).toEqual([[6970, 2, HEAD, true]]);
    expect(back.merges[0]!.tickTime).toBe("08:12");
    expect(back.record).toMatchObject({ runId: "2026-12-20", runDate: "2026-12-20", owner: "fresh-branch" });
    expect(back.record.offered).toHaveLength(5);
    expect(back.record.ticked).toEqual([
      { marker: "2026-12-20:merge:6970", login: "fresh-branch", time: "2026-12-20T02:42:00Z" },
      { marker: "2026-12-20:own-merges", login: "fresh-branch", time: "2026-12-20T01:55:00Z" },
      { marker: "2026-12-20:cap", login: "fresh-branch", time: "2026-12-20T02:42:00Z" },
    ]);
    expect(back.record.actions.map((a) => [a.action, a.pr, a.taken])).toEqual([["merge", 6970, true], ["own-merges", null, true], ["cap", null, true]]);
  });

  it("ignores a tick by a collaborator and says who made it", async () => {
    const back = await readBack(config, deps({ 6970: info(2), 7311: info(3) }, "OK"));
    expect(back.merges.map((m) => m.item.pr)).not.toContain(7311);
    expect(back.record.ignored).toContainEqual({ marker: "2026-12-20:merge:7311", login: "helper-bob", time: "2026-12-20T02:30:00Z", reason: "helper-bob ticked it, and only fresh-branch counts." });
  });

  it("ignores a tick on an older report's marker and a box typed by hand", async () => {
    const back = await readBack(config, deps({ 6970: info(2) }, "OK"));
    const reasons = Object.fromEntries(back.record.ignored.map((t) => [t.marker, t.reason]));
    expect(reasons["2026-12-19:merge:6970"]).toBe("It was ticked on a report of another run, not the one from 2026-12-20.");
    expect(reasons["2026-12-20:port-anyway:9999"]).toBe("The report from 2026-12-20 did not offer this box.");
    expect(back.portAnyway).toEqual([]);
    expect(back.record.ignored).toHaveLength(3);
  });

  it("counts nothing when no report was recorded as offered", async () => {
    const back = await readBack(config, deps({ 6970: info(2) }, "OK", issueBody, portedBoth, { last: null }));
    expect(back).toMatchObject({ tickedRead: 0, ticksOffered: 0, tickTime: "00:00", merges: [], cap: 5, raiseCap: false, ticks: { prs: [], oneRunBox: false } });
    expect(back.record.ignored).toHaveLength(6);
    expect(back.record.ignored.every((t) => t.reason === "No report was recorded as offered, so no box counts.")).toBe(true);
  });

  it("ignores every tick on a report whose run id was already used, and says so", async () => {
    const back = await readBack(config, deps({ 6970: info(2) }, "OK", issueBody, portedBoth, { consumed: ["2026-12-20"] }));
    expect(back).toMatchObject({ tickedRead: 0, ticksOffered: 5, raiseCap: false, cap: 5, ownMergesTime: null, merges: [], ticks: { prs: [], oneRunBox: false } });
    expect(back.record.ignored.map((t) => t.marker)).toEqual(expect.arrayContaining(["2026-12-20:merge:6970", "2026-12-20:own-merges", "2026-12-20:cap"]));
    expect(back.record.ignored.find((t) => t.marker === "2026-12-20:cap")!.reason).toBe("An earlier run already used the ticks on the report from 2026-12-20, so they do not count again.");
    const other = await readBack(config, deps({ 6970: info(2) }, "OK", issueBody, portedBoth, { consumed: ["2026-12-19"] }));
    expect(other.tickedRead).toBe(3);
  });

  it("ends the one-run box and the cap box with their run: a later report does not carry them on", async () => {
    const later: LastReport = { runId: "2026-12-21", runDate: "2026-12-21", mergeCap: 5, mergeCapNext: 8, offered: [{ marker: "2026-12-21:own-merges", kind: "own-merges", pr: null, headSha: null }, { marker: "2026-12-21:cap", kind: "cap", pr: null, headSha: null }] };
    const back = await readBack(config, deps({ 6970: info(2) }, "OK", issueBody, portedBoth, { last: later }));
    expect(back).toMatchObject({ tickedRead: 0, ticksOffered: 2, cap: 5, raiseCap: false, ownMergesTime: null, merges: [], ticks: { prs: [], oneRunBox: false } });
    expect(back.record.ignored.map((t) => t.marker)).toEqual(expect.arrayContaining(["2026-12-20:own-merges", "2026-12-20:cap"]));
  });

  it("does not merge a tick whose head moved since the report offered it", async () => {
    const back = await readBack(config, deps({ 6970: info(2, "OPEN", "m".repeat(40)) }, "OK"));
    expect(back.merges).toEqual([]);
    expect(back.ticks.prs).toEqual([]);
    expect(back.record.actions[0]).toEqual({ action: "merge", pr: 6970, taken: false, sentence: "6970: the port branch is no longer at the head the report offered, so it was not merged." });
  });

  it("does not merge a tick whose box offered no head", async () => {
    const headless: LastReport = { ...last, offered: last.offered.map((box) => ({ ...box, headSha: null })) };
    const back = await readBack(config, deps({ 6970: info(2) }, "OK", issueBody, portedBoth, { last: headless }));
    expect(back.merges).toEqual([]);
  });

  const retryIssue = JSON.stringify({ body: "- [x] Port 6100 anyway. <!-- fb:2026-12-20:port-anyway:6100 -->\n- [x] Port 7234. <!-- fb:2026-12-20:sweep-port:7234 -->\n- [x] Try 7610 again. <!-- fb:2026-12-20:retry:7610 -->\n- [x] Port 8000 anyway. <!-- fb:2026-12-20:port-anyway:8000 -->" });
  const ownerEdit: IssueEdit = { login: "fresh-branch", editedAt: "2026-12-20T03:00:00Z", body: (JSON.parse(retryIssue) as { body: string }).body };
  const ownerHistory: IssueHistory = { issueEdits: async () => [ownerEdit], repoOwner: async () => "Fresh-Branch" };
  const offeredAll: LastReport = {
    ...last,
    offered: [
      { marker: "2026-12-20:port-anyway:6100", kind: "port-anyway", pr: 6100, headSha: null },
      { marker: "2026-12-20:sweep-port:7234", kind: "sweep-port", pr: 7234, headSha: null },
      { marker: "2026-12-20:retry:7610", kind: "retry", pr: 7610, headSha: null },
      { marker: "2026-12-20:port-anyway:8000", kind: "port-anyway", pr: 8000, headSha: null },
    ],
  };
  const queued = (...prs: number[]): Item[] => prs.map((pr) => toItem(pull(pr), "08e038d"));

  it("queues a tick on a carried item, which tonight's queue lacked before the carry", async () => {
    const issue = JSON.stringify({ body: "- [x] Port 6100 anyway. <!-- fb:2026-12-20:port-anyway:6100 -->\n- [x] Try 8183 again. <!-- fb:2026-12-20:retry:8183 -->" });
    const edit: IssueEdit = { login: "fresh-branch", editedAt: "2026-12-20T03:00:00Z", body: (JSON.parse(issue) as { body: string }).body };
    const owner: IssueHistory = { issueEdits: async () => [edit], repoOwner: async () => "fresh-branch" };
    const offered: LastReport = { ...last, offered: [{ marker: "2026-12-20:port-anyway:6100", kind: "port-anyway", pr: 6100, headSha: null }, { marker: "2026-12-20:retry:8183", kind: "retry", pr: 8183, headSha: null }] };
    const bare = (n: number) => pull(n, { linkedIssues: [] });
    const before = await readBack(config, deps({}, "OK", issue, portedBoth, { history: owner, last: offered, items: [] }));
    expect(before.record.actions[0]!.sentence).toBe("6100: it is not in tonight's queue, so nothing was queued.");
    const carried = await carryOffered(reader([bare(6100), bare(8183)]), "u/u", "08e038d", { pinDate: "2026-01-01T00:00:00Z" }, offered, { items: [], refused: [], total: 0 });
    const back = await readBack(config, deps({}, "OK", issue, portedBoth, { history: owner, last: offered, items: carried.items }));
    expect(back).toMatchObject({ portAnyway: [6100], retries: [8183] });
  });

  it("queues the port and the retry of items in tonight's queue, and says so for the rest", async () => {
    const back = await readBack(config, deps({}, "OK", retryIssue, portedBoth, { history: ownerHistory, last: offeredAll, items: queued(6100, 7234, 7610) }));
    expect(back).toMatchObject({ tickedRead: 4, portAnyway: [6100, 7234], retries: [7610] });
    expect(back.record.actions.map((a) => [a.action, a.pr, a.taken])).toEqual([
      ["port-anyway", 6100, true],
      ["sweep-port", 7234, true],
      ["retry", 7610, true],
      ["port-anyway", 8000, false],
    ]);
    expect(back.record.actions[3]!.sentence).toBe("8000: it is not in tonight's queue, so nothing was queued.");
    expect(back.record.owner).toBe("Fresh-Branch");
  });

  it("2. carries each port-anyway tick as the owner's answer: who, when, the issue, and the question it answers", async () => {
    const records: Records = {
      "6100/verdict": { verdict: "NEEDS_DECISION", reason: "It accepts input v12 rejects (D226)." },
      "7234/verdict": { verdict: "VALID_TO_PORT", reason: "The bug survives." },
      "7234/port": ported(HEAD, { ready: false, headSha: null, decision: "The port needs a decision: It changes a v12 default.", reason: "The port needs a decision: It changes a v12 default." }),
    };
    const back = await readBack(config, deps({}, "OK", retryIssue, records, { history: ownerHistory, last: offeredAll, items: queued(6100, 7234, 7610) }));
    expect(back.answers).toEqual([
      { pr: 6100, login: "fresh-branch", at: "2026-12-20T03:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It accepts input v12 rejects (D226)." },
      { pr: 7234, login: "fresh-branch", at: "2026-12-20T03:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It changes a v12 default." },
    ]);
  });

  it("2. reads the question from the Reviewer's decision, and knows which ports ended NEEDS_DECISION", () => {
    const item = { id: "pr:6970@08e038d" };
    const reviewer = storeOf({ "6970/port": ported(HEAD, { ready: false, headSha: null, downgraded: true, reason: "It contradicts D401." }) });
    expect(portEndedNeedsDecision(reviewer, item)).toBe(true);
    expect(decisionQuestion(reviewer, item)).toBe("It contradicts D401.");
    const plain = storeOf({ "6970/port": ported() });
    expect(portEndedNeedsDecision(plain, item)).toBe(false);
    expect(decisionQuestion(plain, item)).toBe("");
    expect(portEndedNeedsDecision(storeOf({}), item)).toBe(false);
    expect(issueUrl(config)).toBe("https://github.com/fresh-branch/copy/issues/1");
  });

  it("applies a tick only to the upstream head it answered, and says when the pull request changed since", async () => {
    const body = "- [x] Port 6100 anyway. <!-- fb:2026-12-20:port-anyway:6100@08e038d -->\n- [x] Try 7610 again. <!-- fb:2026-12-20:retry:7610@1111111 -->\n- [x] Port 7234. <!-- fb:2026-12-20:sweep-port:7234@1111111 -->";
    const history: IssueHistory = { issueEdits: async () => [{ ...ownerEdit, body }], repoOwner: async () => "fresh-branch" };
    const offered: LastReport = {
      ...last,
      offered: [
        { marker: "2026-12-20:port-anyway:6100@08e038d", kind: "port-anyway", pr: 6100, headSha: null },
        { marker: "2026-12-20:retry:7610@1111111", kind: "retry", pr: 7610, headSha: null },
        { marker: "2026-12-20:sweep-port:7234@1111111", kind: "sweep-port", pr: 7234, headSha: null },
      ],
    };
    // Tonight's items carry the head 08e038d: 7610 and 7234 were pushed to after the report.
    const back = await readBack(config, deps({}, "OK", JSON.stringify({ body }), portedBoth, { history, last: offered, items: queued(6100, 7234, 7610) }));
    expect(back).toMatchObject({ tickedRead: 3, portAnyway: [6100], retries: [] });
    expect(back.notes).toEqual(["7610 changed since you ticked it; its new head is judged first.", "7234 changed since you ticked it; its new head is judged first."]);
    expect(back.record.actions.map((a) => [a.action, a.pr, a.taken])).toEqual([
      ["port-anyway", 6100, true],
      ["retry", 7610, false],
      ["sweep-port", 7234, false],
    ]);
  });

  it("reads the ticks of a report that could not be read, from the newest revision of the body that carries its boxes", async () => {
    const old = "- [x] Try 7610 again. <!-- fb:2026-12-19:retry:7610@08e038d -->";
    const unread: LastReport = { runId: "2026-12-19", runDate: "2026-12-19", mergeCap: 5, mergeCapNext: 8, offered: [{ marker: "2026-12-19:retry:7610@08e038d", kind: "retry", pr: 7610, headSha: null }] };
    const edits: IssueEdit[] = [
      // Newest first, as GitHub lists them: the 20 Dec report replaced the 19 Dec one, which the owner had ticked.
      { login: "fresh-branch", editedAt: "2026-12-20T02:00:00Z", body: "- [ ] Raise it. <!-- fb:2026-12-20:cap -->" },
      { login: "fresh-branch", editedAt: "2026-12-19T05:00:00Z", body: old },
      { login: "fresh-branch", editedAt: "2026-12-19T02:00:00Z", body: old.replace("[x]", "[ ]") },
    ];
    const history: IssueHistory = { issueEdits: async () => edits, repoOwner: async () => "fresh-branch" };
    const current = JSON.stringify({ body: "- [ ] Raise it. <!-- fb:2026-12-20:cap -->" });
    const back = await readBack(config, deps({}, "OK", current, portedBoth, { history, last, unread: [unread], items: queued(7610) }));
    expect(back).toMatchObject({ tickedRead: 1, retries: [7610] });
    expect(back.record.alsoRead).toEqual(["2026-12-19"]);
    expect(back.record.ticked).toEqual([{ marker: "2026-12-19:retry:7610@08e038d", login: "fresh-branch", time: "2026-12-19T05:00:00Z" }]);
    // A report already used, or one with no revision left in the history, adds nothing.
    expect((await readBack(config, deps({}, "OK", current, portedBoth, { history, last, unread: [unread], consumed: ["2026-12-19"], items: queued(7610) }))).retries).toEqual([]);
    const none = await readBack(config, deps({}, "OK", current, portedBoth, { history, last, unread: [{ ...unread, runId: "2026-12-01" }], items: queued(7610) }));
    expect(none).toMatchObject({ tickedRead: 0, record: { alsoRead: ["2026-12-01"] } });
  });

  it("5. merges a port ticked on two reports once, at the time of its first tick", async () => {
    const merge19 = "- [x] Merge 6970. <!-- fb:2026-12-19:merge:6970 -->";
    const merge20 = "- [x] Merge 6970. <!-- fb:2026-12-20:merge:6970 -->";
    const unread: LastReport = { runId: "2026-12-19", runDate: "2026-12-19", mergeCap: 5, mergeCapNext: 8, offered: [{ marker: "2026-12-19:merge:6970", kind: "merge", pr: 6970, headSha: HEAD }] };
    const edits: IssueEdit[] = [
      // Newest first: the owner ticked Merge 6970 on the 19 Dec report, which could not be read, and again on 20 Dec.
      { login: "fresh-branch", editedAt: "2026-12-21T03:00:00Z", body: merge20 },
      { login: "fresh-branch", editedAt: "2026-12-20T14:00:00Z", body: merge20.replace("[x]", "[ ]") },
      { login: "fresh-branch", editedAt: "2026-12-20T02:00:00Z", body: merge19 },
      { login: "fresh-branch", editedAt: "2026-12-19T14:00:00Z", body: merge19.replace("[x]", "[ ]") },
    ];
    const history: IssueHistory = { issueEdits: async () => edits, repoOwner: async () => "fresh-branch" };
    const back = await readBack(config, deps({ 6970: info(2) }, "OK", JSON.stringify({ body: merge20 }), portedBoth, { history, last, unread: [unread] }));
    expect(back.record.ticked.map((t) => t.marker)).toEqual(["2026-12-20:merge:6970", "2026-12-19:merge:6970"]);
    expect(back.merges.map((m) => m.item.pr)).toEqual([6970]);
    expect(back.ticks.prs).toEqual([6970]);
    expect(back.merges[0]!.tickTime).toBe("07:30");
    expect(back.record.actions.filter((a) => a.action === "merge")).toHaveLength(1);
  });

  it("does not reset a retry for an item that is not in tonight's queue", async () => {
    const back = await readBack(config, deps({}, "OK", retryIssue, portedBoth, { history: ownerHistory, last: offeredAll, items: [] }));
    expect(back.retries).toEqual([]);
    expect(back.record.actions.find((a) => a.action === "retry")).toMatchObject({ taken: false, sentence: "7610: it is not in tonight's queue, so nothing was reset." });
  });

  it("raises the cap to the figure the box offered, not by a fixed step", async () => {
    const cap = JSON.stringify({ body: "- [x] Raise it. <!-- fb:2026-12-20:cap -->" });
    const edit: IssueEdit = { login: "fresh-branch", editedAt: "2026-12-20T03:00:00Z", body: "- [x] Raise it. <!-- fb:2026-12-20:cap -->" };
    const back = await readBack(config, deps({}, "OK", cap, portedBoth, { history: { issueEdits: async () => [edit], repoOwner: async () => "fresh-branch" }, last: { ...last, mergeCap: 8, mergeCapNext: 11 } }));
    expect(back).toMatchObject({ raiseCap: true, cap: 11 });
  });

  it("names no cap when the box was never ticked", async () => {
    const back = await readBack(config, deps({}, "OK", JSON.stringify({ body: "- [ ] Raise it. <!-- fb:2026-12-20:cap -->" })));
    expect(back).toMatchObject({ raiseCap: false, cap: 5, tickedRead: 0, ticksOffered: 5 });
    expect(back.record.owner).toBeNull();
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

  it("keeps checks red for a head the recorded Examiner and Reviewer never saw", async () => {
    const unseen = await readBack(config, deps({ 6970: info(2, "OPEN", HEAD) }, "OK", undefined, { "6970/port": ported("a".repeat(40)), "6970/verdict": { carried: true } }));
    expect(unseen.merges[0]!.headSha).toBe(HEAD);
    expect(unseen.merges[0]!.candidate.checksGreen).toBe(false);
  });

  it("copes with an issue that has no body", async () => {
    const back = await readBack(config, deps({}, "OK", "{}"));
    expect(back).toMatchObject({ tickedRead: 0, ticksOffered: 5, tickTime: "00:00", merges: [] });
  });

  it("offers a port this run made to the one-run box at the head GitHub reports now", async () => {
    const item = toItem(pull(6970), "08e038d");
    const tick = await ownMergeTick(config, deps({ 6970: info(2, "OPEN", HEAD) }, "OK"), item, "07:25");
    expect(tick).toMatchObject({ prNumber: 2, headSha: HEAD, tickTime: "07:25", candidate: { pr: 6970, gatePassed: true, proofCarried: true, checksGreen: true } });
    expect(await ownMergeTick(config, deps({ 6970: info(2, "MERGED") }, "OK"), item, "07:25")).toBeNull();
    expect(await ownMergeTick(config, deps({}, "OK"), item, "07:25")).toBeNull();
  });
});

describe("resetAttempts", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fresh-branch-reset-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const record = (item: string, leg: string, over: Partial<LegRecord> = {}): LegRecord => ({
    legId: `${item}/${leg}`, item, leg, status: "finished", input: {}, checkpoint: null, output: {}, starts: {}, inflightStep: null, updatedAt: "2026-12-20T01:00:00.000Z", ...over,
  });
  const A = "pr:6970@08e038d";
  const B = "pr:7311@08e038d";

  it("1. forgets the item's port, gate and merge legs, moves it to its next round and zeroes the verdict's counts", () => {
    const store = fileCheckpointStore(dir);
    store.save(record(A, "verdict", { output: { toPort: true }, failures: 1 }));
    store.save(record(A, "port", { output: { ready: true } }));
    store.save(record(A, "gate-1", { output: { action: "pass" } }));
    store.save(record(A, "merge", { output: { merged: false, reason: "conflict" } }));
    store.save(record(A, "merge-2", { status: "parked", failures: 3 }));
    store.save(record(B, "port", { status: "parked" }));
    expect(resetAttempts(store, 6970).sort()).toEqual([`${A}/gate-1`, `${A}/merge`, `${A}/merge-2`, `${A}/port`]);
    expect(store.load(`${A}/verdict`)).toMatchObject({ round: 2, failures: 0, wasted: {} });
    expect(store.load(`${B}/port`)).not.toBeNull();
    // A second tick on a later night moves it on again.
    store.save(record(A, "port", { status: "parked" }));
    expect(resetAttempts(store, 6970)).toEqual([`${A}/port`]);
    expect(store.load(`${A}/verdict`)?.round).toBe(3);
  });

  it("forgets a parked verdict without a new round, and does nothing for an item with no records", () => {
    const store = fileCheckpointStore(dir);
    store.save(record(A, "verdict", { status: "parked" }));
    expect(resetAttempts(store, 6970)).toEqual([`${A}/verdict`]);
    expect(resetAttempts(store, 1)).toEqual([]);
    expect(store.list()).toEqual([]);
  });

  it("forgets a verdict no test could check, so Try again runs the verdict leg again, and keeps one with a verdict", () => {
    const store = fileCheckpointStore(dir);
    store.save(record(A, "verdict", { output: { verdict: null, reason: "The contributor's test did not finish in 10 minutes on v13, so it was not checked.", checked: false, toPort: false } }));
    store.save(record(B, "verdict", { output: { verdict: "VALID_TO_PORT", toPort: true } }));
    expect(resetAttempts(store, 6970)).toEqual([`${A}/verdict`]);
    expect(resetAttempts(store, 7311)).toEqual([]);
    expect(store.load(`${B}/verdict`)).not.toBeNull();
  });
});
