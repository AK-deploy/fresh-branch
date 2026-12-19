// What must never be published from the copy: a commit message, pull request body or issue.
// Product design: the Gate row of the roles table.

import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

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
  /(?<![\w./-])(?:https?:\/\/)?(?:[\w-]+\.)*github\.com\/mermaid-js(?![\w-])[^\s)>\]"'`\\]*/gi;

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

/** A stretch of code or raw HTML: where it starts and where it ends in the text, counted in characters (the end is not part of it). */
interface CodeSpan {
  start: number;
  end: number;
}

/** The nodes of the parsed text that GitHub renders as code or raw HTML, where it makes no mention and no link. */
function collectCode(node: Nodes, spans: CodeSpan[]): void {
  if (node.type === "inlineCode" || node.type === "code" || node.type === "html") {
    const { start, end } = node.position ?? {};
    if (start?.offset !== undefined && end?.offset !== undefined) spans.push({ start: start.offset, end: end.offset });
    return;
  }
  if ("children" in node) for (const child of node.children) collectCode(child, spans);
}

/**
 * The one reader of code, used to clean and to lint, so the two always agree on what is code. The text is parsed once as
 * CommonMark with the GitHub extensions, and the source range of every inline code, fenced or indented code, and HTML
 * node is code. The ranges come back in order and do not overlap. Text the parser cannot read has no code in it.
 */
function codeSpans(text: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  try {
    collectCode(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }), spans);
  } catch {
    return [];
  }
  spans.sort((a, b) => a.start - b.start);
  const kept: CodeSpan[] = [];
  for (const span of spans) {
    const last = kept.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else if (span.end > span.start) kept.push(span);
  }
  return kept;
}

/** The text with every code span blanked out, so that offsets stay the same. */
function maskCodeSpans(text: string, spans: CodeSpan[]): string {
  let out = "";
  let last = 0;
  for (const { start, end } of spans) {
    out += text.slice(last, start) + text.slice(start, end).replaceAll(/[^\n]/g, " ");
    last = end;
  }
  return out + text.slice(last);
}

/** Applies `change` to the parts of the text outside code spans and leaves the code spans as written. */
function outsideCode(text: string, spans: CodeSpan[], change: (part: string) => string): string {
  let out = "";
  let last = 0;
  for (const { start, end } of spans) {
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
const UPSTREAM_URL = /(?<![\w./-])(?:https?:\/\/)?(?!redirect\.github\.com\/)(?:[\w-]+\.)*github\.com\/mermaid-js(?![\w-])[^\s)>\]"'`\\]*/gi;

/**
 * Text that goes out to GitHub (a pull request title or body, a commit message) made so it notifies no one:
 * `@name` becomes `name`, `#1234` and `owner/repo#1234` become `PR 1234`, and an upstream link becomes words.
 * An `@` inside a word (an email address, `pr:7311@08e038d`) is left alone, and so is everything inside a code span,
 * where GitHub makes no mention and no link. Never throws: what cannot be placed as code is cleaned as plain text.
 *
 * `keepNumbers` is for the decision issue, which lives on the copy and names the copy's own pull requests as `#8123`:
 * a bare number stays, and only a number in another repository is rewritten.
 */
export function cleanOutgoing(text: string, options: LintOptions = {}): string {
  const rewrite = (part: string): string =>
    part
      .replace(UPSTREAM_URL, "the upstream project")
      .replace(MENTION, "")
      .replace(options.keepNumbers ? CROSS_REF : ISSUE_REF, "PR $1");
  // The rewrites add no backtick and no backslash, but they can join pieces of text into new markup, so the result is read
  // again, and only a result that is clean as GitHub reads it is returned.
  let cleaned = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = outsideCode(cleaned, codeSpans(cleaned), rewrite);
    if (next === cleaned) break;
    cleaned = next;
  }
  // What no reading could place is cleaned as plain text, code included.
  return lintOutgoing(cleaned, options).length === 0 ? cleaned : rewrite(cleaned);
}

// Each pass changes the text only by removing what it found, so a few passes reach a text that no longer changes.
const MAX_PASSES = 4;

/**
 * Text from upstream or from a role, made safe to put inside one line of the decision issue. Every line break becomes a
 * space, so the text cannot start a line of its own. `<!--`, `-->` and `[x]` or `[ ]` are removed, so it can neither
 * hide a marker nor tick or plant a box. A mention, an upstream link and a number in another repository are rewritten
 * as `cleanOutgoing` does, code spans included. What is left is escaped: a backslash before a leading list marker,
 * heading marker or rule, and before a bracket, and `<` and `>` as entities. Inline code (a backtick span) stays as
 * written, and only a backtick that opens no span is escaped. Text that goes inside a code span (`inCode`) is not
 * escaped, and its backticks become apostrophes.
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
  const escaped = escapeMarkdown(line);
  return LIST_START.test(escaped) || RULE_LINE.test(escaped) ? `\\${escaped}` : escaped;
}

/** Where a code span opened by the backtick run at `at` closes: the end of the next run of exactly as many backticks, or -1. */
function spanEnd(line: string, at: number, size: number): number {
  let next = at + size;
  while (next < line.length) {
    if (line[next] !== "`") {
      next += 1;
      continue;
    }
    let end = next;
    while (line[end] === "`") end += 1;
    if (end - next === size) return end;
    next = end;
  }
  return -1;
}

/** The escape for one character outside a code span: brackets get a backslash, `<` and `>` become entities. */
function escapeChar(c: string): string {
  if (c === "<") return "&lt;";
  if (c === ">") return "&gt;";
  return `\\${c}`;
}

/**
 * One line of text made safe as Markdown. A code span (a backtick run closed by a run of the same size) is inline code and
 * stays as written, so quoted code reads as code. Outside code spans `[`, `]`, `<` and `>` are escaped, and so is a backtick
 * that opens no span, so one stray backtick cannot turn the code after it into text or the text after it into code.
 */
function escapeMarkdown(line: string): string {
  let out = "";
  let at = 0;
  while (at < line.length) {
    const ch = line[at]!;
    if (ch === "\\" && line[at + 1] === "`") {
      // A backtick the text already escaped is a plain backtick: it opens no span.
      out += "\\`";
      at += 2;
    } else if (ch === "`") {
      let size = 1;
      while (line[at + size] === "`") size += 1;
      const end = spanEnd(line, at, size);
      if (end < 0) {
        out += "\\`".repeat(size);
        at += size;
      } else {
        out += line.slice(at, end);
        at = end;
      }
    } else {
      out += "[]<>".includes(ch) ? escapeChar(ch) : ch;
      at += 1;
    }
  }
  return out;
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
  const plain = maskCodeSpans(text, codeSpans(text));
  const findings = [
    ...collect(plain, options.keepNumbers ? CROSS_REF : UPSTREAM_NUMBER, "upstream-number", () => true),
    ...collect(plain, UPSTREAM_LINK, "upstream-link", (link) => !isRedirectLink(link)),
    ...handles(plain),
  ];
  return findings.sort((a, b) => a.index - b.index);
}
