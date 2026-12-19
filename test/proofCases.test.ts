import { describe, expect, it } from "vitest";
import { addedCases, layCases, matchLines } from "../src/proofCases.js";

const PIN = [
  "import { describe, expect, it } from 'vitest';",
  "import { FlowDB } from './flowDb.js';",
  "",
  "describe('flowDb', () => {",
  "  it('adds a vertex', () => {",
  "    expect(new FlowDB().addVertex('A')).toBe(1);",
  "  });",
  "});",
  "",
].join("\n");

/** The pin's spec with these lines put before the describe's closing line. */
const withCases = (text: string, ...cases: string[]): string => text.replace(/\n\}\);\n$/, `\n${cases.join("\n")}\n});\n`);
const A_CASES = ["  it('A keeps the label', () => {", "    expect(label('a')).toBe('a');", "    expect(count()).toBe(2);", "  });"];
const B_CASES = ["  it('B draws the arrow', () => {", "    expect(arrow('-->')).toBe('normal');", "  });"];

describe("matchLines", () => {
  it("matches the common start and end, and the longest common run between", () => {
    expect(matchLines(["a", "b", "c", "d"], ["a", "x", "c", "d"])).toEqual([0, -1, 2, 3]);
    expect(matchLines(["a", "b", "c"], ["c", "a", "b"])).toEqual([1, 2, -1]);
    expect(matchLines([], ["a"])).toEqual([]);
    expect(matchLines(["a"], [])).toEqual([-1]);
  });
});

describe("the proof's added cases", () => {
  it("are what the proof changed at the pin, and give the proof back on the pin", () => {
    const proof = withCases(PIN, ...B_CASES);
    const cases = addedCases(PIN, proof);
    expect(cases).toEqual([{ at: 7, removed: [], added: B_CASES }]);
    expect(layCases(PIN, PIN, cases, proof)).toBe(proof);
    // A changed line is a removed line and an added one.
    const changed = PIN.replace("toBe(1)", "toBe(2)");
    expect(addedCases(PIN, changed)).toEqual([{ at: 5, removed: ["    expect(new FlowDB().addVertex('A')).toBe(1);"], added: ["    expect(new FlowDB().addVertex('A')).toBe(2);"] }]);
    // A spec that is new at the pin is one case with all its lines.
    expect(addedCases(null, "it('x');\n")).toEqual([{ at: 0, removed: [], added: ["it('x');", ""] }]);
    expect(addedCases(PIN, PIN)).toEqual([]);
  });
});

describe("laying the cases onto the spec as it is on the base", () => {
  it("keeps the tests another merged port added to the same spec (two ports in flowDb.spec.ts)", () => {
    const proofB = withCases(PIN, ...B_CASES);
    const base = withCases(PIN, ...A_CASES);
    const laid = layCases(base, PIN, addedCases(PIN, proofB), proofB);
    expect(laid).toBe(withCases(PIN, ...A_CASES, ...B_CASES));
    // Writing B's whole saved file, as before, would have removed A's test.
    expect(proofB).not.toContain("A keeps the label");
  });

  it("lays a case the base moved, and a case at the end of the file after what the base appended", () => {
    const proof = `${PIN}it('B at the end', () => {});\n`;
    const base = `${PIN}it('A at the end', () => {});\n`;
    expect(layCases(base, PIN, addedCases(PIN, proof), proof)).toBe(`${PIN}it('A at the end', () => {});\nit('B at the end', () => {});\n`);
    const changed = PIN.replace("toBe(1)", "toBe(2)");
    const moved = `// a header the base added\n${PIN}`;
    expect(layCases(moved, PIN, addedCases(PIN, changed), changed)).toBe(`// a header the base added\n${changed}`);
  });

  it("keeps the bytes of a spec with CRLF line ends", () => {
    const pin = PIN.replaceAll("\n", "\r\n");
    const proof = pin.replace("});\r\n});\r\n", "});\r\n  it('B', () => {});\r\n});\r\n");
    const base = pin.replace("});\r\n});\r\n", "});\r\n  it('A', () => {});\r\n});\r\n");
    expect(layCases(base, pin, addedCases(pin, proof), proof)).toBe(pin.replace("});\r\n});\r\n", "});\r\n  it('A', () => {});\r\n  it('B', () => {});\r\n});\r\n"));
  });

  it("cannot lay a case whose replaced lines the base changed, or onto a spec the base removed", () => {
    const changed = PIN.replace("toBe(1)", "toBe(2)");
    const cases = addedCases(PIN, changed);
    expect(layCases(PIN.replace("toBe(1)", "toBe(3)"), PIN, cases, changed)).toBeNull();
    expect(layCases(null, PIN, cases, changed)).toBeNull();
    // Two replaced lines the base split with a line of its own.
    const twoLines = PIN.replace("  it('adds a vertex', () => {\n    expect", "  it('adds two', () => {\n    expect(0);\n    expect");
    const twoCases = addedCases(PIN, PIN.replace("  it('adds a vertex', () => {\n    expect(new FlowDB().addVertex('A')).toBe(1);", "  it('x', () => {\n    expect(9);"));
    expect(twoCases[0]!.removed).toHaveLength(2);
    expect(layCases(twoLines, PIN, twoCases, "")).toBeNull();
    // Cases saved against another pin text.
    expect(layCases(PIN, "other\n", cases, changed)).toBeNull();
  });

  it("lays a new spec only where the base has none or the same one", () => {
    const proof = "it('new', () => {});\n";
    const cases = addedCases(null, proof);
    expect(layCases(null, null, cases, proof)).toBe(proof);
    expect(layCases(proof, null, cases, proof)).toBe(proof);
    expect(layCases("it('someone else', () => {});\n", null, cases, proof)).toBeNull();
  });

  it("puts two cases laid at one place in the proof's order, before a replaced run that follows", () => {
    const pin = "a\nb\nc\nd\n";
    const proof = "a\nX\nY\nb\nC\nd\n";
    const cases = addedCases(pin, proof);
    expect(cases).toEqual([
      { at: 1, removed: [], added: ["X", "Y"] },
      { at: 2, removed: ["c"], added: ["C"] },
    ]);
    // The base removed b, so the first case lands right before the replaced c.
    expect(layCases("a\nc\nd\n", pin, cases, proof)).toBe("a\nX\nY\nC\nd\n");
  });
});
