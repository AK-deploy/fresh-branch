import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLine, readLedger } from "../src/ledger.js";
import { ledgerWithLog, mkdirp, readJson, runPaths, runPathsIn, writeJson, writeWorkerPid } from "../src/runFolder.js";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-folder-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("runPaths", () => {
  it("puts every file of a night under runs/<date>", () => {
    const paths = runPaths(root, "2026-12-21");
    expect(paths.dir).toBe(join(root, "runs", "2026-12-21"));
    expect(paths.ledger).toBe(join(root, "runs", "2026-12-21", "ledger.jsonl"));
    expect(paths.log.endsWith("run.log")).toBe(true);
    expect(paths.report.endsWith("report.md")).toBe(true);
    expect(paths.strip.endsWith("strip.svg")).toBe(true);
    expect(paths.witness.endsWith("witness.jsonl")).toBe(true);
    expect(Object.values(paths).some((p) => p.endsWith("checkpoints"))).toBe(false); // checkpoints live in <root>/state
  });

  it("names the same files for a folder that is already named", () => {
    expect(runPathsIn(join(root, "runs", "2026-12-21"))).toEqual(runPaths(root, "2026-12-21"));
  });

  it("refuses a date that is not written yyyy-mm-dd", () => {
    expect(() => runPaths(root, "21 Dec")).toThrow("yyyy-mm-dd");
  });
});

describe("the worker id file", () => {
  it("is worker.pid in the run folder, rewritten whole at each start and with no temporary file left", () => {
    const paths = runPaths(root, "2026-12-21");
    expect(paths.workerPid).toBe(join(root, "runs", "2026-12-21", "worker.pid"));
    mkdirp(paths.dir);
    writeWorkerPid(paths, 4242);
    expect(readFileSync(paths.workerPid, "utf8")).toBe("4242\n");
    writeWorkerPid(paths, 4300);
    expect(readFileSync(paths.workerPid, "utf8")).toBe("4300\n");
    expect(readdirSync(paths.dir)).toEqual(["worker.pid"]);
  });
});

describe("readJson and writeJson", () => {
  it("round-trips a value and gives null for a missing file", () => {
    const path = join(root, "x.json");
    expect(readJson(path)).toBeNull();
    writeJson(path, { a: 1 });
    expect(readJson(path)).toEqual({ a: 1 });
  });

  it("does not hide a file that is not JSON", () => {
    const path = join(root, "bad.json");
    writeFileSync(path, "{", "utf8");
    expect(() => readJson(path)).toThrow();
  });

  it("does not hide a read that fails for another reason", () => {
    expect(() => readJson(root)).toThrow();
  });
});

describe("ledgerWithLog", () => {
  it("appends each ledger line to the ledger and one plain sentence to the log", () => {
    const paths = runPaths(root, "2026-12-21");
    const store = ledgerWithLog(paths);
    expect(store.read()).toBe("");
    appendLine(store, { t: "2026-12-21T19:02:11+05:30", leg: "run", superstep: 1, kind: "readback", role: "Intake", item: null, sentence: "Read back: 3 of 4 ticked.", loud: true, data: {} });
    appendLine(store, { t: "2026-12-21T19:03:00+05:30", leg: "run", superstep: 2, kind: "queue.changed", role: "Intake", item: null, sentence: "Nothing new.", loud: true, data: {} });
    expect(readLedger(readFileSync(paths.ledger, "utf8"))).toHaveLength(2);
    const log = readFileSync(paths.log, "utf8").trimEnd().split("\n");
    expect(log).toHaveLength(2);
    expect(log[0]).toContain("19:02:11  Intake");
    expect(log[0]).toContain("Read back: 3 of 4 ticked.");
  });

  it("makes the folder on first use", () => {
    const dir = join(root, "a", "b");
    mkdirp(dir);
    mkdirp(dir);
    expect(readJson(join(dir, "none.json"))).toBeNull();
  });
});
