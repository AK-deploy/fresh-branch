// Code checks on a proof: values kept from the contributor, and nothing weakened.
// Product design: section 5 "What counts as evidence", rows "Values kept" and "Nothing weakened".

import { lines } from "./lineText.js";

const TEST_FILE = /\.(?:spec|test)\.ts$/;
/** A test file in any of the languages a contributor's diff may carry, for the modifiers the contributor wrote. */
const ANY_TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

/** Reads a quoted literal that starts at `start` (a quote character). Returns the end index and the text inside. */
function readQuoted(line: string, start: number): { end: number; value: string } | null {
  const quote = line[start];
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return { end: i + 1, value: line.slice(start + 1, i) };
    i += 1;
  }
  return null;
}

// A number literal at the start of a text is one of three forms, tried in this order: hex, decimal, and a fraction
// that starts with its point.
const HEX_AT = /^0[xX][\da-fA-F_]+/;
const DECIMAL_AT = /^\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const FRACTION_AT = /^\.\d+(?:[eE][+-]?\d+)?/;

/** The number literal at the start of the text, or null when it starts with none. */
function numberAt(text: string): string | null {
  return (HEX_AT.exec(text) ?? DECIMAL_AT.exec(text) ?? FRACTION_AT.exec(text))?.[0] ?? null;
}
const IDENT_CHAR = /[\w$.]/;

/** The string and numeric literals on one line of code, in order. Text after `//` is ignored. */
function literalsOnLine(line: string): string[] {
  const found: string[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "/" && line[i + 1] === "/") break;
    if (ch === "'" || ch === '"' || ch === "`") {
      const quoted = readQuoted(line, i);
      if (quoted === null) break;
      if (quoted.value !== "" && !(ch === "`" && quoted.value.includes("${"))) found.push(quoted.value);
      i = quoted.end;
      continue;
    }
    const startsNumber = /\d/.test(ch) || (ch === "." && /\d/.test(line[i + 1] ?? ""));
    if (startsNumber && (i === 0 || !IDENT_CHAR.test(line[i - 1]))) {
      const match = numberAt(line.slice(i));
      if (match !== null) {
        found.push(match);
        i += match.length;
        continue;
      }
    }
    // Step over a whole word so that the digits inside names like point1 are not read as numbers.
    const word = /^[\w$]+/.exec(line.slice(i));
    i += word === null ? 1 : word[0].length;
  }
  return found;
}

/**
 * From a unified diff, the string literals (single or double quoted, or backtick without `${`) and
 * numeric literals on the lines added to test files (`*.spec.ts`, `*.test.ts`), without repeats, in order.
 * Strings are given without their quotes; empty strings are left out because every text holds them.
 */
export function addedLiterals(diffText: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  let inTestFile = false;
  for (const line of lines(diffText)) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      inTestFile = target !== "/dev/null" && TEST_FILE.test(target);
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff --git ")) continue;
    if (!inTestFile || !line.startsWith("+")) continue;
    for (const literal of literalsOnLine(line.slice(1))) {
      if (seen.has(literal)) continue;
      seen.add(literal);
      result.push(literal);
    }
  }
  return result;
}

export interface ValuesKept {
  kept: number;
  total: number;
  missing: string[];
}

const PLAIN_NUMBER = /^\d+(?:\.\d+)?$/;

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function appearsIn(value: string, text: string): boolean {
  if (!PLAIN_NUMBER.test(value)) return text.includes(value);
  // A number counts only as a whole number: 1 is not found inside 1.05 or 10.
  return new RegExp(`(?<![\\w.])${escapeRegExp(value)}(?![\\w]|\\.\\d)`).test(text);
}

/**
 * The code with its `//` and `/* *\/` comments taken out. Quoted strings are stepped over whole, so a `//` inside
 * one (a URL) is kept. A comment's line break is kept, so lines stay where they were.
 */
export function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && !(ch !== "`" && text[j] === "\n")) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * How many of the values the contributor added in test files appear in the ported spec, and which do not. Only the
 * spec's code counts: a value that is only in a comment is missing.
 */
export function valuesKept(contributorDiff: string, portedSpecText: string): ValuesKept {
  const values = addedLiterals(contributorDiff);
  const code = withoutComments(portedSpecText);
  const missing = values.filter((value) => !appearsIn(value, code));
  return { kept: values.length - missing.length, total: values.length, missing };
}

/** "carried" when every value was kept, otherwise "rewritten". */
export function valuesVerdict(result: ValuesKept): "carried" | "rewritten" {
  return result.missing.length === 0 ? "carried" : "rewritten";
}

export interface SpecFile {
  path: string;
  text: string;
}

export type WeakeningKind = "file-removed" | "tests-dropped" | "expects-dropped" | "skip-added" | "only-added" | "todo-added" | "fails-added";

export interface WeakeningFinding {
  kind: WeakeningKind;
  path: string;
  before: number;
  after: number;
  message: string;
}

function stripComments(text: string): string {
  return text.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/^[ \t]*\/\/.*$/gm, "");
}

function count(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

// `it.fails(` is not counted: such a test passes when its body fails, so it inverts what it checks.
const TEST_CALL = /(?<![.\w$])(?:it|test)(?:\.(?:each|concurrent|sequential|skip|only|todo))*\s*\(/g;
const EXPECT_CALL = /(?<![.\w$])expect\s*\(/g;
const SKIP_OPTION = /\bskip\s*:\s*true\b/g;
const TODO_OPTION = /\btodo\s*:\s*true\b/g;
const MARKERS: ReadonlyArray<{ name: string; pattern: RegExp; kind: WeakeningKind }> = [
  { name: ".skip", pattern: /\.skip\b/g, kind: "skip-added" },
  { name: ".skipIf(", pattern: /\.skipIf\s*\(/g, kind: "skip-added" },
  { name: ".runIf(", pattern: /\.runIf\s*\(/g, kind: "skip-added" },
  { name: "{ skip: true }", pattern: SKIP_OPTION, kind: "skip-added" },
  { name: ".only", pattern: /\.only\b/g, kind: "only-added" },
  { name: ".todo", pattern: /\.todo\b/g, kind: "todo-added" },
  { name: "{ todo: true }", pattern: TODO_OPTION, kind: "todo-added" },
  { name: ".fails", pattern: /\.fails\b/g, kind: "fails-added" },
];

/** The modifiers a proof may not add to the contributor's test: each inverts, hides or narrows what it checks. */
const PROOF_MARKERS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: ".fails(", pattern: /\.fails\s*\(/g },
  { name: ".skip", pattern: /\.skip\b/g },
  { name: ".todo", pattern: /\.todo\b/g },
  { name: ".only", pattern: /\.only\b/g },
  { name: ".skipIf(", pattern: /\.skipIf\s*\(/g },
  { name: ".runIf(", pattern: /\.runIf\s*\(/g },
  { name: "{ skip: true }", pattern: SKIP_OPTION },
  { name: "{ todo: true }", pattern: TODO_OPTION },
];

/** The lines a unified diff added to test files (`.ts` or `.js` specs and tests alike), joined. */
function addedTestLines(diffText: string): string {
  const added: string[] = [];
  let inTestFile = false;
  for (const line of lines(diffText)) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      inTestFile = target !== "/dev/null" && ANY_TEST_FILE.test(target);
      continue;
    }
    if (inTestFile && line.startsWith("+")) added.push(line.slice(1));
  }
  return added.join("\n");
}

/**
 * The modifiers of `PROOF_MARKERS` (`.fails(`, `.skip`, `.only`, `.skipIf(`, `.runIf(`, `{ skip: true }` and the rest)
 * the proof added that the contributor did not write: for each, whether the lines the proof added at the pin
 * (`proofAdded`, never the spec's own lines) use it more often than the lines the contributor's diff added to its test
 * files, `.ts` and `.js` alike. Comments do not count. Empty when the proof added none of its own.
 */
export function proofMarkersAdded(contributorDiff: string, proofAdded: string): string[] {
  const theirs = withoutComments(addedTestLines(contributorDiff));
  const ours = withoutComments(proofAdded);
  return PROOF_MARKERS.filter(({ pattern }) => count(ours, pattern) > count(theirs, pattern)).map(({ name }) => name);
}

/** The sentence that sends a proof back for the modifiers it added. */
export function proofMarkersSentence(markers: readonly string[]): string {
  return `The proof added ${markers.join(", ")}, which the contributor's test does not use. Write the contributor's cases as plain tests that run and pass only when the bug is fixed: no .fails, .skip, .todo, .only, .skipIf, .runIf, { skip: true } or { todo: true } of your own.`;
}

/**
 * Findings where a spec file got weaker. For every spec present before, the count of `it(` and `test(`
 * calls and of `expect(` calls must not drop and the file must still exist. No skip, only, to-do or fails modifier
 * (nor a `skipIf`, `runIf` or `{ skip: true }` option) may be added to a test in any spec, new files included.
 * Commented-out code is not counted. For a proof file (`proofs`, each spec as the proof laid it), the modifiers are
 * counted against the proof's text: the proof step already held those to the contributor's own, and the proof's bytes
 * are fixed.
 */
export function weakened(beforeSpecs: readonly SpecFile[], afterSpecs: readonly SpecFile[], proofs: readonly SpecFile[] = []): WeakeningFinding[] {
  const findings: WeakeningFinding[] = [];
  const afterByPath = new Map(afterSpecs.map((spec) => [spec.path, stripComments(spec.text)]));
  const beforeByPath = new Map(beforeSpecs.map((spec) => [spec.path, stripComments(spec.text)]));

  for (const [path, before] of beforeByPath) {
    const after = afterByPath.get(path);
    if (after === undefined) {
      findings.push({ kind: "file-removed", path, before: 1, after: 0, message: `The spec file ${path} was removed.` });
      continue;
    }
    const tests = [count(before, TEST_CALL), count(after, TEST_CALL)] as const;
    if (tests[1] < tests[0]) {
      findings.push({ kind: "tests-dropped", path, before: tests[0], after: tests[1], message: `${path} went from ${tests[0]} tests to ${tests[1]}.` });
    }
    const expects = [count(before, EXPECT_CALL), count(after, EXPECT_CALL)] as const;
    if (expects[1] < expects[0]) {
      findings.push({ kind: "expects-dropped", path, before: expects[0], after: expects[1], message: `${path} went from ${expects[0]} expect calls to ${expects[1]}.` });
    }
  }

  const proofByPath = new Map(proofs.map((spec) => [spec.path, stripComments(spec.text)]));
  for (const [path, after] of afterByPath) {
    const before = proofByPath.get(path) ?? beforeByPath.get(path) ?? "";
    for (const { name, pattern, kind } of MARKERS) {
      const [was, now] = [count(before, pattern), count(after, pattern)];
      if (now > was) {
        findings.push({ kind, path, before: was, after: now, message: `${path} gained ${now - was} use of ${name}.` });
      }
    }
  }
  return findings;
}
