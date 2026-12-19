import { describe, expect, it } from "vitest";
import { CAPTURE_RULE, captureBody, captureCommand, captureSentence, lastLines, parseCaptures, withCapture } from "../src/capture.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("capture readers on long hostile text", () => {
  it("read decorated CAPTURE lines as before", () => {
    expect(parseCaptures("Done.\n> **CAPTURE: class: the fixture changed.**\r\n  - CAPTURE:\t`flowchart`\nCAPTURE: no way\nsay CAPTURE: pie")).toEqual({
      types: ["class", "flowchart"],
      bad: ["no way"],
      reasons: { class: "the fixture changed" },
    });
    expect(lastLines("a\nb\nc \n\n", 2)).toBe("b\nc");
    expect(captureBody([{ type: "pie", seconds: 1, code: 0, reason: "it changed..." }])[0]).toContain("because the Porter said: it changed.");
  });

  it("are quick on long runs of blank lines, spaces and full stops", () => {
    const { value, ms } = timed(() => [
      parseCaptures(`${"\n".repeat(LONG)}x`),
      parseCaptures(`CAPTURE: ${" ".repeat(LONG)}x`),
      parseCaptures(`CAPTURE: pie: ${"`".repeat(LONG)}x`),
      lastLines(`${" ".repeat(LONG)}x`),
      captureBody([{ type: "pie", seconds: 1, code: 0, reason: `${".".repeat(LONG)}x` }]),
    ]);
    expect(value[0]).toEqual({ types: [], bad: [], reasons: {} });
    expect(value[1]).toEqual({ types: ["x"], bad: [], reasons: {} });
    expect(value[2]).toEqual({ types: ["pie"], bad: [], reasons: { pie: `${"`".repeat(LONG)}x` } });
    expect(ms).toBeLessThan(FAST_MS);
  });
});

describe("the CAPTURE lines", () => {
  it("reads each valid type once, in order, and keeps the words that are not a type", () => {
    expect(parseCaptures("Done.\nCAPTURE: class\n- CAPTURE: `er`\nCAPTURE: class\nCAPTURE: c4-context.\nPORT: DONE")).toEqual({ types: ["class", "er", "c4-context"], bad: [], reasons: {} });
    expect(parseCaptures("CAPTURE: ../etc\nCAPTURE: 1abc\nCAPTURE: a b")).toEqual({ types: [], bad: ["../etc", "1abc", "a b"], reasons: {} });
    expect(parseCaptures("No capture here.")).toEqual({ types: [], bad: [], reasons: {} });
  });

  it("keeps the reason the Porter gave for a type, the first one, and reads a type without one", () => {
    const text = "CAPTURE: class: The new fixture is read by the class capture.\nCAPTURE: er\nCAPTURE: class: Another reason.\n- CAPTURE: `gantt: Dates changed`";
    expect(parseCaptures(text)).toEqual({ types: ["class", "er", "gantt"], bad: [], reasons: { class: "The new fixture is read by the class capture", gantt: "Dates changed" } });
  });

  it("says the Porter's reason in the body line, and the standard one without it", () => {
    const line = captureBody([{ type: "class", seconds: 1, code: 0, reason: "The fixture changed." }, { type: "er", seconds: 1, code: 0 }, { type: "gantt", seconds: 1, code: 1 }]);
    expect(line).toHaveLength(2);
    expect(line[0]).toContain("because the Porter said: The fixture changed.");
    expect(line[1]).toContain("because the port adds or changes a fixture");
  });

  it("asks the Porter not to run the capture itself", () => {
    expect(CAPTURE_RULE).toContain("Do not run `capture:v12` yourself");
  });
});

describe("one capture", () => {
  it("is the conformance package's own script", () => {
    expect(captureCommand("class")).toEqual({ command: "pnpm", args: ["--filter", "@mermaid-js/conformance", "capture:v12", "class"] });
  });

  it("keeps the last 40 lines of its output", () => {
    const out = Array.from({ length: 45 }, (_, n) => `l${n + 1}`).join("\n");
    expect(lastLines(`${out}\n\n`).split("\n")).toHaveLength(40);
    expect(lastLines(out, 2)).toBe("l44\nl45");
  });

  it("says what it did, and only a rewritten capture goes in the body", () => {
    expect(captureSentence({ type: "class", seconds: 232, code: 0 })).toBe("The program rewrote the v12 capture of class in 232 seconds, as the Porter asked.");
    expect(captureSentence({ type: "class", seconds: 900, code: 124 })).toBe("The v12 capture of class failed with exit code 124 after 900 seconds.");
    expect(captureBody([{ type: "class", seconds: 1, code: 0 }, { type: "er", seconds: 1, code: 1 }])).toHaveLength(1);
  });

  it("replaces an earlier run of the same type", () => {
    expect(withCapture([{ type: "class", seconds: 1, code: 1 }, { type: "er", seconds: 1, code: 0 }], { type: "class", seconds: 2, code: 0 })).toEqual([
      { type: "er", seconds: 1, code: 0 },
      { type: "class", seconds: 2, code: 0 },
    ]);
  });
});
