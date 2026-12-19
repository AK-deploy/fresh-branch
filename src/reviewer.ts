// The Reviewer: what it is told, what it may run, and how its last line is read. Pure; the crew runs `claude -p`.
// It sees what it judges: the pull request, the verdict, the owner's decision, Mermaid's rules, the sentences of the
// checks that ran on this exact tree, and the diff against the base.
import { decidedSentence, decisionPath, istDate } from "./decisions.js";
import type { GivenDecision } from "./decisions.js";
import { afterLead, DECORATION, isWordChar, trimEndOf, trimOf, trimStartOf } from "./lineText.js";

/** The tools the Reviewer may use: reading, and three read-only git commands. */
export const REVIEW_TOOLS = "Read,Grep,Glob,Bash(git diff:*),Bash(git show:*),Bash(git log:*)";
/** The model the Reviewer runs on. */
export const REVIEW_MODEL = "opus";
/** The most of the diff the prompt carries, in characters. */
export const REVIEW_DIFF_LIMIT = 80_000;

/** The note a review carries when no answer could be read. */
export const NO_REVIEW_ANSWER = "The reviewer gave no answer this program can read, so a person decides.";

/** The most `NOTE:` lines of a review that are kept. */
export const MAX_REVIEW_NOTES = 5;

/**
 * What the Reviewer said. `fix`: something the Porter can change. `decision`: a maintainer must answer. `notes`: its small
 * points (placement, naming, wording, style), one sentence each, at most `MAX_REVIEW_NOTES`; they never send the port back.
 */
export type ReviewAnswer = { outcome: "pass" | "fix" | "decision"; note: string; notes?: string[] };

const REVIEW_WORDS = ["PASS", "FIX", "DECISION"] as const;

/** One `PASS`, `FIX ...` or `DECISION ...` line: its word, its colon or "", and the rest. Null for any other line. */
interface ReviewLine {
  word: string;
  colon: string;
  rest: string;
}

function reviewLine(line: string): ReviewLine | null {
  for (const word of REVIEW_WORDS) {
    const after = afterLead(line, word);
    if (after === null || isWordChar(after[0])) continue;
    const rest = trimStartOf(after, " \t");
    return rest.startsWith(":") ? { word, colon: ":", rest: rest.slice(1) } : { word, colon: "", rest };
  }
  return null;
}

/** The text after `NOTE:` on a line that carries one, or null. */
function noteLine(line: string): string | null {
  const after = afterLead(line, "NOTE");
  if (after === null) return null;
  const rest = trimStartOf(after, " \t");
  return rest.startsWith(":") ? rest.slice(1) : null;
}

/** The `NOTE: <sentence>` lines of the Reviewer's answer, in order, the first `MAX_REVIEW_NOTES` of them. */
export function parseNotes(stdout: string): string[] {
  const notes: string[] = [];
  for (const line of stdout.split("\n")) {
    const said = noteLine(line);
    const text = said === null ? "" : trimOf(said, DECORATION, true);
    if (text !== "") notes.push(text);
  }
  return notes.slice(0, MAX_REVIEW_NOTES);
}

/**
 * Reads the last `PASS`, `FIX: <sentence>` or `DECISION: <sentence>` line of the Reviewer's answer, and every `NOTE: <sentence>`
 * line (five at most). `DOWNGRADE:` is not read. No such line, or a run that failed, is a decision with `NO_REVIEW_ANSWER`
 * and no notes.
 */
export function parseReview(code: number, stdout: string): ReviewAnswer {
  if (code !== 0) return { outcome: "decision", note: NO_REVIEW_ANSWER };
  const kept = parseNotes(stdout);
  const notes = kept.length > 0 ? { notes: kept } : {};
  const lines = stdout
    .split("\n")
    .map(reviewLine)
    .filter((m): m is ReviewLine => m !== null)
    .filter((m) => (m.word === "PASS" ? m.colon === "" && trimEndOf(m.rest.trim(), "`*_.") === "" : m.colon === ":"));
  const last = lines.at(-1);
  if (!last) return { outcome: "decision", note: NO_REVIEW_ANSWER, ...notes };
  if (last.word === "PASS") return { outcome: "pass", note: "", ...notes };
  const note = trimOf(last.rest, DECORATION, true);
  if (note === "") return { outcome: "decision", note: NO_REVIEW_ANSWER, ...notes };
  return { outcome: last.word === "FIX" ? "fix" : "decision", note, ...notes };
}

/**
 * The three rules of Mermaid's AGENTS.md that `MERMAID_RULES` names: 'v12 decides syntax', 'Escalate decisions', and the
 * line on changes that differ from v12 on purpose. A DECISION must name one of them, or a decision id.
 */
export const REVIEW_RULES: readonly { name: string; pattern: RegExp }[] = [
  { name: "v12 decides syntax", pattern: /\bv12 decides syntax\b/i },
  { name: "Escalate decisions", pattern: /\bescalate decisions\b/i },
  { name: "differ from v12 on purpose", pattern: /\bdiffers? from v12 on purpose\b/i },
];

/** Whether the sentence names one of `REVIEW_RULES`, or a `D<n>` among the ids that exist in the tree. */
export function namesRuleOrDecision(note: string, ids: readonly number[]): boolean {
  if (REVIEW_RULES.some((rule) => rule.pattern.test(note))) return true;
  return [...note.matchAll(/\bD(\d+)\b/g)].some((m) => ids.includes(Number(m[1])));
}

/**
 * Only a real question is a DECISION: one that names a rule of `REVIEW_RULES` or a decision id that exists in the tree.
 * Any other DECISION is read as a FIX with its sentence, so the Porter answers it.
 */
export function realDecision(answer: ReviewAnswer, ids: readonly number[]): ReviewAnswer {
  if (answer.outcome !== "decision" || answer.note === NO_REVIEW_ANSWER || namesRuleOrDecision(answer.note, ids)) return answer;
  return { ...answer, outcome: "fix" };
}

export interface ReviewInput {
  pr: number;
  title: string;
  /** The pull request's URL upstream. */
  url: string;
  /** The item's verdict and its reason, when the worker knows it. */
  verdict?: { verdict: string | null; reason: string } | null;
  /** The owner's decision for this pull request, when there is one. */
  decision?: GivenDecision | null;
  /** Mermaid's rules, as the other prompts carry them. */
  rules: string;
  /** Every sentence of this examination's checks. */
  checks: readonly string[];
  /** The commit the port is compared with. */
  base: string;
  /** The output of `git diff <base>`. */
  diff: string;
  /** The output of `git diff --stat <base>`, needed only when the diff is cut. */
  stat?: string;
}

/** The Reviewer's prompt. A diff longer than `REVIEW_DIFF_LIMIT` is cut there, after the stat, and the rest is left to `git diff`. */
export function reviewPrompt(input: ReviewInput): string {
  const verdict = input.verdict
    ? `The verdict: ${input.verdict.verdict ?? "not checked"}. ${input.verdict.reason}`.trim()
    : "The verdict is not recorded for this port.";
  const decision = input.decision
    ? `The owner's decision: ${input.decision.login} answered "${input.decision.question}" on ${istDate(input.decision.at)} in ${input.decision.url}: port it. ${decidedSentence(input.decision)} The port records it as \`${decisionPath(input.decision.id)}\`.`
    : "No owner's decision is named for this pull request.";
  const cut = input.diff.length > REVIEW_DIFF_LIMIT;
  const diff = cut
    ? [
        `The diff is ${input.diff.length} characters long. Here is \`git diff --stat ${input.base}\`, then its first ${REVIEW_DIFF_LIMIT} characters. Read the rest with \`git diff ${input.base}\`.`,
        "```",
        (input.stat ?? "").trim(),
        "```",
        "```diff",
        input.diff.slice(0, REVIEW_DIFF_LIMIT),
        "```",
      ]
    : [`The output of \`git diff ${input.base}\`:`, "```diff", input.diff, "```"];
  return [
    `You review a port of pull request ${input.pr} ("${input.title}", ${input.url}) onto this tree. You may read files and run \`git diff\`, \`git show\` and \`git log\`, and nothing else.`,
    verdict,
    decision,
    input.rules,
    "The checks that ran on this port:",
    ...(input.checks.length > 0 ? input.checks.map((s) => `- ${s}`) : ["- No check sentence was recorded."]),
    "The checks above ran on this exact tree. Do not claim the opposite of what they measured: when the generated files check passed, the generated files match their sources.",
    ...diff,
    "Answer FIX only for a change a maintainer would require before merging: Mermaid's rules, correctness, missing tests, docs or comments that now say something untrue, missing divergence entries, migration notes, fixtures or decision files, changes beyond the pull request. Smaller points (placement, naming, wording, style) are never FIX: write each as a line `NOTE: <one sentence>`, at most five, before your last line.",
    "End with one line:",
    "- `PASS` when the port is right;",
    "- `FIX: <one sentence>` for such a change that the Porter can make, or a generated file edited by hand;",
    `- \`DECISION: <one sentence naming the rule or D-id>\` for a case of Mermaid's rules above that no named decision answers. Name the rule as ${REVIEW_RULES.map((r) => `'${r.name}'`).join(", ")}, or a D-id that exists in \`v13/docs/decisions/\`; a DECISION that names neither is read as FIX.`,
  ].join("\n");
}
