import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseJsonl } from "../src/tirion.js";
import { addedCases, caseTitles } from "../src/proofCases.js";
import { proofNotLaidSentence, slowCommandNote, DO_NOT_RUN_PROOF, INSTALL_TIMEOUT_MS, MERMAID_RULES, NO_REVIEWER_LINE, PORT_LINE_RULE, PROOF_CHANGED, REPRODUCE_TASK, RUNNER_MISSING, buildCrew, proofHash, firstLineOf, reviewerLimit, parsePortLine, cleanOutgoing, descriptionText, outputOf, parseReview, parseVerdict, prepareBaseCopy } from "../src/crew.js";
import type { CrewConfig, CrewDeps } from "../src/crew.js";
import { LONG, grows } from "./fast.js";

describe("the Porter's and the verdict's lines on long hostile text", () => {
  it("read decorated labels, and a value on a later line, as before", () => {
    expect(parseVerdict("Thinking.\n**VERDICT:** `VALID_TO_PORT`\n- REASON: the fix is missing **")).toEqual({ verdict: "VALID_TO_PORT", reason: "the fix is missing" });
    expect(parseVerdict("VERDICT:\n\n  OBSOLETE_IN_V13\nREASON:\n  it is gone.")).toEqual({ verdict: "OBSOLETE_IN_V13", reason: "it is gone." });
    expect(parseVerdict("VERDICT: !\nVERDICT: ALREADY_FIXED\nREASON: x").verdict).toBe("ALREADY_FIXED");
    expect(parsePortLine("PORT: DONE\n- **PORT: STUCK** \u2014 the build is slow. **")).toEqual({ kind: "stuck", sentence: "** \u2014 the build is slow." });
    expect(parsePortLine("PORT: STUCK: the build is slow.\nPORT: DONEX")).toEqual({ kind: "stuck", sentence: "the build is slow." });
    expect(parsePortLine("I said PORT: DONE")).toBeNull();
  });

  it("are quick on long runs of blank lines, spaces and decorations", () => {
    const value = grows((n) => [
      parseVerdict(`${"\n".repeat(n)}x`),
      parseVerdict(`VERDICT:${"\n".repeat(n)}`),
      parseVerdict(`${"REASON:\n".repeat(n)}`),
      parseVerdict(`VERDICT: VALID_TO_PORT\nREASON: a${" `".repeat(n)}b`),
      parsePortLine(`${"\n".repeat(n)}x`),
      parsePortLine(`PORT: STUCK ${" ".repeat(n)}x`),
    ]);
    expect(value[0]).toMatchObject({ verdict: null });
    expect(value[1]).toMatchObject({ verdict: null });
    expect(value[3]).toEqual({ verdict: "VALID_TO_PORT", reason: `a${" `".repeat(LONG)}b` });
    expect(value[4]).toBeNull();
    expect(value[5]).toEqual({ kind: "stuck", sentence: "x" });
  });
});
import { NOT_JUDGED, TEST_TIMED_OUT, commitMarker, commitOnce } from "../src/legs.js";
import type { Item, TirionCall } from "../src/legs.js";
import type { JournalEntry, JournalStore } from "../src/journal.js";
import type { Adoption } from "../src/orphans.js";
import type { SonarClient } from "../src/sonar.js";
import { NightEnded, NightStopped, ParkItem, ReviewerStopped, TirionStopped } from "../src/failures.js";

const diff = readFileSync(new URL("./fixtures/pr8514.diff", import.meta.url), "utf8");
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const item: Item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix flow arrows", createdAt: "2026-01-01T00:00:00Z", diagramType: "flowchart" };
const call = (step: string): TirionCall => ({ item: item.id, leg: "verdict", step, attempt: 1, key: `${item.id}/verdict/${step}/1` });
const SPEC = "packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts";
/** Whether a vitest run is the Examiner's package tests, which write their report to a package-tests file. */
const isPackageRun = (args: readonly string[]): boolean => args.some((a) => a.startsWith("--outputFile=") && a.includes("package-tests"));
/** The arguments that make vitest write its JSON report for the worktree `tree`. */
const JSON_ARGS = (tree: string): string[] => ["--reporter=json", `--outputFile=/wt/${tree}.tests.json`];

const config: CrewConfig = {
  copy: "fresh-branch/copy",
  upstream: "mermaid-js/mermaid",
  project: "fresh-branch_copy",
  issue: 1,
  pin: "1234567",
  baseBranch: "main",
  workDir: "/work",
  worktrees: "/wt",
  prompts: "/prompts",
  testCommand: ["./node_modules/.bin/vitest", "run"],
  model: "claude-sonnet-5-5",
  timeoutSec: 60,
  localRoots: { root: "/Users/nobody/fb", worktrees: "/Users/nobody/fb-trees", home: "/Users/nobody" },
};

function completed(text: string): string {
  return [
    JSON.stringify({ type: "stream_header", ts_unix_ms: 1, data: { session_id: "ses_1" } }),
    JSON.stringify({ type: "text_delta", ts_unix_ms: 2, data: { text } }),
    JSON.stringify({ type: "run_outcome", ts_unix_ms: 3, data: { outcome: { status: "completed" } } }),
  ].join("\n");
}

interface World {
  tools: (string | string[])[][];
  /** Where each pnpm call ran and its time limit. */
  installs: { cwd?: string; timeoutMs?: number }[];
  shells: { command: string; args: string[]; cwd: string; timeoutMs?: number }[];
  written: Record<string, string>;
  /** What each tool call answers, by a regex on "tool args". First match wins; a thrown string rejects. */
  answers: [RegExp, string | Error][];
  shellAnswer: (command: string, args: string[], cwd: string) => { code: number; stdout: string; stderr?: string; timedOut?: boolean; report?: string };
  tirionOut: string;
  tirionCode: number;
  /** What Tirion wrote to its error output. */
  tirionErr?: string;
  sonar: Partial<SonarClient>;
}

/** A vitest JSON report with these counts. */
function reportOf(c: { passed?: number; failed?: number; skipped?: number; failedSuites?: number; message?: string }): string {
  return JSON.stringify({
    numPassedTests: c.passed ?? 0,
    numFailedTests: c.failed ?? 0,
    numPendingTests: c.skipped ?? 0,
    numTodoTests: 0,
    numFailedTestSuites: c.failedSuites ?? 0,
    testResults: c.message === undefined ? [] : [{ message: c.message, assertionResults: [] }],
  });
}

function world(over: Partial<World> = {}): World {
  return { tools: [], installs: [], shells: [], written: {}, answers: [], shellAnswer: () => ({ code: 0, stdout: "" }), tirionOut: completed("VERDICT: VALID_TO_PORT\nREASON: The bug survives."), tirionCode: 0, sonar: {}, ...over };
}

function crewFor(w: World, extra: Partial<CrewDeps> = {}, crewConfig: CrewConfig = config) {
  const deps: CrewDeps = {
    tools: async (tool, args, opts) => {
      w.tools.push([tool, args]);
      if (tool === "pnpm") w.installs.push({ ...opts });
      const line = `${tool} ${args.join(" ")}`;
      for (const [pattern, answer] of w.answers) {
        if (!pattern.test(line)) continue;
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return "";
    },
    shell: async (command, args, cwd, opts) => {
      w.shells.push({ command, args, cwd, ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }) });
      const answer = w.shellAnswer(command, args, cwd);
      // A test run writes vitest's JSON report: the answer's own, else one test that passed (exit 0) or failed.
      const out = args.find((a) => a.startsWith("--outputFile="))?.slice("--outputFile=".length);
      if (out !== undefined && !answer.timedOut && answer.code !== 127) {
        w.written[out] = answer.report ?? reportOf(answer.code === 0 ? { passed: 1 } : { failed: 1 });
      }
      const { report: _report, ...rest } = answer;
      return rest;
    },
    tirion: async () => ({ code: w.tirionCode, stdout: w.tirionOut, ...(w.tirionErr === undefined ? {} : { stderr: w.tirionErr }) }),
    sonar: w.sonar as SonarClient,
    writeFile: (path, text) => {
      w.written[path] = text;
    },
    readFile: (path) => w.written[path] ?? null,
    makeDir: () => undefined,
    // The tests run as on a system without the network profile, so the commands they check stay as they are.
    platform: "linux",
    ...extra,
  };
  return buildCrew(crewConfig, deps);
}

/** The prompt file Tirion was given: the written file that ends with the shell rules. */
const promptOf = (w: World): string => Object.values(w.written).find((text) => text.includes("Shell rules:")) ?? "";

const ran = (w: World, pattern: RegExp): boolean => w.tools.some(([tool, args]) => pattern.test(`${tool} ${(args as string[]).join(" ")}`));

describe("outputOf", () => {
  it("puts what each blocking check printed under its name, and gives nothing when none printed anything", () => {
    expect(outputOf([{ check: "lint", output: " a.ts: error \n" }, { check: "proof run" }, { check: "types", output: "b.ts: error" }])).toEqual({
      output: "The lint check printed:\na.ts: error\n\nThe types check printed:\nb.ts: error",
    });
    expect(outputOf([{ check: "proof run" }, { check: "lint", output: "  " }])).toEqual({});
  });
});

describe("descriptionText", () => {
  it("lists the title, the body and the files", () => {
    const text = descriptionText(item, JSON.stringify({ title: "New title", body: " Body. \n", files: [{ path: "a.ts", additions: 1, deletions: 2 }, { path: "b.ts" }, null, { additions: 1 }] }));
    expect(text).toBe("# Pull request 7311: New title\n\nBody.\n\n## Files changed\n\n- a.ts (+1 -2)\n- b.ts\n");
  });

  it("says so when there is no body or no file, and keeps the queue's title when the answer is not JSON", () => {
    expect(descriptionText(item, JSON.stringify({ body: "", files: [] }))).toBe("# Pull request 7311: Fix flow arrows\n\nThe pull request has no description.\n\n## Files changed\n\nNone listed.\n");
    expect(descriptionText(item, "not json")).toContain("# Pull request 7311: Fix flow arrows");
  });
});

describe("the small readers", () => {
  it("reads a verdict and its reason from Tirion's text", () => {
    expect(parseVerdict("Some words.\nVERDICT: ALREADY_FIXED\nREASON: Fixed in the rewrite.")).toEqual({ verdict: "ALREADY_FIXED", reason: "Fixed in the rewrite." });
  });

  it("reads each of the four verdict names whole, digits included", () => {
    for (const name of ["ALREADY_FIXED", "VALID_TO_PORT", "NEEDS_DECISION", "OBSOLETE_IN_V13"]) {
      expect(parseVerdict(`Words.\nVERDICT: ${name}\nREASON: Because.`), name).toEqual({ verdict: name, reason: "Because." });
    }
    expect(parseVerdict("VERDICT: OBSOLETE_IN_V\nREASON: x").verdict).toBeNull();
    expect(parseVerdict("VERDICT: OBSOLETE_IN_V130\nREASON: x").verdict).toBeNull();
  });

  it("reads the decorations the other readers accept", () => {
    expect(parseVerdict("**VERDICT:** OBSOLETE_IN_V13\n**REASON:** v13 removed it.")).toEqual({ verdict: "OBSOLETE_IN_V13", reason: "v13 removed it." });
    expect(parseVerdict("VERDICT: `ALREADY_FIXED`\nREASON: `Fixed.`")).toEqual({ verdict: "ALREADY_FIXED", reason: "Fixed." });
    expect(parseVerdict("- VERDICT: VALID_TO_PORT\n- REASON: The bug survives.")).toEqual({ verdict: "VALID_TO_PORT", reason: "The bug survives." });
    expect(parseVerdict("> __VERDICT__: NEEDS_DECISION\nREASON: A default.").verdict).toBe("NEEDS_DECISION");
  });

  it("reads the OBSOLETE_IN_V13 verdict of pull request 8899 from Tirion's recorded stream", () => {
    const text = readFileSync(new URL("./fixtures/pr_8899_d6117d1_verdict_propose-1.jsonl", import.meta.url), "utf8");
    const out = parseVerdict(parseJsonl(text).finalText);
    expect(out.verdict).toBe("OBSOLETE_IN_V13");
    expect(out.reason).toContain("encodeEntities");
    expect(out.reason).toContain("v13 removed");
  });

  it("reads anything else as not judged, never as a decision", () => {
    expect(parseVerdict("I think it is fine.")).toEqual({ verdict: null, reason: NOT_JUDGED });
    expect(parseVerdict("VERDICT: MAYBE\nREASON: x")).toEqual({ verdict: null, reason: NOT_JUDGED });
    expect(parseVerdict("VERDICT: VALID_TO_PORT").reason).toBe("");
  });

  it("reads the reviewer's last PASS, FIX or DECISION line", () => {
    expect(parseReview(0, "PASS\n")).toEqual({ outcome: "pass", note: "" });
    expect(parseReview(0, "The diff adds a warning.\nFIX: Add the divergence entry for QUADRANT_POINT_INVALID.")).toEqual({ outcome: "fix", note: "Add the divergence entry for QUADRANT_POINT_INVALID." });
    expect(parseReview(0, "DECISION: It accepts `0,5`, which v12 rejects (D226).")).toEqual({ outcome: "decision", note: "It accepts `0,5`, which v12 rejects (D226)." });
    // The last line counts, whatever came before it.
    expect(parseReview(0, "FIX: Add the note.\nI added it myself in my head.\nPASS").outcome).toBe("pass");
    expect(parseReview(0, "PASS\n**DECISION:** Changes a default.")).toEqual({ outcome: "decision", note: "Changes a default." });
  });

  it("does not read DOWNGRADE, and makes no line or a failed run a decision", () => {
    const none = { outcome: "decision", note: "The reviewer gave no answer this program can read, so a person decides." };
    expect(parseReview(0, "DOWNGRADE: Touches the public API.")).toEqual(none);
    expect(parseReview(0, "unclear")).toEqual(none);
    expect(parseReview(0, "PASSED the checks\nFIX the docs")).toEqual(none);
    expect(parseReview(0, "FIX:")).toEqual(none);
    expect(parseReview(1, "PASS")).toEqual(none);
  });

  it("takes handles, bare numbers and upstream links out of outgoing text", () => {
    const text = cleanOutgoing("Port of #123 by @alice, see https://github.com/mermaid-js/mermaid/pull/5");
    expect(text).not.toContain("@");
    expect(text).not.toContain("#123");
    expect(text).not.toContain("github.com/mermaid-js");
    expect(text).toBe("Port of PR 123 by alice, see the upstream project");
  });

  it("turns owner/repo#1234 into PR 1234 and leaves the commit marker and email addresses alone", () => {
    expect(cleanOutgoing("Fixes mermaid-js/mermaid#1234 and #55 for @bob-x.")).toBe("Fixes PR 1234 and PR 55 for bob-x.");
    expect(cleanOutgoing("Port 7311\n\nFresh-Branch-Leg: 7311-08e038d-port")).toBe("Port 7311\n\nFresh-Branch-Leg: 7311-08e038d-port");
    expect(cleanOutgoing("Mail a@b.test about pr:7311@08e038d")).toBe("Mail a@b.test about pr:7311@08e038d");
  });
});

describe("the Verdict and the worktree", () => {
  it("makes a fresh verdict worktree detached at the pin, installs its dependencies, then asks Tirion", async () => {
    const w = world();
    const out = await crewFor(w).proposeVerdict(item, call("propose"));
    expect(out).toEqual({ verdict: "VALID_TO_PORT", reason: "The bug survives." });
    // The pin comes from the settings, never from the item id, whose seven characters are the upstream head.
    expect(ran(w, /worktree add --detach \/wt\/pr-7311-verdict 1234567/)).toBe(true);
    expect(ran(w, /-C \/wt\/pr-7311-verdict checkout --force --detach 1234567/)).toBe(true);
    expect(ran(w, /-C \/wt\/pr-7311-verdict clean -fdx -e node_modules/)).toBe(true);
    expect(ran(w, /-C \/wt\/pr-7311-verdict checkout -- \./)).toBe(true);
    expect(ran(w, /pnpm install --frozen-lockfile --prefer-offline/)).toBe(true);
    expect(w.installs).toEqual([{ cwd: "/wt/pr-7311-verdict", timeoutMs: INSTALL_TIMEOUT_MS }]);
    expect(ran(w, /08e038d|reset --hard|port\/7311/)).toBe(false);
    const prompt = promptOf(w);
    expect(prompt).toContain("Shell rules:");
    expect(prompt).toContain("7311");
  });

  it("gives Tirion the pull request as files in the prompts folder and tells it to read them", async () => {
    const view = JSON.stringify({ title: "Fix flow arrows", body: "Arrows pointed the wrong way.", files: [{ path: "packages/mermaid/src/flowDb.ts", additions: 3, deletions: 1 }] });
    const w = world({ answers: [[/pr view/, view], [/pr diff/, diff]] });
    await crewFor(w).proposeVerdict(item, call("propose"));
    expect(ran(w, /gh pr view 7311 --repo mermaid-js\/mermaid --json title,body,files/)).toBe(true);
    expect(ran(w, /gh pr diff 7311 --repo mermaid-js\/mermaid/)).toBe(true);
    expect(w.written["/prompts/pr-7311.diff"]).toBe(diff);
    const description = w.written["/prompts/pr-7311.description.md"]!;
    expect(description).toContain("Arrows pointed the wrong way.");
    expect(description).toContain("- packages/mermaid/src/flowDb.ts (+3 -1)");
    const prompt = promptOf(w);
    expect(prompt).toContain("/prompts/pr-7311.description.md");
    expect(prompt).toContain("/prompts/pr-7311.diff");
    expect(prompt).toContain("no network");
  });

  it("tells Tirion to follow Mermaid's migrate-pr-v13 skill for the verdict, with the divergence rule", async () => {
    const w = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(w).proposeVerdict(item, call("propose"));
    const prompt = promptOf(w);
    expect(prompt).toContain(".agents/skills/migrate-pr-v13/SKILL.md");
    expect(prompt).toContain("Steps 1 and 2");
    // One reading of Mermaid's rules: the same text the Porter and the Reviewer get, and not the old reading.
    expect(prompt).toContain(MERMAID_RULES);
    expect(prompt).not.toContain("The skill's reading");
    expect(prompt).not.toContain("a fix that differs from v12 is portable");
    expect(prompt).toContain("D-id");
    expect(prompt).toContain("Public API, a default in v12 and HTML labels are always NEEDS_DECISION.");
    expect(prompt).toContain("`VERDICT: <");
    expect(prompt).toMatch(/`REASON: <one sentence>`/);
  });

  it("tells the Porter to follow the skill's porting steps and keeps the pnpm rule", async () => {
    const portWorld = world({ tirionOut: completed("done"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(portWorld).port(item, call("port"), []);
    const prompt = promptOf(portWorld);
    expect(prompt).toContain(".agents/skills/migrate-pr-v13/SKILL.md");
    expect(prompt).toContain("Follow Mermaid's skill Steps 3 and 4 for the change itself; for Step 5, run only the spec files next to what you change and `./node_modules/.bin/eslint <files you changed>`; the program runs the package tests, the type check, the generated-files check and the v12 capture after you.");
    expect(prompt).not.toContain("Steps 3 to 5");
    expect(prompt).toContain("packages/conformance/divergences/<type>.json");
    expect(prompt).toContain("Do not run `pnpm regen`");
    expect(prompt).toContain("./node_modules/.bin/<tool>");
    expect(prompt).toContain(MERMAID_RULES);
    expect(prompt).toContain("Do not run `capture:v12` yourself: it takes minutes.");
    expect(prompt).toContain("write a line `CAPTURE: <type>: <one sentence saying why>` before your PORT line");
    // A repair is told the same rules.
    const repairWorld = world({ tirionOut: completed("done"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(repairWorld).port(item, call("repair"), ["new issues: 1"], "sonar");
    expect(promptOf(repairWorld)).toContain(MERMAID_RULES);
    expect(promptOf(repairWorld)).toContain("CAPTURE: <type>");
  });

  it("tells the Porter, the repair and the Proof step to keep every shell command short, and the verdict to read only", async () => {
    const rule = "Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed.";
    const portWorld = world({ tirionOut: completed("done"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(portWorld).port(item, call("port"), []);
    expect(promptOf(portWorld)).toContain(`Shell rules: ${rule} Never use run_in_background, and never use sleep.`);
    expect(promptOf(portWorld)).not.toContain("8 seconds");
    const repairWorld = world({ tirionOut: completed("done"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(repairWorld).port(item, call("repair"), ["new issues: 1"], "sonar");
    expect(promptOf(repairWorld)).toContain(rule);
    const proofWorld = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: completed("done") });
    await crewFor(proofWorld).writeProof(item, call("proof"));
    expect(promptOf(proofWorld)).toContain(rule);
    const verdictWorld = world();
    await crewFor(verdictWorld).proposeVerdict(item, call("propose"));
    expect(promptOf(verdictWorld)).toContain("8 seconds");
    expect(promptOf(verdictWorld)).not.toContain(rule);
  });

  it("starts the next port attempt by naming the shell command that ran past 120 seconds and took the last session down", async () => {
    const w = world({ tirionOut: fixture("pr_8183_6c8d62a_port_port-1.jsonl"), tirionCode: 1, tirionErr: fixture("pr_8183_6c8d62a_port_port-1.jsonl.err"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    const crew = crewFor(w);
    await expect(crew.port(item, call("port"), [])).rejects.toBeInstanceOf(TirionStopped);
    const first = Object.values(w.written).find((text) => text.includes("Shell rules:")) ?? "";
    expect(first).not.toContain("The last session ended");
    const command = "./node_modules/.bin/vitest run packages/conformance/src/flowchart packages/diagram-flowchart packages/diagram-agentflow packages/shared 2>&1 | tail -30; ./node_modules/.bin/tsc --noEmit -p packages/diagram-flowchart 2>&1 | tail -10";
    const again = { ...call("port"), attempt: 2, key: `${item.id}/verdict/port/2` };
    w.tirionOut = completed("done");
    w.tirionCode = 0;
    delete w.tirionErr;
    await crew.port(item, again, []);
    const second = w.written[`/prompts/${again.key.replace(/[^\w.-]+/g, "_")}.md`] ?? "";
    expect(second.startsWith(`${slowCommandNote(command)}\n\n`)).toBe(true);
    expect(second).toContain("The last session ended while a shell command was still running in the background: ./node_modules/.bin/vitest run packages/conformance/src/flowchart");
    expect(second).toContain("Do not run it again; the program runs the long checks.");
    // The note is said once: a third attempt, with the second finished, starts as an ordinary prompt.
    const third = { ...call("port"), attempt: 3, key: `${item.id}/verdict/port/3` };
    await crew.port(item, third, []);
    expect(w.written[`/prompts/${third.key.replace(/[^\w.-]+/g, "_")}.md`] ?? "").not.toContain("The last session ended");
  });

  it("says nothing about a command when the dropped session had no shell call in the background", async () => {
    const dropped = fixture("tirion-provider-dropped.jsonl");
    const w = world({ tirionOut: dropped, tirionCode: 1, answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    const crew = crewFor(w);
    await expect(crew.port(item, call("port"), [])).rejects.toBeInstanceOf(TirionStopped);
    const again = { ...call("port"), attempt: 2, key: `${item.id}/verdict/port/2` };
    w.tirionOut = completed("done");
    w.tirionCode = 0;
    await crew.port(item, again, []);
    expect(w.written[`/prompts/${again.key.replace(/[^\w.-]+/g, "_")}.md`] ?? "").not.toContain("The last session ended");
  });

  it("tells the Proof step only to write the test: no porting steps, and not to run the spec", async () => {
    const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: completed("done") });
    await crewFor(w).writeProof(item, call("proof"));
    const prompt = promptOf(w);
    expect(prompt).toContain("/prompts/pr-7311.diff");
    expect(prompt).toContain("Write only spec files, or files under packages/conformance/src/flowchart/ or e2e/diagrams/flowchart/nightly-check/.");
    expect(prompt).toContain("Keep every string and number the contributor added. Do not change the product code.");
    expect(prompt).toContain(DO_NOT_RUN_PROOF);
    expect(DO_NOT_RUN_PROOF).not.toContain("type checker");
    expect(prompt).not.toContain("You may run the type checker");
    expect(prompt).toContain("Shell rules:");
    expect(prompt).not.toContain("SKILL.md");
    expect(prompt).not.toContain("Steps 3 to 5");
    expect(prompt).not.toContain("divergences");
    expect(prompt).not.toContain("v13/docs/migration");
  });

  it("has the Reproduce step write a failing spec over the contributor's proof, and keeps it as the proof", async () => {
    const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: completed("done") });
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: "it('passes', () => {});" }] });
    w.shellAnswer = (command) => (command === "cat" ? { code: 0, stdout: "it('shows the bug', () => { expect(1).toBe(2); });" } : { code: 0, stdout: "" });
    const out = await crewFor(w).reproduceProof(item, call("reproduce"));
    expect(out).toEqual({ kept: expect.any(Number), values: expect.any(Number) });
    const prompt = promptOf(w);
    expect(prompt).toContain(REPRODUCE_TASK);
    expect(prompt).toContain(DO_NOT_RUN_PROOF);
    expect(prompt).toContain(`The contributor's test is already in this tree, in ${SPEC}.`);
    expect(prompt).toContain("/prompts/pr-7311.diff");
    expect(prompt).not.toContain("SKILL.md");
    // A fresh worktree at the pin, with the contributor's proof laid over it before Tirion starts.
    expect(ran(w, /-C \/wt\/pr-7311-verdict checkout --force --detach 1234567/)).toBe(true);
    expect(w.written[`/wt/pr-7311-verdict/${SPEC}`]).toBe("it('passes', () => {});");
    const bug = "it('shows the bug', () => { expect(1).toBe(2); });";
    // The spec is the Reproduce step's own, not the contributor's: it is recorded as not carried.
    expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!)).toEqual({ files: [{ path: SPEC, text: bug, hash: proofHash(bug), cases: [{ at: 0, removed: [""], added: [bug] }], titles: ["shows the bug"] }], carried: false });
    expect(await crewFor(w).proofCarried!(item)).toBe(false);
  });

  it("throws a Reproduce step's spec away when it is outside the allowed paths", async () => {
    const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, "packages/mermaid/src/flowDb.ts\n"]], tirionOut: completed("done") });
    expect(await crewFor(w).reproduceProof(item, call("reproduce"))).toEqual({ kept: 0, values: 0 });
    expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!)).toEqual({ files: [], carried: false });
  });

  it("takes a proof whose run Tirion's own completion check stopped, when the spec was written (the real .err of PR 7513)", async () => {
    const stopped = readFileSync(new URL("./fixtures/tirion-proof-check-stopped.err", import.meta.url), "utf8");
    const incomplete = JSON.stringify({ type: "run_outcome", data: { outcome: { status: "incomplete", reason: "recovery_exhausted" } }, ts_unix_ms: 1797601441483 });
    const logs: string[] = [];
    for (const step of ["proof", "reproduce"] as const) {
      const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: incomplete, tirionCode: 1, tirionErr: stopped });
      const crew = crewFor(w, { log: (line) => void logs.push(line) });
      const out = step === "proof" ? await crew.writeProof(item, call(step)) : await crew.reproduceProof(item, call(step));
      expect(out).toMatchObject({ kept: expect.any(Number) });
      expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!).files).toHaveLength(1);
    }
    expect(logs).toEqual([
      `7311: Tirion's own check stopped the proof step after it wrote ${SPEC}, so the program runs the spec on the untouched tree itself.`,
      `7311: Tirion's own check stopped the reproduce step after it wrote ${SPEC}, so the program runs the spec on the untouched tree itself.`,
    ]);

    // Without a spec written, it is the failure it looked like.
    const none = world({ answers: [[/pr diff/, diff]], tirionOut: incomplete, tirionCode: 1, tirionErr: stopped });
    await expect(crewFor(none).writeProof(item, call("proof"))).rejects.toThrow("Its own check stopped it before it wrote a spec.");
    // Without the warning, a failed proof step is a failure as before.
    const plain = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: incomplete, tirionCode: 1, tirionErr: "warning: something else" });
    await expect(crewFor(plain).writeProof(item, call("proof"))).rejects.toBeInstanceOf(TirionStopped);
    // The Verdict step never takes the warning as an answer.
    const verdict = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]], tirionOut: incomplete, tirionCode: 1, tirionErr: stopped });
    await expect(crewFor(verdict).proposeVerdict(item, call("propose"))).rejects.toBeInstanceOf(TirionStopped);
  });

  it("gives the Porter the same files", async () => {
    const w = world({ tirionOut: completed("done"), answers: [[/pr view/, "{}"], [/pr diff/, diff]] });
    await crewFor(w).port(item, call("port"), []);
    expect(promptOf(w)).toContain("/prompts/pr-7311.diff");
    expect(w.written["/prompts/pr-7311.diff"]).toBe(diff);
  });

  describe("the Porter's PORT line", () => {
    const stoppedErr = "warning: stopped early because the model did not produce a usable result after retrying. Completion recovery stopped: the check still fails after one request, with no file changed since.";
    const incomplete = JSON.stringify({ type: "run_outcome", data: { outcome: { status: "incomplete", reason: "recovery_exhausted" } }, ts_unix_ms: 1 });
    const failedWith = (text: string): string => [JSON.stringify({ type: "text_delta", ts_unix_ms: 2, data: { text } }), incomplete].join("\n");
    const portWorld = (text: string, over: Partial<World> = {}): World => world({ tirionOut: completed(text), answers: [[/pr view/, "{}"], [/pr diff/, diff]], ...over });

    it("ends the port and repair prompts with the PORT line rule", async () => {
      const w = portWorld("PORT: DONE");
      await crewFor(w).port(item, call("port"), []);
      expect(promptOf(w)).toContain(PORT_LINE_RULE);
      expect(PORT_LINE_RULE).toBe(
        "Finish with one line: `PORT: DONE`, or `PORT: PROOF_WRONG <one sentence>` if the proof spec tests something other than the bug (for example syntax that v12 and v13 both reject), or `PORT: NEEDS_DECISION <one sentence>` if making the proof pass needs a v12 syntax or default change, public API, or loosening an existing test. A tool limit, a slow command or a failing command is never NEEDS_DECISION. Ask for a capture with a CAPTURE line; for anything else you cannot do, end with `PORT: STUCK <one sentence>`.",
      );
      const repair = portWorld("PORT: DONE");
      await crewFor(repair).port(item, call("repair"), ["new issues: 1"]);
      expect(promptOf(repair)).toContain(PORT_LINE_RULE);
      expect(promptOf(repair).indexOf("new issues: 1")).toBeLessThan(promptOf(repair).indexOf(PORT_LINE_RULE));
    });

    it("reads each PORT line, the last one winning, and nothing else", () => {
      expect(parsePortLine("Work.\nPORT: DONE")).toEqual({ kind: "done" });
      expect(parsePortLine("PORT: PROOF_WRONG The cases leave out the label.")).toEqual({ kind: "proof_wrong", sentence: "The cases leave out the label." });
      expect(parsePortLine("Notes.\n\n`PORT: NEEDS_DECISION Optional labels change v12 syntax.`")).toEqual({ kind: "needs_decision", sentence: "Optional labels change v12 syntax." });
      expect(parsePortLine("**PORT: NEEDS_DECISION: it needs a default change.**")).toEqual({ kind: "needs_decision", sentence: "it needs a default change." });
      expect(parsePortLine("PORT: PROOF_WRONG First.\nPORT: DONE")).toEqual({ kind: "done" });
      expect(parsePortLine("PORT: PROOF_WRONG")).toEqual({ kind: "proof_wrong", sentence: "The Porter gave no reason." });
      expect(parsePortLine("PORT: NEEDS_DECISION")).toEqual({ kind: "needs_decision", sentence: "The Porter gave no reason." });
      expect(parsePortLine("Work.\nPORT: STUCK The capture tool hit its limit.")).toEqual({ kind: "stuck", sentence: "The capture tool hit its limit." });
      expect(parsePortLine("PORT: STUCK")).toEqual({ kind: "stuck", sentence: "The Porter gave no reason." });
      expect(parsePortLine("I think this needs a maintainer's decision.")).toBeNull();
      expect(parsePortLine("The line PORT: DONE is not at a line start.")).toBeNull();
      expect(parsePortLine("PORT: MAYBE")).toBeNull();
    });

    it("gives the Porter's line back from an ok run, and nothing on DONE or no line", async () => {
      const stop = portWorld("Work.\nPORT: PROOF_WRONG The cases leave out the label.");
      expect(await crewFor(stop).port(item, call("port"), [])).toEqual({ kind: "proof_wrong", sentence: "The cases leave out the label." });
      // A stop leaves the tree as it is: nothing is regenerated.
      expect(ran(stop, /gen|regen/)).toBe(false);
      const decide = portWorld("PORT: NEEDS_DECISION Public API changes.");
      expect(await crewFor(decide).port(item, call("port"), [])).toEqual({ kind: "needs_decision", sentence: "Public API changes." });
      expect(await crewFor(portWorld("PORT: DONE")).port(item, call("port"), [])).toEqual({ kind: "done" });
      expect(await crewFor(portWorld("All done.")).port(item, call("port"), [])).toEqual({ kind: "done" });
    });

    it("reads the line from a run that Tirion's own check stopped", async () => {
      for (const [text, kind] of [["PORT: PROOF_WRONG No label.", "proof_wrong"], ["PORT: NEEDS_DECISION Needs a v12 change.", "needs_decision"]] as const) {
        const w = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]], tirionOut: failedWith(`Explained.\n${text}`), tirionCode: 1, tirionErr: stoppedErr });
        expect(await crewFor(w).port(item, call("port"), [])).toMatchObject({ kind });
      }
    });

    it("retries a failed run with no PORT line, or with DONE, as it does today", async () => {
      for (const text of ["The fix needs a maintainer's decision.", "PORT: DONE"]) {
        const w = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]], tirionOut: failedWith(text), tirionCode: 1, tirionErr: stoppedErr });
        await expect(crewFor(w).port(item, call("port"), [])).rejects.toBeInstanceOf(TirionStopped);
      }
      const other = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]], tirionOut: failedWith("PORT: NEEDS_DECISION x"), tirionCode: 1, tirionErr: "warning: something else" });
      await expect(crewFor(other).port(item, call("port"), [])).rejects.toBeInstanceOf(TirionStopped);
    });

    it("7513's fourth port: the real final text has no PORT line, so it is retried, not read as a decision", async () => {
      const log = readFileSync(new URL("./fixtures/pr_7513_6ce8daa_port_port-4.jsonl", import.meta.url), "utf8");
      const text = parseJsonl(log).finalText;
      expect(text).toContain("What a maintainer must decide");
      expect(text).toMatch(/maintainer/);
      expect(parsePortLine(text)).toBeNull();
      const w = world({ answers: [[/pr view/, "{}"], [/pr diff/, diff]], tirionOut: log, tirionCode: 1, tirionErr: stoppedErr });
      await expect(crewFor(w).port(item, call("port"), [])).rejects.toBeInstanceOf(TirionStopped);
    });

    it("adds the Porter's sentence to the proof prompt of a rewrite, keeping the contributor's values", async () => {
      const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: completed("done") });
      await crewFor(w).writeProof(item, call("proof_again"), "The cases leave out the label.");
      const prompt = promptOf(w);
      expect(prompt).toContain("A porter found this proof wrong: The cases leave out the label.");
      expect(prompt).toContain("Keep every string and number the contributor added.");
      const plain = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], tirionOut: completed("done") });
      await crewFor(plain).writeProof(item, call("proof"));
      expect(promptOf(plain)).not.toContain("A porter found");
    });
  });

  it("fetches nothing from GitHub when the verdict was adopted", async () => {
    const w = world();
    const adopted = new Map([[`${item.id}/verdict/propose`, { item: item.id, leg: "verdict", step: "propose", finalText: "VERDICT: ALREADY_FIXED\nREASON: r", minutesSaved: 1 }]]);
    await crewFor(w, { adopted }).proposeVerdict(item, call("propose"));
    expect(ran(w, /gh pr/)).toBe(false);
  });

  it("scrubs a worktree that is already there instead of reusing what an earlier attempt left", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311-verdict\nHEAD abc\n"]] });
    await crewFor(w).proposeVerdict(item, call("propose"));
    expect(ran(w, /worktree add/)).toBe(false);
    expect(ran(w, /clean -fdx -e node_modules/)).toBe(true);
    expect(w.installs).toHaveLength(1);
  });

  it("throws when Tirion does not finish", async () => {
    const w = world({ tirionOut: JSON.stringify({ type: "failed", data: { message: "Tirion timed out." } }) });
    await expect(crewFor(w).proposeVerdict(item, call("propose"))).rejects.toThrow("did not finish the propose step");
  });

  it("runs Tirion with the shell sandbox off and says how it stopped, with the window's reset time", async () => {
    let argv: string[] = [];
    const w = world({ tirionOut: JSON.stringify({ type: "failed", data: { message: "Usage limit reached.", reset_at: "2026-12-21T17:30:00Z" } }) });
    const deps = crewFor(w);
    const error = await deps.proposeVerdict(item, call("propose")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TirionStopped);
    expect((error as TirionStopped).classification).toBe("window_limit");
    expect((error as TirionStopped).resetAt).toBe(Date.parse("2026-12-21T17:30:00Z"));
    const spy: CrewDeps = {
      tools: async () => "",
      shell: async () => ({ code: 0, stdout: "" }),
      tirion: async (a) => ((argv = a), { code: 0, stdout: completed("VERDICT: VALID_TO_PORT\nREASON: r") }),
      sonar: {} as SonarClient,
      writeFile: () => undefined,
      readFile: () => null,
      makeDir: () => undefined,
    };
    await buildCrew(config, spy).proposeVerdict(item, call("propose"));
    expect(argv[argv.indexOf("--shell-sandbox") + 1]).toBe("off");
  });
});

describe("a Tirion call that a killed worker left finished", () => {
  const never: CrewDeps["tirion"] = async () => {
    throw new Error("Tirion must not be called for an adopted result.");
  };
  const adoption = (leg: string, step: string, finalText: string): Map<string, Adoption> =>
    new Map([[`${item.id}/${leg}/${step}`, { item: item.id, leg, step, finalText, minutesSaved: 9 }]]);
  const touched = (w: World): boolean => ran(w, /worktree|checkout|clean|pnpm install/);

  it("gives the adopted verdict text, calls no Tirion and leaves the worktree as the dead call left it", async () => {
    const w = world();
    const adopted = adoption("verdict", "propose", "VERDICT: ALREADY_FIXED\nREASON: Fixed in the rewrite.");
    const out = await crewFor(w, { tirion: never, adopted }).proposeVerdict(item, call("propose"));
    expect(out).toEqual({ verdict: "ALREADY_FIXED", reason: "Fixed in the rewrite." });
    expect(touched(w)).toBe(false);
    expect(adopted.size).toBe(0);
  });

  it("takes an adopted result once: the next attempt at the step is a new call in a fresh worktree", async () => {
    const w = world();
    const crew = crewFor(w, { adopted: adoption("verdict", "propose", "VERDICT: ALREADY_FIXED\nREASON: r") });
    await crew.proposeVerdict(item, call("propose"));
    expect((await crew.proposeVerdict(item, call("propose"))).verdict).toBe("VALID_TO_PORT");
    expect(ran(w, /clean -fdx/)).toBe(true);
  });

  it("goes on from the dead call's worktree for the proof", async () => {
    const w = world({ answers: [[/pr diff/, diff], [/diff --name-only/, `${SPEC}\n`]], shellAnswer: () => ({ code: 0, stdout: diff }) });
    const out = await crewFor(w, { tirion: never, adopted: adoption("verdict", "proof", "done") }).writeProof(item, { ...call("proof") });
    expect(out).toMatchObject({ carried: true });
    expect(ran(w, /worktree add|clean -fdx|pnpm install/)).toBe(false);
    expect(ran(w, /-C \/wt\/pr-7311-verdict diff --name-only/)).toBe(true);
  });

  it("goes on from the dead call's port worktree, and regenerates there", async () => {
    const w = world();
    await crewFor(w, { tirion: never, adopted: adoption("port", "port", "done") }).port(item, { ...call("port"), leg: "port" }, []);
    // Only the pin's own worktree is made, for the generated-files check; the port worktree is left as it was.
    expect(ran(w, /pr-7311/)).toBe(false);
    expect(w.shells.some((s) => s.cwd === "/wt/pr-7311" && s.args[0] === "tools/workspace/check-generated-cli.ts")).toBe(true);
  });
});

describe("the Tirion journal in the crew", () => {
  it("journals each Tirion call with its worktree, prompt file and model, and its end", async () => {
    const writes: JournalEntry[] = [];
    const journal: JournalStore = { write: (e) => void writes.push(e), list: () => [], logPath: () => "/state/tirion/x.jsonl" };
    const w = world();
    await crewFor(w, {
      journal,
      now: () => new Date("2026-12-21T13:30:00Z"),
      tirion: async (_argv, _env, _cwd, hooks) => {
        hooks?.started(31);
        return { code: 0, stdout: w.tirionOut };
      },
    }).proposeVerdict(item, call("propose"));
    expect(writes.map((e) => e.pid)).toEqual([null, 31, 31]);
    expect(writes[0]).toMatchObject({ item: item.id, leg: "verdict", step: "propose", attempt: 1, worktree: "/wt/pr-7311-verdict", model: "claude-sonnet-5-5", logPath: "/state/tirion/x.jsonl" });
    expect(writes[0]!.promptFile).toMatch(/^\/prompts\/.*\.md$/);
    expect(writes[2]).toMatchObject({ classification: "ok", exitCode: 0 });
  });

  it("gives the spawn the moment the night's end plus ten minutes stops the call, and leaves the leg resumable when it did", async () => {
    const writes: JournalEntry[] = [];
    const journal: JournalStore = { write: (e) => void writes.push(e), list: () => [], logPath: () => "/state/tirion/x.jsonl" };
    const seen: (number | undefined)[] = [];
    const w = world();
    const crew = crewFor(
      w,
      {
        journal,
        tirion: async (_argv, _env, _cwd, hooks) => {
          seen.push(hooks?.stopAtMs);
          return { code: 143, stdout: "", timedOut: true, nightEnded: true };
        },
      },
      { ...config, stopTirionAtMs: 1_900_000_000_000 },
    );
    const error = await crew.proposeVerdict(item, call("propose")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NightEnded);
    expect((error as NightEnded).stoppedTirion).toBe(true);
    expect((error as Error).message).toContain("at the end of the night");
    expect(seen).toEqual([1_900_000_000_000]);
    expect(writes.at(-1)).toMatchObject({ classification: "timed_out" });
  });
});

describe("removing a worktree", () => {
  it("removes the verdict worktree with force, then prunes, and logs a plain sentence", async () => {
    const logs: string[] = [];
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311-verdict\nHEAD abc\n"]] });
    await crewFor(w, { log: (l) => logs.push(l) }).releaseWorktree(item, "verdict");
    const lines = w.tools.map(([tool, args]) => `${tool} ${(args as string[]).join(" ")}`);
    const remove = lines.findIndex((l) => l === "git -C /work worktree remove --force /wt/pr-7311-verdict");
    expect(remove).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf("git -C /work worktree prune")).toBeGreaterThan(remove);
    expect(logs).toEqual(["Removed the verdict worktree of pull request 7311 to free disk."]);
  });

  it("removes the port worktree, not the verdict one", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\nHEAD abc\n"]] });
    await crewFor(w).releaseWorktree(item, "port");
    expect(ran(w, /worktree remove --force \/wt\/pr-7311$/)).toBe(true);
    expect(ran(w, /pr-7311-verdict/)).toBe(false);
  });

  it("only prunes when the worktree is already gone", async () => {
    const w = world();
    await crewFor(w).releaseWorktree(item, "port");
    expect(ran(w, /worktree remove/)).toBe(false);
    expect(ran(w, /worktree prune/)).toBe(true);
  });

  it("logs a failure and still prunes, and never throws", async () => {
    const logs: string[] = [];
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\n"], [/worktree remove/, new Error("Directory not empty.")], [/worktree prune/, new Error("Locked.")]] });
    await crewFor(w, { log: (l) => logs.push(l) }).releaseWorktree(item, "port");
    expect(logs).toHaveLength(2);
    expect(logs[0]).toContain("could not be removed");
    expect(logs[1]).toContain("could not be pruned");
    // Without a log sink the same failures are silent.
    await crewFor(w).releaseWorktree(item, "port");
  });

  it("clears Tirion's code index in the worktree before it removes it", async () => {
    const order: string[] = [];
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311-verdict\n"]] });
    await crewFor(w, {
      tools: async (tool, args) => {
        order.push(`${tool} ${args.join(" ")}`);
        return tool === "git" && args.includes("list") ? "worktree /wt/pr-7311-verdict\n" : "";
      },
      shell: async (command, args, cwd) => {
        order.push(`shell ${command} ${args.join(" ")} in ${cwd}`);
        return { code: 0, stdout: "" };
      },
    }).releaseWorktree(item, "verdict");
    const clean = order.indexOf("shell tirion storage clean --class derived --yes in /wt/pr-7311-verdict");
    expect(clean).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("git -C /work worktree remove --force /wt/pr-7311-verdict")).toBeGreaterThan(clean);
  });

  it("writes a failed clean to the log as one sentence and still removes the worktree", async () => {
    const logs: string[] = [];
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\n"]], shellAnswer: () => ({ code: 1, stdout: "" }) });
    await crewFor(w, { log: (l) => logs.push(l) }).releaseWorktree(item, "port");
    expect(w.shells.find((s) => s.command === "tirion")).toMatchObject({ cwd: "/wt/pr-7311" });
    expect(ran(w, /worktree remove --force \/wt\/pr-7311$/)).toBe(true);
    expect(logs).toEqual(["Tirion's code index for /wt/pr-7311 could not be cleared: the clean command failed with exit code 1.", "Removed the port worktree of pull request 7311 to free disk."]);
  });

  it("does not stop the removal when the clean command cannot start", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\n"]] });
    await crewFor(w, { shell: async () => Promise.reject(new Error("Spawn failed.")) }).releaseWorktree(item, "port");
    expect(ran(w, /worktree remove --force \/wt\/pr-7311$/)).toBe(true);
  });

  it("runs no clean when there is no worktree to remove", async () => {
    const w = world();
    await crewFor(w).releaseWorktree(item, "port");
    expect(w.shells.some((s) => s.command === "tirion")).toBe(false);
  });

  it("leaves the saved proof alone", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311-verdict\n"]] });
    w.written["/wt/pr-7311.proof.json"] = "{}";
    await crewFor(w).releaseWorktree(item, "verdict");
    expect(w.written["/wt/pr-7311.proof.json"]).toBe("{}");
  });
});

describe("the Proof", () => {
  const files = (list: string): [RegExp, string][] => [[/diff --name-only/, list]];

  it("says the test is carried when every value the contributor added is in the spec", async () => {
    const w = world({ answers: [[/pr diff/, diff], ...files(`${SPEC}\n`), [/show 1234567:/, new Error("no such path")]], shellAnswer: () => ({ code: 0, stdout: diff }), tirionOut: completed("done") });
    const out = await crewFor(w).writeProof(item, call("proof"));
    expect(out.values).toBeGreaterThan(0);
    expect(out).toMatchObject({ carried: true, kept: out.values });
    expect(Object.keys(w.written).some((p) => p.endsWith("pr-7311.diff"))).toBe(true);
    // The proof is kept outside every worktree, so a fresh port worktree can carry it.
    // Its bytes and their hash: the proof is fixed once written. The cases it added at the pin (here a new spec), and
    // whether it kept every value, recorded next to it.
    expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!)).toEqual({ files: [{ path: SPEC, text: diff, hash: proofHash(diff), cases: [{ at: 0, removed: [], added: diff.split("\n") }], titles: caseTitles(diff.split("\n")) }], carried: true });
    // The titles of the tests the proof added, which each proof run must show as run.
    // (Here the proof's text is the fixture diff itself, so its context line's test counts too.)
    expect(caseTitles(diff.split("\n"))).toEqual(["should be able to parse 1 with a fractional part of zeros in points", "should be able to parse the whole chart"]);
    expect(await crewFor(w).proofCarried!(item)).toBe(true);
  });

  it("says it was rewritten when a value is missing from the spec", async () => {
    const w = world({ answers: [[/pr diff/, diff], ...files(`${SPEC}\n`)], shellAnswer: () => ({ code: 0, stdout: "// nothing here" }), tirionOut: completed("done") });
    const out = await crewFor(w).writeProof(item, call("proof"));
    expect(out.carried).toBe(false);
    expect(out.kept).toBeLessThan(out.values);
  });

  it("throws the work away when Tirion wrote outside the proof's paths", async () => {
    const w = world({ answers: [[/pr diff/, diff], ...files("packages/mermaid/src/diagrams/flowchart/flowDb.ts\n")], tirionOut: completed("done") });
    expect(await crewFor(w).writeProof(item, call("proof"))).toEqual({ carried: false, kept: 0, values: 0 });
    expect(ran(w, /reset --hard/)).toBe(false);
    expect(w.tools.filter(([, args]) => (args as string[]).includes("clean"))).toHaveLength(2);
    expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!)).toEqual({ files: [], carried: false });
  });

  it("says nothing about carried for a proof saved before it was recorded", async () => {
    const w = world();
    expect(await crewFor(w).proofCarried!(item)).toBeNull();
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: "x" }] });
    expect(await crewFor(w).proofCarried!(item)).toBeNull();
  });

  describe("a proof that adds .fails, .skip, .todo or .only of its own", () => {
    const PIN_SPEC = "import { it, expect } from 'vitest';\n\nit('old', () => {\n  expect(0).toBe(0);\n});\n";
    const contributor = [`diff --git a/${SPEC} b/${SPEC}`, `--- a/${SPEC}`, `+++ b/${SPEC}`, "@@ -3 +3 @@", "+it.skip('only on LA time', () => {});", "+it('keeps the label', () => {", "+  expect(label('A-->|lbl|B')).toBe('lbl');", "+});"].join("\n");
    const good = `${PIN_SPEC}it.skip('only on LA time', () => {});\nit('keeps the label', () => {\n  expect(label('A-->|lbl|B')).toBe('lbl');\n});\n`;
    const inverted = good.replace("it('keeps the label'", "it.fails('keeps the label'");
    const proofWorld = (first: string, second: string) => {
      let calls = 0;
      const w = world({ answers: [[/pr diff/, contributor], ...files(`${SPEC}\n`), [/show 1234567:/, PIN_SPEC]], tirionOut: completed("done") });
      w.shellAnswer = (command) => (command === "cat" ? { code: 0, stdout: calls <= 1 ? first : second } : { code: 0, stdout: "" });
      const deps: Partial<CrewDeps> = {
        tirion: async () => {
          calls += 1;
          return { code: 0, stdout: w.tirionOut };
        },
      };
      return { w, deps, calls: () => calls };
    };

    it("keeps the contributor's own skipped case and asks nothing more", async () => {
      const { w, deps, calls } = proofWorld(good, good);
      expect(await crewFor(w, deps).writeProof(item, call("proof"))).toMatchObject({ carried: true });
      expect(calls()).toBe(1);
    });

    it("rejects a proof that added it.fails, and asks the Proof step once more with what to leave out", async () => {
      const { w, deps, calls } = proofWorld(inverted, good);
      const logs: string[] = [];
      expect(await crewFor(w, { ...deps, log: (l) => logs.push(l) }).writeProof(item, call("proof"))).toMatchObject({ carried: true });
      expect(calls()).toBe(2);
      expect(w.written["/prompts/pr_7311_08e038d_verdict_proof_1-again.md"]).toContain("The proof added .fails(, which the contributor's test does not use.");
      expect(w.written["/prompts/pr_7311_08e038d_verdict_proof_1.md"]).not.toContain("The proof added");
      expect(logs).toContain("7311: the proof added .fails(, which the contributor's test does not use, so the Proof step is asked once more.");
      expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!).files[0].text).toBe(good);
    });

    it("parks the item when the second proof adds one again, and keeps no proof", async () => {
      const { w, deps, calls } = proofWorld(inverted, good.replace("it('keeps", "it.only('keeps"));
      const error = await crewFor(w, deps).writeProof(item, call("proof")).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ParkItem);
      expect((error as Error).message).toBe("The Proof step added .only to the contributor's test twice, so the proof was not kept.");
      expect(calls()).toBe(2);
      expect(JSON.parse(w.written["/wt/pr-7311.proof.json"]!)).toEqual({ files: [], carried: false });
    });
  });
});

describe("the base run", () => {
  const spec: [RegExp, string][] = [[/diff --name-only/, `${SPEC}\n`]];

  it("reads pass and fail from vitest's JSON report, in the verdict worktree as the proof left it", async () => {
    for (const [code, expected] of [[0, "pass"], [1, "fail"]] as const) {
      const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code, stdout: "" }) });
      expect(await crewFor(w).baseRun(item)).toEqual({ result: expected });
      expect(w.shells[0]).toMatchObject({ command: "./node_modules/.bin/vitest", args: ["run", SPEC, ...JSON_ARGS("pr-7311-verdict")], cwd: "/wt/pr-7311-verdict" });
      expect(ran(w, /clean/)).toBe(false);
    }
  });

  it("says not_run with the first error line when a spec did not load, though the exit code is not zero", async () => {
    const report = reportOf({ failedSuites: 1, message: "Error: Cannot find module './flowDb.js'\n    at load (vitest)" });
    const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 1, stdout: "", report }) });
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "not_run", sentence: "The tests did not run: Error: Cannot find module './flowDb.js'." });
  });

  it("says not_run with the first error line when the tests passed but vitest caught an unhandled error (exit 1)", async () => {
    const report = readFileSync(new URL("./fixtures/vitest-unhandled.json", import.meta.url), "utf8");
    const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 1, stdout: "Error: bug still here\nVitest caught 1 unhandled error during the test run.", report }) });
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "not_run", sentence: "The tests passed, but the run ended with an error: Error: bug still here." });
    // The same report with exit code 0 is a pass, and so is a run whose only skipped case is the contributor's.
    const ok = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 0, stdout: "", report }) });
    expect(await crewFor(ok).baseRun(item)).toEqual({ result: "pass" });
    const zone = readFileSync(new URL("./fixtures/vitest-zone.json", import.meta.url), "utf8");
    const skipped = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 0, stdout: "", report: zone }) });
    expect(await crewFor(skipped).baseRun(item)).toEqual({ result: "pass" });
  });

  it("says not_run when the proof's own case did not run, though another test in the file passed (exit 0)", async () => {
    const report = JSON.stringify({ numPassedTests: 1, numFailedTests: 0, numPendingTests: 2, testResults: [{ name: `/wt/pr-7311-verdict/${SPEC}`, assertionResults: [{ title: "other", status: "passed" }, { title: "draws the arrow", status: "skipped" }] }] });
    const proof = "describe.skip('v12', () => {\n  it('draws the arrow', () => {});\n});\n";
    const saved = (file: Record<string, unknown>) => {
      const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 0, stdout: "", report }) });
      w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [file] });
      return w;
    };
    const sentence = "The proof's case 'draws the arrow' did not run (inside a skipped block).";
    expect(await crewFor(saved({ path: SPEC, text: proof, titles: ["draws the arrow"] })).baseRun(item)).toEqual({ result: "not_run", sentence });
    // A proof saved before its titles were kept: they are read from its cases.
    expect(await crewFor(saved({ path: SPEC, text: proof, cases: addedCases(null, proof) })).baseRun(item)).toEqual({ result: "not_run", sentence });
    // With neither, the run is read as a whole.
    expect(await crewFor(saved({ path: SPEC, text: proof })).baseRun(item)).toEqual({ result: "pass" });
  });

  it("says not_run when every test was skipped, though the exit code is zero", async () => {
    const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 0, stdout: "", report: reportOf({ skipped: 2 }) }) });
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "not_run", sentence: "Every test was skipped, so none ran." });
  });

  it("says not_run with the first error line when no report was written, and never reads an earlier run's report", async () => {
    const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 1, stdout: "", stderr: "\nSyntaxError: Unexpected token\n", report: "" }) });
    w.written["/wt/pr-7311-verdict.tests.json"] = reportOf({ passed: 3 });
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "not_run", sentence: "The tests did not run: SyntaxError: Unexpected token." });
  });

  it("parks the item when the test runner is not found in the worktree (exit 127), not a not-checked result", async () => {
    const w = world({ answers: spec, shellAnswer: () => ({ code: 127, stdout: "" }) });
    const error = await crewFor(w).baseRun(item).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ParkItem);
    expect((error as Error).message).toBe(RUNNER_MISSING);
  });

  it("remakes a missing verdict worktree with the saved proof laid over the pin", async () => {
    const w = world({ answers: spec });
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: "proof text" }] });
    await crewFor(w).baseRun(item);
    expect(ran(w, /worktree add --detach \/wt\/pr-7311-verdict 1234567/)).toBe(true);
    expect(w.written[`/wt/pr-7311-verdict/${SPEC}`]).toBe("proof text");
  });

  it("does not run when no spec file changed", async () => {
    const w = world();
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "not_run" });
    expect(w.shells).toEqual([]);
  });

  it("gives the test run 10 minutes and says timed_out, never fail or pass, when it hit its limit", async () => {
    const w = world({ answers: [...spec, [/worktree list/, "worktree /wt/pr-7311-verdict\n"]], shellAnswer: () => ({ code: 1, stdout: "", timedOut: true }) });
    expect(await crewFor(w).baseRun(item)).toEqual({ result: "timed_out" });
    expect(w.shells[0]).toMatchObject({ command: "./node_modules/.bin/vitest", timeoutMs: 600_000 });
  });
});

describe("the Porter and the Examiner", () => {
  const twoTests = 'it("a", () => { expect(1).toBe(1); });\nit("b", () => { expect(2).toBe(2); });\n';
  const oneTest = 'it("a", () => { expect(1).toBe(1); });\n';

  it("asks Tirion in build mode, and passes SonarQube's words on a repair", async () => {
    const w = world({ tirionOut: completed("done") });
    await crewFor(w).port(item, call("port"), ["new issues: 2, needs 0", "S1854 at flowDb.ts line 88"]);
    const prompt = promptOf(w);
    expect(prompt).toContain("Fix exactly this");
    expect(prompt).toContain("S1854 at flowDb.ts line 88");
    const w2 = world({ tirionOut: completed("done") });
    await crewFor(w2).port(item, call("port"), []);
    expect(promptOf(w2)).not.toContain("Fix exactly this");
  });

  const REMOTE = "feedfacefeedfacefeedfacefeedfacefeedface";
  const remoteAnswers = (message: string): [RegExp, string][] => [
    [/ls-remote/, `${REMOTE}\trefs/heads/port/7311\n`],
    [/log --format/, `${REMOTE}\x1f${message}\n\x1e\n`],
  ];

  it("puts a fresh port worktree at the pin when the copy has no port branch, with the proof laid over it", async () => {
    const w = world({ tirionOut: completed("done") });
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: "proof text" }] });
    await crewFor(w).port(item, call("port"), []);
    expect(ran(w, /fetch/)).toBe(false);
    expect(ran(w, /-C \/wt\/pr-7311 checkout --force -B port\/7311 1234567/)).toBe(true);
    expect(ran(w, /-C \/wt\/pr-7311 clean -fdx -e node_modules/)).toBe(true);
    expect(w.written[`/wt/pr-7311/${SPEC}`]).toBe("proof text");
    expect(w.installs.filter((i) => i.cwd !== "/wt/pin")).toEqual([{ cwd: "/wt/pr-7311", timeoutMs: INSTALL_TIMEOUT_MS }]);
    expect(ran(w, /reset --hard|--force-with-lease|push/)).toBe(false);
  });

  it("fetches the copy's port branch and puts the worktree at its head, never behind it", async () => {
    const w = world({ tirionOut: completed("done"), answers: remoteAnswers("Port 7311\n\nFresh-Branch-Leg: 7311-abc1234-port") });
    await crewFor(w).port(item, call("repair"), ["new issues: 1"]);
    expect(ran(w, /git fetch origin refs\/heads\/port\/7311/)).toBe(true);
    expect(ran(w, new RegExp(`log --format=\\S+ ${REMOTE} \\^1234567`))).toBe(true);
    expect(ran(w, new RegExp(`checkout --force -B port/7311 ${REMOTE}`))).toBe(true);
    expect(ran(w, /reset --hard/)).toBe(false);
  });

  it("parks the item before Tirion runs when the port branch holds a commit that is not ours", async () => {
    const w = world({ tirionOut: completed("done"), answers: remoteAnswers("A fix pushed by hand.") });
    const error = await crewFor(w).port(item, call("port"), []).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ParkItem);
    expect((error as Error).message).toBe("Someone else pushed to port/7311.");
    expect(ran(w, /checkout/)).toBe(false);
    expect(Object.keys(w.written)).toEqual([]);
  });

  it("is green when the proof passes and nothing was weakened", async () => {
    const w = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: 0, stdout: c === "cat" ? twoTests : "" }) });
    expect(await crewFor(w).examine(item)).toMatchObject({ green: true, fixturesOutsideType: 0 });
  });

  it("is not green when a forbidden file changed, a spec lost a test or the proof fails", async () => {
    const forbidden = world({ answers: [[/diff --name-only/, `${SPEC}\n.github/workflows/ci.yml\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: 0, stdout: c === "cat" ? twoTests : "" }) });
    expect(await crewFor(forbidden).examine(item)).toMatchObject({ green: false, check: "allowed files" });
    expect((await crewFor(forbidden).examine(item)).sentence).toContain(".github/workflows/ci.yml");
    const weak = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: 0, stdout: c === "cat" ? oneTest : "" }) });
    expect((await crewFor(weak).examine(item)).sentence).toContain("weakened");
    const failing = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: c.endsWith("vitest") ? 1 : 0, stdout: twoTests }) });
    expect((await crewFor(failing).examine(item)).sentence).toContain("still fails");
    expect((await crewFor(failing).examine(item)).check).toBe("proof run");
    expect((await crewFor(weak).examine(item)).check).toBe("weakened spec");
    const noRun = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: c === "cat" ? 0 : 127, stdout: twoTests }) });
    await expect(crewFor(noRun).examine(item)).rejects.toThrow(RUNNER_MISSING);
    const noSpec = world({ answers: [[/diff --name-only/, "packages/mermaid/src/a.ts\n"]] });
    expect((await crewFor(noSpec).examine(item)).sentence).toContain("no spec file");
  });

  it("3. blocks any change to the proof the Proof step saved, byte for byte", async () => {
    // The spec is new on the pin and not committed yet, so only the saved proof can show what the Porter changed.
    const looser = 'it("a", () => { expect(1).toBe(1); });\nit("b", () => { });\n';
    const exam = async (now: string | null, saved: Record<string, unknown> = { path: SPEC, text: twoTests, hash: proofHash(twoTests) }) => {
      const w = world({
        answers: [[/diff --name-only/, ""], [/ls-files --others/, `${SPEC}\n`], [/show 1234567:/, new Error("no such path")]],
        shellAnswer: (c) => (c === "cat" ? (now === null ? { code: 1, stdout: "" } : { code: 0, stdout: now }) : { code: 0, stdout: "" }),
      });
      w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [saved] });
      return crewFor(w).examine(item);
    };
    const changes = [
      looser,
      oneTest,
      twoTests.replace('it("b"', 'it.skip("b"'),
      // The three changes a count of tests and expects cannot see.
      twoTests.replace('it("b"', 'it.fails("b"'),
      twoTests.replace("expect(2).toBe(2)", "expect(2).not.toBe(3)"),
      twoTests.replace("expect(2).toBe(2)", "expect(2).toBe(5)"),
      `${twoTests}it("c", () => { expect(3).toBe(3); });\n`,
      null,
    ];
    for (const now of changes) {
      const out = await exam(now);
      expect(out, String(now)).toMatchObject({ green: false, check: "proof changed" });
      expect(out.sentence).toBe(PROOF_CHANGED);
    }
    expect((await exam(twoTests)).green).toBe(true);
    // A proof saved before hashes were kept is compared with its bytes.
    expect((await exam(twoTests, { path: SPEC, text: twoTests })).green).toBe(true);
    expect((await exam(oneTest, { path: SPEC, text: twoTests })).sentence).toBe(PROOF_CHANGED);
  });

  it("3. still compares a spec that was there at the pin with the pin", async () => {
    const w = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show 1234567:/, twoTests]], shellAnswer: (c) => ({ code: 0, stdout: c === "cat" ? oneTest : "" }) });
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: oneTest }] });
    expect((await crewFor(w).examine(item)).sentence).toContain("tests-dropped");
  });

  it("2. repairs a send-back in the same worktree: no checkout, no clean, no install", async () => {
    const w = world({ tirionOut: completed("done"), answers: [[/worktree list/, "worktree /wt/pr-7311\n"]] });
    await crewFor(w).port(item, call("send_back"), ["Too wide."], "reviewer", "same");
    expect(ran(w, /pr-7311 (checkout|clean|reset|read-tree)|ls-remote/)).toBe(false);
    expect(w.installs.filter((i) => i.cwd === "/wt/pr-7311")).toEqual([]);
    expect(promptOf(w)).toContain("- Too wide.");
    // A worktree that is not there at all is made fresh, since there is nothing to keep.
    const gone = world({ tirionOut: completed("done") });
    await crewFor(gone).port(item, call("send_back"), ["Too wide."], "reviewer", "same");
    expect(ran(gone, /checkout --force -B port\/7311/)).toBe(true);
  });

  it("1. builds a later round's port from the copy's current main, on top of the port branch", async () => {
    const MAIN = "ma1n000";
    const w = world({
      tirionOut: completed("done"),
      answers: [...remoteAnswers("Port 7311\n\nFresh-Branch-Leg: 7311-abc1234-port"), [/rev-parse refs\/remotes\/origin\/main/, `${MAIN}\n`], [/--git-path MERGE_HEAD/, "/work/.git/worktrees/pr-7311/MERGE_HEAD\n"]],
    });
    await crewFor(w).port(item, { ...call("port"), leg: "port" }, [], undefined, "base");
    expect(ran(w, /git -C \/work fetch origin \+refs\/heads\/main:refs\/remotes\/origin\/main/)).toBe(true);
    expect(ran(w, new RegExp(`checkout --force -B port/7311 ${REMOTE}`))).toBe(true);
    expect(ran(w, new RegExp(`-C /wt/pr-7311 read-tree -u --reset ${MAIN}`))).toBe(true);
    // The next commit has main as its second parent: one new commit on top of port/7311, never a force-push.
    expect(w.written["/work/.git/worktrees/pr-7311/MERGE_HEAD"]).toBe(`${MAIN}\n`);
    expect(w.written["/wt/pr-7311.base"]).toBe(`${MAIN}\n`);
    expect(ran(w, /reset --hard|--force-with-lease|push/)).toBe(false);
    // The Examiner then compares with that main, not with the pin.
    const exam = world({ answers: [[/diff --name-only/, ""]] });
    exam.written["/wt/pr-7311.base"] = `${MAIN}\n`;
    await crewFor(exam).examine(item);
    expect(ran(exam, new RegExp(`diff --name-only ${MAIN}$`))).toBe(true);
    // With no port branch on the copy, the worktree is simply put at main.
    const none = world({ tirionOut: completed("done"), answers: [[/rev-parse refs\/remotes\/origin\/main/, `${MAIN}\n`]] });
    await crewFor(none).port(item, call("port"), [], undefined, "base");
    expect(ran(none, new RegExp(`checkout --force -B port/7311 ${MAIN}`))).toBe(true);
    expect(ran(none, /read-tree/)).toBe(false);
  });

  describe("two ports put their proof in the same spec (flowDb.spec.ts), and A merged before B's next round", () => {
    const MAIN = "ma1n000";
    const PIN_SPEC = "describe('flowDb', () => {\n  it('old', () => {\n    expect(0).toBe(0);\n  });\n});\n";
    const add = (...cases: string[]): string => PIN_SPEC.replace(/\n\}\);\n$/, `\n${cases.join("\n")}\n});\n`);
    const A = ["  it('A one', () => {\n    expect(1).toBe(1);\n  });", "  it('A two', () => {\n    expect(2).toBe(2);\n  });"];
    const B = ["  it('B', () => {\n    expect(3).toBe(3);\n  });"];
    const proofB = add(...B);
    const onMain = add(...A);
    const laid = add(...A, ...B);
    const roundTwo = (mainSpec: string | Error, saved: Record<string, unknown> = { path: SPEC, text: proofB, hash: proofHash(proofB), cases: addedCases(PIN_SPEC, proofB) }) => {
      const w = world({
        tirionOut: completed("done"),
        answers: [
          ...remoteAnswers("Port 7311\n\nFresh-Branch-Leg: 7311-abc1234-port"),
          [/rev-parse refs\/remotes\/origin\/main/, `${MAIN}\n`],
          [/--git-path MERGE_HEAD/, "/work/.git/worktrees/pr-7311/MERGE_HEAD\n"],
          [/show 1234567:/, PIN_SPEC],
          [new RegExp(`show ${MAIN}:`), mainSpec],
        ],
      });
      w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [saved] });
      return w;
    };

    it("lays B's added cases onto the spec as it is on main, so A's merged tests stay", async () => {
      const w = roundTwo(onMain);
      await crewFor(w).port(item, { ...call("port"), leg: "port" }, [], undefined, "base");
      expect(w.written[`/wt/pr-7311/${SPEC}`]).toBe(laid);
      // A proof saved before its cases were kept is laid from its bytes and the pin's file the same way.
      const old = roundTwo(onMain, { path: SPEC, text: proofB });
      await crewFor(old).port(item, { ...call("port"), leg: "port" }, [], undefined, "base");
      expect(old.written[`/wt/pr-7311/${SPEC}`]).toBe(laid);
    });

    it("examines the laid spec as the fixed proof, and B's whole saved file as a changed and weakened one", async () => {
      const exam = async (inTree: string) => {
        const w = roundTwo(onMain);
        w.answers.unshift([/diff --name-only/, `${SPEC}\n`], [/worktree list/, "worktree /wt/pr-7311\n"]);
        w.written["/wt/pr-7311.base"] = `${MAIN}\n`;
        // The proof run's report shows B's own case as run: the proof counts only when its own cases ran.
        const report = JSON.stringify({ numPassedTests: 3, numFailedTests: 0, testResults: [{ name: `/wt/pr-7311/${SPEC}`, assertionResults: ["old", "A one", "A two", "B"].map((title) => ({ title, status: "passed" })) }] });
        w.shellAnswer = (c) => ({ code: 0, stdout: c === "cat" ? inTree : "", ...(c.endsWith("vitest") ? { report } : {}) });
        return crewFor(w).examine(item);
      };
      expect(await exam(laid)).toMatchObject({ green: true });
      const whole = await exam(proofB);
      expect(whole.sentence).toContain(PROOF_CHANGED);
      expect(whole.sentence).toContain("tests-dropped");
    });

    it("parks the item, before Tirion runs, when the cases cannot be laid onto main", async () => {
      const w = roundTwo(new Error("no such path"));
      const error = await crewFor(w).port(item, { ...call("port"), leg: "port" }, [], undefined, "base").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ParkItem);
      expect((error as Error).message).toBe(proofNotLaidSentence(SPEC, "main"));
      expect((error as Error).message).toBe(`The proof's cases in ${SPEC} could not be laid onto ${SPEC} as it is on main, so the port was not started.`);
      expect(w.shells.some((s) => s.command === "tirion")).toBe(false);
      // The examination of such a tree says the proof changed.
      const exam = roundTwo(new Error("no such path"));
      exam.answers.unshift([/diff --name-only/, `${SPEC}\n`], [/worktree list/, "worktree /wt/pr-7311\n"]);
      exam.written["/wt/pr-7311.base"] = `${MAIN}\n`;
      exam.shellAnswer = (c) => ({ code: 0, stdout: c === "cat" ? proofB : "" });
      expect((await crewFor(exam).examine(item)).sentence).toContain(PROOF_CHANGED);
    });
  });

  it("6. tells the Porter when the Reviewer sent the port back", async () => {
    const w = world({ tirionOut: completed("done") });
    await crewFor(w).port(item, call("send_back"), ["The change goes further than the proof."], "reviewer");
    const prompt = promptOf(w);
    expect(prompt).toContain("The Reviewer sent the port back once. Fix exactly this");
    expect(prompt).toContain("- The change goes further than the proof.");
  });

  it("does not count a new spec file as weakened", async () => {
    const w = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, new Error("no such path")]], shellAnswer: () => ({ code: 0, stdout: oneTest }) });
    expect((await crewFor(w).examine(item)).green).toBe(true);
  });
});

describe("the base copy at start-up", () => {
  const calls: { args: string[]; cwd?: string; timeoutMs?: number }[] = [];
  const tools = (fail: boolean) => async (_tool: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }) => {
    calls.push({ args, ...opts });
    if (fail) throw new Error("ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile.");
    return "";
  };

  it("installs from the lockfile in the clone and finds the test runner there", async () => {
    calls.length = 0;
    const seen: string[] = [];
    await prepareBaseCopy(tools(false), "/work", (p) => (seen.push(p), true));
    expect(calls).toEqual([{ args: ["install", "--frozen-lockfile"], cwd: "/work", timeoutMs: INSTALL_TIMEOUT_MS }]);
    expect(seen).toEqual(["/work/node_modules/.bin/vitest"]);
  });

  it("stops the night when the test runner is missing or the install fails", async () => {
    const missing = await prepareBaseCopy(tools(false), "/work", () => false).catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(NightStopped);
    expect((missing as Error).message).toBe("The test runner ./node_modules/.bin/vitest was not found in the base copy, so the night cannot run.");
    await expect(prepareBaseCopy(tools(true), "/work", () => true)).rejects.toThrow(/could not be installed/);
  });
});

describe("the trial merge on a named remote", () => {
  it("fetches from the remote the config names, not from origin", async () => {
    const w = world({ answers: [[/diff --name-only 1234567 8bd6ead/, `${SPEC}\n`]], shellAnswer: () => ({ code: 0, stdout: "" }) });
    const named = crewFor(w, {}, { ...config, remote: "https://github.com/me/empty.git" });
    await named.trialMerge(item, "8bd6ead");
    expect(ran(w, /git -C \/work fetch https:\/\/github.com\/me\/empty.git \+refs\/heads\/main:refs\/remotes\/origin\/main refs\/heads\/port\/7311/)).toBe(true);
    expect(ran(w, /fetch origin/)).toBe(false);
  });
});
describe("the trial merge (point 2)", () => {
  const HEAD = "8bd6ead";
  const answers: [RegExp, string][] = [[/--diff-filter=U/, "packages/mermaid/src/diagrams/flowchart/flowDb.ts\n"], [/diff --name-only 1234567 8bd6ead/, `${SPEC}\npackages/mermaid/src/a.ts\n`]];

  it("merges the port head with the copy's current main in a scratch worktree and runs the proof there", async () => {
    const w = world({ answers, shellAnswer: () => ({ code: 0, stdout: "" }) });
    const trial = await crewFor(w).trialMerge(item, HEAD);
    expect(trial).toEqual({ outcome: "clean", proof: "pass", sentence: "The proof passes on port/7311 merged with the current main." });
    expect(ran(w, /git -C \/work fetch origin \+refs\/heads\/main:refs\/remotes\/origin\/main refs\/heads\/port\/7311/)).toBe(true);
    expect(ran(w, /worktree add --detach \/wt\/pr-7311-trial 8bd6ead/)).toBe(true);
    expect(w.shells.map((s) => [s.command, ...s.args].join(" "))).toEqual(["git -c core.hooksPath=/dev/null merge --no-commit --no-ff origin/main", ["./node_modules/.bin/vitest", "run", SPEC, ...JSON_ARGS("pr-7311-trial")].join(" ")]);
    expect(w.shells.every((s) => s.cwd === "/wt/pr-7311-trial")).toBe(true);
    expect(ran(w, /worktree remove --force \/wt\/pr-7311-trial/)).toBe(true);
    expect(ran(w, /push|merge --abort/)).toBe(false);
  });

  it("reports a conflict without running the proof, and a failing proof", async () => {
    const conflict = world({ answers, shellAnswer: (c) => ({ code: c === "git" ? 1 : 0, stdout: "" }) });
    expect(await crewFor(conflict).trialMerge(item, HEAD)).toMatchObject({ outcome: "conflict", proof: "not_run", sentence: "port/7311 conflicts with main in packages/mermaid/src/diagrams/flowchart/flowDb.ts." });
    expect(conflict.shells).toHaveLength(1);
    expect(ran(conflict, /worktree remove --force/)).toBe(true);
    const failing = world({ answers, shellAnswer: (c) => ({ code: c === "git" ? 0 : 1, stdout: "" }) });
    expect(await crewFor(failing).trialMerge(item, HEAD)).toMatchObject({ outcome: "clean", proof: "fail" });
  });

  it("throws when the merge fails without a conflict, and still removes the scratch worktree", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311-trial\n"]], shellAnswer: () => ({ code: 128, stdout: "" }) });
    await expect(crewFor(w).trialMerge(item, HEAD)).rejects.toThrow("no conflict");
    expect(w.tools.filter(([, args]) => (args as string[]).includes("remove"))).toHaveLength(2);
  });

  it("gives the merge and the proof 10 minutes each, and says timed_out when the proof hit its limit", async () => {
    const w = world({ answers, shellAnswer: (c) => (c === "git" ? { code: 0, stdout: "" } : { code: 1, stdout: "", timedOut: true }) });
    expect(await crewFor(w).trialMerge(item, HEAD)).toEqual({ outcome: "clean", proof: "timed_out", sentence: "The proof did not finish in 10 minutes on port/7311 merged with the current main." });
    expect(w.shells.map((s) => s.timeoutMs)).toEqual([600_000, 600_000]);
  });

  it("does not run the proof when the merge itself hit its limit, and still removes the scratch worktree", async () => {
    const w = world({ answers, shellAnswer: () => ({ code: 1, stdout: "", timedOut: true }) });
    expect(await crewFor(w).trialMerge(item, HEAD)).toMatchObject({ outcome: "clean", proof: "timed_out", sentence: "The trial merge of port/7311 with main did not finish in 10 minutes, so the proof was not run." });
    expect(w.shells).toHaveLength(1);
    expect(ran(w, /worktree remove --force \/wt\/pr-7311-trial/)).toBe(true);
  });
});

describe("a copy whose default branch is develop", () => {
  const develop: CrewConfig = { ...config, baseBranch: "develop" };
  const HEAD = "8bd6ead";
  const REMOTE = "feedfacefeedfacefeedfacefeedfacefeedface";
  const remoteAnswers = (message: string): [RegExp, string][] => [
    [/ls-remote/, `${REMOTE}\trefs/heads/port/7311\n`],
    [/log --format/, `${REMOTE}\x1f${message}\n\x1e\n`],
  ];
  const trialAnswers: [RegExp, string][] = [[/--diff-filter=U/, "packages/mermaid/src/diagrams/flowchart/flowDb.ts\n"], [/diff --name-only 1234567 8bd6ead/, `${SPEC}\n`]];

  it("builds a later round's port from develop, and names develop in no ref of main", async () => {
    const DEV = "de7e100";
    const w = world({
      tirionOut: completed("done"),
      answers: [...remoteAnswers("Port 7311\n\nFresh-Branch-Leg: 7311-abc1234-port"), [/rev-parse refs\/remotes\/origin\/develop/, `${DEV}\n`], [/--git-path MERGE_HEAD/, "/work/.git/worktrees/pr-7311/MERGE_HEAD\n"]],
    });
    await crewFor(w, {}, develop).port(item, { ...call("port"), leg: "port" }, [], undefined, "base");
    expect(ran(w, /git -C \/work fetch origin \+refs\/heads\/develop:refs\/remotes\/origin\/develop$/)).toBe(true);
    expect(ran(w, new RegExp(`-C /wt/pr-7311 read-tree -u --reset ${DEV}`))).toBe(true);
    expect(w.written["/wt/pr-7311.base"]).toBe(`${DEV}\n`);
    expect(ran(w, /origin\/main|heads\/main/)).toBe(false);
  });

  it("merges the port head with origin/develop in the trial merge and says develop in its sentences", async () => {
    const w = world({ answers: trialAnswers, shellAnswer: () => ({ code: 0, stdout: "" }) });
    const trial = await crewFor(w, {}, develop).trialMerge(item, HEAD);
    expect(trial).toEqual({ outcome: "clean", proof: "pass", sentence: "The proof passes on port/7311 merged with the current develop." });
    expect(ran(w, /git -C \/work fetch origin \+refs\/heads\/develop:refs\/remotes\/origin\/develop refs\/heads\/port\/7311/)).toBe(true);
    expect(w.shells[0]).toMatchObject({ command: "git", args: ["-c", "core.hooksPath=/dev/null", "merge", "--no-commit", "--no-ff", "origin/develop"] });
    expect(ran(w, /origin\/main|heads\/main/)).toBe(false);
    const conflict = world({ answers: trialAnswers, shellAnswer: (c) => ({ code: c === "git" ? 1 : 0, stdout: "" }) });
    expect(await crewFor(conflict, {}, develop).trialMerge(item, HEAD)).toMatchObject({ outcome: "conflict", sentence: "port/7311 conflicts with develop in packages/mermaid/src/diagrams/flowchart/flowDb.ts." });
    const slow = world({ answers: trialAnswers, shellAnswer: () => ({ code: 1, stdout: "", timedOut: true }) });
    expect(await crewFor(slow, {}, develop).trialMerge(item, HEAD)).toMatchObject({ sentence: "The trial merge of port/7311 with develop did not finish in 10 minutes, so the proof was not run." });
    const broken = world({ answers: [], shellAnswer: () => ({ code: 128, stdout: "" }) });
    await expect(crewFor(broken, {}, develop).trialMerge(item, HEAD)).rejects.toThrow("The trial merge of port/7311 with develop failed with exit code 128");
  });
});

describe("the Reviewer", () => {
  const PORT_DIFF = "diff --git a/packages/diagram-er/src/er.ts b/packages/diagram-er/src/er.ts\n+const fixed = true;\n";
  const reviewed = { ...item, verdictSaid: { verdict: "VALID_TO_PORT" as const, reason: "The ER rule still drops the label." } };
  const checks = [
    { check: "generated files", result: "pass" as const, seconds: 3, sentence: "The generated files check found nothing the pin did not have." },
    { check: "lint", result: "pass" as const, seconds: 2, sentence: "Lint found no error in 2 changed files." },
  ];

  it("runs claude on opus in the worktree with read tools and three git commands, and reads its answer", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "FIX: Add the migration note." }), answers: [[/ -C \/wt\/pr-7311 diff 1234567$/, PORT_DIFF]] });
    expect(await crewFor(w).review(reviewed, { checks })).toEqual({ outcome: "fix", note: "Add the migration note." });
    expect(await crewFor(world({ shellAnswer: () => ({ code: 0, stdout: "NOTE: Rename it.\nPASS" }) })).review(reviewed, { checks })).toEqual({ outcome: "pass", note: "", notes: ["Rename it."] });
    const run = w.shells.find((s) => s.command === "claude")!;
    expect(run.cwd).toBe("/wt/pr-7311");
    expect(run.args.slice(2)).toEqual(["--model", "opus", "--allowedTools", "Read,Grep,Glob,Bash(git diff:*),Bash(git show:*),Bash(git log:*)"]);
  });

  it("puts the pull request, the verdict, the rules, every check sentence and the diff in the prompt", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }), answers: [[/ -C \/wt\/pr-7311 diff 1234567$/, PORT_DIFF]] });
    await crewFor(w).review(reviewed, { checks });
    const prompt = w.shells.find((s) => s.command === "claude")!.args[1]!;
    expect(prompt).toContain(`pull request 7311 ("Fix flow arrows", https://github.com/mermaid-js/mermaid/pull/7311)`);
    expect(prompt).toContain("The verdict: VALID_TO_PORT. The ER rule still drops the label.");
    expect(prompt).toContain(MERMAID_RULES);
    expect(prompt).toContain("- The generated files check found nothing the pin did not have.");
    expect(prompt).toContain("- Lint found no error in 2 changed files.");
    expect(prompt).toContain("The checks above ran on this exact tree. Do not claim the opposite of what they measured: when the generated files check passed, the generated files match their sources.");
    expect(prompt).toContain(PORT_DIFF);
    expect(prompt).toContain("`FIX: <one sentence>`");
    expect(prompt).toContain("`DECISION: <one sentence naming the rule or D-id>`");
    expect(prompt).not.toContain("DOWNGRADE");
    expect(w.written["/prompts/pr-7311.review.md"]).toBe(prompt);
  });

  it("marks the Porter's new files so the diff shows them", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }), answers: [[/ls-files --others/, "v13/docs/decisions/D953.md\n"]] });
    await crewFor(w).review(item);
    expect(ran(w, /-C \/wt\/pr-7311 add --intent-to-add -- v13\/docs\/decisions\/D953.md/)).toBe(true);
    const none = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }) });
    await crewFor(none).review(item);
    expect(ran(none, /intent-to-add/)).toBe(false);
  });

  it("cuts a diff longer than 80,000 characters, after the stat, and says the rest is read with git diff", async () => {
    const long = `${"+x\n".repeat(30_000)}END-OF-DIFF`;
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }), answers: [[/diff --stat 1234567/, " er.ts | 30000 +\n"], [/ -C \/wt\/pr-7311 diff 1234567$/, long]] });
    await crewFor(w).review(item);
    const prompt = w.shells.find((s) => s.command === "claude")!.args[1]!;
    expect(prompt).toContain("er.ts | 30000 +");
    expect(prompt).toContain("Read the rest with `git diff 1234567`.");
    expect(prompt).not.toContain("END-OF-DIFF");
    expect(prompt).toContain(long.slice(0, 80_000));
  });

  it("names the owner's decision and its id when the port has one", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }) });
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [{ pr: 7311, item: item.id, id: 953, login: "owner", at: "2026-12-22T03:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It accepts input v12 rejects." }] });
    await crewFor(w).review(item);
    const prompt = w.shells.find((s) => s.command === "claude")!.args[1]!;
    expect(prompt).toContain('owner answered "It accepts input v12 rejects." on 2026-12-22 in https://github.com/fresh-branch/copy/issues/1');
    expect(prompt).toContain("Decided in D953 (https://github.com/fresh-branch/copy/issues/1).");
  });

  it("reads a DECISION that names no rule and no decision in the tree as a FIX with its sentence", async () => {
    const logs: string[] = [];
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "DECISION: The capture is slow." }) });
    expect(await crewFor(w, { log: (l) => logs.push(l) }).review(item)).toEqual({ outcome: "fix", note: "The capture is slow." });
    expect(logs).toEqual(["7311: the Reviewer's DECISION names no rule and no decision, so it is read as a FIX."]);
    // One that names a D-id the tree has, or one of the rules, stays a DECISION.
    const named = world({ shellAnswer: () => ({ code: 0, stdout: "DECISION: It contradicts D226." }), answers: [[/ls-files -- v13\/docs\/decisions\//, "v13/docs/decisions/D226.md\n"]] });
    expect(await crewFor(named).review(item)).toMatchObject({ outcome: "decision", note: "It contradicts D226." });
    const rule = world({ shellAnswer: () => ({ code: 0, stdout: "DECISION: Escalate decisions: it changes a default." }) });
    expect(await crewFor(rule).review(item)).toMatchObject({ outcome: "decision" });
    const unknown = world({ shellAnswer: () => ({ code: 0, stdout: "DECISION: It contradicts D999." }), answers: [[/ls-files -- v13\/docs\/decisions\//, "v13/docs/decisions/D226.md\n"]] });
    expect(await crewFor(unknown).review(item)).toMatchObject({ outcome: "fix" });
  });

  it("keeps a DECISION naming a row of v13/docs/DECISIONS.md (D1 to D632 have no file) as a DECISION", async () => {
    const table = "# Decisions\n\n| ID | Decision |\n|----|----|\n| D2 | Compat contract: syntax sacred. |\n| D270 | Gantt reads the host's local time. |\n| D508 | Something. |\n";
    const said = (note: string) => (command: string, args: string[]) =>
      command === "cat" ? (args[0] === "v13/docs/DECISIONS.md" ? { code: 0, stdout: table } : { code: 1, stdout: "" }) : { code: 0, stdout: `DECISION: ${note}` };
    for (const note of ["The port makes gantt read UTC instead of host local time, which contradicts D270.", "It breaks D508.", "It breaks the compat contract of D2."]) {
      const w = world({ shellAnswer: said(note), answers: [[/ls-files -- v13\/docs\/decisions\//, "v13/docs/decisions/D633.md\nv13/docs/decisions/D952.md\n"]] });
      expect(await crewFor(w).review(item)).toMatchObject({ outcome: "decision", note });
      expect(w.shells.some((s) => s.command === "cat" && s.args[0] === "v13/docs/DECISIONS.md" && s.cwd === "/wt/pr-7311")).toBe(true);
    }
    // A D-id in neither the table nor the files is still a FIX, and so is any id when DECISIONS.md is missing.
    const w = world({ shellAnswer: said("It breaks D600."), answers: [[/ls-files -- v13\/docs\/decisions\//, "v13/docs/decisions/D633.md\n"]] });
    expect(await crewFor(w).review(item)).toMatchObject({ outcome: "fix" });
    const noTable = world({ shellAnswer: (c) => (c === "cat" ? { code: 1, stdout: "" } : { code: 0, stdout: "DECISION: It breaks D508." }) });
    expect(await crewFor(noTable).review(item)).toMatchObject({ outcome: "fix" });
    // A file id still counts.
    const file = world({ shellAnswer: said("It breaks D952."), answers: [[/ls-files -- v13\/docs\/decisions\//, "v13/docs/decisions/D952.md\n"]] });
    expect(await crewFor(file).review(item)).toMatchObject({ outcome: "decision" });
  });

  it("gives the Reviewer's run 15 minutes", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }) });
    await crewFor(w).review(item);
    expect(w.shells.find((s) => s.command === "claude")!.timeoutMs).toBe(900_000);
  });

  /** What review throws for a claude run that answered like this. */
  const stopped = async (answer: { code: number; stdout: string; stderr?: string; timedOut?: boolean }, logs: string[] = []): Promise<ReviewerStopped> => {
    const w = world({ shellAnswer: (c) => (c === "claude" ? answer : { code: 0, stdout: "" }) });
    const error = await crewFor(w, { log: (l) => logs.push(l) }).review(item).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewerStopped);
    return error as ReviewerStopped;
  };

  it("stops with the first line of the error when the run failed, and never answers with a decision", async () => {
    expect(await stopped({ code: 1, stdout: "", stderr: "\n claude: login expired\nmore" })).toMatchObject({ kind: "failed", message: "claude: login expired" });
    expect(await stopped({ code: 1, stdout: "It broke.\nlater" })).toMatchObject({ kind: "failed", message: "It broke." });
    expect(await stopped({ code: 2, stdout: "" })).toMatchObject({ kind: "failed", message: "The Reviewer ended with exit code 2." });
  });

  it("stops when the run hit its 15-minute limit", async () => {
    expect(await stopped({ code: 1, stdout: "PASS", timedOut: true })).toMatchObject({ kind: "failed", message: "The Reviewer did not finish in 15 minutes." });
  });

  it("stops with the window's reset time when the run says the usage limit was reached", async () => {
    expect(await stopped({ code: 1, stdout: "Claude AI usage limit reached|1798000000" })).toMatchObject({ kind: "window_limit", resetAt: 1_798_000_000_000 });
    expect(await stopped({ code: 0, stdout: "You have hit your usage limit." })).toMatchObject({ kind: "window_limit", resetAt: null });
  });

  it("stops, and logs it, when a run that ended well gave no PASS, FIX or DECISION line", async () => {
    const logs: string[] = [];
    expect(await stopped({ code: 0, stdout: "I looked at it." }, logs)).toMatchObject({ kind: "no_answer", message: NO_REVIEWER_LINE });
    expect(logs).toEqual(["7311: the Reviewer ended with exit code 0 and no PASS, FIX or DECISION line."]);
  });

  it("does not take a note that mentions a limit for the usage limit when the run gave its answer", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "NOTE: The rate limit reached 5 is a magic number.\nPASS" }) });
    expect(await crewFor(w).review(item)).toMatchObject({ outcome: "pass" });
  });

  it("reads the usage limit and the first line of a text", () => {
    expect(reviewerLimit("All fine.")).toBeNull();
    expect(reviewerLimit("Too many requests")).toEqual({ resetAt: null });
    expect(reviewerLimit("usage limit reached | 1798000000123")).toEqual({ resetAt: 1_798_000_000_123 });
    expect(firstLineOf("\n\n  a  \nb")).toBe("a");
    expect(firstLineOf(" \n")).toBe("");
  });
});

describe("the owner's decision (point 2)", () => {
  const answer = { pr: 7311, login: "owner", at: "2026-12-21T20:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It accepts input v12 rejects (D226)." };
  const LINE = "(owner, 2026-12-22, https://github.com/fresh-branch/copy/issues/1.)";
  const given = (id: number, pr = 7311) => ({ ...answer, pr, item: `pr:${pr}@08e038d`, id });
  const treeWorld = () =>
    world({
      tirionOut: completed("done"),
      answers: [
        [/ls-tree --name-only refs\/remotes\/origin\/main/, "v13/docs/decisions/D952.md\nv13/docs/decisions/README.md\n"],
        [/ls-tree --name-only 1234567 v13\/docs\/decisions\//, "v13/docs/decisions/D950.md\nv13/docs/decisions/D951.md\nv13/docs/decisions/README.md\n"],
      ],
      // The port worktree holds the port's own decision file; it is never read for ids.
      shellAnswer: (c) => ({ code: 0, stdout: c === "ls" ? "D950.md\nD951.md\nD953.md\nD960.md\nREADME.md\n" : "" }),
    });
  const stored = (w: World): { pr: number; id: number }[] => JSON.parse(w.written["/wt/decisions.json"]!).given;
  const writesOf = (w: World, ctx: { count: number }) => (path: string, text: string) => {
    if (path === "/wt/decisions.json") ctx.count += 1;
    w.written[path] = text;
  };

  it("reads the decision ids taken on the copy's default branch, develop here, and says develop when its fetch fails", async () => {
    const w = treeWorld();
    w.answers.unshift([/ls-tree --name-only refs\/remotes\/origin\/develop/, "v13/docs/decisions/D953.md\n"], [/fetch origin \+refs\/heads\/develop/, new Error("no network")]);
    const logs: string[] = [];
    await crewFor(w, { log: (l) => logs.push(l) }, { ...config, baseBranch: "develop" }).port({ ...item, ownerAnswer: answer }, call("port"), []);
    expect(stored(w).map((g) => g.id)).toEqual([954]);
    expect(logs.some((l) => l.startsWith("7311: the base branch develop could not be fetched before giving a decision id, so develop as last fetched is read."))).toBe(true);
    expect(ran(w, /origin\/main|heads\/main/)).toBe(false);
  });

  it("gives the port one more than the tree, main and any other port's id, and tells the Porter how to record it", async () => {
    const w = treeWorld();
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953, 8010)] });
    await crewFor(w).port({ ...item, ownerAnswer: answer }, call("port"), []);
    const kept = JSON.parse(w.written["/wt/decisions.json"]!).given as { pr: number; id: number }[];
    expect(kept.map((g) => [g.pr, g.id])).toEqual([[8010, 953], [7311, 954]]);
    const prompt = promptOf(w);
    expect(prompt).toContain("The question for this pull request: It accepts input v12 rejects (D226).");
    expect(prompt).toContain("The owner answered this question on 2026-12-22 in https://github.com/fresh-branch/copy/issues/1: port it. Record the answer as `v13/docs/decisions/D954.md` in the format of `v13/docs/decisions/README.md`: a heading `# D954: <what is decided>`");
    expect(prompt).toContain(`then this last line exactly: \`${LINE}\`. Each divergence entry and migration note this port adds cites D954.`);
  });

  it("keeps the id and takes the newer answer when the owner answers the same pull request again", async () => {
    const w = treeWorld();
    await crewFor(w).port({ ...item, ownerAnswer: answer }, call("port"), []);
    const newer = { ...answer, login: "second-owner", at: "2026-12-23T03:00:00Z", url: "https://github.com/fresh-branch/copy/issues/2", question: "The port changes a default." };
    const line = "(second-owner, 2026-12-23, https://github.com/fresh-branch/copy/issues/2.)";
    const logs: string[] = [];
    await crewFor(w, { log: (l) => logs.push(l) }).port({ ...item, ownerAnswer: newer }, call("port"), []);
    expect(stored(w)).toEqual([{ ...newer, item: item.id, id: 953 }]);
    const prompt = promptOf(w);
    expect(prompt).toContain("The question for this pull request: The port changes a default.");
    expect(prompt).toContain("The owner answered this question on 2026-12-23 in https://github.com/fresh-branch/copy/issues/2: port it.");
    expect(prompt).toContain(`then this last line exactly: \`${line}\`.`);
    expect(prompt).not.toContain(answer.question);
    expect(logs).toContain("7311: the owner's answer becomes v13/docs/decisions/D953.md.");
    // The Examiner's decision file check reads the stored entry, so it asks for the second answer's last line.
    const exam = world({ answers: [[/diff --name-only/, "v13/docs/decisions/D953.md\n"]] });
    exam.written["/wt/decisions.json"] = w.written["/wt/decisions.json"]!;
    exam.written["/wt/pr-7311/v13/docs/decisions/D953.md"] = `# D953: v13 keeps it\n\nIt is kept.\n\n${LINE}\n`;
    const checked = await crewFor(exam).examine(item);
    expect(checked.sentence).toContain(`The last line of v13/docs/decisions/D953.md is not "${line}".`);
  });

  it("does not count the id of a port that merged, and a repair carries the decision the port was given", async () => {
    const w = treeWorld();
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953, 8010)] });
    await crewFor(w, { merged: (id) => id === "pr:8010@08e038d" }).port({ ...item, ownerAnswer: answer }, call("port"), []);
    expect(promptOf(w)).toContain("`v13/docs/decisions/D953.md`");
    const repair = world({ tirionOut: completed("done") });
    repair.written["/wt/decisions.json"] = w.written["/wt/decisions.json"]!;
    await crewFor(repair).port(item, call("repair"), ["new issues: 1"], "sonar");
    expect(promptOf(repair)).toContain("Record the answer as `v13/docs/decisions/D953.md`");
    // A port with no answer is told nothing about one.
    const plain = world({ tirionOut: completed("done") });
    await crewFor(plain).port(item, call("port"), []);
    expect(promptOf(plain)).not.toContain("The owner answered");
    expect(plain.written["/wt/decisions.json"]).toBeUndefined();
  });

  it("keeps the id across send-backs although the port worktree now holds its own decision file (pull request 7035)", async () => {
    const w = treeWorld();
    w.answers.shift(); // main has nothing above D951
    w.answers.unshift([/ls-tree --name-only refs\/remotes\/origin\/main/, "v13/docs/decisions/D951.md\n"]);
    w.answers[1] = [/ls-tree --name-only 1234567 v13\/docs\/decisions\//, "v13/docs/decisions/D951.md\nv13/docs/decisions/D952.md\n"];
    const ctx = { count: 0 };
    const crew = crewFor(w, { writeFile: writesOf(w, ctx) });
    const first = { ...item, ownerAnswer: answer };
    await crew.port(first, call("port"), []);
    expect(stored(w).map((g) => g.id)).toEqual([953]);
    expect(ctx.count).toBe(1);
    // The worktree's `ls` now lists D953.md and D960.md; the send-back, a repair and a new round still read 953.
    for (const from of ["reviewer", "examiner", "sonar"] as const) {
      w.written = { ...w.written, "/prompts/old": "" };
      await crew.port(first, call("port"), ["Fix the stale code comment."], from);
      expect(promptOf(w)).toContain("`v13/docs/decisions/D953.md`");
      expect(stored(w).map((g) => g.id)).toEqual([953]);
    }
    await crew.port(first, call("port"), [], "sonar", "base");
    expect(stored(w).map((g) => g.id)).toEqual([953]);
    expect(ctx.count).toBe(1);
    expect(ran(w, /ls-tree --name-only 1234567 v13\/docs\/decisions\//)).toBe(true);
  });

  it("moves the item to the next free id, and says which id it had and why, when the base gains its id", async () => {
    const w = treeWorld();
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953)] });
    const logs: string[] = [];
    const ctx = { count: 0 };
    const crew = crewFor(w, { writeFile: writesOf(w, ctx), log: (l) => logs.push(l) });
    // Main now has D953.md, so the item's old id is taken.
    w.answers[0] = [/ls-tree --name-only refs\/remotes\/origin\/main/, "v13/docs/decisions/D953.md\n"];
    await crew.port({ ...item, ownerAnswer: answer }, call("port"), []);
    expect(stored(w).map((g) => g.id)).toEqual([954]);
    expect(ctx.count).toBe(1);
    const sentence = "The decision id of pull request 7311 moved from D953 to D954: D953 is now taken on the port's base or on the base branch.";
    expect(logs).toContain(`7311: ${sentence}`);
    expect(promptOf(w)).toContain("`v13/docs/decisions/D954.md`");
  });

  it("never gives two items the same id", async () => {
    const w = treeWorld();
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953), given(953, 8010)] });
    const logs: string[] = [];
    await crewFor(w, { log: (l) => logs.push(l) }).port({ ...item, ownerAnswer: answer }, call("port"), []);
    const ids = stored(w);
    expect(ids.map((g) => g.id)).toEqual([953, 954]);
    expect(new Set(ids.map((g) => g.id)).size).toBe(ids.length);
    expect(logs.some((l) => l.includes("moved from D953 to D954: D953 is held by the port of pull request 8010."))).toBe(true);
  });

  it("reads the diff stat of the port against its base, from the worktree or else from the branch, with the upstream", async () => {
    const inTree = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\n"], [/-C \/wt\/pr-7311 diff --stat 1234567$/, " a.ts | 2 +-\n"]] });
    expect(await crewFor(inTree).portFacts!(item)).toEqual({ upstream: "mermaid-js/mermaid", stat: "a.ts | 2 +-" });
    const onBranch = world({ answers: [[/-C \/work diff --stat 1234567 port\/7311$/, " b.ts | 4 ++--\n"]] });
    expect(await crewFor(onBranch).portFacts!(item)).toEqual({ upstream: "mermaid-js/mermaid", stat: "b.ts | 4 ++--" });
  });

  it("names the decision for the commit message and the copy pull request body", async () => {
    const w = world();
    expect(await crewFor(w).outgoingNotes!(item)).toEqual({ body: [] });
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953)] });
    expect(await crewFor(w).outgoingNotes!(item)).toEqual({ decided: "Decided in D953 (https://github.com/fresh-branch/copy/issues/1).", body: [] });
  });

  const DIV = "packages/conformance/divergences/quadrant.json";
  const OLD = { id: "quadrant-cases/a", kind: "model", reason: "Old entry (D226)." };
  const GOOD_FILE = `# D953: Quadrant points accept a comma decimal\n\nv13 now reads \`0,5\` as a point. This differs from v12's runtime, which rejects it. It amends D226.\n\n${LINE}\n`;
  async function decisionCheck(text: string | null, added: object[]) {
    const w = world({
      answers: [[/diff --name-only/, `${DIV}\n`], [/show 1234567:packages\/conformance/, JSON.stringify([OLD])]],
      shellAnswer: (c, args) => {
        if (c !== "cat") return { code: 0, stdout: "" };
        if (args[0] === "v13/docs/decisions/D953.md") return text === null ? { code: 1, stdout: "" } : { code: 0, stdout: text };
        if (args[0] === DIV) return { code: 0, stdout: JSON.stringify([OLD, ...added], null, 2) };
        return { code: 1, stdout: "" };
      },
    });
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953)] });
    const exam = await crewFor(w).examine(item);
    return { exam, line: exam.checks!.find((c) => c.check === "decision file")! };
  }

  it("passes the decision file check when the file is in the format and every new divergence entry cites the id", async () => {
    const { exam, line } = await decisionCheck(GOOD_FILE, [{ id: "quadrant-cases/b", kind: "model", reason: "Comma decimals (D953)." }]);
    expect(line).toMatchObject({ result: "pass", sentence: "The decision file v13/docs/decisions/D953.md is there, in the decisions format, and every divergence entry the port added cites D953." });
    expect(exam.check ?? "").not.toContain("decision file");
  });

  it("blocks the port when the decision file is missing, ends on another line, or a new entry does not cite it", async () => {
    const missing = await decisionCheck(null, []);
    expect(missing.line.result).toBe("blocked");
    expect(missing.exam).toMatchObject({ green: false });
    expect(missing.exam.check).toContain("decision file");
    expect(missing.exam.sentence).toContain("The decision file v13/docs/decisions/D953.md is missing.");

    const wrongLast = await decisionCheck(GOOD_FILE.replace(LINE, "(owner, 2026-12-21.)"), []);
    expect(wrongLast.exam.sentence).toContain(`The last line of v13/docs/decisions/D953.md is not "${LINE}".`);

    const heading = await decisionCheck(GOOD_FILE.replace("# D953: ", "# Quadrant "), []);
    expect(heading.exam.sentence).toContain('The first line of v13/docs/decisions/D953.md does not start with "# D953: ".');

    const uncited = await decisionCheck(GOOD_FILE, [{ id: "quadrant-cases/b", kind: "model", reason: "Comma decimals (D226)." }, { id: "quadrant-cases/c", kind: "model", reason: "Also D953." }]);
    expect(uncited.line).toMatchObject({ result: "blocked", data: { decision: "D953" } });
    expect(uncited.exam.sentence).toContain(`1 divergence entry added to ${DIV} does not cite D953.`);
  });

  it("runs no decision file check on a port the owner did not answer", async () => {
    const w = world({ answers: [[/diff --name-only/, ""]] });
    const exam = await crewFor(w).examine(item);
    expect(exam.checks!.some((c) => c.check === "decision file")).toBe(false);
  });

  it("blocks a port that adds D999.md with no owner's answer", async () => {
    const w = world({ answers: [[/diff --name-only/, "v13/docs/decisions/D999.md\n"]] });
    const exam = await crewFor(w).examine(item);
    expect(exam).toMatchObject({ green: false });
    expect(exam.check).toContain("decision file");
    expect(exam.sentence).toContain("The port wrote a decision nobody made: v13/docs/decisions/D999.md.");
  });

  it("lets a port with an owner's answer add only its own decision file, and says when it added no divergence entry", async () => {
    const w = world({
      answers: [[/diff --name-only/, "v13/docs/decisions/D953.md\nv13/docs/decisions/D226.md\n"]],
      shellAnswer: (c, args) => (c === "cat" && args[0] === "v13/docs/decisions/D953.md" ? { code: 0, stdout: GOOD_FILE } : { code: 0, stdout: "" }),
    });
    w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953)] });
    const exam = await crewFor(w).examine(item);
    expect(exam.sentence).toContain("The port wrote a decision nobody made: v13/docs/decisions/D226.md.");
    expect(exam.sentence).not.toContain("D953.md.");
    expect(exam.checks!.find((c) => c.check === "decision file")).toMatchObject({
      result: "pass",
      sentence: "The decision file v13/docs/decisions/D953.md is there, in the decisions format, and the port added no divergence entry.",
    });
  });

  it("lets a port with an owner's answer append `Replaced by D<id>.` to the decision it replaces, and nothing else there", async () => {
    const D850 = "# D850: Gantt reads host time\n\nGantt reads the host's local time.\n\n(Knut, 2026-12-01, spec #1100.)\n";
    const exam = async (now: string, answered = true) => {
      const w = world({
        answers: [[/diff --name-only/, "v13/docs/decisions/D953.md\nv13/docs/decisions/D850.md\n"], [/show 1234567:v13\/docs\/decisions\/D850.md/, D850], [/show 1234567:/, new Error("no such path")]],
        shellAnswer: (c, args) => (c !== "cat" ? { code: 0, stdout: "" } : args[0] === "v13/docs/decisions/D953.md" ? { code: 0, stdout: GOOD_FILE } : args[0] === "v13/docs/decisions/D850.md" ? { code: 0, stdout: now } : { code: 1, stdout: "" }),
      });
      if (answered) w.written["/wt/decisions.json"] = JSON.stringify({ given: [given(953)] });
      return crewFor(w).examine(item);
    };
    expect((await exam(`${D850}\nReplaced by D953.\n`)).sentence).not.toContain("nobody made");
    expect((await exam(`${D850}\nReplaced by D953.\n`)).check).not.toContain("decision file");
    expect((await exam(`${D850}\nReplaced by D952.\n`)).sentence).toContain("The port wrote a decision nobody made: v13/docs/decisions/D850.md.");
    expect((await exam(D850.replace("local", "UTC") + "\nReplaced by D953.\n")).sentence).toContain("The port wrote a decision nobody made: v13/docs/decisions/D850.md.");
    expect((await exam(`${D850}\nReplaced by D953.\n`, false)).sentence).toContain("The port wrote a decision nobody made: v13/docs/decisions/D953.md, v13/docs/decisions/D850.md.");
  });

  it("fetches the copy's main before it reads the ids taken there", async () => {
    const w = treeWorld();
    await crewFor(w).port({ ...item, ownerAnswer: answer }, call("port"), []);
    const lines = w.tools.map(([tool, args]) => `${tool} ${(args as string[]).join(" ")}`);
    const fetched = lines.findIndex((l) => /-C \/work fetch origin \+refs\/heads\/main:refs\/remotes\/origin\/main$/.test(l));
    const read = lines.findIndex((l) => /ls-tree --name-only refs\/remotes\/origin\/main/.test(l));
    expect(fetched).toBeGreaterThanOrEqual(0);
    expect(fetched).toBeLessThan(read);
    // A fetch that fails leaves main as last fetched, and says so.
    const offline = treeWorld();
    offline.answers.unshift([/fetch origin \+refs\/heads\/main/, new Error("no network")]);
    const logs: string[] = [];
    await crewFor(offline, { log: (l) => logs.push(l) }).port({ ...item, ownerAnswer: answer }, call("port"), []);
    expect(stored(offline).map((g) => g.id)).toEqual([953]);
    expect(logs.some((l) => l.startsWith("7311: the base branch main could not be fetched before giving a decision id"))).toBe(true);
  });
});

describe("the v12 capture, run in code (point 5)", () => {
  const CAPTURE = "pnpm --filter @mermaid-js/conformance capture:v12 class";
  const shellLine = (s: { command: string; args: string[] }) => [s.command, ...s.args].join(" ");

  it("runs each CAPTURE line's type after a PORT: DONE, with a 15-minute limit, and the next examination writes its line", async () => {
    const logs: string[] = [];
    const w = world({ tirionOut: completed("Ported.\nCAPTURE: class\n`CAPTURE: er`\nCAPTURE: class\nPORT: DONE"), answers: [[/diff --name-only/, ""]] });
    const crew = crewFor(w, { log: (l) => logs.push(l) });
    await crew.port(item, call("port"), []);
    const runs = w.shells.filter((s) => s.command === "pnpm");
    expect(runs.map(shellLine)).toEqual([CAPTURE, "pnpm --filter @mermaid-js/conformance capture:v12 er"]);
    expect(runs.every((s) => s.cwd === "/wt/pr-7311" && s.timeoutMs === 15 * 60_000)).toBe(true);
    expect(JSON.parse(w.written["/wt/pr-7311.captures.json"]!)).toEqual([
      { type: "class", seconds: expect.any(Number), code: 0 },
      { type: "er", seconds: expect.any(Number), code: 0 },
    ]);
    const exam = await crew.examine(item);
    const lines = exam.checks!.filter((c) => c.check === "capture");
    expect(lines.map((c) => c.data)).toEqual([
      { type: "class", seconds: expect.any(Number), exit_code: 0 },
      { type: "er", seconds: expect.any(Number), exit_code: 0 },
    ]);
    expect(lines[0]!.sentence).toMatch(/^The program rewrote the v12 capture of class in [\d.]+ seconds, as the Porter asked\.$/);
    expect(exam.check ?? "").not.toContain("capture");
    expect((await crew.outgoingNotes!(item)).body).toEqual([
      "Rewrote the v12 capture of class with `pnpm --filter @mermaid-js/conformance capture:v12 class`, because the port adds or changes a fixture that this capture reads, or a spec reported it stale.",
      "Rewrote the v12 capture of er with `pnpm --filter @mermaid-js/conformance capture:v12 er`, because the port adds or changes a fixture that this capture reads, or a spec reported it stale.",
    ]);
  });

  it("does not run a type that is not a diagram type name, and says so", async () => {
    const logs: string[] = [];
    const w = world({ tirionOut: completed("CAPTURE: class; rm -rf /\nCAPTURE: 9lives\nPORT: DONE"), answers: [[/diff --name-only/, ""]] });
    const crew = crewFor(w, { log: (l) => logs.push(l) });
    await crew.port(item, call("port"), []);
    expect(w.shells.some((s) => s.command === "pnpm")).toBe(false);
    expect(logs).toContain('7311: The Porter asked for a v12 capture of "class; rm -rf /", which is not a diagram type name, so it did not run.');
    const exam = await crew.examine(item);
    expect(exam.checks!.filter((c) => c.check === "capture").map((c) => c.result)).toEqual(["not_run", "not_run"]);
  });

  it("blocks the port with the last 40 lines of a failed capture, as an Examiner block", async () => {
    const output = Array.from({ length: 50 }, (_, n) => `line ${n + 1}`).join("\n");
    const w = world({ tirionOut: completed("CAPTURE: class\nPORT: DONE"), answers: [[/diff --name-only/, ""]], shellAnswer: (c) => ({ code: c === "pnpm" ? 1 : 0, stdout: c === "pnpm" ? output : "" }) });
    const crew = crewFor(w);
    await crew.port(item, call("port"), []);
    const exam = await crew.examine(item);
    expect(exam.green).toBe(false);
    expect(exam.check).toContain("capture");
    expect(exam.sentence).toMatch(/The v12 capture of class failed with exit code 1 after [\d.]+ seconds\./);
    expect(exam.output).toContain("line 11\n");
    expect(exam.output).toContain("line 50");
    expect(exam.output).not.toContain("line 10\n");
    expect(exam.checks!.find((c) => c.check === "capture")).toMatchObject({ result: "blocked", data: { type: "class", exit_code: 1 } });
    expect((await crew.outgoingNotes!(item)).body).toEqual([]);
    // A fresh port starts with no capture of its own, so the old failure no longer blocks.
    const fresh = world({ tirionOut: completed("PORT: DONE"), answers: [[/diff --name-only/, ""]] });
    fresh.written["/wt/pr-7311.captures.json"] = w.written["/wt/pr-7311.captures.json"]!;
    await crewFor(fresh).port(item, call("port"), []);
    expect(fresh.written["/wt/pr-7311.captures.json"]).toBe("[]\n");
  });

  it("runs no capture when the Porter stopped", async () => {
    const w = world({ tirionOut: completed("CAPTURE: class\nPORT: NEEDS_DECISION It needs a default change.") });
    await crewFor(w).port(item, call("port"), []);
    expect(w.shells.some((s) => s.command === "pnpm")).toBe(false);
  });
});

describe("commits", () => {
  it("finds the commit that carries a marker, or null", async () => {
    const marker = "Fresh-Branch-Leg: 7311-08e038d-port";
    const log = `abc123\x1fPort 7311: x\n\n${marker}\n\x1e\n`;
    expect(await crewFor(world({ answers: [[/log refs/, log]] })).findCommit("port/7311", marker)).toBe("abc123");
    // A longer marker that merely starts the same is not a match.
    const other = `def456\x1fPort\n\n${marker}-gate-1\n\x1e\n`;
    expect(await crewFor(world({ answers: [[/log refs/, other]] })).findCommit("port/7311", marker)).toBeNull();
    expect(await crewFor(world()).findCommit("port/7311", "m")).toBeNull();
    expect(await crewFor(world({ answers: [[/log refs/, new Error("no branch")]] })).findCommit("port/7311", "m")).toBeNull();
  });

  it("commits in the item's worktree with cleaned words and returns the new head", async () => {
    const w = world({ answers: [[/rev-parse HEAD/, "deadbeef\n"]] });
    expect(await crewFor(w).commit("port/7311", "Port 7311: fixes #12 by @bob")).toBe("deadbeef");
    const commit = w.tools.find(([, args]) => (args as string[]).includes("commit"))![1] as string[];
    expect(commit.join(" ")).not.toContain("@bob");
    expect(commit.slice(0, 4)).toEqual(["-c", "core.hooksPath=/dev/null", "-C", "/wt/pr-7311"]);
  });

  it("writes the folders of this machine as words in a commit message and in the issue text", async () => {
    const w = world({ answers: [[/rev-parse HEAD/, "deadbeef\n"]] });
    const roots = { root: "/Users/ann/fb", worktrees: "/wt", home: "/Users/ann" };
    const crew = crewFor(w, {}, { ...config, localRoots: roots });
    await crew.commit("port/7311", "Port 7311 from /Users/ann/fb/copy and /wt/pr-7311");
    const commit = w.tools.find(([, args]) => (args as string[]).includes("commit"))![1] as string[];
    expect(commit[commit.indexOf("-m") + 1]).toBe("Port 7311 from <root>/copy and <worktrees>/pr-7311");
    await crew.editIssue("Went to /Users/ann/fb/runs");
    const edit = w.tools.find(([, args]) => (args as string[]).includes("edit"))![1] as string[];
    expect(edit[edit.indexOf("--body") + 1]).toBe("Went to <root>/runs");
  });

  it("writes the folders of this machine as words in the title and body of a copy pull request opened through crew.git", async () => {
    const w = world({
      answers: [
        [/pr create/, "https://github.com/fresh-branch/copy/pull/9\n"],
        [/pr view/, JSON.stringify({ number: 9, url: "u", state: "OPEN", headRefOid: "abc", body: "", isDraft: true })],
      ],
    });
    const roots = { root: "/Users/ann/fb", worktrees: "/Users/ann/fb-trees", home: "/Users/ann" };
    const crew = crewFor(w, {}, { ...config, localRoots: roots });
    await crew.git.createDraftPr({ head: "port/7311", base: "main", title: "Port from /Users/ann/fb", body: "Log:\\n/Users/ann/fb-trees/pr-7311/x and /Users/ann/.cache" });
    const create = w.tools.find(([, args]) => (args as string[]).includes("create"))![1] as string[];
    expect(create[create.indexOf("--title") + 1]).toBe("Port from <root>");
    expect(create[create.indexOf("--body") + 1]).toBe("Log:\\n<worktrees>/pr-7311/x and ~/.cache");
  });

  it("commits through the real commit path with the marker and then finds that commit", async () => {
    const messages: string[] = [];
    const deps: CrewDeps = {
      tools: async (_tool, args) => {
        if (args.includes("commit")) messages.push(args[args.indexOf("-m") + 1]!);
        if (args.includes("rev-parse")) return "c0ffee1\n";
        if (args.includes("log")) {
          const pattern = args[args.indexOf("--grep") + 1]!;
          const re = new RegExp(pattern, "m");
          return messages.filter((m) => re.test(m)).map((m) => `c0ffee1\x1f${m}\n\x1e\n`).join("");
        }
        return "";
      },
      shell: async () => ({ code: 0, stdout: "" }),
      tirion: async () => ({ code: 0, stdout: "" }),
      sonar: {} as SonarClient,
      writeFile: () => undefined,
      readFile: () => null,
      makeDir: () => undefined,
    };
    const crew = buildCrew(config, deps);
    const marker = commitMarker("pr:7311@08e038d/port");
    expect(marker).toBe("Fresh-Branch-Leg: 7311-08e038d-port");
    const first = await commitOnce(crew, "port/7311", marker, "Port 7311: fixes #12 by @bob");
    expect(first).toEqual({ created: true, sha: "c0ffee1" });
    expect(messages[0]).toContain(marker);
    expect(messages[0]).toContain("PR 12 by bob");
    const again = await commitOnce(crew, "port/7311", marker, "Port 7311: fixes #12 by @bob");
    expect(again).toEqual({ created: false, sha: "c0ffee1" });
    expect(messages).toHaveLength(1);
  });

  it("names the sessions of the port's Porter calls on the commit it makes, once, and reads nothing from other legs", async () => {
    const entry = (leg: string, step: string, attempt: number, startedAt: string): JournalEntry => ({ key: `k-${leg}-${step}-${attempt}`, item: item.id, leg, step, attempt, pid: null, startedAt, worktree: "/wt/pr-7311", logPath: `/logs/${leg}-${step}-${attempt}.jsonl`, model: "m", promptFile: "/p.md" });
    const journal: JournalStore = {
      write: () => undefined,
      list: () => [entry("port", "send_back", 1, "2026-12-21T13:40:00Z"), entry("port", "port", 1, "2026-12-21T13:30:00Z"), entry("verdict", "propose", 1, "2026-12-21T13:00:00Z"), entry("port", "examine", 1, "2026-12-21T13:35:00Z")],
      logPath: () => "/unused",
    };
    const log = (id: string): string => `{"type":"stream_header","data":{"session_id":"${id}"}}\n`;
    const w = world({ answers: [[/rev-parse HEAD/, "c0ffee1\n"]] });
    w.written["/logs/port-port-1.jsonl"] = log("sess_first");
    w.written["/logs/port-send_back-1.jsonl"] = log("sess_second");
    w.written["/logs/verdict-propose-1.jsonl"] = log("sess_verdict");
    w.written["/logs/port-examine-1.jsonl"] = log("sess_examine");
    const crew = crewFor(w, { journal });
    expect(await crew.portSessions!(item)).toEqual(["sess_first", "sess_second"]);
    expect(await crewFor(world()).portSessions!(item)).toEqual([]);
    const marker = commitMarker(`${item.id}/port`);
    await commitOnce(crew, "port/7311", marker, "Port 7311: Fix flow arrows", ["Tirion-Session: sess_first", "Tirion-Session: sess_second"]);
    const commit = w.tools.find(([, args]) => (args as string[]).includes("commit"))![1] as string[];
    expect(commit[commit.indexOf("-m") + 1]).toBe(`Port 7311: Fix flow arrows\n\nTirion-Session: sess_first\nTirion-Session: sess_second\n${marker}`);
  });

  it("will not commit on a branch that is not a port branch", async () => {
    await expect(crewFor(world()).commit("main", "x")).rejects.toThrow("not a port branch");
  });
});

describe("reading SonarQube and the issue", () => {
  const analysed = (status: "OK" | "ERROR" | "NONE" | null): Partial<SonarClient> => ({
    prAnalysis: async () => (status === null ? null : { key: "9", sha: "s", analysisDate: null, qualityGateStatus: status }),
    gate: async () => ({ status: "ERROR", failed: [] }),
    newIssues: async () => [{ rule: "r", file: "f", line: 1, message: "m" }],
    uncovered: async () => [{ file: "src/flowDb.ts", uncoveredLines: 4, coverage: 50 }],
    lastAnalysis: async () => ({ sha: "main1", date: null }),
  });

  it("gives the gate and the new issues once the head is analysed", async () => {
    const w = world({ answers: [[/commits\/abc\/pulls/, "9\n"]], sonar: analysed("ERROR") });
    const reading = await crewFor(w).readGate("abc");
    expect(reading?.gate.status).toBe("ERROR");
    expect(reading?.issues).toHaveLength(1);
  });

  it("5. reads the uncovered new lines when the gate failed, and only then", async () => {
    const w = world({ answers: [[/commits\/abc\/pulls/, "9\n"]], sonar: analysed("ERROR") });
    expect((await crewFor(w).readGate("abc"))?.uncovered).toEqual([{ file: "src/flowDb.ts", uncoveredLines: 4, coverage: 50 }]);
    const ok = world({ answers: [[/commits\/abc\/pulls/, "9\n"]], sonar: { ...analysed("OK"), gate: async () => ({ status: "OK", failed: [] }) } });
    expect((await crewFor(ok).readGate("abc"))?.uncovered).toBeUndefined();
  });

  it("3. reads the commit of SonarQube's newest analysis of the base branch", async () => {
    expect(await crewFor(world({ sonar: analysed("OK") })).baseAnalysis()).toBe("main1");
    expect(await crewFor(world({ sonar: { lastAnalysis: async () => null } })).baseAnalysis()).toBeNull();
  });

  it("reads SonarQube's analysis with branch=<the copy's default branch>, whatever its name", async () => {
    const read: string[] = [];
    const sonar = { lastAnalysis: async (_project: string, branch: string) => (read.push(branch), { sha: "dev1", date: null }) };
    expect(await crewFor(world({ sonar }), {}, { ...config, baseBranch: "develop" }).baseAnalysis()).toBe("dev1");
    expect(await crewFor(world({ sonar })).baseAnalysis()).toBe("dev1");
    expect(read).toEqual(["develop", "main"]);
    expect(crewFor(world(), {}, { ...config, baseBranch: "develop" }).baseBranch).toBe("develop");
  });

  it("gives null while there is no pull request, no analysis or no gate yet", async () => {
    expect(await crewFor(world({ answers: [[/commits/, "\n"]], sonar: analysed("OK") })).readGate("abc")).toBeNull();
    expect(await crewFor(world({ answers: [[/commits/, "9"]], sonar: analysed(null) })).readGate("abc")).toBeNull();
    expect(await crewFor(world({ answers: [[/commits/, "9"]], sonar: analysed("NONE") })).readGate("abc")).toBeNull();
  });

  it("reads and edits the decision issue on the copy", async () => {
    const w = world({ answers: [[/issue view/, "Body"]] });
    const crew = crewFor(w);
    expect(await crew.readIssue()).toBe("Body");
    await crew.editIssue("New body");
    expect(ran(w, /issue edit 1 --repo fresh-branch\/copy --body New body/)).toBe(true);
  });
});

describe("the Examiner's code checks", () => {
  const twoTests = 'it("a", () => { expect(1).toBe(1); });\nit("b", () => { expect(2).toBe(2); });\n';
  const timerTest = `vi.useFakeTimers();\n${twoTests}`;
  const GENERATED_PIN = "Generated files are stale. Run:\n`pnpm gen:grammar`\n";
  const GRAMMAR = "pnpm gen:grammar";
  const LANGUAGE = 'pnpm -r --filter "./packages/language-service-*" run gen';
  const GENERATED_BOTH = `${GENERATED_PIN}\`${LANGUAGE}\`\n`;
  const RUN = "/run";

  interface Script {
    changed?: string[];
    specText?: string;
    generated?: { pin?: string; port?: string; code?: number };
    types?: { pin?: string; port?: string; code?: number };
    lint?: { code: number; stdout?: string };
    /** The exit code of each vitest run in turn; the last repeats. */
    vitest?: number[];
    /** The packages whose tsconfig.json is there. Default: every one. */
    tsconfigs?: string[];
    /** What each generated-files check at the port prints in turn, overriding `generated.port`; the last repeats. */
    generatedTurns?: string[];
    /** The exit code of each `pnpm run` in turn; the last repeats. */
    pnpmRun?: number[];
    /** The package tests: the vitest report each tree writes, or a run that timed out. Default: one test that passed. */
    packageTests?: { pin?: string; port?: string; portTimedOut?: boolean; pinTimedOut?: boolean; code?: number };
    /** The folders that are there in the tree. Default: every one. */
    folders?: string[];
  }

  /** A world whose tools answer by cwd: the pin worktree gets the pin's words, any other the port's. */
  function exam(script: Script = {}) {
    const vitest = [...(script.vitest ?? [0])];
    const turns = [...(script.generatedTurns ?? [])];
    const pnpmRun = [...(script.pnpmRun ?? [0])];
    const w = world({
      answers: [[/diff --name-only/, `${(script.changed ?? [SPEC]).join("\n")}\n`], [/show/, twoTests]],
      shellAnswer: (command, args, cwd) => {
        if (command === "cat") return { code: 0, stdout: script.specText ?? twoTests };
        if (command === "/bin/test" && (args[0] === "-d" || (args[0] === "-f" && (args[1] ?? "").startsWith("packages/conformance/")))) return { code: script.folders === undefined || script.folders.includes(args[1] ?? "") ? 0 : 1, stdout: "" };
        if (command === "/bin/test") {
          const name = /^packages\/([^/]+)\/tsconfig\.json$/.exec(args[1] ?? "")?.[1];
          return { code: name === undefined || script.tsconfigs === undefined || script.tsconfigs.includes(name) ? 0 : 1, stdout: "" };
        }
        const atPin = cwd === "/wt/pin";
        if (command.endsWith("/tsx")) {
          const kind = script.generated;
          if (!atPin && turns.length > 0) return { code: kind?.code ?? 0, stdout: turns.length > 1 ? turns.shift()! : turns[0]! };
          return { code: kind?.code ?? 0, stdout: (atPin ? kind?.pin : kind?.port) ?? "" };
        }
        if (command.endsWith("/tsc")) {
          const kind = script.types;
          return { code: kind?.code ?? 0, stdout: (atPin ? kind?.pin : kind?.port) ?? "" };
        }
        if (command === "pnpm") return { code: pnpmRun.length > 1 ? pnpmRun.shift()! : pnpmRun[0]!, stdout: "" };
        if (command.endsWith("/eslint")) return { code: script.lint?.code ?? 0, stdout: script.lint?.stdout ?? "" };
        if (isPackageRun(args)) {
          const p = script.packageTests ?? {};
          if (atPin ? p.pinTimedOut : p.portTimedOut) return { code: 1, stdout: "", timedOut: true };
          const report = atPin ? p.pin : p.port;
          return { code: report === undefined ? 0 : (p.code ?? 1), stdout: "", report: report ?? reportOf({ passed: 1 }) };
        }
        // The exit code 999 stands for a run that hit its time limit.
        const code = vitest.length > 1 ? vitest.shift()! : vitest[0]!;
        return code === 999 ? { code: 1, stdout: "", timedOut: true } : { code, stdout: "" };
      },
    });
    return w;
  }

  const crewWith = (w: World, extra: Partial<CrewDeps> = {}) => crewFor(w, extra, { ...config, runDir: RUN });
  /** The proof's own runs, the package tests left out. */
  const ranOnTests = (w: World): number => w.shells.filter((s) => s.command.endsWith("vitest") && !isPackageRun(s.args)).length;

  it("1. wraps every test run in the sandbox profile that blocks outside network access on a Mac", async () => {
    const w = exam();
    await crewWith(w, { platform: "darwin" }).examine(item);
    const run = w.shells.find((s) => s.command === "/usr/bin/sandbox-exec")!;
    expect(run.args[0]).toBe("-p");
    expect(run.args[1]).toBe("(version 1)(allow default)(deny network-outbound (remote ip))");
    expect(run.args.slice(2)).toEqual(["./node_modules/.bin/vitest", "run", SPEC, ...JSON_ARGS("pr-7311")]);
    expect(w.shells.some((s) => s.command === "./node_modules/.bin/vitest")).toBe(false);
    // The contributor's test on the pin is wrapped too.
    const base = exam({ changed: [SPEC] });
    await crewWith(base, { platform: "darwin" }).baseRun(item);
    expect(base.shells.find((s) => s.command === "/usr/bin/sandbox-exec")?.args.slice(2)).toEqual(["./node_modules/.bin/vitest", "run", SPEC, ...JSON_ARGS("pr-7311-verdict")]);
  });

  it("1. wraps the proof of a trial merge in the sandbox profile", async () => {
    const w = world({ answers: [[/diff --name-only/, `${SPEC}\n`]] });
    await crewFor(w, { platform: "darwin" }).trialMerge(item, "abc1234");
    expect(w.shells.find((s) => s.command === "/usr/bin/sandbox-exec")?.args.slice(2)).toEqual(["./node_modules/.bin/vitest", "run", SPEC, ...JSON_ARGS("pr-7311-trial")]);
  });

  it("blocks a port that changes the check tooling the Examiner runs, unless the upstream pull request changed it too", async () => {
    const pkg = (test: string) => JSON.stringify({ name: "mermaid", scripts: { test } });
    const tooling = (upstream: string) => {
      const w = exam({ changed: [SPEC, "tools/workspace/check-generated-cli.ts", "packages/mermaid/vitest.config.ts", "package.json", "packages/a/package.json"] });
      const shellAnswer = w.shellAnswer;
      w.shellAnswer = (command, args, cwd) => {
        if (command === "cat" && args[0] === "package.json") return { code: 0, stdout: pkg("true") };
        if (command === "cat" && args[0] === "packages/a/package.json") return { code: 0, stdout: pkg("vitest") };
        return shellAnswer(command, args, cwd);
      };
      w.answers.unshift([/show 1234567:(packages\/a\/)?package\.json/, pkg("vitest")], [/pr diff 7311 --repo mermaid-js\/mermaid --name-only/, upstream]);
      return w;
    };
    const blocked = await crewWith(tooling("")).examine(item);
    expect(blocked).toMatchObject({ green: false });
    expect(blocked.check).toContain("check tooling");
    expect(blocked.sentence).toContain("The port changed check tooling: tools/workspace/check-generated-cli.ts, packages/mermaid/vitest.config.ts, package.json.");
    const upstream = await crewWith(tooling("tools/workspace/check-generated-cli.ts\npackages/mermaid/vitest.config.ts\npackage.json\n")).examine(item);
    expect(upstream.check ?? "").not.toContain("check tooling");
    // No tooling changed: the upstream files are not asked for.
    const plain = exam();
    await crewWith(plain).examine(item);
    expect(ran(plain, /--name-only$/)).toBe(false);
  });

  it("lets a port prune eslint-suppressions.json for the files it changed, and blocks any other change to it", async () => {
    const A = "packages/mermaid/src/a.ts";
    const before = JSON.stringify({ [A]: { "mermaid/no-brand-cast": { count: 2 } }, "packages/b.ts": { r: { count: 1 } } });
    const suppressions = (now: string) => {
      const w = exam({ changed: [SPEC, A, "eslint-suppressions.json"] });
      const shellAnswer = w.shellAnswer;
      w.shellAnswer = (command, args, cwd) => (command === "cat" && args[0] === "eslint-suppressions.json" ? { code: 0, stdout: now } : shellAnswer(command, args, cwd));
      w.answers.unshift([/show 1234567:eslint-suppressions\.json/, before], [/--name-only$/, ""]);
      return w;
    };
    const pruned = suppressions(JSON.stringify({ [A]: { "mermaid/no-brand-cast": { count: 1 } }, "packages/b.ts": { r: { count: 1 } } }));
    const out = await crewWith(pruned).examine(item);
    expect(out.green).toBe(true);
    // Pruned, nothing is left to clear: the upstream files are not asked for.
    expect(ran(pruned, /--name-only$/)).toBe(false);
    const other = await crewWith(suppressions(JSON.stringify({ [A]: { "mermaid/no-brand-cast": { count: 2 } } }))).examine(item);
    expect(other).toMatchObject({ green: false });
    expect(other.sentence).toContain("The port changed check tooling: eslint-suppressions.json.");
  });

  it("does not count the contributor's own it.skip in the proof as weakening the spec", async () => {
    const proof = `${twoTests}it.skip('only on LA time', () => {});\n`;
    const w = exam({ specText: proof });
    w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: proof, hash: proofHash(proof) }] });
    expect(await crewWith(w).examine(item)).toMatchObject({ green: true });
    // One the port added beyond the proof's own is still a weakened spec.
    const more = exam({ specText: `${proof}it.skip('c', () => {});\n` });
    more.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: proof, hash: proofHash(proof) }] });
    expect((await crewWith(more).examine(item)).sentence).toContain("skip-added");
  });

  it("blocks a proof run in which the proof's own case was skipped (laid inside a describe.skip)", async () => {
    const proof = `${twoTests}describe.skip('v12 block', () => {\n  it('the bug', () => {});\n});\n`;
    const reportWith = (status: string) =>
      JSON.stringify({ numPassedTests: 2, numFailedTests: 0, numPendingTests: 1, testResults: [{ name: `/wt/pr-7311/${SPEC}`, assertionResults: [{ title: "a", status: "passed" }, { title: "b", status: "passed" }, { title: "the bug", status }] }] });
    const run = async (status: string) => {
      const w = exam({ specText: proof });
      w.written["/wt/pr-7311.proof.json"] = JSON.stringify({ files: [{ path: SPEC, text: proof, hash: proofHash(proof), titles: ["the bug"] }] });
      const shellAnswer = w.shellAnswer;
      w.shellAnswer = (command, args, cwd) => (command.endsWith("vitest") && !isPackageRun(args) ? { code: 0, stdout: "", report: reportWith(status) } : shellAnswer(command, args, cwd));
      return crewWith(w).examine(item);
    };
    const skipped = await run("skipped");
    const sentence = "The proof's case 'the bug' did not run (inside a skipped block).";
    expect(skipped).toMatchObject({ green: false, check: "proof run" });
    expect(skipped.checks!.find((c) => c.check === "proof run")).toMatchObject({ result: "not_run", sentence });
    expect(await run("passed")).toMatchObject({ green: true });
  });

  it("blocks a proof run whose tests were all skipped, with the sentence", async () => {
    const w = exam();
    const shellAnswer = w.shellAnswer;
    w.shellAnswer = (command, args, cwd) => (command.endsWith("vitest") && !isPackageRun(args) ? { code: 0, stdout: "", report: JSON.stringify({ numPassedTests: 0, numFailedTests: 0, numPendingTests: 2 }) } : shellAnswer(command, args, cwd));
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, check: "proof run" });
    expect(out.sentence).toContain("Every test was skipped, so none ran.");
    expect(out.checks!.find((c) => c.check === "proof run")).toMatchObject({ result: "not_run", sentence: "Every test was skipped, so none ran." });
  });

  it("1. runs without it elsewhere and says so once in the log", async () => {
    const w = exam();
    const log: string[] = [];
    const crew = crewWith(w, { platform: "linux", log: (line) => log.push(line) });
    await crew.examine(item);
    await crew.baseRun(item);
    expect(w.shells.some((s) => s.command === "/usr/bin/sandbox-exec")).toBe(false);
    expect(log).toEqual(["This system is not a Mac, so the tests run with the network on."]);
  });

  it("2. blocks a port that names a generated-files step the pin did not name", async () => {
    const w = exam({ generated: { pin: GENERATED_PIN, port: GENERATED_BOTH } });
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, check: "generated files" });
    expect(out.sentence).toBe(`Generated files are out of date: ${LANGUAGE}.`);
    expect(out.sentence).not.toContain(GRAMMAR);
    expect(out.checks?.find((c) => c.check === "generated files")).toMatchObject({ result: "blocked", data: { found: [LANGUAGE] } });
  });

  it("2. lets a port through when the only stale step is one the pin already names", async () => {
    const w = exam({ generated: { pin: GENERATED_PIN, port: GENERATED_PIN } });
    const out = await crewWith(w).examine(item);
    expect(out.green).toBe(true);
    expect(out.checks?.find((c) => c.check === "generated files")?.result).toBe("pass");
  });

  it("2. reads the pin once per night: the run folder keeps it, and a later item or a restart reads it from there", async () => {
    const w = exam({ generated: { pin: GENERATED_PIN, port: GENERATED_PIN } });
    const crew = crewWith(w);
    const first = await crew.examine(item);
    await crew.examine({ ...item, pr: 7312, id: "pr:7312@08e038d" });
    const atPin = (): number => w.shells.filter((s) => s.cwd === "/wt/pin" && s.command.endsWith("/tsx") && s.args[0]!.includes("check-generated")).length;
    expect(atPin()).toBe(1);
    expect(w.written[`${RUN}/pin-generated.json`]).toContain("pnpm gen:grammar");
    expect(first.checks?.some((c) => c.check === "generated files at the pin")).toBe(true);
    // The pin's worktree is made at the pin, once, with its dependencies.
    expect(w.tools.filter(([tool, args]) => tool === "git" && (args as string[]).join(" ").includes("worktree add --detach /wt/pin 1234567"))).toHaveLength(1);
    expect(w.installs.filter((i) => i.cwd === "/wt/pin")).toHaveLength(1);
    // A new crew in the same run folder (the worker restarted) does not read the pin again.
    await crewWith(w).examine(item);
    expect(atPin()).toBe(1);
  });

  const STALE_CONFIG = "Generated files are stale. Run:\n`pnpm gen:config`\n";

  it("2. regenerates from code after the Porter's edit, so the Examiner's second look passes and the files go in the port", async () => {
    const w = exam({ generated: { pin: "" }, generatedTurns: [STALE_CONFIG, ""] });
    const crew = crewWith(w);
    await crew.port(item, call("port"), []);
    expect(w.shells.filter((s) => s.command === "pnpm").map((s) => [s.cwd, s.args.join(" "), s.timeoutMs])).toEqual([["/wt/pr-7311", "run gen:config", 600_000]]);
    expect(promptOf(w)).toContain("Do not edit generated files by hand.");
    const out = await crew.examine(item);
    expect(out.green).toBe(true);
    expect(out.checks?.map((c) => c.check).slice(0, 4)).toEqual(["proof run", "generated files at the pin", "regenerated", "generated files"]);
    expect(out.checks?.find((c) => c.check === "regenerated")).toMatchObject({ result: "pass", data: { ran: ["pnpm gen:config"], failed: [] } });
    // The commit takes everything in the worktree, the regenerated files included.
    await crew.commit("port/7311", "Port 7311");
    expect(ran(w, /-C \/wt\/pr-7311 add -A/)).toBe(true);
  });

  it("2. blocks only when the check still names a new step after the regeneration, and keeps what it printed for the Porter", async () => {
    const log: string[] = [];
    const w = exam({ generated: { pin: "" }, generatedTurns: [STALE_CONFIG], pnpmRun: [1] });
    const crew = crewWith(w, { log: (line) => log.push(line) });
    await crew.port(item, call("port"), []);
    const out = await crew.examine(item);
    expect(out).toMatchObject({ green: false, check: "generated files", sentence: "Generated files are out of date: pnpm gen:config." });
    expect(out.output).toContain("The generated files check printed:\nGenerated files are stale.");
    expect(out.checks?.find((c) => c.check === "regenerated")).toMatchObject({ result: "not_run", data: { ran: [], failed: ["pnpm gen:config"] } });
    expect(log).toContain('7311: the generated-files step "pnpm gen:config" failed with exit code 1.');
  });

  it("2. does not run a step that is not one pnpm script, and runs nothing when no new step is named", async () => {
    const log: string[] = [];
    const w = exam({ generated: { pin: GENERATED_PIN, port: GENERATED_BOTH } });
    await crewWith(w, { log: (line) => log.push(line) }).port(item, call("port"), []);
    expect(w.shells.some((s) => s.command === "pnpm")).toBe(false);
    expect(log.some((line) => line.includes("is not one pnpm script"))).toBe(true);
    const clean = exam({ generated: { pin: GENERATED_PIN, port: GENERATED_PIN } });
    await crewWith(clean).port(item, call("port"), []);
    expect(clean.shells.some((s) => s.command === "pnpm")).toBe(false);
    const missing = exam({ generated: { code: 127 } });
    await crewWith(missing).port(item, call("port"), []);
    expect(missing.shells.some((s) => s.command === "pnpm")).toBe(false);
  });

  it("3. tells the Porter when the Examiner sent the port back", async () => {
    const w = exam();
    await crewWith(w).port(item, call("send_back"), ["Generated files are out of date: pnpm gen:config.", "What the check printed:\nRun pnpm gen:config"], "examiner", "same");
    const prompt = promptOf(w);
    expect(prompt).toContain("The Examiner blocked the port and sent it back once. Fix exactly this");
    expect(prompt).toContain("- Generated files are out of date: pnpm gen:config.");
  });

  it("2. does not block when the generated-files check cannot run", async () => {
    const w = exam({ generated: { code: 127 } });
    const out = await crewWith(w).examine(item);
    expect(out.green).toBe(true);
    expect(out.checks?.find((c) => c.check === "generated files")?.result).toBe("not_run");
  });

  it("3. blocks a port with a type error line the pin did not have, checking only the changed package, within 600 seconds", async () => {
    const pin = "a.ts(3,4): error TS2322: Type x is not assignable.\nFound 1 error in a.ts\n";
    const port = "a.ts(9,4): error TS2322: Type x is not assignable.\nb.ts(1,1): error TS2304: Cannot find name y.\nFound 2 errors in 2 files\n";
    const w = exam({ types: { pin, port, code: 2 } });
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, check: "types" });
    expect(out.sentence).toContain("Cannot find name y");
    expect(out.sentence).not.toContain("not assignable");
    expect(out.output).toContain("Cannot find name y");
    expect(w.shells.filter((s) => s.command === "./node_modules/.bin/tsc").map((s) => [s.cwd, s.args.join(" "), s.timeoutMs])).toEqual([
      ["/wt/pin", "--noEmit -p packages/mermaid/tsconfig.json", 600_000],
      ["/wt/pr-7311", "--noEmit -p packages/mermaid/tsconfig.json", 600_000],
    ]);
    // The whole-workspace type check is gone.
    expect(w.shells.some((s) => s.args.some((a) => a.includes("typecheck-cli")))).toBe(false);
  });

  it("4. checks each changed package with a tsconfig.json, one at a time, and caches the pin per package for the night", async () => {
    const changed = [SPEC, "packages/diagram-er/src/parser/lexer.ts", "packages/docs/readme.md", "packages/mermaid/src/b.ts"];
    const w = exam({ changed, tsconfigs: ["mermaid", "diagram-er"] });
    const crew = crewWith(w);
    const out = await crew.examine(item);
    const runs = () => w.shells.filter((s) => s.command === "./node_modules/.bin/tsc").map((s) => `${s.cwd} ${s.args.at(-1)}`);
    expect(runs()).toEqual([
      "/wt/pin packages/mermaid/tsconfig.json",
      "/wt/pr-7311 packages/mermaid/tsconfig.json",
      "/wt/pin packages/diagram-er/tsconfig.json",
      "/wt/pr-7311 packages/diagram-er/tsconfig.json",
    ]);
    expect(out.checks?.find((c) => c.check === "types")).toMatchObject({ result: "pass", data: { packages: ["packages/mermaid", "packages/diagram-er"] } });
    expect(w.written[`${RUN}/pin-types-mermaid.json`]).toBeDefined();
    expect(w.written[`${RUN}/pin-types-diagram-er.json`]).toBeDefined();
    // A second item, or a restarted worker, reads the pin from the run folder.
    await crewWith(w).examine({ ...item, pr: 7312, id: "pr:7312@08e038d" });
    expect(runs().filter((r) => r.startsWith("/wt/pin"))).toHaveLength(2);
  });

  it("4. runs no type check for a change outside packages/, and writes one log line", async () => {
    const log: string[] = [];
    const w = exam({ changed: ["e2e/diagrams/flowchart/nightly-check/a.spec.ts", "README.md"] });
    const out = await crewWith(w, { log: (line) => log.push(line) }).examine(item);
    expect(w.shells.some((s) => s.command.endsWith("/tsc"))).toBe(false);
    expect(out.checks?.some((c) => c.check === "types")).toBe(false);
    expect(log.filter((line) => line.includes("no type check ran"))).toEqual(["7311: the port changed no package with a tsconfig.json, so no type check ran."]);
  });

  it("4. does not block when the type checker cannot run", async () => {
    const w = exam({ types: { code: 127 } });
    const out = await crewWith(w).examine(item);
    expect(out.green).toBe(true);
    expect(out.checks?.find((c) => c.check === "types")?.result).toBe("not_run");
  });

  it("3. passes a port whose error lines are the pin's, even when they moved", async () => {
    const pin = "a.ts(3,4): error TS2322: Type x is not assignable.\n";
    const w = exam({ types: { pin, port: "a.ts(30,4): error TS2322: Type x is not assignable.\n", code: 2 } });
    expect((await crewWith(w).examine(item)).green).toBe(true);
    // The same line twice is one more than the pin had.
    const twice = exam({ types: { pin, port: `${pin}${pin}`, code: 2 } });
    expect((await crewWith(twice).examine(item)).check).toBe("types");
  });

  it("4. lints the changed .ts files with the cache off, and blocks on an error", async () => {
    const w = exam({ changed: [SPEC, "README.md", "packages/mermaid/src/a.ts"], lint: { code: 1, stdout: "✖ 3 problems (2 errors, 1 warning)\n" } });
    const out = await crewWith(w).examine(item);
    const lint = w.shells.find((s) => s.command === "./node_modules/.bin/eslint")!;
    // A suppression the port made unneeded does not fail the run (ESLint 9.35 exits 2 on one without the flag).
    expect(lint.args).toEqual(["--no-cache", "--pass-on-unpruned-suppressions", SPEC, "packages/mermaid/src/a.ts"]);
    expect(lint.cwd).toBe("/wt/pr-7311");
    expect(out).toMatchObject({ green: false, check: "lint" });
    expect(out.sentence).toContain("2 errors");
    expect(out.checks?.find((c) => c.check === "lint")).toMatchObject({ result: "blocked", data: { errors: 2 } });
  });

  it("4. lets warnings pass, and skips lint when no .ts file changed or the linter is missing", async () => {
    const warn = exam({ lint: { code: 0, stdout: "✖ 1 problem (0 errors, 1 warning)\n" } });
    expect((await crewWith(warn).examine(item)).green).toBe(true);
    const none = exam({ changed: ["README.md"] });
    const out = await crewWith(none).examine(item);
    expect(none.shells.some((s) => s.command.endsWith("eslint"))).toBe(false);
    expect(out.checks?.find((c) => c.check === "lint")?.result).toBe("not_run");
    const missing = exam({ lint: { code: 127 } });
    expect((await crewWith(missing).examine(item)).green).toBe(true);
  });

  it("5. counts changed fixtures that name another diagram type, and carries the count and the files", async () => {
    const other = ["packages/conformance/src/sankey/a.ts", "cypress/platform/captured/gantt/b.svg", "packages/mermaid/src/diagrams/class/__snapshots__/c.snap", "packages/mermaid/src/diagrams/pie/goldens/pie-1.png"];
    const own = ["packages/conformance/src/flowchart/a.ts", "packages/mermaid/src/diagrams/flowchart/__snapshots__/d.snap", "packages/mermaid/src/diagrams/sankey/sankeyDb.ts"];
    const w = exam({ changed: [SPEC, ...other, ...own] });
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, fixturesOutsideType: 4, check: "fixtures outside the type" });
    for (const file of other) expect(out.sentence).toContain(file);
    for (const file of own) expect(out.sentence).not.toContain(file);
    expect(out.checks?.find((c) => c.check === "fixtures outside the type")).toMatchObject({ result: "blocked", data: { count: 4, files: other } });
  });

  it("5. takes a git item's conformance folder, named gitgraph, as its own when the file map has the row", async () => {
    const gitItem: Item = { ...item, pr: 7155, diagramType: "git" };
    const files = ["packages/conformance/src/gitgraph/layout-corpus.spec.ts", "packages/conformance/src/gitgraph/lexer-parity.spec.ts", "packages/conformance/src/gitgraph/render.spec.ts"];
    const fileMap = [{ v12: "git", pkg: "packages/diagram-gitgraph", conformance: ["gitgraph"], fixtures: ["git"] }];
    const without = exam({ changed: files });
    expect(await crewWith(without).examine(gitItem)).toMatchObject({ green: false, fixturesOutsideType: 3 });
    const w = exam({ changed: files });
    const out = await crewFor(w, {}, { ...config, runDir: RUN, fileMap }).examine(gitItem);
    expect(out.fixturesOutsideType).toBe(0);
    expect(out.checks?.find((c) => c.check === "fixtures outside the type")).toMatchObject({ result: "pass" });
  });

  it("5. counts nothing when every changed fixture is the item's own", async () => {
    const w = exam({ changed: [SPEC, "packages/conformance/src/flowchart/a.ts"] });
    expect(await crewWith(w).examine(item)).toMatchObject({ green: true, fixturesOutsideType: 0 });
  });

  it("6. runs a spec that uses timers three times and blocks it as flaky when one run fails", async () => {
    const w = exam({ specText: timerTest, vitest: [0, 0, 1] });
    const out = await crewWith(w).examine(item);
    expect(ranOnTests(w)).toBe(3);
    expect(out).toMatchObject({ green: false, check: "flaky test" });
    expect(out.sentence).toContain(SPEC);
    expect(out.checks?.find((c) => c.check === "timer tests")).toMatchObject({ result: "blocked", data: { runs: 3, failed_run: 2 } });
  });

  it("6. blocks a timer spec whose re-run did not finish in 10 minutes as a timed-out run, not as flaky", async () => {
    const w = exam({ specText: timerTest, vitest: [0, 0, 999] });
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, check: "timer tests" });
    expect(out.sentence).toBe(`${SPEC} did not finish in 10 minutes on run 2 of 3, so it was not checked.`);
    expect(out.checks?.find((c) => c.check === "timer tests")).toMatchObject({ result: "blocked", data: { failed_run: 2, timed_out: true } });
    expect(w.shells.filter((s) => s.command.endsWith("vitest")).every((s) => s.timeoutMs === 600_000)).toBe(true);
  });

  it("7. blocks the port with the timed-out sentence when the proof run did not finish in 10 minutes", async () => {
    const w = exam({ vitest: [999] });
    const out = await crewWith(w).examine(item);
    expect(out).toMatchObject({ green: false, check: "proof run", sentence: TEST_TIMED_OUT });
    expect(out.checks?.find((c) => c.check === "proof run")).toMatchObject({ result: "blocked", sentence: TEST_TIMED_OUT });
    expect(TEST_TIMED_OUT).toBe("The contributor's test did not finish in 10 minutes on v13, so it was not checked.");
    expect(ranOnTests(w)).toBe(1);
    expect(w.shells.find((s) => s.command.endsWith("vitest"))!.timeoutMs).toBe(600_000);
  });

  it("6. passes a timer spec that holds on every run, and runs other specs once", async () => {
    for (const text of ["setTimeout(() => {}, 1);", "setInterval(f, 1);", "const t = Date.now();", timerTest]) {
      const w = exam({ specText: `${text}\n${twoTests}` });
      expect((await crewWith(w).examine(item)).green).toBe(true);
      expect(ranOnTests(w)).toBe(4);
    }
    const plain = exam();
    await crewWith(plain).examine(item);
    expect(ranOnTests(plain)).toBe(1);
  });

  it("6. does not rerun when the proof already fails", async () => {
    // The spec text is the same as the saved one, so only the proof run fails.
    const w = exam({ specText: timerTest, vitest: [1] });
    expect((await crewWith(w).examine(item)).check).toContain("proof run");
    expect(w.shells.filter((s) => s.cwd === "/wt/pr-7311" && s.command.endsWith("vitest") && !isPackageRun(s.args))).toHaveLength(1);
    expect(ranOnTests(w)).toBe(1);
  });

  it("writes a line for each check with its result and seconds", async () => {
    let ms = 0;
    const w = exam();
    const out = await crewWith(w, { now: () => new Date((ms += 2000)) }).examine(item);
    expect(out.checks?.map((c) => c.check)).toEqual([
      "proof run",
      "generated files at the pin",
      "generated files",
      "types at the pin",
      "types",
      "package tests at the pin",
      "package tests",
      "lint",
      "fixtures outside the type",
    ]);
    expect(out.checks?.every((c) => c.result === "pass")).toBe(true);
    expect(out.checks?.find((c) => c.check === "fixtures outside the type")?.seconds).toBe(2);
    expect(out.checks?.every((c) => typeof c.seconds === "number" && c.sentence !== "")).toBe(true);
  });

  const vitestReport = (results: { name: string; status: string; message?: string; tests: { fullName: string; status: string; failureMessages?: string[] }[] }[]) => {
    const tests = results.flatMap((r) => r.tests);
    return JSON.stringify({
      numPassedTests: tests.filter((t) => t.status === "passed").length,
      numFailedTests: tests.filter((t) => t.status === "failed").length,
      numPendingTests: 0,
      numTodoTests: 0,
      numFailedTestSuites: results.filter((r) => r.status === "failed").length,
      testResults: results.map((r) => ({ name: r.name, status: r.status, message: r.message ?? "", assertionResults: r.tests })),
    });
  };
  const ERDB = "packages/diagram-er/src/erDb.spec.ts";
  const PIN_BROKEN = { fullName: "erDb > an old failure", status: "failed", failureMessages: ["Error: old"] };

  it("blocks a port that breaks a spec it did not touch in its package, naming the test and keeping its error", async () => {
    const fileMap = [{ v12: "er", pkg: "packages/diagram-er", conformance: ["er"], fixtures: ["er-diagram"] }];
    const erItem: Item = { ...item, pr: 7513, diagramType: "er" };
    const pin = vitestReport([{ name: `/wt/pin/${ERDB}`, status: "failed", tests: [PIN_BROKEN, { fullName: "erDb > keeps keys", status: "passed" }] }]);
    const port = vitestReport([
      {
        name: `/wt/pr-7513/${ERDB}`,
        status: "failed",
        tests: [PIN_BROKEN, { fullName: "erDb > keeps keys", status: "failed", failureMessages: ["AssertionError: expected 'a' to be 'b'\n  at erDb.spec.ts:12\n\n  at more\n4\n5\n6\n7\n8"] }],
      },
    ]);
    const w = exam({ changed: [SPEC, "packages/diagram-er/src/parser/lexer.ts"], packageTests: { pin, port } });
    const out = await crewFor(w, {}, { ...config, runDir: RUN, fileMap }).examine(erItem);
    expect(out).toMatchObject({ green: false, check: "package tests" });
    expect(out.sentence).toBe(`The package tests of packages/mermaid, packages/diagram-er, packages/conformance/src/er found 1 failed test the pin did not have: ${ERDB} > erDb > keeps keys.`);
    expect(out.output).toContain(`The package tests check printed:\n${ERDB} > erDb > keeps keys\nAssertionError: expected 'a' to be 'b'`);
    expect(out.output).not.toContain("an old failure");
    // One run at the port over every folder, and one per folder at the pin, each within 10 minutes.
    const runs = w.shells.filter((s) => isPackageRun(s.args));
    expect(runs.map((s) => [s.cwd, s.args.filter((a) => a.startsWith("packages/")).join(" "), s.timeoutMs])).toEqual([
      ["/wt/pin", "packages/mermaid", 600_000],
      ["/wt/pin", "packages/diagram-er", 600_000],
      ["/wt/pin", "packages/conformance/src/er", 600_000],
      ["/wt/pr-7513", "packages/mermaid packages/diagram-er packages/conformance/src/er", 600_000],
    ]);
    expect(runs[3]!.args.slice(0, 4)).toEqual(["run", "--reporter=json", "--outputFile=/wt/pr-7513.package-tests.json", "packages/mermaid"]);
    expect(out.checks?.find((c) => c.check === "package tests")).toMatchObject({ result: "blocked", data: { count: 1, failed: [`${ERDB} > erDb > keeps keys`] } });
    // The pin is read once per night: a second examination reads it from the run folder.
    await crewFor(w, {}, { ...config, runDir: RUN, fileMap }).examine(erItem);
    expect(w.shells.filter((s) => isPackageRun(s.args) && s.cwd === "/wt/pin")).toHaveLength(3);
    expect(w.written[`${RUN}/pin-package-tests-packages_diagram-er.json`]).toContain("an old failure");
  });

  it("names at most ten failed tests, and passes a port whose failures the pin already had", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ fullName: `t${i}`, status: "failed", failureMessages: ["Error"] }));
    const w = exam({ packageTests: { port: vitestReport([{ name: `/wt/pr-7311/${SPEC}`, status: "failed", tests: many }]) } });
    const out = await crewWith(w).examine(item);
    expect(out.sentence).toContain("found 12 failed tests the pin did not have");
    expect(out.sentence).toContain(`${SPEC} > t9; and 2 more.`);
    expect(out.sentence).not.toContain("t10");
    const same = vitestReport([{ name: `/root/${ERDB}`, status: "failed", tests: [PIN_BROKEN] }]);
    const ok = exam({ packageTests: { pin: same, port: same.replace("/root/", "/elsewhere/") } });
    const out2 = await crewWith(ok).examine(item);
    expect(out2.checks?.find((c) => c.check === "package tests")?.result).toBe("blocked");
    const pinSame = vitestReport([{ name: `/wt/pin/${ERDB}`, status: "failed", tests: [PIN_BROKEN] }]);
    const portSame = vitestReport([{ name: `/wt/pr-7311/${ERDB}`, status: "failed", tests: [PIN_BROKEN] }]);
    const passes = await crewWith(exam({ packageTests: { pin: pinSame, port: portSame } })).examine(item);
    expect(passes.green).toBe(true);
    expect(passes.checks?.find((c) => c.check === "package tests")).toMatchObject({ result: "pass", sentence: "The package tests of packages/mermaid found no failed test the pin did not have." });
  });

  it("blocks with its sentence when the package tests timed out or ran no test", async () => {
    const cut = await crewWith(exam({ packageTests: { portTimedOut: true } })).examine(item);
    expect(cut).toMatchObject({ green: false, check: "package tests", sentence: "The package tests of packages/mermaid did not finish in 10 minutes, so they were not checked." });
    const none = await crewWith(exam({ packageTests: { port: reportOf({}), code: 1 } })).examine(item);
    expect(none).toMatchObject({ green: false, check: "package tests" });
    expect(none.sentence).toBe("The package tests of packages/mermaid did not run. No test ran, and the run ended with exit code 1.");
    // A pin run cut by its limit is not kept, and blocks nothing by itself.
    const w = exam({ packageTests: { pinTimedOut: true } });
    const pinCut = await crewWith(w).examine(item);
    expect(pinCut.green).toBe(true);
    expect(pinCut.checks?.find((c) => c.check === "package tests at the pin")).toMatchObject({ result: "not_run" });
    expect(w.written[`${RUN}/pin-package-tests-packages_mermaid.json`]).toBeUndefined();
  });

  it("runs no package tests for a change outside packages/ with no conformance folder, or a folder that is not there", async () => {
    const log: string[] = [];
    const w = exam({ changed: ["e2e/diagrams/flowchart/nightly-check/a.spec.ts"] });
    const out = await crewWith(w, { log: (line) => log.push(line) }).examine(item);
    expect(w.shells.some((s) => isPackageRun(s.args))).toBe(false);
    expect(out.checks?.some((c) => c.check === "package tests")).toBe(false);
    expect(log).toContain("7311: the port changed no package and its type has no conformance folder, so no package tests ran.");
    const gone = exam({ folders: [] });
    await crewWith(gone).examine(item);
    expect(gone.shells.some((s) => isPackageRun(s.args))).toBe(false);
  });

  it("reads the conformance package only in the part the port changed, as 8183's shape does, and says so once", async () => {
    const fileMap = [{ v12: "flowchart", pkg: "packages/diagram-flowchart", conformance: ["flowchart"], fixtures: ["flowchart"] }];
    const flow: Item = { ...item, pr: 8183, diagramType: "flowchart" };
    const log: string[] = [];
    const w = exam({ changed: ["packages/plugin-interactions/src/index.ts", "packages/conformance/divergences/flowchart.json"] });
    await crewFor(w, { log: (line) => log.push(line) }, { ...config, runDir: RUN, fileMap }).examine(flow);
    const runs = w.shells.filter((s) => isPackageRun(s.args) && s.cwd !== "/wt/pin");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.args.filter((a) => a.startsWith("packages/"))).toEqual(["packages/plugin-interactions", "packages/conformance/src/flowchart"]);
    expect(log.filter((l) => l.includes("the conformance package is read"))).toEqual(["8183: the conformance package is read in the part the port changed: packages/conformance/src/flowchart."]);

    // A changed source file reads its spec file when it is there, checked with `test -f`, and a pin reading of a file has a safe name.
    const spec = "packages/conformance/src/render.spec.ts";
    const withSpec = exam({ changed: ["packages/conformance/src/render.ts"] });
    await crewFor(withSpec, {}, { ...config, runDir: RUN, fileMap }).examine(flow);
    expect(withSpec.shells.some((s) => s.command === "/bin/test" && s.args[0] === "-f" && s.args[1] === spec)).toBe(true);
    expect(withSpec.shells.filter((s) => isPackageRun(s.args)).map((s) => s.args.filter((a) => a.startsWith("packages/")))).toContainEqual([spec]);
    expect(Object.keys(withSpec.written)).toContain(`${RUN}/pin-package-tests-packages_conformance_src_render.spec.ts.json`);

    // Without the spec file nothing more is read.
    const noSpec = exam({ changed: ["packages/conformance/src/render.ts"], folders: ["packages/conformance/src/flowchart"] });
    await crewFor(noSpec, {}, { ...config, runDir: RUN, fileMap }).examine(flow);
    expect(noSpec.shells.filter((s) => isPackageRun(s.args) && s.cwd !== "/wt/pin").map((s) => s.args.filter((a) => a.startsWith("packages/")))).toEqual([["packages/conformance/src/flowchart"]]);
  });

  it("blocks with its sentence when the generated-files check is cut by its time limit, and regenerates nothing", async () => {
    const w = exam({ generated: { pin: "" } });
    const shellAnswer = w.shellAnswer;
    w.shellAnswer = (command, args, cwd) => (command.endsWith("/tsx") && cwd !== "/wt/pin" ? { code: 1, stdout: "partial", timedOut: true } : shellAnswer(command, args, cwd));
    const log: string[] = [];
    const crew = crewWith(w, { log: (line) => log.push(line) });
    await crew.port(item, call("port"), []);
    expect(w.shells.some((s) => s.command === "pnpm")).toBe(false);
    expect(log).toContain("7311: The generated files check did not finish in 5 minutes, so it was not checked. Nothing was regenerated.");
    const out = await crew.examine(item);
    expect(out).toMatchObject({ green: false, check: "generated files", sentence: "The generated files check did not finish in 5 minutes, so it was not checked." });
    expect(out.checks?.find((c) => c.check === "generated files")).toMatchObject({ result: "blocked", data: { timed_out: true } });
    // Cut at the pin: not kept in the run folder, and the port is blocked with the pin's sentence.
    const atPin = exam();
    const pinAnswer = atPin.shellAnswer;
    atPin.shellAnswer = (command, args, cwd) => (command.endsWith("/tsx") && cwd === "/wt/pin" ? { code: 1, stdout: "", timedOut: true } : pinAnswer(command, args, cwd));
    const pinOut = await crewWith(atPin).examine(item);
    expect(pinOut.sentence).toBe("The generated files check did not finish in 5 minutes at the pin, so it was not checked.");
    expect(atPin.written[`${RUN}/pin-generated.json`]).toBeUndefined();
    expect(pinOut.checks?.find((c) => c.check === "generated files at the pin")?.result).toBe("not_run");
  });

  it("puts every problem in the answer when several checks block", async () => {
    const w = exam({ generated: { pin: "", port: `\`${GRAMMAR}\`` }, lint: { code: 1 } });
    const out = await crewWith(w).examine(item);
    expect(out.check).toBe("generated files and lint");
    expect(out.sentence).toContain("Generated files are out of date");
    expect(out.sentence).toContain("Lint found");
  });
});

describe("the copy's developer hooks (never part of the run)", () => {
  const OFF = ["-c", "core.hooksPath=/dev/null"];
  const HOOK_COMMANDS = ["commit", "push", "merge", "rebase", "checkout"];
  const subcommand = (args: string[]): string => {
    const rest = [...args];
    while (rest[0] === "-C" || rest[0] === "-c") rest.splice(0, 2);
    return rest[0] ?? "";
  };

  it("starts every commit, push, merge and worktree checkout the crew runs with the hooks switched off", async () => {
    const w = world({ answers: [[/ls-remote/, ""], [/rev-parse HEAD/, "deadbeef\n"], [/diff --name-only 1234567 8bd6ead/, `${SPEC}\n`], [/--diff-filter=U/, ""]] });
    const crew = crewFor(w);
    await crew.commit("port/7311", "Port 7311");
    await crew.git.push("port/7311", "8bd6ead");
    await crew.trialMerge(item, "8bd6ead");
    const gitCalls = [
      ...w.tools.filter(([tool]) => tool === "git").map(([, args]) => args as string[]),
      ...w.shells.filter((s) => s.command === "git").map((s) => s.args),
    ];
    const risky = gitCalls.filter((args) => HOOK_COMMANDS.includes(subcommand(args)) || (subcommand(args) === "worktree" && args.includes("add")));
    expect(risky.map(subcommand)).toEqual(expect.arrayContaining(["commit", "push", "merge", "worktree"]));
    for (const args of risky) expect(args.slice(0, 2)).toEqual(OFF);
  });

  it("leaves commands that fire no hook as they were", async () => {
    const w = world({ answers: [[/rev-parse HEAD/, "deadbeef\n"]] });
    await crewFor(w).commit("port/7311", "Port 7311");
    const revParse = w.tools.find(([, args]) => (args as string[]).includes("rev-parse"))![1] as string[];
    expect(revParse).toEqual(["-C", "/wt/pr-7311", "rev-parse", "HEAD"]);
  });
});
