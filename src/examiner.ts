// The Examiner's code checks, as pure functions: the network-off wrapper, the generated-files and type-error readers,
// the fixtures-outside-the-type counter, the timer-test finder and the lint targets. The crew runs the commands; this
// module only reads what they print. Product design: section 5 "What counts as evidence".
import { DIAGRAM_TYPES, canonicalType } from "./diagramTypes.js";
import { isInsideRow, rowOfPath, rowOfType } from "./fileMap.js";
import type { FileMapRow } from "./fileMap.js";
import { normalizePath } from "./paths.js";
import { diagramTypeOf } from "./queue.js";
import { SANDBOX_EXEC } from "./systemTools.js";
import { lines as splitLines, trimEndOf } from "./lineText.js";

/** One check's line for the ledger: what it was, how it came out and how long it took. */
export interface ExamCheck {
  /** The check's name, as the ledger line shows it. */
  check: string;
  result: "pass" | "blocked" | "not_run";
  /** Seconds, to one decimal. */
  seconds: number;
  /** One plain sentence about the result. */
  sentence: string;
  /** Extra facts for the ledger line, such as the count and the files. */
  data?: Record<string, unknown>;
}

/** The macOS sandbox profile that lets everything through except outbound network traffic. */
export const NETWORK_OFF_PROFILE = "(version 1)(allow default)(deny network-outbound (remote ip))";

/**
 * The command that runs a test with the network off. On macOS the program runs under `sandbox-exec`; on any other
 * system it is run as it is and `wrapped` is false, so the caller can say so once.
 */
export function networkOff(platform: string, command: string, args: readonly string[]): { command: string; args: string[]; wrapped: boolean } {
  if (platform !== "darwin") return { command, args: [...args], wrapped: false };
  return { command: SANDBOX_EXEC, args: ["-p", NETWORK_OFF_PROFILE, command, ...args], wrapped: true };
}

/** The sentence written once to the log when tests cannot be run with the network off. */
export const NETWORK_NOT_CUT = "This system is not a Mac, so the tests run with the network on.";

// ---- generated files ----

/** The steps a generated-files check names: every piece of text in backticks, spaces collapsed, without repeats. */
export function generatedSteps(output: string): string[] {
  const steps: string[] = [];
  for (const match of output.matchAll(/`([^`\n]+)`/g)) {
    const step = (match[1] ?? "").trim().replaceAll(/\s+/g, " ");
    if (step !== "" && !steps.includes(step)) steps.push(step);
  }
  return steps;
}

/** The steps the port names that the pin did not name. A step that is stale at the pin already is not the port's fault. */
export function newGeneratedSteps(pinOutput: string, portOutput: string): string[] {
  const atPin = new Set(generatedSteps(pinOutput));
  return generatedSteps(portOutput).filter((step) => !atPin.has(step));
}

/** How long one regeneration step may take. */
export const REGENERATE_TIMEOUT_MS = 600_000;

/**
 * The command that runs a generated-files step from code: `pnpm gen:config` and `pnpm run gen:config` both run as
 * `pnpm run gen:config`. Null for a step that is not one pnpm script, which the program does not run by itself.
 */
export function regenerationCommand(step: string): { command: "pnpm"; args: string[] } | null {
  const words = step.trim().split(/\s+/);
  if (words[0] !== "pnpm") return null;
  const rest = words[1] === "run" ? words.slice(2) : words.slice(1);
  if (rest.length !== 1 || !/^[\w:.-]+$/.test(rest[0]!) || rest[0]!.startsWith("-")) return null;
  return { command: "pnpm", args: ["run", rest[0]!] };
}

// ---- types ----

/** How long the type check of one package may take, at the port and at the pin. */
export const PACKAGE_TYPECHECK_TIMEOUT_MS = 600_000;

/** The packages a change touches: each `packages/<name>/` a changed file is in, in the order first named. */
export function changedPackages(files: readonly string[]): string[] {
  const names: string[] = [];
  for (const file of files) {
    const match = /^packages\/([^/]+)\/./.exec(normalizePath(file));
    if (match && !names.includes(match[1]!)) names.push(match[1]!);
  }
  return names;
}

/** The arguments of `tsc` for one package's type check. */
export function packageTscArgs(name: string): string[] {
  return ["--noEmit", "-p", `packages/${name}/tsconfig.json`];
}

const ANSI = /\u001B\[[0-9;]*[A-Za-z]/g;

/** An error line with its place taken out, so that a line that only moved is the same line. */
function normalizeErrorLine(line: string): string {
  return line
    .replaceAll(ANSI, "")
    .replaceAll(/\(\d+,\d+\)/g, "")
    .replaceAll(/(\.[cm]?[jt]sx?):\d+(?::\d+)?/g, "$1")
    .trim()
    .replaceAll(/\s+/g, " ");
}

/** The error lines of a type check's output, in order and without their line numbers. Summary lines are left out. */
export function errorLines(output: string): string[] {
  const lines: string[] = [];
  for (const raw of splitLines(output)) {
    const line = normalizeErrorLine(raw);
    if (line === "" || !/\berror\b/i.test(line)) continue;
    if (/^(?:found\s+)?\d+\s+errors?\b/i.test(line)) continue;
    lines.push(line);
  }
  return lines;
}

/** The error lines the port has more of than the pin: a line counts once for each time it appears beyond the pin's count. */
export function newErrorLines(pinOutput: string, portOutput: string): string[] {
  const left = new Map<string, number>();
  for (const line of errorLines(pinOutput)) left.set(line, (left.get(line) ?? 0) + 1);
  const fresh: string[] = [];
  for (const line of errorLines(portOutput)) {
    const have = left.get(line) ?? 0;
    if (have > 0) left.set(line, have - 1);
    else fresh.push(line);
  }
  return fresh;
}

// ---- lint ----

/** The changed files that lint looks at: TypeScript files. */
export function lintTargets(files: readonly string[]): string[] {
  return [...new Set(files.map(normalizePath).filter((file) => /\.ts$/.test(file)))];
}

/** The number of errors in ESLint's summary line, or null when the output has none. */
export function lintErrorCount(output: string): number | null {
  const match = /\((\d+)\s+errors?\b/.exec(output.replaceAll(ANSI, ""));
  return match ? Number(match[1]) : null;
}

// ---- test runs ----

/** The arguments that make vitest write its JSON report to `file`. */
export function jsonReporterArgs(file: string): string[] {
  return ["--reporter=json", `--outputFile=${file}`];
}

/**
 * What a test run showed: `fail` and `pass` only when tests ran; `not_run` carries the sentence that says why not.
 * `error`: the run ended with a non-zero exit code and no failed test (an unhandled error, a file that did not load).
 * It carries the first error line and counts as not run, never as a pass.
 */
export type TestOutcome = { result: "pass" | "fail" } | { result: "not_run" | "error"; sentence: string };

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** The line vitest's JSON reporter prints about its own file, which says nothing about the tests. */
const REPORTER_LINE = /^JSON report written to /i;

/** The sentence when vitest printed nothing but its reporter's own line. */
export const VITEST_RAN_NO_TEST = "vitest ran no test";

/** The lines of a text that say something, trimmed, the JSON reporter's own line left out. */
function saidLines(text: string): string[] {
  return splitLines(text.replaceAll(ANSI, ""))
    .map((l) => l.trim())
    .filter((l) => l !== "" && !REPORTER_LINE.test(l));
}

/** The first line of a text that names an error, else its first line that says something. Empty when there is none. */
function firstErrorLine(text: string): string {
  const lines = saidLines(text);
  return lines.find((l) => /error|cannot|failed/i.test(l)) ?? lines[0] ?? "";
}

/** The first error line of a vitest JSON report: a suite's message, else a test's failure message. */
function reportError(report: { testResults?: unknown }): string {
  const results = Array.isArray(report.testResults) ? (report.testResults as { message?: unknown; assertionResults?: unknown }[]) : [];
  for (const result of results) {
    if (typeof result?.message === "string" && result.message.trim() !== "") return firstErrorLine(result.message);
  }
  for (const result of results) {
    const assertions = Array.isArray(result?.assertionResults) ? (result.assertionResults as { failureMessages?: unknown }[]) : [];
    for (const a of assertions) {
      const messages = Array.isArray(a?.failureMessages) ? a.failureMessages.filter((m): m is string => typeof m === "string" && m.trim() !== "") : [];
      if (messages.length > 0) return firstErrorLine(messages[0]!);
    }
  }
  return "";
}

function notRun(why: string): TestOutcome {
  return { result: "not_run", sentence: /[.!?]$/.test(why) ? why : `${why}.` };
}

function errorOutcome(sentence: string): TestOutcome {
  return { result: "error", sentence: /[.!?]$/.test(sentence) ? sentence : `${sentence}.` };
}

/**
 * Reads vitest's JSON report (`json`, null when none was written), what the run printed and its exit code (null when
 * not known). `fail`: at least one test ran and one failed. `pass`: at least one test ran, none failed, every file
 * loaded and the run exited 0. Other skipped cases do not matter, but each of the proof's own cases (`cases`, each a
 * title in a spec file) must be in the report as passed or failed: one that was skipped, pending or missing (laid inside
 * an existing `describe.skip`) makes a pass or a fail `not_run` with the sentence that names it. vitest's JSON reporter says success with unhandled errors, so a non-zero exit with no failed test
 * is `error` with the first error line. `not_run`: no test ran, or no report was written.
 */
export function testOutcome(json: string | null, printed: string, exitCode: number | null = null, cases: readonly ProofCaseTitle[] = []): TestOutcome {
  const outcome = runOutcome(json, printed, exitCode);
  if (outcome.result === "not_run" || outcome.result === "error" || cases.length === 0) return outcome;
  // The proof's outcome is read from its own cases: one that was skipped, pending or missing did not run.
  const missing = casesNotRun(JSON.parse(json!) as Record<string, unknown>, cases);
  return missing === undefined ? outcome : notRun(caseNotRunSentence(missing.title));
}

/** One case the proof added: the spec file it is in, relative to the tree, and its title. */
export interface ProofCaseTitle {
  file: string;
  title: string;
}

/** The sentence when one of the proof's own cases did not run. */
export function caseNotRunSentence(title: string): string {
  return `The proof's case '${title}' did not run (inside a skipped block).`;
}

/** Whether a report's file path is the spec file (relative to the tree the run was in). */
function isFile(reported: string, file: string): boolean {
  const [name, want] = [normalizePath(reported), normalizePath(file)];
  return name === want || name.endsWith(`/${want}`);
}

/** The first of the proof's cases that the report does not show as passed or failed in its file, if any. */
function casesNotRun(report: Record<string, unknown>, cases: readonly ProofCaseTitle[]): ProofCaseTitle | undefined {
  const results = entriesOf(report.testResults);
  return cases.find(({ file, title }) =>
    !results
      .filter((result) => typeof result.name === "string" && isFile(result.name, file))
      .some((result) => entriesOf(result.assertionResults).some((a) => a.title === title && (a.status === "passed" || a.status === "failed"))),
  );
}

/** What the run as a whole showed, before the proof's own cases are looked at. */
function runOutcome(json: string | null, printed: string, exitCode: number | null): TestOutcome {
  let report: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = json ? JSON.parse(json) : null;
    report = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    report = null;
  }
  if (report === null) {
    const line = firstErrorLine(printed);
    return notRun(line === "" ? "The tests wrote no report, so none ran" : `The tests did not run: ${line}`);
  }
  const passed = count(report.numPassedTests);
  const failed = count(report.numFailedTests);
  const skipped = count(report.numPendingTests) + count(report.numTodoTests);
  const ran = passed + failed;
  if (failed > 0) return { result: "fail" };
  const error = reportError(report);
  const exitedBadly = exitCode !== null && exitCode !== 0;
  if (ran === 0) {
    const said = error !== "" ? `The tests did not run: ${error}` : skipped > 0 ? "Every test was skipped, so none ran" : "No test ran";
    return exitedBadly ? errorOutcome(error !== "" ? said : withLine(said, printed, exitCode)) : notRun(said);
  }
  if (!exitedBadly && count(report.numFailedTestSuites) === 0 && error === "") return { result: "pass" };
  // Tests ran and none failed, yet the run did not end well: a file that did not load, or an error outside every test.
  const line = error !== "" ? error : firstErrorLine(printed);
  if (line !== "") return errorOutcome(`The tests passed, but the run ended with an error: ${line}`);
  return errorOutcome(exitedBadly ? `The tests passed, but the run ended with exit code ${exitCode}` : "A test file did not load, so the run does not count as passing");
}

/**
 * The sentence, with the first error line the run printed, else its exit code. A run that printed only the JSON
 * reporter's own line ran no test, and says so.
 */
function withLine(sentence: string, printed: string, exitCode: number | null): string {
  const line = firstErrorLine(printed);
  if (line !== "") return `The tests did not run: ${line}`;
  if (splitLines(printed).some((l) => REPORTER_LINE.test(l.trim()))) return `The tests did not run: ${VITEST_RAN_NO_TEST}`;
  return `${sentence}, and the run ended with exit code ${exitCode}`;
}

// ---- package tests ----

/** How long one run of the package tests may take, at the port and at the pin. */
export const PACKAGE_TESTS_TIMEOUT_MS = 600_000;
/** The most failed tests a package-tests block names. */
export const FAILED_TESTS_NAMED = 10;
/** How many lines of each failed test's error the Porter is shown. */
export const ERROR_LINES_KEPT = 6;

/**
 * The folders and files whose tests the package-tests check runs: each changed `packages/<name>` (the conformance package
 * only in the part that changed, see `conformanceParts`), then, for the item's type, its conformance folders from the
 * file map (`packages/conformance/src/<folder>`), in that order. An entry is dropped when it repeats an earlier one or
 * when another entry is a prefix of it as a plain string, because vitest takes each argument as a substring filter.
 * `specExists` says whether a spec file is in the tree; it is how this stays pure.
 */
export function packageTestFolders(
  files: readonly string[],
  diagramType: string,
  rows: readonly FileMapRow[] = [],
  specExists: (path: string) => boolean = () => false,
): string[] {
  const entries: string[] = [];
  for (const name of changedPackages(files)) {
    if (name === CONFORMANCE_PACKAGE) entries.push(...conformanceParts(files, specExists));
    else entries.push(`packages/${name}`);
  }
  const row = rowOfType(rows, diagramType);
  for (const name of row?.conformance ?? []) entries.push(`${CONFORMANCE_SRC}/${name}`);
  const unique = entries.filter((entry, i) => entries.indexOf(entry) === i);
  return unique.filter((entry) => !unique.some((other) => other !== entry && entry.startsWith(other)));
}

const CONFORMANCE_PACKAGE = "conformance";
const CONFORMANCE_SRC = "packages/conformance/src";

/**
 * The part of the conformance package a change reads, never all of it: a changed file in `src/<dir>/` gives that folder,
 * a changed `src/<name>.spec.ts` gives itself, and a changed `src/<name>.ts` gives `src/<name>.spec.ts` when it exists.
 * Any other file (divergences, allowlists, captured, fixtures, package.json) and the shared snapshot folder give nothing.
 */
export function conformanceParts(files: readonly string[], specExists: (path: string) => boolean): string[] {
  const parts: string[] = [];
  for (const file of files) {
    const path = normalizePath(file);
    if (!path.startsWith(`${CONFORMANCE_SRC}/`)) continue;
    const rest = path.slice(CONFORMANCE_SRC.length + 1).split("/");
    if (rest.length > 1) {
      if (rest[0] !== "__snapshots__") parts.push(`${CONFORMANCE_SRC}/${rest[0]}`);
    } else if (rest[0]!.endsWith(".spec.ts")) parts.push(path);
    else if (rest[0]!.endsWith(".ts")) {
      const spec = `${path.slice(0, -3)}.spec.ts`;
      if (specExists(spec)) parts.push(spec);
    }
  }
  return parts;
}

/** The spec files `conformanceParts` would ask about: the one beside each changed `packages/conformance/src/<name>.ts`. */
export function conformanceSpecCandidates(files: readonly string[]): string[] {
  const asked: string[] = [];
  conformanceParts(files, (spec) => {
    asked.push(spec);
    return false;
  });
  return asked;
}

/** Whether a package-tests entry is one spec file, not a folder. */
export function isSpecFileEntry(entry: string): boolean {
  return entry.endsWith(".spec.ts");
}

/** One test that failed: its file, relative to the tree, its title and the first lines of its error. */
export interface FailedTest {
  file: string;
  title: string;
  error: string;
}

/** What one run of the package tests showed: the tests that failed, or the sentence why no test ran. */
export type PackageRun = { ran: true; failed: FailedTest[] } | { ran: false; sentence: string };

/** The title a file that did not load carries, as a failed test. */
export const FILE_NOT_LOADED = "the file did not load";
/** The title of a failed test the report counted but did not name. */
export const UNNAMED_FAILURE = "a test the report did not name";
/** The title of an error outside every test, when no test failed. */
export const RUN_ERROR = "an error outside every test";

function firstLines(text: string): string {
  return splitLines(text.replaceAll(ANSI, ""))
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "")
    .slice(0, ERROR_LINES_KEPT)
    .join("\n");
}

/** A report's file path relative to the tree it ran in. */
function relativeTo(root: string, path: string): string {
  const clean = normalizePath(path);
  const base = trimEndOf(normalizePath(root), "/");
  return base !== "" && clean.startsWith(`${base}/`) ? clean.slice(base.length + 1) : clean;
}

/** A text field of a report entry, trimmed; empty when it is not text. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The entries of a report's list field that are objects. */
function entriesOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null) : [];
}

/** One failed test of a report: its full name, else its title, and the first lines of its first failure message. */
function failedTest(file: string, a: Record<string, unknown>): FailedTest {
  const title = textOf(a.fullName) || textOf(a.title);
  const first = Array.isArray(a.failureMessages) ? a.failureMessages.find((m): m is string => typeof m === "string") : undefined;
  return { file, title, error: firstLines(first ?? "") };
}

/** The failed tests of one file of a report, or the file itself when it did not load. */
function failedInFile(result: Record<string, unknown>, root: string): FailedTest[] {
  const file = typeof result.name === "string" ? relativeTo(root, result.name) : "";
  const own = entriesOf(result.assertionResults).filter((a) => a.status === "failed").map((a) => failedTest(file, a));
  if (own.length > 0) return own;
  const message = textOf(result.message);
  return result.status === "failed" && message !== "" ? [{ file, title: FILE_NOT_LOADED, error: firstLines(result.message as string) }] : [];
}

/** The failed tests a vitest JSON report names, each file's own failed tests first. */
function failedIn(report: Record<string, unknown>, root: string): FailedTest[] {
  const failed = entriesOf(report.testResults).flatMap((result) => failedInFile(result, root));
  const named = failed.filter((f) => f.title !== FILE_NOT_LOADED).length;
  for (let i = named; i < count(report.numFailedTests); i += 1) failed.push({ file: "", title: UNNAMED_FAILURE, error: "" });
  return failed;
}

/**
 * Reads one run of the package tests from vitest's JSON report (null when none was written), what the run printed and
 * its exit code. File paths are made relative to `root`, the tree the run was in, so the pin's and the port's compare.
 * No report, or a report in which no test ran and none failed, is a run that did not run, with the sentence why. A run
 * that ended badly with no failed test counts one failure, the error outside every test.
 */
export function readPackageRun(json: string | null, printed: string, exitCode: number | null, root: string): PackageRun {
  const outcome = testOutcome(json, printed, exitCode);
  let report: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = json ? JSON.parse(json) : null;
    report = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    report = null;
  }
  const failed = report === null ? [] : failedIn(report, root);
  if (failed.length > 0) return { ran: true, failed };
  if (outcome.result === "pass") return { ran: true, failed: [] };
  const said = "sentence" in outcome ? outcome.sentence : "";
  const ran = report !== null && count(report.numPassedTests) > 0;
  if (!ran) return { ran: false, sentence: said === "" ? "No test ran." : said };
  return { ran: true, failed: [{ file: "", title: RUN_ERROR, error: said }] };
}

/** A failed test's name as a block names it: `file > title`, or the title alone. */
export function failedTestName(test: Pick<FailedTest, "file" | "title">): string {
  return test.file === "" ? test.title : `${test.file} > ${test.title}`;
}

/** The port's failed tests that the pin did not have: a test counts once for each time it fails beyond the pin's count. */
export function newFailures(pin: readonly FailedTest[], port: readonly FailedTest[]): FailedTest[] {
  const left = new Map<string, number>();
  for (const test of pin) left.set(failedTestName(test), (left.get(failedTestName(test)) ?? 0) + 1);
  const fresh: FailedTest[] = [];
  for (const test of port) {
    const have = left.get(failedTestName(test)) ?? 0;
    if (have > 0) left.set(failedTestName(test), have - 1);
    else fresh.push(test);
  }
  return fresh;
}

/** The sentence of a package-tests block: how many failed that the pin did not have, and at most ten of them by name. */
export function failuresSentence(where: string, fresh: readonly FailedTest[]): string {
  const named = fresh.slice(0, FAILED_TESTS_NAMED).map(failedTestName);
  const more = fresh.length > FAILED_TESTS_NAMED ? `; and ${fresh.length - FAILED_TESTS_NAMED} more` : "";
  const tests = fresh.length === 1 ? "1 failed test" : `${fresh.length} failed tests`;
  return `The package tests of ${where} found ${tests} the pin did not have: ${named.join("; ")}${more}.`;
}

/** What the Porter is shown of the new failures: each named test, at most ten, with the first lines of its error. */
export function failuresOutput(fresh: readonly FailedTest[]): string {
  return fresh
    .slice(0, FAILED_TESTS_NAMED)
    .map((test) => (test.error === "" ? failedTestName(test) : `${failedTestName(test)}\n${test.error}`))
    .join("\n\n");
}

// ---- timer tests ----

const TIMER_WORDS = /\b(?:useFakeTimers|setTimeout|setInterval)\b|\bDate\.now\b/;

/** Whether a spec's text uses timers or the clock, which is when one run proves little. */
export function usesTimers(text: string): boolean {
  return TIMER_WORDS.test(text);
}

/** How many times a spec that uses timers is run. */
export const TIMER_RUNS = 3;

// ---- fixtures outside the type ----

export { DIAGRAM_TYPES, canonicalType };

function isFixtureSegment(segment: string): boolean {
  return segment === "captured" || segment === "__snapshots__" || segment === "fixtures" || /goldens?/i.test(segment);
}

/** The folder name after `packages/conformance/src/`, when the file is inside one. */
function conformanceType(segments: readonly string[]): string | null {
  if (segments.length < 5) return null;
  return segments[0] === "packages" && segments[1] === "conformance" && segments[2] === "src" ? (segments[3] ?? null) : null;
}

/**
 * The name after `packages/conformance/src/__snapshots__/`, which is the shared folder of the conformance specs'
 * snapshots, or null when the file is not in it. Such a snapshot is named for its spec: `class-layout.spec.ts.snap`.
 */
function sharedSnapshotName(segments: readonly string[]): string | null {
  if (segments.length < 5) return null;
  return segments[0] === "packages" && segments[1] === "conformance" && segments[2] === "src" && segments[3] === "__snapshots__" ? (segments[4] ?? null) : null;
}

/** Whether a shared snapshot's name starts with the folder name followed by `-` or `.`. */
function snapshotOfFolder(name: string, folder: string): boolean {
  return folder !== "" && (name.startsWith(`${folder}-`) || name.startsWith(`${folder}.`));
}

/** Whether the file is inside `e2e/diagrams/<folder>/`, where the diagram fixtures of v13 are. */
function isDiagramFixtureFolder(segments: readonly string[]): boolean {
  return segments.length >= 4 && segments[0] === "e2e" && segments[1] === "diagrams";
}

/** Whether the path is one a fixture lives under. */
export function isFixturePath(path: string): boolean {
  const segments = normalizePath(path).split("/");
  return conformanceType(segments) !== null || isDiagramFixtureFolder(segments) || segments.some(isFixtureSegment);
}

/** The diagram type a path names, or null. A folder named for a type, the folder after `diagrams/`, or the first word of the file name. */
export function typeNamedBy(path: string): string | null {
  const clean = normalizePath(path);
  const segments = clean.split("/");
  const snapshot = sharedSnapshotName(segments);
  if (snapshot !== null) {
    const named = canonicalType(snapshot.split(/[-.]/)[0] ?? "");
    return DIAGRAM_TYPES.has(named) ? named : null;
  }
  const conformance = conformanceType(segments);
  if (conformance !== null) return canonicalType(conformance);
  const viaDiagrams = diagramTypeOf([clean]);
  if (viaDiagrams !== "unknown") return canonicalType(viaDiagrams);
  for (const folder of segments.slice(0, -1)) {
    const type = canonicalType(folder);
    if (DIAGRAM_TYPES.has(type)) return type;
  }
  const first = canonicalType((segments.at(-1) ?? "").split(/[-_.]/)[0] ?? "");
  return DIAGRAM_TYPES.has(first) ? first : null;
}

/**
 * The changed files under fixture-like paths (`captured/`, `__snapshots__/`, `goldens`, `fixtures/`,
 * `packages/conformance/src/<type>/`) whose path names a diagram type other than the item's. When the item's type is
 * not known, every such file that names a type counts, so that a person decides.
 *
 * With the rows of Mermaid's file map, an item whose type has a row owns every fixture under that row's package,
 * conformance folders and fixture folders, and a fixture under another row's folders is outside. An item whose type
 * has no row keeps the check by the name a path carries.
 */
export function fixturesOutsideType(files: readonly string[], diagramType: string, rows: readonly FileMapRow[] = []): string[] {
  const own = canonicalType(diagramType);
  const row = rowOfType(rows, diagramType);
  const outside: string[] = [];
  for (const file of files) {
    if (!isFixturePath(file)) continue;
    const snapshot = sharedSnapshotName(normalizePath(file).split("/"));
    if (snapshot !== null) {
      // A snapshot in the shared folder is inside the type when it is named for one of the type's conformance folders.
      const folders = row ? row.conformance : [];
      const inside = row ? folders.some((name) => snapshotOfFolder(snapshot, name)) : typeNamedBy(file) === own;
      if (!inside) outside.push(normalizePath(file));
      continue;
    }
    if (row) {
      if (isInsideRow(row, file)) continue;
      const other = rowOfPath(rows, file);
      if (other) {
        outside.push(normalizePath(file));
        continue;
      }
      const via = typeNamedBy(file);
      if (via === null || via === own || via === canonicalType(row.v12) || row.conformance.some((name) => canonicalType(name) === via)) continue;
      outside.push(normalizePath(file));
      continue;
    }
    const named = typeNamedBy(file);
    if (named === null || named === own) continue;
    outside.push(normalizePath(file));
  }
  return [...new Set(outside)];
}
