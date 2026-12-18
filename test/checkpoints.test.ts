import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileCheckpointStore, legFileName, stateDir, writeAtomic } from "../src/checkpoints.js";
import type { LegRecord } from "../src/checkpoints.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-checkpoints-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function record(legId: string, updatedAt: string, status: LegRecord["status"] = "running"): LegRecord {
  const [item = "", leg = ""] = legId.split("/");
  return { legId, item, leg, status, input: { n: 1 }, checkpoint: null, output: null, starts: {}, inflightStep: null, updatedAt };
}

describe("stateDir", () => {
  it("puts checkpoints in one state folder that every night shares, outside runs/<date>", () => {
    expect(stateDir("/lab")).toBe(join("/lab", "state"));
  });
});

describe("writeAtomic", () => {
  it("leaves only the target file behind", () => {
    const path = join(root, "a.json");
    writeAtomic(path, "one");
    writeAtomic(path, "two");
    expect(readdirSync(root)).toEqual(["a.json"]);
  });
});

describe("fileCheckpointStore", () => {
  it("makes its folder, saves, loads and lists leg records", () => {
    const dir = stateDir(root);
    const store = fileCheckpointStore(dir);
    expect(store.journalPath).toBe(join(dir, "tool-journal.jsonl"));
    expect(store.runStorePath).toBe(join(dir, "omega", "runs.json"));
    expect(store.load("pr:1@abc1234/verdict")).toBeNull();
    store.save(record("pr:2@abc1234/port", "2026-12-21T14:00:00.000Z"));
    store.save(record("pr:1@abc1234/verdict", "2026-12-21T13:00:00.000Z", "finished"));
    expect(store.load("pr:1@abc1234/verdict")?.status).toBe("finished");
    expect(store.list().map((r) => r.legId)).toEqual(["pr:1@abc1234/verdict", "pr:2@abc1234/port"]);
  });

  it("overwrites a record in place and ignores temporary files a kill left", () => {
    const store = fileCheckpointStore(root);
    store.save(record("pr:1@abc1234/verdict", "2026-12-21T13:00:00.000Z"));
    store.save({ ...record("pr:1@abc1234/verdict", "2026-12-21T13:05:00.000Z"), status: "finished" });
    writeFileSync(join(root, `${legFileName("pr:1@abc1234/port")}.123.tmp`), "{\"torn");
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]?.status).toBe("finished");
  });

  it("says so when a leg file does not hold a leg record", () => {
    const store = fileCheckpointStore(root);
    writeFileSync(join(root, legFileName("pr:1@abc1234/verdict")), "{\"legId\":1}");
    expect(() => store.load("pr:1@abc1234/verdict")).toThrow(/does not hold a leg record/);
  });

  it("forgets a record, and does nothing for one that is not there", () => {
    const store = fileCheckpointStore(root);
    const record: LegRecord = { legId: "pr:1@abc1234/verdict", item: "pr:1@abc1234", leg: "verdict", status: "parked", input: {}, checkpoint: null, output: null, starts: {}, inflightStep: null, updatedAt: "2026-12-21T13:00:00.000Z" };
    store.save(record);
    store.remove(record.legId);
    expect(store.load(record.legId)).toBeNull();
    expect(() => store.remove(record.legId)).not.toThrow();
  });

  it("names files so that ids with slashes and colons stay in one folder", () => {
    expect(legFileName("pr:7311@08e038d/gate-1")).toBe("pr%3A7311%4008e038d%2Fgate-1.leg.json");
  });
});
