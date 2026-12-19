import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCaptures, lastLines } from "../src/capture.js";
import { firstLineOf, parsePortLine, parseVerdict } from "../src/crew.js";
import { addedEntries, checkDecisionFile } from "../src/decisions.js";
import { addedLiterals } from "../src/evidence.js";
import { errorLines } from "../src/examiner.js";
import { parseFileMap } from "../src/fileMap.js";
import { readDeaths } from "../src/kills.js";
import { appendLine, createMemoryStore, readLedger } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { parseNotes, parseReview } from "../src/reviewer.js";
import { parseTicks } from "../src/readback.js";
import { inParentheses } from "../src/report.js";
import { scanText } from "../src/secrets.js";
import { readWitnesses } from "../src/timer.js";

/** The breaks every reader treats as the end of a line. */
const BREAKS: [string, string][] = [
  ["a bare \\r", "\r"],
  ["\\r\\n", "\r\n"],
  ["\\n", "\n"],
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
];

describe.each(BREAKS)("every reader of text takes %s as the end of a line", (_name, br) => {
  it("reads the PORT line after the break, last line wins", () => {
    expect(parsePortLine(`Working.${br}PORT: STUCK the build is slow.`)).toEqual({ kind: "stuck", sentence: "the build is slow." });
    expect(parsePortLine(`PORT: DONE${br}${br}PORT: NEEDS_DECISION asks for a v12 change.${br}`)).toEqual({ kind: "needs_decision", sentence: "asks for a v12 change." });
    expect(parsePortLine(`PORT: STUCK a${br}PORT: DONE`)).toEqual({ kind: "done" });
    // A PORT mark that is not at the start of its line stays no line.
    expect(parsePortLine(`I said${br}PORT: DONE`)).toEqual({ kind: "done" });
    expect(parsePortLine(`I said PORT: DONE${br}fine`)).toBeNull();
  });

  it("reads the verdict, its reason and the first line", () => {
    expect(parseVerdict(`Thinking.${br}VERDICT: VALID_TO_PORT${br}REASON: The bug survives.`)).toEqual({ verdict: "VALID_TO_PORT", reason: "The bug survives." });
    expect(parseVerdict(`VERDICT:${br}${br}OBSOLETE_IN_V13${br}REASON: gone.`)).toEqual({ verdict: "OBSOLETE_IN_V13", reason: "gone." });
    expect(firstLineOf(`${br}${br}  first  ${br}second`)).toBe("first");
  });

  it("reads the CAPTURE lines", () => {
    const parsed = parseCaptures(`Done.${br}CAPTURE: class: a new fixture${br}- CAPTURE: state${br}CAPTURE: class${br}PORT: DONE`);
    expect(parsed.types).toEqual(["class", "state"]);
    expect(parsed.reasons).toEqual({ class: "a new fixture" });
    expect(parsed.bad).toEqual([]);
    expect(lastLines(`a${br}b${br}c${br}d`, 2)).toBe("c\nd");
  });

  it("reads the Reviewer's notes and last answer line", () => {
    expect(parseNotes(`NOTE: Rename it.${br}NOTE: Move it.`)).toEqual(["Rename it.", "Move it."]);
    expect(parseReview(0, `NOTE: One.${br}FIX: Add the entry.${br}`)).toEqual({ outcome: "fix", note: "Add the entry.", notes: ["One."] });
    expect(parseReview(0, `FIX: Add it.${br}PASS`)).toEqual({ outcome: "pass", note: "" });
  });

  it("reads the lines of a decision file and of a divergence file that is not JSON", () => {
    const text = `# D7: Why${br}${br}Body.${br}The owner said yes.${br}`;
    expect(checkDecisionFile({ id: 7, line: "The owner said yes.", text, added: [] }).ok).toBe(true);
    expect(checkDecisionFile({ id: 7, line: "Nope.", text, added: [] }).ok).toBe(false);
    expect(addedEntries(`one${br}two`, `one${br}two${br}three${br}four`)).toEqual(["three", "four"]);
  });

  it("reads the lines of a diff, of a file map, of an issue body and of error output", () => {
    const diff = `+++ b/a.spec.ts${br}+expect(x).toBe(4242);${br}+expect(y).toBe(5151);`;
    expect(addedLiterals(diff)).toEqual(addedLiterals(diff.split(br).join("\n")));
    expect(addedLiterals(diff).length).toBeGreaterThan(0);
    const map = ["## Diagram packages, conformance folders, and fixture folders", "| v12 | Fixtures | Conformance | v13 package |", "| --- | --- | --- | --- |", "| `a` | `fa` | `ca` | `packages/diagram-a/` |"].join(br);
    expect(parseFileMap(map)).toEqual([{ v12: "a", pkg: "packages/diagram-a", conformance: ["ca"], fixtures: ["fa"] }]);
    const ticks = parseTicks(`- [x] one <!-- fb:2026-12-21:own-merges -->${br}- [ ] two <!-- fb:2026-12-21:cap -->`);
    expect(ticks.map((t) => [t.kind, t.ticked])).toEqual([["own-merges", true], ["cap", false]]);
    expect(errorLines(`ok${br}a.ts(1,2): error TS1: bad${br}b.ts(3,4): error TS2: worse${br}Found 2 errors.`)).toEqual(["a.ts: error TS1: bad", "b.ts: error TS2: worse"].map((s) => errorLines(s)[0]));
    expect(inParentheses(`none${br}a (the words) b`)).toBe("the words");
    expect(scanText("f", `fine${br}ghp_${"a".repeat(36)}`).map((h) => h.line)).toEqual([2]);
  });

  it("reads the ledger, the deaths and the witnesses one line to a kill-torn line", () => {
    const sample = readFileSync(new URL("./fixtures/sample-night.ledger.jsonl", import.meta.url), "utf8");
    const original = sample.split("\n").filter((l) => l.trim() !== "");
    const joined = original.join(br) + br;
    expect(readLedger(joined)).toEqual(readLedger(sample));
    expect(readLedger(joined).length).toBeGreaterThan(0);
    const death = (pid: number) => JSON.stringify({ t: "2026-12-21T19:00:00+05:30", pid, code: 1, signal: null });
    expect(readDeaths(`${death(1)}${br}${death(2)}${br}`).map((d) => d.pid)).toEqual([1, 2]);
    const witness = (pid: number) => JSON.stringify({ killed_at: "2026-12-21T19:00:00+05:30", pid, step: "port" });
    expect(readWitnesses(`${witness(3)}${br}${witness(4)}`).map((w) => w.pid)).toEqual([3, 4]);
  });
});

describe("a line a store appends survives U+2028 and U+2029 in its words", () => {
  it("writes the ledger line on one line and reads it back whole", () => {
    const store = createMemoryStore();
    const line: LedgerLine = {
      t: "2026-12-21T19:02:11+05:30",
      leg: "run",
      superstep: 1,
      kind: "readback",
      role: "Intake",
      item: null,
      sentence: "Read back\u2028one\u2029two\rthree.",
      loud: true,
      data: {},
    };
    appendLine(store, line);
    appendLine(store, { ...line, superstep: 2 });
    expect(store.read().split(/\r\n|[\n\r\u2028\u2029]/).filter((l) => l !== "")).toHaveLength(2);
    expect(readLedger(store.read())).toEqual([line, { ...line, superstep: 2 }]);
  });
});
