// The proof as the cases it added to a spec, and those cases laid onto the spec as it is on another commit. A later
// round's port is built from the base branch, where another merged port may have added its own tests to the same spec:
// laying only what the proof added keeps them, where writing the whole saved file would remove them. All pure.

/** One change the proof made to a spec at the pin: from line `at`, `removed` lines gave way to `added` lines. */
export interface ProofCase {
  /** The index of the pin's line where the change starts (a line break splits lines; the text after the last one counts). */
  at: number;
  /** The pin's lines the proof replaced, word for word. */
  removed: string[];
  /** The lines the proof put there. */
  added: string[];
}

/** Above this many line pairs, the middle part of two texts is not aligned line by line: it counts as all changed. */
const MAX_CELLS = 4_000_000;

function linesOf(text: string): string[] {
  return text.split("\n");
}

/**
 * For each line of `a`, the index of the same line in `b` on a longest common subsequence, or -1 when it has none. The
 * common start and end are matched first, so only the part between them is aligned.
 */
export function matchLines(a: readonly string[], b: readonly string[]): number[] {
  const map = new Array<number>(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    map[start] = start;
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    map[endA] = endB;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) return map;
  // lengths[i][j]: the longest common subsequence of a[start+i..endA) and b[start+j..endB).
  const width = m + 1;
  const lengths = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lengths[i * width + j] = a[start + i] === b[start + j] ? lengths[(i + 1) * width + j + 1]! + 1 : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      map[start + i] = start + j;
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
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

/**
 * The spec as the port carries the proof: the cases laid onto the spec as it is on the base (`baseText`, null when the
 * base has no such file). A spec the base did not change since the pin gets the proof's text exactly. A case lands
 * where its pin lines are on the base; an added case goes before the pin line that followed it, so tests the base
 * added at the same place stay and come first. Null when a case cannot be laid: its replaced lines were changed on the
 * base, the base removed the spec, or the base added a different spec where the proof's is new.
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
    let next = c.at;
    while (next < pin.length && map[next] === -1) next += 1;
    const start = next < pin.length ? map[next]! : base.length;
    placed.push({ start, end: start, added: c.added });
  }
  const ordered = [...placed].sort((x, y) => x.start - y.start || x.end - y.end);
  for (let k = 1; k < ordered.length; k += 1) if (ordered[k]!.start < ordered[k - 1]!.end) return null;
  return applied(base, placed);
}
