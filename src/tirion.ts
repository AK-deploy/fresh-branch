// The Tirion worker wrapper. It runs Tirion headless and reads what came back; it never decides anything itself.
// Product design: section 5 (Verdict, Proof and Porter rows) and "Tirion is journaled".
import type { JournalCall, JournalEntry, JournalStore } from "./journal.js";

/** The Tirion program, as every call of it names it. */
export const TIRION_PROGRAM = "tirion";

export interface TirionJob {
  mode: "ask" | "build";
  promptFile: string;
  model: string;
  timeoutSec: number;
  sandbox: "best-effort" | "off";
}

export interface TirionCommand {
  argv: string[];
  env: Record<string, string>;
}

export type TirionOutcome = "completed" | "failed" | "incomplete" | "unknown";

export interface TirionResult {
  sessionId: string | null;
  outcome: TirionOutcome;
  failure: string | null;
  toolCalls: number;
  finalText: string;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** Milliseconds since the epoch, from the first event that carried a time. */
  startedAt: number | null;
  /** Milliseconds since the epoch, from the last event that carried a time. */
  endedAt: number | null;
  /** When the Claude window resets, if Tirion said so on a failure: milliseconds since the epoch. */
  resetAt?: number | null;
}

export type TirionClass = "ok" | "provider_dropped" | "timed_out" | "window_limit" | "failed";

export interface TirionRun {
  result: TirionResult;
  classification: TirionClass;
  code: number;
  /** What Tirion wrote to its error output, when the spawn kept it. */
  stderr: string;
  /** True when the run was stopped because the night's end plus ten minutes came. */
  nightEnded?: true;
  /** On a run that ended as provider_dropped after a shell call moved to the background: that call's command. */
  slowCommand?: string;
}

/**
 * Tirion's own completion check stopped the run because a check it ran still fails. A proof is meant to fail on the
 * untouched tree, so for the Proof and Reproduce steps this is not a failure of the work.
 */
const CHECK_STOPPED = /Completion recovery stopped: the check still fails/i;

/** True when Tirion's error output says its own completion check stopped it. */
export function stoppedByOwnCheck(stderr: string): boolean {
  return CHECK_STOPPED.test(stderr);
}

/** What a spawn that keeps a journal is given: where to write Tirion's output, and a way to say Tirion's process id. */
export interface TirionSpawnHooks {
  logPath: string;
  timeoutSec: number;
  /** Called once, as soon as the process exists. */
  started(pid: number): void;
  /** The moment, in milliseconds since the epoch, when the night's end plus ten minutes stops the run. */
  stopAtMs?: number;
}

export interface TirionSpawn {
  /** `timedOut` is true when the watchdog stopped the run. `stderr` is Tirion's error output, when it was kept. */
  (argv: string[], env: Record<string, string>, cwd: string, hooks?: TirionSpawnHooks): Promise<{ code: number; stdout: string; stderr?: string; timedOut?: boolean; nightEnded?: boolean }>;
}

/** The journal a Tirion call is written to: before it starts, when its process exists, and when it ends. */
export interface TirionJournal {
  store: JournalStore;
  call: JournalCall;
  now(): Date;
}

export interface TirionDeps {
  spawn: TirionSpawn;
  cwd: string;
  journal?: TirionJournal;
  /** The moment the night's end plus ten minutes stops the call. Only a journaled call can be stopped. */
  stopAtMs?: number;
}

/** The command line and the environment additions for one headless Tirion call. */
export function buildArgs(job: TirionJob): TirionCommand {
  return {
    argv: [
      TIRION_PROGRAM,
      "--prompt",
      `@${job.promptFile}`,
      "--mode",
      job.mode,
      "--access",
      "workspace",
      "--shell-sandbox",
      job.sandbox,
      "--prompt-permission-mode",
      "allow-and-record",
      "--format",
      "jsonl",
      "--timeout",
      String(job.timeoutSec),
    ],
    env: {
      TIRION_BUILD_PROVIDER_PROFILE: "claude_code",
      TIRION_BUILD_BASE_MODEL: job.model,
    },
  };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A time given as an ISO string, or as seconds or milliseconds since the epoch. */
function asTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string" && value !== "") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** The reset time from a failure event: a field Tirion sets, or an ISO time after "reset" in its message. */
export function resetTimeOf(data: Record<string, unknown>): number | null {
  for (const key of ["reset_at", "resets_at", "reset_unix_ms", "window_reset_at"]) {
    const at = asTime(data[key]);
    if (at !== null) return at;
  }
  const message = typeof data.message === "string" ? data.message : "";
  const iso = isoAfterReset(message);
  return iso ? asTime(iso) : null;
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/iy;

/**
 * The first ISO time that follows "reset" or "resets" with at most 20 other characters, none a digit, between them, as
 * `/resets?\D{0,20}(<iso time>)/i` reads it. The word is found first and the time read at the first digit after it.
 */
export function isoAfterReset(message: string): string | undefined {
  for (const word of message.matchAll(/reset/gi)) {
    const after = word.index + word[0].length;
    let at = after;
    while (at < message.length && at - after <= 21 && !/\d/.test(message[at]!)) at += 1;
    // "resets" lets one more character through: its "s" is not among the 20.
    const most = /s/i.test(message[after] ?? "") ? 21 : 20;
    if (at - after > most) continue;
    ISO_TIME.lastIndex = at;
    const iso = ISO_TIME.exec(message)?.[0];
    if (iso !== undefined) return iso;
  }
  return undefined;
}

function outcomeOf(status: string): TirionOutcome {
  switch (status.toLowerCase()) {
    case "ok":
    case "completed":
    case "complete":
    case "success":
    case "succeeded":
      return "completed";
    case "failed":
    case "failure":
    case "error":
      return "failed";
    case "incomplete":
    case "timed_out":
    case "timeout":
    case "cancelled":
    case "canceled":
    case "interrupted":
      return "incomplete";
    default:
      return "unknown";
  }
}

/** Reads Tirion's JSONL event stream. Lines that are not JSON and events of unknown types are skipped. */
export function parseJsonl(text: string): TirionResult {
  const result: TirionResult = {
    sessionId: null,
    outcome: "unknown",
    failure: null,
    toolCalls: 0,
    finalText: "",
    usage: null,
    startedAt: null,
    endedAt: null,
  };
  for (const raw of text.split(/\r?\n/)) {
    const lineText = raw.trim();
    if (lineText === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(lineText);
    } catch {
      continue;
    }
    if (!isObject(event)) continue;
    const data = isObject(event.data) ? event.data : {};

    const at = asNumber(event.ts_unix_ms);
    if (at !== null) {
      if (result.startedAt === null || at < result.startedAt) result.startedAt = at;
      if (result.endedAt === null || at > result.endedAt) result.endedAt = at;
    }
    const session = asString(data.session_id) ?? asString(event.session_id);
    if (result.sessionId === null && session !== null) result.sessionId = session;

    switch (event.type) {
      case "tool_call_started":
        result.toolCalls += 1;
        break;
      case "text_delta":
        // Real Tirion writes the text as a plain string in `data`; an older form wrote `data.text`.
        if (typeof event.data === "string") result.finalText += event.data;
        else if (typeof data.text === "string") result.finalText += data.text;
        break;
      case "failed": {
        result.failure = asString(data.message) ?? result.failure ?? "Tirion reported a failure.";
        const reset = resetTimeOf(data);
        if (reset !== null) result.resetAt = reset;
        break;
      }
      case "run_outcome": {
        const outcome = isObject(data.outcome) ? data.outcome : {};
        const status = asString(outcome.status);
        if (status !== null) {
          result.outcome = outcomeOf(status);
          if (/^time(d)?_?out/i.test(status) && result.failure === null) result.failure = "Tirion timed out.";
        }
        break;
      }
      case "session_usage": {
        const cost = isObject(data.cost) ? data.cost : {};
        const input = asNumber(cost.input_tokens);
        const output = asNumber(cost.output_tokens);
        if (input !== null || output !== null) result.usage = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
        break;
      }
      default:
        break;
    }
  }
  // A failure event with no outcome line still means the run failed.
  if (result.outcome === "unknown" && result.failure !== null) result.outcome = "failed";
  return result;
}

/** Sorts a parsed result into the cases the worker acts on. */
export function classify(result: Pick<TirionResult, "outcome" | "failure">): TirionClass {
  const failure = result.failure ?? "";
  if (/Claude Code stopped before it answered/i.test(failure)) return "provider_dropped";
  if (/timed?[ _-]?out|timeout/i.test(failure)) return "timed_out";
  if (/usage limit|rate limit|rate-limit|limit reached|too many requests/i.test(failure)) return "window_limit";
  if (result.outcome === "completed" && result.failure === null) return "ok";
  return "failed";
}

/** The shell rule of the port, repair and proof prompts: Tirion moves a long call to the background and the session can then end. */
export const SHORT_COMMANDS_RULE =
  "Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed.";

/** The paragraph every prompt to Tirion ends with. `work` is for the port, repair and proof prompts; the others read only. */
export function shellRules(kind: "work" | "read" = "read"): string {
  if (kind === "work") {
    return ["Shell rules:", SHORT_COMMANDS_RULE, "Never use run_in_background, and never use sleep.", "No network commands, and never commit."].join(" ");
  }
  return [
    "Shell rules: no shell command may run longer than 8 seconds, except the project's test command, which you run in the foreground.",
    "Never use run_in_background, and never use sleep.",
    "Call ./node_modules/.bin/<tool> directly instead of pnpm exec.",
    "No network commands, and never commit.",
  ].join(" ");
}

/** One tool call event of Tirion's log: its type, its call id and its data. */
interface ToolCallEvent {
  type: "tool_call_started" | "tool_call_completed";
  id: string;
  data: Record<string, unknown>;
}

/** The tool call events of Tirion's log that carry a call id, in order. Lines that are not such events are left out. */
function toolCallEvents(stdout: string): ToolCallEvent[] {
  const events: ToolCallEvent[] = [];
  // Tirion's own log: a line break inside a JSON string is escaped, but U+2028 is not, so only \r and \n end a line here.
  for (const raw of stdout.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isObject(event) || !isObject(event.data) || typeof event.data.call_id !== "string") continue;
    if (event.type === "tool_call_started" || event.type === "tool_call_completed") events.push({ type: event.type, id: event.data.call_id, data: event.data });
  }
  return events;
}

/** The command a started tool call ran, trimmed; null when it ran none. */
function shellCommandOf(data: Record<string, unknown>): string | null {
  const args = isObject(data.arguments) ? data.arguments : {};
  return typeof args.command === "string" && args.command.trim() !== "" ? args.command.trim() : null;
}

/** Whether a completed tool call came back still running after its yield time: Tirion moved it to the background. */
function yieldedIn(data: Record<string, unknown>): boolean {
  const content = isObject(data.content) ? data.content : {};
  return content.status === "running" && typeof content.yield_time_ms === "number";
}

/**
 * The command of the shell call that Tirion moved to the background, whatever its yield time: the log's last
 * `tool_call_completed` that came back still running with a yield time names its call id, and the command is the one
 * that call id started with. A log with no such event, whose error output says a shell yielded its task handle, names
 * the last shell call that started and never completed. Null when no call went to the background, or the log names no
 * command for it. The caller reads it only for a dropped session.
 */
export function backgroundedCommand(stdout: string, stderr: string): string | null {
  const commands = new Map<string, string>();
  const open: string[] = [];
  let yielded: string | null = null;
  for (const { type, id, data } of toolCallEvents(stdout)) {
    if (type === "tool_call_started") {
      const command = shellCommandOf(data);
      if (command === null) continue;
      commands.set(id, command);
      open.push(id);
      continue;
    }
    if (open.includes(id)) open.splice(open.indexOf(id), 1);
    if (yieldedIn(data)) yielded = commands.get(id) ?? yielded;
  }
  if (yielded !== null) return yielded;
  const last = open.at(-1);
  return /shell yielded its task handle after \d+ ms/.test(stderr) && last !== undefined ? commands.get(last)! : null;
}

/** A program runner that never rejects on a failed program: the exit code comes back. */
export type CleanShell = (command: string, args: string[], cwd: string, opts?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr?: string }>;

/** How long one clean of Tirion's code index may take before it is given up. */
export const STORAGE_CLEAN_TIMEOUT_MS = 5 * 60 * 1000;

/** The arguments that clear Tirion's derived storage (the code index): one workspace, or the idle ones of every workspace. */
export function storageCleanArgs(scope: "workspace" | "all-workspaces"): string[] {
  return ["storage", "clean", "--class", "derived", ...(scope === "all-workspaces" ? ["--all-workspaces"] : []), "--yes"];
}

/**
 * Clears Tirion's code index. With the scope "workspace", Tirion resolves the workspace from `cwd`, so `cwd` is the
 * worktree. A failure is written to the log as one sentence and never thrown. Returns whether the clean succeeded.
 */
export async function cleanTirionStorage(run: CleanShell, cwd: string, scope: "workspace" | "all-workspaces", log?: (line: string) => void): Promise<boolean> {
  const what = scope === "workspace" ? `Tirion's code index for ${cwd}` : "Tirion's idle code indexes";
  try {
    const result = await run(TIRION_PROGRAM, storageCleanArgs(scope), cwd, { timeoutMs: STORAGE_CLEAN_TIMEOUT_MS });
    if (result.code === 0) return true;
    const said = (result.stderr ?? "").trim().split("\n")[0] ?? "";
    log?.(`${what} could not be cleared: the clean command failed with exit code ${result.code}${said === "" ? "." : `. ${said}`}`);
  } catch (error) {
    log?.(`${what} could not be cleared. ${error instanceof Error ? error.message : String(error)}`);
  }
  return false;
}

/** The journal key for one Tirion call: `<item>/<leg>/<attempt>`. */
export function journalKey(item: string, leg: string, attempt: number): string {
  return `${item}/${leg}/${attempt}`;
}

/** After a kill, only a completed result whose worktree is still whole is taken as it stands. */
export function adoptable(result: Pick<TirionResult, "outcome" | "failure">, worktreeIntact: boolean): boolean {
  return worktreeIntact && result.outcome === "completed" && result.failure === null;
}

/**
 * Runs Tirion through the injected spawn and reads the result. With a journal, the entry is written before the call
 * starts, again with the process id, and a last time with the end time, exit code and classification.
 */
export async function runTirion(job: TirionJob, deps: TirionDeps): Promise<TirionRun> {
  const { argv, env } = buildArgs(job);
  const journal = deps.journal;
  let entry: JournalEntry | null = null;
  let hooks: TirionSpawnHooks | undefined;
  if (journal) {
    const { item, leg, step, attempt } = journal.call;
    const logPath = journal.store.logPath(journal.call);
    entry = { key: journalKey(item, `${leg}/${step}`, attempt), item, leg, step, attempt, pid: null, startedAt: journal.now().toISOString(), worktree: deps.cwd, logPath, model: job.model, promptFile: job.promptFile };
    journal.store.write(entry);
    hooks = {
      logPath,
      timeoutSec: job.timeoutSec,
      ...(deps.stopAtMs === undefined ? {} : { stopAtMs: deps.stopAtMs }),
      started(pid) {
        entry = { ...entry!, pid };
        journal.store.write(entry);
      },
    };
  }
  const end = (fields: Pick<JournalEntry, "exitCode" | "classification">): void => {
    if (journal && entry) journal.store.write({ ...entry, endedAt: journal.now().toISOString(), ...fields });
  };
  let spawned: Awaited<ReturnType<TirionSpawn>>;
  try {
    spawned = await deps.spawn(argv, env, deps.cwd, hooks);
  } catch (error) {
    end({ exitCode: null, classification: "failed" });
    throw error;
  }
  const result = parseJsonl(spawned.stdout);
  let classification = classify(result);
  if (spawned.timedOut) {
    // The watchdog stopped it, whatever the log says.
    classification = "timed_out";
    result.failure ??= spawned.nightEnded ? "Tirion was stopped at the end of the night." : "Tirion timed out and was stopped.";
  }
  end({ exitCode: spawned.code, classification });
  const slow = classification === "provider_dropped" ? backgroundedCommand(spawned.stdout, spawned.stderr ?? "") : null;
  return { result, classification, code: spawned.code, stderr: spawned.stderr ?? "", ...(spawned.nightEnded ? { nightEnded: true as const } : {}), ...(slow === null ? {} : { slowCommand: slow }) };
}
