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

/** A fenced block or an inline backtick span; the fence is taken first, and an unclosed one runs to the end. */
const CODE_SPAN = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;

/** The text with every backtick span (fenced or inline) blanked out, so that offsets stay the same. */
function maskCodeSpans(text: string): string {
  const blank = (span: string): string => span.replaceAll(/[^\n]/g, " ");
  return text.replaceAll(/```[\s\S]*?(?:```|$)/g, blank).replaceAll(/`[^`\n]*`/g, blank);
}

/** Applies `change` to the parts of the text outside code spans and leaves the code spans as written. */
function outsideCode(text: string, change: (part: string) => string): string {
  return text
    .split(CODE_SPAN)
    .map((part, index) => (index % 2 === 1 ? part : change(part)))
    .join("");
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
