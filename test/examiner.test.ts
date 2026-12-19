import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFileMap } from "../src/fileMap.js";
import {
  DIAGRAM_TYPES,
  NETWORK_OFF_PROFILE,
  canonicalType,
  caseNotRunSentence,
  errorLines,
  fixturesOutsideType,
  generatedSteps,
  isFixturePath,
  jsonReporterArgs,
  lintErrorCount,
  testOutcome,
  lintTargets,
  networkOff,
  newErrorLines,
  newGeneratedSteps,
  changedPackages,
  packageTscArgs,
  regenerationCommand,
  typeNamedBy,
  usesTimers,
  FILE_NOT_LOADED,
  RUN_ERROR,
  UNNAMED_FAILURE,
  failedTestName,
  failuresOutput,
  failuresSentence,
  newFailures,
  packageTestFolders,
  conformanceSpecCandidates,
  isSpecFileEntry,
  readPackageRun,
} from "../src/examiner.js";

describe("a vitest run that wrote its JSON report but ran nothing", () => {
  const empty = JSON.stringify({ numPassedTests: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, numFailedTestSuites: 0, testResults: [] });

  it("never gives the reporter's own line as the reason", () => {
    const printed = "JSON report written to /wt/pr-7311.tests.json\n";
    expect(testOutcome(empty, printed, 1)).toEqual({ result: "error", sentence: "The tests did not run: vitest ran no test." });
    expect(testOutcome(empty, `${printed}No test files found, exiting with code 1\n`, 1)).toEqual({ result: "error", sentence: "The tests did not run: No test files found, exiting with code 1." });
    expect(testOutcome(null, printed)).toEqual({ result: "not_run", sentence: "The tests wrote no report, so none ran." });
    expect(testOutcome(empty, "", 1)).toEqual({ result: "error", sentence: "No test ran, and the run ended with exit code 1." });
  });
});

describe("the package tests", () => {
  const rows = parseFileMap("## Diagram packages, conformance folders, and fixture folders\n| v12 | v13 package | conformance | fixtures |\n| --- | --- | --- | --- |\n| `er` | `packages/diagram-er` | `er`, `er-layout` | `er-diagram` |\n");

  it("runs each changed package and the type's conformance folders, once each", () => {
    // `er` is a prefix of `er-layout`, and vitest filters by substring, so `er` already selects both.
    expect(packageTestFolders(["packages/diagram-er/src/a.ts", "packages/diagram-er/b.ts", "README.md"], "er", rows)).toEqual(["packages/diagram-er", "packages/conformance/src/er"]);
    expect(packageTestFolders(["packages/conformance/src/er/a.spec.ts"], "er", rows)).toEqual(["packages/conformance/src/er"]);
    expect(packageTestFolders(["e2e/a.ts"], "pie", rows)).toEqual([]);
    expect(packageTestFolders(["packages/core/a.ts"], "pie")).toEqual(["packages/core"]);
  });

  it("never runs the whole conformance package", () => {
    const flow = parseFileMap("## Diagram packages, conformance folders, and fixture folders\n| v12 | v13 package | conformance | fixtures |\n| --- | --- | --- | --- |\n| `flowchart` | `packages/diagram-flowchart` | `flowchart` | `flowchart` |\n");
    const C = "packages/conformance";
    const has = (...present: string[]) => (path: string) => present.includes(path);
    // 1. A changed file under src/<dir>/ gives that folder.
    expect(packageTestFolders([`${C}/src/sequence/deep/a.spec.ts`, `${C}/src/sequence/b.ts`], "pie", [], has())).toEqual([`${C}/src/sequence`]);
    // 2. A spec file gives itself, a source file gives its spec file when it exists, and nothing otherwise.
    expect(packageTestFolders([`${C}/src/gantt.spec.ts`], "pie")).toEqual([`${C}/src/gantt.spec.ts`]);
    expect(packageTestFolders([`${C}/src/gantt.ts`], "pie", [], has(`${C}/src/gantt.spec.ts`))).toEqual([`${C}/src/gantt.spec.ts`]);
    expect(packageTestFolders([`${C}/src/gantt.ts`], "pie", [], has())).toEqual([]);
    // 3. Any other conformance file adds nothing beyond the type's folders.
    const other = [`${C}/divergences/flowchart.json`, `${C}/package.json`, `${C}/captured/a.json`, `${C}/src/allowlist.json`, `${C}/src/__snapshots__/x.snap`];
    expect(packageTestFolders(other, "pie")).toEqual([]);
    expect(packageTestFolders(other, "flowchart", flow)).toEqual([`${C}/src/flowchart`]);
    // 4. Every other package keeps its whole folder. 8183's shape: a plugin change plus one divergence file.
    expect(packageTestFolders(["packages/plugin-interactions/src/a.ts", `${C}/divergences/flowchart.json`], "flowchart", flow)).toEqual(["packages/plugin-interactions", `${C}/src/flowchart`]);
    // 5. An entry another kept entry is a prefix of is dropped, and a repeat too.
    expect(packageTestFolders([`${C}/src/flowchart-render.spec.ts`, `${C}/src/flowchart/a.ts`, `${C}/src/flowchart/b.ts`], "flowchart", flow)).toEqual([`${C}/src/flowchart`]);
    expect(packageTestFolders([`${C}/src/flowchart-render.spec.ts`, `${C}/src/flow.spec.ts`], "pie")).toEqual([`${C}/src/flowchart-render.spec.ts`, `${C}/src/flow.spec.ts`]);
    expect(conformanceSpecCandidates([`${C}/src/a.ts`, `${C}/src/a.spec.ts`, `${C}/src/d/b.ts`, "packages/x/src/c.ts"])).toEqual([`${C}/src/a.spec.ts`]);
    expect(isSpecFileEntry(`${C}/src/a.spec.ts`)).toBe(true);
    expect(isSpecFileEntry(`${C}/src/a`)).toBe(false);
  });

  const result = (name: string, tests: { fullName?: string; title?: string; status: string; failureMessages?: string[] }[], extra: Record<string, unknown> = {}) => ({ name, status: tests.some((t) => t.status === "failed") ? "failed" : "passed", message: "", assertionResults: tests, ...extra });
  const report = (results: unknown[], counts: Record<string, unknown> = {}) => JSON.stringify({ numPassedTests: 1, numFailedTests: 0, numFailedTestSuites: 0, testResults: results, ...counts });

  it("reads each failed test with its file relative to the tree, its title and the first lines of its error", () => {
    const long = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n");
    const run = readPackageRun(
      report([result("/wt/pr-1/packages/a/x.spec.ts", [{ fullName: "x > y", status: "failed", failureMessages: [long] }, { title: "t", status: "failed" }, { fullName: "ok", status: "passed" }]), result("/wt/pr-1/packages/a/z.spec.ts", [], { status: "failed", message: "Cannot find module" })], { numFailedTests: 2 }),
      "",
      1,
      "/wt/pr-1/",
    );
    expect(run).toEqual({
      ran: true,
      failed: [
        { file: "packages/a/x.spec.ts", title: "x > y", error: "line 0\nline 1\nline 2\nline 3\nline 4\nline 5" },
        { file: "packages/a/x.spec.ts", title: "t", error: "" },
        { file: "packages/a/z.spec.ts", title: FILE_NOT_LOADED, error: "Cannot find module" },
      ],
    });
    // The report counts failures it does not name.
    expect(readPackageRun(report([], { numFailedTests: 1 }), "", 1, "/r")).toEqual({ ran: true, failed: [{ file: "", title: UNNAMED_FAILURE, error: "" }] });
  });

  it("passes a clean run, and says why a run did not run", () => {
    expect(readPackageRun(report([result("/r/a.spec.ts", [{ fullName: "a", status: "passed" }])]), "", 0, "/r")).toEqual({ ran: true, failed: [] });
    expect(readPackageRun(null, "", 1, "/r")).toEqual({ ran: false, sentence: "The tests wrote no report, so none ran." });
    expect(readPackageRun("[1]", "", 1, "/r")).toEqual({ ran: false, sentence: "No test ran, and the run ended with exit code 1." });
    expect(readPackageRun(report([], { numPassedTests: 0 }), "JSON report written to /r.json", 1, "/r")).toEqual({ ran: false, sentence: "The tests did not run: vitest ran no test." });
    expect(readPackageRun(report([], { numPassedTests: 0 }), "", 0, "/r")).toEqual({ ran: false, sentence: "No test ran." });
    // Tests passed, but the run ended with an error outside every test.
    expect(readPackageRun(report([]), "Error: unhandled rejection", 1, "/r")).toEqual({ ran: true, failed: [{ file: "", title: RUN_ERROR, error: "The tests passed, but the run ended with an error: Error: unhandled rejection." }] });
  });

  it("counts only the failures the pin did not have, and names at most ten", () => {
    const t = (title: string, file = "a.spec.ts") => ({ file, title, error: "Error: x" });
    expect(newFailures([t("old"), t("twice")], [t("old"), t("twice"), t("twice"), t("new")])).toEqual([t("twice"), t("new")]);
    expect(failedTestName({ file: "", title: "x" })).toBe("x");
    expect(failuresSentence("packages/a", [t("new")])).toBe("The package tests of packages/a found 1 failed test the pin did not have: a.spec.ts > new.");
    const twelve = Array.from({ length: 12 }, (_, i) => t(`n${i}`));
    expect(failuresSentence("packages/a", twelve)).toMatch(/found 12 failed tests the pin did not have: a.spec.ts > n0; .*a.spec.ts > n9; and 2 more\.$/);
    const output = failuresOutput([...twelve, { file: "b.ts", title: "q", error: "" }]);
    expect(output.split("\n\n")).toHaveLength(10);
    expect(output).toContain("a.spec.ts > n0\nError: x");
    expect(failuresOutput([{ file: "b.ts", title: "q", error: "" }])).toBe("b.ts > q");
  });
});

describe("testOutcome", () => {
  const report = (c: Record<string, unknown>): string => JSON.stringify({ numPassedTests: 0, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, numFailedTestSuites: 0, testResults: [], ...c });

  it("asks vitest for its JSON report in a file", () => {
    expect(jsonReporterArgs("/wt/a.json")).toEqual(["--reporter=json", "--outputFile=/wt/a.json"]);
  });

  const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

  it("says fail only when a test ran and failed, and pass when tests ran, none failed and the run exited 0", () => {
    expect(testOutcome(report({ numFailedTests: 1, numPassedTests: 2 }), "")).toEqual({ result: "fail" });
    expect(testOutcome(report({ numFailedTests: 1, numPassedTests: 2 }), "", 1)).toEqual({ result: "fail" });
    expect(testOutcome(report({ numPassedTests: 2 }), "")).toEqual({ result: "pass" });
    expect(testOutcome(report({ numPassedTests: 2 }), "", 0)).toEqual({ result: "pass" });
  });

  it("says pass when a test ran and none failed although the contributor's own cases were skipped", () => {
    expect(testOutcome(report({ numPassedTests: 1, numTodoTests: 1 }), "", 0)).toEqual({ result: "pass" });
    expect(testOutcome(report({ numPassedTests: 1, numPendingTests: 3 }), "", 0)).toEqual({ result: "pass" });
    // vitest 4's real report of ganttDb-like spec: a runIf(false) describe beside the proof that passed.
    expect(testOutcome(fixture("vitest-zone.json"), "", 0)).toEqual({ result: "pass" });
  });

  it("says not_run only when no test ran", () => {
    expect(testOutcome(report({ numPendingTests: 3 }), "")).toEqual({ result: "not_run", sentence: "Every test was skipped, so none ran." });
    expect(testOutcome(report({ numPendingTests: 3 }), "", 0)).toEqual({ result: "not_run", sentence: "Every test was skipped, so none ran." });
  });

  it("says error, with the first error line, when the run exited non-zero and no test failed (an unhandled error)", () => {
    const printed = "\n⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯\nError: bug still here\n ❯ unhandled.spec.ts:2:18\nVitest caught 1 unhandled error during the test run.\n";
    // The real report says success: true and no failed test; only the exit code shows the error.
    expect(JSON.parse(fixture("vitest-unhandled.json"))).toMatchObject({ success: true, numFailedTests: 0 });
    expect(testOutcome(fixture("vitest-unhandled.json"), printed, 1)).toEqual({ result: "error", sentence: "The tests passed, but the run ended with an error: Error: bug still here." });
    expect(testOutcome(fixture("vitest-unhandled.json"), "", 1)).toEqual({ result: "error", sentence: "The tests passed, but the run ended with exit code 1." });
    // No test ran and the exit code is not zero: an error, which still counts as not run.
    expect(testOutcome(report({ numPendingTests: 2 }), "Error: Vitest failed to start", 1)).toEqual({ result: "error", sentence: "The tests did not run: Error: Vitest failed to start." });
    expect(testOutcome(report({}), "", 2)).toEqual({ result: "error", sentence: "No test ran, and the run ended with exit code 2." });
    // The same report with exit code 0, or with no exit code known, is a pass.
    expect(testOutcome(fixture("vitest-unhandled.json"), printed, 0)).toEqual({ result: "pass" });
  });

  it("says error or not_run with the first error line when a file did not load", () => {
    const loadError = report({ numFailedTestSuites: 1, testResults: [{ message: "\u001b[31mError: Cannot find module './a.js'\u001b[39m\n  at x", assertionResults: [] }] });
    expect(testOutcome(loadError, "")).toEqual({ result: "not_run", sentence: "The tests did not run: Error: Cannot find module './a.js'." });
    expect(testOutcome(loadError, "", 1)).toEqual({ result: "error", sentence: "The tests did not run: Error: Cannot find module './a.js'." });
    expect(testOutcome(fixture("vitest-newmod.json"), "", 1)).toEqual({ result: "error", sentence: "The tests did not run: Cannot find module './helperAddedByThePr' imported from /tmp/verify/vt/newmod.spec.ts." });
    // A file that did not load beside one that passed is no pass either.
    expect(testOutcome(report({ numPassedTests: 2, numFailedTestSuites: 1 }), "")).toEqual({ result: "error", sentence: "A test file did not load, so the run does not count as passing." });
    expect(testOutcome(report({ numPassedTests: 2, numFailedTestSuites: 1, testResults: [{ message: "SyntaxError: x" }] }), "", 1)).toEqual({
      result: "error",
      sentence: "The tests passed, but the run ended with an error: SyntaxError: x.",
    });
    expect(testOutcome(report({}), "")).toEqual({ result: "not_run", sentence: "No test ran." });
    // A failure message on a test that did not count as run.
    const failing = report({ testResults: [{ assertionResults: [{ failureMessages: ["", "AssertionError: boom\nmore"] }, { failureMessages: ["TypeError: x"] }] }] });
    expect(testOutcome(failing, "")).toEqual({ result: "not_run", sentence: "The tests did not run: AssertionError: boom." });
  });

  it("says not_run with what the run printed when no report was written or it is not JSON", () => {
    expect(testOutcome(null, "\nstarting\nSyntaxError: Unexpected token\n")).toEqual({ result: "not_run", sentence: "The tests did not run: SyntaxError: Unexpected token." });
    expect(testOutcome("{not json", "just words")).toEqual({ result: "not_run", sentence: "The tests did not run: just words." });
    expect(testOutcome("", "")).toEqual({ result: "not_run", sentence: "The tests wrote no report, so none ran." });
    expect(testOutcome("42", "")).toEqual({ result: "not_run", sentence: "The tests wrote no report, so none ran." });
  });

  describe("a proof counts only when its own cases ran", () => {
    const folder = fileURLToPath(new URL("./fixtures/skip-block/", import.meta.url));
    const SEQ = "packages/mermaid/src/diagrams/sequence/sequenceDiagram.spec.ts";
    const STATE = "packages/mermaid/src/diagrams/state/stateDb.spec.ts";
    const vitest = fileURLToPath(new URL("../node_modules/.bin/vitest", import.meta.url));

    /** Runs the fixture specs through real vitest, as the crew runs a proof: its JSON report, what it printed and its exit code. */
    function realRun(...specs: string[]): { json: string; printed: string; code: number } {
      const out = join(mkdtempSync(join(tmpdir(), "skip-block-")), "tests.json");
      const run = spawnSync(vitest, ["run", "--config", "vitest.config.mjs", ...specs, ...jsonReporterArgs(out)], { cwd: folder, encoding: "utf8", timeout: 60_000 });
      return { json: readFileSync(out, "utf8"), printed: `${run.stdout}\n${run.stderr}`, code: run.status ?? -1 };
    }

    it("reads a proof laid inside an existing describe.skip as not run (real vitest: passed 1, failed 0, pending 2, exit 0)", () => {
      const run = realRun("sequenceDiagram.spec.ts", "stateDb.spec.ts");
      const report = JSON.parse(run.json) as Record<string, unknown>;
      expect(report).toMatchObject({ numPassedTests: 2, numFailedTests: 1, numPendingTests: 2, success: false });
      const skippedOnly = realRun("sequenceDiagram.spec.ts");
      expect(JSON.parse(skippedOnly.json)).toMatchObject({ numPassedTests: 1, numFailedTests: 0, numPendingTests: 2, success: true });
      expect(skippedOnly.code).toBe(0);
      // The run as a whole reads as a pass; the proof's own case is what decides.
      const proofCase = { file: "sequenceDiagram.spec.ts", title: "keeps the label of a message with a colon" };
      expect(testOutcome(skippedOnly.json, skippedOnly.printed, skippedOnly.code)).toEqual({ result: "pass" });
      expect(testOutcome(skippedOnly.json, skippedOnly.printed, skippedOnly.code, [proofCase])).toEqual({
        result: "not_run",
        sentence: "The proof's case 'keeps the label of a message with a colon' did not run (inside a skipped block).",
      });
      expect(caseNotRunSentence("x")).toBe("The proof's case 'x' did not run (inside a skipped block).");
      // The same title in a block that runs, in the other file, ran and failed: that file's case is the one that counts.
      const stateCase = { file: "stateDb.spec.ts", title: "keeps the label of a note with a colon" };
      expect(testOutcome(run.json, run.printed, run.code, [stateCase])).toEqual({ result: "fail" });
      expect(testOutcome(run.json, run.printed, run.code, [stateCase, proofCase]).result).toBe("not_run");
      // A case named in the wrong file is missing there.
      expect(testOutcome(run.json, run.printed, run.code, [{ file: "stateDb.spec.ts", title: proofCase.title }]).result).toBe("not_run");
    }, 60_000);

    it("matches the report's absolute paths to the tree's spec paths, and needs passed or failed", () => {
      const report = (status: string, name = `/wt/pr-1/${SEQ}`) =>
        JSON.stringify({ numPassedTests: 1, numFailedTests: 0, numFailedTestSuites: 0, testResults: [{ name, assertionResults: [{ title: "other", status: "passed" }, { title: "mine", status }] }] });
      const mine = [{ file: SEQ, title: "mine" }];
      expect(testOutcome(report("passed"), "", 0, mine)).toEqual({ result: "pass" });
      for (const status of ["skipped", "pending", "todo", "disabled"]) {
        expect(testOutcome(report(status), "", 0, mine)).toEqual({ result: "not_run", sentence: "The proof's case 'mine' did not run (inside a skipped block)." });
      }
      expect(testOutcome(report("passed", `/wt/pr-1/${STATE}`), "", 0, mine).result).toBe("not_run");
      expect(testOutcome(report("passed", SEQ), "", 0, mine).result).toBe("pass");
      expect(testOutcome(report("passed", `/wt/pr-1/x${SEQ}`), "", 0, [{ file: SEQ, title: "mine" }]).result).toBe("not_run");
      // A run that did not run at all keeps its own sentence.
      expect(testOutcome(null, "", 1, mine)).toEqual({ result: "not_run", sentence: "The tests wrote no report, so none ran." });
    });
  });
});

describe("regenerationCommand", () => {
  it("runs one pnpm script as `pnpm run <script>`", () => {
    expect(regenerationCommand("pnpm gen:config")).toEqual({ command: "pnpm", args: ["run", "gen:config"] });
    expect(regenerationCommand(" pnpm  run gen:grammar ")).toEqual({ command: "pnpm", args: ["run", "gen:grammar"] });
  });
  it("runs nothing that is not one pnpm script", () => {
    expect(regenerationCommand('pnpm -r --filter "./packages/language-service-*" run gen')).toBeNull();
    expect(regenerationCommand("npm run gen")).toBeNull();
    expect(regenerationCommand("pnpm")).toBeNull();
    expect(regenerationCommand("pnpm gen; rm -rf /")).toBeNull();
    expect(regenerationCommand("pnpm --version")).toBeNull();
  });
});

describe("changed packages", () => {
  it("names each packages/<name>/ a changed file is in, once, in the order first named", () => {
    expect(changedPackages(["packages/b/src/x.ts", "README.md", "packages/a/tsconfig.json", "./packages/b/y.ts", "packages/top.ts", "e2e/packages/c/z.ts"])).toEqual(["b", "a"]);
    expect(changedPackages(["docs/a.md"])).toEqual([]);
  });
  it("checks one package with tsc --noEmit -p", () => {
    expect(packageTscArgs("diagram-er")).toEqual(["--noEmit", "-p", "packages/diagram-er/tsconfig.json"]);
  });
});

describe("networkOff", () => {
  it("runs the command under sandbox-exec with the profile on a Mac", () => {
    expect(networkOff("darwin", "vitest", ["run", "a.spec.ts"])).toEqual({
      command: "/usr/bin/sandbox-exec",
      args: ["-p", NETWORK_OFF_PROFILE, "vitest", "run", "a.spec.ts"],
      wrapped: true,
    });
    expect(NETWORK_OFF_PROFILE).toBe("(version 1)(allow default)(deny network-outbound (remote ip))");
  });

  it("leaves the command as it is on any other system", () => {
    expect(networkOff("linux", "vitest", ["run"])).toEqual({ command: "vitest", args: ["run"], wrapped: false });
  });
});

describe("generated steps", () => {
  const out = "Generated files are stale.\nRun `pnpm gen:grammar` and then `pnpm -r --filter \"./packages/language-service-*\" run gen`.\nAgain: `pnpm  gen:grammar`\n";

  it("reads every step in backticks once, with spaces collapsed", () => {
    expect(generatedSteps(out)).toEqual(["pnpm gen:grammar", 'pnpm -r --filter "./packages/language-service-*" run gen']);
    expect(generatedSteps("All files are up to date.")).toEqual([]);
    expect(generatedSteps("an empty `` pair only")).toEqual([]);
  });

  it("keeps only the steps the pin did not name", () => {
    expect(newGeneratedSteps("`pnpm gen:grammar`", out)).toEqual(['pnpm -r --filter "./packages/language-service-*" run gen']);
    expect(newGeneratedSteps(out, out)).toEqual([]);
    expect(newGeneratedSteps("", "`a`")).toEqual(["a"]);
  });
});

describe("type errors", () => {
  it("reads error lines without their places and leaves summaries out", () => {
    const text = "\u001B[31ma.ts(3,4): error TS2322: bad\u001B[0m\nsrc/b.ts:10:5 - error TS1: worse\nFound 2 errors in 2 files\n2 errors\n\nOK line\n";
    expect(errorLines(text)).toEqual(["a.ts: error TS2322: bad", "src/b.ts - error TS1: worse"]);
  });

  it("gives the lines the port has more of than the pin", () => {
    const pin = "a.ts(1,1): error TS1: x\na.ts(2,1): error TS1: x\n";
    expect(newErrorLines(pin, "a.ts(5,1): error TS1: x\na.ts(6,1): error TS1: x\n")).toEqual([]);
    expect(newErrorLines(pin, `${pin}a.ts(9,1): error TS1: x\nc.ts(1,1): error TS9: y\n`)).toEqual(["a.ts: error TS1: x", "c.ts: error TS9: y"]);
    expect(newErrorLines("", "")).toEqual([]);
  });
});

describe("lint", () => {
  it("takes only the .ts files, once each", () => {
    expect(lintTargets(["./a.ts", "a.ts", "README.md", "b.spec.ts", "c.json", "d.tsx"])).toEqual(["a.ts", "b.spec.ts"]);
  });

  it("reads the number of errors from the summary", () => {
    expect(lintErrorCount("✖ 3 problems (2 errors, 1 warning)")).toBe(2);
    expect(lintErrorCount("✖ 1 problem (1 error, 0 warnings)")).toBe(1);
    expect(lintErrorCount("Oops")).toBeNull();
  });
});

describe("usesTimers", () => {
  it("finds fake timers, timeouts, intervals and Date.now", () => {
    expect(usesTimers("vi.useFakeTimers()")).toBe(true);
    expect(usesTimers("setTimeout(f, 1)")).toBe(true);
    expect(usesTimers("setInterval(f, 1)")).toBe(true);
    expect(usesTimers("const t = Date.now();")).toBe(true);
    expect(usesTimers("it('a', () => expect(1).toBe(1))")).toBe(false);
    expect(usesTimers("clearTimeout(x); Date.parse(y)")).toBe(false);
  });
});

describe("diagram types", () => {
  it("says one name for one type", () => {
    expect(canonicalType("flowchart-v2")).toBe("flowchart");
    expect(canonicalType("sequenceDiagram")).toBe("sequence");
    expect(canonicalType("stateDiagram-v2")).toBe("state");
    expect(canonicalType("flowchart-elk")).toBe("flowchart");
    expect(canonicalType("quadrant-chart")).toBe("quadrantchart");
    expect(DIAGRAM_TYPES.has(canonicalType("classDiagram"))).toBe(true);
  });

  it("knows the paths fixtures live under", () => {
    for (const path of ["a/captured/x.svg", "a/__snapshots__/x.snap", "a/goldens/x.png", "a/fixtures/x.json", "packages/conformance/src/pie/x.ts", "a/b.goldens.json"]) {
      expect(isFixturePath(path), path).toBe(true);
    }
    for (const path of ["packages/mermaid/src/a.ts", "packages/conformance/src/index.ts", "docs/readme.md"]) expect(isFixturePath(path), path).toBe(false);
  });

  it("reads the type a path names", () => {
    expect(typeNamedBy("packages/conformance/src/sankey/a.ts")).toBe("sankey");
    expect(typeNamedBy("packages/mermaid/src/diagrams/flowchart-v2/__snapshots__/a.snap")).toBe("flowchart");
    expect(typeNamedBy("cypress/captured/gantt/a.svg")).toBe("gantt");
    expect(typeNamedBy("e2e/goldens/pie-1.png")).toBe("pie");
    expect(typeNamedBy("e2e\\goldens\\er.png")).toBe("er");
    expect(typeNamedBy("e2e/goldens/misc.png")).toBeNull();
  });

  it("lists the fixtures that name another type, without repeats", () => {
    const files = ["packages/conformance/src/flowchart/a.ts", "packages/conformance/src/sankey/a.ts", "packages/conformance/src/sankey/a.ts", "e2e/goldens/misc.png", "src/x.ts"];
    expect(fixturesOutsideType(files, "flowchart")).toEqual(["packages/conformance/src/sankey/a.ts"]);
    expect(fixturesOutsideType(files, "flowchart-v2")).toEqual(["packages/conformance/src/sankey/a.ts"]);
    expect(fixturesOutsideType([], "flowchart")).toEqual([]);
  });

  describe("with the rows of Mermaid's file map", () => {
    const rows = parseFileMap(readFileSync(new URL("./fixtures/file-map.md", import.meta.url), "utf8"));
    const git = ["packages/conformance/src/gitgraph/layout-corpus.spec.ts", "packages/conformance/src/gitgraph/lexer-parity.spec.ts", "packages/conformance/src/gitgraph/render.spec.ts"];

    it("takes the three conformance files of pull request 7155 as inside git", () => {
      expect(fixturesOutsideType(git, "git")).toEqual(git);
      expect(fixturesOutsideType(git, "git", rows)).toEqual([]);
    });

    it("takes a package, a conformance folder and a fixture folder of the row as inside", () => {
      const own = ["packages/diagram-gitgraph/src/__snapshots__/a.snap", "packages/conformance/src/gitgraph/a.ts", "e2e/diagrams/git/basic/a.mmd"];
      expect(fixturesOutsideType(own, "git", rows)).toEqual([]);
    });

    it("takes e2e/diagrams/class-diagram as inside class and outside er", () => {
      const file = ["e2e/diagrams/class-diagram/basic/a.mmd"];
      expect(isFixturePath(file[0]!)).toBe(true);
      expect(fixturesOutsideType(file, "class", rows)).toEqual([]);
      expect(fixturesOutsideType(file, "er", rows)).toEqual(file);
    });

    it("takes the snapshots of a type's own conformance specs as inside, in the shared folder or in its own", () => {
      const shared = "packages/conformance/src/__snapshots__";
      expect(isFixturePath(`${shared}/class-layout.spec.ts.snap`)).toBe(true);
      expect(fixturesOutsideType([`${shared}/class-layout.spec.ts.snap`, `${shared}/class.spec.ts.snap`], "class", rows)).toEqual([]);
      expect(fixturesOutsideType([`${shared}/er-x.spec.ts.snap`], "class", rows)).toEqual([`${shared}/er-x.spec.ts.snap`]);
      expect(fixturesOutsideType([`${shared}/classic.spec.ts.snap`], "class", rows)).toEqual([`${shared}/classic.spec.ts.snap`]);
      expect(fixturesOutsideType([`${shared}/class-layout.spec.ts.snap`], "er", rows)).toEqual([`${shared}/class-layout.spec.ts.snap`]);
      expect(fixturesOutsideType(["packages/conformance/src/class/__snapshots__/a.snap", "packages/diagram-class/src/__snapshots__/a.snap"], "class", rows)).toEqual([]);
      expect(fixturesOutsideType([`${shared}/c4beta-a.spec.ts.snap`], "c4", rows)).toEqual([]);
    });

    it("keeps the shared snapshot check by name when the type has no row", () => {
      const shared = "packages/conformance/src/__snapshots__";
      expect(fixturesOutsideType([`${shared}/class-layout.spec.ts.snap`], "class")).toEqual([]);
      expect(fixturesOutsideType([`${shared}/er-x.spec.ts.snap`, `${shared}/classic.spec.ts.snap`], "class")).toEqual([`${shared}/er-x.spec.ts.snap`, `${shared}/classic.spec.ts.snap`]);
      expect(typeNamedBy(`${shared}/class-layout.spec.ts.snap`)).toBe("class");
      expect(typeNamedBy(`${shared}/classic.spec.ts.snap`)).toBeNull();
    });

    it("counts a fixture under another row's folders as outside", () => {
      expect(fixturesOutsideType(["packages/conformance/src/c4beta/a.ts", "e2e/diagrams/state-diagram-v2/a.mmd"], "git", rows)).toEqual(["packages/conformance/src/c4beta/a.ts", "e2e/diagrams/state-diagram-v2/a.mmd"]);
      expect(fixturesOutsideType(["packages/conformance/src/c4beta/a.ts"], "c4", rows)).toEqual([]);
    });

    it("keeps the check by name for an item whose type has no row", () => {
      const files = ["packages/conformance/src/sankey/a.ts", "packages/conformance/src/flowchart/a.ts"];
      expect(fixturesOutsideType(files, "nosuchtype", rows)).toEqual(files);
      expect(fixturesOutsideType(files, "unknown", rows)).toEqual(files);
      expect(fixturesOutsideType(["e2e/goldens/misc.png", "src/x.ts"], "git", rows)).toEqual([]);
    });

    it("lets a fixture that names a type with no row of its own pass only when it names the item's", () => {
      expect(fixturesOutsideType(["a/goldens/pie-1.png"], "git", rows)).toEqual(["a/goldens/pie-1.png"]);
      expect(fixturesOutsideType(["a/goldens/gitgraph-1.png"], "git", rows)).toEqual([]);
    });
  });

  it("counts every fixture that names a type when the item's own type is unknown", () => {
    expect(fixturesOutsideType(["packages/conformance/src/flowchart/a.ts"], "unknown")).toEqual(["packages/conformance/src/flowchart/a.ts"]);
  });
});
