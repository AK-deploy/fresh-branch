// The real crew: the legs' `Crew` interface wired to git, gh, SonarQube, Tirion and the project's test command.
// Every side effect goes through one injected function per kind (tools, shell, Tirion spawn, SonarQube client),
// so tests replace them. Product design: section 5, the roles table and "What counts as evidence".
import { dirname, join } from "node:path";
import { valuesKept, valuesVerdict, weakened } from "./evidence.js";
import type { SpecFile } from "./evidence.js";
import { foreignPushSentence, gitOps, isOurCommit } from "./gitOps.js";
import type { ToolRunner } from "./gitOps.js";
import { portBranch } from "./legs.js";
import type { Crew, GateReading, Item, PortTree, TirionCall, TrialMerge, Verdict } from "./legs.js";
import { gateForbidden, proofPathsOk } from "./paths.js";
import type { SonarClient } from "./sonar.js";
import { NightStopped, ParkItem, TirionStopped } from "./failures.js";
import { cleanOutgoing } from "./textLint.js";
import { adoptionKey } from "./journal.js";
import type { JournalStore } from "./journal.js";
import type { Adoption } from "./orphans.js";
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
  /** The remote git pushes to, fetches from and reads: a name or a URL. Default "origin". */
  remote?: string;
  /** The test command and its fixed arguments. The spec files are added at the end. */
  testCommand: string[];
  model: string;
  timeoutSec: number;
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
}

export const DEFAULT_TEST_COMMAND: readonly string[] = ["./node_modules/.bin/vitest", "run"];
/** The test runner the base copy must hold after its install, relative to the clone. */
export const TEST_RUNNER = "./node_modules/.bin/vitest";
/** How long one `pnpm install` may take. */
export const INSTALL_TIMEOUT_MS = 600_000;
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

interface SavedProof {
  files: { path: string; text: string }[];
}

function isSpec(path: string): boolean {
  return /\.spec\.ts$/.test(path);
}

export function buildCrew(config: CrewConfig, deps: CrewDeps): Crew {
  const remote = config.remote ?? "origin";
  const git = gitOps(deps.tools, { repo: config.copy, remote });
  const { tools, shell } = deps;
  /** The port worktree, on the branch `port/<pr>`. Commits are made here. */
  const worktreeOf = (pr: number): string => join(config.worktrees, `pr-${pr}`);
  /** The verdict worktree, detached at the pin: the proof is written and run on the untouched pin here. */
  const verdictTreeOf = (pr: number): string => join(config.worktrees, `pr-${pr}-verdict`);
  /** The proof the verdict leg wrote, kept outside every worktree so a fresh port worktree can carry it. */
  const proofFileOf = (pr: number): string => join(config.worktrees, `pr-${pr}.proof.json`);
  /** The main commit a later round's port was built on, kept beside the proof. Without it the port is built on the pin. */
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

  /** What the port is compared with: the main commit a later round was built on, else the pin. */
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
   * `fromMain` (the first port of a later round): the files are the copy's current main instead. When the branch is
   * on the copy, the worktree stays on its head and main is recorded as the second parent of the next commit, so the
   * port lands on `port/<pr>` as one new commit on top and is never force-pushed.
   */
  async function freshPortTree(item: Item, fromMain = false): Promise<string> {
    const dir = worktreeOf(item.pr);
    const branch = portBranch(item);
    const head = await git.lsRemoteBranch(branch);
    let target = pin;
    if (head !== null) {
      await git.fetchBranch(branch);
      // From the base, so that main's own commits under a later round's port do not count as someone else's.
      const commits = await git.commitsBetween(baseOf(item.pr), head);
      if (commits.some((commit) => !isOurCommit(commit.message))) throw new ParkItem(foreignPushSentence(branch));
      target = head;
    }
    let main: string | null = null;
    if (fromMain) {
      await tools("git", ["-C", config.workDir, "fetch", remote, "+refs/heads/main:refs/remotes/origin/main"]);
      main = (await tools("git", ["-C", config.workDir, "rev-parse", "refs/remotes/origin/main"])).trim();
      if (head === null) target = main;
    }
    await addWorktree(dir);
    await tools("git", ["-C", dir, "checkout", "--force", "-B", branch, target]);
    await scrub(dir);
    if (main !== null) {
      if (target !== main) {
        await tools("git", ["-C", dir, "read-tree", "-u", "--reset", main]);
        const mergeHead = (await tools("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"])).trim();
        deps.writeFile(mergeHead, `${main}\n`);
      }
      deps.makeDir(config.worktrees);
      deps.writeFile(baseFileOf(item.pr), `${main}\n`);
    }
    layProof(item.pr, dir);
    await install(dir);
    return dir;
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

  async function runTests(dir: string, specs: string[]): Promise<"pass" | "fail" | "not_run"> {
    if (specs.length === 0) return "not_run";
    const { code } = await shell(testProgram, [...testFixed, ...specs], dir);
    if (code === 0) return "pass";
    // Program not found: the worktree is not set up, which is not a result about the item.
    if (code === 127) throw new ParkItem(RUNNER_MISSING);
    return "fail";
  }

  async function ask(mode: "ask" | "build", call: TirionCall, dir: string, prompt: string): Promise<string> {
    deps.makeDir(config.prompts);
    const promptFile = join(config.prompts, `${call.key.replace(/[^\w.-]+/g, "_")}.md`);
    deps.writeFile(promptFile, `${prompt}\n\n${shellRules()}\n`);
    const run = await runTirion(
      { mode, promptFile, model: config.model, timeoutSec: config.timeoutSec, sandbox: "off" },
      { spawn: deps.tirion, cwd: dir, ...(deps.journal ? { journal: { store: deps.journal, call, now: deps.now ?? (() => new Date()) } } : {}) },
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

  /**
   * One Tirion step. A result adopted after a kill is taken as it stands, in the worktree the dead call left; no
   * worktree is made fresh and no Tirion starts. Otherwise the worktree is made fresh and Tirion runs in it.
   */
  async function tirionStep(mode: "ask" | "build", call: TirionCall, existingDir: string, prepare: () => Promise<string>, prompt: string): Promise<{ dir: string; text: string }> {
    const key = adoptionKey(call);
    const adopted = deps.adopted?.get(key);
    if (adopted) {
      deps.adopted!.delete(key);
      return { dir: existingDir, text: adopted.finalText };
    }
    const dir = await prepare();
    return { dir, text: await ask(mode, call, dir, prompt) };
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

  const crew: Crew = {
    git,

    async proposeVerdict(item, call) {
      const { text } = await tirionStep(
        "ask",
        call,
        verdictTreeOf(item.pr),
        () => freshVerdictTree(item, false),
        [
          `Read pull request ${item.pr} of ${config.upstream}: "${item.title}". You may read only. Say whether the change is still needed on this tree.`,
          "Finish with two lines: `VERDICT: <ALREADY_FIXED|VALID_TO_PORT|NEEDS_DECISION|OBSOLETE_IN_V13>` and `REASON: <one sentence>`.",
          "Public API, a default in v12 and HTML labels are always NEEDS_DECISION.",
        ].join("\n"),
      );
      return parseVerdict(text);
    },

    async writeProof(item, call) {
      const diff = await tools("gh", ["pr", "diff", String(item.pr), "--repo", config.upstream]);
      const diffFile = join(config.prompts, `pr-${item.pr}.diff`);
      deps.makeDir(config.prompts);
      deps.writeFile(diffFile, diff);
      const { dir } = await tirionStep(
        "build",
        call,
        verdictTreeOf(item.pr),
        () => freshVerdictTree(item, false),
        [
          `Write the contributor's test from pull request ${item.pr} in this tree's layout. Their diff is in ${diffFile}.`,
          `Write only spec files, or files under packages/conformance/src/${item.diagramType}/ or e2e/diagrams/${item.diagramType}/nightly-check/.`,
          "Keep every string and number the contributor added. Do not change the product code.",
        ].join("\n"),
      );
      const files = await changedFiles(dir);
      deps.makeDir(config.worktrees);
      if (!proofPathsOk(files, item.diagramType)) {
        // The verdict worktree is detached at the pin, so throwing the work away moves no branch.
        await scrub(dir);
        deps.writeFile(proofFileOf(item.pr), `${JSON.stringify({ files: [] } satisfies SavedProof)}\n`);
        return { carried: false, kept: 0, values: 0 };
      }
      const proof: SavedProof = { files: [] };
      for (const file of files) proof.files.push({ path: file, text: (await shell("cat", [file], dir)).stdout });
      deps.writeFile(proofFileOf(item.pr), `${JSON.stringify(proof)}\n`);
      const specText = proof.files.filter((f) => isSpec(f.path)).map((f) => f.text);
      const kept = valuesKept(diff, specText.join("\n"));
      return { carried: valuesVerdict(kept) === "carried", kept: kept.kept, values: kept.total };
    },

    async baseRun(item) {
      const dir = await verdictTree(item);
      return runTests(dir, (await changedFiles(dir)).filter(isSpec));
    },

    async port(item, call, notes, from = "sonar", tree: PortTree = "fresh") {
      const who = from === "reviewer" ? "The Reviewer sent the port back once." : "SonarQube handed the port back.";
      const repair = notes.length > 0 ? `\n${who} Fix exactly this, in the same files:\n${notes.map((n) => `- ${n}`).join("\n")}` : "";
      // A send-back repairs the work in place: no checkout and no clean, so nothing it sends back is lost. Only a
      // new attempt of a whole leg gets a fresh worktree.
      const prepare = tree === "same" ? () => portTree(item) : () => freshPortTree(item, tree === "main");
      await tirionStep(
        "build",
        call,
        worktreeOf(item.pr),
        prepare,
        [
          `Port pull request ${item.pr} ("${item.title}") onto this tree so that the proof spec passes. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.`,
          repair,
        ].join("\n"),
      );
    },

    async examine(item) {
      const dir = await portTree(item);
      const base = baseOf(item.pr);
      const files = await changedFiles(dir, base);
      const problems: { check: string; reason: string }[] = [];
      const forbidden = gateForbidden(files);
      if (forbidden.length > 0) problems.push({ check: "allowed files", reason: `The port changes files it may not: ${forbidden.join(", ")}.` });

      // Each spec is compared with the proof as the Proof step saved it, committed or not, and with the spec at the
      // base (the pin, or main for a later round) when it was there. A proof spec that is gone counts as removed.
      const proof = savedProof(item.pr).files.filter((f) => isSpec(f.path));
      const atBase: SpecFile[] = [];
      const afterBase: SpecFile[] = [];
      const afterProof: SpecFile[] = [];
      const paths = [...new Set([...files.filter(isSpec), ...proof.map((f) => f.path)])];
      for (const file of paths) {
        const old = await showAt(dir, base, file);
        const inProof = proof.some((f) => f.path === file);
        if (old === null && !inProof) continue; // a new spec file of the Porter's cannot have lost a test
        // A file that is gone is left out of the "after" lists, so weakened() counts it as removed.
        const text = await readInTree(dir, file);
        if (old !== null) atBase.push({ path: file, text: old });
        if (text === null) continue;
        if (old !== null) afterBase.push({ path: file, text });
        if (inProof) afterProof.push({ path: file, text });
      }
      const findings = [...weakened(atBase, afterBase), ...weakened(proof, afterProof)];
      if (findings.length > 0) {
        const kinds = [...new Set(findings.map((f) => f.kind))].join(", ");
        problems.push({ check: "weakened spec", reason: `An existing spec was weakened (${kinds}).` });
      }

      const result = await runTests(dir, files.filter(isSpec));
      if (result !== "pass") {
        problems.push({ check: "proof run", reason: result === "fail" ? "The proof still fails on the port." : "The port has no spec file to run." });
      }

      // The render-comparison report is not read here, so no fixture is counted as changed outside the type.
      return problems.length === 0
        ? { green: true, fixturesOutsideType: 0, sentence: "The proof passes and nothing was weakened." }
        : { green: false, fixturesOutsideType: 0, check: problems.map((p) => p.check).join(" and "), sentence: problems.map((p) => p.reason).join(" ") };
    },

    async review(item) {
      const dir = await portTree(item);
      const prompt = [
        `You review a port of pull request ${item.pr}. Read the diff against the base with git diff ${baseOf(item.pr)}.`,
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
      if (gate.status !== "ERROR") return { gate, issues };
      return { gate, issues, uncovered: await deps.sonar.uncovered(config.project, number) };
    },

    async trialMerge(item, headSha): Promise<TrialMerge> {
      const branch = portBranch(item);
      const dir = join(config.worktrees, `pr-${item.pr}-trial`);
      await tools("git", ["-C", config.workDir, "fetch", remote, "+refs/heads/main:refs/remotes/origin/main", `refs/heads/${branch}`]);
      if (await hasWorktree(dir)) await tools("git", ["-C", config.workDir, "worktree", "remove", "--force", dir]);
      deps.makeDir(config.worktrees);
      await tools("git", ["-C", config.workDir, "worktree", "add", "--detach", dir, headSha]);
      try {
        // The proof is the port's own spec files: those it changed on the pin.
        const specs = (await tools("git", ["-C", dir, "diff", "--name-only", baseOf(item.pr), headSha])).split("\n").map((p) => p.trim()).filter(isSpec);
        const merged = await shell("git", ["merge", "--no-commit", "--no-ff", "origin/main"], dir);
        if (merged.code !== 0) {
          const conflicted = (await tools("git", ["-C", dir, "diff", "--name-only", "--diff-filter=U"])).split("\n").map((p) => p.trim()).filter((p) => p !== "");
          if (conflicted.length === 0) throw new Error(`The trial merge of ${branch} with main failed with exit code ${merged.code} and no conflict.`);
          return { outcome: "conflict", proof: "not_run", sentence: `${branch} conflicts with main in ${conflicted.join(", ")}.` };
        }
        await install(dir);
        const proof = await runTests(dir, specs);
        const said = proof === "pass" ? "passes" : proof === "fail" ? "fails" : "could not run";
        return { outcome: "clean", proof, sentence: `The proof ${said} on ${branch} merged with the current main.` };
      } finally {
        await tools("git", ["-C", config.workDir, "worktree", "remove", "--force", dir]).catch(() => undefined);
      }
    },

    async mainAnalysis() {
      return (await deps.sonar.lastAnalysis(config.project, "main"))?.sha ?? null;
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
