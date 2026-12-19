// The v12 capture, run in code. `pnpm capture:v12 <type>` takes minutes (232 seconds for class), longer than a Tirion
// shell command may run, so the Porter only names the captures its port needs with `CAPTURE: <type>` lines and the
// program runs them after the Porter's call. Pure; the crew runs the command.
import { afterLead, trimEndOf, trimStartOf } from "./lineText.js";

/** What the port and repair prompts say about the capture. */
export const CAPTURE_RULE =
  "Do not run `capture:v12` yourself: it takes minutes. When the port adds or changes a fixture that a conformance capture reads, or a spec reports a stale capture, write a line `CAPTURE: <type>: <one sentence saying why>` before your PORT line.";

/** How long one capture may take. */
export const CAPTURE_TIMEOUT_MS = 15 * 60_000;
/** How many of the last lines of a failed capture's output block the port. */
export const CAPTURE_TAIL_LINES = 40;

const TYPE = /^[A-Za-z][A-Za-z0-9-]*$/;
const TYPE_AND_REASON = /^([A-Za-z][A-Za-z0-9-]*)[ \t]*:[ \t]*(\S.*)$/;
/** The words after `CAPTURE:` on each line that carries one, read one line at a time. */
function captureWords(text: string): string[] {
  const words: string[] = [];
  for (const line of text.split("\n")) {
    const rest = afterLead(line, "CAPTURE:");
    if (rest !== null) words.push(trimStartOf(rest, " \t"));
  }
  return words;
}

/**
 * The `CAPTURE: <type>` lines of the Porter's final text, which may carry a reason, `CAPTURE: <type>: <reason>`: the valid
 * types once each, in order, the reason the Porter gave for each type that has one, and the words that were not a type.
 */
export function parseCaptures(text: string): { types: string[]; bad: string[]; reasons: Record<string, string> } {
  const types: string[] = [];
  const bad: string[] = [];
  const reasons: Record<string, string> = {};
  for (const said of captureWords(text)) {
    const word = trimStartOf(trimEndOf(said.trim(), "`*_."), "`*_");
    const withReason = TYPE_AND_REASON.exec(word);
    const type = withReason?.[1] ?? word;
    if (TYPE.test(type)) {
      if (!types.includes(type)) types.push(type);
      const given = withReason?.[2];
    const reason = given === undefined ? undefined : trimEndOf(given.trim(), "`*_");
      if (reason && reasons[type] === undefined) reasons[type] = reason;
    } else bad.push(word);
  }
  return { types, bad, reasons };
}

/** The command that rewrites the v12 capture of one diagram type. */
export function captureCommand(type: string): { command: string; args: string[] } {
  return { command: "pnpm", args: ["--filter", "@mermaid-js/conformance", "capture:v12", type] };
}

/** One capture the program ran for a port. */
export interface CaptureRun {
  type: string;
  seconds: number;
  code: number;
  /** The last lines of the output, kept only when the capture failed. */
  tail?: string;
  /** The reason the Porter gave for asking for this capture, when it gave one. */
  reason?: string;
}

/** The last `count` lines of a command's output. */
export function lastLines(output: string, count = CAPTURE_TAIL_LINES): string {
  return output.trimEnd().split("\n").slice(-count).join("\n");
}

/** The ledger sentence for one capture. */
export function captureSentence(run: CaptureRun): string {
  return run.code === 0
    ? `The program rewrote the v12 capture of ${run.type} in ${run.seconds} seconds, as the Porter asked.`
    : `The v12 capture of ${run.type} failed with exit code ${run.code} after ${run.seconds} seconds.`;
}

/** What the copy pull request body says about the captures this port rewrote, as the capture command's comment asks. */
export function captureBody(runs: readonly CaptureRun[]): string[] {
  return runs
    .filter((run) => run.code === 0)
    .map((run) => `Rewrote the v12 capture of ${run.type} with \`pnpm --filter @mermaid-js/conformance capture:v12 ${run.type}\`, ${run.reason ? `because the Porter said: ${trimEndOf(run.reason, ".")}.` : "because the port adds or changes a fixture that this capture reads, or a spec reported it stale."}`);
}

/** The kept captures with this run in place of an earlier run of the same type. */
export function withCapture(runs: readonly CaptureRun[], run: CaptureRun): CaptureRun[] {
  return [...runs.filter((r) => r.type !== run.type), run];
}
