import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addedLiterals, proofMarkersAdded, proofMarkersSentence, valuesKept, valuesVerdict, weakened, withoutComments } from "../src/evidence.js";
import { LONG, grows } from "./fast.js";

describe("number literals", () => {
  it("reads hex, decimal and fraction forms as before, and long numbers quickly", () => {
    const diff = (line: string): string => `diff --git a/src/a.test.ts b/src/a.test.ts\n--- a/src/a.test.ts\n+++ b/src/a.test.ts\n@@ -1 +1 @@\n+${line}\n`;
    expect(addedLiterals(diff("f(0x1F_ff, 1_000.5e-3, .5E2, 12, 0)"))).toEqual(["0x1F_ff", "1_000.5e-3", ".5E2", "12", "0"]);
    const value = grows((n) => addedLiterals(diff(`f(${"1".repeat(n)}e, .${"2".repeat(n)}x)`)));
    expect(value).toEqual(["1".repeat(LONG), `.${"2".repeat(LONG)}`]);
  });
});

describe("values kept only in code", () => {
  const contributor = ['+++ b/packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts', '+    expect(parse("A-->|lbl|B")).toBe(42);'].join("\n");

  it("does not count a value that is only in a comment", () => {
    const inComments = '// was: parse("A-->|lbl|B") gave 42\nit("a", () => {\n  /* 42 */\n  expect(1).toBe(1);\n});\n';
    const kept = valuesKept(contributor, inComments);
    expect(kept.total).toBeGreaterThan(0);
    expect(kept.kept).toBe(0);
    expect(kept.missing.length).toBe(kept.total);
    const inCode = 'it("a", () => {\n  expect(parse("A-->|lbl|B")).toBe(42);\n});\n';
    expect(valuesKept(contributor, inCode)).toMatchObject({ kept: kept.total, missing: [] });
  });

  it("takes comments out and keeps strings, a URL's // included, and the lines where they were", () => {
    expect(withoutComments("a // one\nb /* two\nthree */ c")).toBe("a \nb   c");
    expect(withoutComments('const u = "http://x"; // c\nconst t = `a//b`;')).toBe('const u = "http://x"; \nconst t = `a//b`;');
    expect(withoutComments("x = 'it\\'s' // no")).toBe("x = 'it\\'s' ");
    expect(withoutComments("open /* never closed")).toBe("open  ");
    expect(withoutComments("end // last")).toBe("end ");
  });
});

const pr8514 = readFileSync(new URL("./fixtures/pr8514.diff", import.meta.url), "utf8");

function diffOf(file: string, added: string[]): string {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -1,1 +1,2 @@", " context", ...added.map((l) => `+${l}`)].join("\n");
}

describe("addedLiterals", () => {
  it("finds the values the PR 8514 test added", () => {
    const literals = addedLiterals(pr8514);
    for (const value of ["1.0", "0.5", "1.00", "[1.05, 0.5]", "[1.2, 0.5]", "[0.5, 1.2]"]) {
      expect(literals).toContain(value);
    }
  });

  it("ignores added lines outside test files", () => {
    const literals = addedLiterals(pr8514);
    expect(literals).not.toContain("mermaid");
    expect(literals).not.toContain("patch");
  });

  it("reads single, double and backtick strings and numbers, once each, in order", () => {
    const diff = diffOf("src/a.test.ts", ["expect(f('one', \"two\", `three`, 42, 'one')).toBe(3.5);"]);
    expect(addedLiterals(diff)).toEqual(["one", "two", "three", "42", "3.5"]);
  });

  it("skips template literals with interpolation and empty strings", () => {
    const diff = diffOf("a.spec.ts", ["const s = `x ${y}`; const e = '';", "const t = `plain`;"]);
    expect(addedLiterals(diff)).toEqual(["plain"]);
  });

  it("does not read digits inside names as numbers", () => {
    const diff = diffOf("a.spec.ts", ["point1.x2 = obj.y3 + 7;"]);
    expect(addedLiterals(diff)).toEqual(["7"]);
  });

  it("handles escapes, comments, hex, exponents and leading dots", () => {
    const diff = diffOf("a.spec.ts", ["f('it\\'s', 0xFF, 1e3, .5); // 'ignored' 99"]);
    expect(addedLiterals(diff)).toEqual(["it\\'s", "0xFF", "1e3", ".5"]);
  });

  it("stops at an unterminated quote", () => {
    expect(addedLiterals(diffOf("a.spec.ts", ["f('ok', 'open"]))).toEqual(["ok"]);
  });

  it("ignores removed and context lines, deleted files and non-test files", () => {
    const diff = [
      "diff --git a/a.spec.ts b/a.spec.ts",
      "--- a/a.spec.ts",
      "+++ b/a.spec.ts",
      "-removed('x')",
      " context('y')",
      "diff --git a/b.spec.ts b/b.spec.ts",
      "--- a/b.spec.ts",
      "+++ /dev/null",
      "+gone('z')",
      diffOf("src/real.ts", ["code('w')"]),
      diffOf("x/y.jison.spec.ts", ["jison('v')"]),
    ].join("\r\n");
    expect(addedLiterals(diff)).toEqual(["v"]);
  });

  it("returns nothing for an empty diff", () => {
    expect(addedLiterals("")).toEqual([]);
  });
});

describe("valuesKept", () => {
  it("counts every value as kept when the port repeats them", () => {
    const ported = "const a = '1.0'; const b = '0.5'; ['1.00', '[1.05, 0.5]', '[1.2, 0.5]', '[0.5, 1.2]']";
    const result = valuesKept(pr8514, ported);
    expect(result.missing.filter((m) => ["1.0", "0.5", "1.00"].includes(m))).toEqual([]);
    expect(result.kept).toBeLessThan(result.total);
    expect(valuesVerdict(result)).toBe("rewritten");
  });

  it("is carried when the ported spec holds the whole diff's added test lines", () => {
    const added = pr8514
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .join("\n");
    const result = valuesKept(pr8514, added);
    expect(result).toEqual({ kept: result.total, total: result.total, missing: [] });
    expect(result.total).toBeGreaterThan(6);
    expect(valuesVerdict(result)).toBe("carried");
  });

  it("lists what is missing", () => {
    const diff = diffOf("a.spec.ts", ["f('alpha', 'beta', 1, 2)"]);
    const result = valuesKept(diff, "f('alpha', 12)");
    expect(result).toEqual({ kept: 1, total: 4, missing: ["beta", "1", "2"] });
    expect(valuesVerdict(result)).toBe("rewritten");
  });

  it("finds a number only as a whole number", () => {
    const diff = diffOf("a.spec.ts", ["f(1)"]);
    expect(valuesKept(diff, "x = 1.05; y = 10; z = v1").missing).toEqual(["1"]);
    expect(valuesKept(diff, "x = [1, 2]").missing).toEqual([]);
  });

  it("is carried when the diff added no values", () => {
    expect(valuesVerdict(valuesKept("", "anything"))).toBe("carried");
  });
});

describe("the modifiers a proof added", () => {
  const diff = (...added: string[]): string =>
    ["diff --git a/src/flowDb.spec.ts b/src/flowDb.spec.ts", "--- a/src/flowDb.spec.ts", "+++ b/src/flowDb.spec.ts", "@@ -1 +1 @@", ...added.map((l) => `+${l}`), "diff --git a/src/a.ts b/src/a.ts", "+++ b/src/a.ts", "+x.skip(1); y.only(); z.fails();"].join("\n");

  it("finds .fails(, .skip, .todo and .only the proof added beyond the contributor's own", () => {
    const contributor = diff("it('keeps the label', () => { expect(label()).toBe('a'); });");
    expect(proofMarkersAdded(contributor, "it('keeps the label', () => { expect(label()).toBe('a'); });")).toEqual([]);
    expect(proofMarkersAdded(contributor, "it.fails('keeps the label', () => { expect(label()).toBe('a'); });")).toEqual([".fails("]);
    expect(proofMarkersAdded(contributor, "it.skip('a', f);\ntest.todo('b');\ndescribe.only('c', f);\nit.concurrent.fails ('d', f);")).toEqual([".fails(", ".skip", ".todo", ".only"]);
    // A product file's text in the diff is not the contributor's test.
    expect(proofMarkersAdded(contributor, "it.skip('a', f);")).toEqual([".skip"]);
  });

  it("keeps the contributor's own skips and comments out of it", () => {
    const contributor = diff("it.skip('only on LA time', f);", "describe.runIf(la)('dst', f);", "it('x', f);");
    expect(proofMarkersAdded(contributor, "it.skip('only on LA time', f);\ndescribe.runIf(la)('dst', f);\nit('x', f);")).toEqual([]);
    expect(proofMarkersAdded(contributor, "it.skip('only on LA time', f);\nit.skip('x', f);")).toEqual([".skip"]);
    expect(proofMarkersAdded(contributor, "// it.only('x') was tried\n/* test.todo('y') */\nit('x', f);")).toEqual([]);
    // A skipIf the contributor did not write is the proof's own.
    expect(proofMarkersAdded(contributor, "it.skipIf(ci)('x', f);")).toEqual([".skipIf("]);
  });

  it("finds .skipIf(, .runIf( and { skip: true } or { todo: true } options the proof added", () => {
    const contributor = diff("it('x', f);");
    expect(proofMarkersAdded(contributor, "describe.runIf(false)('d', f);\nit('a', { skip: true }, f);\nit('b', {todo:true}, f);\nit('c', { skip: false }, f);")).toEqual([".runIf(", "{ skip: true }", "{ todo: true }"]);
    // The contributor's own are theirs.
    const own = diff("it('a', { skip: true }, f);", "describe.runIf(la)('dst', f);");
    expect(proofMarkersAdded(own, "it('a', { skip: true }, f);\ndescribe.runIf(la)('dst', f);")).toEqual([]);
  });

  it("counts the contributor's modifiers in .js specs and tests too", () => {
    const js = ["diff --git a/er/parser/erDiagram.spec.js b/er/parser/erDiagram.spec.js", "--- a/er/parser/erDiagram.spec.js", "+++ b/er/parser/erDiagram.spec.js", "@@ -1 +1 @@", "+it.skip('only on LA time', f);", "+it.fails('the bug', f);"].join("\n");
    expect(proofMarkersAdded(js, "it.skip('only on LA time', f);\nit.fails('the bug', f);")).toEqual([]);
    const removed = js.replace("+++ b/er/parser/erDiagram.spec.js", "+++ /dev/null");
    expect(proofMarkersAdded(removed, "it.skip('only on LA time', f);")).toEqual([".skip"]);
    const product = js.replaceAll("erDiagram.spec.js", "erDiagram.js");
    expect(proofMarkersAdded(product, "it.skip('only on LA time', f);")).toEqual([".skip"]);
  });

  it("says what to write instead", () => {
    expect(proofMarkersSentence([".fails(", ".skip"])).toBe(
      "The proof added .fails(, .skip, which the contributor's test does not use. Write the contributor's cases as plain tests that run and pass only when the bug is fixed: no .fails, .skip, .todo, .only, .skipIf, .runIf, { skip: true } or { todo: true } of your own.",
    );
  });
});

describe("weakened", () => {
  const spec = (path: string, text: string) => ({ path, text });
  const base = "describe('d', () => {\n  it('a', () => {\n    expect(1).toBe(1);\n    expect(2).toBe(2);\n  });\n  test('b', () => {\n    expect(3).toBe(3);\n  });\n});\n";

  it("passes an unchanged or stronger spec", () => {
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", base)])).toEqual([]);
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", `${base}it('c', () => { expect(4).toBe(4); });\n`)])).toEqual([]);
  });

  it("finds a dropped test and a dropped expect", () => {
    const after = "describe('d', () => {\n  it('a', () => {\n    expect(1).toBe(1);\n  });\n});\n";
    const findings = weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", after)]);
    expect(findings.map((f) => f.kind)).toEqual(["tests-dropped", "expects-dropped"]);
    expect(findings[0]).toMatchObject({ path: "a.spec.ts", before: 2, after: 1 });
    expect(findings[1]).toMatchObject({ before: 3, after: 1 });
  });

  it("finds a removed spec file", () => {
    const findings = weakened([spec("a.spec.ts", base)], []);
    expect(findings).toMatchObject([{ kind: "file-removed", path: "a.spec.ts" }]);
  });

  it("counts commented-out tests as dropped", () => {
    const after = base.replace("  it('a'", "  // it('a'").replace("expect(1)", "/* expect(1) */");
    const kinds = weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", after)]).map((f) => f.kind);
    expect(kinds).toEqual(["tests-dropped", "expects-dropped"]);
  });

  it("finds .skip, .only and .todo added to an old or a new spec", () => {
    const old = spec("a.spec.ts", base);
    const after = [
      spec("a.spec.ts", base.replace("it('a'", "it.skip('a'")),
      spec("new.spec.ts", "it.only('x', () => { expect(1).toBe(1); });\ntest.todo('later');\n"),
    ];
    const kinds = weakened([old], after).map((f) => `${f.kind}:${f.path}`);
    expect(kinds).toEqual(["skip-added:a.spec.ts", "only-added:new.spec.ts", "todo-added:new.spec.ts"]);
  });

  it("does not count it.fails as a test, and finds .fails added: it( to it.fails( weakens a spec", () => {
    const after = base.replace("it('a'", "it.fails('a'");
    const kinds = weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", after)]).map((f) => f.kind);
    expect(kinds).toEqual(["tests-dropped", "fails-added"]);
  });

  it("finds skipIf, runIf and skip or todo options the port added", () => {
    const after = base.replace("it('a', () => {", "it.skipIf(ci)('a', () => {").replace("test('b', () => {", "test('b', { todo: true }, () => {");
    const findings = weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", after)]);
    // An it.skipIf(...)( test is not counted as a test either, so the spec also lost one.
    expect(findings.map((f) => f.message)).toEqual(["a.spec.ts went from 2 tests to 1.", "a.spec.ts gained 1 use of .skipIf(.", "a.spec.ts gained 1 use of { todo: true }."]);
    expect(findings.map((f) => f.kind)).toEqual(["tests-dropped", "skip-added", "todo-added"]);
  });

  it("counts a proof file's modifiers against the proof as laid: the contributor's own skip and fails are not the port's", () => {
    const proof = base.replace("});\n", "});\n  it.skip('only on LA time', f);\n  it.fails('inverted by the contributor', f);\n");
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", proof)]).map((f) => f.kind)).toEqual(["skip-added", "fails-added"]);
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", proof)], [spec("a.spec.ts", proof)])).toEqual([]);
    // One more beyond the proof's own is still the port's.
    const more = proof.replace("test('b'", "test.skip('b'");
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", more)], [spec("a.spec.ts", proof)]).map((f) => f.kind)).toEqual(["skip-added"]);
    // Tests and expects are still compared with the spec at the base.
    const dropped = proof.replace("    expect(3).toBe(3);\n", "");
    expect(weakened([spec("a.spec.ts", base)], [spec("a.spec.ts", dropped)], [spec("a.spec.ts", dropped)]).map((f) => f.kind)).toEqual(["expects-dropped"]);
  });

  it("does not flag a skip that was already there", () => {
    const text = "it.skip('a', () => { expect(1).toBe(1); });\n";
    expect(weakened([spec("a.spec.ts", text)], [spec("a.spec.ts", text)])).toEqual([]);
  });

  it("counts it.each and expect.assertions once as written", () => {
    const text = "it.each([1, 2])('n', (n) => { expect.assertions(1); expect(n).toBe(n); });\n";
    expect(weakened([spec("a.spec.ts", text)], [spec("a.spec.ts", text.replace("expect(n).toBe(n);", ""))]).map((f) => f.kind)).toEqual(["expects-dropped"]);
  });
});
