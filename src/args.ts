// Argument parsing for the command line, in plain TypeScript. Nothing here reads the environment or the disk.
// Product design: section 9 "Judge experience" (the commands) and section 6 "Setup".

/** Raised for anything the person typed wrong. The message is a plain sentence they can act on. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The steps a drill can stop the worker at: a name from the design, or a step name from the legs. */
export const KILL_STEPS: Readonly<Record<string, readonly string[]>> = {
  tirion: ["propose", "proof", "port", "repair", "proof_again", "port_again"],
  push: ["push"],
  "open-pr": ["open_pr"],
  commit: ["commit"],
  merge: ["merge"],
};

/** The kinds of step the kill timer can wait for, as `run --kill-on` names them. Each one is a key of `KILL_STEPS`. */
export const KILL_ON = ["push", "open-pr", "tirion"] as const;

export interface RunOptions {
  date: string;
  /** HH:MM on the IST clock. */
  end: string;
  /** `run` only: the kind of step the kill timer waits for. Comes with `killBefore`. */
  killOn?: string;
  /** `run` only: HH:MM on the IST clock. The timer does not kill after this time. */
  killBefore?: string;
  copy?: string;
  upstream?: string;
  project?: string;
  issue?: number;
  onlyPr?: number;
  pin?: string;
}

export type Command =
  | ({ name: "run" } & RunOptions)
  | ({ name: "worker" } & RunOptions)
  | { name: "report"; date: string }
  | { name: "judge-replay"; dir: string; copy?: string; project?: string }
  | { name: "timer"; date: string; pid: number; killOn: string; killBefore: string; since?: string }
  | { name: "verify"; pr: number }
  | { name: "pull-the-plug"; killAt: string; target: string; pr?: number; minutes: number }
  | { name: "help" };

export const USAGE = [
  "Usage: fresh-branch <command>",
  "  run --date <yyyy-mm-dd> --end <HH:MM>      Start the worker. Writes runs/<date>/ledger.jsonl and run.log.",
  "                                             Add --kill-on <push|open-pr|tirion> --kill-before <HH:MM> to start a kill timer.",
  "  report --date <yyyy-mm-dd>                 Write runs/<date>/report.md and strip.svg from the ledger.",
  "  judge-replay <runs/yyyy-mm-dd>             Check what the report names against GitHub and SonarQube.",
  "  verify <pr>                                Run the contributor's test on the pin and on the port branch.",
  "  pull-the-plug --kill-at <step> --target <owner/repo>",
  "                                             Kill the worker at a step on your own empty repo, then resume it.",
  "Steps for --kill-at: tirion, push, open-pr, commit, merge.",
].join("\n");

interface Parsed {
  flags: Map<string, string>;
  positional: string[];
}

function split(args: readonly string[], allowed: readonly string[]): Parsed {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
    if (!allowed.includes(name)) throw new UsageError(`The option --${name} is not one this command takes.`);
    let value: string;
    if (eq >= 0) value = arg.slice(eq + 1);
    else {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`The option --${name} needs a value.`);
      value = next;
      i += 1;
    }
    if (flags.has(name)) throw new UsageError(`The option --${name} was given twice.`);
    flags.set(name, value);
  }
  return { flags, positional };
}

function required(parsed: Parsed, name: string): string {
  const value = parsed.flags.get(name);
  if (value === undefined || value === "") throw new UsageError(`The option --${name} is required.`);
  return value;
}

function noPositional(parsed: Parsed, command: string): void {
  if (parsed.positional.length > 0) throw new UsageError(`The command ${command} takes no argument without a name, but got "${parsed.positional[0]}".`);
}

/** A date written yyyy-mm-dd that exists on the calendar. */
export function validDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

function dateOption(parsed: Parsed): string {
  const date = required(parsed, "date");
  if (!validDate(date)) throw new UsageError(`The date "${date}" is not a day written as yyyy-mm-dd.`);
  return date;
}

function clockTime(value: string, label: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new UsageError(`The ${label} "${value}" is not a time written as HH:MM.`);
  return value;
}

function endOption(parsed: Parsed): string {
  return clockTime(required(parsed, "end"), "end time");
}

function killOnOption(value: string): string {
  if (!(KILL_ON as readonly string[]).includes(value)) throw new UsageError(`The step "${value}" for --kill-on is not one of ${KILL_ON.join(", ")}.`);
  return value;
}

function whole(parsed: Parsed, name: string): number | undefined {
  const value = parsed.flags.get(name);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new UsageError(`The option --${name} must be a whole number above zero, not "${value}".`);
  return Number(value);
}

function repoOption(value: string, name: string): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) throw new UsageError(`The option --${name} must be written owner/repo, not "${value}".`);
  return value;
}

function prArgument(text: string | undefined, command: string): number {
  if (text === undefined) throw new UsageError(`The command ${command} needs a pull request number.`);
  const value = text.replace(/^#/, "");
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new UsageError(`"${text}" is not a pull request number.`);
  return Number(value);
}

/** Parses everything after the program name. Throws a UsageError for anything wrong. */
export function parseArgs(argv: readonly string[]): Command {
  const [name, ...rest] = argv;
  if (name === undefined || name === "help" || name === "--help" || name === "-h") return { name: "help" };
  switch (name) {
    case "run":
    case "worker": {
      // `worker` is what the supervisor starts; it takes the same options as `run`.
      const base = ["date", "end", "copy", "upstream", "project", "issue", "only-pr", "pin"];
      const parsed = split(rest, name === "run" ? [...base, "kill-on", "kill-before"] : base);
      noPositional(parsed, name);
      const command: RunOptions = { date: dateOption(parsed), end: endOption(parsed) };
      const killOn = parsed.flags.get("kill-on");
      const killBefore = parsed.flags.get("kill-before");
      if ((killOn === undefined) !== (killBefore === undefined)) throw new UsageError("The options --kill-on and --kill-before go together: give both or neither.");
      if (killOn !== undefined && killBefore !== undefined) {
        command.killOn = killOnOption(killOn);
        command.killBefore = clockTime(killBefore, "time for --kill-before");
      }
      const copy = parsed.flags.get("copy");
      if (copy !== undefined) command.copy = repoOption(copy, "copy");
      const upstream = parsed.flags.get("upstream");
      if (upstream !== undefined) command.upstream = repoOption(upstream, "upstream");
      const project = parsed.flags.get("project");
      if (project !== undefined) command.project = project;
      const issue = whole(parsed, "issue");
      if (issue !== undefined) command.issue = issue;
      const onlyPr = whole(parsed, "only-pr");
      if (onlyPr !== undefined) command.onlyPr = onlyPr;
      const pin = parsed.flags.get("pin");
      if (pin !== undefined) {
        if (!/^[0-9a-f]{7}$/.test(pin)) throw new UsageError(`The pin "${pin}" is not seven hexadecimal characters.`);
        command.pin = pin;
      }
      return { name, ...command };
    }
    case "timer": {
      // `timer` is what `run` starts next to the supervisor.
      const parsed = split(rest, ["date", "pid", "kill-on", "kill-before", "since"]);
      noPositional(parsed, name);
      const pid = whole(parsed, "pid");
      if (pid === undefined) throw new UsageError("The option --pid is required.");
      const command: Command = {
        name: "timer",
        date: dateOption(parsed),
        pid,
        killOn: killOnOption(required(parsed, "kill-on")),
        killBefore: clockTime(required(parsed, "kill-before"), "time for --kill-before"),
      };
      const since = parsed.flags.get("since");
      if (since !== undefined) {
        if (Number.isNaN(Date.parse(since))) throw new UsageError(`The time "${since}" for --since is not a date and time.`);
        command.since = since;
      }
      return command;
    }
    case "report": {
      const parsed = split(rest, ["date"]);
      noPositional(parsed, name);
      return { name: "report", date: dateOption(parsed) };
    }
    case "judge-replay": {
      const parsed = split(rest, ["copy", "project"]);
      const dir = parsed.positional[0];
      if (dir === undefined) throw new UsageError("The command judge-replay needs a run folder, such as runs/2026-12-21.");
      if (parsed.positional.length > 1) throw new UsageError("The command judge-replay takes one run folder.");
      const command: Command = { name: "judge-replay", dir: dir.replace(/\/+$/, "") };
      const copy = parsed.flags.get("copy");
      if (copy !== undefined) command.copy = repoOption(copy, "copy");
      const project = parsed.flags.get("project");
      if (project !== undefined) command.project = project;
      return command;
    }
    case "verify": {
      const parsed = split(rest, []);
      if (parsed.positional.length > 1) throw new UsageError("The command verify takes one pull request number.");
      return { name: "verify", pr: prArgument(parsed.positional[0], name) };
    }
    case "pull-the-plug": {
      const parsed = split(rest, ["kill-at", "target", "pr", "minutes"]);
      noPositional(parsed, name);
      const killAt = required(parsed, "kill-at");
      if (!(killAt in KILL_STEPS)) throw new UsageError(`The step "${killAt}" is not one of ${Object.keys(KILL_STEPS).join(", ")}.`);
      const command: Command = {
        name: "pull-the-plug",
        killAt,
        target: repoOption(required(parsed, "target"), "target"),
        minutes: whole(parsed, "minutes") ?? 30,
      };
      const pr = whole(parsed, "pr");
      if (pr !== undefined) command.pr = pr;
      return command;
    }
    default:
      throw new UsageError(`The command "${name}" is not one this program has.`);
  }
}
