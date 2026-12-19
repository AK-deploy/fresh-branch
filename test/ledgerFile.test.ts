import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLine, readLedger } from "../src/ledger.js";
import { createFileStore } from "../src/ledgerFile.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fresh-branch-ledger-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("createFileStore", () => {
  const sample = {
    t: "2026-12-21T19:02:11+05:30",
    leg: "run",
    superstep: 1,
    kind: "readback",
    role: "Intake",
    item: null,
    sentence: "Read back: 3 of 4 ticked on the 20 Dec report at 08:12.",
    loud: true,
    data: {},
  } as const;

  it("reads an empty string when the file does not exist yet", () => {
    expect(createFileStore(join(dir, "missing.jsonl")).read()).toBe("");
  });

  it("appends lines to the file and reads them back", () => {
    const store = createFileStore(join(dir, "ledger.jsonl"));
    appendLine(store, sample);
    appendLine(store, { ...sample, superstep: 2 });
    expect(readLedger(store.read())).toHaveLength(2);
  });

  it("fails on an error other than a missing file", () => {
    const path = join(dir, "not-a-file");
    writeFileSync(join(dir, "x"), "");
    expect(() => createFileStore(join(dir, "x", "inside")).read()).toThrow();
    expect(path).toBeTruthy();
  });
});
