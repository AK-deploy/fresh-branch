import { describe, expect, it } from "vitest";
import { addedCases, caseTitles, layCases, matchLines } from "../src/proofCases.js";
import { proofMarkersAdded } from "../src/evidence.js";

/** The longest common subsequence's length by the full table, to check the linear-space alignment against. */
function lcsLength(a: readonly string[], b: readonly string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const next = new Array<number>(b.length + 1).fill(0);
    for (let j = b.length - 1; j >= 0; j -= 1) next[j] = a[i] === b[j] ? row[j + 1]! + 1 : Math.max(row[j]!, next[j + 1]!);
    row = next;
  }
  return row[0]!;
}

/** Whether the map is an alignment: matched lines are equal, and in order on both sides. */
function isAlignment(a: readonly string[], b: readonly string[], map: readonly number[]): boolean {
  let last = -1;
  for (let i = 0; i < a.length; i += 1) {
    const j = map[i]!;
    if (j === -1) continue;
    if (j <= last || a[i] !== b[j]) return false;
    last = j;
  }
  return true;
}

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

  it("finds a longest common subsequence, as the full table does", () => {
    // A fixed pseudo-random sequence, so a failure can be replayed.
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let round = 0; round < 300; round += 1) {
      const words = 1 + (next() % 5);
      const a = Array.from({ length: next() % 25 }, () => String(next() % words));
      const b = Array.from({ length: next() % 25 }, () => String(next() % words));
      const map = matchLines(a, b);
      expect(isAlignment(a, b, map), `${a} | ${b}`).toBe(true);
      expect(map.filter((j) => j !== -1).length, `${a} | ${b}`).toBe(lcsLength(a, b));
    }
  });

  it("aligns a spec as long as sequenceDiagram.spec.ts (2,853 lines) line by line, and quickly", () => {
    const pin = Array.from({ length: 2853 }, (_, i) => (i % 7 === 0 ? "  });" : `  line ${i};`));
    const proof = ["import { x } from './x.js';", ...pin.slice(0, 1400), "  it.skip('changed', () => {});", ...pin.slice(1401), "  it('the bug', () => {});"];
    const started = Date.now();
    const map = matchLines(pin, proof);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(map.filter((j) => j === -1)).toHaveLength(1);
    expect(map[0]).toBe(1);
    // Two texts with nothing in common are aligned too, in linear space.
    const other = pin.map((line) => `${line} // other`);
    expect(matchLines(pin, other).every((j) => j === -1)).toBe(true);
  });
});

describe("the titles of the cases a proof added", () => {
  it("reads it and test titles in any quotes, with their escapes, once each", () => {
    const added = ["  it('keeps the label', () => {", "  test(\"draws an arrow\", () => {});", "  it(`reads a backtick`, f);", "  it.concurrent('runs beside', f);", "  it('it\\'s quoted\\u0021', f);", "  it(", "    'on its own line',", "    f);", "  it('keeps the label', f);"];
    expect(caseTitles(added)).toEqual(["keeps the label", "draws an arrow", "reads a backtick", "runs beside", "it's quoted!", "on its own line"]);
  });

  it("leaves out skipped, to-do and table tests, templates, comments and other calls", () => {
    const added = ["  it.skip('LA only', f);", "  it.todo('later');", "  it.skipIf(ci)('not on ci', f);", "  it.each([1])('row %s', f);", "  test.for([1])('row %i', f);", "  it(`with ${x}`, f);", "  // it('commented', f);", "  /* test('blocked', f) */", "  split('x');", "  describe('a block', f);", "  bit('no', f);", "  it(name, f);", "  it('\\x41\\u{42}\\n', f);"];
    expect(caseTitles(added)).toEqual(["AB\n"]);
    expect(caseTitles([])).toEqual([]);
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

describe("anchoring a case after the test it follows", () => {
  const SPEC = [
    "describe('flowDb', () => {",
    "  it('a', () => {",
    "    expect(1).toBe(1);",
    "  });",
    "",
    "  it('b', () => {",
    "    expect(2).toBe(2);",
    "  });",
    "});",
    "",
  ].join("\n");
  const MINE = ["  it('the bug', () => {", "    expect(bug()).toBe(0);", "  });", ""];
  const proof = SPEC.replace("  });\n\n  it('b'", `  });\n\n${MINE.join("\n")}\n  it('b'`);

  it("lays the case after the closing line of test a when a merged port changed test b's header (round 2)", () => {
    const base = SPEC.replace("  it('b', () => {", "  it('b, renamed by another port', () => {");
    const laid = layCases(base, SPEC, addedCases(SPEC, proof), proof)!;
    expect(laid).toBe(proof.replace("  it('b', () => {", "  it('b, renamed by another port', () => {"));
    // Not inside test b, where the old way put it: before the first line of b that the base kept.
    expect(laid.indexOf("it('the bug'")).toBeLessThan(laid.indexOf("it('b, renamed"));
  });

  it("keeps whole tests the base added at the same place before the case", () => {
    const base = SPEC.replace("  });\n\n  it('b'", "  });\n\n  it('merged', () => {});\n  it('b'");
    expect(layCases(base, SPEC, addedCases(SPEC, proof), proof)).toBe(SPEC.replace("  });\n\n  it('b'", `  });\n\n  it('merged', () => {});\n${MINE.join("\n")}\n  it('b'`));
  });

  it("appends the case at the end of its describe when the anchor is gone, found by its line or by its title", () => {
    const nested = SPEC.replace("describe('flowDb', () => {", "describe.skip('flowDb', () => {");
    const mine = nested.replace("  });\n\n  it('b'", `  });\n\n${MINE.join("\n")}\n  it('b'`);
    const cases = addedCases(nested, mine);
    // Another port rewrote test a's closing line, and un-skipped the block it is in.
    const base = nested.replace("    expect(1).toBe(1);\n  });", "    expect(1).toBe(1);\n  }, 500);").replace("describe.skip(", "describe(");
    const laid = layCases(base, nested, cases, mine)!;
    expect(laid).toBe(base.replace("  });\n});\n", `  });\n${MINE.join("\n")}\n});\n`));
    // With the describe kept as it was, its closing line is found from its own line.
    const kept = nested.replace("    expect(1).toBe(1);\n  });", "    expect(1).toBe(1);\n  }, 500);");
    expect(layCases(kept, nested, cases, mine)).toBe(kept.replace("  });\n});\n", `  });\n${MINE.join("\n")}\n});\n`));
  });

  it("appends the case at the end of the file when its describe is gone too, or it has none", () => {
    const cases = addedCases(SPEC, proof);
    const base = SPEC.replace("describe('flowDb', () => {", "suite('flowDb', () => {").replace("    expect(1).toBe(1);\n  });", "    expect(1).toBe(1);\n  }, 500);");
    expect(layCases(base, SPEC, cases, proof)).toBe(`${base}${MINE.slice(0, 3).join("\n")}\n\n`);
    // A top-level case after a line the base changed.
    const flat = "import a from 'a';\nit('x', f);\n";
    const flatProof = "import a from 'a';\nit('x', f);\nit('mine', f);\n";
    expect(layCases("import a from 'a';\nit('x', g);\n", flat, addedCases(flat, flatProof), flatProof)).toBe("import a from 'a';\nit('x', g);\nit('mine', f);\n");
    // A one-line describe has no closing line of its own to put the case before.
    const one = "describe('d', f);\n  x();\n";
    const oneProof = "describe('d', f);\n  x();\n  it('mine', f);\n";
    expect(layCases("describe('d', f);\n  y();\n", one, addedCases(one, oneProof), oneProof)).toBe("describe('d', f);\n  y();\n  it('mine', f);\n");
  });

  it("lays a case added at the very start after what the base put before the pin's first line", () => {
    const proofTop = `import { x } from './x.js';\n${SPEC}`;
    expect(layCases(`// header\n${SPEC}`, SPEC, addedCases(SPEC, proofTop), proofTop)).toBe(`// header\nimport { x } from './x.js';\n${SPEC}`);
    // A line the base opened and did not close there is not a whole block: the case goes first.
    expect(layCases(`wrap(() => {\n${SPEC}`, SPEC, addedCases(SPEC, proofTop), proofTop)).toBe(`import { x } from './x.js';\nwrap(() => {\n${SPEC}`);
  });

  it("counts only the proof's own lines in sequenceDiagram.spec.ts (2,853 lines with the pin's own .skip)", () => {
    const pin = ["import { it } from 'vitest';", ...Array.from({ length: 2850 }, (_, i) => (i % 500 === 0 ? `describe.skip('v12 block ${i}', () => {});` : `it('case ${i}', () => {});`)), ""].join("\n");
    const proofText = pin.replace("import { it } from 'vitest';", "import { it } from 'vitest';\nimport { label } from './label.js';").replace(/\n$/, "\nit('keeps the label', () => {});\n");
    const cases = addedCases(pin, proofText);
    expect(cases.map((c) => c.added)).toEqual([["import { label } from './label.js';"], ["it('keeps the label', () => {});"]]);
    expect(proofMarkersAdded("", cases.flatMap((c) => c.added).join("\n"))).toEqual([]);
  });
});

describe("finding the describe that holds a case, by its title", () => {
  const MINE = ["  it('the bug', () => {", "    expect(bug()).toBe(0);", "  });", ""];

  it("reads a title in single, double or backtick quotes, with an escaped quote, a modifier or options before the parenthesis", () => {
    for (const head of ["'flowDb'", '"flowDb"', "`flowDb`", "'flow\\'Db'", '"flow\\"Db"']) {
      const spec = [`describe.skip(${head}, () => {`, "  it('a', () => {", "    expect(1).toBe(1);", "  });", "});", ""].join("\n");
      const mine = spec.replace("  });\n});", `  });\n${MINE.join("\n")}\n});`);
      const base = spec.replace("describe.skip(", "describe(").replace("    expect(1).toBe(1);\n  });", "    expect(1).toBe(1);\n  }, 500);");
      // The describe line changed on the base, so it is found by its title; the case goes before its closing line.
      expect(layCases(base, spec, addedCases(spec, mine), mine), head).toBe(base.replace("  }, 500);\n});\n", `  }, 500);\n${MINE.join("\n")}\n});\n`));
    }
  });

  it("does not take a line for a describe when its title never closes or holds a lone backslash", () => {
    for (const head of ["'flowDb", "'flowDb\\"]) {
      const spec = [`describe.skip(${head}, () => {`, "  it('a', () => {", "    expect(1).toBe(1);", "  });", "});", ""].join("\n");
      const mine = spec.replace("  });\n});", `  });\n${MINE.join("\n")}\n});`);
      const base = spec.replace("describe.skip(", "describe(").replace("    expect(1).toBe(1);\n  });", "    expect(1).toBe(1);\n  }, 500);");
      // No describe is found, so the case goes at the end of the file.
      expect(layCases(base, spec, addedCases(spec, mine), mine), head).toBe(`${base}${MINE.slice(0, 3).join("\n")}\n\n`);
    }
  });
});
