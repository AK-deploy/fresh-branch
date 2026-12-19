// The proof as the cases it added to a spec, and those cases laid onto the spec as it is on another commit. A later
// round's port is built from the base branch, where another merged port may have added its own tests to the same spec:
// laying only what the proof added keeps them, where writing the whole saved file would remove them. All pure.

import { withoutComments } from "./evidence.js";

/** One change the proof made to a spec at the pin: from line `at`, `removed` lines gave way to `added` lines. */
export interface ProofCase {
  /** The index of the pin's line where the change starts (a line break splits lines; the text after the last one counts). */
  at: number;
  /** The pin's lines the proof replaced, word for word. */
  removed: string[];
  /** The lines the proof put there. */
  added: string[];
}

function linesOf(text: string): string[] {
  return text.split("\n");
}

/** A snake of Myers' algorithm: the run of equal lines from (x0, y0) to (x1, y1), relative to the part being aligned. */
interface Snake {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The middle snake of a[aLo..aHi) and b[bLo..bHi) (Myers 1986, section 4b): the furthest-reaching forward and backward
 * paths meet on it. Both parts are non-empty and differ in their first and in their last line.
 */
function middleSnake(a: readonly string[], aLo: number, aHi: number, b: readonly string[], bLo: number, bHi: number): Snake {
  const n = aHi - aLo;
  const m = bHi - bLo;
  const delta = n - m;
  const odd = (delta & 1) !== 0;
  const max = Math.ceil((n + m) / 2);
  const offset = max + 1;
  // forward[k]: the furthest x on diagonal k (x - y) from the start; backward[k]: the same from the end, on reversed parts.
  const forward = new Int32Array(2 * max + 3);
  const backward = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && forward[offset + k - 1]! < forward[offset + k + 1]!) ? forward[offset + k + 1]! : forward[offset + k - 1]! + 1;
      let y = x - k;
      const [x0, y0] = [x, y];
      while (x < n && y < m && a[aLo + x] === b[bLo + y]) {
        x += 1;
        y += 1;
      }
      forward[offset + k] = x;
      const kb = delta - k;
      if (odd && kb >= -(d - 1) && kb <= d - 1 && x + backward[offset + kb]! >= n) return { x0, y0, x1: x, y1: y };
    }
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && backward[offset + k - 1]! < backward[offset + k + 1]!) ? backward[offset + k + 1]! : backward[offset + k - 1]! + 1;
      let y = x - k;
      const [x0, y0] = [x, y];
      while (x < n && y < m && a[aHi - 1 - x] === b[bHi - 1 - y]) {
        x += 1;
        y += 1;
      }
      backward[offset + k] = x;
      const kf = delta - k;
      if (!odd && kf >= -d && kf <= d && x + forward[offset + kf]! >= n) return { x0: n - x, y0: m - y, x1: n - x0, y1: m - y0 };
    }
  }
  /* c8 ignore next */
  throw new Error("The middle snake was not found.");
}

/** Writes into `map` an alignment of a[aLo..aHi) with b[bLo..bHi) on a longest common subsequence, in linear space. */
function align(a: readonly string[], aLo: number, aHi: number, b: readonly string[], bLo: number, bHi: number, map: number[]): void {
  while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
    map[aLo] = bLo;
    aLo += 1;
    bLo += 1;
  }
  while (aHi > aLo && bHi > bLo && a[aHi - 1] === b[bHi - 1]) {
    aHi -= 1;
    bHi -= 1;
    map[aHi] = bHi;
  }
  // With the common start and end taken off, a part of one line or less on either side has nothing left in common.
  if (aLo === aHi || bLo === bHi) return;
  const snake = middleSnake(a, aLo, aHi, b, bLo, bHi);
  for (let k = 0; k < snake.x1 - snake.x0; k += 1) map[aLo + snake.x0 + k] = bLo + snake.y0 + k;
  align(a, aLo, aLo + snake.x0, b, bLo, bLo + snake.y0, map);
  align(a, aLo + snake.x1, aHi, b, bLo + snake.y1, bHi, map);
}

/**
 * For each line of `a`, the index of the same line in `b` on a longest common subsequence, or -1 when it has none.
 * Myers' diff in linear space, so a long spec is aligned line by line like a short one.
 */
export function matchLines(a: readonly string[], b: readonly string[]): number[] {
  const map = new Array<number>(a.length).fill(-1);
  align(a, 0, a.length, b, 0, b.length, map);
  return map;
}

/**
 * The cases the proof added: its changes to the spec as it is at the pin (`pinText`, null when the spec is new there).
 * Applying them to the pin's text gives the proof's text back.
 */
export function addedCases(pinText: string | null, proofText: string): ProofCase[] {
  if (pinText === null) return [{ at: 0, removed: [], added: linesOf(proofText) }];
  const pin = linesOf(pinText);
  const proof = linesOf(proofText);
  const map = matchLines(pin, proof);
  const cases: ProofCase[] = [];
  let i = 0;
  let j = 0;
  const push = (toI: number, toJ: number): void => {
    if (toI > i || toJ > j) cases.push({ at: i, removed: pin.slice(i, toI), added: proof.slice(j, toJ) });
  };
  for (let k = 0; k < pin.length; k += 1) {
    if (map[k] === -1) continue;
    push(k, map[k]!);
    i = k + 1;
    j = map[k]! + 1;
  }
  push(pin.length, proof.length);
  return cases;
}

/** The text with the cases applied, each at its own line of the text. The cases must not overlap. */
function applied(lines: readonly string[], placed: readonly { start: number; end: number; added: readonly string[] }[]): string {
  const out = [...lines];
  // From the end, so earlier places keep their line numbers; at one place, the later case first, so the earlier ends up first.
  const order = placed.map((place, index) => ({ ...place, index })).sort((x, y) => y.start - x.start || y.end - x.end || y.index - x.index);
  for (const place of order) out.splice(place.start, place.end - place.start, ...place.added);
  return out.join("\n");
}

/** A test call's head: `it` or `test`, its modifiers, and the quoted title it opens with. */
const TEST_HEAD = /(?<![.\w$])(?:it|test)((?:\.\w+)*)\s*\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/g;

/** Modifiers whose test is not meant to run, or whose title is a pattern filled in per row. */
const NOT_A_RUN = /\.(?:skip|todo|skipIf|runIf|each|for)\b/;

/** A quoted title with its escapes read: the title vitest reports. */
function unescaped(text: string): string {
  return text.replaceAll(/\\(u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|.)/g, (_, code: string) => {
    if (code.startsWith("u{")) return String.fromCodePoint(Number.parseInt(code.slice(2, -1), 16));
    if (/^[ux]/.test(code) && code.length > 1) return String.fromCodePoint(Number.parseInt(code.slice(1), 16));
    return ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[code] ?? code;
  });
}

/**
 * The titles of the tests whose heads are in the lines a proof added (`it('title'` or `test("title"`), in order and
 * without repeats. A test the contributor marked as not run (`.skip`, the pending marker, `.skipIf`, `.runIf`) and a table test
 * (`.each`, `.for`, whose title is a pattern) are left out, and so is a template title with `${`.
 */
export function caseTitles(added: readonly string[]): string[] {
  const titles: string[] = [];
  for (const match of withoutComments(added.join("\n")).matchAll(TEST_HEAD)) {
    const [, modifiers = "", quote, raw = ""] = match;
    if (NOT_A_RUN.test(modifiers) || (quote === "`" && raw.includes("${"))) continue;
    const title = unescaped(raw);
    if (!titles.includes(title)) titles.push(title);
  }
  return titles;
}

/** The change in bracket depth over the code of the lines, and whether it ever went below where it started. */
function bracketWalk(lines: readonly string[]): { depth: number; dipped: boolean } {
  let depth = 0;
  let dipped = false;
  for (const line of lines) {
    let quote = "";
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (quote !== "") {
        if (ch === "\\") i += 1;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === "/" && line[i + 1] === "/") break;
      if (ch === "'" || ch === '"' || ch === "`") quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") {
        depth -= 1;
        if (depth < 0) dipped = true;
      }
    }
  }
  return { depth, dipped };
}

/** Whether the lines are whole blocks: every bracket they open they close, and they close none they did not open. */
function balanced(lines: readonly string[]): boolean {
  const walk = bracketWalk(lines);
  return walk.depth === 0 && !walk.dipped;
}

// The `describe` head is read in two parts, to keep each pattern simple: the call up to its opening quote, then the title.
const DESCRIBE_CALL = /^(\s*)describe(?:\.\w+|\([^)]*\))*\s*\(\s*(['"`])/;
const TITLE_CHAR = /\\.|[^\\]/y;

/** The indent and title of a `describe("title"` line, or null when the line is not one. */
function describeHead(line: string): { indent: string; title: string } | null {
  const call = DESCRIBE_CALL.exec(line);
  if (!call) return null;
  const quote = call[2]!;
  let at = call[0].length;
  let title = "";
  while (at < line.length && line[at] !== quote) {
    TITLE_CHAR.lastIndex = at;
    const part = TITLE_CHAR.exec(line)?.[0];
    if (part === undefined) return null;
    title += part;
    at += part.length;
  }
  return at < line.length ? { indent: call[1]!, title } : null;
}

function indentOf(line: string): number {
  return /^\s*/.exec(line)![0].length;
}

/** Where the end of the text's lines is: before the empty line a closing line break leaves. */
function endOf(lines: readonly string[]): number {
  return lines.length > 0 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

/**
 * Where on the base a case goes whose anchor is gone: before the closing line of the `describe` that holds it at the pin,
 * found on the base by its line or by its title, else at the end of the file.
 */
function endOfDescribe(pin: readonly string[], base: readonly string[], map: readonly number[], at: number, added: readonly string[]): number {
  const first = added.find((line) => line.trim() !== "");
  const indent = first === undefined ? 0 : indentOf(first);
  for (let h = at - 1; h >= 0; h -= 1) {
    const header = describeHead(pin[h]!);
    if (header === null || header.indent.length >= indent) continue;
    let onBase = map[h]!;
    if (onBase === -1) {
      const named = base.flatMap((line, k) => (describeHead(line)?.title === header.title ? [k] : []));
      onBase = named.length === 1 ? named[0]! : -1;
    }
    if (onBase === -1) break;
    // The describe's closing line is where the bracket depth from its header comes back to nothing.
    let depth = bracketWalk([base[onBase]!]).depth;
    if (depth <= 0) break;
    for (let k = onBase + 1; k < base.length; k += 1) {
      depth += bracketWalk([base[k]!]).depth;
      if (depth <= 0) return k;
    }
    break;
  }
  return endOf(base);
}

/**
 * Where on the base a case the proof inserted (it replaced no line) goes. Its anchor is the last line before it at the
 * pin that is not blank, normally the closing line of the test it follows: the case goes after that line and the blank
 * lines that followed it there. Whole blocks the base added right after that place (another port's tests) stay first.
 * When the anchor is gone from the base, the case goes at the end of its `describe`, else of the file.
 */
function insertAt(pin: readonly string[], base: readonly string[], map: readonly number[], c: ProofCase): number {
  let anchor = c.at - 1;
  while (anchor >= 0 && pin[anchor]!.trim() === "") anchor -= 1;
  if (anchor >= 0 && map[anchor] === -1) return endOfDescribe(pin, base, map, c.at, c.added);
  let start = anchor >= 0 ? map[anchor]! + 1 : 0;
  for (let k = anchor + 1; k < c.at && map[k] === start; k += 1) start += 1;
  // The base's own lines up to the pin line that followed the case: kept before the case when they are whole blocks.
  let next = c.at;
  while (next < pin.length && map[next] === -1) next += 1;
  const after = next < pin.length ? map[next]! : endOf(base);
  return after > start && balanced(base.slice(start, after)) ? after : start;
}

/**
 * The spec as the port carries the proof: the cases laid onto the spec as it is on the base (`baseText`, null when the
 * base has no such file). A spec the base did not change since the pin gets the proof's text exactly. A case that
 * replaced lines lands where those lines are on the base. A case the proof inserted goes after its anchor, the closing
 * line of the test it follows (see `insertAt`), so it never lands inside a test whose header the base changed. Null
 * when a case cannot be laid: its replaced lines were changed on the base, the base removed the spec, or the base added
 * a different spec where the proof's is new.
 */
export function layCases(baseText: string | null, pinText: string | null, cases: readonly ProofCase[], proofText: string): string | null {
  if (pinText === null) return baseText === null || baseText === proofText ? proofText : null;
  if (baseText === null) return null;
  const pin = linesOf(pinText);
  for (const c of cases) {
    if (c.at < 0 || c.at + c.removed.length > pin.length || c.removed.some((line, k) => pin[c.at + k] !== line)) return null;
  }
  if (baseText === pinText) return applied(pin, cases.map((c) => ({ start: c.at, end: c.at + c.removed.length, added: c.added })));
  const base = linesOf(baseText);
  const map = matchLines(pin, base);
  const placed: { start: number; end: number; added: readonly string[] }[] = [];
  for (const c of cases) {
    if (c.removed.length > 0) {
      const first = map[c.at]!;
      if (first === -1) return null;
      // Every replaced line must still be on the base, in one run, with nothing the base added between them.
      for (let k = 1; k < c.removed.length; k += 1) if (map[c.at + k] !== first + k) return null;
      placed.push({ start: first, end: first + c.removed.length, added: c.added });
      continue;
    }
    const start = insertAt(pin, base, map, c);
    placed.push({ start, end: start, added: c.added });
  }
  const ordered = [...placed].sort((x, y) => x.start - y.start || x.end - y.end);
  for (let k = 1; k < ordered.length; k += 1) if (ordered[k]!.start < ordered[k - 1]!.end) return null;
  return applied(base, placed);
}
