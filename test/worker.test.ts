import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import type { CheckpointStore } from "../src/checkpoints.js";
import { appendLine, createMemoryStore, readLedger } from "../src/ledger.js";
import type { LedgerStore } from "../src/ledger.js";
import { LegStopped, NOT_CHECKED, NOT_JUDGED, NO_FAILING_PROOF, TEST_TIMED_OUT } from "../src/legs.js";
import { portAgainForAnswers, resetAttempts } from "../src/queue.js";
import { accountTime } from "../src/timeStates.js";
import { itemMerged, itemRound, oldestFirst, runNight } from "../src/worker.js";
import type { NightOptions } from "../src/worker.js";
import { notCheckedSentence } from "../src/worker.js";
import { LONG, grows } from "./fast.js";

describe("notCheckedSentence", () => {
  it("ends Tirion's reason with one full stop as before, and is quick on a long run of spaces", () => {
    expect(notCheckedSentence({ pr: 7155 }, { reading: { verdict: "VALID_TO_PORT", reason: " it is fine. . " } })).toBe("7155: not checked. No test could run. Tirion's reading: VALID_TO_PORT, it is fine.");
    expect(notCheckedSentence({ pr: 7155 }, { reading: { verdict: "VALID_TO_PORT", reason: " . " } })).toBe("7155: not checked. No test could run. Tirion's reading: VALID_TO_PORT.");
    const value = grows((n) => notCheckedSentence({ pr: 7155 }, { reading: { verdict: "VALID_TO_PORT", reason: `a${" .".repeat(n)}x` } }));
    expect(value).toContain(`a${" .".repeat(LONG)}x.`);
  });

  it("says why when the tests ran and showed nothing, in place of 'No test could run.'", () => {
    const reading = { verdict: "VALID_TO_PORT" as const, reason: "it hangs" };
    expect(notCheckedSentence({ pr: 7003 }, { reading, reason: "Every test was skipped, so none ran." })).toBe("7003: not checked. Every test was skipped, so none ran. Tirion's reading: VALID_TO_PORT, it hangs.");
    expect(notCheckedSentence({ pr: 7003 }, { reading, reason: "" })).toBe("7003: not checked. No test could run. Tirion's reading: VALID_TO_PORT, it hangs.");
  });
});
import { NightEnded, ParkItem, ReviewerStopped, TirionStopped } from "../src/failures.js";
import { legId } from "../src/legs.js";
import { killAtStep, stepStarts } from "../src/timer.js";
import { FakeClock, FakeCrew, SimulatedKill } from "./fakeCrew.js";
import type { Failure } from "./fakeCrew.js";
import { NEW_ISSUES_GATE, OK_GATE } from "./fakeCrew.js";
import { END, ITEMS, MERGE_ITEM, MERGE_TICK, START, scripts } from "./nightFixture.js";
import { readFileSync } from "node:fs";
import { renderIssue, summarise } from "../src/report.js";
import type { RunContext } from "../src/report.js";
import type { MergeTick } from "../src/worker.js";
import type { GateReading, Item, PortOutput } from "../src/legs.js";
import { storedItems } from "../src/storeFacts.js";

let root = "";
let store: CheckpointStore;
let ledger: LedgerStore;
let clock: FakeClock;
let crew: FakeCrew;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-worker-"));
  store = fileCheckpointStore(stateDir(root));
  ledger = createMemoryStore();
  clock = new FakeClock(START);
  crew = new FakeCrew(clock, { ...scripts(), [MERGE_ITEM.pr]: { verdict: "VALID_TO_PORT", reason: "", base: "fail" } });
  crew.seedPr(MERGE_TICK.prNumber, MERGE_TICK.headSha, `port/${MERGE_ITEM.pr}`);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const options = (more: Partial<NightOptions> = {}): NightOptions => ({
  items: ITEMS,
  merges: [MERGE_TICK],
  ticks: { prs: [MERGE_ITEM.pr], oneRunBox: false },
  mergeCap: 5,
  endAt: new Date(END),
  stopNewPortsMin: 30,
  ...more,
});
const night = (more?: Partial<NightOptions>) => runNight({ crew, store, ledger, clock }, options(more));
const kinds = () => readLedger(ledger.read()).filter((l) => l.kind !== "bar" && l.kind !== "state").map((l) => `${l.kind} ${l.item ?? "-"}`);

describe("oldestFirst", () => {
  it("orders by the date the pull request was opened", () => {
    expect(oldestFirst(ITEMS).map((i) => i.pr)).toEqual([6100, 6970, 7311]);
  });
});

describe("runNight", () => {
  it("runs a night of three items to the end, merges first, oldest first", async () => {
    const summary = await night();
    expect(summary.phases).toEqual({ "pr:6100@08e038d": "done:verdict", "pr:6970@08e038d": "done:passed", "pr:7311@08e038d": "done:passed" });
    expect(summary.notReached).toEqual([]);
    expect(summary.merged).toBe(1);
    expect(summary.resumed).toEqual([]);
    expect(summary.legsRun).toEqual([
      "pr:7998@08e038d/merge",
      "pr:6100@08e038d/verdict",
      "pr:6970@08e038d/verdict",
      "pr:6970@08e038d/port",
      "pr:7311@08e038d/verdict", // runs while 6970's port waits on CI and SonarQube
      "pr:6970@08e038d/gate-1",
      "pr:7311@08e038d/port",
      "pr:7311@08e038d/gate-1",
      "pr:7311@08e038d/gate-2",
    ]);
    expect(kinds()).toEqual([
      "merged pr:7998@08e038d",
      "verdict pr:6100@08e038d",
      "base.run pr:6970@08e038d",
      "verdict pr:6970@08e038d",
      "port.ready pr:6970@08e038d",
      "base.run pr:7311@08e038d",
      "verdict pr:7311@08e038d",
      "gate.passed pr:6970@08e038d",
      "port.ready pr:7311@08e038d",
      "gate.failed pr:7311@08e038d",
      "gate.passed pr:7311@08e038d",
      "run.end -",
    ]);
    expect([crew.count("commit"), crew.count("push"), crew.count("open_pr"), crew.count("merge"), crew.count("issue_edit")]).toEqual([3, 3, 2, 1, 1]);
    // Gate results are read once a minute while nothing else can run.
    expect(crew.clock.sleeps.every((ms) => ms === 60_000)).toBe(true);
    expect(crew.clock.sleeps.length).toBeGreaterThan(0);
  });

  it("writes valid ledger lines whose time states add up to the run", async () => {
    await night();
    const lines = readLedger(ledger.read());
    expect(lines.length).toBe(ledger.read().trim().split("\n").length); // no repeats, none refused
    const account = accountTime(lines, START, clock.now());
    const total = Object.values(account.total).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo((clock.ms - Date.parse(START)) / 60_000);
    expect(account.total.tirion).toBeGreaterThan(0);
    expect(account.total.waiting).toBeGreaterThan(0);
    const end = lines.at(-1)!;
    expect(end.sentence).toMatch(/^Ended \d\d:\d\d\. 0 not reached\.$/);
    expect(lines.find((l) => l.kind === "merged")?.sentence).toBe("7998 merged here. You ticked it at 08:12.");
    expect(lines.find((l) => l.kind === "gate.failed")?.sentence).toBe("7311: SonarQube failed it on new issues (2, needs 0).");
    expect(lines.filter((l) => l.kind === "verdict").map((l) => l.loud)).toEqual([true, true, false]);
  });

  it("stops starting new ports near the end and counts the items it never reached", async () => {
    const summary = await night({ endAt: new Date(Date.parse(START) + 50 * 60_000), merges: [] });
    expect(summary.legsRun.some((id) => id.endsWith("/port"))).toBe(false);
    expect(summary.phases["pr:6970@08e038d"]).toBe("port");
    expect(crew.count("push")).toBe(0);
    expect(kinds().at(-1)).toBe("run.end -");
  });

  it("leaves an item waiting when the night ends before its gate result", async () => {
    crew.gateDelayMinutes = 600;
    // The night ends less than 90 minutes after the push, so SonarQube's time is not used up.
    const endAt = new Date(Date.parse(START) + 100 * 60_000);
    const summary = await night({ items: [ITEMS[2]!], merges: [], endAt });
    expect(summary.phases["pr:6970@08e038d"]).toBe("wait");
    expect(clock.ms).toBeGreaterThanOrEqual(endAt.getTime());
  });

  it("holds back merges past the cap", async () => {
    const summary = await night({ items: [], mergeCap: 0 });
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
    expect(kinds()).toEqual(["cap.reached -", "run.end -"]);
  });

  it("resumes after a kill just after a push, without repeating a finished step or a side effect", async () => {
    crew.kill = { at: "push", when: "after", nth: 1 };
    const error = await night().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LegStopped);
    expect((error as LegStopped).legId).toBe("pr:6970@08e038d/port");
    const tirionBefore = crew.tirionCalls.map((c) => c.key);

    const summary = await night(); // a new runner on the same store, ledger and world
    expect(summary.resumed).toEqual(["pr:6970@08e038d/port"]);
    expect(summary.legsRun[0]).toBe("pr:6970@08e038d/port");
    expect(summary.legsRun).not.toContain("pr:7998@08e038d/merge");
    expect(summary.legsRun).not.toContain("pr:6970@08e038d/verdict");
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:passed");

    const keys = crew.tirionCalls.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length); // no Tirion call ran twice
    expect(keys.slice(0, tirionBefore.length)).toEqual(tirionBefore);
    expect([crew.count("commit"), crew.count("push"), crew.count("open_pr"), crew.count("merge"), crew.count("issue_edit")]).toEqual([3, 3, 2, 1, 1]);
    expect(kinds().filter((k) => k.startsWith("resume"))).toEqual(["resume pr:6970@08e038d"]);
    expect(kinds().filter((k) => k.startsWith("merged"))).toHaveLength(1);
  });

  it("resumes after a kill before the Examiner without running the port's Tirion call again", async () => {
    crew.kill = { at: "examine", when: "before", nth: 1 };
    await expect(night()).rejects.toThrow(/simulated kill before examine/);
    await night();
    expect(crew.calls.filter((c) => c === "port 6970")).toHaveLength(1);
    expect(crew.calls.filter((c) => c === "examine 6970")).toHaveLength(1);
    expect(crew.count("open_pr")).toBe(2);
  });

  it("names the Examiner's failed check and its reason when it blocks a port", async () => {
    crew.scripts[7311] = { ...crew.scripts[7311]!, green: false };
    await night({ merges: [] });
    const blocked = readLedger(ledger.read()).find((l) => l.kind === "examiner.blocked")!;
    expect(blocked.sentence).toBe("7311: blocked by the Examiner's render comparison check. Two fixtures changed outside the diagram type.");
    expect(blocked.sentence).not.toMatch(/0 fixtures changed outside/);
    expect(blocked.data).toMatchObject({ check: "render comparison", reason: "Two fixtures changed outside the diagram type." });
  });

  it("1, 3. replays the fourth run (7513): a port the Examiner blocks goes back once, is parked, and its skipped steps write no bars", async () => {
    crew.scripts[7311] = { ...crew.scripts[7311]!, green: false };
    const summary = await night({ merges: [] });
    const lines = readLedger(ledger.read()).filter((l) => l.item === "pr:7311@08e038d" && l.leg.endsWith("/port"));
    const bars = lines.filter((l) => l.kind === "bar").map((l) => `${l.data.action} ${l.data.step}`);
    expect(bars).toEqual(["start port", "stop port", "start examine", "stop examine", "start send_back", "stop send_back", "start re_examine", "stop re_examine"]);
    for (const step of ["review", "re_review", "commit", "push", "open_pr"]) expect(bars.some((b) => b.endsWith(` ${step}`))).toBe(false);
    // No Reviewer ran, so the worker never entered the review time state for it.
    expect(lines.some((l) => l.kind === "state" && l.data.state === "review")).toBe(false);
    expect(lines.filter((l) => l.kind !== "bar" && l.kind !== "state").map((l) => l.kind)).toEqual(["examiner.sent_back", "examiner.blocked", "item.parked"]);
    expect(lines.find((l) => l.kind === "examiner.sent_back")?.sentence).toBe("7311: sent back to the Porter once. Two fixtures changed outside the diagram type.");
    expect(lines.find((l) => l.kind === "item.parked")?.sentence).toBe("7311: parked at port (re_examine). Two fixtures changed outside the diagram type.");
    expect(summary.parked).toEqual(["pr:7311@08e038d/port"]);
    expect(summary.phases["pr:7311@08e038d"]).toBe("done:parked");
    expect(crew.released.filter((r) => r.endsWith("7311"))).toEqual(["verdict 7311", "verdict 7311", "port 7311"]);

    // The kill timer watching for the push of this item finds no start, so it kills nothing.
    const text = `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
    expect(stepStarts(text, ["commit", "push", "open_pr"])).toBe(0);
    const killed: number[] = [];
    const witness = await killAtStep(
      { kill: (pid) => void killed.push(pid), append: () => undefined, now: () => clock.now(), readLedger: () => text, sleep: async () => undefined, workerPid: () => 42, commandOf: () => "node /cli.js worker", program: "/cli.js" },
      "/witness.jsonl",
      ["push"],
      { pollMs: 1, timeoutMs: 0 },
    );
    expect(witness).toBeNull();
    expect(killed).toEqual([]);
  });

  it("writes one examiner.check line for each check the Examiner reports, with its result and seconds", async () => {
    crew.scripts[7311] = {
      ...crew.scripts[7311]!,
      checks: [
        { check: "types", result: "pass", seconds: 41.5, sentence: "The types check found nothing the pin did not have." },
        { check: "fixtures outside the type", result: "blocked", seconds: 0, sentence: "1 fixtures changed outside flowchart: a.svg.", data: { count: 1, files: ["a.svg"] } },
      ],
    };
    await night({ merges: [] });
    const lines = readLedger(ledger.read()).filter((l) => l.kind === "examiner.check" && l.leg.endsWith("/port"));
    expect(lines.map((l) => l.data.check)).toEqual(["types", "fixtures outside the type"]);
    expect(lines[0]).toMatchObject({ role: "Examiner", loud: false, sentence: "7311: The types check found nothing the pin did not have. It took 41.5 seconds.", data: { result: "pass", seconds: 41.5 } });
    expect(lines[1]!.data).toMatchObject({ result: "blocked", count: 1, files: ["a.svg"] });
  });

  it("resumes a merge leg killed after the merge without merging again", async () => {
    crew.kill = { at: "merge", when: "after" };
    await expect(night({ items: [] })).rejects.toBeInstanceOf(LegStopped);
    const summary = await night({ items: [] });
    expect(summary.resumed).toEqual(["pr:7998@08e038d/merge"]);
    expect(summary.merged).toBe(1);
    expect(crew.count("merge")).toBe(1);
    expect(crew.count("issue_edit")).toBe(1);
  });
});

const lines = (kind: string) => readLedger(ledger.read()).filter((l) => l.kind === kind);

describe("item failures", () => {
  it("tries a failing leg again twice, then parks the item and goes on with the night", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new Error("The worktree is broken. Nothing else."), times: 99 }];
    const logs: string[] = [];
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ merges: [] }));
    expect(crew.calls.filter((c) => c === "propose 6100")).toHaveLength(3);
    expect(summary.parked).toEqual(["pr:6100@08e038d/verdict"]);
    expect(summary.phases["pr:6100@08e038d"]).toBe("done:parked");
    expect(summary.phases["pr:7311@08e038d"]).toBe("done:passed");
    const parked = lines("item.parked");
    expect(parked).toHaveLength(1);
    expect(parked[0]!.data).toMatchObject({ leg_id: "pr:6100@08e038d/verdict", reason: "The worktree is broken." });
    expect(parked[0]!.sentence).toBe("6100: parked at verdict (propose). The worktree is broken.");
    expect(logs.filter((l) => l.includes("so it runs again"))).toHaveLength(2);
    expect(store.load("pr:6100@08e038d/verdict")).toMatchObject({ status: "parked", failures: 3 });
  });

  it("never runs a parked leg again on the next start", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new Error("Broken."), times: 99 }];
    await night({ merges: [] });
    const calls = crew.calls.filter((c) => c === "propose 6100").length;
    const summary = await night({ merges: [] });
    expect(crew.calls.filter((c) => c === "propose 6100")).toHaveLength(calls);
    expect(summary.phases["pr:6100@08e038d"]).toBe("done:parked");
  });

  it("counts the tries across restarts", async () => {
    crew.failures = [{ call: "port 6970", error: () => new Error("Tirion wrote nothing."), times: 1 }];
    crew.kill = { at: "examine", when: "before", nth: 1 };
    const error = await night({ merges: [] }).catch((e: unknown) => e);
    expect((error as LegStopped).failure).toBeInstanceOf(SimulatedKill);
    expect(store.load("pr:6970@08e038d/port")?.failures).toBe(1);

    crew.failures = [{ call: "examine 6970", error: () => new Error("The test runner crashed."), times: 99 }];
    const summary = await night({ merges: [] });
    expect(crew.calls.filter((c) => c === "examine 6970")).toHaveLength(2);
    expect(summary.parked).toEqual(["pr:6970@08e038d/port"]);
    expect(lines("item.parked")[0]!.data).toMatchObject({ reason: "The test runner crashed." });
  });

  it("ends the night with an error only for a whole-night cause", async () => {
    crew.kill = { at: "baseRun", when: "before" };
    await expect(night({ merges: [] })).rejects.toBeInstanceOf(LegStopped);
    expect(lines("item.parked")).toEqual([]);
  });
});

describe("worktrees removed when done", () => {
  it("removes each verdict worktree after its verdict leg and each port worktree after its gate passed", async () => {
    await night({ merges: [] });
    expect(crew.released.filter((r) => r.startsWith("verdict")).sort()).toEqual(["verdict 6100", "verdict 6970", "verdict 7311"]);
    expect(crew.released.filter((r) => r.startsWith("port")).sort()).toEqual(["port 6970", "port 7311"]);
    expect(crew.released.indexOf("verdict 6970")).toBeLessThan(crew.released.indexOf("port 6970"));
  });

  it("also removes the verdict worktree a port-anyway's Proof step made", async () => {
    crew.scripts[6100] = { verdict: "NEEDS_DECISION", reason: "Needs a person.", base: "fail" };
    await night({ merges: [], portAnyway: [6100] });
    expect(crew.released.filter((r) => r === "verdict 6100")).toHaveLength(2);
    expect(crew.calls).toContain("proof 6100");
  });

  it("keeps the port worktree through a hand-back and removes it when the gate passes", async () => {
    crew.scripts[6970] = { ...crew.scripts[6970]!, gates: [NEW_ISSUES_GATE, OK_GATE] };
    await night({ merges: [] });
    expect(crew.released.filter((r) => r === "port 6970")).toHaveLength(1);
    expect(lines("gate.failed").length).toBeGreaterThan(0);
    expect(lines("gate.passed").length).toBeGreaterThan(0);
  });

  it("removes the port worktree when the port was never pushed", async () => {
    crew.scripts[7311] = { ...crew.scripts[7311]!, review: "decision" };
    const summary = await night({ merges: [] });
    expect(summary.phases["pr:7311@08e038d"]).toBe("done:not_ready");
    expect(crew.released).toContain("port 7311");
  });

  it("removes both worktrees of a parked item", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new Error("Broken."), times: 99 }];
    await night({ merges: [] });
    expect(crew.released).toContain("verdict 6100");
    expect(crew.released).toContain("port 6100");
  });

  it("removes the port worktree when the gate result cannot be read and the item is parked", async () => {
    crew.failures = [{ call: "gate 6970", error: () => new Error("Sonar broke."), times: 99 }];
    const summary = await night({ merges: [] });
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:parked");
    expect(crew.released).toContain("port 6970");
  });

  it("removes nothing when the night runs out during a leg", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new TirionStopped("window_limit", "Usage limit.", null), times: 99 }];
    await night({ merges: [], endAt: new Date(Date.parse(START) + 60 * 60_000) });
    expect(crew.released).not.toContain("verdict 6100");
  });
});

describe("nights that share one store", () => {
  const DAY = 24 * 60 * 60_000;
  /** The next night: the same store and world, a new ledger, the clock at the next evening. */
  const nextNight = (): void => {
    ledger = createMemoryStore();
    clock.ms = Date.parse(START) + DAY;
  };
  const night2 = (more: Partial<NightOptions> = {}) => night({ endAt: new Date(Date.parse(END) + DAY), ...more });

  it("night 2 neither redoes a finished verdict nor touches a pushed port", async () => {
    const first = await night();
    expect(Object.values(first.phases)).toEqual(["done:verdict", "done:passed", "done:passed"]);
    const effects = [...crew.effects];
    const tirion = crew.tirionCalls.length;
    const calls = crew.calls.length;
    const remote = new Map(crew.remote);

    nextNight();
    const second = await night2();
    expect(second.legsRun).toEqual([]);
    expect(second.phases).toEqual(first.phases);
    expect(crew.tirionCalls).toHaveLength(tirion);
    expect(crew.calls.slice(calls)).toEqual([]);
    expect(crew.effects).toEqual(effects); // no commit, push, pull request, merge or issue edit
    expect(crew.remote).toEqual(remote);
    expect(kinds()).toEqual(["run.end -"]);
  });

  it("gives an item new legs when its upstream head changed, and keeps the old ones", async () => {
    const item = ITEMS.find((i) => i.pr === 6100)!;
    await night({ items: [item], merges: [] });
    nextNight();
    const moved = { ...item, id: "pr:6100@1111111" };
    const second = await night2({ items: [moved], merges: [] });
    expect(second.legsRun).toEqual(["pr:6100@1111111/verdict"]);
    expect(store.load("pr:6100@08e038d/verdict")?.status).toBe("finished");
  });

  it("picks up first a gate wait that night 1 left open, even when the queue no longer lists it", async () => {
    crew.gateDelayMinutes = 600;
    const first = await night({ items: [ITEMS[2]!], merges: [], endAt: new Date(Date.parse(START) + 100 * 60_000) });
    expect(first.phases["pr:6970@08e038d"]).toBe("wait");
    const pushes = crew.count("push");

    nextNight();
    crew.gateDelayMinutes = 8;
    const second = await night2({ items: ITEMS.filter((i) => i.pr !== 6970), merges: [] });
    expect(second.legsRun[0]).toBe("pr:6970@08e038d/gate-1");
    expect(second.phases["pr:6970@08e038d"]).toBe("done:passed");
    expect(second.notReached).toEqual([]);
    expect(crew.calls.filter((c) => c === "propose 6970")).toHaveLength(1);
    expect(crew.calls.filter((c) => c === "port 6970")).toHaveLength(1);
    // Only 7311's port and its repair; 6970's pushed port is left as it is.
    expect(crew.effects.filter((e) => e.kind === "push").slice(pushes).every((e) => e.detail.startsWith("port/7311@"))).toBe(true);
    expect(crew.count("push")).toBe(pushes + 2);
  });

  it("reads next night the gate of a port the owner forced, whatever the verdict, even without tonight's tick", async () => {
    const held = ITEMS.find((i) => i.pr === 6100)!; // its verdict says not to port
    crew.scripts[held.pr] = { ...crew.scripts[held.pr]!, gates: [OK_GATE] };
    crew.gateDelayMinutes = 600;
    const first = await night({ items: [held], merges: [], portAnyway: [held.pr], endAt: new Date(Date.parse(START) + 100 * 60_000) });
    expect(first.phases[held.id]).toBe("wait");

    nextNight();
    crew.gateDelayMinutes = 8;
    const second = await night2({ items: [held], merges: [] });
    expect(second.legsRun[0]).toBe(`${held.id}/gate-1`);
    expect(second.phases[held.id]).toBe("done:passed");
    expect(crew.calls.filter((c) => c === "port 6100")).toHaveLength(1);
  });

  it("ports again on a Try N again tick an item the owner forced on an earlier night", async () => {
    const held = ITEMS.find((i) => i.pr === 6100)!;
    crew.scripts[held.pr] = { ...crew.scripts[held.pr]!, greens: [false] };
    const first = await night({ items: [held], merges: [], portAnyway: [held.pr] });
    expect(first.phases[held.id]).toBe("done:parked");
    const ports = crew.calls.filter((c) => c === "port 6100").length;

    nextNight();
    crew.scripts[held.pr] = { ...crew.scripts[held.pr]!, greens: [true] };
    resetAttempts(store, held.pr);
    const second = await night2({ items: [held], merges: [] });
    expect(second.legsRun).toContain(`${held.id}/port`);
    expect(crew.calls.filter((c) => c === "port 6100").length).toBeGreaterThan(ports);
    expect(second.phases[held.id]).not.toBe("done:verdict");
  });

  it("parks the item when the port branch on the copy has a commit that is not ours, and never forces", async () => {
    crew.pushForeign("port/6970", "f".repeat(40));
    const summary = await night({ items: [ITEMS[2]!], merges: [] });
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:parked");
    expect(crew.count("push")).toBe(0);
    expect(crew.count("open_pr")).toBe(0);
    expect(crew.remote.get("port/6970")).toBe("f".repeat(40));
    const parked = lines("item.parked");
    expect(parked).toHaveLength(1);
    expect(parked[0]!.sentence).toBe("6970: parked at port (push). Someone else pushed to port/6970.");
    expect(store.load("pr:6970@08e038d/port")?.failures).toBeUndefined(); // parked at once, not tried again
  });

  it("parks an item at once when its test runner is not found in the worktree", async () => {
    crew.failures = [{ call: "examine 6970", error: () => new ParkItem("The test runner was not found in the worktree."), times: 99 }];
    const summary = await night({ items: [ITEMS[2]!], merges: [] });
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:parked");
    expect(crew.calls.filter((c) => c === "examine 6970")).toHaveLength(1);
    expect(lines("item.parked")[0]!.data).toMatchObject({ reason: "The test runner was not found in the worktree." });
  });
});

describe("gate reads that fail", () => {
  const one = () => ({ items: [ITEMS[2]!], merges: [] });

  it("waits through a network failure, 30 s doubling, and reads again with one network.wait line", async () => {
    crew.failures = [{ call: "gate 6970", error: () => new Error("gh: HTTP 502 Bad Gateway"), times: 3 }];
    const logs: string[] = [];
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options(one()));
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:passed");
    expect(logs.filter((l) => l.includes("could not reach the network"))).toHaveLength(3);
    expect(clock.sleeps).toEqual(expect.arrayContaining([30_000, 60_000, 120_000]));
    expect(lines("item.parked")).toEqual([]);
    const waits = lines("network.wait");
    expect(waits).toHaveLength(1);
    expect(waits[0]!.data).toMatchObject({ network_wait_min: 3.5, step: "the gate read", stopped_new_work: false });
    expect(waits[0]!.sentence).toBe("Network: waited 3.5 min, then the gate read ran again for 6970.");
  });

  it("never parks the item on network failures, however long they last", async () => {
    crew.failures = [{ call: "gate 6970", error: () => new Error("SonarQube timed out."), times: 999 }];
    const summary = await night(one());
    expect(summary.phases["pr:6970@08e038d"]).toBe("wait");
    expect(lines("item.parked")).toEqual([]);
    expect(store.load(legId("pr:6970@08e038d", "gate-1"))).toBeNull();
    expect(Math.max(...clock.sleeps)).toBeLessThanOrEqual(5 * 60_000);
    const waits = lines("network.wait");
    expect(waits).toHaveLength(1);
    expect(waits[0]!.data).toMatchObject({ stopped_new_work: true });
    expect(waits[0]!.sentence).toContain("until the end of the night");
    expect(clock.ms).toBe(Date.parse(END));
  });

  it("parks sooner when the read fails for a reason that is not the network", async () => {
    crew.failures = [{ call: "gate 6970", error: () => new Error("The answer was not JSON."), times: 99 }];
    const summary = await night(one());
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:parked");
    expect(crew.failures[0]!.times).toBe(96);
  });
});

describe("network outages during a leg", () => {
  /** `gh pr create` for port/6970 fails on the network from its first call until `minutes` later. */
  const outage = (minutes: number) => {
    const failure: Failure = {
      call: "pr create port/6970",
      times: 0,
      until: Number.POSITIVE_INFINITY,
      error: () => {
        if (failure.until === Number.POSITIVE_INFINITY) failure.until = clock.ms + minutes * 60_000;
        return new Error('The command "gh pr create --draft" failed with code 1: error connecting to api.github.com');
      },
    };
    crew.failures = [failure];
  };

  it("parks nothing in a 3-minute outage during gh pr create, and opens the pull request after it", async () => {
    outage(3);
    const summary = await night({ items: [ITEMS[2]!], merges: [] });
    expect(summary.phases["pr:6970@08e038d"]).toBe("done:passed");
    expect(summary.parked).toEqual([]);
    expect(lines("item.parked")).toEqual([]);
    expect(crew.count("open_pr")).toBe(1);
    expect(crew.calls.filter((c) => c === "pr create port/6970")).toHaveLength(4);
    expect(store.load("pr:6970@08e038d/port")?.failures).toBeUndefined();
    const waits = lines("network.wait");
    expect(waits).toHaveLength(1);
    expect(waits[0]!.data).toMatchObject({ network_wait_min: 3.5, step: "open_pr", stopped_new_work: false });
    expect(waits[0]!.sentence).toBe("Network: waited 3.5 min, then open_pr ran again for 6970.");
    expect(lines("port.ready")).toHaveLength(1);
    // The worker spent the outage in the waiting-only time state.
    const states = lines("state").map((l) => l.data.state);
    const at = states.indexOf("waiting");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(readLedger(ledger.read()).findIndex((l) => l.kind === "state" && l.data.state === "waiting")).toBeLessThan(readLedger(ledger.read()).findIndex((l) => l.kind === "network.wait"));
  });

  it("stops starting new work after an outage longer than 45 minutes, and still finishes the step after it", async () => {
    outage(50);
    const logs: string[] = [];
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ merges: [] }));
    expect(summary.parked).toEqual([]);
    expect(crew.count("open_pr")).toBe(1);
    expect(summary.notReached).toEqual(["pr:7311@08e038d"]);
    expect(lines("network.wait")).toHaveLength(1);
    expect(lines("network.wait")[0]!.data).toMatchObject({ stopped_new_work: true });
    expect(logs.filter((l) => l.includes("no new work starts tonight"))).toHaveLength(1);
    expect(clock.sleeps.filter((ms) => ms === 5 * 60_000).length).toBeGreaterThan(5);
  });

  it("keeps trying until the run's end time when the outage outlasts the night", async () => {
    outage(24 * 60);
    const summary = await night({ items: [ITEMS[2]!], merges: [] });
    expect(summary.parked).toEqual([]);
    expect(crew.count("open_pr")).toBe(0);
    expect(clock.ms).toBe(Date.parse(END));
    expect(lines("network.wait")[0]!.sentence).toContain("until the end of the night, to run open_pr for 6970 again");
    expect(store.load("pr:6970@08e038d/port")?.status).toBe("running");
  });
});

describe("Tirion classifications", () => {
  const verdictOnly = () => ({ items: ITEMS.filter((i) => i.pr === 6100), merges: [] });

  it("waits for the window until the reset time Tirion gave, then runs the step again", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new TirionStopped("window_limit", "Usage limit reached.", clock.ms + 40 * 60_000), times: 1 }];
    const summary = await night(verdictOnly());
    expect(summary.phases["pr:6100@08e038d"]).toBe("done:verdict");
    expect(clock.sleeps).toContain(40 * 60_000);
    const wait = lines("window.wait");
    expect(wait).toHaveLength(1);
    expect(wait[0]!.data).toMatchObject({ window_wait_min: 40 });
    expect(crew.calls.filter((c) => c === "propose 6100")).toHaveLength(2);
    expect(store.load("pr:6100@08e038d/verdict")?.failures).toBeUndefined();
    const account = accountTime(readLedger(ledger.read()), START, clock.now());
    expect(account.total.window).toBeCloseTo(40);
  });

  it("waits 15 minutes when Tirion gave no reset time", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new TirionStopped("window_limit", "Rate limit."), times: 1 }];
    await night(verdictOnly());
    expect(clock.sleeps).toContain(15 * 60_000);
    expect(lines("window.wait")[0]!.data).toMatchObject({ window_wait_min: 15 });
  });

  it("stops waiting when the night ends during the wait", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new TirionStopped("window_limit", "Limit.", clock.ms + 600 * 60_000), times: 1 }];
    const summary = await night({ ...verdictOnly(), endAt: new Date(Date.parse(START) + 60 * 60_000) });
    expect(summary.phases["pr:6100@08e038d"]).toBe("verdict");
    expect(clock.ms).toBe(Date.parse(START) + 60 * 60_000);
  });

  it("runs a dropped or timed-out attempt again in a new session without using up the item's retries", async () => {
    crew.failures = [
      { call: "propose 6100", error: () => new TirionStopped("provider_dropped", "Claude Code stopped before it answered."), times: 1 },
      { call: "propose 6100", error: () => new TirionStopped("timed_out", "Tirion timed out."), times: 1 },
      { call: "propose 6100", error: () => new Error("Broken once."), times: 2 },
    ];
    const summary = await night(verdictOnly());
    expect(summary.phases["pr:6100@08e038d"]).toBe("done:verdict");
    const wasted = lines("tirion.wasted");
    expect(wasted.map((l) => l.data.classification)).toEqual(["provider_dropped", "timed_out"]);
    expect(wasted[0]!.data.minutes).toBe(10);
    const keys = crew.tirionCalls.filter((c) => c.step === "propose").map((c) => c.key);
    expect(keys).toHaveLength(5);
    expect(new Set(keys).size).toBe(5); // every attempt is a new session, never the old one resumed
    expect(store.load("pr:6100@08e038d/verdict")).toMatchObject({ failures: 2, wasted: { propose: 2 } });
  });

  it("parks the item after 3 wasted attempts on one step", async () => {
    crew.failures = [{ call: "propose 6100", error: () => new TirionStopped("provider_dropped", "Dropped."), times: 99 }];
    const summary = await night(verdictOnly());
    expect(summary.phases["pr:6100@08e038d"]).toBe("done:parked");
    expect(lines("tirion.wasted")).toHaveLength(3);
    expect(lines("item.parked")[0]!.data).toMatchObject({ reason: "Tirion ended 3 attempts at propose with nothing." });
  });
});

describe("the merge path", () => {
  const SECOND: MergeTick = {
    item: { ...MERGE_ITEM, id: "pr:8001@08e038d", pr: 8001 },
    prNumber: 50,
    headSha: "b".repeat(40),
    candidate: { ...MERGE_TICK.candidate, pr: 8001 },
    tickTime: "08:12",
  };
  const twoMerges = (logs: string[]) => {
    crew.scripts[8001] = { verdict: "VALID_TO_PORT", reason: "", base: "fail" };
    crew.seedPr(SECOND.prNumber, SECOND.headSha, "port/8001");
    return runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [], merges: [MERGE_TICK, SECOND], ticks: { prs: [MERGE_ITEM.pr, 8001], oneRunBox: false } }));
  };

  it("2. writes merge.conflict when the trial merge conflicts, and the next report offers a Port N again box", async () => {
    crew.scripts[MERGE_ITEM.pr]!.trial = "conflict";
    const summary = await night({ items: [] });
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
    const conflict = lines("merge.conflict");
    expect(conflict).toHaveLength(1);
    expect(conflict[0]!.sentence).toBe(`${MERGE_ITEM.pr}: not merged. port/${MERGE_ITEM.pr} conflicts with main in flowDb.ts. Port it again from the report.`);
    const context = JSON.parse(readFileSync(new URL("./fixtures/sample-night.context.json", import.meta.url), "utf8")) as RunContext;
    const body = renderIssue(summarise(readLedger(ledger.read()), context), { stripUrl: "s", pairUrl: "p" }).body;
    expect(body).toContain(`- [ ] Port ${MERGE_ITEM.pr} again. It conflicts with the base branch after an earlier merge. <!-- fb:${context.runId}:retry:${MERGE_ITEM.id.replace(/^pr:/, "")} -->`);
    expect(body).not.toContain(`fb:${context.runId}:merge:${MERGE_ITEM.pr}`);
  });

  it("2. logs a proof that fails on the trial merge and does not merge", async () => {
    crew.scripts[MERGE_ITEM.pr]!.trial = "proof_fails";
    const logs: string[] = [];
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [] }));
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
    expect(logs.filter((l) => l.includes(`The proof fails on port/${MERGE_ITEM.pr} merged with the current main.`))).toHaveLength(1);
  });

  it("3. waits for SonarQube's analysis of main at the new head before the next merge, reading once a minute", async () => {
    crew.mainDelayMinutes = 3;
    const summary = await twoMerges([]);
    expect(summary.merged).toBe(2);
    expect(crew.calls.filter((c) => c === "main analysis")).toHaveLength(4);
    expect(clock.sleeps.slice(0, 3)).toEqual([60_000, 60_000, 60_000]);
    expect(crew.effects.filter((e) => e.kind === "merge").map((e) => e.detail)).toEqual([String(MERGE_TICK.prNumber), "50"]);
  });

  it("3. stops merging for the night with one log line when main's analysis does not arrive in 15 minutes", async () => {
    crew.mainDelayMinutes = 1000;
    const logs: string[] = [];
    const summary = await twoMerges(logs);
    expect(summary.merged).toBe(1);
    expect(crew.calls.filter((c) => c === "main analysis")).toHaveLength(16);
    const stop = logs.filter((l) => l.includes("no more merges run tonight"));
    expect(stop).toHaveLength(1);
    expect(stop[0]).toContain("SonarQube did not analyse main at main001 within 15 minutes");
  });

  it("names the copy's base branch, develop here, in the merge ledger and log sentences and reads that branch", async () => {
    crew.baseBranch = "develop";
    crew.mainDelayMinutes = 1000;
    const logs: string[] = [];
    const summary = await twoMerges(logs);
    expect(summary.merged).toBe(1);
    const stop = logs.filter((l) => l.includes("no more merges run tonight"));
    expect(stop).toHaveLength(1);
    expect(stop[0]).toContain("SonarQube did not analyse develop at main001 within 15 minutes");
    expect(crew.remote.has("develop")).toBe(true);
    expect(crew.remote.has("main")).toBe(false);
    for (const line of logs) expect(line).not.toMatch(/\bmain\b(?!001)/);
  });

  it("says the base branch's name in the merge.conflict sentence and the proof log, develop here", async () => {
    crew.baseBranch = "develop";
    crew.scripts[MERGE_ITEM.pr]!.trial = "conflict";
    await night({ items: [] });
    expect(lines("merge.conflict")[0]!.sentence).toBe(`${MERGE_ITEM.pr}: not merged. port/${MERGE_ITEM.pr} conflicts with develop in flowDb.ts. Port it again from the report.`);
    crew.scripts[MERGE_ITEM.pr]!.trial = "proof_fails";
    const logs: string[] = [];
    await runNight({ crew, store, ledger: createMemoryStore(), clock, log: (l) => logs.push(l) }, options({ items: [] }));
    expect(logs.filter((l) => l.includes(`The proof fails on port/${MERGE_ITEM.pr} merged with the current develop.`))).toHaveLength(1);
  });

  it("counts the wait for the base branch's analysis as waiting, not as local tests", async () => {
    crew.mainDelayMinutes = 6;
    const trialMerge = crew.trialMerge.bind(crew);
    crew.trialMerge = async (item, headSha) => {
      clock.advance(5);
      return trialMerge(item, headSha);
    };
    const summary = await twoMerges([]);
    expect(summary.merged).toBe(2);
    const account = accountTime(readLedger(ledger.read()), START, clock.now());
    // Two trials of 5 minutes: the fake crew's own trial takes no time.
    expect(account.total.tests).toBeCloseTo(10);
    expect(account.total.waiting).toBeCloseTo(6);
  });

  it("3. stops merging when main's analysis cannot be read", async () => {
    crew.baseAnalysis = async () => {
      throw new Error("SonarQube is down.");
    };
    const logs: string[] = [];
    const summary = await twoMerges(logs);
    expect(summary.merged).toBe(1);
    expect(logs.filter((l) => l.includes("could not be read, so no more merges run tonight"))).toHaveLength(1);
  });

  it("6. writes reviewer.sent_back when the Reviewer asks for a fix, and reviewer.downgraded when it then says a decision is needed", async () => {
    const item = ITEMS[2]!;
    crew.scripts[item.pr] = { ...crew.scripts[item.pr]!, reviews: ["fix", "decision"] };
    await night({ items: [item], merges: [] });
    expect(lines("reviewer.sent_back").map((l) => l.sentence)).toEqual([`${item.pr}: sent back once. "Add the divergence entry for the new warning."`]);
    expect(lines("reviewer.downgraded").map((l) => l.sentence)).toEqual([`${item.pr}: downgraded to NEEDS_DECISION. "The change goes further than the proof."`]);
    expect(crew.count("open_pr")).toBe(0);
  });

  it("writes the Reviewer's notes once, and a note never sends the port back", async () => {
    const item = ITEMS[2]!;
    crew.scripts[item.pr] = { ...crew.scripts[item.pr]!, review: "pass", reviewNotes: ["Move the helper above the doc comment.", "Rename it."] };
    await night({ items: [item], merges: [] });
    expect(lines("reviewer.notes").map((l) => l.sentence)).toEqual([`${item.pr}: the Reviewer made 2 notes: Move the helper above the doc comment. Rename it.`]);
    expect(lines("reviewer.notes")[0]!.data).toEqual({ notes: ["Move the helper above the doc comment.", "Rename it."] });
    expect(lines("reviewer.sent_back")).toHaveLength(0);
    expect(crew.count("open_pr")).toBe(1);
  });

  it("4. writes who sent the port back each time, and parks the item when the Reviewer still asks for a change", async () => {
    const item = ITEMS[2]!;
    crew.scripts[item.pr] = { ...crew.scripts[item.pr]!, greens: [false, true, true], review: "fix" };
    await night({ items: [item], merges: [] });
    expect(lines("examiner.sent_back")).toHaveLength(1);
    expect(lines("reviewer.sent_back")).toHaveLength(1);
    expect(lines("reviewer.downgraded")).toHaveLength(0);
    const parked = lines("item.parked");
    expect(parked.map((l) => l.sentence)).toEqual([`${item.pr}: parked at port (re_review). The Reviewer still asks for a change: Add the divergence entry for the new warning.`]);
    expect(store.load(legId(item.id, "port"))?.status).toBe("parked");
    // Each examination's check lines are written: the first, the one after the Examiner's send-back and the one after the Reviewer's.
    expect(crew.calls.filter((c) => c === `examine ${item.pr}`)).toHaveLength(3);
  });

  it("1. lets a later report's tick start a new merge attempt after one that did not merge", async () => {
    crew.scripts[MERGE_ITEM.pr]!.trial = "conflict";
    const first = await night({ items: [] });
    expect(first.merged).toBe(0);
    expect(store.load(legId(MERGE_ITEM.id, "merge"))).toMatchObject({ status: "finished", output: { merged: false, reason: "conflict" } });
    // A restart the same night does not use the same tick twice.
    const restart = await night({ items: [] });
    expect(restart.legsRun).toEqual([]);
    // The next night's report offers the merge again and the owner ticks it.
    crew.scripts[MERGE_ITEM.pr]!.trial = "clean";
    ledger = createMemoryStore();
    const second = await night({ items: [] });
    expect(second.legsRun).toEqual([`${MERGE_ITEM.id}/merge-2`]);
    expect(second.merged).toBe(1);
    expect(crew.count("merge")).toBe(1);
    // Once merged, no later tick merges it again, and a merge an earlier night made is not one of tonight's.
    ledger = createMemoryStore();
    const third = await night({ items: [] });
    expect(third.legsRun).toEqual([]);
    expect(third.merged).toBe(0);
  });

  it("counts tonight's merges from the store after a restart, so the cap holds whatever the order of the ticks", async () => {
    crew.scripts[8001] = { verdict: "VALID_TO_PORT", reason: "", base: "fail" };
    crew.seedPr(SECOND.prNumber, SECOND.headSha, "port/8001");
    // Before the kill, only the second tick merged.
    await runNight({ crew, store, ledger, clock }, options({ items: [], merges: [SECOND], ticks: { prs: [8001], oneRunBox: false }, mergeCap: 1 }));
    expect(crew.count("merge")).toBe(1);
    // The restart lists the first tick before it: the cap of 1 is already used, so nothing more merges.
    const logs: string[] = [];
    const restart = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [], merges: [MERGE_TICK, SECOND], ticks: { prs: [MERGE_ITEM.pr, 8001], oneRunBox: false }, mergeCap: 1 }));
    expect(restart.merged).toBe(1);
    expect(crew.count("merge")).toBe(1);
    expect(lines("cap.reached").map((l) => l.sentence)).toEqual(["Merge cap 1 reached. 1 wait."]);
  });

  it("makes the next merge after a restart wait for SonarQube's analysis of main, whichever tick merged first", async () => {
    crew.scripts[8001] = { verdict: "VALID_TO_PORT", reason: "", base: "fail" };
    crew.seedPr(SECOND.prNumber, SECOND.headSha, "port/8001");
    await runNight({ crew, store, ledger, clock }, options({ items: [], merges: [SECOND], ticks: { prs: [8001], oneRunBox: false } }));
    const before = crew.calls.filter((c) => c === "main analysis").length;
    const restart = await runNight({ crew, store, ledger, clock }, options({ items: [], merges: [MERGE_TICK, SECOND], ticks: { prs: [MERGE_ITEM.pr, 8001], oneRunBox: false } }));
    expect(restart.merged).toBe(2);
    expect(crew.calls.filter((c) => c === "main analysis").length).toBeGreaterThan(before);
  });

  it("closes a merge attempt an earlier night left unfinished, and judges the item again against tonight's tick and cap", async () => {
    // Night 1 is killed as its ticked port is marked ready, before the merge.
    crew.kill = { at: "ready", when: "before" };
    await expect(night({ items: [] })).rejects.toThrow("simulated kill before ready");
    expect(store.load(legId(MERGE_ITEM.id, "merge"))?.status).toBe("running");
    // Night 2 has no tick for it: the old attempt is closed and nothing merges.
    ledger = createMemoryStore();
    const logs: string[] = [];
    const second = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [], merges: [], ticks: { prs: [], oneRunBox: false } }));
    expect(second.legsRun).toEqual([]);
    expect(crew.count("merge")).toBe(0);
    expect(store.load(legId(MERGE_ITEM.id, "merge"))).toMatchObject({ status: "finished", output: { merged: false, reason: "night_ended", sentence: "not merged: the night ended" } });
    expect(logs.filter((l) => l.includes(`${MERGE_ITEM.pr}: merge not merged: the night ended`))).toHaveLength(1);
    // Night 3 ticks it again: a new attempt runs under that night's cap.
    ledger = createMemoryStore();
    const third = await night({ items: [] });
    expect(third.legsRun).toEqual([`${MERGE_ITEM.id}/merge-2`]);
    expect(third.merged).toBe(1);
  });

  describe("a merge the end of the night cut short", () => {
    const MERGE_LEG = legId(MERGE_ITEM.id, "merge");
    const DAY = 24 * 60 * 60_000;
    /** The next night: a new ledger, the clock a day on, and no tick for the item. */
    const nextNight = (logs: string[] = []) => {
      ledger = createMemoryStore();
      clock.ms = Date.parse(START) + DAY;
      return runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [], merges: [], ticks: { prs: [], oneRunBox: false }, endAt: new Date(Date.parse(END) + DAY) }));
    };

    it("records a merge that finished after the end, and the next night edits the issue (verify-scripts/a5-merge.mjs)", async () => {
      // The merge step starts before the end; GitHub takes a while, and the end passes before it answers.
      const endAt = new Date(clock.ms + 60 * 60_000);
      const mergeSquash = crew.git.mergeSquash;
      crew.git.mergeSquash = async (number, headSha) => {
        await mergeSquash(number, headSha);
        clock.ms = endAt.getTime() + 60_000;
      };
      const first = await night({ items: [], endAt });
      expect(crew.count("merge")).toBe(1);
      expect(first.merged).toBe(0);
      const cut = store.load(MERGE_LEG)!;
      expect(cut).toMatchObject({ status: "running", inflightStep: "issue_edit" });
      expect(cut.starts).toMatchObject({ merge: 1, issue_edit: 0 });
      expect(lines("leg.left").map((l) => l.sentence)).toEqual([`${MERGE_ITEM.pr}: the night ended before issue_edit, so ${MERGE_LEG} is left to resume next night.`]);

      const logs: string[] = [];
      const second = await nextNight(logs);
      expect(second.resumed).toEqual([MERGE_LEG]);
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "finished", output: { merged: true, mergeCommit: "main001" } });
      expect(itemMerged(store, MERGE_ITEM.id)).toBe(true);
      expect(crew.count("merge")).toBe(1);
      expect(crew.count("issue_edit")).toBe(1);
      expect(crew.issueBody).toContain(`${MERGE_ITEM.pr} merged here as pull request ${MERGE_TICK.prNumber}.`);
      expect(lines("merged").map((l) => l.sentence)).toEqual([`${MERGE_ITEM.pr} merged here. You ticked it at ${MERGE_TICK.tickTime}.`]);
      expect(logs.filter((l) => l.includes(`pull request ${MERGE_TICK.prNumber} was merged as main001 before the night ended`))).toHaveLength(1);
      // The merge leg resumed tonight is recorded in tonight's ledger, so it counts toward tonight's cap.
      expect(second.merged).toBe(1);
    });

    it("says a merge refused before its merge step is re-checked next night, never carried (verify-l carried.mjs)", async () => {
      const endAt = new Date(clock.ms + 60 * 60_000);
      const trialMerge = crew.trialMerge.bind(crew);
      crew.trialMerge = async (item, headSha) => {
        const out = await trialMerge(item, headSha);
        clock.ms = endAt.getTime() + 60_000;
        return out;
      };
      await night({ items: [], endAt });
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "running", inflightStep: "ready" });
      expect(lines("leg.left").map((l) => [l.sentence, l.data.next])).toEqual([[`${MERGE_ITEM.pr}: the night ended before ready, so ${MERGE_LEG} is re-checked next night against that night's ticks.`, "recheck"]]);
      const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 0, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
      const body = renderIssue(report, { stripUrl: null }).body;
      expect(body).not.toContain("Carried to the next night");
      expect(body).toContain(`Merge ${MERGE_ITEM.pr}: The night ended before ready. Re-checked next night against that night's ticks.`);
      // And the next night does close it, as the report said.
      crew.trialMerge = trialMerge;
      await nextNight();
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "finished", output: { merged: false, reason: "night_ended" } });
    });

    it("reads the copy pull requests after step 0 and after the night's own merges are recorded", async () => {
      const seen: string[] = [];
      await runNight({ crew, store, ledger, clock, readCopyPrs: async () => {
        seen.push(`merged ${itemMerged(store, MERGE_ITEM.id)}`);
      } }, options({ items: [] }));
      expect(seen).toEqual(["merged true"]);
      // A read that fails leaves the night to run on.
      const logs: string[] = [];
      ledger = createMemoryStore();
      await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l), readCopyPrs: async () => {
        throw new Error("GitHub is down.");
      } }, options({ items: [], merges: [] }));
      expect(logs.some((l) => l.includes("The copy pull requests could not be read from GitHub, so the store keeps what it says. GitHub is down."))).toBe(true);
    });

    it("counts a merge a resumed leg made against tonight's cap, so the cap does not depend on a restart", async () => {
      const endAt = new Date(clock.ms + 60 * 60_000);
      const mergeSquash = crew.git.mergeSquash;
      crew.git.mergeSquash = async (number, headSha) => {
        await mergeSquash(number, headSha);
        clock.ms = endAt.getTime() + 60_000;
      };
      await night({ items: [], endAt });
      crew.git.mergeSquash = mergeSquash;
      crew.scripts[8001] = { verdict: "VALID_TO_PORT", reason: "", base: "fail" };
      crew.seedPr(SECOND.prNumber, SECOND.headSha, "port/8001");
      // Night 2 has cap 1: the leg resumed from night 1 merges first and uses it, with or without a restart in between.
      ledger = createMemoryStore();
      clock.ms = Date.parse(START) + DAY;
      const run = () => runNight({ crew, store, ledger, clock }, options({ items: [], merges: [SECOND], ticks: { prs: [8001], oneRunBox: false }, mergeCap: 1, endAt: new Date(Date.parse(END) + DAY) }));
      const second = await run();
      expect(second.resumed).toEqual([MERGE_LEG]);
      expect(second.merged).toBe(1);
      expect(crew.count("merge")).toBe(1);
      expect(lines("cap.reached").map((l) => l.sentence)).toEqual(["Merge cap 1 reached. 1 wait."]);
      // A restart of the same night reaches the same count.
      const restart = await run();
      expect(restart.merged).toBe(1);
      expect(crew.count("merge")).toBe(1);
    });

    it("asks GitHub about a merge step a kill cut short, and records the merge it made (verify-scripts/b10.mjs)", async () => {
      crew.kill = { at: "merge", when: "after" };
      await expect(night({ items: [] })).rejects.toThrow("simulated kill after merge");
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "running", inflightStep: "merge" });
      expect(store.load(MERGE_LEG)!.starts["issue_edit"] ?? 0).toBe(0);

      await nextNight();
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "finished", output: { merged: true, reason: "ticked", alreadyMerged: true, mergeCommit: "main001" } });
      expect(itemMerged(store, MERGE_ITEM.id)).toBe(true);
      // The merge step ran again, found the pull request merged, and merged nothing twice.
      expect(crew.count("merge")).toBe(1);
      expect(crew.count("issue_edit")).toBe(1);
    });

    it("closes the attempt as before when GitHub says the copy pull request is still open", async () => {
      crew.kill = { at: "merge", when: "before" };
      await expect(night({ items: [] })).rejects.toThrow("simulated kill before merge");
      expect(store.load(MERGE_LEG)!.starts["merge"]).toBe(1);
      const logs: string[] = [];
      const second = await nextNight(logs);
      expect(second.legsRun).toEqual([]);
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "finished", output: { merged: false, reason: "night_ended" } });
      expect(logs.filter((l) => l.includes(`${MERGE_ITEM.pr}: merge not merged: the night ended`))).toHaveLength(1);
      expect(crew.count("merge")).toBe(0);
    });

    it("closes it as before when the copy pull request was closed without a merge", async () => {
      crew.kill = { at: "merge", when: "before" };
      await expect(night({ items: [] })).rejects.toThrow("simulated kill before merge");
      crew.prs.find((p) => p.number === MERGE_TICK.prNumber)!.state = "CLOSED";
      await nextNight();
      expect(store.load(MERGE_LEG)).toMatchObject({ status: "finished", output: { merged: false, reason: "night_ended" } });
    });

    it("neither closes nor resumes the attempt when GitHub cannot say, and asks again next start", async () => {
      crew.kill = { at: "merge", when: "after" };
      await expect(night({ items: [] })).rejects.toThrow("simulated kill after merge");
      const viewPr = crew.git.viewPr;
      crew.git.viewPr = async () => {
        throw new Error("GitHub gave a pull request without a number.");
      };
      const logs: string[] = [];
      const second = await nextNight(logs);
      expect(second.resumed).toEqual([]);
      expect(store.load(MERGE_LEG)!.status).toBe("running");
      expect(logs.filter((l) => l.includes(`pull request ${MERGE_TICK.prNumber} could not be read, so merge waits for the next start. GitHub gave a pull request without a number.`))).toHaveLength(1);
      crew.git.viewPr = viewPr;
      const third = await nextNight();
      expect(third.resumed).toEqual([MERGE_LEG]);
      expect(itemMerged(store, MERGE_ITEM.id)).toBe(true);
    });
  });

  it("stops the wait for the base branch's analysis at the end of the night", async () => {
    crew.mainDelayMinutes = 1000;
    const logs: string[] = [];
    crew.scripts[8001] = { verdict: "VALID_TO_PORT", reason: "", base: "fail" };
    crew.seedPr(SECOND.prNumber, SECOND.headSha, "port/8001");
    const endAt = new Date(clock.ms + 5 * 60_000);
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [], merges: [MERGE_TICK, SECOND], ticks: { prs: [MERGE_ITEM.pr, 8001], oneRunBox: false }, endAt }));
    expect(summary.merged).toBe(1);
    expect(clock.ms).toBeLessThanOrEqual(endAt.getTime());
    expect(logs.filter((l) => l.includes("The night ends before SonarQube's analysis of main could be read again, so no more merges run tonight."))).toHaveLength(1);
    expect(crew.count("merge")).toBe(1);
  });

  it("7. logs port/N changed after the report and merges nothing when the head moved", async () => {
    crew.prs.find((p) => p.number === MERGE_TICK.prNumber)!.headSha = "c".repeat(40);
    const logs: string[] = [];
    const summary = await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [] }));
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
    expect(logs.filter((l) => l.includes(`port/${MERGE_ITEM.pr} changed after the report.`))).toHaveLength(1);
  });
});

const byPr = (pr: number): Item => ITEMS.find((item) => item.pr === pr)!;
const P6970 = byPr(6970);
const P7311 = byPr(7311);

describe("the one-run box", () => {
  // The pull request the top of this file seeds for a ticked merge shares a number with the first port the fake opens.
  beforeEach(() => {
    crew.prs.length = 0;
  });
  const box = { prs: [] as number[], oneRunBox: true };
  /** The merge candidate for a port this night made: its copy pull request as the fake copy has it now. */
  const ownMergeTick = async (item: Item): Promise<MergeTick | null> => {
    const copyPr = await crew.git.findPrByHead(`port/${item.pr}`);
    if (!copyPr || copyPr.state !== "OPEN") return null;
    return { item, prNumber: copyPr.number, headSha: copyPr.headSha, candidate: { pr: item.pr, gatePassed: true, proofCarried: true, fixturesOutsideType: 0, checksGreen: true }, tickTime: "07:25" };
  };
  const withBox = (more: Partial<NightOptions> = {}, tick: typeof ownMergeTick | null = ownMergeTick) =>
    runNight({ crew, store, ledger, clock, ...(tick ? { ownMergeTick: tick } : {}) }, options({ merges: [], ticks: box, ...more }));
  const mergedLines = () => readLedger(ledger.read()).filter((l) => l.kind === "merged");

  it("merges the ports this night made, up to the cap, and says whose tick covered them", async () => {
    const summary = await withBox({ items: [P6970, P7311] });
    expect(summary.merged).toBe(2);
    expect(crew.count("merge")).toBe(2);
    expect(mergedLines().map((l) => l.sentence)).toEqual(["6970 merged here. You ticked the one-run box at 07:25.", "7311 merged here. You ticked the one-run box at 07:25."]);
    expect(readLedger(ledger.read()).filter((l) => l.kind === "cap.reached")).toEqual([]);
  });

  it("says the one-run box merged a port whose merge answer was lost after GitHub merged it", async () => {
    const mergeSquash = crew.git.mergeSquash;
    let lost = 0;
    crew.git.mergeSquash = async (number, headSha) => {
      await mergeSquash(number, headSha);
      if (lost++ === 0) throw new Error("read ECONNRESET: connection reset by peer");
    };
    appendLine(ledger, { t: START, leg: "run", superstep: 1, kind: "readback", role: "Intake", item: null, sentence: "Read back: 1 of 1 ticked on the 20 Dec report at 07:25.", loud: true, data: { prev: "20 Dec", ticked_read: 1, ticks_offered: 1, tick_time: "07:25", ignored: 0 } });
    const summary = await withBox({ items: [P6970] });
    expect(summary.merged).toBe(1);
    expect(crew.count("merge")).toBe(1);
    expect(store.load("pr:6970@08e038d/merge")).toMatchObject({ output: { merged: true, reason: "one_run_box", alreadyMerged: true } });
    expect(mergedLines().map((l) => l.sentence)).toEqual(["6970 merged here. You ticked the one-run box at 07:25."]);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    const body = renderIssue(report, { stripUrl: null }).body;
    expect(body).toContain("The one-run box merged 6970.");
    expect(body).not.toContain("Your ticks merged");
  });

  it("stops at the cap and says how many wait", async () => {
    const summary = await withBox({ items: [P6970, P7311], mergeCap: 1 });
    expect(summary.merged).toBe(1);
    expect(crew.count("merge")).toBe(1);
    expect(readLedger(ledger.read()).filter((l) => l.kind === "cap.reached").map((l) => l.sentence)).toEqual(["Merge cap 1 reached. 1 wait."]);
  });

  it("merges nothing when the box was not ticked", async () => {
    const summary = await withBox({ items: [P6970, P7311], ticks: { prs: [], oneRunBox: false } });
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
  });

  it("merges nothing without a way to read the copy's pull request", async () => {
    const summary = await withBox({ items: [P6970] }, null);
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
  });

  it("does not cover a port an earlier night made", async () => {
    await withBox({ items: [P6970, P7311], ticks: { prs: [], oneRunBox: false } });
    expect(crew.count("merge")).toBe(0);
    // The next night has its own ledger, and the same store holds the ports of the night before.
    ledger = createMemoryStore();
    const summary = await withBox({ items: [P6970, P7311] });
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
  });

  it("counts what a restart finds already merged, and merges nothing twice", async () => {
    await withBox({ items: [P6970, P7311] });
    expect(crew.count("merge")).toBe(2);
    const again = await withBox({ items: [P6970, P7311] });
    expect(again.merged).toBe(2);
    expect(crew.count("merge")).toBe(2);
    expect(mergedLines()).toHaveLength(2);
  });

  it("leaves a port alone when its pull request is not open", async () => {
    const summary = await withBox({ items: [P6970] }, async () => null);
    expect(summary.merged).toBe(0);
    expect(crew.count("merge")).toBe(0);
  });

  it("leaves a port alone when the Gate's own check says no", async () => {
    const blocked = async (item: Item): Promise<MergeTick | null> => {
      const tick = await ownMergeTick(item);
      return tick && item.pr === 6970 ? { ...tick, candidate: { ...tick.candidate, proofCarried: false } } : tick;
    };
    const summary = await withBox({ items: [P6970, P7311] }, blocked);
    expect(summary.merged).toBe(1);
    expect(mergedLines().map((l) => l.item)).toEqual(["pr:7311@08e038d"]);
  });

  it("goes on when the copy's pull request cannot be read, and logs why", async () => {
    const logs: string[] = [];
    const failing = async (): Promise<MergeTick | null> => {
      throw new Error("GitHub is down.");
    };
    const summary = await runNight({ crew, store, ledger, clock, ownMergeTick: failing, log: (l) => logs.push(l) }, options({ merges: [], ticks: box, items: [P6970] }));
    expect(summary.merged).toBe(0);
    expect(logs.filter((l) => l.includes("could not be read, so the one-run box does not cover it. GitHub is down."))).toHaveLength(1);
  });
});

describe("port anyway", () => {
  it("ports an item whose verdict said not to, when the owner ticked it", async () => {
    const held = byPr(6100);
    const plain = await night({ items: [held], merges: [] });
    expect(plain.phases[held.id]).toBe("done:verdict");
    expect(crew.count("open_pr")).toBe(0);
    const forced = await night({ items: [held], merges: [], portAnyway: [held.pr] });
    expect(forced.legsRun).toContain(`${held.id}/port`);
    expect(forced.phases[held.id]).not.toBe("done:verdict");
    expect(crew.count("open_pr")).toBe(1);
  });

  it("4. runs the Proof step first for an item whose verdict wrote no proof, and parks it when the test cannot fail first", async () => {
    const held = byPr(6100);
    await night({ items: [held], merges: [] });
    expect(crew.calls).not.toContain("proof 6100");
    const forced = await night({ items: [held], merges: [], portAnyway: [held.pr] });
    expect(forced.legsRun).toContain(`${held.id}/port`);
    expect(crew.count("open_pr")).toBe(1);
    expect(crew.calls.filter((c) => c.endsWith(" 6100")).slice(1, 4)).toEqual(["proof 6100", "base 6100", "port 6100"]);
  });

  it("4. parks a port-anyway whose Proof step cannot write a test that fails on the pin", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { ...crew.scripts[held.pr]!, base: "pass" };
    const parked = await night({ items: [held], merges: [], portAnyway: [held.pr] });
    expect(parked.phases[held.id]).toBe("done:parked");
    expect(lines("item.parked").map((l) => l.sentence)).toEqual([`6100: parked at port (base_run). ${NO_FAILING_PROOF}`]);
    expect(crew.calls).not.toContain("port 6100");
  });

  it("1. ports an item again after a Port N again tick: from main, as a new commit on port/N, gated again", async () => {
    const first = await night({ items: [P6970], merges: [] });
    expect(first.phases[P6970.id]).toBe("done:passed");
    const firstHead = crew.remote.get("port/6970");
    resetAttempts(store, P6970.pr);
    ledger = createMemoryStore();
    const second = await night({ items: [P6970], merges: [] });
    expect(second.legsRun).toEqual([`${P6970.id}/port`, `${P6970.id}/gate-1`]);
    expect(second.phases[P6970.id]).toBe("done:passed");
    expect(crew.portNotes.filter((p) => p.name === "port 6970").map((p) => p.tree)).toEqual(["fresh", "base"]);
    const head = crew.remote.get("port/6970")!;
    expect(head).not.toBe(firstHead);
    expect(await crew.git.isAncestor(firstHead!, head)).toBe(true); // on top, never force-pushed
  });

  it("opens a new draft in the next round when the copy pull request was closed, and the ledger names the closed one", async () => {
    await night({ items: [P6970], merges: [] });
    const first = crew.prs.find((p) => p.url.endsWith("#port/6970"))!;
    first.state = "CLOSED";
    resetAttempts(store, P6970.pr);
    ledger = createMemoryStore();
    await night({ items: [P6970], merges: [] });
    expect(crew.count("open_pr")).toBe(2);
    const ready = lines("port.ready");
    expect(ready.map((l) => l.sentence)).toEqual([`6970: pushed port/6970, opened #${crew.prs.at(-1)!.number} as a draft. #${first.number} was closed, so it was not reused.`]);
    expect(ready[0]!.data).toMatchObject({ closed_pr: first.number });
  });

  it("2. starts round 2 when the owner ticks port-anyway on an item whose Porter said NEEDS_DECISION, and carries the owner's answer", async () => {
    crew.scripts[6970] = { ...crew.scripts[6970]!, says: [{ kind: "needs_decision", sentence: "It accepts input v12 rejects." }, { kind: "done" }] };
    const first = await night({ items: [P6970], merges: [] });
    expect(first.phases[P6970.id]).toBe("done:not_ready");
    expect(lines("port.needs_decision")).toHaveLength(1);
    // The read-back of the owner's tick: the item's last port ended NEEDS_DECISION, so its next round starts.
    expect(portAgainForAnswers(store, [P6970], [P6970.pr])).toEqual([P6970.pr]);
    expect(itemRound(store, P6970)).toBe(2);
    expect(portAgainForAnswers(store, [P6970], [P6970.pr])).toEqual([]);
    ledger = createMemoryStore();
    const answer = { pr: P6970.pr, login: "owner", at: "2026-12-22T03:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It accepts input v12 rejects." };
    const second = await night({ items: [P6970], merges: [], portAnyway: [P6970.pr], answers: [answer] });
    expect(second.legsRun).toContain(`${P6970.id}/port`);
    expect(crew.portNotes.filter((p) => p.name === "port 6970").map((p) => p.tree)).toEqual(["fresh", "base"]);
    expect(crew.reviewed.at(-1)).toMatchObject({ ownerAnswer: answer, verdictSaid: { verdict: "VALID_TO_PORT" } });
    expect(crew.count("open_pr")).toBe(1);
  });

  it("knows when an item's port was merged, so its decision id is on main", async () => {
    expect(itemMerged(store, MERGE_ITEM.id)).toBe(false);
    await night({ items: [] });
    expect(itemMerged(store, MERGE_ITEM.id)).toBe(true);
  });

  it("2. gives the owner's answer only to a port the owner ticked", async () => {
    const answer = { pr: P6970.pr, login: "owner", at: "2026-12-22T03:00:00Z", url: "u", question: "q" };
    await night({ items: [P6970], merges: [], answers: [answer] });
    expect(crew.reviewed.at(-1)?.ownerAnswer).toBeUndefined();
  });

  it("writes proof.disagree, runs Reproduce, and on a port-anyway ports with the rewritten proof instead of writing a new one", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { verdict: "VALID_TO_PORT", reason: "Padding still changes thickness.", base: "pass" };
    const first = await night({ items: [held], merges: [] });
    expect(first.phases[held.id]).toBe("done:verdict");
    expect(lines("proof.disagree").map((l) => [l.sentence, l.data])).toEqual([
      ["6100: the contributor's test passes on v13, but the code reading says the bug is still there.", { test_said: "passes", proposed: "VALID_TO_PORT", reason: "Padding still changes thickness." }],
    ]);
    expect(lines("base.run").map((l) => l.sentence)).toEqual(["6100: the contributor's test passes on v13 untouched.", "6100: the rewritten test passes on v13 untouched."]);
    const verdict = lines("verdict")[0]!;
    expect(verdict.sentence).toBe("6100: NEEDS_DECISION. The contributor's test and a rewritten test both pass on v13, but the code reading says the bug is still there: Padding still changes thickness.");
    expect(verdict.data).toEqual({ verdict: "NEEDS_DECISION", checked: false, proposed: "VALID_TO_PORT", rewritten: true });
    expect(crew.calls.filter((c) => c.endsWith(" 6100"))).toEqual(["propose 6100", "proof 6100", "base 6100", "reproduce 6100", "base 6100"]);

    const forced = await night({ items: [held], merges: [], portAnyway: [held.pr] });
    expect(forced.legsRun).toContain(`${held.id}/port`);
    expect(store.load(legId(held.id, "port"))?.input).not.toHaveProperty("proofFirst");
    expect(crew.calls.filter((c) => c.endsWith(" 6100")).slice(5, 6)).toEqual(["port 6100"]);
    expect(crew.count("open_pr")).toBe(1);
  });

  it("ports with a rewritten proof when the rewritten test fails on the pin, and leaves the merge to its own tick", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { verdict: "VALID_TO_PORT", reason: "Padding still changes thickness.", base: "pass", bases: ["pass", "fail"] };
    await night({ items: [held], merges: [] });
    expect(lines("base.run").map((l) => l.data)).toEqual([{ test_said: "passes" }, { test_said: "fails", rewritten: true }]);
    expect(lines("verdict")[0]).toMatchObject({ sentence: "6100: VALID_TO_PORT. Padding still changes thickness.", data: { verdict: "VALID_TO_PORT", checked: false, rewritten: true } });
    expect(store.load(legId(held.id, "verdict"))?.output).toMatchObject({ carried: false, toPort: true });
    expect(crew.count("open_pr")).toBe(1);
  });

  it("writes proof.rejected for each PROOF_WRONG, rewrites the proof once, and ports again", async () => {
    crew.scripts[P6970.pr] = { ...crew.scripts[P6970.pr]!, says: [{ kind: "proof_wrong", sentence: "The cases leave out the label." }, { kind: "done" }] };
    const summary = await night({ items: [P6970], merges: [] });
    expect(lines("proof.rejected").map((l) => [l.role, l.sentence, l.data])).toEqual([
      ["Porter", "6970: the Porter found the proof wrong. The cases leave out the label.", { reason: "The cases leave out the label.", attempt: 1 }],
    ]);
    expect(crew.calls.filter((c) => c.endsWith(" 6970") && /^(port|proof|base) /.test(c)).slice(-4)).toEqual(["port 6970", "proof 6970", "base 6970", "port 6970"]);
    expect(crew.proofWrong.filter((w) => w !== undefined)).toEqual(["The cases leave out the label."]);
    expect(summary.phases[P6970.id]).toBe("done:passed");
    // The verdict worktree the rewritten proof made is freed with the port's.
    expect(crew.released.filter((r) => r === "verdict 6970").length).toBeGreaterThanOrEqual(2);
  });

  it("makes a second PROOF_WRONG a decision with both sentences, with no retry of the leg", async () => {
    crew.scripts[P6970.pr] = { ...crew.scripts[P6970.pr]!, says: [{ kind: "proof_wrong", sentence: "No label." }, { kind: "proof_wrong", sentence: "Still no label." }] };
    const summary = await night({ items: [P6970], merges: [] });
    expect(lines("proof.rejected").map((l) => l.data.attempt)).toEqual([1, 2]);
    const decision = lines("port.needs_decision");
    expect(decision.map((l) => l.sentence)).toEqual(["6970: The port needs a decision: the proof was found wrong twice. First: No label. Second: Still no label."]);
    expect(decision[0]!.data).toMatchObject({ verdict: "NEEDS_DECISION" });
    expect(summary.phases[P6970.id]).toBe("done:not_ready");
    expect(summary.parked).toEqual([]);
    expect(crew.calls.filter((c) => c === "port 6970")).toHaveLength(2);
    expect(crew.count("push")).toBe(0);
  });

  it("ends the port leg with no retry when the Porter says NEEDS_DECISION, and the report offers port-anyway", async () => {
    crew.scripts[P6970.pr] = { ...crew.scripts[P6970.pr]!, says: [{ kind: "needs_decision", sentence: "Optional labels change v12 syntax." }] };
    const summary = await night({ items: [P6970], merges: [] });
    expect(summary.legsRun.filter((id) => id.endsWith("/port"))).toEqual([`${P6970.id}/port`]);
    expect(crew.calls.filter((c) => c === "port 6970")).toHaveLength(1);
    expect(summary.phases[P6970.id]).toBe("done:not_ready");
    expect(lines("port.needs_decision").map((l) => l.sentence)).toEqual(["6970: The port needs a decision: Optional labels change v12 syntax."]);
    expect(lines("item.parked")).toEqual([]);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    const row = report.items.find((i) => i.pr === 6970)!;
    expect(row.verdict).toBe("NEEDS_DECISION");
    expect(row.quote).toEqual({ text: "The port needs a decision: Optional labels change v12 syntax.", role: "Porter" });
    expect(report.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("port-anyway:6970");
  });

  it("writes a verdict line and a log line for an item no test could check", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { verdict: "VALID_TO_PORT", reason: "The parser still drops the label.", base: "not_run" };
    const logs: string[] = [];
    await runNight({ crew, store, ledger, clock, log: (l) => logs.push(l) }, options({ items: [held], merges: [] }));
    const sentence = "6100: not checked. No test could run. Tirion's reading: VALID_TO_PORT, The parser still drops the label.";
    expect(lines("verdict").map((l) => [l.sentence, l.data, l.loud])).toEqual([[sentence, { verdict: null, checked: false, not_checked: NOT_CHECKED, proposed: "VALID_TO_PORT", reason: "The parser still drops the label." }, true]]);
    expect(logs.filter((l) => l.includes(sentence))).toHaveLength(1);
  });

  it("makes a proposed VALID_TO_PORT whose base run timed out not checked, says why, and offers Try again, which runs the verdict leg again", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { verdict: "VALID_TO_PORT", reason: "The parser hang is still there.", base: "timed_out" };
    const first = await night({ items: [held], merges: [] });
    expect(first.phases[held.id]).toBe("done:verdict");
    const sentence = `6100: not checked. ${TEST_TIMED_OUT.replace(/\.$/, "")}. Tirion's reading: VALID_TO_PORT, The parser hang is still there.`;
    expect(lines("verdict").map((l) => [l.sentence, l.data])).toEqual([[sentence, { verdict: null, checked: false, not_checked: TEST_TIMED_OUT, proposed: "VALID_TO_PORT", reason: "The parser hang is still there." }]]);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    const item = report.items.find((i) => i.pr === 6100)!;
    expect(item.verdict).toBeUndefined();
    expect(item.notChecked).toBe(sentence.replace(/^6100: not checked\. /, ""));
    expect(report.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("retry:6100");
    const body = renderIssue(report, { stripUrl: null }).body;
    expect(body).toContain(`Not checked: 6100. ${TEST_TIMED_OUT}`);
    expect(body).toContain("Try 6100 again. Not checked, below.");
    // Try again forgets the verdict leg, so the next night runs it again; the test passes in time and the item is ported.
    expect(resetAttempts(store, 6100)).toEqual([legId(held.id, "verdict")]);
    crew.scripts[held.pr] = { verdict: "VALID_TO_PORT", reason: "The parser hang is still there.", base: "fail" };
    ledger = createMemoryStore();
    const second = await night({ items: [held], merges: [] });
    expect(second.legsRun).toContain(legId(held.id, "verdict"));
    expect(second.legsRun).toContain(legId(held.id, "port"));
  });

  it("writes a not-judged verdict line for an answer with no readable verdict, and offers only Try again", async () => {
    const held = byPr(6100);
    crew.scripts[held.pr] = { verdict: null, reason: NOT_JUDGED, base: "fail" };
    await night({ items: [held], merges: [] });
    expect(lines("verdict").map((l) => [l.sentence, l.data])).toEqual([[`6100: not judged. ${NOT_JUDGED}`, { verdict: null, checked: false, judged: false }]]);
    expect(crew.calls.filter((c) => c.endsWith(" 6100"))).toEqual(["propose 6100"]);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    expect(report.items.find((i) => i.pr === 6100)?.notJudged).toBe(NOT_JUDGED);
    const boxes = report.boxes.map((b) => `${b.kind}:${b.pr}`);
    expect(boxes).toContain("retry:6100");
    expect(boxes).not.toContain("port-anyway:6100");
    // Try again runs the verdict leg once more.
    expect(resetAttempts(store, 6100)).toContain(legId(held.id, "verdict"));
  });

  it("makes the item ALREADY_FIXED when the proof rewritten after PROOF_WRONG passes on v13 untouched", async () => {
    crew.scripts[P6970.pr] = { ...crew.scripts[P6970.pr]!, bases: ["fail", "pass"], says: [{ kind: "proof_wrong", sentence: "No label." }] };
    const summary = await night({ items: [P6970], merges: [] });
    expect(lines("port.already_fixed").map((l) => [l.sentence, l.data])).toEqual([["6970: ALREADY_FIXED. The rewritten proof passes on v13 untouched.", { verdict: "ALREADY_FIXED", test_said: "passes", rewritten: true }]]);
    expect(lines("port.needs_decision")).toEqual([]);
    expect(summary.parked).toEqual([]);
    expect(crew.count("push")).toBe(0);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    expect(report.items.find((i) => i.pr === 6970)).toMatchObject({ testSaid: "passes", proofRewritten: true });
  });

  it("parks the item with the Porter's sentence when it ends PORT: STUCK, and offers Try again, never a decision", async () => {
    crew.scripts[P6970.pr] = { ...crew.scripts[P6970.pr]!, says: [{ kind: "stuck", sentence: "The capture tool hit its limit." }] };
    await night({ items: [P6970], merges: [] });
    expect(lines("port.needs_decision")).toEqual([]);
    expect(lines("item.parked").map((l) => l.sentence).join(" ")).toContain("The Porter could not go on: The capture tool hit its limit.");
    // The Porter stopped, not the Examiner: a port.stuck line with its sentence, and no Examiner line.
    expect(lines("examiner.blocked")).toEqual([]);
    expect(lines("port.stuck").map((l) => [l.role, l.sentence])).toEqual([["Porter", "6970: The Porter could not go on: The capture tool hit its limit."]]);
    const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
    const boxes = report.boxes.map((b) => `${b.kind}:${b.pr}`);
    expect(boxes).toContain("retry:6970");
    expect(boxes).not.toContain("port-anyway:6970");
  });

  it("leaves the other items to their verdicts", async () => {
    const summary = await night({ items: ITEMS, merges: [], portAnyway: [6100] });
    expect(summary.legsRun).toContain(`${byPr(6100).id}/port`);
    expect(summary.phases[P6970.id]).toBe("done:passed");
  });
});

describe("every wait has a limit and the night ends at its end", () => {
  const DAY = 24 * 60 * 60_000;
  const only = (pr: number) => ({ items: [byPr(pr)], merges: [] as MergeTick[] });
  const at = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000);
  const nextNight = (): void => {
    ledger = createMemoryStore();
    clock.ms = Date.parse(START) + DAY;
  };
  const night2 = (more: Partial<NightOptions> = {}) => night({ endAt: new Date(Date.parse(END) + DAY), ...more });
  const PORT6970 = "pr:6970@08e038d/port";
  const minutesSincePush = (): number => (Date.parse(lines("item.parked")[0]!.t) - Date.parse(store.load(PORT6970)!.pushedAt!)) / 60_000;

  describe("the gate", () => {
    it("parks an item when SonarQube has given no gate 90 minutes after the push", async () => {
      crew.gateDelayMinutes = 100_000;
      const summary = await night({ ...only(6970), endAt: at(400) });
      expect(summary.phases[P6970.id]).toBe("done:parked");
      const sha7 = (store.load(PORT6970)!.output as PortOutput).headSha!.slice(0, 7);
      expect(lines("item.parked").map((l) => l.sentence)).toEqual([`6970: parked at gate-1. SonarQube had not analysed ${sha7} after 90 minutes of waiting.`]);
      expect(store.load(PORT6970)!.gateWaitMs).toBeGreaterThanOrEqual(90 * 60_000);
      expect(minutesSincePush()).toBeGreaterThanOrEqual(90);
      expect(minutesSincePush()).toBeLessThan(92);
      expect(crew.released).toContain("port 6970");
      expect(store.load("pr:6970@08e038d/gate-1")).toMatchObject({ status: "parked" });
    });

    it("counts the 90 minutes from the first poll of the head, not from the push, so time spent on other legs does not count", async () => {
      crew.gateDelayMinutes = 100_000;
      await night({ items: [byPr(6970), byPr(7311)], merges: [], endAt: at(500) });
      const record = store.load(PORT6970)!;
      const parked = lines("item.parked").find((l) => l.item === P6970.id)!;
      const firstPoll = Date.parse(record.gateFirstPollAt!);
      // Another item's verdict ran between the push and the first poll.
      expect(firstPoll - Date.parse(record.pushedAt!)).toBeGreaterThanOrEqual(5 * 60_000);
      expect((Date.parse(parked.t) - firstPoll) / 60_000).toBeGreaterThanOrEqual(90);
      expect((Date.parse(parked.t) - firstPoll) / 60_000).toBeLessThan(92);
      expect(record.gateWaitMs!).toBeLessThan(92 * 60_000);
    });

    it("does not count a long wait before the first poll toward the 90 minutes, across nights", async () => {
      crew.gateDelayMinutes = 100_000;
      await night({ ...only(6970), endAt: at(100) });
      const record = store.load(PORT6970)!;
      store.save({ ...record, gateWaitMs: 0, gateFirstPollAt: undefined });
      nextNight();
      const headSha = (store.load(PORT6970)!.output as PortOutput).headSha!;
      // The gate arrives 40 minutes into the next night, though the night began long after the push.
      crew.gateDelayMinutes = (clock.ms + 40 * 60_000 - crew.pushedAt.get(headSha)!) / 60_000;
      const second = await night2({ ...only(6970) });
      expect(second.phases[P6970.id]).toBe("done:passed");
      expect(lines("item.parked")).toEqual([]);
    });

    it("counts the 90 minutes across a restart, from the push time in the leg's record", async () => {
      crew.gateDelayMinutes = 100_000;
      const first = await night({ ...only(6970), endAt: at(100) });
      expect(first.phases[P6970.id]).toBe("wait");
      expect(lines("item.parked")).toEqual([]);
      ledger = createMemoryStore();
      const second = await night({ ...only(6970), endAt: at(400) });
      expect(second.phases[P6970.id]).toBe("done:parked");
      // The wait counts from the first poll, so the park comes at 90 minutes of polling: a little after 90 minutes from the push.
      expect(minutesSincePush()).toBeGreaterThanOrEqual(90);
      expect(minutesSincePush()).toBeLessThan(100);
      expect(store.load(PORT6970)!.gateWaitMs!).toBeLessThan(92 * 60_000);
    });

    it("counts them across nights too, only while a night runs: a later night waits out what is left, then parks", async () => {
      crew.gateDelayMinutes = 100_000;
      await night({ ...only(6970), endAt: at(100) });
      const waitedFirst = store.load(PORT6970)!.gateWaitMs!;
      expect(waitedFirst).toBeGreaterThan(0);
      expect(waitedFirst).toBeLessThan(90 * 60_000);
      nextNight();
      const nightStart = clock.ms;
      const second = await night2({ ...only(6970) });
      expect(second.phases[P6970.id]).toBe("done:parked");
      expect(lines("item.parked")[0]!.sentence).toContain("after 90 minutes of waiting");
      // The night between counts for nothing: the park comes once the two nights' waits add up to 90 minutes.
      const parkedAfter = Date.parse(lines("item.parked")[0]!.t) - nightStart;
      expect(parkedAfter).toBeGreaterThanOrEqual(90 * 60_000 - waitedFirst);
      expect(parkedAfter).toBeLessThan(90 * 60_000 - waitedFirst + 2 * 60_000);
      expect(store.load(PORT6970)!.gateWaitMs).toBeGreaterThanOrEqual(90 * 60_000);
    });

    it("gives a head pushed as one night ended its full 90 minutes on the next, rather than parking it at the first read", async () => {
      crew.gateDelayMinutes = 100_000;
      await night({ ...only(6970), endAt: at(100) });
      // As if the push had finished at the end: no waiting time was counted for it on that night.
      store.save({ ...store.load(PORT6970)!, gateWaitMs: 0 });
      nextNight();
      const headSha = (store.load(PORT6970)!.output as PortOutput).headSha!;
      // SonarQube's gate arrives 80 minutes into the next night, far more than 90 minutes after the push.
      crew.gateDelayMinutes = (clock.ms + 80 * 60_000 - crew.pushedAt.get(headSha)!) / 60_000;
      const second = await night2({ ...only(6970) });
      expect(second.phases[P6970.id]).toBe("done:passed");
      expect(lines("item.parked")).toEqual([]);
      expect(store.load(PORT6970)!.gateWaitMs).toBeGreaterThanOrEqual(79 * 60_000);
    });

    it("still uses a gate that SonarQube gives late, once it is there", async () => {
      crew.gateDelayMinutes = 100_000;
      await night({ ...only(6970), endAt: at(100) });
      nextNight();
      crew.gateDelayMinutes = 8;
      const second = await night2({ ...only(6970) });
      expect(second.phases[P6970.id]).toBe("done:passed");
      expect(lines("item.parked")).toEqual([]);
    });
  });

  describe("the end", () => {
    /** Tirion calls take 25 minutes, so the port's examine ends exactly at the end and its review may not start. */
    const cutPort = async () => {
      crew.tirionMinutes = 25;
      return night({ ...only(6970), endAt: at(80), stopNewPortsMin: 5 });
    };

    it("leaves a leg where it is when its next step would start after the end, and resumes it next night", async () => {
      const first = await cutPort();
      expect(first.phases[P6970.id]).toBe("port");
      expect(first.parked).toEqual([]);
      expect(store.load(PORT6970)).toMatchObject({ status: "running", inflightStep: "review" });
      expect(store.load(PORT6970)!.failures).toBeUndefined();
      expect(crew.count("push")).toBe(0);
      expect(crew.calls.filter((c) => c === "review 6970")).toEqual([]);

      nextNight();
      const second = await night2({ ...only(6970) });
      expect(second.resumed).toEqual([PORT6970]);
      expect(second.phases[P6970.id]).toBe("done:passed");
      expect(crew.calls.filter((c) => c === "port 6970")).toHaveLength(1);
      expect(crew.count("push")).toBe(1);
    });

    it("neither resumes a leg nor starts a merge at or after the end", async () => {
      await cutPort();
      nextNight();
      const none = await night({ ...only(6970), endAt: new Date(clock.ms) });
      expect(none.resumed).toEqual([]);
      expect(none.legsRun).toEqual([]);
      expect(store.load(PORT6970)!.status).toBe("running");
      const merges = await night({ endAt: new Date(clock.ms) });
      expect(merges.legsRun).toEqual([]);
      expect(crew.count("merge")).toBe(0);
    });

    it("writes leg.left for a leg whose next step the end refused, and the report carries the item to the next night", async () => {
      // The verdict leg starts 8 minutes before the end; Tirion's proposal takes 10, so the step after it may not start.
      crew.tirionMinutes = 10;
      const summary = await night({ ...only(6100), endAt: at(8) });
      const VERDICT6100 = legId(byPr(6100).id, "verdict");
      expect(summary.notReached).toEqual([]);
      const record = store.load(VERDICT6100)!;
      expect(record.status).toBe("running");
      const step = record.inflightStep!;
      expect(["proof", "base_run", "compare"]).toContain(step);
      const left = lines("leg.left");
      expect(left.map((l) => [l.sentence, l.data, l.leg])).toEqual([[`6100: the night ended before ${step}, so ${VERDICT6100} is left to resume next night.`, { leg_id: VERDICT6100, step, next: "resume" }, VERDICT6100]]);
      const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
      expect(report.items.find((i) => i.pr === 6100)!.carriedOver).toBe(`The night ended before ${step}.`);
      const body = renderIssue(report, { stripUrl: null }).body;
      expect(body).toContain("Carried to the next night (1)");
      expect(body).toContain(`Carried to the next night: 6100. The night ended before ${step}.`);
    });

    it("starts no verdict leg in the last 5 minutes, and one before that", async () => {
      const late = await night({ ...only(6100), endAt: at(4) });
      expect(late.legsRun).toEqual([]);
      expect(late.notReached).toEqual([byPr(6100).id]);
      const early = await night({ ...only(6100), endAt: at(60) });
      expect(early.legsRun).toEqual([`${byPr(6100).id}/verdict`]);
    });

    it("starts no gate repair in the last 30 minutes, and does the repair next night", async () => {
      const first = await night({ ...only(7311), endAt: at(60) });
      expect(first.phases[byPr(7311).id]).toBe("wait");
      expect(first.parked).toEqual([]);
      expect(crew.calls).not.toContain("repair 7311");
      expect(store.load("pr:7311@08e038d/gate-1")).toMatchObject({ status: "running", inflightStep: "repair" });
      expect(store.load("pr:7311@08e038d/gate-1")!.failures).toBeUndefined();
      expect(lines("gate.failed")).toEqual([]);
      // The repair rule refused it, not the end: the line and the report say so.
      expect(lines("leg.left").map((l) => l.sentence)).toEqual(["7311: No repair starts in the last 30 minutes, so pr:7311@08e038d/gate-1 is left to resume next night."]);
      const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
      const body = renderIssue(report, { stripUrl: null }).body;
      expect(body).toContain("Carried to the next night: 7311. No repair starts in the last 30 minutes.");
      expect(body).not.toContain("the night ended");

      nextNight();
      const second = await night2({ ...only(7311) });
      expect(second.resumed).toEqual(["pr:7311@08e038d/gate-1"]);
      expect(crew.calls).toContain("repair 7311");
      expect(second.phases[byPr(7311).id]).toBe("done:passed");
    });

    it("stops no new work after a Tirion call was stopped at the end, and says so in the ledger", async () => {
      crew.failures = [{ call: "port 6970", error: () => new NightEnded("Stopped.", true), times: 1 }];
      const summary = await night({ ...only(6970), endAt: at(300) });
      expect(summary.phases[P6970.id]).toBe("port");
      expect(summary.parked).toEqual([]);
      expect(store.load(PORT6970)).toMatchObject({ status: "running", inflightStep: "port" });
      expect(store.load(PORT6970)!.failures).toBeUndefined();
      expect(store.load(PORT6970)!.wasted).toBeUndefined();
      const stopped = lines("tirion.stopped");
      expect(stopped).toHaveLength(1);
      expect(stopped[0]).toMatchObject({ role: "Porter", item: P6970.id, leg: PORT6970, loud: true });
      expect(stopped[0]!.sentence).toBe(`6970: Tirion was still working at port at the end of the night, so it was stopped and ${PORT6970} is left to resume next night.`);

      nextNight();
      const second = await night2({ ...only(6970) });
      expect(second.resumed).toEqual([PORT6970]);
      expect(second.phases[P6970.id]).toBe("done:passed");
    });
  });

  describe("a Reviewer that could not run", () => {
    const fail = (kind: "failed" | "window_limit" | "no_answer", message: string, times: number, resetInMin?: number) => {
      crew.failures = [{ call: "review 6970", error: () => new ReviewerStopped(kind, message, resetInMin === undefined ? null : clock.ms + resetInMin * 60_000), times }];
    };
    const reviews = (): number => crew.calls.filter((c) => c === "review 6970").length;
    const notDecisions = (): void => {
      expect(lines("reviewer.downgraded")).toEqual([]);
      expect(lines("port.needs_decision")).toEqual([]);
    };

    it("tries a failed run again after the window's 15 minutes, and goes on when it then answers", async () => {
      fail("failed", "claude: boom", 1);
      const summary = await night({ ...only(6970), endAt: at(300) });
      expect(summary.phases[P6970.id]).toBe("done:passed");
      expect(reviews()).toBe(2);
      expect(clock.sleeps).toContain(15 * 60_000);
      expect(store.load(PORT6970)!.reviewer).toEqual({ failed: 1, noAnswer: 0 });
      expect(crew.count("push")).toBe(1);
      notDecisions();
    });

    it("parks the item after the third failed run with the first line of the error, and offers a retry", async () => {
      fail("failed", "claude: boom", 99);
      const summary = await night({ ...only(6970), endAt: at(400) });
      expect(summary.phases[P6970.id]).toBe("done:parked");
      expect(reviews()).toBe(3);
      expect(clock.sleeps.filter((ms) => ms === 15 * 60_000)).toHaveLength(2);
      expect(lines("item.parked").map((l) => l.sentence)).toEqual(["6970: parked at port (review). The Reviewer could not run: claude: boom."]);
      expect(crew.count("push")).toBe(0);
      notDecisions();
      const report = summarise(readLedger(ledger.read()), { runId: "2026-12-21", queueTotal: 1, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec" });
      expect(report.boxes.map((b) => `${b.kind}:${b.pr}`)).toContain("retry:6970");
    });

    it("waits for the reset time when the usage limit was reached, and says so as a window wait", async () => {
      fail("window_limit", "Claude AI usage limit reached", 1, 40);
      const summary = await night({ ...only(6970), endAt: at(400) });
      expect(summary.phases[P6970.id]).toBe("done:passed");
      expect(lines("window.wait")[0]).toMatchObject({ role: "Reviewer", data: { window_wait_min: 40, step: "review" } });
      expect(clock.sleeps).toContain(40 * 60_000);
    });

    it("tries a run with no answer line once more at once, without the wait", async () => {
      fail("no_answer", "it gave no PASS, FIX or DECISION line.", 1);
      const summary = await night({ ...only(6970), endAt: at(300) });
      expect(summary.phases[P6970.id]).toBe("done:passed");
      expect(reviews()).toBe(2);
      expect(clock.sleeps.every((ms) => ms === 60_000)).toBe(true);
      notDecisions();
    });

    it("parks the item when the second run gives no answer line either", async () => {
      fail("no_answer", "it gave no PASS, FIX or DECISION line.", 99);
      const summary = await night({ ...only(6970), endAt: at(300) });
      expect(summary.phases[P6970.id]).toBe("done:parked");
      expect(reviews()).toBe(2);
      expect(lines("item.parked")[0]!.sentence).toBe("6970: parked at port (review). The Reviewer could not run: it gave no PASS, FIX or DECISION line.");
      notDecisions();
    });

    it("counts the failed runs across nights", async () => {
      fail("failed", "claude: boom", 99);
      // The night ends during the first wait.
      const first = await night({ ...only(6970), endAt: at(45), stopNewPortsMin: 5 });
      expect(first.phases[P6970.id]).toBe("port");
      expect(store.load(PORT6970)!.reviewer).toEqual({ failed: 1, noAnswer: 0 });
      nextNight();
      const second = await night2({ ...only(6970) });
      expect(second.phases[P6970.id]).toBe("done:parked");
      expect(reviews()).toBe(3);
    });
  });
});

describe("the report of a real night", () => {
  // As the command does, the context lists tonight's queue, so an item no line names still has its row and its box.
  const CONTEXT: RunContext = { runId: "2026-12-21", queueTotal: 3, mergeCap: 5, mergeCapNext: 8, nextStartHm: "19:00", nextDate: "22 Dec", items: ITEMS.map(({ pr }) => ({ pr })) };
  const issue = (): string => renderIssue(summarise(readLedger(ledger.read()), CONTEXT, storedItems(store)), { stripUrl: null }).body;
  const itemOf = (pr: number): Item => ITEMS.find((item) => item.pr === pr)!;
  const alone = (pr: number, more: Partial<NightOptions> = {}) =>
    night({ items: [itemOf(pr)], merges: [], ticks: { prs: [], oneRunBox: false }, endAt: new Date(clock.ms + 8 * 60 * 60_000), ...more });
  const failing = (metric: string, value: string, threshold: string): GateReading => ({
    gate: { status: "ERROR", failed: [{ metric, value, threshold, comparator: "GT" }] },
    issues: [],
  });
  const withGates = (pr: number, gates: GateReading[]): void => {
    crew = new FakeCrew(clock, { [pr]: { verdict: "VALID_TO_PORT", reason: "", base: "fail", gates } });
  };

  it("says what a gate that failed once failed on", async () => {
    withGates(6970, [failing("new_duplicated_lines_density", "5.2", "3"), OK_GATE]);
    await alone(6970);
    expect(lines("gate.failed")[0]!.data).toMatchObject({ gate_try: 1, condition: "duplicated lines in new code", value: "5.2%", threshold: "3%" });
    const body = issue();
    expect(body).toContain("6970: SonarQube failed it on duplicated lines in new code (5.2%, needs 3%).");
    expect(body).toContain("6970 try 1: duplicated lines in new code 5.2%, needs 3%\n");
    expect(body).toContain("The gate raised a condition on 1 of 1 port, in 1 of 2 scans.");
    expect(body).toContain("SonarQube passed on try 2");
    expect(body).not.toContain("a condition ,");
  });

  it("counts the third failed try, which parks the port, as a failed scan", async () => {
    withGates(7311, [NEW_ISSUES_GATE]);
    await alone(7311);
    const file = "packages/mermaid/src/diagrams/flowchart/flowDb.ts";
    expect(lines("gate.parked")[0]!.data).toMatchObject({ gate_try: 3, condition: "new issues", value: "2", threshold: "0", file, rule: "typescript:S1854" });
    const body = issue();
    expect(body).toMatch(/Parked: 7311 \(#\d+\)\. SonarQube failed it 3 times on new issues, last 2, needs 0\./);
    expect(body).toContain(`7311 try 3: new issues 2, needs 0 · \`${file}\` · typescript:S1854 "Remove this useless assignment to a local variable"`);
    expect(body).toContain("SonarQube: 1 port scanned, 0 passed first time, 2 new issues</summary>");
    expect(body).toContain("The gate raised a condition on 1 of 1 port, in 3 of 3 scans.");
    expect(body).toContain("SonarQube failed on tries 1, 2 and 3");
    expect(body).toContain("parked at gate-3, 3 tries, new issues");
  });

  it("says what the gate failed on when the first try parks the port", async () => {
    withGates(6970, [failing("new_security_hotspots_reviewed", "0.0", "100")]);
    await alone(6970);
    const body = issue();
    expect(body).toMatch(/Parked: 6970 \(#\d+\)\. SonarQube failed it on reviewed security hotspots \(0\.0%, needs 100%\)\./);
    expect(body).toContain("6970 try 1: reviewed security hotspots 0.0%, needs 100%");
    expect(body).toContain("New security hotspots: waiting for your review");
  });

  /** The next evening: the same store and world, a new ledger, and a night of `minutes`. */
  const nextEvening = (minutes: number): Date => {
    ledger = createMemoryStore();
    clock.ms = Date.parse(START) + 24 * 60 * 60_000;
    return new Date(clock.ms + minutes * 60_000);
  };

  it("names the ticked ports a night ended without starting, and offers their boxes again", async () => {
    const asked = { verdict: "NEEDS_DECISION" as const, reason: "It changes a default.", base: "fail" as const };
    crew = new FakeCrew(clock, { 6100: asked, 6970: asked, 7311: asked });
    const everything = { merges: [], ticks: { prs: [], oneRunBox: false } };
    await night({ ...everything, endAt: new Date(clock.ms + 8 * 60 * 60_000) });

    const summary = await night({ ...everything, endAt: nextEvening(45), portAnyway: [6100, 6970, 7311] });

    expect(crew.calls).toContain("port 6100");
    expect(summary.notReached).toEqual([itemOf(6970).id, itemOf(7311).id]);
    expect(lines("run.end")[0]!.sentence).toMatch(/2 not reached\.$/);
    const body = issue();
    expect(body).toContain("2 ticked ports were not reached, so their boxes are offered again.");
    expect(body).toContain("Not reached: 6970, 7311\n");
    expect(body).toContain("Not reached (2)");
    for (const pr of [6970, 7311]) expect(body).toMatch(new RegExp(`- \\[ \\] Port ${pr} .*anyway: It changes a default\\.`));
  });

  it("names a port tried again that never got time to start", async () => {
    withGates(6970, [NEW_ISSUES_GATE]);
    await alone(6970);
    resetAttempts(store, 6970);

    const summary = await alone(6970, { endAt: nextEvening(20), retries: [6970] });

    expect(summary.legsRun).toEqual([]);
    expect(summary.notReached).toEqual([itemOf(6970).id]);
    const body = issue();
    expect(body).toContain("1 ticked port was not reached, so its box is offered again.");
    expect(body).toContain("- [ ] Try 6970 again. Not reached, below.");
    expect(body).toContain("Not reached: 6970\n");
  });
});
