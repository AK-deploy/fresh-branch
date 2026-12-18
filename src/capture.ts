// The v12 capture, run in code. `pnpm capture:v12 <type>` takes minutes (232 seconds for class), longer than a Tirion
// shell command may run, so the Porter only names the captures its port needs with `CAPTURE: <type>` lines and the
// program runs them after the Porter's call. Pure; the crew runs the command.

/** What the port and repair prompts say about the capture. */
export const CAPTURE_RULE =
  "Do not run `capture:v12` yourself: it takes minutes. When the port adds or changes a fixture that a conformance capture reads, or a spec reports a stale capture, write a line `CAPTURE: <type>` before your PORT line.";

/** How long one capture may take. */
export const CAPTURE_TIMEOUT_MS = 15 * 60_000;
/** How many of the last lines of a failed capture's output block the port. */
export const CAPTURE_TAIL_LINES = 40;

const TYPE = /^[A-Za-z][A-Za-z0-9-]*$/;
const CAPTURE_LINES = /^[\s`*_>-]*CAPTURE:[ \t]*([^\n]*)$/gm;

/** The `CAPTURE: <type>` lines of the Porter's final text: the valid types once each, in order, and the words that were not a type. */
export function parseCaptures(text: string): { types: string[]; bad: string[] } {
  const types: string[] = [];
  const bad: string[] = [];
  for (const m of text.matchAll(CAPTURE_LINES)) {
    const word = m[1]!.trim().replace(/[`*_.]+$/, "").replace(/^[`*_]+/, "");
    if (TYPE.test(word)) {
      if (!types.includes(word)) types.push(word);
    } else bad.push(word);
  }
  return { types, bad };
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
}

/** The last `count` lines of a command's output. */
export function lastLines(output: string, count = CAPTURE_TAIL_LINES): string {
  return output.replace(/\s+$/, "").split("\n").slice(-count).join("\n");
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
    .map((run) => `Rewrote the v12 capture of ${run.type} with \`pnpm --filter @mermaid-js/conformance capture:v12 ${run.type}\`, because the port adds or changes a fixture that this capture reads, or a spec reported it stale.`);
}

/** The kept captures with this run in place of an earlier run of the same type. */
export function withCapture(runs: readonly CaptureRun[], run: CaptureRun): CaptureRun[] {
  return [...runs.filter((r) => r.type !== run.type), run];
}
