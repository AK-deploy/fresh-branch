import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkpointDir, fileCheckpointStore } from "../src/checkpoints.js";
import type { CheckpointStore } from "../src/checkpoints.js";
import { createMemoryStore, readLedger } from "../src/ledger.js";
import type { LedgerStore } from "../src/ledger.js";
import { LegStopped } from "../src/legs.js";
import { accountTime } from "../src/timeStates.js";
import { oldestFirst, runNight } from "../src/worker.js";
import type { NightOptions } from "../src/worker.js";
import { FakeClock, FakeCrew } from "./fakeCrew.js";
import { END, ITEMS, MERGE_ITEM, MERGE_TICK, START, scripts } from "./nightFixture.js";

let root = "";
let store: CheckpointStore;
let ledger: LedgerStore;
let clock: FakeClock;
let crew: FakeCrew;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-worker-"));
  store = fileCheckpointStore(checkpointDir(root, "2026-12-21"));
  ledger = createMemoryStore();
  clock = new FakeClock(START);
  crew = new FakeCrew(clock, { ...scripts(), [MERGE_ITEM.pr]: { verdict: "VALID_TO_PORT", reason: "", base: "fail" } });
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
    const summary = await night({ items: [ITEMS[2]!], merges: [] });
    expect(summary.phases["pr:6970@08e038d"]).toBe("wait");
    expect(clock.ms).toBeGreaterThanOrEqual(Date.parse(END));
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
