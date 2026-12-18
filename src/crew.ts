// The real crew: the legs' `Crew` interface wired to git, gh, SonarQube, Tirion and the project's test command.
// Every side effect goes through one injected function per kind (tools, shell, Tirion spawn, SonarQube client),
// so tests replace them. Product design: section 5, the roles table and "What counts as evidence".
import { join } from "node:path";
import { valuesKept, valuesVerdict, weakened } from "./evidence.js";
import type { SpecFile } from "./evidence.js";
import { gitOps } from "./gitOps.js";
import type { ToolRunner } from "./gitOps.js";
import { portBranch } from "./legs.js";
import type { Crew, GateReading, Item, TirionCall, Verdict } from "./legs.js";
import { gateForbidden, proofPathsOk } from "./paths.js";
import type { SonarClient } from "./sonar.js";
import { TirionStopped } from "./failures.js";
import { cleanOutgoing } from "./textLint.js";
import { runTirion, shellRules } from "./tirion.js";
import type { TirionSpawn } from "./tirion.js";

/** Runs a program in a folder and reports its exit code and standard output. A program that cannot start gives code 127. */
export type Shell = (command: string, args: string[], cwd: string) => Promise<{ code: number; stdout: string }>;

export interface CrewConfig {
  /** The copy, written owner/name. */
  copy: string;
  upstream: string;
  project: string;
  issue: number;
  /** Seven characters of the pin commit. */
  pin: string;
  /** A clone of the copy. */
  workDir: string;
  /** Where the fresh worktrees go. */
  worktrees: string;
  /** Where the prompt files are written. */
  prompts: string;
  /** The test command and its fixed arguments. The spec files are added at the end. */
  testCommand: string[];
  model: string;
  timeoutSec: number;
}

export interface CrewDeps {
  tools: ToolRunner;
  shell: Shell;
  tirion: TirionSpawn;
  sonar: SonarClient;
  writeFile(path: string, text: string): void;
  makeDir(dir: string): void;
}

export const DEFAULT_TEST_COMMAND: readonly string[] = ["./node_modules/.bin/vitest", "run"];
export const DEFAULT_MODEL = "claude-sonnet-5-5";

const VERDICTS: readonly string[] = ["ALREADY_FIXED", "VALID_TO_PORT", "NEEDS_DECISION", "OBSOLETE_IN_V13"];

/** Reads `VERDICT: <name>` and `REASON: <text>` from Tirion's final text. Anything else is not a verdict. */
export function parseVerdict(text: string): { verdict: Verdict; reason: string } {
  const verdict = /^\s*VERDICT:\s*([A-Z_]+)/m.exec(text)?.[1];
  const reason = /^\s*REASON:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
  if (!verdict || !VERDICTS.includes(verdict)) {
    return { verdict: "NEEDS_DECISION", reason: "Tirion gave no verdict in a form this program can read, so a person decides." };
  }
  return { verdict: verdict as Verdict, reason };
}

/** The reviewer's answer: `PASS`, or `DOWNGRADE: <reason>`. Anything unclear is a downgrade. */
export function parseReview(code: number, stdout: string): { outcome: "pass" | "downgraded"; note: string } {
  if (code !== 0) return { outcome: "downgraded", note: "The reviewer could not run, so a person decides." };
  const text = stdout.trim();
  if (/^PASS\b/m.test(text)) return { outcome: "pass", note: "" };
  const reason = /^DOWNGRADE:\s*(.+)$/m.exec(text)?.[1]?.trim();
  return { outcome: "downgraded", note: reason ?? "The reviewer did not pass it." };
}

/** Text that goes out to GitHub: `@name` becomes `name`, `#1234` and `owner/repo#1234` become `PR 1234`. */
export { cleanOutgoing };

function pinOf(item: Item, fallback: string): string {
  return /@([0-9a-f]{7})$/.exec(item.id)?.[1] ?? fallback;
}

function isSpec(path: string): boolean {
  return /\.spec\.ts$/.test(path);
}

export function buildCrew(config: CrewConfig, deps: CrewDeps): Crew {
  const git = gitOps(deps.tools, { repo: config.copy });
  const { tools, shell } = deps;
  const worktreeOf = (pr: number): string => join(config.worktrees, `pr-${pr}`);
  const [testProgram = "vitest", ...testFixed] = config.testCommand;

  async function branchExists(branch: string): Promise<boolean> {
    try {
      await tools("git", ["-C", config.workDir, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** The item's worktree under the home folder, made fresh on the pin the first time and reused after a restart. */
  async function ensureWorktree(item: Item): Promise<string> {
    const dir = worktreeOf(item.pr);
    const listing = await tools("git", ["-C", config.workDir, "worktree", "list", "--porcelain"]);
    if (listing.split("\n").some((line) => line === `worktree ${dir}`)) return dir;
    deps.makeDir(config.worktrees);
    const branch = portBranch(item);
    if (await branchExists(branch)) await tools("git", ["-C", config.workDir, "worktree", "add", dir, branch]);
    else await tools("git", ["-C", config.workDir, "worktree", "add", "-b", branch, dir, pinOf(item, config.pin)]);
    return dir;
  }

  /** Files that differ from the pin in the worktree, new files included. */
  async function changedFiles(item: Item, dir: string): Promise<string[]> {
    const tracked = await tools("git", ["-C", dir, "diff", "--name-only", pinOf(item, config.pin)]);
    const untracked = await tools("git", ["-C", dir, "ls-files", "--others", "--exclude-standard"]);
    const all = `${tracked}\n${untracked}`.split("\n").map((p) => p.trim()).filter((p) => p !== "");
    return [...new Set(all)];
  }

  async function runTests(dir: string, specs: string[]): Promise<"pass" | "fail" | "not_run"> {
    if (specs.length === 0) return "not_run";
    const { code } = await shell(testProgram, [...testFixed, ...specs], dir);
    if (code === 0) return "pass";
    if (code === 127) return "not_run";
    return "fail";
  }

  async function ask(mode: "ask" | "build", call: TirionCall, dir: string, prompt: string): Promise<string> {
    deps.makeDir(config.prompts);
    const promptFile = join(config.prompts, `${call.key.replace(/[^\w.-]+/g, "_")}.md`);
    deps.writeFile(promptFile, `${prompt}\n\n${shellRules()}\n`);
    const run = await runTirion(
      { mode, promptFile, model: config.model, timeoutSec: config.timeoutSec, sandbox: "off" },
      { spawn: deps.tirion, cwd: dir },
    );
    if (run.classification !== "ok") {
      throw new TirionStopped(
        run.classification,
        `Tirion did not finish the ${call.step} step of ${call.item} (${run.classification}). ${run.result.failure ?? ""}`.trim(),
        run.result.resetAt ?? null,
      );
    }
    return run.result.finalText;
  }

  const crew: Crew = {
    git,

    async proposeVerdict(item, call) {
      const dir = await ensureWorktree(item);
      const text = await ask(
        "ask",
        call,
        dir,
        [
          `Read pull request ${item.pr} of ${config.upstream}: "${item.title}". You may read only. Say whether the change is still needed on this tree.`,
          "Finish with two lines: `VERDICT: <ALREADY_FIXED|VALID_TO_PORT|NEEDS_DECISION|OBSOLETE_IN_V13>` and `REASON: <one sentence>`.",
          "Public API, a default in v12 and HTML labels are always NEEDS_DECISION.",
        ].join("\n"),
      );
      return parseVerdict(text);
    },

    async writeProof(item, call) {
      const dir = await ensureWorktree(item);
      const diff = await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream]);
      const diffFile = join(config.prompts, `pr-${item.pr}.diff`);
      deps.makeDir(config.prompts);
      deps.writeFile(diffFile, diff);
      await ask(
        "build",
        call,
        dir,
        [
          `Write the contributor's test from pull request ${item.pr} in this tree's layout. Their diff is in ${diffFile}.`,
          `Write only spec files, or files under packages/conformance/src/${item.diagramType}/ or e2e/diagrams/${item.diagramType}/nightly-check/.`,
          "Keep every string and number the contributor added. Do not change the product code.",
        ].join("\n"),
      );
      const files = await changedFiles(item, dir);
      if (!proofPathsOk(files, item.diagramType)) {
        await tools("git", ["-C", dir, "reset", "--hard", pinOf(item, config.pin)]);
        await tools("git", ["-C", dir, "clean", "-fd"]);
        return { carried: false, kept: 0, values: 0 };
      }
      const specText: string[] = [];
      for (const file of files.filter(isSpec)) specText.push((await shell("cat", [file], dir)).stdout);
      const kept = valuesKept(diff, specText.join("\n"));
      return { carried: valuesVerdict(kept) === "carried", kept: kept.kept, values: kept.total };
    },

    async baseRun(item) {
      const dir = await ensureWorktree(item);
      return runTests(dir, (await changedFiles(item, dir)).filter(isSpec));
    },

    async port(item, call, notes) {
      const dir = await ensureWorktree(item);
      const repair = notes.length > 0 ? `\nSonarQube handed the port back. Fix exactly this, in the same files:\n${notes.map((n) => `- ${n}`).join("\n")}` : "";
      await ask(
        "build",
        call,
        dir,
        [
          `Port pull request ${item.pr} ("${item.title}") onto this tree so that the proof spec passes. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.`,
          repair,
        ].join("\n"),
      );
    },

    async examine(item) {
      const dir = await ensureWorktree(item);
      const pin = pinOf(item, config.pin);
      const files = await changedFiles(item, dir);
      const problems: { check: string; reason: string }[] = [];
      const forbidden = gateForbidden(files);
      if (forbidden.length > 0) problems.push({ check: "allowed files", reason: `The port changes files it may not: ${forbidden.join(", ")}.` });

      const before: SpecFile[] = [];
      const after: SpecFile[] = [];
      for (const file of files.filter(isSpec)) {
        let old: string;
        try {
          old = await tools("git", ["-C", dir, "show", `${pin}:${file}`]);
        } catch {
          continue; // a new spec file cannot have lost a test
        }
        before.push({ path: file, text: old });
        after.push({ path: file, text: (await shell("cat", [file], dir)).stdout });
      }
      const findings = weakened(before, after);
      if (findings.length > 0) problems.push({ check: "weakened spec", reason: `An existing spec was weakened (${findings.map((f) => f.kind).join(", ")}).` });

      const result = await runTests(dir, files.filter(isSpec));
      if (result !== "pass") {
        problems.push({ check: "proof run", reason: result === "fail" ? "The proof still fails on the port." : "The proof could not run on the port." });
      }

      // The render-comparison report is not read here, so no fixture is counted as changed outside the type.
      return problems.length === 0
        ? { green: true, fixturesOutsideType: 0, sentence: "The proof passes and nothing was weakened." }
        : { green: false, fixturesOutsideType: 0, check: problems.map((p) => p.check).join(" and "), sentence: problems.map((p) => p.reason).join(" ") };
    },

    async review(item) {
      const dir = await ensureWorktree(item);
      const prompt = [
        `You review a port of pull request ${item.pr}. Read the diff against the pin with git diff ${pinOf(item, config.pin)}.`,
        "You may read only. Reply with one line: PASS, or DOWNGRADE: <reason in one sentence>.",
      ].join("\n");
      const { code, stdout } = await shell("claude", ["-p", prompt, "--allowedTools", "Read,Grep,Glob"], dir);
      return parseReview(code, stdout);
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
      await tools("git", ["-C", dir, "commit", "--allow-empty", "-m", cleanOutgoing(message)]);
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
      return { gate, issues };
    },

    async readIssue() {
      return tools("gh", ["issue", "view", String(config.issue), "--repo", config.copy, "--json", "body", "--jq", ".body"]);
    },

    async editIssue(body) {
      await tools("gh", ["issue", "edit", String(config.issue), "--repo", config.copy, "--body", body]);
    },
  };
  return crew;
}
