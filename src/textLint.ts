// What must never be published from the copy: a commit message, pull request body or issue.
// Product design: the Gate row of the roles table.

export type OutgoingFindingKind = "upstream-number" | "upstream-link" | "handle";

export interface OutgoingFinding {
  kind: OutgoingFindingKind;
  /** The offending text, exactly as written. */
  text: string;
  /** Where it starts in the text, counted in characters. */
  index: number;
}

const UPSTREAM_NUMBER = /(?<!copy)#\d+(?!\w)/g;

const UPSTREAM_LINK =
  /(?<![\w./-])(?:https?:\/\/)?(?:[\w-]+\.)*github\.com\/mermaid-js(?![\w-])[^\s)>\]"'`]*/gi;

// A handle is read in two parts: the user or organisation, and the `/team` that may follow it.
const HANDLE = /(?<![\w.+@-])@[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}/g;
const TEAM = /\/[\w-]+(?:[.-]\w+)*/y;

/** Every `@handle` and `@org/team` in the text. */
function handles(text: string): OutgoingFinding[] {
  return collect(text, HANDLE, "handle", () => true).map((found) => {
    TEAM.lastIndex = found.index + found.text.length;
    const team = TEAM.exec(text)?.[0] ?? "";
    return { ...found, text: found.text + team };
  });
}

/** A code span: where it starts and where it ends in the text, counted in characters (the end is not part of it). */
interface CodeSpan {
  start: number;
  end: number;
}

/** The end of a run of backticks that starts at `from`. */
function runEnd(text: string, from: number): number {
  let end = from;
  while (text[end] === "`") end += 1;
  return end;
}

/** A backtick after an odd number of backslashes is a plain character, not the edge of a span. */
function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  while (text[index - 1 - slashes] === "\\") slashes += 1;
  return slashes % 2 === 1;
}

/** Whether only up to three spaces come between the start of a line and `index`. */
function atLineStart(text: string, index: number): boolean {
  let at = index;
  while (index - at < 3 && text[at - 1] === " ") at -= 1;
  return at === 0 || text[at - 1] === "\n";
}

// A blank line ends the paragraph, and a span in a line of text does not go past it.
const PARAGRAPH_END = /\n[ \t\r]*(?:\n|$)/y;

/** The end of the inline span whose opening run of `size` backticks ends at `from`, or -1 when the paragraph holds no closing run of exactly that size. */
function inlineClose(text: string, from: number, size: number, failedUntil: Map<number, number>): number {
  // An earlier search for this size ran to a point past `from` without finding a closer, so this one cannot find one either.
  if (from < (failedUntil.get(size) ?? 0)) return -1;
  let at = from;
  while (at < text.length) {
    const char = text[at];
    if (char === "`") {
      const end = runEnd(text, at);
      if (end - at === size) return end;
      at = end;
    } else {
      if (char === "\n") {
        PARAGRAPH_END.lastIndex = at;
        if (PARAGRAPH_END.test(text)) break;
      }
      at += 1;
    }
  }
  failedUntil.set(size, at);
  return -1;
}

/** The end of the fenced block whose opening line ends at `lineEnd`: the first later line that holds only a run of at least `size` backticks, or -1. */
function fenceClose(text: string, lineEnd: number, size: number): number {
  const closing = new RegExp(`^ {0,3}\`{${size},}[ \\t\\r]*$`);
  let start = lineEnd + 1;
  while (lineEnd < text.length && start <= text.length) {
    const next = text.indexOf("\n", start);
    const end = next === -1 ? text.length : next;
    if (closing.test(text.slice(start, end))) return end;
    if (next === -1) break;
    start = next + 1;
  }
  return -1;
}

/**
 * The one reader of code spans, used to clean and to lint, so the two always agree on what is code. It follows GitHub: a
 * run of N backticks opens a span that only a run of exactly N closes, and a run that nothing closes is plain text. A
 * span in a line of text ends at the paragraph, so a lone backtick or a stray ``` in one paragraph never reaches a fence
 * in another. A run of three or more at the start of a line (up to three spaces in), with no backtick after it on its
 * line, opens a fenced block, which a later line of only backticks (at least as many) closes, and which may hold blank
 * lines. A backslash before a backtick makes it plain text.
 */
function codeSpans(text: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  const failedUntil = new Map<number, number>();
  let fenceFailedAt = Infinity;
  let at = 0;
  while (at < text.length) {
    if (text[at] !== "`") {
      at += 1;
      continue;
    }
    const end = runEnd(text, at);
    // An escaped first backtick is text; the backticks after it still make a run.
    const start = isEscaped(text, at) ? at + 1 : at;
    const size = end - start;
    if (size === 0) {
      at = end;
      continue;
    }
    let close = -1;
    let fenced = false;
    if (size >= 3 && atLineStart(text, start)) {
      const next = text.indexOf("\n", end);
      const lineEnd = next === -1 ? text.length : next;
      const tick = text.indexOf("`", end);
      fenced = tick === -1 || tick >= lineEnd;
      // A later line of backticks that closed nothing for this size closes nothing for a longer fence either.
      if (fenced && size < fenceFailedAt) close = fenceClose(text, lineEnd, size);
      if (fenced && close === -1) fenceFailedAt = Math.min(fenceFailedAt, size);
    }
    if (!fenced) close = inlineClose(text, end, size, failedUntil);
    if (close === -1) {
      at = end;
      continue;
    }
    spans.push({ start, end: close });
    at = close;
  }
  return spans;
}

/** The text with every code span blanked out, so that offsets stay the same. */
function maskCodeSpans(text: string): string {
  let out = "";
  let last = 0;
  for (const { start, end } of codeSpans(text)) {
    out += text.slice(last, start) + text.slice(start, end).replaceAll(/[^\n]/g, " ");
    last = end;
  }
  return out + text.slice(last);
}

/** Applies `change` to the parts of the text outside code spans and leaves the code spans as written. */
function outsideCode(text: string, change: (part: string) => string): string {
  let out = "";
  let last = 0;
  for (const { start, end } of codeSpans(text)) {
    out += change(text.slice(last, start)) + text.slice(start, end);
    last = end;
  }
  return out + change(text.slice(last));
}

function collect(text: string, pattern: RegExp, kind: OutgoingFindingKind, accept: (match: string) => boolean): OutgoingFinding[] {
  const found: OutgoingFinding[] = [];
  for (const match of text.matchAll(pattern)) {
    if (accept(match[0])) found.push({ kind, text: match[0], index: match.index });
  }
  return found;
}

/** A link to the redirect host is the one allowed form of a link to the upstream organisation. */
function isRedirectLink(link: string): boolean {
  return /^(?:https?:\/\/)?redirect\.github\.com\//i.test(link);
}

const MENTION = /(?<![\w.+@-])@(?=[A-Za-z0-9])/g;
const ISSUE_REF = /(?:\b[\w.-]+\/[\w.-]+)?#(\d+)\b/g;
// A number in another repository (`owner/repo#12`), which GitHub turns into a link and a note on that repository.
const CROSS_REF = /\b[\w.-]+\/[\w.-]+#(\d+)\b/g;
// Every host of github.com is rewritten (`www.`, `gist.`, `api.`): `redirect.github.com/mermaid-js/...` is the one allowed form and stays as written.
const UPSTREAM_URL = /(?<![\w./-])(?:https?:\/\/)?(?!redirect\.github\.com\/)(?:[\w-]+\.)*github\.com\/mermaid-js(?![\w-])[^\s)>\]"'`]*/gi;

/**
 * Text that goes out to GitHub (a pull request title or body, a commit message) made so it notifies no one:
 * `@name` becomes `name`, `#1234` and `owner/repo#1234` become `PR 1234`, and an upstream link becomes words.
 * An `@` inside a word (an email address, `pr:7311@08e038d`) is left alone, and so is everything inside a code span,
 * where GitHub makes no mention and no link. Throws if anything is still found.
 *
 * `keepNumbers` is for the decision issue, which lives on the copy and names the copy's own pull requests as `#8123`:
 * a bare number stays, and only a number in another repository is rewritten.
 */
export function cleanOutgoing(text: string, options: LintOptions = {}): string {
  // The rewrites add no backtick and leave no backslash in front of one, so the cleaned text reads its code spans as the original did.
  const cleaned = outsideCode(text, (part) =>
    part
      .replace(UPSTREAM_URL, "the upstream project")
      .replace(MENTION, "")
      .replace(options.keepNumbers ? CROSS_REF : ISSUE_REF, "PR $1"),
  );
  if (lintOutgoing(cleaned, options).length > 0) {
    throw new Error("Outgoing text still carries a handle, a bare upstream number or an upstream link after cleaning.");
  }
  return cleaned;
}

/**
 * Text from upstream or from a role, made safe to put inside one line of the decision issue. Every line break becomes a
 * space, so the text cannot start a line of its own. `<!--`, `-->` and `[x]` or `[ ]` are removed, so it can neither
 * hide a marker nor tick or plant a box. A mention, an upstream link and a number in another repository are rewritten
 * as `cleanOutgoing` does, code spans included. What is left is escaped: a backslash before a leading list marker,
 * heading marker or rule, and before a bracket or a backtick, and `<` and `>` as entities. Text that goes inside a
 * code span (`inCode`) is not escaped, and its backticks become apostrophes.
 */
export function issueText(text: string, options: { inCode?: boolean } = {}): string {
  let line = text.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " ");
  // Removing one marker can join the pieces around it into another, so this runs until nothing is left.
  for (let before = ""; before !== line; ) {
    before = line;
    line = line.replace(/<!--|-->|\[[ xX]\]/g, "");
  }
  line = line
    .replace(UPSTREAM_URL, "the upstream project")
    .replace(MENTION, "")
    .replace(CROSS_REF, "PR $1")
    .replace(/\s+/g, " ")
    .trim();
  // Inside a code span nothing is read as Markdown, so only the backtick that would end it is taken out.
  if (options.inCode) return line.replaceAll("`", "'");
  const escaped = line.replace(/[`[\]<>]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : `\\${c}`));
  return LIST_START.test(escaped) || RULE_LINE.test(escaped) ? `\\${escaped}` : escaped;
}

// What would make a line of the issue a list item or heading, or a rule: each gets a backslash before it.
const LIST_START = /^(?:[-+*]|\d+[.)]|#{1,6})(?=\s|$)/;
const RULE_LINE = /^[-=*_~]{2,}(?=\s*$)/;

export interface LintOptions {
  /** Do not count a bare `#123` (a number on the copy itself); a number in another repository is still found. */
  keepNumbers?: boolean;
}

/**
 * Everything in the text that would reach the upstream project: a bare `#123` (only `copy#123`
 * is allowed), a `github.com/mermaid-js` link (`redirect.github.com/mermaid-js` is allowed) and an
 * `@handle` mention. An `@` inside an email address, and anything inside a backtick span, is not found: GitHub makes
 * no mention and no link there. Findings come back in the order they appear.
 */
export function lintOutgoing(text: string, options: LintOptions = {}): OutgoingFinding[] {
  const plain = maskCodeSpans(text);
  const findings = [
    ...collect(plain, options.keepNumbers ? CROSS_REF : UPSTREAM_NUMBER, "upstream-number", () => true),
    ...collect(plain, UPSTREAM_LINK, "upstream-link", (link) => !isRedirectLink(link)),
    ...handles(plain),
  ];
  return findings.sort((a, b) => a.index - b.index);
}
