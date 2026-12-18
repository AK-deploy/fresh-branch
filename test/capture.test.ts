import { describe, expect, it } from "vitest";
import { CAPTURE_RULE, captureBody, captureCommand, captureSentence, lastLines, parseCaptures, withCapture } from "../src/capture.js";

describe("the CAPTURE lines", () => {
  it("reads each valid type once, in order, and keeps the words that are not a type", () => {
    expect(parseCaptures("Done.\nCAPTURE: class\n- CAPTURE: `er`\nCAPTURE: class\nCAPTURE: c4-context.\nPORT: DONE")).toEqual({ types: ["class", "er", "c4-context"], bad: [] });
    expect(parseCaptures("CAPTURE: ../etc\nCAPTURE: 1abc\nCAPTURE: a b")).toEqual({ types: [], bad: ["../etc", "1abc", "a b"] });
    expect(parseCaptures("No capture here.")).toEqual({ types: [], bad: [] });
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
