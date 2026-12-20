// The real crew: the legs' `Crew` interface wired to git, gh, SonarQube, Tirion and the project's test command.
// Every side effect goes through one injected function per kind (tools, shell, Tirion spawn, SonarQube client),
// so tests replace them. Product design: section 5, the roles table and "What counts as evidence".
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { proofMarkersAdded, proofMarkersSentence, valuesKept, valuesVerdict, weakened } from "./evidence.js";
import { addedCases, caseTitles, layCases } from "./proofCases.js";
import type { ProofCase } from "./proofCases.js";
import type { SpecFile } from "./evidence.js";
import {
  NETWORK_NOT_CUT,
  PACKAGE_TESTS_TIMEOUT_MS,
  PACKAGE_TYPECHECK_TIMEOUT_MS,
  REGENERATE_TIMEOUT_MS,
  TIMER_RUNS,
  changedPackages,
  failedTestName,
  failuresOutput,
  failuresSentence,
  fixturesOutsideType,
  jsonReporterArgs,
  lintErrorCount,
  lintTargets,
  networkOff,
  newErrorLines,
  newFailures,
  newGeneratedSteps,
  packageTestFolders,
  conformanceSpecCandidates,
  isSpecFileEntry,
  packageTscArgs,
  readPackageRun,
  regenerationCommand,
  testOutcome,
  usesTimers,
} from "./examiner.js";
import type { ExamCheck, FailedTest, PackageRun, ProofCaseTitle } from "./examiner.js";
import { foreignPushSentence, gitOps, isOurCommit, withoutHooks, withoutHooksFor } from "./gitOps.js";
import type { ToolRunner } from "./gitOps.js";
import { TEST_TIMED_OUT, TEST_TIMEOUT_MS, portBranch } from "./legs.js";
import { NOT_JUDGED } from "./legs.js";
import type { BaseReading, BaseResult, Crew, GateReading, Item, PortSaid, PortTree, TirionCall, TrialMerge, Verdict } from "./legs.js";
import { gateForbidden, isCheckTooling, proofPathsOk, scriptsChanged, suppressionsPruned, toolingForbidden, toolingSentence } from "./paths.js";
import type { SonarClient } from "./sonar.js";
import { NightEnded, NightStopped, ParkItem, ReviewerStopped, TirionStopped } from "./failures.js";
import { cleanOutgoing } from "./textLint.js";
import { scrubLocal } from "./localPaths.js";
import type { LocalRoots } from "./localPaths.js";
import { adoptionKey } from "./journal.js";
import { portSessionIds } from "./sessions.js";
import type { JournalStore } from "./journal.js";
import type { Adoption } from "./orphans.js";
import { cleanTirionStorage, runTirion, shellRules, stoppedByOwnCheck } from "./tirion.js";
import type { TirionSpawn } from "./tirion.js";
import {
  DECISIONS_DIR,
  DIVERGENCES,
  addedEntries,
  checkDecisionFile,
  decidedSentence,
  chooseDecisionId,
  DECISIONS_TABLE,
  decisionIdsIn,
  decisionIdsInTable,
  decisionLine,
  decisionPath,
  onlyReplacedBy,
  ownerAnswerText,
  readGiven,
  strayDecisionFiles,
  strayDecisionSentence,
  writeGiven,
} from "./decisions.js";
import type { GivenDecision } from "./decisions.js";
import { NO_REVIEW_ANSWER, REVIEW_DIFF_LIMIT, REVIEW_MODEL, REVIEW_TOOLS, parseReview, realDecision, reviewPrompt } from "./reviewer.js";
import type { FileMapRow } from "./fileMap.js";
import { CAPTURE_RULE, CAPTURE_TIMEOUT_MS, captureBody, captureCommand, captureSentence, lastLines, parseCaptures, withCapture } from "./capture.js";
import type { CaptureRun } from "./capture.js";
import { afterLead, DECORATION, isWordChar, lines, trimEndOf, trimStartOf } from "./lineText.js";
import { TEST } from "./systemTools.js";

/**
 * Runs a program in a folder and reports its exit code and standard output, and its error output when it has some.
 * A program that cannot start gives code 127. `timeoutMs` stops a program that runs too long.
 */
export type Shell = (command: string, args: string[], cwd: string, opts?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr?: string; timedOut?: boolean }>;

export interface CrewConfig {
  /** The copy, written owner/name. */
  copy: string;
  upstream: string;
  project: string;
  issue: number;
  /** Seven characters of the pin commit. */
  pin: string;
  /** The copy's default branch, read from GitHub at the start of the night. Every ref, merge, decision-id read and SonarQube read uses it. */
  baseBranch: string;
  /** A clone of the copy. */
  workDir: string;
  /** Where the fresh worktrees go. */
  worktrees: string;
  /** Where the prompt files are written. */
  prompts: string;
  /** The folders of this machine; a commit message, a pull request title or body or an issue text that goes out has them written as words. */
  localRoots: LocalRoots;
  /** The night's run folder, where the Examiner keeps what it read at the pin. Default: the worktrees folder. */
  runDir?: string;
  /** The remote git pushes to, fetches from and reads: a name or a URL. Default "origin". */
  remote?: string;
  /** The state store's file of decision ids this program gave ports. Default: `decisions.json` in the worktrees folder. */
  decisionsFile?: string;
  /** The test command and its fixed arguments. The spec files are added at the end. */
  testCommand: string[];
  /** The rows of Mermaid's file map, read at the start of the night. Without them the fixtures check goes by the name a path carries. */
  fileMap?: readonly FileMapRow[];
  model: string;
  timeoutSec: number;
  /** The moment, in milliseconds since the epoch, when the night's end plus ten minutes stops a Tirion call that still runs. */
  stopTirionAtMs?: number;
}

export interface CrewDeps {
  tools: ToolRunner;
  shell: Shell;
  tirion: TirionSpawn;
  /** Where each Tirion call is journaled. Without it, nothing is written. */
  journal?: JournalStore;
  /** Results of Tirion calls that a killed worker left finished. A step takes its own and calls no Tirion. */
  adopted?: Map<string, Adoption>;
  now?: () => Date;
  sonar: SonarClient;
  writeFile(path: string, text: string): void;
  /** The file's text, or null when it is not there. */
  readFile(path: string): string | null;
  makeDir(dir: string): void;
  /** The operating system as `process.platform` names it. Default: this process's own. */
  platform?: string;
  /** One line for the run log. */
  log?: (line: string) => void;
  /** True when the item's port was merged, so the decision id it was given is on the base branch. Default: never. */
  merged?: (item: string) => boolean;
}

/** How long one package's type check may take, at the port and at the pin. */
export const TYPECHECK_TIMEOUT_MS = PACKAGE_TYPECHECK_TIMEOUT_MS;
/** How long the generated-files check and the linter may take. */
export const CHECK_TIMEOUT_MS = 300_000;
/** How long the Reviewer's `claude -p` may run. */
export const REVIEW_TIMEOUT_MS = 15 * 60_000;
/** How long the trial merge with the base branch may take, the proof run on it apart. */
export const TRIAL_TIMEOUT_MS = 10 * 60_000;
export const TSX = "./node_modules/.bin/tsx";
export const GENERATED_CHECK = "tools/workspace/check-generated-cli.ts";
/** The type checker, run once per changed package that has a `tsconfig.json`. */
export const TSC = "./node_modules/.bin/tsc";
export const ESLINT = "./node_modules/.bin/eslint";
/** The ESLint flag that lets a run pass when a suppressed violation no longer occurs (ESLint 9.24 and later). */
export const PASS_ON_UNPRUNED = "--pass-on-unpruned-suppressions";
/** The file ESLint keeps its bulk suppressions in. */
const SUPPRESSIONS = "eslint-suppressions.json";
/** The most of a check's output the Examiner keeps for the Porter, in characters. */
const KEPT_OUTPUT = 4000;

export const DEFAULT_TEST_COMMAND: readonly string[] = ["./node_modules/.bin/vitest", "run"];
/** The test runner the base copy must hold after its install, relative to the clone. */
export const TEST_RUNNER = "./node_modules/.bin/vitest";
/** How long one `pnpm install` may take. */
export const INSTALL_TIMEOUT_MS = 600_000;
/** The sentence a Reviewer run that ended well with no PASS, FIX or DECISION line carries. */
export const NO_REVIEWER_LINE = "it gave no PASS, FIX or DECISION line.";

/** What the Reviewer's output says when its usage limit was reached, and when the window resets if it said. Null when it did not say so. */
export function reviewerLimit(text: string): { resetAt: number | null } | null {
  if (!/usage limit|rate limit|rate-limit|limit reached|too many requests/i.test(text)) return null;
  const epoch = /limit reached\s*\|\s*(\d{9,13})/i.exec(text)?.[1];
  if (epoch === undefined) return { resetAt: null };
  const n = Number(epoch);
  return { resetAt: n < 1e12 ? n * 1000 : n };
}

/** The first line of a text that says something, trimmed. Empty when there is none. */
export function firstLineOf(text: string): string {
  return lines(text).map((l) => l.trim()).find((l) => l !== "") ?? "";
}

/** What the prompt of the attempt after a dropped session opens with, when a shell call that went to the background ended it. */
export function slowCommandNote(command: string): string {
  return `The last session ended while a shell command was still running in the background: ${command}. Do not run it again; the program runs the long checks.`;
}

/** The sentence an item is parked with when its test command exits 127. */
export const RUNNER_MISSING = "The test runner was not found in the worktree.";

/**
 * At start-up: installs the base copy clone's dependencies from its lockfile and checks that the test runner is
 * there. Either failing stops the night (`NightStopped`), before any item is touched.
 */
export async function prepareBaseCopy(tools: ToolRunner, workDir: string, exists: (path: string) => boolean): Promise<void> {
  try {
    await tools("pnpm", ["install", "--frozen-lockfile"], { cwd: workDir, timeoutMs: INSTALL_TIMEOUT_MS });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new NightStopped(`The dependencies of the base copy could not be installed, so the night cannot run. ${why}`);
  }
  if (!exists(join(workDir, TEST_RUNNER))) {
    throw new NightStopped(`The test runner ${TEST_RUNNER} was not found in the base copy, so the night cannot run.`);
  }
}
export const DEFAULT_MODEL = "claude-sonnet-5-5";

/** Mermaid's own migration skill. It is in every worktree at this path. */
export const MIGRATE_SKILL = ".agents/skills/migrate-pr-v13/SKILL.md";

/** What the Proof and Reproduce prompts say about running the spec. Tirion's own completion check would fight it otherwise. */
export const DO_NOT_RUN_PROOF =
  "Do not run the spec you write. It is meant to fail on this tree, and the program runs it for you on the untouched tree.";

/** What the Reproduce prompt opens with. */
export const REPRODUCE_TASK =
  "The contributor's test passes on this tree, so it does not show the bug. Write a spec that fails on this tree because of the bug this pull request fixes. Keep every string and number the contributor added in their tests. Do not change product code.";

/**
 * One reading of Mermaid's rules, for every role: the verdict, port, repair and review prompts all carry this text.
 * In the copy, every divergence from v12 rests on a recorded decision (a D-id or an ADR).
 */
export const MERMAID_RULES =
  "Mermaid's rules (AGENTS.md: 'v12 decides syntax', 'Escalate decisions', and the line on changes that differ from v12 on purpose; the skill's Step 2 table). What v12's runtime accepts, v13 accepts, with the same result. A port that makes v13 accept input v12's runtime rejects, reject input it accepts, or give accepted input a different result than v12's runtime gives (a different parse, model, schedule or warning), or that changes a v12 default, a public API or a runtime dependency, or contradicts a D-id, DESIGN or REQUIREMENTS, needs a maintainer's answer, even when v12's result is a bug: its verdict is NEEDS_DECISION. A port that leaves syntax, results and defaults as v12's runtime has them, such as a render or docs fix, needs no answer: VALID_TO_PORT. A maintainer's answer is a file `v13/docs/decisions/D<n>.md`; when one is named below for this pull request, it answers the question it names.";

/** What the Porter prompts say about the skill's porting steps. Only the port and repair prompts carry them. */
export const PORTING_STEPS = [
  `Mermaid's own skill is in ${MIGRATE_SKILL}.`,
  "Follow Mermaid's skill Steps 3 and 4 for the change itself; for Step 5, run only the spec files next to what you change and `./node_modules/.bin/eslint <files you changed>`; the program runs the package tests, the type check, the generated-files check and the v12 capture after you.",
  MERMAID_RULES,
  "When the port differs from v12 on a maintainer's answer, record a one-sentence entry in `packages/conformance/divergences/<type>.json` and a note in `v13/docs/migration/` that cite the decision, as the skill says.",
  "Do not run `pnpm regen` and do not run `pnpm` at all: the generated-files check is run for you. Call `./node_modules/.bin/<tool>` directly.",
  "Do not edit generated files by hand. After your edit the program runs the generated-files check and regenerates them itself.",
  CAPTURE_RULE,
];

/** What the Verdict prompt says about the skill's verdict table. */
const VERDICT_RULES = [
  `Follow Mermaid's own skill in ${MIGRATE_SKILL}: do its Steps 1 and 2 in this worktree, and pick the verdict from the verdict table in Step 2.`,
  MERMAID_RULES,
  "The REASON must say which case of these rules applies, with the D-id when there is one.",
  "Public API, a default in v12 and HTML labels are always NEEDS_DECISION.",
];

const VERDICTS: readonly string[] = ["ALREADY_FIXED", "VALID_TO_PORT", "NEEDS_DECISION", "OBSOLETE_IN_V13"];

/**
 * Reads `VERDICT: <name>` and `REASON: <text>` from Tirion's final text, with the decorations the other readers accept
 * (`**VERDICT:** X`, ``VERDICT: `X` ``, `- VERDICT: X`). Anything else is not a verdict: a null verdict, so the item is
 * not judged.
 */
export function parseVerdict(text: string): { verdict: Verdict | null; reason: string } {
  const verdict = labelled(text, "VERDICT", (value) => /^\w+/.exec(value)?.[0] ?? null) ?? undefined;
  const said = labelled(text, "REASON", (value) => value) ?? "";
  const reason = trimEndOf(said, DECORATION, true).trim();
  if (!verdict || !VERDICTS.includes(verdict)) return { verdict: null, reason: NOT_JUDGED };
  return { verdict: verdict as Verdict, reason };
}

/**
 * The first value of a `LABEL: value` line, read one line at a time: the label may carry decorations before its colon
 * (`**VERDICT:**`), and a value left empty on its line is looked for on the lines after it, past blank ones. `read` takes
 * the value from the text after the colon and its decorations, or says null so the next line is tried.
 */
function labelled(text: string, label: string, read: (value: string) => string | null): string | null {
  const all = lines(text);
  for (let i = 0; i < all.length; i += 1) {
    const after = afterLead(all[i]!, label);
    if (after === null) continue;
    const rest = trimStartOf(after, DECORATION);
    if (!rest.startsWith(":")) continue;
    let value = trimStartOf(rest.slice(1), DECORATION, true);
    for (let j = i + 1; value === "" && j < all.length; j += 1) value = trimStartOf(all[j]!, DECORATION, true);
    const found = value === "" ? null : read(value);
    if (found !== null) return found;
  }
  return null;
}

/** What the port and repair prompts end with: the one line the Porter finishes with. */
export const PORT_LINE_RULE =
  "Finish with one line: `PORT: DONE`, or `PORT: PROOF_WRONG <one sentence>` if the proof spec tests something other than the bug (for example syntax that v12 and v13 both reject), or `PORT: NEEDS_DECISION <one sentence>` if making the proof pass needs a v12 syntax or default change, public API, or loosening an existing test. A tool limit, a slow command or a failing command is never NEEDS_DECISION. Ask for a capture with a CAPTURE line; for anything else you cannot do, end with `PORT: STUCK <one sentence>`.";

/** The sentence a stopping PORT line carries when the Porter wrote none. */
const NO_PORT_REASON = "The Porter gave no reason.";

const PORT_WORDS = ["DONE", "PROOF_WRONG", "NEEDS_DECISION", "STUCK"] as const;

/** The word and the rest of one `PORT: <word> ...` line, or null when the line is not one. */
function portLine(line: string): [string, string] | null {
  const after = afterLead(line, "PORT:");
  if (after === null) return null;
  const rest = trimStartOf(after, " \t");
  const word = PORT_WORDS.find((w) => rest.startsWith(w) && !isWordChar(rest[w.length]));
  return word === undefined ? null : [word, rest.slice(word.length)];
}

/**
 * Reads the last `PORT: DONE`, `PORT: PROOF_WRONG <sentence>`, `PORT: NEEDS_DECISION <sentence>` or `PORT: STUCK <sentence>` line of the Porter's
 * final text, or null when there is none. Only that line counts: the words around it are never read.
 */
export function parsePortLine(text: string): PortSaid | null {
  let last: [string, string] | null = null;
  for (const line of lines(text)) last = portLine(line) ?? last;
  if (!last) return null;
  const sentence = trimEndOf(trimStartOf(last[1], ":\u2013\u2014-", true), DECORATION, true);
  if (last[0] === "PROOF_WRONG") return { kind: "proof_wrong", sentence: sentence === "" ? NO_PORT_REASON : sentence };
  if (last[0] === "NEEDS_DECISION") return { kind: "needs_decision", sentence: sentence === "" ? NO_PORT_REASON : sentence };
  if (last[0] === "STUCK") return { kind: "stuck", sentence: sentence === "" ? NO_PORT_REASON : sentence };
  return { kind: "done" };
}

/** The reviewer's answer: the last `PASS`, `FIX: <sentence>` or `DECISION: <sentence>` line. */
export { parseReview };

/** Text that goes out to GitHub: `@name` becomes `name`, `#1234` and `owner/repo#1234` become `PR 1234`. */
export { cleanOutgoing };

/** The description file for Tirion: the title, the body and the changed files, from `gh pr view --json title,body,files`. */
export function descriptionText(item: Pick<Item, "pr" | "title">, viewJson: string): string {
  let title = item.title;
  let body = "";
  let files: string[] = [];
  try {
    const view = JSON.parse(viewJson) as { title?: unknown; body?: unknown; files?: unknown };
    if (typeof view.title === "string" && view.title !== "") title = view.title;
    if (typeof view.body === "string") body = view.body.trim();
    if (Array.isArray(view.files)) {
      files = view.files.flatMap((file: unknown) => {
        const f = file as { path?: unknown; additions?: unknown; deletions?: unknown } | null;
        if (!f || typeof f.path !== "string") return [];
        const counts = typeof f.additions === "number" && typeof f.deletions === "number" ? ` (+${f.additions} -${f.deletions})` : "";
        return [`- ${f.path}${counts}`];
      });
    }
  } catch {
    // GitHub's answer was not JSON, so the title the queue holds stands and the body is left out.
  }
  return [`# Pull request ${item.pr}: ${title}`, "", body === "" ? "The pull request has no description." : body, "", "## Files changed", "", ...(files.length > 0 ? files : ["None listed."]), ""].join("\n");
}

/** What the blocking checks printed, each under its check's name, for the Porter. Empty when none printed anything. */
export function outputOf(problems: readonly { check: string; output?: string }[]): { output?: string } {
  const parts = problems.filter((p) => (p.output ?? "").trim() !== "").map((p) => `The ${p.check} check printed:\n${p.output!.trim()}`);
  return parts.length === 0 ? {} : { output: parts.join("\n\n") };
}

/**
 * The proof as the verdict leg's proof step wrote it: each file's bytes at the pin and their SHA-256, and the cases it
 * added to the file as it is at the pin, which a later round lays onto the file as it is on the base. Fixed once
 * written. `titles`: the titles of the tests the cases added, each of which a run must show as run. `carried`: whether this proof kept every value the contributor added, recorded next to it when it was
 * saved; the one-run box reads it. Missing in a proof saved before it was recorded.
 */
interface SavedProof {
  files: { path: string; text: string; hash?: string; cases?: ProofCase[]; titles?: string[] }[];
  carried?: boolean;
}

/** The sentence that parks a later round's port whose proof cannot be laid onto the spec as it is on the base branch. */
export function proofNotLaidSentence(path: string, baseBranch: string): string {
  return `The proof's cases in ${path} could not be laid onto ${path} as it is on ${baseBranch}, so the port was not started.`;
}

/** The sentence that parks an item whose Proof step added a modifier of its own twice. */
export function proofMarkersTwiceSentence(markers: readonly string[]): string {
  return `The Proof step added ${markers.join(", ")} to the contributor's test twice, so the proof was not kept.`;
}

/** The SHA-256 of a text's UTF-8 bytes, in hex. */
export function proofHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The sentence that blocks a port whose proof files differ from the saved bytes. */
export const PROOF_CHANGED = "The Porter changed the proof.";

/** One test run: its result, and for a `not_run` whose tests started, the sentence that says why none ran. */
type TestRun = { result: BaseResult; sentence?: string };

function isSpec(path: string): boolean {
  return /\.spec\.ts$/.test(path);
}

export function buildCrew(config: CrewConfig, deps: CrewDeps): Crew {
  const remote = config.remote ?? "origin";
  // Every git command of the crew runs without the copy's developer hooks, whichever call site makes it.
  const tools = withoutHooks(deps.tools);
  const shell = withoutHooksFor(deps.shell);
  const git = gitOps(tools, { repo: config.copy, remote, roots: config.localRoots });
  /** The port worktree, on the branch `port/<pr>`. Commits are made here. */
  const local = (text: string): string => scrubLocal(text, config.localRoots);
  const worktreeOf = (pr: number): string => join(config.worktrees, `pr-${pr}`);
  /** The verdict worktree, detached at the pin: the proof is written and run on the untouched pin here. */
  const verdictTreeOf = (pr: number): string => join(config.worktrees, `pr-${pr}-verdict`);
  /** The proof the verdict leg wrote, kept outside every worktree so a fresh port worktree can carry it. */
  const proofFileOf = (pr: number): string => join(config.worktrees, `pr-${pr}.proof.json`);
  /** The base branch's commit a later round's port was built on, kept beside the proof. Without it the port is built on the pin. */
  const baseFileOf = (pr: number): string => join(config.worktrees, `pr-${pr}.base`);
  const [testProgram = "vitest", ...testFixed] = config.testCommand;
  const pin = config.pin;

  async function hasWorktree(dir: string): Promise<boolean> {
    const listing = await tools("git", ["-C", config.workDir, "worktree", "list", "--porcelain"]);
    return listing.split("\n").some((line) => line === `worktree ${dir}`);
  }

  /** Makes the worktree when it is missing, detached at the pin. */
  async function addWorktree(dir: string): Promise<void> {
    if (await hasWorktree(dir)) return;
    deps.makeDir(config.worktrees);
    await tools("git", ["-C", config.workDir, "worktree", "add", "--detach", dir, pin]);
  }

  /** Drops everything an earlier attempt left in the worktree except installed dependencies. */
  async function scrub(dir: string): Promise<void> {
    await tools("git", ["-C", dir, "clean", "-fdx", "-e", "node_modules"]);
    await tools("git", ["-C", dir, "checkout", "--", "."]);
  }

  async function install(dir: string): Promise<void> {
    await tools("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], { cwd: dir, timeoutMs: INSTALL_TIMEOUT_MS });
  }

  function savedProof(pr: number): SavedProof {
    const text = deps.readFile(proofFileOf(pr));
    return text ? (JSON.parse(text) as SavedProof) : { files: [] };
  }

  function writeSavedProof(pr: number, proof: SavedProof): void {
    deps.makeDir(config.worktrees);
    deps.writeFile(proofFileOf(pr), `${JSON.stringify(proof)}\n`);
  }

  /** Records next to the saved proof whether it kept every value the contributor added. */
  function recordCarried(pr: number, carried: boolean): void {
    writeSavedProof(pr, { ...savedProof(pr), carried });
  }

  /** The base branch's ref on the copy, as fetched. */
  const baseRef = `refs/remotes/origin/${config.baseBranch}`;
  /** Fetches the base branch of the copy into its remote-tracking ref, together with any other refs named. */
  const fetchBase = (...more: string[]): Promise<string> => tools("git", ["-C", config.workDir, "fetch", remote, `+refs/heads/${config.baseBranch}:${baseRef}`, ...more]);

  /** What the port is compared with: the base branch's commit a later round was built on, else the pin. */
  function baseOf(pr: number): string {
    return deps.readFile(baseFileOf(pr))?.trim() || pin;
  }

  function layProof(pr: number, dir: string): void {
    for (const file of savedProof(pr).files) {
      deps.makeDir(dirname(join(dir, file.path)));
      deps.writeFile(join(dir, file.path), file.text);
    }
  }

  /** A fresh verdict worktree for a Tirion attempt: detached at the pin, scrubbed, dependencies installed. */
  async function freshVerdictTree(item: Item, withProof: boolean): Promise<string> {
    const dir = verdictTreeOf(item.pr);
    await addWorktree(dir);
    await tools("git", ["-C", dir, "checkout", "--force", "--detach", pin]);
    await scrub(dir);
    if (withProof) layProof(item.pr, dir);
    await install(dir);
    return dir;
  }

  /**
   * A fresh port worktree for a Tirion attempt. When the copy has `port/<pr>`, it is fetched and the worktree is put
   * at its head; otherwise at the pin. The branch is never put behind its remote head, and a remote commit that is
   * not ours parks the item. Then the worktree is scrubbed, the proof laid over it and the dependencies installed.
   *
   * `fromBase` (the first port of a later round): the files are the copy's current base branch instead. When the branch
   * is on the copy, the worktree stays on its head and the base branch is recorded as the second parent of the next
   * commit, so the port lands on `port/<pr>` as one new commit on top and is never force-pushed.
   */
  async function freshPortTree(item: Item, fromBase = false): Promise<string> {
    const dir = worktreeOf(item.pr);
    const branch = portBranch(item);
    const head = await git.lsRemoteBranch(branch);
    let target = pin;
    if (head !== null) {
      await git.fetchBranch(branch);
      // From the base, so that the base branch's own commits under a later round's port do not count as someone else's.
      const commits = await git.commitsBetween(baseOf(item.pr), head);
      if (commits.some((commit) => !isOurCommit(commit.message))) throw new ParkItem(foreignPushSentence(branch));
      target = head;
    }
    let baseSha: string | null = null;
    if (fromBase) {
      await fetchBase();
      baseSha = (await tools("git", ["-C", config.workDir, "rev-parse", baseRef])).trim();
      if (head === null) target = baseSha;
    }
    await addWorktree(dir);
    await tools("git", ["-C", dir, "checkout", "--force", "-B", branch, target]);
    await scrub(dir);
    if (baseSha !== null) {
      if (target !== baseSha) {
        await tools("git", ["-C", dir, "read-tree", "-u", "--reset", baseSha]);
        const mergeHead = (await tools("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"])).trim();
        deps.writeFile(mergeHead, `${baseSha}\n`);
      }
      deps.makeDir(config.worktrees);
      deps.writeFile(baseFileOf(item.pr), `${baseSha}\n`);
    }
    // The proof's cases go onto each spec as it is on the base, so tests another merged port added there stay.
    for (const file of await proofOnBase(item.pr, dir)) {
      if (file.text === null) throw new ParkItem(proofNotLaidSentence(file.path, config.baseBranch));
      deps.makeDir(dirname(join(dir, file.path)));
      deps.writeFile(join(dir, file.path), file.text);
    }
    await install(dir);
    return dir;
  }

  /**
   * Each proof file as the port must carry it, with its hash: on the pin, the saved bytes; on a later round's base, the
   * saved cases laid onto the file as it is on that base. `text` is null for a file whose cases cannot be laid there.
   */
  async function proofOnBase(pr: number, dir: string): Promise<{ path: string; text: string | null; hash: string | null }[]> {
    const base = baseOf(pr);
    const out: { path: string; text: string | null; hash: string | null }[] = [];
    for (const file of savedProof(pr).files) {
      if (base === pin) {
        out.push({ path: file.path, text: file.text, hash: file.hash ?? proofHash(file.text) });
        continue;
      }
      const atPin = await showAt(dir, pin, file.path);
      const laid = layCases(await showAt(dir, base, file.path), atPin, file.cases ?? addedCases(atPin, file.text), file.text);
      out.push({ path: file.path, text: laid, hash: laid === null ? null : proofHash(laid) });
    }
    return out;
  }

  /** The worktree as the last attempt left it; made fresh only when it is missing. */
  async function verdictTree(item: Item): Promise<string> {
    const dir = verdictTreeOf(item.pr);
    return (await hasWorktree(dir)) ? dir : freshVerdictTree(item, true);
  }

  async function portTree(item: Item): Promise<string> {
    const dir = worktreeOf(item.pr);
    return (await hasWorktree(dir)) ? dir : freshPortTree(item);
  }

  /** Files that differ from `base` (default the pin) in the worktree, new files included. */
  async function changedFiles(dir: string, base: string = pin): Promise<string[]> {
    const tracked = await tools("git", ["-C", dir, "diff", "--name-only", base]);
    const untracked = await tools("git", ["-C", dir, "ls-files", "--others", "--exclude-standard"]);
    const all = `${tracked}\n${untracked}`.split("\n").map((p) => p.trim()).filter((p) => p !== "");
    return [...new Set(all)];
  }

  /** What a proof run's result says on the port. */
  function proofSentence(result: "pass" | "fail" | "not_run" | "timed_out"): string {
    if (result === "pass") return "The proof passes on the port.";
    if (result === "fail") return "The proof still fails on the port.";
    if (result === "timed_out") return TEST_TIMED_OUT;
    return "The port has no spec file to run.";
  }

  const platform = deps.platform ?? process.platform;
  const clock = deps.now ?? (() => new Date());
  const runDir = config.runDir ?? config.worktrees;
  let saidNetworkOn = false;

  /** Seconds to one decimal since `startedAt`. */
  function secondsSince(startedAt: Date): number {
    return Math.round((clock().getTime() - startedAt.getTime()) / 100) / 10;
  }

  /**
   * Every test run is wrapped so the network is off. The test runner writes its JSON report beside the worktrees, and
   * the report and the exit code decide: `fail` needs a test that ran and failed, `pass` needs tests that ran with none
   * failed and an exit code of 0. Anything else (a file that did not load, an unhandled error, no test, all skipped) is
   * `not_run` with the sentence why.
   */
  /**
   * The proof's own cases in these spec files: each saved file's titles, or for a proof saved before they were kept, the
   * titles in its saved cases.
   */
  function proofCasesIn(pr: number, specs: readonly string[]): ProofCaseTitle[] {
    return savedProof(pr)
      .files.filter((file) => specs.includes(file.path))
      .flatMap((file) => (file.titles ?? caseTitles((file.cases ?? []).flatMap((c) => c.added))).map((title) => ({ file: file.path, title })));
  }

  /**
   * Runs the spec files. With `pr`, the run is a proof run: each case the item's saved proof added to these files must
   * have run (passed or failed), else the run is `not_run`.
   */
  async function runTests(dir: string, specs: string[], pr?: number): Promise<TestRun> {
    if (specs.length === 0) return { result: "not_run" };
    const report = join(config.worktrees, `${basename(dir)}.tests.json`);
    deps.makeDir(config.worktrees);
    // An empty file first, so a report an earlier run left is never read as this run's.
    deps.writeFile(report, "");
    const wrapped = networkOff(platform, testProgram, [...testFixed, ...specs, ...jsonReporterArgs(report)]);
    if (!wrapped.wrapped && !saidNetworkOn) {
      saidNetworkOn = true;
      deps.log?.(NETWORK_NOT_CUT);
    }
    const { code, timedOut, stdout, stderr } = await shell(wrapped.command, wrapped.args, dir, { timeoutMs: TEST_TIMEOUT_MS });
    // A run that hit its limit is its own result: it says nothing about the tests.
    if (timedOut) return { result: "timed_out" };
    // Program not found: the worktree is not set up, which is not a result about the item.
    if (code === 127) throw new ParkItem(RUNNER_MISSING);
    // The exit code is read too: vitest's JSON report says success with an unhandled error, and only the exit code shows it.
    const outcome = testOutcome(deps.readFile(report), `${stdout}\n${stderr ?? ""}`, code, pr === undefined ? [] : proofCasesIn(pr, specs));
    // An error ended the run with no failed test: that counts as not run, never as a pass.
    return outcome.result === "not_run" || outcome.result === "error" ? { result: "not_run", sentence: outcome.sentence } : { result: outcome.result };
  }

  /** By item: the command of the shell call that took the last port or repair session down, until the next attempt says so. */
  const slowCommands = new Map<string, string>();

  /**
   * One Tirion call. `proof`: the call writes a proof, so Tirion's own completion check stopping it because the spec
   * still fails is not a failure; `checkStopped` says it happened, and the caller decides from the files written.
   * `port`: the call is a Porter's. Its own check stopping it is not a failure when the final text ends with a PORT line
   * that stops the work (`PROOF_WRONG` or `NEEDS_DECISION`); with no such line it is the failure it looked like.
   */
  async function ask(mode: "ask" | "build", call: TirionCall, dir: string, prompt: string, purpose: "proof" | "port" | "other" = "other"): Promise<{ text: string; checkStopped: boolean }> {
    deps.makeDir(config.prompts);
    const promptFile = join(config.prompts, `${call.key.replace(/[^\w.-]+/g, "_")}.md`);
    // A port or repair whose last session ended with a shell call in the background starts by saying so.
    const slow = purpose === "port" ? slowCommands.get(call.item) : undefined;
    if (purpose === "port") slowCommands.delete(call.item);
    const opening = slow === undefined ? "" : `${slowCommandNote(slow)}\n\n`;
    deps.writeFile(promptFile, `${opening}${prompt}\n\n${shellRules(purpose === "other" ? "read" : "work")}\n`);
    const run = await runTirion(
      { mode, promptFile, model: config.model, timeoutSec: config.timeoutSec, sandbox: "off" },
      { spawn: deps.tirion, cwd: dir, ...(deps.journal ? { journal: { store: deps.journal, call, now: deps.now ?? (() => new Date()) } } : {}), ...(config.stopTirionAtMs === undefined ? {} : { stopAtMs: config.stopTirionAtMs }) },
    );
    // The night ended under the call: the leg is left where it is, resumable, and no attempt counts against the item.
    if (run.nightEnded) throw new NightEnded(`Tirion was still working on the ${call.step} step of ${call.item} at the end of the night, so it was stopped and the leg is left to resume next night.`, true);
    if (purpose === "proof" && run.classification === "failed" && stoppedByOwnCheck(run.stderr)) {
      return { text: run.result.finalText, checkStopped: true };
    }
    if (purpose === "port" && run.classification === "failed" && stoppedByOwnCheck(run.stderr)) {
      const said = parsePortLine(run.result.finalText);
      if (said !== null && said.kind !== "done") return { text: run.result.finalText, checkStopped: true };
    }
    if (purpose === "port" && run.classification === "provider_dropped" && run.slowCommand !== undefined) slowCommands.set(call.item, run.slowCommand);
    if (run.classification !== "ok") {
      throw new TirionStopped(
        run.classification,
        `Tirion did not finish the ${call.step} step of ${call.item} (${run.classification}). ${run.result.failure ?? ""}`.trim(),
        run.result.resetAt ?? null,
      );
    }
    return { text: run.result.finalText, checkStopped: false };
  }

  /**
   * One Tirion step. A result adopted after a kill is taken as it stands, in the worktree the dead call left; no
   * worktree is made fresh and no Tirion starts. Otherwise the worktree is made fresh and Tirion runs in it.
   */
  async function tirionStep(
    mode: "ask" | "build",
    call: TirionCall,
    existingDir: string,
    prepare: () => Promise<string>,
    prompt: string | ((dir: string) => Promise<string>),
    purpose: "proof" | "port" | "other" = "other",
  ): Promise<{ dir: string; text: string; checkStopped: boolean }> {
    const key = adoptionKey(call);
    const adopted = deps.adopted?.get(key);
    if (adopted) {
      deps.adopted!.delete(key);
      return { dir: existingDir, text: adopted.finalText, checkStopped: false };
    }
    const dir = await prepare();
    // A prompt that needs the pull request is built only now, so an adopted result fetches nothing.
    const text = typeof prompt === "string" ? prompt : await prompt(dir);
    return { dir, ...(await ask(mode, call, dir, text, purpose)) };
  }

  // ---- the owner's decision and the v12 captures ----

  const decisionsFile = config.decisionsFile ?? join(config.worktrees, "decisions.json");
  /** The v12 captures the program ran for the port, kept beside the proof until a fresh port starts. */
  const capturesFileOf = (pr: number): string => join(config.worktrees, `pr-${pr}.captures.json`);

  function givenDecisions(): GivenDecision[] {
    return readGiven(deps.readFile(decisionsFile));
  }

  /** The decision this program gave the pull request's port, or null when the owner answered none. */
  function givenFor(pr: number): GivenDecision | null {
    return givenDecisions().find((g) => g.pr === pr) ?? null;
  }

  /**
   * Gives the owner's answer its decision id. The ids taken are read from the port's base commit (the same base the
   * Reviewer's diff uses) and from the copy's base branch as last fetched, never from the port worktree, which holds the port's
   * own decision file after the first call. `chooseDecisionId` decides the id, and a kept id still takes the newest answer.
   * The state store is written only when the id or the answer changes; the ledger says which id the item had and why it moved.
   */
  async function giveDecision(item: Item): Promise<GivenDecision> {
    const answer = item.ownerAnswer!;
    const onBase = await tools("git", ["-C", config.workDir, "ls-tree", "--name-only", baseOf(item.pr), `${DECISIONS_DIR}/`]);
    let onMain = "";
    try {
      // The base branch as it is now: a decision merged since the last fetch takes its id.
      await fetchBase();
    } catch (error) {
      deps.log?.(`${item.pr}: the base branch ${config.baseBranch} could not be fetched before giving a decision id, so ${config.baseBranch} as last fetched is read. ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      onMain = await tools("git", ["-C", config.workDir, "ls-tree", "--name-only", baseRef, `${DECISIONS_DIR}/`]);
    } catch {
      // The base branch was not fetched yet: the worktree's own files are all there is.
    }
    const list = givenDecisions();
    const merged = (g: GivenDecision): boolean => deps.merged?.(g.item) ?? false;
    const choice = chooseDecisionId([...decisionIdsIn(onBase.split("\n")), ...decisionIdsIn(onMain.split("\n"))], list.map((g) => ({ pr: g.pr, id: g.id, merged: merged(g) })), item.pr);
    const entry: GivenDecision = { ...answer, item: item.id, id: choice.id };
    const own = list.find((g) => g.pr === item.pr);
    if (isDeepStrictEqual(own, entry)) return entry;
    deps.makeDir(dirname(decisionsFile));
    deps.writeFile(decisionsFile, writeGiven(list, entry));
    if (choice.reason !== null) {
      deps.log?.(`${item.pr}: ${choice.reason}`);
      unreported.push({ check: "decision id", result: "pass", seconds: 0, sentence: choice.reason, data: { had: `D${choice.had}`, now: `D${choice.id}` } });
    }
    deps.log?.(`${item.pr}: the owner's answer becomes ${decisionPath(choice.id)}.`);
    return entry;
  }

  function capturesOf(pr: number): CaptureRun[] {
    const text = deps.readFile(capturesFileOf(pr));
    if (!text) return [];
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? (parsed as CaptureRun[]) : [];
    } catch {
      return [];
    }
  }

  /**
   * After a Porter call that ended `PORT: DONE` and after regeneration: each `CAPTURE: <type>` line runs the v12 capture
   * of that type in the worktree, from code, one at a time. Each run is a check line for the next examination; a failed
   * one blocks the port there with the last lines of its output. What a capture rewrote is committed with the port.
   */
  async function runCaptures(item: Item, dir: string, text: string): Promise<void> {
    const { types, bad, reasons } = parseCaptures(text);
    for (const word of bad) {
      const sentence = `The Porter asked for a v12 capture of "${word}", which is not a diagram type name, so it did not run.`;
      deps.log?.(`${item.pr}: ${sentence}`);
      unreported.push({ check: "capture", result: "not_run", seconds: 0, sentence, data: { type: word } });
    }
    if (types.length === 0) return;
    let runs = capturesOf(item.pr);
    for (const type of types) {
      const startedAt = clock();
      const { command, args } = captureCommand(type);
      const run = await shell(command, args, dir, { timeoutMs: CAPTURE_TIMEOUT_MS });
      const done: CaptureRun = { type, seconds: secondsSince(startedAt), code: run.code, ...(run.code === 0 ? {} : { tail: lastLines(`${run.stdout}\n${run.stderr ?? ""}`) }), ...(reasons[type] === undefined ? {} : { reason: reasons[type] }) };
      runs = withCapture(runs, done);
      const sentence = captureSentence(done);
      deps.log?.(`${item.pr}: ${sentence}`);
      unreported.push({ check: "capture", result: done.code === 0 ? "pass" : "blocked", seconds: done.seconds, sentence, data: { type, seconds: done.seconds, exit_code: done.code } });
    }
    deps.makeDir(config.worktrees);
    deps.writeFile(capturesFileOf(item.pr), `${JSON.stringify(runs)}\n`);
  }

  /** Where a proof may be written, as the Proof and Reproduce prompts say it. */
  function proofPlaces(item: Item): string {
    return `Write only spec files, or files under packages/conformance/src/${item.diagramType}/ or e2e/diagrams/${item.diagramType}/nightly-check/.`;
  }

  /**
   * After Tirion's own completion check stopped a proof step: when spec files were written the program runs them
   * itself, so the step stands; with none written it is the failure it looked like.
   */
  async function acceptCheckStop(item: Item, call: TirionCall, dir: string): Promise<void> {
    const specs = (await changedFiles(dir)).filter(isSpec);
    if (specs.length === 0) {
      throw new TirionStopped("failed", `Tirion did not finish the ${call.step} step of ${call.item} (failed). Its own check stopped it before it wrote a spec.`);
    }
    deps.log?.(`${item.pr}: Tirion's own check stopped the ${call.step} step after it wrote ${specs.join(", ")}, so the program runs the spec on the untouched tree itself.`);
  }

  /**
   * Keeps the spec files the worktree changed as the item's proof, outside every worktree: each file's bytes, and the
   * cases it added to the file as it is at the pin. A proof outside the allowed paths is thrown away and an empty proof
   * is saved. Returns the spec texts and the lines the proof added, or null when the proof was thrown away.
   */
  async function saveProof(item: Item, dir: string): Promise<{ specs: string[]; added: string } | null> {
    const files = await changedFiles(dir);
    if (!proofPathsOk(files, item.diagramType)) {
      // The verdict worktree is detached at the pin, so throwing the work away moves no branch.
      await scrub(dir);
      writeSavedProof(item.pr, { files: [], carried: false });
      return null;
    }
    const proof: SavedProof = { files: [] };
    for (const file of files) {
      const text = (await shell("cat", [file], dir)).stdout;
      const cases = addedCases(await showAt(dir, pin, file), text);
      proof.files.push({ path: file, text, hash: proofHash(text), cases, titles: caseTitles(cases.flatMap((c) => c.added)) });
    }
    writeSavedProof(item.pr, proof);
    const added = proof.files.flatMap((f) => (f.cases ?? []).flatMap((c) => c.added)).join("\n");
    return { specs: proof.files.filter((f) => isSpec(f.path)).map((f) => f.text), added };
  }

  /**
   * Tirion has no network, so the pull request is given to it as files in the prompts folder: the description (title,
   * body and the changed files) and the diff. Returns where they are.
   */
  async function pullRequestFiles(item: Item): Promise<{ descriptionFile: string; diffFile: string }> {
    const view = await tools("gh", ["pr", "view", String(item.pr), "--repo", config.upstream, "--json", "title,body,files"]);
    const diff = await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream]);
    const descriptionFile = join(config.prompts, `pr-${item.pr}.description.md`);
    const diffFile = join(config.prompts, `pr-${item.pr}.diff`);
    deps.makeDir(config.prompts);
    deps.writeFile(descriptionFile, descriptionText(item, view));
    deps.writeFile(diffFile, diff);
    return { descriptionFile, diffFile };
  }

  /** The file's text at a commit, or null when the commit does not have it. */
  async function showAt(dir: string, commit: string, file: string): Promise<string | null> {
    try {
      return await tools("git", ["-C", dir, "show", `${commit}:${file}`]);
    } catch {
      return null;
    }
  }

  /** The file's text in the worktree, or null when it is not there. */
  async function readInTree(dir: string, file: string): Promise<string | null> {
    const { code, stdout } = await shell("cat", [file], dir);
    return code === 0 ? stdout : null;
  }

  // ---- the Examiner's code checks ----

  /** What one command printed, as the Examiner read it. */
  interface Reading {
    code: number;
    output: string;
    seconds: number;
    /** The command passed its time limit and was stopped: what it printed says nothing whole. */
    timedOut?: boolean;
  }

  async function reading(dir: string, program: string, args: string[], timeoutMs: number): Promise<Reading> {
    const startedAt = clock();
    const run = await shell(program, args, dir, { timeoutMs });
    return { code: run.code, output: `${run.stdout}\n${run.stderr ?? ""}`, seconds: secondsSince(startedAt), ...(run.timedOut ? { timedOut: true } : {}) };
  }

  /** The worktree at the pin where the Examiner reads the pin's own results, made fresh once. */
  let pinReady: Promise<string> | null = null;
  function pinTree(): Promise<string> {
    pinReady ??= (async () => {
      const dir = join(config.worktrees, "pin");
      await addWorktree(dir);
      await tools("git", ["-C", dir, "checkout", "--force", "--detach", pin]);
      await scrub(dir);
      await install(dir);
      return dir;
    })().catch((error: unknown) => {
      pinReady = null;
      throw error;
    });
    return pinReady;
  }

  /**
   * Check lines written outside an examination (the pin read first by the regeneration after a Porter call, and the
   * regeneration itself). The next examination puts them in its own lines where its generated-files check stands.
   */
  const unreported: ExamCheck[] = [];

  /** One command at the pin, once per night: its result is kept in the run folder under `file` and read from there afterwards. */
  async function pinReading(file: string, name: string, of: string, program: string, args: string[], timeoutMs: number, checks: ExamCheck[]): Promise<Reading> {
    const path = join(runDir, file);
    const saved = deps.readFile(path);
    if (saved) return JSON.parse(saved) as Reading;
    const result = await reading(await pinTree(), program, args, timeoutMs);
    if (result.timedOut) {
      // A cut reading is not kept: the next examination reads the pin again.
      checks.push({ check: `${name} at the pin`, result: "not_run", seconds: result.seconds, sentence: `The ${name} check${of} did not finish at the pin in ${timeoutMs / 60_000} minutes.` });
      return result;
    }
    deps.makeDir(runDir);
    deps.writeFile(path, `${JSON.stringify(result)}\n`);
    const notRun = result.code === 127;
    checks.push({
      check: `${name} at the pin`,
      result: notRun ? "not_run" : "pass",
      seconds: result.seconds,
      sentence: notRun ? `The ${name} check${of} could not run at the pin.` : `The ${name} check${of} was read at the pin.`,
    });
    return result;
  }

  const generatedAtPin = (checks: ExamCheck[]): Promise<Reading> =>
    pinReading("pin-generated.json", "generated files", "", TSX, [GENERATED_CHECK], CHECK_TIMEOUT_MS, checks);

  /** The last part of what a command printed, for the Porter. */
  function kept(output: string): string {
    const text = output.trim();
    return text.length > KEPT_OUTPUT ? text.slice(-KEPT_OUTPUT) : text;
  }

  /** The sentence of a generated-files check that passed its time limit, at the pin or at the port. */
  function generatedCutSentence(atPin: boolean): string {
    return `The generated files check did not finish in ${CHECK_TIMEOUT_MS / 60_000} minutes${atPin ? " at the pin" : ""}, so it was not checked.`;
  }

  /**
   * The generated-files check at the port against the pin's reading. The new steps and what the check printed, or null
   * when it could not run. `cut`: the check passed its time limit, which blocks the port with this sentence.
   */
  async function generatedCheck(dir: string, checks: ExamCheck[]): Promise<{ found: string[]; output: string; cut?: string } | null> {
    const atPin = await generatedAtPin(checks);
    checks.push(...unreported.splice(0));
    const atPort = await reading(dir, TSX, [GENERATED_CHECK], CHECK_TIMEOUT_MS);
    if (atPin.timedOut || atPort.timedOut) {
      const cut = generatedCutSentence(atPin.timedOut === true);
      checks.push({ check: "generated files", result: "blocked", seconds: atPort.seconds, sentence: cut, data: { found: [], timed_out: true } });
      return { found: [], output: kept(atPort.output), cut };
    }
    if (atPin.code === 127 || atPort.code === 127) {
      checks.push({ check: "generated files", result: "not_run", seconds: atPort.seconds, sentence: "The generated files check could not run, so it blocks nothing." });
      return null;
    }
    const found = newGeneratedSteps(atPin.output, atPort.output);
    checks.push({
      check: "generated files",
      result: found.length === 0 ? "pass" : "blocked",
      seconds: atPort.seconds,
      sentence: found.length === 0 ? "The generated files check found nothing the pin did not have." : `The generated files check found ${found.length} that the pin did not have: ${found.join("; ")}.`,
      data: { found },
    });
    return { found, output: kept(atPort.output) };
  }

  /**
   * After a Porter call: the generated-files check runs in the worktree, and each step it names that the pin did not
   * name is run there from code (`pnpm gen:config` as `pnpm run gen:config`), one at a time. The Examiner checks again
   * afterwards. What was regenerated is committed with the port. A failure here is logged and left to that check.
   */
  async function regenerate(item: Item, dir: string): Promise<void> {
    const atPin = await generatedAtPin(unreported);
    const startedAt = clock();
    const atPort = await reading(dir, TSX, [GENERATED_CHECK], CHECK_TIMEOUT_MS);
    if (atPin.timedOut || atPort.timedOut) {
      deps.log?.(`${item.pr}: ${generatedCutSentence(atPin.timedOut === true)} Nothing was regenerated.`);
      return;
    }
    if (atPin.code === 127 || atPort.code === 127) return;
    const steps = newGeneratedSteps(atPin.output, atPort.output);
    if (steps.length === 0) return;
    const ran: string[] = [];
    const failed: string[] = [];
    for (const step of steps) {
      const command = regenerationCommand(step);
      if (command === null) {
        failed.push(step);
        deps.log?.(`${item.pr}: the generated-files step "${step}" is not one pnpm script, so the program did not run it.`);
        continue;
      }
      const run = await shell(command.command, command.args, dir, { timeoutMs: REGENERATE_TIMEOUT_MS });
      if (run.code === 0) ran.push(step);
      else {
        failed.push(step);
        deps.log?.(`${item.pr}: the generated-files step "${step}" failed with exit code ${run.code}.`);
      }
    }
    const sentence =
      failed.length === 0
        ? `The program regenerated ${ran.length} generated-files steps after the Porter's edit: ${ran.join("; ")}.`
        : `The program regenerated ${ran.length} of ${steps.length} generated-files steps after the Porter's edit; these did not run: ${failed.join("; ")}.`;
    deps.log?.(`${item.pr}: ${sentence}`);
    unreported.push({ check: "regenerated", result: failed.length === 0 ? "pass" : "not_run", seconds: secondsSince(startedAt), sentence, data: { ran, failed } });
  }

  /**
   * The type check, one changed package at a time: each `packages/<name>/` with a `tsconfig.json` is checked with
   * `tsc --noEmit -p`, at the port and at the pin (read once per package per night). The new error lines and what they
   * were, or null when nothing was checked.
   */
  async function typesCheck(item: Item, dir: string, files: readonly string[], checks: ExamCheck[]): Promise<{ found: string[]; output: string } | null> {
    const packages: string[] = [];
    for (const name of changedPackages(files)) {
      if ((await shell(TEST, ["-f", `packages/${name}/tsconfig.json`], dir)).code === 0) packages.push(name);
    }
    if (packages.length === 0) {
      deps.log?.(`${item.pr}: the port changed no package with a tsconfig.json, so no type check ran.`);
      return null;
    }
    const found: string[] = [];
    const checked: string[] = [];
    let seconds = 0;
    for (const name of packages) {
      const args = packageTscArgs(name);
      const atPin = await pinReading(`pin-types-${name}.json`, "types", ` of packages/${name}`, TSC, args, TYPECHECK_TIMEOUT_MS, checks);
      const atPort = await reading(dir, TSC, args, TYPECHECK_TIMEOUT_MS);
      seconds = Math.round((seconds + atPort.seconds) * 10) / 10;
      if (atPin.code === 127 || atPort.code === 127) continue;
      checked.push(`packages/${name}`);
      found.push(...newErrorLines(atPin.output, atPort.output));
    }
    if (checked.length === 0) {
      checks.push({ check: "types", result: "not_run", seconds, sentence: "The types check could not run, so it blocks nothing.", data: { packages } });
      return null;
    }
    const where = checked.join(", ");
    checks.push({
      check: "types",
      result: found.length === 0 ? "pass" : "blocked",
      seconds,
      sentence: found.length === 0 ? `The types check of ${where} found nothing the pin did not have.` : `The types check of ${where} found ${found.length} that the pin did not have: ${found.join("; ")}.`,
      data: { found, packages: checked },
    });
    return { found, output: kept(found.join("\n")) };
  }

  // ---- the package tests ----

  /** One run of the package tests in one tree, as the Examiner read it. */
  interface PackageReading {
    run: PackageRun;
    seconds: number;
    timedOut?: boolean;
  }

  /** The sentence of a package-tests run that passed its time limit. */
  function packageCutSentence(where: string, atPin: boolean): string {
    return `The package tests of ${where} did not finish in ${PACKAGE_TESTS_TIMEOUT_MS / 60_000} minutes${atPin ? " at the pin" : ""}, so they were not checked.`;
  }

  /** Runs the tests of `folders` in a tree with the network off; vitest writes its JSON report to `report`. */
  async function packageRun(dir: string, folders: readonly string[], report: string): Promise<PackageReading> {
    deps.makeDir(dirname(report));
    // An empty file first, so a report an earlier run left is never read as this run's.
    deps.writeFile(report, "");
    const wrapped = networkOff(platform, testProgram, [...testFixed, ...jsonReporterArgs(report), ...folders]);
    if (!wrapped.wrapped && !saidNetworkOn) {
      saidNetworkOn = true;
      deps.log?.(NETWORK_NOT_CUT);
    }
    const startedAt = clock();
    const run = await shell(wrapped.command, wrapped.args, dir, { timeoutMs: PACKAGE_TESTS_TIMEOUT_MS });
    const seconds = secondsSince(startedAt);
    if (run.timedOut) return { run: { ran: false, sentence: TEST_TIMED_OUT }, seconds, timedOut: true };
    if (run.code === 127) return { run: { ran: false, sentence: RUNNER_MISSING }, seconds };
    return { run: readPackageRun(deps.readFile(report), `${run.stdout}\n${run.stderr ?? ""}`, run.code, dir), seconds };
  }

  /**
   * One folder's tests at the pin, once per night: the reading is kept in the run folder and read from there afterwards.
   * A run cut by its time limit is not kept, so the next examination reads the pin again.
   */
  async function packageTestsAtPin(folder: string, checks: ExamCheck[]): Promise<PackageReading> {
    const slug = folder.replace(/[^\w.-]+/g, "_");
    const path = join(runDir, `pin-package-tests-${slug}.json`);
    const saved = deps.readFile(path);
    if (saved) return JSON.parse(saved) as PackageReading;
    deps.makeDir(runDir);
    const result = await packageRun(await pinTree(), [folder], join(runDir, `pin-package-tests-${slug}.report.json`));
    let sentence = `The package tests of ${folder} were read at the pin.`;
    if (result.timedOut) sentence = packageCutSentence(folder, true);
    else if (!result.run.ran) sentence = `The package tests of ${folder} could not be read at the pin. ${result.run.sentence}`;
    checks.push({ check: "package tests at the pin", result: result.run.ran ? "pass" : "not_run", seconds: result.seconds, sentence, data: { folder } });
    if (!result.timedOut) deps.writeFile(path, `${JSON.stringify(result)}\n`);
    return result;
  }

  /**
   * The package tests: the tests of each changed `packages/<name>/` and of the item's conformance folders from the file
   * map, run in the port tree and compared with the same folders at the pin. A test that fails at the port and did not
   * at the pin blocks the port, and so does a run that timed out or did not run. The reason and what the Porter is
   * shown, or null when nothing blocks.
   */
  async function packageTests(item: Item, dir: string, files: readonly string[], checks: ExamCheck[]): Promise<{ reason: string; output?: string } | null> {
    const specs = new Set<string>();
    for (const spec of conformanceSpecCandidates(files)) {
      if ((await shell(TEST, ["-f", spec], dir)).code === 0) specs.add(spec);
    }
    const folders: string[] = [];
    for (const folder of packageTestFolders(files, item.diagramType, config.fileMap, (spec) => specs.has(spec))) {
      if ((await shell(TEST, [isSpecFileEntry(folder) ? "-f" : "-d", folder], dir)).code === 0) folders.push(folder);
    }
    if (changedPackages(files).includes("conformance")) {
      const narrowed = folders.filter((folder) => folder.startsWith("packages/conformance/"));
      if (narrowed.length > 0) deps.log?.(`${item.pr}: the conformance package is read in the part the port changed: ${narrowed.join(", ")}.`);
    }
    if (folders.length === 0) {
      deps.log?.(`${item.pr}: the port changed no package and its type has no conformance folder, so no package tests ran.`);
      return null;
    }
    const where = folders.join(", ");
    const atPin: FailedTest[] = [];
    for (const folder of folders) {
      const pinRun = (await packageTestsAtPin(folder, checks)).run;
      if (pinRun.ran) atPin.push(...pinRun.failed);
    }
    const atPort = await packageRun(dir, folders, join(config.worktrees, `${basename(dir)}.package-tests.json`));
    if (!atPort.run.ran) {
      const sentence = atPort.timedOut ? packageCutSentence(where, false) : `The package tests of ${where} did not run. ${atPort.run.sentence}`;
      checks.push({ check: "package tests", result: "blocked", seconds: atPort.seconds, sentence, data: { folders, ...(atPort.timedOut ? { timed_out: true } : {}) } });
      return { reason: sentence };
    }
    const fresh = newFailures(atPin, atPort.run.failed);
    const sentence = fresh.length === 0 ? `The package tests of ${where} found no failed test the pin did not have.` : failuresSentence(where, fresh);
    checks.push({
      check: "package tests",
      result: fresh.length === 0 ? "pass" : "blocked",
      seconds: atPort.seconds,
      sentence,
      data: { folders, count: fresh.length, failed: fresh.slice(0, 10).map(failedTestName) },
    });
    return fresh.length === 0 ? null : { reason: sentence, output: kept(failuresOutput(fresh)) };
  }

  /**
   * The check tooling the port changed and the upstream pull request did not: the tooling files (`tools/**`, eslint,
   * vitest and tsconfig files) and each `package.json` whose scripts changed. The upstream files are asked for only
   * when there is something to clear.
   */
  async function toolingChanged(item: Item, dir: string, base: string, files: readonly string[]): Promise<string[]> {
    const scripts: string[] = [];
    for (const file of files.filter((f) => basename(f) === "package.json")) {
      if (scriptsChanged(await showAt(dir, base, file), await readInTree(dir, file))) scripts.push(file);
    }
    const candidates: string[] = [];
    for (const file of files.filter((f) => isCheckTooling(f) || scripts.includes(f))) {
      // ESLint's suppressions file may lose the entries of files the port changed: that is pruning, not a change to the checks.
      if (basename(file) === SUPPRESSIONS && suppressionsPruned(file, await showAt(dir, base, file), await readInTree(dir, file), files)) continue;
      candidates.push(file);
    }
    if (candidates.length === 0) return [];
    const upstream = (await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream, "--name-only"])).split("\n").map((p) => p.trim()).filter((p) => p !== "");
    return toolingForbidden(candidates, scripts, upstream);
  }

  /** The files that are still in the worktree. */
  async function present(dir: string, files: readonly string[]): Promise<string[]> {
    const kept: string[] = [];
    for (const file of files) if ((await shell(TEST, ["-f", file], dir)).code === 0) kept.push(file);
    return kept;
  }

  const crew: Crew = {
    git,
    baseBranch: config.baseBranch,

    async proposeVerdict(item, call) {
      const { text } = await tirionStep(
        "ask",
        call,
        verdictTreeOf(item.pr),
        () => freshVerdictTree(item, false),
        async () => {
          const { descriptionFile, diffFile } = await pullRequestFiles(item);
          return [
            `Read pull request ${item.pr} of ${config.upstream}: "${item.title}". You have no network, so its description is in ${descriptionFile} and its diff is in ${diffFile}: read those two files first.`,
            "You may read only. Say whether the change is still needed on this tree.",
            ...VERDICT_RULES,
            "Finish with two lines: `VERDICT: <ALREADY_FIXED|VALID_TO_PORT|NEEDS_DECISION|OBSOLETE_IN_V13>` and `REASON: <one sentence>`.",
          ].join("\n");
        },
      );
      return parseVerdict(text);
    },

    async writeProof(item, call, wrong) {
      const diff = await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream]);
      const diffFile = join(config.prompts, `pr-${item.pr}.diff`);
      deps.makeDir(config.prompts);
      deps.writeFile(diffFile, diff);
      // The proof prompt only writes the test: the porting steps belong to the port and repair prompts.
      const prompt = (markers: readonly string[]): string =>
        [
          `Write the contributor's test from pull request ${item.pr} in this tree's layout. Their diff is in ${diffFile}.`,
          proofPlaces(item),
          // A porter that found this proof wrong says why, so the new proof does not repeat the mistake.
          ...(wrong === undefined ? [] : [`A porter found this proof wrong: ${wrong}`]),
          "Keep every string and number the contributor added. Do not change the product code.",
          // The first proof added a modifier of its own: the step is asked once more, with what to leave out.
          ...(markers.length === 0 ? [] : [proofMarkersSentence(markers)]),
          DO_NOT_RUN_PROOF,
        ].join("\n");
      let markers: string[] = [];
      for (const again of [false, true]) {
        const step = again ? { ...call, key: `${call.key}-again` } : call;
        const { dir, checkStopped } = await tirionStep("build", step, verdictTreeOf(item.pr), () => freshVerdictTree(item, false), prompt(markers), "proof");
        if (checkStopped) await acceptCheckStop(item, step, dir);
        const saved = await saveProof(item, dir);
        if (saved === null) return { carried: false, kept: 0, values: 0 };
        // A modifier (`.fails(`, `.skip`, `.only` and the like) the proof added, not the contributor, changes what the test shows.
        markers = proofMarkersAdded(diff, saved.added);
        if (markers.length === 0) {
          const kept = valuesKept(diff, saved.specs.join("\n"));
          const carried = valuesVerdict(kept) === "carried";
          recordCarried(item.pr, carried);
          return { carried, kept: kept.kept, values: kept.total };
        }
        deps.log?.(`${item.pr}: the proof added ${markers.join(", ")}, which the contributor's test does not use${again ? ", again" : ", so the Proof step is asked once more"}.`);
      }
      // Still there after the second ask: the proof is not kept, and the item is parked with the reason.
      writeSavedProof(item.pr, { files: [], carried: false });
      throw new ParkItem(proofMarkersTwiceSentence(markers));
    },

    async reproduceProof(item, call) {
      const diff = await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream]);
      const diffFile = join(config.prompts, `pr-${item.pr}.diff`);
      deps.makeDir(config.prompts);
      deps.writeFile(diffFile, diff);
      const contributors = savedProof(item.pr).files.filter((f) => isSpec(f.path)).map((f) => f.path);
      const where = contributors.length > 0 ? ` The contributor's test is already in this tree, in ${contributors.join(", ")}.` : "";
      // A fresh worktree at the pin with the contributor's proof laid over it, so a second attempt starts clean.
      const { dir, checkStopped } = await tirionStep(
        "build",
        call,
        verdictTreeOf(item.pr),
        () => freshVerdictTree(item, true),
        [
          REPRODUCE_TASK,
          `The pull request is ${item.pr} ("${item.title}"). Its diff is in ${diffFile}.${where}`,
          proofPlaces(item),
          DO_NOT_RUN_PROOF,
        ].join("\n"),
        "proof",
      );
      if (checkStopped) await acceptCheckStop(item, call, dir);
      const saved = await saveProof(item, dir);
      if (saved === null) return { kept: 0, values: 0 };
      // The Reproduce step's spec is not the contributor's own test, so it is never carried.
      recordCarried(item.pr, false);
      const kept = valuesKept(diff, saved.specs.join("\n"));
      return { kept: kept.kept, values: kept.total };
    },

    async proofCarried(item) {
      const carried = savedProof(item.pr).carried;
      return typeof carried === "boolean" ? carried : null;
    },

    async baseRun(item): Promise<BaseReading> {
      const dir = await verdictTree(item);
      return runTests(dir, (await changedFiles(dir)).filter(isSpec), item.pr);
    },

    async port(item, call, notes, from = "sonar", tree: PortTree = "fresh") {
      const who =
        from === "reviewer" ? "The Reviewer sent the port back once." : from === "examiner" ? "The Examiner blocked the port and sent it back once." : "SonarQube handed the port back.";
      const repair = notes.length > 0 ? `\n${who} Fix exactly this, in the same files:\n${notes.map((n) => `- ${n}`).join("\n")}` : "";
      // A send-back repairs the work in place: no checkout and no clean, so nothing it sends back is lost. Only a
      // new attempt of a whole leg gets a fresh worktree.
      // A fresh port starts with no capture of its own.
      const fresh = async (): Promise<string> => {
        const dir = await freshPortTree(item, tree === "base");
        if (deps.readFile(capturesFileOf(item.pr)) !== null) deps.writeFile(capturesFileOf(item.pr), "[]\n");
        return dir;
      };
      const prepare = tree === "same" ? () => portTree(item) : fresh;
      const { dir, text } = await tirionStep(
        "build",
        call,
        worktreeOf(item.pr),
        prepare,
        async (tree) => {
          const { descriptionFile, diffFile } = await pullRequestFiles(item);
          // The owner's tick on this leg answers the item's question: it gets its decision id now. A repair or a
          // send-back carries the decision the port was given.
          const decision = item.ownerAnswer ? await giveDecision(item) : givenFor(item.pr);
          return [
            `Port pull request ${item.pr} ("${item.title}") onto this tree so that the proof spec passes. You have no network, so the pull request's description is in ${descriptionFile} and its diff is in ${diffFile}. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.`,
            ...PORTING_STEPS,
            ...(decision ? [ownerAnswerText(decision)] : []),
            repair,
            PORT_LINE_RULE,
          ].join("\n");
        },
        "port",
      );
      // The Porter's last line. No line on a run that ended ok is as good as DONE. A stop leaves the tree as it is: the
      // work is not finished, so nothing is regenerated and no capture runs.
      const said = parsePortLine(text) ?? { kind: "done" as const };
      if (said.kind === "done") {
        await regenerate(item, dir);
        await runCaptures(item, dir, text);
      }
      return said;
    },

    async releaseWorktree(item, which) {
      const dir = which === "verdict" ? verdictTreeOf(item.pr) : worktreeOf(item.pr);
      try {
        if (await hasWorktree(dir)) {
          // Tirion worked in this worktree, so its code index (hundreds of megabytes) goes first. A failed clean never stops the removal.
          await cleanTirionStorage(shell, dir, "workspace", deps.log);
          await tools("git", ["-C", config.workDir, "worktree", "remove", "--force", dir]);
          deps.log?.(`Removed the ${which} worktree of pull request ${item.pr} to free disk.`);
        }
      } catch (error) {
        deps.log?.(`The ${which} worktree of pull request ${item.pr} could not be removed. ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        await tools("git", ["-C", config.workDir, "worktree", "prune"]);
      } catch (error) {
        deps.log?.(`Stale worktree records could not be pruned. ${error instanceof Error ? error.message : String(error)}`);
      }
    },

    async examine(item) {
      const dir = await portTree(item);
      const base = baseOf(item.pr);
      const files = await changedFiles(dir, base);
      const problems: { check: string; reason: string; output?: string }[] = [];
      const forbidden = gateForbidden(files);
      if (forbidden.length > 0) problems.push({ check: "allowed files", reason: `The port changes files it may not: ${forbidden.join(", ")}.` });

      // The Examiner runs the port tree's own check tooling, so a port may not change it unless the upstream pull request did.
      const tooling = await toolingChanged(item, dir, base, files);
      if (tooling.length > 0) problems.push({ check: "check tooling", reason: toolingSentence(tooling) });

      // The proof is fixed once written: every proof file must be in the port tree byte for byte as the Proof step saved
      // it, or, on a later round's base, as its saved cases laid onto that base's file.
      const changedProof: string[] = [];
      const proofFiles = await proofOnBase(item.pr, dir);
      for (const file of proofFiles) {
        const text = await readInTree(dir, file.path);
        if (text === null || file.hash === null || proofHash(text) !== file.hash) changedProof.push(file.path);
      }
      if (changedProof.length > 0) problems.push({ check: "proof changed", reason: PROOF_CHANGED });

      // A spec the port changed is compared with the spec at the base (the pin, or the base branch for a later round) when it was there.
      const atBase: SpecFile[] = [];
      const afterBase: SpecFile[] = [];
      for (const file of files.filter(isSpec)) {
        const old = await showAt(dir, base, file);
        if (old === null) continue; // a new spec file of the Porter's cannot have lost a test
        // A file that is gone is left out of the "after" list, so weakened() counts it as removed.
        atBase.push({ path: file, text: old });
        const text = await readInTree(dir, file);
        if (text !== null) afterBase.push({ path: file, text });
      }
      // A modifier the contributor wrote is in the proof as it was laid: only one beyond the proof's own weakens it.
      const laidProofs = proofFiles.flatMap((file) => (file.text === null ? [] : [{ path: file.path, text: file.text }]));
      const findings = weakened(atBase, afterBase, laidProofs);
      if (findings.length > 0) {
        const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
        problems.push({ check: "weakened spec", reason: `An existing spec was weakened (${kinds}).` });
      }

      const checks: ExamCheck[] = [];
      const specs = files.filter(isSpec);
      const proofStart = clock();
      const run = await runTests(dir, specs, item.pr);
      const result = run.result;
      const ranSentence = run.sentence ?? proofSentence(result);
      checks.push({
        check: "proof run",
        result: result === "pass" ? "pass" : result === "not_run" ? "not_run" : "blocked",
        seconds: secondsSince(proofStart),
        sentence: ranSentence,
      });
      if (result !== "pass") problems.push({ check: "proof run", reason: ranSentence });

      // A spec that uses timers or the clock is run three times: one failure in them is a flaky test.
      if (result === "pass") {
        const timerStart = clock();
        const timed: string[] = [];
        for (const spec of specs) {
          const text = await readInTree(dir, spec);
          if (text !== null && usesTimers(text)) timed.push(spec);
        }
        if (timed.length > 0) {
          let failedRun = 0;
          let hung = false;
          for (let run = 1; run <= TIMER_RUNS && failedRun === 0; run += 1) {
            const again = (await runTests(dir, timed, item.pr)).result;
            if (again !== "pass") {
              failedRun = run;
              hung = again === "timed_out";
            }
          }
          const hungSentence = `${timed.join(", ")} did not finish in ${TEST_TIMEOUT_MS / 60_000} minutes on run ${failedRun} of ${TIMER_RUNS}, so it was not checked.`;
          checks.push({
            check: "timer tests",
            result: failedRun === 0 ? "pass" : "blocked",
            seconds: secondsSince(timerStart),
            sentence: failedRun === 0 ? `${timed.join(", ")} passed ${TIMER_RUNS} runs in a row.` : hung ? hungSentence : `${timed.join(", ")} failed on run ${failedRun} of ${TIMER_RUNS}.`,
            data: { specs: timed, runs: TIMER_RUNS, failed_run: failedRun, ...(hung ? { timed_out: true } : {}) },
          });
          if (failedRun > 0) problems.push(hung ? { check: "timer tests", reason: hungSentence } : { check: "flaky test", reason: `A spec that uses timers failed on run ${failedRun} of ${TIMER_RUNS}, so it is flaky: ${timed.join(", ")}.` });
        }
      }

      // Generated files: a step the port names that the pin did not name blocks it.
      // The steps were already run from code after the Porter's edit, so a step still named here is one that did not help.
      const stale = await generatedCheck(dir, checks);
      if (stale?.cut !== undefined) problems.push({ check: "generated files", reason: stale.cut, ...(stale.output === "" ? {} : { output: stale.output }) });
      else if (stale !== null && stale.found.length > 0) problems.push({ check: "generated files", reason: `Generated files are out of date: ${stale.found.join(", ")}.`, output: stale.output });

      // Types, per changed package: an error line the port has and the pin did not blocks it.
      const types = await typesCheck(item, dir, files, checks);
      if (types !== null && types.found.length > 0) {
        const typeErrors = types.found;
        const shown = typeErrors.slice(0, 3).join("; ");
        problems.push({ check: "types", reason: `The port has ${typeErrors.length} type errors the pin did not have: ${shown}${typeErrors.length > 3 ? "; and more" : ""}.`, output: types.output });
      }

      // The package tests the shell rule promises the Porter: a test the port breaks that the pin did not blocks it.
      const broken = await packageTests(item, dir, files, checks);
      if (broken !== null) problems.push({ check: "package tests", ...broken });

      // Lint: any error on the files the port changed blocks it. Warnings pass.
      const lintStart = clock();
      const toLint = await present(dir, lintTargets(files));
      if (toLint.length === 0) {
        checks.push({ check: "lint", result: "not_run", seconds: secondsSince(lintStart), sentence: "The port changed no TypeScript file to lint." });
      } else {
        // A suppression the port made unneeded is not an error: ESLint would otherwise exit 2 until the entry is pruned.
        const lint = await reading(dir, ESLINT, ["--no-cache", PASS_ON_UNPRUNED, ...toLint], CHECK_TIMEOUT_MS);
        if (lint.code === 127) {
          checks.push({ check: "lint", result: "not_run", seconds: lint.seconds, sentence: "The linter could not run, so it blocks nothing." });
        } else if (lint.code === 0) {
          checks.push({ check: "lint", result: "pass", seconds: lint.seconds, sentence: `Lint found no error in ${toLint.length} changed files.` });
        } else {
          const count = lintErrorCount(lint.output);
          const said = count === null ? "errors" : `${count} errors`;
          checks.push({ check: "lint", result: "blocked", seconds: lint.seconds, sentence: `Lint found ${said} in the changed files.`, data: { errors: count, files: toLint } });
          problems.push({ check: "lint", reason: `Lint found ${said} in the files the port changed.`, output: kept(lint.output) });
        }
      }

      // Fixtures changed outside the item's diagram type stop the port, and the ledger line names them.
      const fixturesStart = clock();
      const outside = fixturesOutsideType(files, item.diagramType, config.fileMap);
      checks.push({
        check: "fixtures outside the type",
        result: outside.length === 0 ? "pass" : "blocked",
        seconds: secondsSince(fixturesStart),
        sentence: outside.length === 0 ? `No fixture changed outside ${item.diagramType}.` : `${outside.length} fixtures changed outside ${item.diagramType}: ${outside.join(", ")}.`,
        data: { count: outside.length, files: outside },
      });
      if (outside.length > 0) problems.push({ check: "fixtures outside the type", reason: `${outside.length} fixtures changed outside ${item.diagramType}: ${outside.join(", ")}.` });

      // A v12 capture the program ran for the Porter and that failed blocks the port, with the end of its output.
      for (const run of capturesOf(item.pr).filter((r) => r.code !== 0)) {
        problems.push({ check: "capture", reason: captureSentence(run), ...(run.tail ? { output: run.tail } : {}) });
      }

      // The owner's answer: the decision file is there in Mermaid's format, and the divergence entries cite it.
      const decision = givenFor(item.pr);
      // A port may add only its own decision file, and only when the owner answered: anything else there is a decision
      // nobody made. The one change it may make to an existing decision is the README's `Replaced by D<id>.` line.
      const replaced: string[] = [];
      if (decision !== null) {
        for (const file of strayDecisionFiles(files, decision.id)) {
          if (decisionIdsIn([file]).length > 0 && onlyReplacedBy(await showAt(dir, base, file), await readInTree(dir, file), decision.id)) replaced.push(file);
        }
      }
      const stray = strayDecisionFiles(files, decision?.id ?? null, replaced);
      if (stray.length > 0) problems.push({ check: "decision file", reason: strayDecisionSentence(stray) });
      if (decision !== null) {
        const decisionStart = clock();
        const added: { file: string; entries: string[] }[] = [];
        for (const file of files.filter((f) => DIVERGENCES.test(f))) {
          added.push({ file, entries: addedEntries(await showAt(dir, base, file), await readInTree(dir, file)) });
        }
        const found = checkDecisionFile({ id: decision.id, line: decisionLine(decision), text: await readInTree(dir, decisionPath(decision.id)), added });
        checks.push({
          check: "decision file",
          result: found.ok ? "pass" : "blocked",
          seconds: secondsSince(decisionStart),
          sentence: found.sentence,
          data: { decision: `D${decision.id}`, missing: found.missing },
        });
        if (!found.ok) problems.push({ check: "decision file", reason: found.sentence });
      }

      return problems.length === 0
        ? { green: true, fixturesOutsideType: 0, sentence: "The proof passes and nothing was weakened.", checks }
        : {
            green: false,
            fixturesOutsideType: outside.length,
            check: problems.map((p) => p.check).join(" and "),
            sentence: problems.map((p) => p.reason).join(" "),
            checks,
            ...outputOf(problems),
          };
    },

    async review(item, exam) {
      const dir = await portTree(item);
      const base = baseOf(item.pr);
      // The Porter's new files are not committed yet. Marked as intended, they show in `git diff`, the Reviewer's own included.
      const untracked = (await tools("git", ["-C", dir, "ls-files", "--others", "--exclude-standard"])).split("\n").map((p) => p.trim()).filter((p) => p !== "");
      if (untracked.length > 0) await tools("git", ["-C", dir, "add", "--intent-to-add", "--", ...untracked]);
      const diff = await tools("git", ["-C", dir, "diff", base]);
      const stat = diff.length > REVIEW_DIFF_LIMIT ? await tools("git", ["-C", dir, "diff", "--stat", base]) : undefined;
      const prompt = reviewPrompt({
        pr: item.pr,
        title: item.title,
        url: `https://github.com/${config.upstream}/pull/${item.pr}`,
        verdict: item.verdictSaid ?? null,
        decision: givenFor(item.pr),
        rules: MERMAID_RULES,
        checks: (exam?.checks ?? []).map((c) => c.sentence),
        base,
        diff,
        ...(stat === undefined ? {} : { stat }),
      });
      deps.makeDir(config.prompts);
      deps.writeFile(join(config.prompts, `pr-${item.pr}.review.md`), prompt);
      const run = await shell("claude", ["-p", prompt, "--model", REVIEW_MODEL, "--allowedTools", REVIEW_TOOLS], dir, { timeoutMs: REVIEW_TIMEOUT_MS });
      // A Reviewer that could not run says nothing about the port: it is tried again or the item is parked, never sent to a person as a decision.
      if (run.timedOut) throw new ReviewerStopped("failed", `The Reviewer did not finish in ${REVIEW_TIMEOUT_MS / 60_000} minutes.`);
      const answer = parseReview(run.code, run.stdout);
      if (run.code === 0 && answer.note !== NO_REVIEW_ANSWER) {
        if (answer.outcome !== "decision") return answer;
        // Only a real question is a DECISION: it names a rule or a D-id that exists in the tree; any other is a FIX.
        // The ids are the decision files and the rows of DECISIONS.md, where the earlier decisions (D1 to D632) live.
        const inTree = await tools("git", ["-C", dir, "ls-files", "--", `${DECISIONS_DIR}/`]);
        const ids = [...decisionIdsIn(inTree.split("\n")), ...decisionIdsInTable(await readInTree(dir, DECISIONS_TABLE))];
        const real = realDecision(answer, ids);
        if (real.outcome !== "decision") deps.log?.(`${item.pr}: the Reviewer's DECISION names no rule and no decision, so it is read as a FIX.`);
        return real;
      }
      const heard = `${run.stderr ?? ""}\n${run.stdout}`;
      const limit = reviewerLimit(heard);
      if (limit !== null) throw new ReviewerStopped("window_limit", firstLineOf(heard) || "The usage limit was reached.", limit.resetAt);
      if (run.code !== 0) throw new ReviewerStopped("failed", firstLineOf(run.stderr ?? "") || firstLineOf(run.stdout) || `The Reviewer ended with exit code ${run.code}.`);
      deps.log?.(`${item.pr}: the Reviewer ended with exit code ${run.code} and no PASS, FIX or DECISION line.`);
      throw new ReviewerStopped("no_answer", NO_REVIEWER_LINE);
    },

    async outgoingNotes(item) {
      const decision = givenFor(item.pr);
      return { ...(decision ? { decided: decidedSentence(decision) } : {}), body: captureBody(capturesOf(item.pr)) };
    },

    async portFacts(item) {
      // The committed port is the branch; the worktree, when it is still there, shows the same change against the base.
      const dir = worktreeOf(item.pr);
      const stat = (await hasWorktree(dir))
        ? await tools("git", ["-C", dir, "diff", "--stat", baseOf(item.pr)])
        : await tools("git", ["-C", config.workDir, "diff", "--stat", baseOf(item.pr), `port/${item.pr}`]);
      return { upstream: config.upstream, stat: stat.trim() };
    },

    async portSessions(item) {
      if (!deps.journal) return [];
      return portSessionIds(deps.journal.list(), item.id, (path) => deps.readFile(path));
    },

    async findCommit(branch, marker) {
      // The marker is letters, digits, dashes, a colon and a space, so it is safe as an anchored pattern.
      let out: string;
      try {
        out = await tools("git", ["-C", config.workDir, "log", `refs/heads/${branch}`, "--grep", `^${marker}$`, "--format=%H%x1f%B%x1e"]);
      } catch {
        return null;
      }
      for (const entry of out.split("\x1e")) {
        const [sha = "", body = ""] = entry.split("\x1f");
        if (sha.trim() !== "" && body.split("\n").some((line) => line.trim() === marker)) return sha.trim();
      }
      return null;
    },

    async commit(branch, message) {
      const pr = Number(/^port\/(\d+)$/.exec(branch)?.[1]);
      if (!Number.isInteger(pr)) throw new Error(`The branch ${branch} is not a port branch, so nothing is committed on it.`);
      const dir = worktreeOf(pr);
      await tools("git", ["-C", dir, "add", "-A"]);
      await tools("git", ["-C", dir, "commit", "--allow-empty", "-m", cleanOutgoing(local(message))]);
      return (await tools("git", ["-C", dir, "rev-parse", "HEAD"])).trim();
    },

    async readGate(headSha): Promise<GateReading | null> {
      const out = await tools("gh", ["api", `repos/${config.copy}/commits/${headSha}/pulls`, "--jq", ".[0].number"]);
      const number = Number(out.trim());
      if (!Number.isInteger(number) || number <= 0) return null;
      const analysis = await deps.sonar.prAnalysis(config.project, number, headSha);
      if (!analysis || analysis.qualityGateStatus === "NONE") return null;
      const gate = await deps.sonar.gate(config.project, number);
      const issues = await deps.sonar.newIssues(config.project, number);
      if (gate.status !== "ERROR") return { gate, issues };
      return { gate, issues, uncovered: await deps.sonar.uncovered(config.project, number) };
    },

    async trialMerge(item, headSha): Promise<TrialMerge> {
      const branch = portBranch(item);
      const dir = join(config.worktrees, `pr-${item.pr}-trial`);
      await fetchBase(`refs/heads/${branch}`);
      if (await hasWorktree(dir)) await tools("git", ["-C", config.workDir, "worktree", "remove", "--force", dir]);
      deps.makeDir(config.worktrees);
      await tools("git", ["-C", config.workDir, "worktree", "add", "--detach", dir, headSha]);
      try {
        // The proof is the port's own spec files: those it changed on the pin.
        const specs = (await tools("git", ["-C", dir, "diff", "--name-only", baseOf(item.pr), headSha])).split("\n").map((p) => p.trim()).filter(isSpec);
        const merged = await shell("git", ["merge", "--no-commit", "--no-ff", `origin/${config.baseBranch}`], dir, { timeoutMs: TRIAL_TIMEOUT_MS });
        if (merged.timedOut) {
          return { outcome: "clean", proof: "timed_out", sentence: `The trial merge of ${branch} with ${config.baseBranch} did not finish in ${TRIAL_TIMEOUT_MS / 60_000} minutes, so the proof was not run.` };
        }
        if (merged.code !== 0) {
          const conflicted = (await tools("git", ["-C", dir, "diff", "--name-only", "--diff-filter=U"])).split("\n").map((p) => p.trim()).filter((p) => p !== "");
          if (conflicted.length === 0) throw new Error(`The trial merge of ${branch} with ${config.baseBranch} failed with exit code ${merged.code} and no conflict.`);
          return { outcome: "conflict", proof: "not_run", sentence: `${branch} conflicts with ${config.baseBranch} in ${conflicted.join(", ")}.` };
        }
        await install(dir);
        const proof = (await runTests(dir, specs, item.pr)).result;
        const said = proof === "pass" ? "passes" : proof === "fail" ? "fails" : proof === "timed_out" ? `did not finish in ${TEST_TIMEOUT_MS / 60_000} minutes` : "could not run";
        return { outcome: "clean", proof, sentence: `The proof ${said} on ${branch} merged with the current ${config.baseBranch}.` };
      } finally {
        await tools("git", ["-C", config.workDir, "worktree", "remove", "--force", dir]).catch(() => undefined);
      }
    },

    async baseAnalysis() {
      return (await deps.sonar.lastAnalysis(config.project, config.baseBranch))?.sha ?? null;
    },

    async readIssue() {
      return tools("gh", ["issue", "view", String(config.issue), "--repo", config.copy, "--json", "body", "--jq", ".body"]);
    },

    async editIssue(body) {
      await tools("gh", ["issue", "edit", String(config.issue), "--repo", config.copy, "--body", local(body)]);
    },
  };
  return crew;
}
