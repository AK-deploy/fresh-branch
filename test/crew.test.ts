import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCrew, cleanOutgoing, parseReview, parseVerdict } from "../src/crew.js";
import type { CrewConfig, CrewDeps } from "../src/crew.js";
import { commitMarker, commitOnce } from "../src/legs.js";
import type { Item, TirionCall } from "../src/legs.js";
import type { SonarClient } from "../src/sonar.js";
import { TirionStopped } from "../src/failures.js";

const diff = readFileSync(new URL("./fixtures/pr8514.diff", import.meta.url), "utf8");

const item: Item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix flow arrows", createdAt: "2026-01-01T00:00:00Z", diagramType: "flowchart" };
const call = (step: string): TirionCall => ({ item: item.id, leg: "verdict", step, attempt: 1, key: `${item.id}/verdict/${step}/1` });
const SPEC = "packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts";

const config: CrewConfig = {
  copy: "fresh-branch/copy",
  upstream: "mermaid-js/mermaid",
  project: "fresh-branch_copy",
  issue: 1,
  pin: "1234567",
  workDir: "/work",
  worktrees: "/wt",
  prompts: "/prompts",
  testCommand: ["./node_modules/.bin/vitest", "run"],
  model: "claude-sonnet-5-5",
  timeoutSec: 60,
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
  shells: { command: string; args: string[]; cwd: string }[];
  written: Record<string, string>;
  /** What each tool call answers, by a regex on "tool args". First match wins; a thrown string rejects. */
  answers: [RegExp, string | Error][];
  shellAnswer: (command: string, args: string[], cwd: string) => { code: number; stdout: string };
  tirionOut: string;
  tirionCode: number;
  sonar: Partial<SonarClient>;
}

function world(over: Partial<World> = {}): World {
  return { tools: [], shells: [], written: {}, answers: [], shellAnswer: () => ({ code: 0, stdout: "" }), tirionOut: completed("VERDICT: VALID_TO_PORT\nREASON: The bug survives."), tirionCode: 0, sonar: {}, ...over };
}

function crewFor(w: World) {
  const deps: CrewDeps = {
    tools: async (tool, args) => {
      w.tools.push([tool, args]);
      const line = `${tool} ${args.join(" ")}`;
      for (const [pattern, answer] of w.answers) {
        if (!pattern.test(line)) continue;
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return "";
    },
    shell: async (command, args, cwd) => {
      w.shells.push({ command, args, cwd });
      return w.shellAnswer(command, args, cwd);
    },
    tirion: async () => ({ code: w.tirionCode, stdout: w.tirionOut }),
    sonar: w.sonar as SonarClient,
    writeFile: (path, text) => {
      w.written[path] = text;
    },
    makeDir: () => undefined,
  };
  return buildCrew(config, deps);
}

const ran = (w: World, pattern: RegExp): boolean => w.tools.some(([tool, args]) => pattern.test(`${tool} ${(args as string[]).join(" ")}`));

describe("the small readers", () => {
  it("reads a verdict and its reason from Tirion's text", () => {
    expect(parseVerdict("Some words.\nVERDICT: ALREADY_FIXED\nREASON: Fixed in the rewrite.")).toEqual({ verdict: "ALREADY_FIXED", reason: "Fixed in the rewrite." });
  });

  it("sends anything else to a person", () => {
    expect(parseVerdict("I think it is fine.").verdict).toBe("NEEDS_DECISION");
    expect(parseVerdict("VERDICT: MAYBE\nREASON: x").verdict).toBe("NEEDS_DECISION");
    expect(parseVerdict("VERDICT: VALID_TO_PORT").reason).toBe("");
  });

  it("reads the reviewer's answer", () => {
    expect(parseReview(0, "PASS\n")).toEqual({ outcome: "pass", note: "" });
    expect(parseReview(0, "DOWNGRADE: Touches the public API.")).toEqual({ outcome: "downgraded", note: "Touches the public API." });
    expect(parseReview(0, "unclear").outcome).toBe("downgraded");
    expect(parseReview(1, "PASS").note).toContain("could not run");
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
  it("makes a fresh worktree on the pin, asks Tirion in ask mode and reads the verdict", async () => {
    const w = world({ answers: [[/rev-parse --verify/, new Error("no branch")]] });
    const out = await crewFor(w).proposeVerdict(item, call("propose"));
    expect(out).toEqual({ verdict: "VALID_TO_PORT", reason: "The bug survives." });
    expect(ran(w, /worktree add -b port\/7311 \/wt\/pr-7311 08e038d/)).toBe(true);
    const prompt = Object.values(w.written)[0]!;
    expect(prompt).toContain("Shell rules:");
    expect(prompt).toContain("7311");
  });

  it("reuses a worktree that is already there after a restart, and the branch if it exists", async () => {
    const w = world({ answers: [[/worktree list/, "worktree /wt/pr-7311\nHEAD abc\n"]] });
    await crewFor(w).proposeVerdict(item, call("propose"));
    expect(ran(w, /worktree add/)).toBe(false);
    const w2 = world({ answers: [[/worktree list/, ""], [/rev-parse --verify/, "abc"]] });
    await crewFor(w2).proposeVerdict(item, call("propose"));
    expect(ran(w2, /worktree add \/wt\/pr-7311 port\/7311/)).toBe(true);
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
      makeDir: () => undefined,
    };
    await buildCrew(config, spy).proposeVerdict(item, call("propose"));
    expect(argv[argv.indexOf("--shell-sandbox") + 1]).toBe("off");
  });

  it("falls back to the item's own pin when the id has none", async () => {
    const w = world({ answers: [[/rev-parse --verify/, new Error("no")]] });
    await crewFor(w).proposeVerdict({ ...item, id: "weird" }, call("propose"));
    expect(ran(w, /worktree add -b port\/7311 \/wt\/pr-7311 1234567/)).toBe(true);
  });
});

describe("the Proof", () => {
  const files = (list: string): [RegExp, string][] => [[/diff --name-only/, list]];

  it("says the test is carried when every value the contributor added is in the spec", async () => {
    const w = world({ answers: [[/pr diff/, diff], ...files(`${SPEC}\n`)], shellAnswer: () => ({ code: 0, stdout: diff }), tirionOut: completed("done") });
    const out = await crewFor(w).writeProof(item, call("proof"));
    expect(out.values).toBeGreaterThan(0);
    expect(out).toMatchObject({ carried: true, kept: out.values });
    expect(Object.keys(w.written).some((p) => p.endsWith("pr-7311.diff"))).toBe(true);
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
    expect(ran(w, /reset --hard 08e038d/)).toBe(true);
    expect(ran(w, /clean -fd/)).toBe(true);
  });
});

describe("the base run", () => {
  const spec: [RegExp, string][] = [[/diff --name-only/, `${SPEC}\n`]];

  it("reads pass, fail and could-not-run from the test's exit code", async () => {
    for (const [code, expected] of [[0, "pass"], [1, "fail"], [127, "not_run"]] as const) {
      const w = world({ answers: spec, shellAnswer: () => ({ code, stdout: "" }) });
      expect(await crewFor(w).baseRun(item)).toBe(expected);
      expect(w.shells[0]).toMatchObject({ command: "./node_modules/.bin/vitest", args: ["run", SPEC], cwd: "/wt/pr-7311" });
    }
  });

  it("does not run when no spec file changed", async () => {
    const w = world();
    expect(await crewFor(w).baseRun(item)).toBe("not_run");
    expect(w.shells).toEqual([]);
  });
});

describe("the Porter and the Examiner", () => {
  const twoTests = 'it("a", () => { expect(1).toBe(1); });\nit("b", () => { expect(2).toBe(2); });\n';
  const oneTest = 'it("a", () => { expect(1).toBe(1); });\n';

  it("asks Tirion in build mode, and passes SonarQube's words on a repair", async () => {
    const w = world({ tirionOut: completed("done") });
    await crewFor(w).port(item, call("port"), ["new issues: 2, needs 0", "S1854 at flowDb.ts line 88"]);
    const prompt = Object.values(w.written)[0]!;
    expect(prompt).toContain("Fix exactly this");
    expect(prompt).toContain("S1854 at flowDb.ts line 88");
    const w2 = world({ tirionOut: completed("done") });
    await crewFor(w2).port(item, call("port"), []);
    expect(Object.values(w2.written)[0]!).not.toContain("Fix exactly this");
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
    const failing = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: c === "cat" ? 0 : 1, stdout: twoTests }) });
    expect((await crewFor(failing).examine(item)).sentence).toContain("still fails");
    expect((await crewFor(failing).examine(item)).check).toBe("proof run");
    expect((await crewFor(weak).examine(item)).check).toBe("weakened spec");
    const noRun = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, twoTests]], shellAnswer: (c) => ({ code: c === "cat" ? 0 : 127, stdout: twoTests }) });
    expect((await crewFor(noRun).examine(item)).sentence).toContain("could not run");
  });

  it("does not count a new spec file as weakened", async () => {
    const w = world({ answers: [[/diff --name-only/, `${SPEC}\n`], [/show/, new Error("no such path")]], shellAnswer: () => ({ code: 0, stdout: oneTest }) });
    expect((await crewFor(w).examine(item)).green).toBe(true);
  });
});

describe("the Reviewer", () => {
  it("runs claude read-only on the worktree and reads its answer", async () => {
    const w = world({ shellAnswer: () => ({ code: 0, stdout: "PASS" }) });
    expect(await crewFor(w).review(item)).toEqual({ outcome: "pass", note: "" });
    expect(w.shells[0]).toMatchObject({ command: "claude", cwd: "/wt/pr-7311" });
    expect(w.shells[0]!.args).toContain("Read,Grep,Glob");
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
    expect(commit.slice(0, 2)).toEqual(["-C", "/wt/pr-7311"]);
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

  it("will not commit on a branch that is not a port branch", async () => {
    await expect(crewFor(world()).commit("main", "x")).rejects.toThrow("not a port branch");
  });
});

describe("reading SonarQube and the issue", () => {
  const analysed = (status: "OK" | "ERROR" | "NONE" | null): Partial<SonarClient> => ({
    prAnalysis: async () => (status === null ? null : { key: "9", sha: "s", analysisDate: null, qualityGateStatus: status }),
    gate: async () => ({ status: "ERROR", failed: [] }),
    newIssues: async () => [{ rule: "r", file: "f", line: 1, message: "m" }],
  });

  it("gives the gate and the new issues once the head is analysed", async () => {
    const w = world({ answers: [[/commits\/abc\/pulls/, "9\n"]], sonar: analysed("ERROR") });
    const reading = await crewFor(w).readGate("abc");
    expect(reading?.gate.status).toBe("ERROR");
    expect(reading?.issues).toHaveLength(1);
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
