import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCheckpointStore } from "../src/checkpoints.js";
import type { LegRecord } from "../src/checkpoints.js";
import { readCopyPrs } from "../src/commands.js";
import { checkCopyPrs, copyPrViewArgs, outsideChange, parseCopyPrView } from "../src/copyPrs.js";
import type { CopyPrView } from "../src/copyPrs.js";
import { TransientError } from "../src/failures.js";
import { resetAttempts } from "../src/queue.js";
import { storedItems } from "../src/storeFacts.js";

const HEAD = "a".repeat(40);
const OPEN: CopyPrView = { state: "OPEN", mergedAt: null, headRefOid: HEAD };

function record(pr: number, leg: string, output: unknown): LegRecord {
  const item = `pr:${pr}@1111111`;
  return { legId: `${item}/${leg}`, item, leg, status: "finished", input: { item: { id: item, pr, title: "t", createdAt: "2025-01-02T00:00:00Z", diagramType: "gantt" } }, checkpoint: null, output, starts: {}, inflightStep: null, updatedAt: "2026-12-20T15:00:00Z" };
}
const port = (pr: number, prNumber: number) => record(pr, "port", { ready: true, reason: "", branch: `port/${pr}`, headSha: HEAD, prNumber, prUrl: "u", carried: true, fixturesOutsideType: 0, checksGreen: true });

describe("reading a copy pull request", () => {
  it("asks gh for its state, merge time and head", () => {
    expect(copyPrViewArgs("o/copy", 45)).toEqual(["pr", "view", "45", "--repo", "o/copy", "--json", "state,mergedAt,headRefOid"]);
    expect(parseCopyPrView(JSON.stringify({ state: "merged", mergedAt: "2026-12-20T01:00:00Z", headRefOid: HEAD }))).toEqual({ state: "MERGED", mergedAt: "2026-12-20T01:00:00Z", headRefOid: HEAD });
    expect(parseCopyPrView(JSON.stringify({ state: "OPEN", mergedAt: "", headRefOid: "" }))).toEqual({ state: "OPEN", mergedAt: null, headRefOid: null });
    expect(() => parseCopyPrView("{}")).toThrow("has no state");
  });

  it("tells a merge, a close and a new head from a pull request that stands as Fresh Branch left it", () => {
    expect(outsideChange(OPEN, 45, HEAD)).toBeNull();
    expect(outsideChange(OPEN, 45, HEAD.slice(0, 7))).toBeNull();
    expect(outsideChange(OPEN, 45, undefined)).toBeNull();
    expect(outsideChange({ ...OPEN, state: "CLOSED" }, 45, HEAD)).toEqual({ state: "closed", prNumber: 45, headSha: HEAD, sentence: "#45 was closed outside Fresh Branch." });
    expect(outsideChange({ ...OPEN, state: "MERGED", mergedAt: "x" }, 45, HEAD)?.sentence).toBe("#45 was merged outside Fresh Branch.");
    expect(outsideChange({ ...OPEN, headRefOid: "b".repeat(40) }, 45, HEAD)).toMatchObject({ state: "head_changed", sentence: "#45 has a new head that Fresh Branch did not push." });
  });
});

describe("checkCopyPrs", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fresh-branch-copy-prs-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const now = () => new Date("2026-12-21T13:30:00Z");

  it("records each change once and says it once; a merged or closed one is not read again", async () => {
    const store = fileCheckpointStore(dir);
    store.save(port(7513, 45));
    store.save(port(7035, 42));
    store.save(port(8010, 44));
    store.save(record(8010, "merge", { merged: true, reason: "ticked", sentence: "" }));
    const asked: number[] = [];
    const views: Record<number, CopyPrView> = { 42: OPEN, 45: { ...OPEN, state: "CLOSED" } };
    const view = async (n: number) => {
      asked.push(n);
      return views[n]!;
    };
    expect(await checkCopyPrs(store, view, now)).toEqual({ sentences: ["#45 was closed outside Fresh Branch."] });
    // 8010 merged through Fresh Branch: nothing to ask.
    expect(asked).toEqual([42, 45]);
    expect(store.load("pr:7513@1111111/copy-pr")).toMatchObject({ status: "finished", output: { state: "closed", prNumber: 45 }, updatedAt: "2026-12-21T13:30:00.000Z" });
    const stored = storedItems(store).find((s) => s.pr === 7513)!;
    expect(stored.outside?.state).toBe("closed");

    asked.length = 0;
    expect(await checkCopyPrs(store, view, now)).toEqual({ sentences: [] });
    expect(asked).toEqual([42]);
  });

  it("reads a pull request with a new head again, and says so only when it moves on", async () => {
    const store = fileCheckpointStore(dir);
    store.save(port(7035, 42));
    let head = "b".repeat(40);
    const view = async () => ({ ...OPEN, headRefOid: head });
    expect((await checkCopyPrs(store, view, now)).sentences).toEqual(["#42 has a new head that Fresh Branch did not push."]);
    expect((await checkCopyPrs(store, view, now)).sentences).toEqual([]);
    head = "c".repeat(40);
    expect((await checkCopyPrs(store, view, now)).sentences).toEqual(["#42 has a new head that Fresh Branch did not push."]);
    // A "Try again" forgets it with the port.
    expect(resetAttempts(store, 7035).sort()).toEqual(["pr:7035@1111111/copy-pr", "pr:7035@1111111/port"]);
  });

  it("stops at a read that fails, keeping what it found before", async () => {
    const store = fileCheckpointStore(dir);
    store.save(port(7035, 42));
    store.save(port(7513, 45));
    const view = async (n: number) => {
      if (n === 45) throw new Error("gh: Could not resolve to a PullRequest.");
      return { ...OPEN, state: "MERGED" };
    };
    const done = await checkCopyPrs(store, view, now);
    expect(done.sentences).toEqual(["#42 was merged outside Fresh Branch."]);
    expect(String(done.failed)).toContain("Could not resolve");
  });
});

describe("readCopyPrs at the night start", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fresh-branch-copy-prs-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads each pull request through the network retry and writes what it found to the log", async () => {
    const store = fileCheckpointStore(join(dir, "state"));
    store.save(port(7513, 45));
    let ms = Date.parse("2026-12-21T13:30:00Z");
    const errors: string[] = [];
    const calls: string[][] = [];
    let fails = 1;
    const tools = async (_tool: string, args: string[]) => {
      calls.push(args);
      if (fails-- > 0) throw new TransientError("The network is down.");
      return JSON.stringify({ state: "CLOSED", mergedAt: null, headRefOid: HEAD });
    };
    const io = { now: () => new Date(ms), sleep: async (wait: number) => void (ms += wait), err: (line: string) => void errors.push(line) };
    const log = join(dir, "run.log");
    expect(await readCopyPrs(store, tools, "o/copy", io, log)).toEqual(["#45 was closed outside Fresh Branch."]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(copyPrViewArgs("o/copy", 45));
    expect(errors[0]).toMatch(/^The read of copy pull request #45 could not reach the network/);
    expect(readFileSync(log, "utf8")).toContain("#45 was closed outside Fresh Branch.\n");
  });

  it("lets the night run on when GitHub cannot say", async () => {
    const store = fileCheckpointStore(join(dir, "state"));
    store.save(port(7513, 45));
    const errors: string[] = [];
    const tools = async () => {
      throw new Error("gh: not found.");
    };
    const io = { now: () => new Date(), sleep: async () => undefined, err: (line: string) => void errors.push(line) };
    expect(await readCopyPrs(store, tools, "o/copy", io, join(dir, "run.log"))).toEqual([]);
    expect(errors).toEqual(["The copy pull requests could not all be read from GitHub, so the rest keep what the store says: gh: not found."]);
  });
});
