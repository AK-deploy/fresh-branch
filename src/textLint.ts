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

const UPSTREAM_NUMBER = /(?<!copy)#\d+(?![\w])/g;

const UPSTREAM_LINK =
  /(?<![\w./-])(?:https?:\/\/)?(?:[\w-]+\.)*github\.com\/mermaid-js(?![\w-])[^\s)>\]"'`]*/gi;

const HANDLE = /(?<![\w.+@-])@[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\/[\w-]+(?:[.-][\w]+)*)?/g;

/** The text with every backtick span (fenced or inline) blanked out, so that offsets stay the same. */
function maskCodeSpans(text: string): string {
  const blank = (span: string): string => span.replaceAll(/[^\n]/g, " ");
  return text.replaceAll(/```[\s\S]*?(?:```|$)/g, blank).replaceAll(/`[^`\n]*`/g, blank);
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

/**
 * Everything in the text that would reach the upstream project: a bare `#123` (only `copy#123`
 * is allowed), a `github.com/mermaid-js` link (`redirect.github.com/mermaid-js` is allowed) and an
 * `@handle` mention (an `@` inside an email address or a backtick span is not a mention).
 * Findings come back in the order they appear.
 */
export function lintOutgoing(text: string): OutgoingFinding[] {
  const findings = [
    ...collect(text, UPSTREAM_NUMBER, "upstream-number", () => true),
    ...collect(text, UPSTREAM_LINK, "upstream-link", (link) => !isRedirectLink(link)),
    ...collect(maskCodeSpans(text), HANDLE, "handle", () => true),
  ];
  return findings.sort((a, b) => a.index - b.index);
}
