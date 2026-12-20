// The owner's answer as Mermaid's own decision file. A `port-anyway` or `sweep-port` tick is the owner's answer to the
// item's NEEDS_DECISION question; AGENTS.md of the copy says "An answer becomes a new decision file,
// `v13/docs/decisions/D<n>.md` (D636)". This module picks the id, says what the Porter must write, and checks what it
// wrote. All pure; the crew reads and writes the files.
import { lines as splitLines } from "./lineText.js";

/** The owner's tick on a port-anyway or sweep-port box, as the read-back found it. */
export interface OwnerAnswer {
  pr: number;
  /** The login of the owner who ticked the box. */
  login: string;
  /** The time of the issue edit that ticked it, as GitHub wrote it. */
  at: string;
  /** The decision issue's URL. */
  url: string;
  /** The question the tick answers: the item's NEEDS_DECISION reason. */
  question: string;
}

/** The file in the state store that keeps the given decisions, so every night sees them. */
export const GIVEN_DECISIONS_FILE = "decisions.json";

/** An answer with the decision id this program gave its port. Kept in the state store. */
export interface GivenDecision extends OwnerAnswer {
  /** The item, `pr:<number>@<pin>`. */
  item: string;
  id: number;
}

/** Where Mermaid keeps one file per decision. */
export const DECISIONS_DIR = "v13/docs/decisions";
/** Where Mermaid keeps the divergence entries, one JSON file per diagram type. */
export const DIVERGENCES = /^packages\/conformance\/divergences\/[^/]+\.json$/;

/** The path of decision `D<id>`. */
export function decisionPath(id: number): string {
  return `${DECISIONS_DIR}/D${id}.md`;
}

/** Where Mermaid keeps its earlier decisions, one table row each (`| D1 | ... |`). */
export const DECISIONS_TABLE = "v13/docs/DECISIONS.md";

/** The ids of the rows of `DECISIONS.md`: each line that starts with `| D<n> |`. */
export function decisionIdsInTable(text: string | null): number[] {
  const ids: number[] = [];
  for (const line of splitLines(text ?? "")) {
    const m = /^\|\s*D(\d+)\s*\|/.exec(line);
    if (m) ids.push(Number(m[1]));
  }
  return ids;
}

/** The ids of the `D<n>.md` files among these names or paths. */
export function decisionIdsIn(names: readonly string[]): number[] {
  const ids: number[] = [];
  for (const name of names) {
    const m = /(?:^|\/)D(\d+)\.md$/.exec(name.trim());
    if (m) ids.push(Number(m[1]));
  }
  return ids;
}

/** What `nextDecisionId` decided: the id, the id the item had before when it moved, and the sentence saying why. */
export interface DecisionIdChoice {
  id: number;
  /** The id the item was given earlier, when it had one that is not merged. */
  had: number | null;
  /** True when the item keeps the id it had. */
  kept: boolean;
  /** One sentence for the ledger when an id the item had was replaced; null otherwise. */
  reason: string | null;
}

/**
 * Decides the id for this pull request's decision, in this one place. `taken` is every id on the port's base commit and on
 * the copy's base branch, never the port's own worktree. The pull request keeps the id it was given earlier, for every later Porter call,
 * while that id is above everything taken and no other unmerged port holds it. Otherwise it gets one more than the highest
 * id taken and than any id given to another unmerged port, and the reason says which id it had and why it moved.
 */
export function chooseDecisionId(taken: readonly number[], given: readonly { pr: number; id: number; merged: boolean }[], pr: number): DecisionIdChoice {
  const highest = Math.max(0, ...taken);
  const others = given.filter((g) => g.pr !== pr && !g.merged);
  const own = given.find((g) => g.pr === pr && !g.merged);
  if (own && own.id > highest && !others.some((g) => g.id === own.id)) return { id: own.id, had: own.id, kept: true, reason: null };
  const id = Math.max(highest, ...others.map((g) => g.id)) + 1;
  if (!own) return { id, had: null, kept: false, reason: null };
  const holder = others.find((g) => g.id === own.id);
  const why = own.id <= highest ? `D${own.id} is now taken on the port's base or on the base branch` : `D${own.id} is held by the port of pull request ${holder?.pr}`;
  return { id, had: own.id, kept: false, reason: `The decision id of pull request ${pr} moved from D${own.id} to D${id}: ${why}.` };
}

/** The id for this pull request's decision; see `chooseDecisionId`. */
export function nextDecisionId(taken: readonly number[], given: readonly { pr: number; id: number; merged: boolean }[], pr: number): number {
  return chooseDecisionId(taken, given, pr).id;
}

/** `2026-12-20T20:12:00Z` as `2026-12-21`: the date on the IST clock the ledger uses. */
export function istDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
}

/** The last line of the decision file: `(<login>, <YYYY-MM-DD>, <issue URL>.)`. */
export function decisionLine(answer: Pick<OwnerAnswer, "login" | "at" | "url">): string {
  return `(${answer.login}, ${istDate(answer.at)}, ${answer.url}.)`;
}

/** What the commit message and the copy pull request body say about the decision. */
export function decidedSentence(given: Pick<GivenDecision, "id" | "url">): string {
  return `Decided in D${given.id} (${given.url}).`;
}

/** What the port and repair prompts add when the owner answered the item's question. */
export function ownerAnswerText(given: GivenDecision): string {
  const id = `D${given.id}`;
  return [
    `The question for this pull request: ${given.question}`,
    `The owner answered this question on ${istDate(given.at)} in ${given.url}: port it. Record the answer as \`${decisionPath(given.id)}\` in the format of \`${DECISIONS_DIR}/README.md\`: a heading \`# ${id}: <what is decided>\`, then full sentences saying what v13 now does, that it differs from v12's runtime, and what it amends by id if anything, then this last line exactly: \`${decisionLine(given)}\`. Each divergence entry and migration note this port adds cites ${id}.`,
  ].join("\n");
}

/**
 * The divergence entries a port added to one file: those of the port's text that the base did not have word for word.
 * A file that is not a JSON array is read line by line instead.
 */
export function addedEntries(baseText: string | null, portText: string | null): string[] {
  if (portText === null) return [];
  const entries = (text: string | null): string[] | null => {
    if (text === null) return [];
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? parsed.map((entry) => JSON.stringify(entry)) : null;
    } catch {
      return null;
    }
  };
  const before = entries(baseText);
  const after = entries(portText);
  if (before !== null && after !== null) {
    const had = new Set(before);
    return after.filter((entry) => !had.has(entry));
  }
  const lines = (text: string | null): string[] => splitLines(text ?? "").map((l) => l.trim()).filter((l) => l !== "" && !/^[[\]{},]+$/.test(l));
  const had = new Set(lines(baseText));
  return lines(portText).filter((line) => !had.has(line));
}

export interface DecisionFileInput {
  id: number;
  /** The line the file must end with. */
  line: string;
  /** The decision file's text, or null when it is not there. */
  text: string | null;
  /** The divergence entries the port added, by file. */
  added: readonly { file: string; entries: readonly string[] }[];
}

/**
 * The Examiner's `decision file` check: the file exists, its first line starts with `# D<n>: `, its last non-empty line
 * is exactly the given line, and every divergence entry the port added names `D<n>`. Each miss is one sentence.
 */
export function checkDecisionFile(input: DecisionFileInput): { ok: boolean; sentence: string; missing: string[] } {
  const id = `D${input.id}`;
  const path = decisionPath(input.id);
  const missing: string[] = [];
  if (input.text === null) {
    missing.push(`The decision file ${path} is missing.`);
  } else {
    const lines = splitLines(input.text);
    if (!(lines[0] ?? "").startsWith(`# ${id}: `)) missing.push(`The first line of ${path} does not start with "# ${id}: ".`);
    const last = [...lines].reverse().find((l) => l.trim() !== "")?.trim() ?? "";
    if (last !== input.line) missing.push(`The last line of ${path} is not "${input.line}".`);
  }
  const cites = new RegExp(`\\b${id}\\b`);
  for (const { file, entries } of input.added) {
    const without = entries.filter((entry) => !cites.test(entry)).length;
    if (without > 0) missing.push(`${without} divergence ${without === 1 ? "entry" : "entries"} added to ${file} ${without === 1 ? "does" : "do"} not cite ${id}.`);
  }
  const total = input.added.reduce((sum, { entries }) => sum + entries.length, 0);
  const entries = total === 0 ? "the port added no divergence entry" : `every divergence entry the port added cites ${id}`;
  return missing.length === 0
    ? { ok: true, sentence: `The decision file ${path} is there, in the decisions format, and ${entries}.`, missing }
    : { ok: false, sentence: missing.join(" "), missing };
}

/**
 * The files under `v13/docs/decisions/` a port added or changed that nobody decided: every one of them, except the
 * port's own `D<id>.md` when the owner answered (`id` is its decision id, or null when there is no answer), and the
 * existing decision files in `replaced` whose change only appends `Replaced by D<id>.` (see `onlyReplacedBy`), as the
 * decisions README tells a replacing decision to do.
 */
export function strayDecisionFiles(files: readonly string[], id: number | null, replaced: readonly string[] = []): string[] {
  const own = id === null ? null : decisionPath(id);
  const clean = (f: string): string => f.trim().replace(/^\.\//, "");
  const pointers = new Set(id === null ? [] : replaced.map(clean));
  return files.map(clean).filter((f) => f.startsWith(`${DECISIONS_DIR}/`) && f !== own && !pointers.has(f));
}

/** The line a replacing decision adds to the decision it replaces, as the decisions README says. */
export function replacedByLine(id: number): string {
  return `Replaced by D${id}.`;
}

/**
 * Whether a port's change to an existing decision file only appends the line `Replaced by D<id>.` naming the port's own
 * decision: the old text stays as it was, blank lines and the final line break aside. A file that was not there, or a
 * port with no decision of its own, never qualifies.
 */
export function onlyReplacedBy(before: string | null, after: string | null, id: number | null): boolean {
  if (before === null || after === null || id === null) return false;
  const trimmed = (text: string): string[] => {
    const all = splitLines(text);
    while (all.length > 0 && all.at(-1)!.trim() === "") all.pop();
    return all;
  };
  const was = trimmed(before);
  const now = trimmed(after);
  if (now.length === 0 || now.at(-1)!.trim() !== replacedByLine(id)) return false;
  const kept = trimmed(now.slice(0, -1).join("\n"));
  return kept.length === was.length && kept.every((line, i) => line === was[i]);
}

/** The sentence that blocks a port which wrote decision files nobody made. */
export function strayDecisionSentence(files: readonly string[]): string {
  return `The port wrote a decision nobody made: ${files.join(", ")}.`;
}

/** The given decisions kept in the state store's file. Anything unreadable is an empty list. */
export function readGiven(text: string | null): GivenDecision[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as { given?: unknown };
    return Array.isArray(parsed.given) ? (parsed.given as GivenDecision[]).filter((g) => typeof g?.pr === "number" && typeof g.id === "number") : [];
  } catch {
    return [];
  }
}

/** The store's text with this pull request's decision put in place of any earlier one. */
export function writeGiven(list: readonly GivenDecision[], entry: GivenDecision): string {
  return `${JSON.stringify({ given: [...list.filter((g) => g.pr !== entry.pr), entry] }, null, 2)}\n`;
}
