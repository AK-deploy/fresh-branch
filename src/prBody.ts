// The copy pull request's body: where the port came from, what was decided, what changed, what was checked and what the
// Reviewer noted. Pure; the caller cleans the text with `cleanOutgoing` before it goes out.
import { itemMarker } from "./gitOps.js";
import { builtSentence } from "./sessions.js";

/** The host whose links to the upstream project notify nobody there. */
export const REDIRECT_HOST = "https://redirect.github.com";

/** Everything the body says, gathered by the caller. A part that is empty or absent leaves out its paragraph and heading. */
export interface PortBodyInput {
  /** The upstream pull request's number. */
  pr: number;
  /** The upstream repository, written owner/name. Empty when the caller does not know it: the body then names no link. */
  upstream: string;
  title: string;
  /** The upstream author's login. It is written without `@`. */
  author?: string;
  /** The item's verdict and its reason, when the worker knows it. */
  verdict?: { verdict: string | null; reason: string } | null;
  /** "Decided in D<n> (<issue URL>).", when the owner answered. */
  decided?: string;
  /** The output of `git diff --stat <base>`. */
  stat?: string;
  /** The Tirion sessions that built the port, in order. The built part ends with them when there are some. */
  sessions?: readonly string[];
  /** The Examiner's check sentences of the last examination, each with its seconds. */
  checks?: readonly string[];
  /** One line for each v12 capture the program rewrote, with the Porter's reason. */
  captures?: readonly string[];
  /** The Reviewer's notes. */
  notes?: readonly string[];
}

/** The link to the upstream pull request, through the host that leaves no mention on it. */
export function upstreamPrUrl(upstream: string, pr: number): string {
  return `${REDIRECT_HOST}/${upstream}/pull/${pr}`;
}

const bullets = (lines: readonly string[]): string => lines.map((line) => `- ${line}`).join("\n");

/**
 * The body, in this order: where the port came from, the verdict, the decision, the files changed and the sessions that built them, the Examiner's checks, the
 * rewritten captures, the Reviewer's notes, and the item marker last.
 */
export function portBody(input: PortBodyInput): string {
  const login = input.author?.replace(/^@+/, "").trim();
  const by = login ? `, by ${login}` : "";
  const from = input.upstream === "" ? `upstream pull request ${input.pr}` : upstreamPrUrl(input.upstream, input.pr);
  const parts: string[] = [`Ported from ${from}: ${input.title}${by}.`];
  if (input.verdict) parts.push(`The verdict: ${input.verdict.verdict ?? "not checked"}. ${input.verdict.reason}`.trim());
  if (input.decided) parts.push(input.decided);
  const stat = (input.stat ?? "").trim();
  if (stat !== "") parts.push(`### Files changed\n\n\`\`\`\n${stat}\n\`\`\``);
  // The built part (the change itself) ends with the sessions that made it.
  const built = builtSentence(input.sessions ?? []);
  if (built !== "") parts.push(built);
  if (input.checks && input.checks.length > 0) parts.push(`### Checks\n\n${bullets(input.checks)}`);
  if (input.captures && input.captures.length > 0) parts.push(`### v12 captures\n\n${bullets(input.captures)}`);
  if (input.notes && input.notes.length > 0) parts.push(`### Reviewer's notes\n\n${bullets(input.notes)}`);
  parts.push(itemMarker(input.pr));
  return `${parts.join("\n\n")}\n`;
}
