// The subcommands. Each one takes the parsed command and an `Io` holding every outside effect, so tests pass fakes.
// Product design: section 9 "Judge experience" (the commands) and section 6 "Setup" and "The run".
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { KILL_STEPS, USAGE, UsageError, parseArgs } from "./args.js";
import type { Command, RunOptions } from "./args.js";
import { DEFAULT_MODEL, DEFAULT_TEST_COMMAND, buildCrew, prepareBaseCopy } from "./crew.js";
import { fileCheckpointStore, stateDir } from "./checkpoints.js";
import { fileJournal } from "./journal.js";
import { fileMapRowsSentence, loadFileMap } from "./fileMap.js";
import type { FileMapRow } from "./fileMap.js";
import { orphanWaitMin, resolveOrphans } from "./orphans.js";
import { STARTUP_NETWORK_LIMIT_MS, retryTransient, waitSentence } from "./network.js";
import { nodeProcessTable } from "./processes.js";
import { gitArgs, gitOps, issueOps, postReportOnce, remoteUrlOf } from "./gitOps.js";
import { ghIssueHistory, ghReader, readDefaultBranch } from "./github.js";
import { clearConsumed, clearUnread, markConsumed, markUnread, readConsumed, readUnread } from "./consumed.js";
import { lastReportFrom, readLastReport, writeLastReport } from "./lastReport.js";
import type { LastReport } from "./lastReport.js";
import { firstSentence } from "./failures.js";
import { formatJudge, judgeReplay } from "./judge.js";
import { recordKills } from "./kills.js";
import { appendLine, readLedger, toIstIso } from "./ledger.js";
import type { LedgerLine } from "./ledger.js";
import { publishRun, selfRepoOf, stripUrlOf } from "./publish.js";
import { BASE_MERGE_CAP, CAP_STEP, buildQueue, carryOffered, mergeableUnknownSentence, ownMergeTick, pinDateOf, portAgainForAnswers, readBack, refusalSentence, resetAttempts } from "./queue.js";
import type { ReadBack } from "./queue.js";
import { ghCommandRunner, shellFrom, sonarFetchJson, tirionSpawnFrom, toolRunner } from "./realDeps.js";
import type { Io } from "./realDeps.js";
import { cleanTirionStorage } from "./tirion.js";
import { checkCopyPrs, copyPrViewArgs, parseCopyPrView } from "./copyPrs.js";
import type { CheckpointStore } from "./checkpoints.js";
import type { ToolRunner } from "./gitOps.js";
import { renderIssue, summarise } from "./report.js";
import { storedItems } from "./storeFacts.js";
import { GIVEN_DECISIONS_FILE, readGiven } from "./decisions.js";
import type { StoredItem } from "./storeFacts.js";
import type { Issue, ItemFacts, LedgerSummary, RunContext } from "./report.js";
import { ledgerWithLog, mkdirp, readJson, runPaths, runPathsIn, writeJson, writeWorkerPid } from "./runFolder.js";
import type { RunInfo, RunPaths, SavedQueue } from "./runFolder.js";
import { hitSentence, scanFolder } from "./secrets.js";
import { scrubFolder, scrubLocal } from "./localPaths.js";
import type { LocalRoots } from "./localPaths.js";
import { cleanOutgoing } from "./textLint.js";
import { sonarClient } from "./sonar.js";
import { renderStrip } from "./strip.js";
import { CHROME_PATH, PNG_TIMEOUT_MS, pngCommand, svgSize } from "./stripPng.js";
import { stripSummaryFrom } from "./stripData.js";
import { supervise } from "./supervisor.js";
import type { WorkerHandle } from "./supervisor.js";
import { legRunsOf, omegaBinary, writeEvidence } from "./omegaEvidence.js";
import { killAtStep, parseWorkerPid, plugNotPulled } from "./timer.js";
import type { StepWatch, TimerDeps } from "./timer.js";
import { itemMerged, runNight } from "./worker.js";
import { withoutStop } from "./lineText.js";

export const DEFAULT_UPSTREAM = "mermaid-js/mermaid";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `2026-12-21` shifted by `days`, written `21 Dec`. */
export function dayLabel(date: string, days = 0): string {
  const d = new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** The first moment after `now` that reads `hm` on the IST clock, starting from the run's own date. */
export function endTime(date: string, hm: string, now: Date): Date {
  let end = Date.parse(`${date}T${hm}:00+05:30`);
  if (end <= now.getTime()) end += DAY_MS;
  return new Date(end);
}

/** How long after the night's end a Tirion call that still runs is stopped. */
export const TIRION_GRACE_AFTER_END_MS = 10 * 60_000;

/**
 * The night's end: read from the queue the night saved when it started, so a restart after a same-day end keeps it. A
 * queue saved before the end was kept gets it now, and it is saved. Returns the queue with its end.
 */
export function withNightEnd(saved: SavedQueue, paths: Pick<RunPaths, "queue">, date: string, hm: string, now: Date): SavedQueue & { endAt: string } {
  if (saved.endAt !== undefined && !Number.isNaN(Date.parse(saved.endAt))) return { ...saved, endAt: saved.endAt };
  const withEnd = { ...saved, endAt: endTime(date, hm, now).toISOString() };
  writeJson(paths.queue, withEnd);
  return withEnd;
}

/**
 * The sentence for a restart whose `--end` differs from the end saved with the night's queue, which is kept. Null when
 * the queue has no end saved yet, or the two agree.
 */
export function keptEndSentence(saved: Pick<SavedQueue, "endAt">, hm: string): string | null {
  if (saved.endAt === undefined || Number.isNaN(Date.parse(saved.endAt))) return null;
  const kept = istParts(new Date(saved.endAt)).hm;
  return kept === hm ? null : `The end saved with this night's queue, ${kept}, is kept; --end ${hm} is ignored.`;
}

/** The IST date and HH:MM of a moment. */
export function istParts(date: Date): { date: string; hm: string } {
  const iso = toIstIso(date);
  return { date: iso.slice(0, 10), hm: iso.slice(11, 16) };
}

// ---- What a night runs with ----

type InfoFlags = Pick<RunOptions, "copy" | "upstream" | "project" | "issue" | "pin">;

/** Flags first, then the environment, then what an earlier start of the same night saved. */
export function resolveInfo(io: Io, paths: RunPaths, date: string, flags: InfoFlags): RunInfo {
  const saved = readJson<Partial<RunInfo>>(paths.info) ?? {};
  const env = io.env;
  const copy = flags.copy ?? env["FRESH_BRANCH_COPY"] ?? saved.copy;
  if (!copy) throw new UsageError("The copy is not named. Give --copy owner/repo or set FRESH_BRANCH_COPY.");
  const issue = flags.issue ?? (env["FRESH_BRANCH_ISSUE"] ? Number(env["FRESH_BRANCH_ISSUE"]) : saved.issue);
  if (!issue || !Number.isInteger(issue)) throw new UsageError("The decision issue is not named. Give --issue <number> or set FRESH_BRANCH_ISSUE.");
  const pin = flags.pin ?? env["FRESH_BRANCH_PIN"] ?? saved.pin;
  if (!pin || !/^[0-9a-f]{7}$/.test(pin)) throw new UsageError("The pin is not named. Give --pin <seven characters of the commit> or set FRESH_BRANCH_PIN.");
  return {
    date,
    copy,
    upstream: flags.upstream ?? env["FRESH_BRANCH_UPSTREAM"] ?? saved.upstream ?? DEFAULT_UPSTREAM,
    project: flags.project ?? env["FRESH_BRANCH_PROJECT"] ?? saved.project ?? copy.replace("/", "_"),
    issue,
    pin,
  };
}

function itemFacts(queue: SavedQueue): ItemFacts[] {
  return queue.items.map((item) => ({ pr: item.pr, id: item.id, title: item.title, diagramType: item.diagramType, openedDate: item.createdAt.slice(0, 10) }));
}

/**
 * The context with each queued item's id, so the report knows the head tonight's queue holds. A context saved before
 * ids were kept takes them from the saved queue.
 */
export function withQueueIds(context: RunContext, queue: Pick<SavedQueue, "items"> | null): RunContext {
  if (!queue || !context.items) return context;
  const ids = new Map(queue.items.map((item) => [item.pr, item.id]));
  return { ...context, items: context.items.map((facts) => (facts.id === undefined && ids.has(facts.pr) ? { ...facts, id: ids.get(facts.pr) } : facts)) };
}

/** The merge cap this run has: what the read-back found, or the base cap. It is never carried over from an earlier run. */
function capOf(back: ReadBack | null | undefined): number {
  if (typeof back?.cap === "number") return back.cap;
  return back?.raiseCap ? BASE_MERGE_CAP + CAP_STEP : BASE_MERGE_CAP;
}

/** The facts the report needs that the ledger lacks, from what the worker saved at its first start. */
export function contextFor(date: string, queue: (SavedQueue & { outside?: string[]; onlyPr?: number }) | null, back: ReadBack | null): RunContext {
  const cap = capOf(back);
  const readDate = back?.record?.runDate;
  return {
    runId: date,
    queueTotal: queue?.total ?? 0,
    mergeCap: cap,
    mergeCapNext: cap + CAP_STEP,
    nextStartHm: "19:00",
    nextDate: dayLabel(date, 1),
    prevDate: readDate ? dayLabel(readDate) : dayLabel(date, -1),
    afterPin: 0,
    items: queue ? itemFacts(queue) : [],
    ...(queue?.outside && queue.outside.length > 0 ? { outside: [...queue.outside] } : {}),
    ...(typeof queue?.onlyPr === "number" ? { onlyPr: queue.onlyPr } : {}),
  };
}

/**
 * Reads the state of every open copy pull request once at the night start, one `gh pr view` each through the network
 * retry, and records each one changed outside Fresh Branch. Returns the sentences for tonight's report. A read that
 * still fails leaves the rest as the store has them, says so in the log, and the night runs on.
 */
export async function readCopyPrs(store: Pick<CheckpointStore, "list" | "load" | "save">, tools: ToolRunner, copy: string, io: Pick<Io, "now" | "sleep" | "err">, logPath: string): Promise<string[]> {
  const clock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
  const log = (line: string): void => {
    io.err(line);
    appendFileSync(logPath, `${line}\n`, "utf8");
  };
  const view = (prNumber: number) =>
    retryTransient(async () => parseCopyPrView(await tools("gh", copyPrViewArgs(copy, prNumber))), clock, STARTUP_NETWORK_LIMIT_MS, (waitMs, error) =>
      log(waitSentence(`The read of copy pull request #${prNumber}`, waitMs, error)),
    );
  const done = await checkCopyPrs(store, view, () => io.now());
  if (done.failed !== undefined) log(`The copy pull requests could not all be read from GitHub, so the rest keep what the store says: ${message(done.failed)}`);
  for (const sentence of done.sentences) appendFileSync(logPath, `${sentence}\n`, "utf8");
  return done.sentences;
}

/** What the worker saves at its first start: the queue, the read-back and what GitHub said about the copy pull requests. */
type SavedNight = SavedQueue & { readBack: ReadBack; outside?: string[]; onlyPr?: number };

// ---- report ----

/**
 * What the checkpoint store held when the night of these lines ended: every night's work, for the report. The store is
 * `<root>/state`, beside the `runs` folder that holds the night. Records written after the night's last line (plus a
 * minute) are left out, so a report rendered again later says what it said that morning.
 */
export function storedAtEnd(paths: Pick<RunPaths, "dir">, lines: readonly LedgerLine[]): StoredItem[] {
  const dir = stateDir(resolve(paths.dir, "..", ".."));
  if (!existsSync(dir)) return [];
  const last = Math.max(...lines.map((line) => Date.parse(line.t)).filter((ms) => !Number.isNaN(ms)));
  try {
    const given = readGiven(readText(join(dir, GIVEN_DECISIONS_FILE)));
    return storedItems(fileCheckpointStore(dir), Number.isFinite(last) ? last + 60_000 : undefined, given);
  } catch {
    // A store that cannot be read leaves the report to tonight's ledger alone; the night's log already says why.
    return [];
  }
}

function buildReport(paths: RunPaths, date: string, stripUrl: string | null): { lines: LedgerLine[]; summary: LedgerSummary; issue: Issue } {
  const lines = readLedger(readText(paths.ledger));
  if (lines.length === 0) throw new UsageError(`There is no ledger for ${date} at ${paths.ledger}, so there is nothing to report.`);
  const saved = readJson<SavedNight>(paths.queue);
  const known = withQueueIds(readJson<RunContext>(paths.context) ?? contextFor(date, saved, saved?.readBack ?? null), saved);
  // The timer's own file says when the plug could not be pulled; the ledger never hears of it.
  const notPulled = plugNotPulled(readText(paths.witness));
  const context = notPulled === undefined ? known : { ...known, plugNotPulled: notPulled };
  const summary = summarise(lines, context, storedAtEnd(paths, lines));
  return { lines, summary, issue: renderIssue(summary, { stripUrl }) };
}

/**
 * Writes `report.md` and `strip.svg` from the ledger. The report in the run folder links the picture `strip.png` only when
 * that file is there, else `strip.svg`.
 */
export function writeReport(paths: RunPaths, date: string): { reportPath: string; stripPath: string; lines: number } {
  const { lines, summary, issue } = buildReport(paths, date, existsSync(paths.stripPng) ? "strip.png" : "strip.svg");
  writeFileSync(paths.report, `# ${issue.title}\n\n${issue.body}\n`, "utf8");
  writeFileSync(paths.strip, renderStrip(stripSummaryFrom(lines, summary), { width: 1280, ruler: true, footer: true }), "utf8");
  return { reportPath: paths.report, stripPath: paths.strip, lines: lines.length };
}

/**
 * The Clerk's last step: replaces the body of the decision issue on the copy with the report, looking first, and then
 * saves `<root>/state/last-report.json` with every box the report offered and, for each merge box, the head of its
 * pull request, so the next run can tell which ticks are real.
 */
export async function postReport(io: Io, paths: RunPaths, info: RunInfo, stripUrl: string | null = null): Promise<{ posted: boolean; sentence: string }> {
  // The picture is an absolute link to the pushed run folder; without one the picture is left out.
  const { summary, issue } = buildReport(paths, info.date, stripUrl);
  const roots = localRootsOf(io);
  const tools = toolRunner(io.exec, workDirOf(io), roots);
  const git = gitOps(tools, { repo: info.copy, roots });
  const heads = new Map<number, string>();
  for (const box of summary.boxes) {
    if (box.kind !== "merge" || box.pr === null) continue;
    const copyPr = await git.findPrByHead(`port/${box.pr}`);
    if (copyPr?.headSha) heads.set(box.pr, copyPr.headSha);
  }
  // The issue goes through the same two steps as a pull request body. The copy's own pull requests are written `#8123`, so those numbers stay.
  const body = cleanOutgoing(scrubLocal(issue.body, roots), { keepNumbers: true });
  const done = await postReportOnce(issueOps(tools, { repo: info.copy }), info.issue, body);
  const root = io.env["FRESH_BRANCH_ROOT"] ?? io.root;
  writeLastReport(root, lastReportFrom(summary, info.date, heads));
  // A new report under a run id that was used before is a fresh body, so its ticks count once.
  clearConsumed(root, summary.runId);
  return { posted: done.posted, sentence: done.sentence };
}

/** The size the SVG says it is, as the picture is drawn at that size; null with the reason when it cannot be read. */
function pictureSize(svgPath: string): { size: { width: number; height: number } | null; reason: string } {
  let svg: string;
  try {
    svg = readFileSync(svgPath, "utf8");
  } catch (error) {
    return { size: null, reason: `the strip could not be read (${message(error)})` };
  }
  const size = svgSize(svg);
  return { size, reason: "the strip names no width and height, and no viewBox" };
}

/**
 * Renders `strip.png` from `strip.svg` with headless Chrome, at the SVG's own size and with a time limit. Returns whether the
 * file is there. When it is not (Chrome missing, failed, too slow, or no file written) one sentence says why, in run.log and
 * on stderr; the report then carries no picture of its own and the issue none at all. A picture of an earlier try is removed first.
 */
export async function writeStripPng(io: Io, paths: RunPaths): Promise<boolean> {
  rmSync(paths.stripPng, { force: true });
  const reason = await renderFailure(io, paths);
  if (reason === null) return true;
  const sentence = `The picture of the strip was not made, so the report has none: ${reason}`;
  appendFileSync(paths.log, `${sentence}\n`, "utf8");
  io.err(sentence);
  return false;
}

/** Why the picture could not be made, or null once it is. */
async function renderFailure(io: Io, paths: RunPaths): Promise<string | null> {
  const { size, reason } = pictureSize(paths.strip);
  if (size === null) return `${reason}.`;
  const [program, ...args] = pngCommand(paths.strip, paths.stripPng, size.width, size.height);
  const run = await io.exec(program!, args, { cwd: paths.dir, timeoutMs: PNG_TIMEOUT_MS });
  if (run.timedOut) return `Chrome did not finish within ${PNG_TIMEOUT_MS / 1000} seconds.`;
  if (run.code === 127) return `Chrome is not installed at ${CHROME_PATH}.`;
  if (run.code !== 0) return `Chrome stopped with code ${run.code}: ${firstLineOf(run.stderr) || "it gave no reason"}.`;
  if (!existsSync(paths.stripPng)) return "Chrome finished but wrote no file.";
  return null;
}

function firstLineOf(text: string): string {
  return (text.trim().split("\n")[0] ?? "").trim().replace(/\.$/, "");
}

/** The report and the strip, and then the strip's picture. A report that was written before the picture now links it. */
export async function writeReportWithPicture(io: Io, paths: RunPaths, date: string): Promise<{ done: ReturnType<typeof writeReport>; picture: boolean }> {
  rmSync(paths.stripPng, { force: true });
  const done = writeReport(paths, date);
  const picture = await writeStripPng(io, paths);
  if (picture) writeReport(paths, date);
  return { done, picture };
}

export async function reportCommand(cmd: Extract<Command, { name: "report" }>, io: Io): Promise<number> {
  const paths = runPaths(io.root, cmd.date);
  const { done, picture } = await writeReportWithPicture(io, paths, cmd.date);
  io.out(`Wrote ${done.reportPath}, ${done.stripPath}${picture ? ` and ${paths.stripPng}` : ""} from ${done.lines} ledger lines.`);
  return 0;
}

// ---- judge-replay ----

export async function judgeCommand(cmd: Extract<Command, { name: "judge-replay" }>, io: Io): Promise<number> {
  const dir = resolve(io.root, cmd.dir);
  const paths = runPathsIn(dir);
  const date = basename(dir);
  const lines = readLedger(readText(paths.ledger));
  if (lines.length === 0) throw new UsageError(`The folder ${cmd.dir} holds no ledger, so there is nothing to replay.`);
  const saved = readJson<Partial<RunInfo>>(paths.info) ?? {};
  const copy = cmd.copy ?? saved.copy;
  if (!copy) throw new UsageError("The copy is not named. Give --copy owner/repo, or keep run.json in the run folder.");
  const project = cmd.project ?? saved.project ?? copy.replace("/", "_");
  const queue = readJson<SavedNight>(paths.queue);
  const context = readJson<RunContext>(paths.context) ?? contextFor(date, queue, queue?.readBack ?? null);
  const report = await judgeReplay({ lines, context, copy, project }, io.getJson, sonarFetchJson(io.getJson));
  io.out(formatJudge(report));
  return report.mismatches > 0 ? 1 : 0;
}

// ---- verify ----

/** The newest run folder's saved settings, or null when no night has run. */
export function latestInfo(root: string): RunInfo | null {
  const runs = join(root, "runs");
  if (!existsSync(runs)) return null;
  const dates = readdirSync(runs).filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort().reverse();
  for (const date of dates) {
    const info = readJson<RunInfo>(runPaths(root, date).info);
    if (info) return info;
  }
  return null;
}

/** The folders of this machine that never go out in a text: the root, the worktrees folder and the home folder. */
export function localRootsOf(io: Io): LocalRoots {
  const home = io.env["HOME"] ?? homedir();
  return {
    root: io.env["FRESH_BRANCH_ROOT"] ?? io.root,
    worktrees: io.env["FRESH_BRANCH_WORKTREES"] ?? join(home, "fresh-branch-worktrees"),
    home,
  };
}

function workDirOf(io: Io): string {
  return io.env["FRESH_BRANCH_WORKDIR"] ?? join(io.env["FRESH_BRANCH_ROOT"] ?? io.root, "copy");
}

export async function verifyCommand(cmd: Extract<Command, { name: "verify" }>, io: Io): Promise<number> {
  const info = latestInfo(io.root);
  if (!info) throw new UsageError("No run folder holds a run.json, so there is no pin to test against.");
  const workDir = workDirOf(io);
  const branch = `port/${cmd.pr}`;
  const git = async (cwd: string, ...args: string[]): Promise<string> => {
    const result = await io.exec("git", gitArgs(args), { cwd });
    if (result.code !== 0) throw new Error(`git ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim().split("\n")[0] ?? ""}`.trim());
    return result.stdout;
  };

  const changed = (await git(workDir, "diff", "--name-only", info.pin, branch)).split("\n").map((p) => p.trim());
  const specs = changed.filter((path) => /\.spec\.ts$/.test(path));
  if (specs.length === 0) {
    io.err(`The branch ${branch} changes no spec file against the pin ${info.pin}, so there is no test to run.`);
    return 1;
  }
  const portSha = (await git(workDir, "rev-parse", branch)).trim();
  const [program = "vitest", ...fixed] = DEFAULT_TEST_COMMAND;
  const base = mkdtempSync(join(tmpdir(), "fresh-branch-verify-"));
  const pinDir = join(base, "pin");
  const portDir = join(base, "port");
  try {
    await git(workDir, "worktree", "add", "--detach", pinDir, info.pin);
    await git(workDir, "worktree", "add", "--detach", portDir, portSha);
    // The proof is the port's spec files laid over the untouched pin.
    for (const spec of specs) {
      const text = await git(workDir, "show", `${branch}:${spec}`);
      mkdirSync(dirname(join(pinDir, spec)), { recursive: true });
      writeFileSync(join(pinDir, spec), text, "utf8");
    }
    const onPin = await io.exec(program, [...fixed, ...specs], { cwd: pinDir });
    const onPort = await io.exec(program, [...fixed, ...specs], { cwd: portDir });
    const word = (code: number): string => (code === 0 ? "passes" : code === 127 ? "could not run" : "fails");
    io.out(`Pull request ${cmd.pr}: ${specs.length} spec ${specs.length === 1 ? "file" : "files"} run through the injected runner.`);
    io.out(`On the pin ${info.pin}: the test ${word(onPin.code)} (exit code ${onPin.code}).`);
    io.out(`On ${branch} at ${portSha.slice(0, 7)}: the test ${word(onPort.code)} (exit code ${onPort.code}).`);
    const expected = onPin.code !== 0 && onPin.code !== 127 && onPort.code === 0;
    io.out(expected ? "It fails on the pin and passes on the port, as recorded." : "It does not fail on the pin and pass on the port.");
    return expected ? 0 : 1;
  } finally {
    for (const dir of [pinDir, portDir]) await io.exec("git", ["worktree", "remove", "--force", dir], { cwd: workDir });
    rmSync(base, { recursive: true, force: true });
  }
}

// ---- the worker ----

function ledgerLine(t: string, superstep: number, kind: LedgerLine["kind"], role: LedgerLine["role"], sentence: string, data: Record<string, unknown>): LedgerLine {
  return { t, leg: "run", superstep, kind, role, item: null, sentence, loud: kind === "readback", data };
}

/** Intake's first lines of the night: the read-back and each refusal. Written once. */
function writeIntakeLines(ledger: ReturnType<typeof ledgerWithLog>, date: string, saved: SavedNight, now: Date): void {
  const earlier = readLedger(ledger.read());
  if (earlier.some((line) => line.kind === "readback")) return;
  const t = toIstIso(now);
  const back = saved.readBack;
  let step = Math.max(0, ...earlier.filter((l) => l.leg === "run").map((l) => l.superstep));
  const ignored = back.record?.ignored ?? [];
  const notes = back.notes ?? [];
  const next = (): number => {
    step += 1;
    return step;
  };
  if (back.unread) {
    // The decision issue could not be read: one line says so, and the ticks wait for the next night.
    const readDate = dayLabel(back.unread.runDate);
    const sentence = unreadSentence(back.unread.runDate, back.unread.reason);
    appendLine(ledger, ledgerLine(t, next(), "readback", "Intake", `Read back: ${sentence}`, { prev: readDate, ticked_read: 0, ticks_offered: back.ticksOffered, tick_time: null, ignored: 0, unread: sentence }));
  } else if (back.record?.runId) {
    const readDate = back.record.runDate ? dayLabel(back.record.runDate) : dayLabel(date, -1);
    appendLine(ledger, ledgerLine(t, next(), "readback", "Intake", `Read back: ${back.tickedRead} of ${back.ticksOffered} ticked on the ${readDate} report at ${back.tickTime}.${notes.map((n) => ` ${n}`).join("")}`, { prev: readDate, ticked_read: back.tickedRead, ticks_offered: back.ticksOffered, tick_time: back.tickTime, ignored: ignored.length, ...(notes.length > 0 ? { notes } : {}) }));
  } else {
    // No report was ever recorded, so there is none to name.
    appendLine(ledger, ledgerLine(t, next(), "readback", "Intake", "Read back: no earlier report.", { prev: null, ticked_read: 0, ticks_offered: 0, tick_time: null, ignored: ignored.length }));
  }
  for (const tick of ignored) {
    appendLine(ledger, { ...ledgerLine(t, next(), "readback.ignored", "Intake", `Ignored the tick on box ${tick.marker}. ${tick.reason}`, { marker: tick.marker, login: tick.login, time: tick.time, reason: tick.reason }), loud: false });
  }
  for (const refused of saved.refused) {
    appendLine(ledger, ledgerLine(t, next(), "intake.refused", "Intake", `${refused.pr}: refused. ${refusalSentence(refused.reason)}`, { pr: refused.pr, reason: refused.reason }));
  }
}

const EMPTY_BACK: ReadBack = {
  tickedRead: 0,
  ticksOffered: 0,
  tickTime: "00:00",
  merges: [],
  ticks: { prs: [], oneRunBox: false },
  raiseCap: false,
  cap: BASE_MERGE_CAP,
  ownMergesTime: null,
  retries: [],
  portAnyway: [],
  answers: [],
  record: { runId: null, runDate: null, owner: null, offered: [], ticked: [], ignored: [], actions: [] },
};

/**
 * The read-back of a night whose decision issue could not be read: no tick counts, and the report names the report
 * whose ticks wait for the next night, and why.
 */
export function unreadBack(last: LastReport | null, reason: string): ReadBack {
  if (!last) return { ...EMPTY_BACK, unread: null };
  return {
    ...EMPTY_BACK,
    ticksOffered: last.offered.length,
    unread: { runDate: last.runDate, reason },
    record: { ...EMPTY_BACK.record, runDate: last.runDate, offered: last.offered },
  };
}

/** The read-back line's sentence when the ticks of the report from `runDate` could not be read. */
export function unreadSentence(runDate: string, reason: string): string {
  return `The ticks on the ${dayLabel(runDate)} report could not be read: ${withoutStop(reason)}. They count next night.`;
}

/** What the supervisor starts: one run of the worker, which ends when the queue is done or the end time passes. */
export async function workerCommand(cmd: Extract<Command, { name: "worker" }>, io: Io): Promise<number> {
  const root = io.env["FRESH_BRANCH_ROOT"] ?? io.root;
  const paths = runPaths(root, cmd.date);
  mkdirp(paths.dir);
  const info = resolveInfo(io, paths, cmd.date, cmd);
  writeJson(paths.info, info);
  const ledger = ledgerWithLog(paths);
  recordKills(ledger, readText(paths.deaths), readText(paths.witness), io.now());

  const workDir = workDirOf(io);
  const roots = localRootsOf(io);
  const tools = toolRunner(io.exec, workDir, roots);
  const reader = ghReader(ghCommandRunner(tools));
  // The copy's own origin, unless a drill names the repository to push to: then git reads and writes that URL.
  const remote = io.env["FRESH_BRANCH_REMOTE"] ?? "origin";
  const git = gitOps(tools, { repo: info.copy, remote, roots });
  const token = io.env["SONAR_TOKEN"];
  if (!token) io.err("SONAR_TOKEN is not set, so SonarQube is read without a token.");
  const sonar = sonarClient(sonarFetchJson(io.getJson, token));

  // Whole-night causes are found first, at every start, a restart after a kill included. A network failure (or an
  // expired gh token) is tried again, 30 s doubling to 5 min, for up to 10 minutes; anything else, such as the
  // repository not being found or permission denied, ends the night here at once, with code 1.
  try {
    const startClock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
    const onWait = (what: string) => (waitMs: number, error: unknown) => {
      const line = waitSentence(what, waitMs, error);
      io.err(line);
      appendFileSync(paths.log, `${line}\n`, "utf8");
    };
    await retryTransient(() => tools("gh", ["auth", "status"]), startClock, STARTUP_NETWORK_LIMIT_MS, onWait("The start-up check of GitHub"));
    await retryTransient(() => tools("git", ["ls-remote", remote, "HEAD"]), startClock, STARTUP_NETWORK_LIMIT_MS, onWait("The start-up check of git"));
  } catch (error) {
    io.err(`GitHub or git could not be used at start-up, so the night cannot run: ${message(error)}`);
    return 1;
  }
  // The copy's default branch is the base of every ref, pull request, merge and SonarQube read. It is read once and kept
  // with the night's queue, so a restart reuses it. A night that cannot read it stops here.
  let baseBranch: string;
  try {
    let kept: string | undefined;
    try {
      kept = readJson<SavedQueue>(paths.queue)?.baseBranch;
    } catch {
      // A queue that cannot be read is reported below, where it is read for the night.
    }
    if (kept !== undefined && kept !== "") {
      baseBranch = kept;
    } else {
      const startClock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
      const onWait = (waitMs: number, error: unknown): void => {
        const line = waitSentence("The read of the copy's default branch", waitMs, error);
        io.err(line);
        appendFileSync(paths.log, `${line}\n`, "utf8");
      };
      baseBranch = await retryTransient(() => readDefaultBranch(ghCommandRunner(tools), info.copy), startClock, STARTUP_NETWORK_LIMIT_MS, onWait);
    }
  } catch (error) {
    io.err(`The default branch of ${info.copy} could not be read, so the night cannot run: ${message(error)}`);
    return 1;
  }
  // The base copy's dependencies are installed and its test runner checked before any item is touched.
  try {
    await prepareBaseCopy(tools, workDir, existsSync);
  } catch (error) {
    io.err(message(error));
    return 1;
  }
  // Mermaid's own file map is read from the copy before any item is touched; without it the night does not start.
  let fileMap: FileMapRow[];
  try {
    fileMap = loadFileMap(workDir, (path) => readText(path) || null);
  } catch (error) {
    io.err(message(error));
    return 1;
  }
  appendFileSync(paths.log, `${fileMapRowsSentence(fileMap.length)}\n`, "utf8");
  // Tirion keeps a code index for every worktree path it has worked in. The ones idle for seven days go once, at the start of the night.
  await cleanTirionStorage(shellFrom(io.exec), workDir, "all-workspaces", (line) => appendFileSync(paths.log, `${line}\n`, "utf8"));

  const checkpoints = fileCheckpointStore(stateDir(root));
  try {
    let saved = readJson<SavedNight>(paths.queue);
    if (!saved) {
      // The cutoff is the day the pin was committed, never the day of the run.
      const rule = { pinDate: await pinDateOf(tools, info.pin, io.env), sweepLogins: (io.env["FRESH_BRANCH_SWEEP_LOGINS"] ?? "").split(",").filter((s) => s !== "") };
      // What the last report offered is read before the queue is built; its boxes keep their pull requests in the queue.
      const last = readLastReport(root);
      const live = await buildQueue(reader, info.upstream, info.pin, rule, cmd.onlyPr, (ms) => io.sleep(ms));
      const queue = cmd.onlyPr === undefined ? await carryOffered(reader, info.upstream, info.pin, rule, last, live) : live;
      if (last && queue.items.length > live.items.length) {
        const kept = queue.items.slice(live.items.length).map((item) => item.pr);
        appendFileSync(paths.log, `Kept ${kept.length} pull ${kept.length === 1 ? "request" : "requests"} the ${last.runDate} report offered: ${kept.join(", ")}.\n`, "utf8");
      }
      for (const item of queue.items) {
        if (item.mergeableUnknown) appendFileSync(paths.log, `${mergeableUnknownSentence(item.pr)}\n`, "utf8");
      }
      let back = EMPTY_BACK;
      let readDone: string[] = [];
      try {
        const config = { copy: info.copy, upstream: info.upstream, project: info.project, issue: info.issue, pin: info.pin };
        const deps = { tools, reader, git, sonar, history: ghIssueHistory(ghCommandRunner(tools)), store: checkpoints, items: queue.items, last, consumed: readConsumed(root), unread: readUnread(root) };
        // A network failure is tried again for up to 10 minutes, as the start-up checks are.
        const clock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
        const onWait = (waitMs: number, error: unknown): void => {
          const line = waitSentence("The read-back of the decision issue", waitMs, error);
          io.err(line);
          appendFileSync(paths.log, `${line}\n`, "utf8");
        };
        back = await retryTransient(() => readBack(config, deps), clock, STARTUP_NETWORK_LIMIT_MS, onWait);
        // The owner's retries start fresh once, here, before the read-back is saved, so a restart never wipes a night's progress.
        for (const pr of back.retries) resetAttempts(checkpoints, pr);
        // A port-anyway on an item whose last port ended NEEDS_DECISION is the owner's answer: the item's next round starts.
        portAgainForAnswers(checkpoints, queue.items, back.portAnyway.filter((pr) => !back.retries.includes(pr)));
        writeJson(paths.readback, back.record);
        readDone = [...(back.record.runId === null ? [] : [back.record.runId]), ...(back.record.alsoRead ?? [])];
      } catch (error) {
        // The night runs without ticks. The report's ticks are not used up: the next read-back finds them in the issue's
        // edit history, since the next report replaces the body.
        const reason = withoutStop(firstSentence(error));
        io.err(`The decision issue could not be read, so the night runs without ticks: ${message(error)}`);
        back = unreadBack(last, reason);
        if (last) markUnread(root, last);
        writeJson(paths.readback, back.record);
      }
      // The end is worked out once, here, and saved with the queue: a restart reuses it. The copy pull requests are read
      // by the night itself, once its merges are recorded.
      saved = { ...queue, baseBranch, readBack: back, ...(cmd.onlyPr !== undefined ? { onlyPr: cmd.onlyPr } : {}), endAt: endTime(cmd.date, cmd.end, io.now()).toISOString() };
      writeJson(paths.queue, saved);
      // The report's ticks are used up once this run has read them and saved what it did, whether or not the next report is posted.
      for (const runId of readDone) markConsumed(root, runId);
      clearUnread(root, readDone);
    }
    if (saved.baseBranch === undefined) {
      // A queue saved before the base branch was kept gets it now.
      saved = { ...saved, baseBranch };
      writeJson(paths.queue, saved);
    }
    const kept = keptEndSentence(saved, cmd.end);
    if (kept !== null) {
      io.out(kept);
      appendFileSync(paths.log, `${kept}\n`, "utf8");
    }
    saved = { ...saved, ...withNightEnd(saved, paths, cmd.date, cmd.end, io.now()) };
    const endAt = new Date(saved.endAt!);
    if (!existsSync(paths.context)) writeJson(paths.context, contextFor(cmd.date, saved, saved.readBack));
    writeIntakeLines(ledger, cmd.date, saved, io.now());

    // A Tirion call the killed worker left behind is waited for before any new call starts, then adopted or counted as lost.
    const journal = fileJournal(join(stateDir(root), "tirion"));
    const clock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
    const orphans = await resolveOrphans({
      journal,
      checkpoints,
      ledger,
      table: io.processes ?? nodeProcessTable(),
      clock,
      exists: existsSync,
      readFile: (path) => readText(path) || null,
      log: (line) => appendFileSync(paths.log, `${line}\n`, "utf8"),
      waitMin: orphanWaitMin(io.env),
    });

    const crew = buildCrew(
      {
        copy: info.copy,
        upstream: info.upstream,
        project: info.project,
        issue: info.issue,
        pin: info.pin,
        baseBranch,
        workDir,
        worktrees: roots.worktrees,
        localRoots: roots,
        prompts: paths.prompts,
        runDir: paths.dir,
        remote,
        // Decision ids given to ports are kept with the other state, so every night sees them.
        decisionsFile: join(stateDir(root), GIVEN_DECISIONS_FILE),
        testCommand: [...DEFAULT_TEST_COMMAND],
        fileMap,
        model: io.env["FRESH_BRANCH_MODEL"] ?? DEFAULT_MODEL,
        timeoutSec: 1800,
        stopTirionAtMs: endAt.getTime() + TIRION_GRACE_AFTER_END_MS,
      },
      { tools, shell: shellFrom(io.exec), tirion: io.tirion ?? tirionSpawnFrom(io.exec), journal, adopted: orphans.adopted, now: () => io.now(), sonar, writeFile: (path, text) => writeFileSync(path, text, "utf8"), readFile: (path) => readText(path) || null, makeDir: mkdirp, platform: io.platform, log: (line) => appendFileSync(paths.log, `${line}\n`, "utf8"), merged: (id) => itemMerged(checkpoints, id) },
    );
    const back = saved.readBack;
    let night: SavedNight = saved;
    /** What GitHub says about the copy pull requests, read once the night's merges are recorded, kept with the queue and the context. */
    const copyPrsNow = async (): Promise<void> => {
      const sentences = await readCopyPrs(checkpoints, tools, info.copy, io, paths.log);
      if (sentences.length === 0) return;
      const outside = [...new Set([...(night.outside ?? []), ...sentences])];
      night = { ...night, outside };
      writeJson(paths.queue, night);
      const known = readJson<RunContext>(paths.context);
      if (known) writeJson(paths.context, { ...known, outside });
    };
    const mergeConfig = { copy: info.copy, upstream: info.upstream, project: info.project, issue: info.issue, pin: info.pin };
    const summary = await runNight(
      {
        crew,
        store: checkpoints,
        ledger,
        clock,
        log: (line) => appendFileSync(paths.log, `${line}\n`, "utf8"),
        ownMergeTick: (item) => ownMergeTick(mergeConfig, { git, sonar, store: checkpoints }, item, back.ownMergesTime ?? ""),
        readCopyPrs: copyPrsNow,
      },
      { items: saved.items, merges: back.merges, ticks: back.ticks, mergeCap: capOf(back), portAnyway: back.portAnyway ?? [], retries: back.retries ?? [], answers: back.answers ?? [], endAt, stopNewPortsMin: 30 },
    );
    const context = readJson<RunContext>(paths.context) ?? contextFor(cmd.date, saved, saved.readBack);
    const notReached = summary.notReached.map((id) => saved.items.find((item) => item.id === id)?.pr).filter((pr): pr is number => pr !== undefined);
    writeJson(paths.context, { ...context, notReached });
    io.out(`The night ended: ${summary.legsRun.length} legs run, ${summary.merged} merged, ${summary.parked.length} parked, ${notReached.length} not reached.`);
    return 0;
  } catch (error) {
    io.err(`The worker stopped: ${message(error)}`);
    return 1;
  }
}

// ---- run ----

function workerArgs(cmd: Extract<Command, { name: "run" }>, info: RunInfo): string[] {
  const args = ["worker", "--date", cmd.date, "--end", cmd.end, "--copy", info.copy, "--upstream", info.upstream, "--project", info.project, "--issue", String(info.issue), "--pin", info.pin];
  if (cmd.onlyPr !== undefined) args.push("--only-pr", String(cmd.onlyPr));
  return args;
}

/** The kill timer's own process: it watches the ledger and kills the worker that runs at that moment, once, before `killBefore`. */
function timerArgs(cmd: Extract<Command, { name: "run" }>, since: Date): string[] {
  return ["timer", "--date", cmd.date, "--kill-on", cmd.killOn ?? "", "--kill-before", cmd.killBefore ?? "", "--since", toIstIso(since)];
}

/** What the timer needs from the machine: the run folder's worker id, the process table and the ledger, read when asked. */
function timerDeps(io: Io, paths: RunPaths): TimerDeps & StepWatch {
  const table = io.processes ?? nodeProcessTable();
  return {
    kill: (pid, signal) => io.kill(pid, signal),
    append: (path, text) => appendFileSync(path, text, "utf8"),
    now: () => io.now(),
    readLedger: () => readText(paths.ledger),
    sleep: (ms) => io.sleep(ms),
    workerPid: () => parseWorkerPid(readText(paths.workerPid) || null),
    commandOf: (pid) => {
      const info = table.inspect(pid);
      return info === "unknown" ? undefined : (info?.command ?? null);
    },
    program: io.program,
  };
}

/** The sentence for the end of a kill try: what was killed, or why the plug was not pulled. */
function killSentence(witness: { killed: boolean; reason?: string; pid: number | null; step: string; kill_hms: string }, witnessPath: string): string {
  if (!witness.killed) return `The plug was not pulled: ${witness.reason ?? "the reason was not written"}. The timer wrote its own record in ${witnessPath}.`;
  return `Killed the worker ${witness.pid} at ${witness.step} at ${witness.kill_hms} IST. The timer wrote its own record in ${witnessPath} after the kill.`;
}

/**
 * What the timer process does: waits for the first step of the kind that starts at or after `since` and before the
 * deadline, then reads the id of the worker the supervisor started last, checks that it is alive and is this program's
 * worker, and sends `kill -9` to it. Its witness line is written after the kill was made; a kill that could not be made is
 * a witness line that says so. It reads the ledger and writes only its own witness file. It kills once.
 */
export async function timerCommand(cmd: Extract<Command, { name: "timer" }>, io: Io): Promise<number> {
  const paths = runPaths(io.root, cmd.date);
  mkdirp(paths.dir);
  const now = io.now();
  const deadline = endTime(cmd.date, cmd.killBefore, now);
  const witness = await killAtStep(timerDeps(io, paths), paths.witness, KILL_STEPS[cmd.killOn]!, {
    pollMs: 500,
    timeoutMs: deadline.getTime() - now.getTime(),
    since: cmd.since ? new Date(cmd.since) : now,
  });
  if (!witness) {
    io.out(`No ${cmd.killOn} step started before ${cmd.killBefore}, so the worker was not killed.`);
    return 0;
  }
  io.out(killSentence(witness, paths.witness));
  return witness.killed ? 0 : 1;
}

/**
 * At the end of the run: the evidence of each leg run of the night from `omega workflow evidence`, written to
 * `<run folder>/omega/`. A run that Omega cannot show costs one sentence in run.log and the others are still written.
 */
export async function writeNightEvidence(io: Io, paths: RunPaths): Promise<void> {
  const log = (line: string): void => appendFileSync(paths.log, `${line}\n`, "utf8");
  try {
    const store = fileCheckpointStore(stateDir(io.env["FRESH_BRANCH_ROOT"] ?? io.root));
    const legs = legRunsOf(readLedger(readText(paths.ledger)), store.list());
    const outDir = join(paths.dir, "omega");
    const done = await writeEvidence(
      { exec: io.exec, makeDir: mkdirp, writeFile: (path, text) => writeFileSync(path, text, "utf8"), log },
      { omega: omegaBinary(io.env), runStorePath: resolve(store.runStorePath), outDir, legs, timeoutMs: 120_000 },
    );
    if (done.written.length > 0) io.out(`Wrote Omega's evidence for ${done.written.length} leg ${done.written.length === 1 ? "run" : "runs"} in ${outDir}.`);
  } catch (error) {
    log(`Omega's evidence could not be collected: ${withoutStop(message(error))}.`);
  }
}

/** The supervisor: starts the worker and starts it again each time it dies, then writes the report. */
export async function runCommand(cmd: Extract<Command, { name: "run" }>, io: Io): Promise<number> {
  const paths = runPaths(io.root, cmd.date);
  mkdirp(paths.dir);
  const info = resolveInfo(io, paths, cmd.date, cmd);
  writeJson(paths.info, info);
  const args = workerArgs(cmd, info);
  // Every worker the supervisor starts gets its own `caffeinate -w <pid>`, which ends with that worker. Only the Mac has it.
  if (io.platform !== "darwin") {
    appendFileSync(paths.log, `This machine is not a Mac, so it is not kept awake and may sleep during the night.\n`, "utf8");
  }
  // The kill timer is a process of its own, started next to the first worker. It kills that worker once and ends.
  let timer: WorkerHandle | null = null;
  let timerEnded = false;
  const result = await supervise(
    {
      start: () => io.startWorker(args, {}),
      started: (handle, restarts) => {
        // The timer reads this file when it kills, so it always names the worker that runs now.
        writeWorkerPid(paths, handle.pid);
        if (io.platform === "darwin") io.keepAwake(handle.pid);
        if (restarts === 0 && cmd.killOn !== undefined && cmd.killBefore !== undefined) {
          timer = io.startTimer(timerArgs(cmd, io.now()), {});
          void timer.exited.then(() => {
            timerEnded = true;
          });
          appendFileSync(paths.log, `The kill timer will stop the running worker when the first ${cmd.killOn} step starts before ${cmd.killBefore}.\n`, "utf8");
        }
      },
      now: () => io.now(),
      sleep: (ms) => io.sleep(ms),
      log: (line) => {
        appendFileSync(paths.supervisorLog, `${line}\n`, "utf8");
        io.out(line);
      },
      recordDeath: (death) => appendFileSync(paths.deaths, `${JSON.stringify(death)}\n`, "utf8"),
    },
    { maxRestarts: 20, restartDelayMs: 2000 },
  );
  // A timer that did not fire is stopped with the night.
  const leftOver = timer as WorkerHandle | null;
  if (leftOver && !timerEnded) {
    try {
      io.kill(leftOver.pid, "SIGKILL");
    } catch {
      // The timer ended on its own.
    }
  }
  const hasLedger = existsSync(paths.ledger);
  if (hasLedger) await writeNightEvidence(io, paths);
  // The picture of the strip is rendered here too, so it is in the run folder that is scrubbed, scanned and pushed.
  let hasPicture = false;
  if (hasLedger) hasPicture = (await writeReportWithPicture(io, paths, cmd.date)).picture;
  // The run folder is pushed first, so the issue can link to the picture on the run branch. Everything that writes into the
  // folder happens before the scrub and the scan below, which are the last step before the commit.
  let published = true;
  let selfRepo: string | null = null;
  let selfBranch: string | null = null;
  if (hasLedger) {
    try {
      const self = selfRepoOf(io.env);
      selfRepo = self;
      // The run folder's pull request goes to the self repository's own default branch, read the same way as the copy's.
      const startClock = { now: () => io.now(), sleep: (ms: number) => io.sleep(ms) };
      const onWait = (waitMs: number, error: unknown): void => {
        const line = waitSentence("The read of the default branch of the program's own repository", waitMs, error);
        io.err(line);
        appendFileSync(paths.log, `${line}\n`, "utf8");
      };
      selfBranch = await retryTransient(() => readDefaultBranch(ghCommandRunner(toolRunner(io.exec, io.root)), self), startClock, STARTUP_NETWORK_LIMIT_MS, onWait);
    } catch (error) {
      published = false;
      io.err(`The run folder ${paths.dir} could not be committed and opened as a pull request: ${message(error)}`);
    }
  }
  // Prompt files, logs and the report hold folders of this machine. They are written as words before the scan and the push.
  const roots = localRootsOf(io);
  scrubFolder(paths.dir, roots);
  if (io.root !== roots.root) scrubFolder(paths.dir, { ...roots, root: io.root });
  // Before anything leaves the machine, the whole run folder is read for secrets. A hit stops the night's wrap-up here.
  const hits = scanFolder(paths.dir);
  if (hits.length > 0) {
    for (const hit of hits) appendFileSync(paths.log, `${hitSentence(hit)}\n`, "utf8");
    io.err(`The secret scan found ${hits.length} ${hits.length === 1 ? "place" : "places"} in ${paths.dir} that look like a secret, so nothing was posted or committed. The files and lines are in ${paths.log}.`);
    return 1;
  }
  // The commit that holds the run folder, which the picture is linked by.
  let pushedSha: string | null = null;
  if (hasLedger && selfRepo !== null && selfBranch !== null) {
    try {
      const done = await publishRun(io.exec, { root: io.root, date: cmd.date, repo: selfRepo, baseBranch: selfBranch });
      for (const sentence of done.said) io.out(sentence);
      pushedSha = done.sha;
    } catch (error) {
      published = false;
      io.err(`The run folder ${paths.dir} could not be committed and opened as a pull request: ${message(error)}`);
    }
  }
  let posted = true;
  if (hasLedger) {
    try {
      // No picture, no push or no commit to name: the issue carries no picture line at all.
      const stripUrl = published && hasPicture && selfRepo !== null && pushedSha !== null ? stripUrlOf(selfRepo, cmd.date, pushedSha) : null;
      io.out((await postReport(io, paths, info, stripUrl)).sentence);
    } catch (error) {
      posted = false;
      io.err(`The report was written to ${paths.report} but could not be posted to issue ${info.issue}: ${message(error)}`);
    }
  }
  io.out(result.finished ? `The night ended after ${result.restarts.length} restarts. The report is in ${paths.report}.` : "The worker kept dying, so the night did not finish.");
  return result.finished && posted && published ? 0 : 1;
}

// ---- pull-the-plug ----

export interface PlugCounts {
  branches: number;
  pullRequests: number;
  merged: number;
  repeatedBranches: number;
  repeatedPullRequests: number;
  repeatedMerges: number;
}

/** Counts read from GitHub for the drill repo: port branches, pull requests and merges, and how many were repeated. */
export async function readPlugCounts(io: Io, target: string): Promise<PlugCounts> {
  const run = async (args: string[]): Promise<string> => {
    const result = await io.exec("gh", args, {});
    if (result.code !== 0) throw new Error(`GitHub could not be read: ${result.stderr.trim().split("\n")[0] ?? "gh failed"}`);
    return result.stdout;
  };
  const branchNames = (await run(["api", `repos/${target}/branches?per_page=100`, "--jq", ".[].name"])).split("\n").map((s) => s.trim()).filter((s) => s !== "");
  const branches = branchNames.filter((name) => name.startsWith("port/"));
  const prs = JSON.parse(await run(["pr", "list", "--repo", target, "--state", "all", "--limit", "100", "--json", "number,headRefName,state"])) as { headRefName: string; state: string }[];
  const heads = prs.map((pr) => pr.headRefName);
  const mergedHeads = prs.filter((pr) => pr.state === "MERGED").map((pr) => pr.headRefName);
  return {
    branches: branches.length,
    pullRequests: prs.length,
    merged: mergedHeads.length,
    repeatedBranches: branches.length - new Set(branches).size,
    repeatedPullRequests: heads.length - new Set(heads).size,
    repeatedMerges: mergedHeads.length - new Set(mergedHeads).size,
  };
}

/** The decision issue a drill works on, unless the target already has another one at a different number. */
export const DRILL_ISSUE = 1;

/**
 * Gets a judge's repository ready for the drill, one step at a time, each looking before it acts: the pin commit on the
 * default branch (read from GitHub; an empty repository gets it as `main`, which that first push makes the default; a
 * repository whose default branch does not hold the pin is refused), pushed normally and never forced,
 * issues turned on, and the decision issue. Returns the number of the
 * decision issue and one sentence for each step.
 */
export async function prepareDrillTarget(io: Io, target: string, pin: string): Promise<{ issue: number; said: string[] }> {
  const run = async (file: "git" | "gh", args: string[], cwd?: string): Promise<string> => {
    const result = await io.exec(file, file === "git" ? gitArgs(args) : args, cwd ? { cwd } : {});
    if (result.code !== 0) throw new Error(`The command "${file} ${args.slice(0, 3).join(" ")}" failed with code ${result.code}: ${result.stderr.trim().split("\n")[0] ?? ""}`.trim());
    return result.stdout;
  };
  const url = remoteUrlOf(target);
  const workDir = workDirOf(io);
  const said: string[] = [];

  // The worker reads the target's default branch, so the pin must be on it. An empty repository has none: the pin is pushed as
  // `main`, and the first push makes that the default branch, so no repository setting is changed. A repository that has a
  // default branch is used only when that branch already holds the pin.
  const flags = JSON.parse(await run("gh", ["repo", "view", target, "--json", "hasIssuesEnabled,defaultBranchRef"])) as { hasIssuesEnabled?: boolean; defaultBranchRef?: { name?: unknown } | null };
  const named = flags.defaultBranchRef?.name;
  const hasDefault = typeof named === "string" && named.trim() !== "";
  const branch = hasDefault ? named.trim() : "main";
  const ref = `refs/heads/${branch}`;
  const sha = (await run("git", ["rev-parse", "--verify", `${pin}^{commit}`], workDir)).trim();
  if (hasDefault) {
    const tip = (await run("git", ["ls-remote", "--heads", url, ref], workDir)).split("\n").map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === ref)?.[0];
    if (tip !== sha) throw new Error(`The drill needs an empty repository: ${target} has ${branch} already.`);
    said.push(`${target} already has the pin commit ${pin} on ${branch}, so nothing was pushed.`);
  } else {
    // A plain push, never forced: the repository is empty, so there is nothing to overwrite.
    await run("git", ["push", url, `${sha}:${ref}`], workDir);
    said.push(`${target} had no ${branch} branch, so the pin commit ${pin} was pushed as ${branch}.`);
    said.push(`${target} had no default branch, so that first push made ${branch} its default branch.`);
  }

  if (flags.hasIssuesEnabled === true) {
    said.push(`Issues are already on for ${target}, so nothing was changed.`);
  } else {
    await run("gh", ["repo", "edit", target, "--enable-issues"]);
    said.push(`Issues were off for ${target}, so they were turned on.`);
  }

  const issues = JSON.parse(await run("gh", ["issue", "list", "--repo", target, "--state", "all", "--json", "number", "--limit", "100"])) as { number: number }[];
  if (issues.some((issue) => issue.number === DRILL_ISSUE)) {
    said.push(`Issue ${DRILL_ISSUE} already exists on ${target}, so none was made.`);
    return { issue: DRILL_ISSUE, said };
  }
  const created = (await run("gh", ["issue", "create", "--repo", target, "--title", "Decision issue for the drill", "--body", "The drill writes here."])).trim();
  const number = Number(/\/issues\/(\d+)\s*$/.exec(created)?.[1]);
  if (!Number.isInteger(number)) throw new Error(`GitHub did not say which issue it made on ${target}: "${created}".`);
  said.push(`${target} had no decision issue, so issue ${number} was made.`);
  return { issue: number, said };
}

export async function plugCommand(cmd: Extract<Command, { name: "pull-the-plug" }>, io: Io): Promise<number> {
  const steps = KILL_STEPS[cmd.killAt]!;
  const start = io.now();
  const { date } = istParts(start);
  const plugRoot = join(io.root, "plug");
  const paths = runPaths(plugRoot, date);
  mkdirp(paths.dir);
  const end = istParts(new Date(start.getTime() + cmd.minutes * 60_000)).hm;
  let info = resolveInfo(io, paths, date, { copy: cmd.target, issue: DRILL_ISSUE });
  const ready = await prepareDrillTarget(io, cmd.target, info.pin);
  for (const sentence of ready.said) io.out(sentence);
  if (ready.issue !== info.issue) info = { ...info, issue: ready.issue };
  writeJson(paths.info, info);
  const args = ["worker", "--date", date, "--end", end, "--copy", info.copy, "--upstream", info.upstream, "--project", info.project, "--issue", String(info.issue), "--pin", info.pin];
  if (cmd.pr !== undefined) args.push("--only-pr", String(cmd.pr));

  let supervisorDone = false;
  let timer: Promise<Awaited<ReturnType<typeof killAtStep>>> = Promise.resolve(null);
  const result = await supervise(
    {
      start: () => io.startWorker(args, { FRESH_BRANCH_ROOT: plugRoot, FRESH_BRANCH_WORKDIR: workDirOf(io), FRESH_BRANCH_REMOTE: remoteUrlOf(cmd.target) }),
      now: () => io.now(),
      sleep: (ms) => io.sleep(ms),
      log: (line) => {
        appendFileSync(paths.supervisorLog, `${line}\n`, "utf8");
        io.out(line);
      },
      recordDeath: (death) => appendFileSync(paths.deaths, `${JSON.stringify(death)}\n`, "utf8"),
      started: (handle, restarts) => {
        writeWorkerPid(paths, handle.pid);
        if (restarts > 0) return;
        timer = killAtStep(timerDeps(io, paths), paths.witness, steps, { pollMs: 500, timeoutMs: cmd.minutes * 60_000, cancelled: () => supervisorDone });
      },
    },
    { maxRestarts: 3, restartDelayMs: 1000 },
  );
  supervisorDone = true;
  const witness = await timer;

  if (!witness) {
    io.out(`The step ${cmd.killAt} did not start within ${cmd.minutes} minutes, so nothing was killed.`);
    return 1;
  }
  if (!witness.killed) {
    io.out(killSentence(witness, paths.witness));
    return 1;
  }
  const counts = await readPlugCounts(io, cmd.target);
  // The restart that followed this drill's own kill is the one that replaced the killed worker. An earlier crash's restart is not it,
  // and a supervisor that had already used its restarts on crashes made none.
  const back = result.restarts.find((restart) => restart.pid === witness.pid);
  io.out(`Killed at ${witness.step} at ${witness.kill_hms} IST. The timer wrote its own record in ${paths.witness} after the kill.`);
  io.out(back ? `The worker ${back.pid} that the drill killed was back after ${back.downSeconds} seconds.` : `The worker ${witness.pid} was not started again after the kill, so the drill failed${result.gaveUp ? " (the supervisor had already used its restarts)" : ""}.`);
  io.out(`Read from GitHub for ${cmd.target}: ${counts.branches} port branches, ${counts.pullRequests} pull requests, ${counts.merged} merged.`);
  io.out(`Repeated after the resume: branches ${counts.repeatedBranches}, pull requests ${counts.repeatedPullRequests}, merges ${counts.repeatedMerges}. Expected 0.`);
  io.out("No SonarQube step runs in this drill.");
  const repeated = counts.repeatedBranches + counts.repeatedPullRequests + counts.repeatedMerges;
  return repeated === 0 && back !== undefined ? 0 : 1;
}

// ---- the program ----

/** Parses the arguments and runs the command. A mistake in the arguments prints the usage and gives 2. */
export async function runCli(argv: readonly string[], io: Io): Promise<number> {
  try {
    const cmd = parseArgs(argv);
    switch (cmd.name) {
      case "help":
        io.out(USAGE);
        return 0;
      case "run":
        return await runCommand(cmd, io);
      case "worker":
        return await workerCommand(cmd, io);
      case "timer":
        return await timerCommand(cmd, io);
      case "report":
        return await reportCommand(cmd, io);
      case "judge-replay":
        return await judgeCommand(cmd, io);
      case "verify":
        return await verifyCommand(cmd, io);
      case "pull-the-plug":
        return await plugCommand(cmd, io);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(error.message);
      io.err(USAGE);
      return 2;
    }
    io.err(message(error));
    return 1;
  }
}
