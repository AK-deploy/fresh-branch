import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import { FILE_MAP_PATH } from "../src/fileMap.js";
import { contextFor, dayLabel, endTime, istParts, judgeCommand, keptEndSentence, latestInfo, postReport, prepareDrillTarget, readPlugCounts, reportCommand, resolveInfo, runCli, verifyCommand, withNightEnd, workerCommand, writeReport, writeStripPng } from "../src/commands.js";
import { CHROME_PATH, pngCommand } from "../src/stripPng.js";
import { pathToFileURL } from "node:url";
import type { ExecResult } from "../src/realDeps.js";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import { unreadSentence } from "../src/commands.js";
import { LONG, grows } from "./fast.js";

describe("unreadSentence", () => {
  it("ends the reason with one full stop as before, and is quick on a long run of spaces", () => {
    expect(unreadSentence("2026-12-21", "the token is missing. \n")).toBe(`The ticks on the ${dayLabel("2026-12-21")} report could not be read: the token is missing. They count next night.`);
    const value = grows((n) => unreadSentence("2026-12-21", `a${" .".repeat(n)}x`));
    expect(value).toContain(`a${" .".repeat(LONG)}x. They count next night.`);
  });
});
import { fileJournal } from "../src/journal.js";
import { recordKills } from "../src/kills.js";
import { readLedger, toIstIso } from "../src/ledger.js";
import { readWitnesses } from "../src/timer.js";
import type { RunContext } from "../src/report.js";
import { renderIssue, summarise } from "../src/report.js";
import { ledgerWithLog, readJson, runPaths, writeJson } from "../src/runFolder.js";
import type { RunInfo, SavedQueue } from "../src/runFolder.js";
import type { ReadBack } from "../src/queue.js";
import { readConsumed, markConsumed, markUnread, readUnread } from "../src/consumed.js";
import { lastReportPath, readLastReport, writeLastReport } from "../src/lastReport.js";
import { parseTicks } from "../src/readback.js";
import { lintOutgoing } from "../src/textLint.js";
import type { LastReport } from "../src/lastReport.js";
import { fail, fakeIo, ok } from "./fakeIo.js";

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const DATE = "2026-12-21";
const INFO: RunInfo = { date: DATE, copy: "fresh-branch/copy", upstream: "mermaid-js/mermaid", project: "fresh-branch_copy", issue: 1, pin: "08e038d" };
/** The committer date of the pin commit, as `git show -s --format=%cI` writes it. */
const PIN_DATE = "2026-01-30T09:15:00+01:00";
const ENV = { FRESH_BRANCH_COPY: "fresh-branch/copy", FRESH_BRANCH_ISSUE: "1", FRESH_BRANCH_PIN: "08e038d", FRESH_BRANCH_WORKTREES: "/wt" };

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fresh-branch-cmd-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function seedSampleNight(withInfo = true): ReturnType<typeof runPaths> {
  const paths = runPaths(root, DATE);
  mkdirSync(paths.dir, { recursive: true });
  copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
  copyFileSync(fixture("sample-night.context.json"), paths.context);
  if (withInfo) writeJson(paths.info, INFO);
  return paths;
}

function completed(text: string): string {
  return [
    JSON.stringify({ type: "stream_header", ts_unix_ms: 1, data: { session_id: "ses_1" } }),
    JSON.stringify({ type: "text_delta", ts_unix_ms: 2, data: { text } }),
    JSON.stringify({ type: "run_outcome", ts_unix_ms: 3, data: { outcome: { status: "completed" } } }),
  ].join("\n");
}

describe("the clock and calendar helpers", () => {
  it("labels a day, shifted by some days", () => {
    expect(dayLabel("2026-12-21")).toBe("21 Dec");
    expect(dayLabel("2026-12-21", 1)).toBe("22 Dec");
    expect(dayLabel("2026-12-31", 1)).toBe("1 Jan");
    expect(dayLabel("2026-12-21", -1)).toBe("20 Dec");
  });

  it("finds the next moment that reads the end time on the IST clock", () => {
    const now = new Date("2026-12-21T19:00:00+05:30");
    expect(endTime(DATE, "02:00", now).toISOString()).toBe(new Date("2026-12-22T02:00:00+05:30").toISOString());
    expect(endTime(DATE, "23:30", now).toISOString()).toBe(new Date("2026-12-21T23:30:00+05:30").toISOString());
  });

  it("writes an instant as an IST date and clock time", () => {
    expect(istParts(new Date("2026-12-21T20:00:00Z"))).toEqual({ date: "2026-12-22", hm: "01:30" });
  });
});

describe("resolveInfo", () => {
  const paths = () => runPaths(root, DATE);

  it("takes flags first, then the environment, then what the night saved", () => {
    const io = fakeIo(root, { env: { FRESH_BRANCH_COPY: "env/copy", FRESH_BRANCH_ISSUE: "5", FRESH_BRANCH_PIN: "aaaaaaa" } });
    expect(resolveInfo(io, paths(), DATE, { copy: "flag/copy" })).toMatchObject({ copy: "flag/copy", issue: 5, pin: "aaaaaaa", upstream: "mermaid-js/mermaid", project: "flag_copy" });
    mkdirSync(paths().dir, { recursive: true });
    writeJson(paths().info, { ...INFO, upstream: "saved/up", project: "saved_key" });
    expect(resolveInfo(fakeIo(root), paths(), DATE, {})).toMatchObject({ copy: "fresh-branch/copy", upstream: "saved/up", project: "saved_key" });
  });

  it("says plainly what is missing", () => {
    expect(() => resolveInfo(fakeIo(root), paths(), DATE, {})).toThrow("The copy is not named");
    expect(() => resolveInfo(fakeIo(root), paths(), DATE, { copy: "a/b" })).toThrow("decision issue is not named");
    expect(() => resolveInfo(fakeIo(root), paths(), DATE, { copy: "a/b", issue: 1 })).toThrow("pin is not named");
    expect(() => resolveInfo(fakeIo(root), paths(), DATE, { copy: "a/b", issue: 1, pin: "xyz" })).toThrow("pin is not named");
  });
});

describe("contextFor", () => {
  it("raises the cap only when the owner ticked it, and lists the queue's items", () => {
    const queue: SavedQueue = { items: [{ id: "pr:1@abc1234", pr: 1, title: "T", createdAt: "2025-05-06T00:00:00Z", diagramType: "gantt" }], refused: [], total: 9 };
    const plain = contextFor(DATE, queue, null);
    expect(plain).toMatchObject({ runId: DATE, queueTotal: 9, mergeCap: 5, mergeCapNext: 8, nextDate: "22 Dec", prevDate: "20 Dec" });
    // Each item carries its id, so the report knows the head tonight's queue holds.
    expect(plain.items).toEqual([{ pr: 1, id: "pr:1@abc1234", title: "T", diagramType: "gantt", openedDate: "2025-05-06" }]);
    const back: ReadBack = {
      tickedRead: 1,
      ticksOffered: 1,
      tickTime: "08:00",
      merges: [],
      ticks: { prs: [], oneRunBox: false },
      raiseCap: true,
      cap: 8,
      ownMergesTime: null,
      retries: [],
      portAnyway: [],
      record: { runId: "2026-12-19", runDate: "2026-12-19", owner: "o", offered: [], ticked: [], ignored: [], actions: [] },
    };
    const raised = contextFor(DATE, queue, back);
    expect(raised).toMatchObject({ mergeCap: 8, mergeCapNext: 11, prevDate: "19 Dec" });
    // The cap is the figure the box offered for this run alone; the next run starts from the base cap again.
    expect(contextFor(DATE, queue, { ...back, cap: 11 }).mergeCap).toBe(11);
    expect(contextFor(DATE, queue, { ...back, raiseCap: false, cap: 5 }).mergeCap).toBe(5);
    expect(contextFor(DATE, null, null).queueTotal).toBe(0);
  });
});

describe("report", () => {
  it("writes the issue text and the strip from the ledger, with no network", async () => {
    const paths = seedSampleNight();
    const io = fakeIo(root);
    expect(await reportCommand({ name: "report", date: DATE }, io)).toBe(0);
    expect(readFileSync(paths.report, "utf8").startsWith("# Report, 21 Dec: ")).toBe(true);
    expect(readFileSync(paths.strip, "utf8").startsWith("<svg")).toBe(true);
    expect(io.outs[0]).toContain("ledger lines");
    // The only program that ran is Chrome, on the strip, at the strip's own width and height and with a minute to finish.
    const svg = readFileSync(paths.strip, "utf8");
    const size = /<svg[^>]* width="(\d+)" height="(\d+)"/.exec(svg)!;
    expect(io.execCalls).toEqual([{ file: CHROME_PATH, args: pngCommand(paths.strip, paths.stripPng, Number(size[1]), Number(size[2])).slice(1), cwd: paths.dir }]);
    expect(io.execCalls[0]!.args).toContain(`--window-size=${size[1]},${size[2]}`);
    expect(io.execCalls[0]!.args.at(-1)).toBe(pathToFileURL(paths.strip).href);
  });

  describe("the picture of the strip", () => {
    /** Chrome as a fake: it writes the file named by --screenshot, or answers as scripted. */
    const chrome = (answer?: ExecResult): ((file: string, args: string[]) => ExecResult) => (file, args) => {
      if (file !== CHROME_PATH) return ok();
      if (answer) return answer;
      writeFileSync(args.find((a) => a.startsWith("--screenshot="))!.slice("--screenshot=".length), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      return ok();
    };
    const linkOf = (paths: ReturnType<typeof runPaths>): string => /!\[[^\]]*\]\((strip\.(?:png|svg))\)/.exec(readFileSync(paths.report, "utf8"))?.[1] ?? "none";

    it("writes strip.png with a 60-second limit, and the report in the run folder links it", async () => {
      const paths = seedSampleNight();
      const io = fakeIo(root, { exec: chrome() });
      expect(await reportCommand({ name: "report", date: DATE }, io)).toBe(0);
      expect(existsSync(paths.stripPng)).toBe(true);
      expect(linkOf(paths)).toBe("strip.png");
      expect(io.outs[0]).toContain(paths.stripPng);
      expect(io.errs).toEqual([]);
    });

    it("gives the program 60 seconds", async () => {
      seedSampleNight();
      let limit: number | undefined;
      const io = fakeIo(root, { exec: chrome() });
      const inner = io.exec;
      io.exec = (file, args, opts) => {
        limit = opts?.timeoutMs;
        return inner(file, args, opts);
      };
      await reportCommand({ name: "report", date: DATE }, io);
      expect(limit).toBe(60_000);
    });

    it.each([
      ["Chrome is missing", fail(127, ""), `Chrome is not installed at ${CHROME_PATH}.`],
      ["Chrome fails", fail(1, "[0101/000000.1:ERROR:gpu] no display\nmore"), "Chrome stopped with code 1: [0101/000000.1:ERROR:gpu] no display."],
      ["Chrome takes too long", { code: 143, stdout: "", stderr: "", timedOut: true }, "Chrome did not finish within 60 seconds."],
      ["Chrome writes no file", ok(), "Chrome finished but wrote no file."],
    ])("says why in one sentence in run.log and on stderr, and links strip.svg, when %s", async (_name, answer, why) => {
      const paths = seedSampleNight();
      const io = fakeIo(root, { exec: chrome(answer) });
      expect(await reportCommand({ name: "report", date: DATE }, io)).toBe(0);
      const sentence = `The picture of the strip was not made, so the report has none: ${why}`;
      expect(io.errs).toEqual([sentence]);
      expect(readFileSync(paths.log, "utf8")).toBe(`${sentence}\n`);
      expect(existsSync(paths.stripPng)).toBe(false);
      expect(linkOf(paths)).toBe("strip.svg");
      expect(io.outs[0]).not.toContain("strip.png");
    });

    it("removes a picture left by an earlier try, so the report never links one that is not this night's", async () => {
      const paths = seedSampleNight();
      writeFileSync(paths.stripPng, "old");
      await reportCommand({ name: "report", date: DATE }, fakeIo(root, { exec: chrome(fail(127, "")) }));
      expect(existsSync(paths.stripPng)).toBe(false);
      expect(linkOf(paths)).toBe("strip.svg");
    });

    it("says the strip could not be sized, and does not start Chrome, when the SVG names no size", async () => {
      const paths = seedSampleNight();
      const io = fakeIo(root);
      writeFileSync(paths.strip, "<svg>");
      expect(await writeStripPng(io, paths)).toBe(false);
      expect(io.errs).toEqual(["The picture of the strip was not made, so the report has none: the strip names no width and height, and no viewBox."]);
      rmSync(paths.strip);
      expect(await writeStripPng(io, paths)).toBe(false);
      expect(io.errs[1]).toContain("the strip could not be read");
      expect(io.execCalls).toEqual([]);
    });
  });

  it("builds the context from the saved queue when there is no context file", () => {
    const paths = seedSampleNight();
    rmSync(paths.context);
    expect(writeReport(paths, DATE).lines).toBeGreaterThan(100);
  });

  it("says in the report that the plug was not pulled when the timer's witness file says it could not be", async () => {
    const paths = seedSampleNight();
    writeFileSync(paths.witness, `${JSON.stringify({ killed_at: "2026-12-21T22:17:58+05:30", pid: 9, step: "push", killed: false, reason: "the process 9 is not this program's worker" })}\n`, "utf8");
    writeReport(paths, DATE);
    expect(readFileSync(paths.report, "utf8")).toContain("The plug was not pulled: the process 9 is not this program's worker.");
    // A witness of a kill that was made says nothing of the kind.
    writeFileSync(paths.witness, `${JSON.stringify({ killed_at: "2026-12-21T22:17:58+05:30", pid: 9, step: "push", killed: true })}\n`, "utf8");
    writeReport(paths, DATE);
    expect(readFileSync(paths.report, "utf8")).not.toContain("The plug was not pulled");
  });

  it("says there is nothing to report without a ledger, and exits 2 through the program", async () => {
    const io = fakeIo(root);
    expect(await runCli(["report", "--date", DATE], io)).toBe(2);
    expect(io.errs[0]).toContain("nothing to report");
    expect(io.errs).toContain(USAGE);
  });
});

describe("judge-replay", () => {
  const context = JSON.parse(readFileSync(fixture("sample-night.context.json"), "utf8")) as RunContext;
  const ported = summarise(readLedger(readFileSync(fixture("sample-night.ledger.jsonl"), "utf8")), context).items.filter((i) => i.copyPr !== undefined);
  const truthful = async (url: string): Promise<unknown> =>
    url.includes("api/project_pull_requests/list")
      ? { pullRequests: ported.filter((i) => i.gateStatus !== "none").map((i) => ({ key: String(i.copyPr), status: { qualityGateStatus: i.gateStatus === "passed" ? "OK" : "ERROR" } })) }
      : ported.map((i) => ({ number: i.copyPr, merged_at: i.state === "merged" ? "2026-12-21T20:00:00Z" : null, head: { ref: `port/${i.pr}`, sha: "a".repeat(40) } }));

  it("prints aligned columns and zero mismatches when public reads agree, and exits 0", async () => {
    seedSampleNight();
    const io = fakeIo(root, { getJson: truthful });
    expect(await judgeCommand({ name: "judge-replay", dir: "runs/2026-12-21" }, io)).toBe(0);
    expect(io.outs.join("\n")).toContain("check");
    expect(io.outs.at(-1)!.trimEnd().endsWith("Mismatches: 0")).toBe(true);
    expect(io.execCalls).toEqual([]);
  });

  it("exits 1 and counts the mismatches when GitHub disagrees", async () => {
    seedSampleNight();
    const io = fakeIo(root, { getJson: async (url) => (url.includes("sonarcloud") ? { pullRequests: [] } : []) });
    expect(await judgeCommand({ name: "judge-replay", dir: "runs/2026-12-21" }, io)).toBe(1);
    expect(io.outs.join("\n")).toMatch(/Mismatches: [1-9]/);
  });

  it("takes the copy and project from the flags when the folder has no run.json", async () => {
    seedSampleNight(false);
    const urls: string[] = [];
    const io = fakeIo(root, { getJson: async (url) => (urls.push(url), truthful(url)) });
    await judgeCommand({ name: "judge-replay", dir: join(root, "runs", DATE), copy: "x/y", project: "key" }, io);
    expect(urls.some((u) => u.includes("repos/x/y/pulls"))).toBe(true);
    expect(urls.some((u) => u.includes("project=key"))).toBe(true);
  });

  it("asks for the copy when nothing names it, and for a ledger when the folder has none", async () => {
    seedSampleNight(false);
    await expect(judgeCommand({ name: "judge-replay", dir: `runs/${DATE}` }, fakeIo(root))).rejects.toThrow("copy is not named");
    await expect(judgeCommand({ name: "judge-replay", dir: "runs/2000-01-01" }, fakeIo(root))).rejects.toThrow("holds no ledger");
  });
});

describe("verify", () => {
  const SPEC = "packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts";

  function setup(testCodes: { pin: number; port: number }, changed = `${SPEC}\nREADME.md\n`) {
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    writeJson(paths.info, INFO);
    return fakeIo(root, {
      env: { FRESH_BRANCH_WORKDIR: "/work" },
      exec: (file, args, cwd) => {
        if (file === "git" && args[0] === "diff") return ok(changed);
        if (file === "git" && args[0] === "rev-parse") return ok("c0ffee1234567\n");
        if (file === "git" && args[0] === "show") return ok('it("a", () => {});\n');
        if (file === "./node_modules/.bin/vitest") return cwd?.endsWith("/pin") ? fail(testCodes.pin) : cwd?.endsWith("/port") ? (testCodes.port === 0 ? ok() : fail(testCodes.port)) : ok();
        return ok();
      },
    });
  }

  it("runs the port's spec on the pin and on the port branch, and prints both results", async () => {
    const io = setup({ pin: 1, port: 0 });
    expect(await verifyCommand({ name: "verify", pr: 7311 }, io)).toBe(0);
    expect(io.outs.join("\n")).toContain("On the pin 08e038d: the test fails (exit code 1).");
    expect(io.outs.join("\n")).toContain("On port/7311 at c0ffee1: the test passes (exit code 0).");
    expect(io.outs.join("\n")).toContain("as recorded");
    const tests = io.execCalls.filter((c) => c.file === "./node_modules/.bin/vitest");
    expect(tests.map((t) => t.args)).toEqual([["run", SPEC], ["run", SPEC]]);
    expect(io.execCalls.filter((c) => c.args[1] === "remove")).toHaveLength(2);
  });

  it("exits 1 when the test passes on the pin or fails on the port", async () => {
    const passesOnPin = setup({ pin: 0, port: 0 });
    // the fake treats code 0 on the pin as a pass
    passesOnPin.exec = async (file, args, opts) => (file === "./node_modules/.bin/vitest" ? ok() : file === "git" && args[0] === "diff" ? ok(`${SPEC}\n`) : file === "git" && args[0] === "rev-parse" ? ok("abc\n") : ok(opts ? "x" : ""));
    expect(await verifyCommand({ name: "verify", pr: 7311 }, passesOnPin)).toBe(1);
    expect(passesOnPin.outs.join("\n")).toContain("does not fail on the pin and pass on the port");
    const failsOnPort = setup({ pin: 1, port: 1 });
    expect(await verifyCommand({ name: "verify", pr: 7311 }, failsOnPort)).toBe(1);
  });

  it("says a test could not run when the runner is missing", async () => {
    const io = setup({ pin: 127, port: 127 });
    expect(await verifyCommand({ name: "verify", pr: 7311 }, io)).toBe(1);
    expect(io.outs.join("\n")).toContain("could not run");
  });

  it("says there is no test when the branch changes no spec file", async () => {
    const io = setup({ pin: 1, port: 0 }, "README.md\n");
    expect(await verifyCommand({ name: "verify", pr: 7311 }, io)).toBe(1);
    expect(io.errs[0]).toContain("changes no spec file");
  });

  it("needs a night to have run, and reports a git failure in plain words", async () => {
    await expect(verifyCommand({ name: "verify", pr: 1 }, fakeIo(root))).rejects.toThrow("No run folder holds a run.json");
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    writeJson(paths.info, INFO);
    const io = fakeIo(root, { exec: () => fail(128, "fatal: bad revision") });
    await expect(verifyCommand({ name: "verify", pr: 1 }, io)).rejects.toThrow("git diff --name-only failed: fatal: bad revision");
  });

  it("finds the newest run folder that has settings", () => {
    expect(latestInfo(root)).toBeNull();
    for (const d of ["2026-12-19", "2026-12-20"]) {
      const p = runPaths(root, d);
      mkdirSync(p.dir, { recursive: true });
      writeJson(p.info, { ...INFO, date: d });
    }
    mkdirSync(runPaths(root, "2026-12-22").dir, { recursive: true });
    expect(latestInfo(root)?.date).toBe("2026-12-20");
  });
});

describe("the worker", () => {
  const graphql = JSON.stringify({ data: { repository: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } });
  // The decision issue, its edit history and its repository, as GitHub answered when they were recorded.
  const issue = readFileSync(fixture("github-report-issue.json"), "utf8");
  const edits = readFileSync(fixture("github-issue-edits.json"), "utf8");
  const repo = readFileSync(fixture("github-repo.json"), "utf8");
  const quiet = (file: string, args: string[]) => {
    if (file === "gh" && args[0] === "api") {
      if (args[1] !== "graphql") return ok(repo);
      return ok(args.some((a) => a.includes("userContentEdits")) ? edits : graphql);
    }
    if (file === "gh" && args[0] === "issue") return ok(issue);
    if (file === "gh" && args[0] === "pr") return ok("[]");
    if (file === "git" && args[0] === "show") return ok(`${PIN_DATE}\n`);
    return ok();
  };
  const cmd = { name: "worker" as const, date: DATE, end: "02:00" };
  const HEAD = "h".repeat(40);
  /** What the report of 20 Dec offered, saved as the program saves it when it posts a report. */
  const offered = (runId = "2026-12-20"): LastReport => ({
    runId,
    runDate: runId,
    mergeCap: 5,
    mergeCapNext: 8,
    offered: ["merge:6970", "merge:7311", "merge:7500", "own-merges", "cap"].map((id) => {
      const [kind, pr] = id.split(":") as [LastReport["offered"][number]["kind"], string | undefined];
      return { marker: `${runId}:${id}`, kind, pr: pr ? Number(pr) : null, headSha: kind === "merge" ? HEAD : null };
    }),
  });
  // The base copy clone (the default <root>/copy) holds its test runner once `pnpm install` has run.
  beforeEach(() => {
    mkdirSync(join(root, "copy", "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(root, "copy", "node_modules", ".bin", "vitest"), "");
    // Mermaid's file map, which the night reads from the copy before any item is touched.
    mkdirSync(join(root, "copy", ".agents", "skills", "migrate-pr-v13", "references"), { recursive: true });
    writeFileSync(join(root, "copy", FILE_MAP_PATH), readFileSync(fixture("file-map.md"), "utf8"));
    writeLastReport(root, offered());
  });

  it("logs how many rows of the file map were read", async () => {
    expect(await workerCommand(cmd, fakeIo(root, { env: ENV, exec: quiet }))).toBe(0);
    expect(readFileSync(runPaths(root, DATE).log, "utf8")).toMatch(/The file map was read: \d+ diagram types\./);
  });

  it("stops the night at start-up with a sentence that names the file map when it is missing or has no table", async () => {
    const file = join(root, "copy", FILE_MAP_PATH);
    rmSync(file);
    const missing = fakeIo(root, { env: ENV, exec: quiet });
    expect(await workerCommand(cmd, missing)).toBe(1);
    expect(missing.errs.join("\n")).toContain(`The file map ${file} was not found in the copy, so the night cannot run.`);
    expect(existsSync(runPaths(root, DATE).queue)).toBe(false);
    writeFileSync(file, "# Nothing here\n");
    const empty = fakeIo(root, { env: ENV, exec: quiet });
    expect(await workerCommand(cmd, empty)).toBe(1);
    expect(empty.errs.join("\n")).toContain(`The file map ${file} has no row of the diagram type table, so the night cannot run.`);
  });

  it("installs the base copy's dependencies at start-up and stops the night when its test runner is missing", async () => {
    rmSync(join(root, "copy"), { recursive: true, force: true });
    const io = fakeIo(root, { env: ENV, exec: quiet });
    expect(await workerCommand(cmd, io)).toBe(1);
    const install = io.execCalls.find((c) => c.file === "pnpm")!;
    expect(install).toMatchObject({ args: ["install", "--frozen-lockfile"], cwd: join(root, "copy") });
    expect(io.errs.join("\n")).toContain("The test runner ./node_modules/.bin/vitest was not found in the base copy, so the night cannot run.");
    // Nothing of the night ran: no queue was read and no ledger line was written by the worker loop.
    expect(existsSync(runPaths(root, DATE).queue)).toBe(false);
    expect(io.execCalls.some((c) => c.file === "tirion")).toBe(false);
  });

  it("cleans the idle code indexes of every workspace once at the start of the night, after the base copy is ready", async () => {
    const io = fakeIo(root, { env: ENV, exec: quiet });
    expect(await workerCommand(cmd, io)).toBe(0);
    const cleans = io.execCalls.filter((c) => c.file === "tirion" && c.args[0] === "storage");
    expect(cleans).toHaveLength(1);
    expect(cleans[0]).toMatchObject({ args: ["storage", "clean", "--class", "derived", "--all-workspaces", "--yes"], cwd: join(root, "copy") });
    expect(io.execCalls.indexOf(cleans[0]!)).toBeGreaterThan(io.execCalls.findIndex((c) => c.file === "gh"));
  });

  it("writes a failed night-start clean to the log and still runs the night", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "tirion" && args[0] === "storage" ? fail(2, "No such workspace.") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(readFileSync(runPaths(root, DATE).log, "utf8")).toContain("Tirion's idle code indexes could not be cleared: the clean command failed with exit code 2. No such workspace.");
  });

  it("reads the queue and the ticks, writes the first lines and ends the night with a run.end line", async () => {
    const io = fakeIo(root, { env: ENV, exec: quiet });
    expect(await workerCommand(cmd, io)).toBe(0);
    const paths = runPaths(root, DATE);
    const lines = readLedger(readFileSync(paths.ledger, "utf8"));
    expect(lines.map((l) => l.kind)).toEqual(expect.arrayContaining(["readback", "run.end"]));
    expect(lines.find((l) => l.kind === "readback")!.sentence).toBe("Read back: 3 of 5 ticked on the 20 Dec report at 08:12.");
    expect(lines.find((l) => l.kind === "readback")!.data).toMatchObject({ ticked_read: 3, ticks_offered: 5, ignored: 3 });
    expect(readFileSync(paths.log, "utf8")).toContain("Read back: 3 of 5 ticked");
    const ignored = lines.filter((l) => l.kind === "readback.ignored");
    expect(ignored.map((l) => l.data.marker)).toEqual(["2026-12-20:merge:7311", "2026-12-19:merge:6970", "2026-12-20:port-anyway:9999"]);
    expect(ignored[0]).toMatchObject({ loud: false, sentence: "Ignored the tick on box 2026-12-20:merge:7311. helper-bob ticked it, and only fresh-branch counts." });
    expect(readFileSync(paths.log, "utf8")).toContain("Ignored the tick on box 2026-12-19:merge:6970.");
    expect(readJson<SavedQueue>(paths.queue)).toMatchObject({ items: [], total: 0 });
    // The ticks are for this run only: the cap is the figure the box offered, and the one-run box is not saved anywhere.
    expect(readJson<RunContext>(paths.context)).toMatchObject({ runId: DATE, notReached: [], mergeCap: 8, mergeCapNext: 11, prevDate: "20 Dec" });
    const record = readJson<{ owner: string; offered: unknown[]; ticked: { marker: string; login: string; time: string }[]; ignored: unknown[]; actions: { action: string; taken: boolean }[] }>(paths.readback)!;
    expect(record).toMatchObject({ owner: "fresh-branch" });
    expect(record.offered).toHaveLength(5);
    expect(record.ticked).toEqual([
      { marker: "2026-12-20:merge:6970", login: "fresh-branch", time: "2026-12-20T02:42:00Z" },
      { marker: "2026-12-20:own-merges", login: "fresh-branch", time: "2026-12-20T01:55:00Z" },
      { marker: "2026-12-20:cap", login: "fresh-branch", time: "2026-12-20T02:42:00Z" },
    ]);
    expect(record.ignored).toHaveLength(3);
    // No copy pull request is open, so the ticked merge is not taken.
    expect(record.actions.map((a) => [a.action, a.taken])).toEqual([["merge", false], ["own-merges", true], ["cap", true]]);
    expect(readJson<RunInfo>(paths.info)).toMatchObject({ copy: "fresh-branch/copy", pin: "08e038d" });
    expect(io.errs.join("\n")).toContain("SONAR_TOKEN is not set");
  });

  it("uses a report's ticks once: a later night finds them used even when no new report was posted", async () => {
    expect(readConsumed(root)).toEqual([]);
    expect(await workerCommand(cmd, fakeIo(root, { env: ENV, exec: quiet }))).toBe(0);
    expect(readConsumed(root)).toEqual(["2026-12-20"]);
    // last-report.json still names the 20 Dec report, as it does when posting the next one failed.
    expect(readLastReport(root)!.runId).toBe("2026-12-20");
    const next = { ...cmd, date: "2026-12-22" };
    expect(await workerCommand(next, fakeIo(root, { env: ENV, exec: quiet }))).toBe(0);
    const record = readJson<{ ticked: unknown[]; ignored: { marker: string; reason: string }[]; actions: unknown[] }>(runPaths(root, "2026-12-22").readback)!;
    expect(record.ticked).toEqual([]);
    expect(record.actions).toEqual([]);
    expect(record.ignored.find((t) => t.marker === "2026-12-20:cap")!.reason).toContain("already used the ticks");
    expect(readJson<RunContext>(runPaths(root, "2026-12-22").context)).toMatchObject({ mergeCap: 5, mergeCapNext: 8 });
  });

  it("does not use a report's ticks up when the decision issue could not be read", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "issue" ? fail(1, "HTTP 502") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(io.errs.join("\n")).toContain("The decision issue could not be read");
    expect(readConsumed(root)).toEqual([]);
  });

  describe("the queue cutoff and the merge state", () => {
    const node = (number: number, createdAt: string) => ({
      number,
      title: `Fix ${number}`,
      state: "OPEN",
      isDraft: false,
      createdAt,
      headRefOid: "b".repeat(40),
      mergeable: "UNKNOWN",
      additions: 5,
      deletions: 1,
      authorAssociation: "NONE",
      author: { __typename: "User", login: "alice" },
      files: { nodes: [{ path: "packages/mermaid/src/diagrams/flowchart/flowDb.spec.ts" }], pageInfo: { hasNextPage: false, endCursor: null } },
      closingIssuesReferences: { nodes: [{ number: 1, state: "OPEN", labels: { nodes: [{ name: "Ready for agent" }] } }] },
    });
    // One pull request opened before the pin was committed (30 Jan) and one after. GitHub never settles either.
    const pulls = [node(7311, "2026-01-10T00:00:00Z"), node(7312, "2026-02-05T00:00:00Z")];
    const withPulls = (file: string, args: string[]) => {
      if (file === "gh" && args[0] === "api" && args[1] === "graphql") {
        const query = args.find((a) => a.startsWith("query=")) ?? "";
        if (query.includes("pullRequests(states")) return ok(JSON.stringify({ data: { repository: { pullRequests: { nodes: pulls, pageInfo: { hasNextPage: false, endCursor: null } } } } }));
        if (query.includes("pullRequest(number")) return ok(JSON.stringify({ data: { repository: { pullRequest: pulls.find((p) => args.includes(`number=${p.number}`)) } } }));
      }
      return quiet(file, args);
    };

    it("cuts the queue at the day the pin was committed, read in the copy clone, and keeps an unknown merge state in it, marked", async () => {
      const io = fakeIo(root, { env: ENV, exec: withPulls });
      expect(await workerCommand(cmd, io)).toBe(0);
      const show = io.execCalls.filter((c) => c.file === "git" && c.args[0] === "show");
      expect(show).toEqual([{ file: "git", args: ["show", "-s", "--format=%cI", "08e038d"], cwd: join(root, "copy") }]);
      const paths = runPaths(root, DATE);
      const saved = readJson<SavedQueue>(paths.queue)!;
      // The run date is 21 Dec, so a cutoff on the run date would also have taken the pull request opened on 5 Feb.
      expect(saved.items.map((i) => i.pr)).toEqual([7311]);
      expect(saved.items[0]).toMatchObject({ id: "pr:7311@bbbbbbb", mergeableUnknown: true });
      // Asked again twice after the first answer, and asked about the one that is in the queue only.
      const asked = io.execCalls.filter((c) => c.args.some((a) => a.startsWith("query=") && a.includes("pullRequest(number")));
      expect(asked.map((c) => c.args.find((a) => a.startsWith("number=")))).toEqual(["number=7311", "number=7311"]);
      expect(readFileSync(paths.log, "utf8")).toContain('7311: GitHub still did not say whether it conflicts, so it stays in the queue marked "mergeable unknown".');
    });

    it("takes the cutoff from FRESH_BRANCH_PIN_DATE when it is set, and then does not ask git", async () => {
      const io = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_PIN_DATE: "2026-03-01T00:00:00Z" }, exec: withPulls });
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(io.execCalls.some((c) => c.file === "git" && c.args[0] === "show")).toBe(false);
      expect(readJson<SavedQueue>(runPaths(root, DATE).queue)!.items.map((i) => i.pr)).toEqual([7311, 7312]);
    });

    it("stops with exit code 1, and does not use the run date, when the pin's date cannot be read", async () => {
      const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "git" && args[0] === "show" ? fail(128, "fatal: bad object 08e038d") : withPulls(file, args)) });
      expect(await workerCommand(cmd, io)).toBe(1);
      expect(io.errs.join("\n")).toContain("The worker stopped: The commit date of the pin 08e038d could not be read from the copy");
      expect(existsSync(runPaths(root, DATE).queue)).toBe(false);
      expect(io.execCalls.some((c) => c.args[0] === "api" && c.args[1] === "graphql")).toBe(false);
    });
  });

  it("reads and writes the repository a drill names by its URL, and the copy's origin otherwise", async () => {
    const url = "https://github.com/me/empty.git";
    const named = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_REMOTE: url }, exec: quiet });
    expect(await workerCommand(cmd, named)).toBe(0);
    expect(named.execCalls.find((c) => c.file === "git" && c.args[0] === "ls-remote")!.args).toEqual(["ls-remote", url, "HEAD"]);
    expect(named.execCalls.some((c) => c.args.includes("origin"))).toBe(false);
    const plain = fakeIo(root, { env: ENV, exec: quiet });
    await workerCommand(cmd, plain);
    expect(plain.execCalls.find((c) => c.file === "git" && c.args[0] === "ls-remote")!.args).toEqual(["ls-remote", "origin", "HEAD"]);
  });

  it("does not say the token is missing when it is there, and does not write the first lines twice", async () => {
    const io = fakeIo(root, { env: { ...ENV, SONAR_TOKEN: "x" }, exec: quiet });
    await workerCommand(cmd, io);
    await workerCommand(cmd, io);
    expect(io.errs.join("\n")).not.toContain("SONAR_TOKEN");
    const lines = readLedger(readFileSync(runPaths(root, DATE).ledger, "utf8"));
    expect(lines.filter((l) => l.kind === "readback")).toHaveLength(1);
  });

  it("works out the night's end once, saves it with the queue and keeps it when a restart comes after it", async () => {
    const paths = runPaths(root, DATE);
    expect(await workerCommand(cmd, fakeIo(root, { env: ENV, exec: quiet }))).toBe(0);
    const end = new Date("2026-12-22T02:00:00+05:30").toISOString();
    expect(readJson<SavedQueue>(paths.queue)!.endAt).toBe(end);
    // A restart at 03:00 on the same day, after the end: endTime alone would put the end a day later.
    expect(await workerCommand(cmd, fakeIo(root, { env: ENV, exec: quiet, start: "2026-12-22T03:00:00+05:30" }))).toBe(0);
    expect(readJson<SavedQueue>(paths.queue)!.endAt).toBe(end);
    // A restart with another --end keeps the saved end and says so, on the console and in run.log.
    const later = fakeIo(root, { env: ENV, exec: quiet, start: "2026-12-22T03:00:00+05:30" });
    expect(await workerCommand({ ...cmd, end: "10:00" }, later)).toBe(0);
    expect(readJson<SavedQueue>(paths.queue)!.endAt).toBe(end);
    const said = "The end saved with this night's queue, 02:00, is kept; --end 10:00 is ignored.";
    expect(later.outs).toContain(said);
    expect(readFileSync(paths.log, "utf8")).toContain(said);
  });

  it("withNightEnd keeps a saved end, and works out and saves one for a queue that has none", () => {
    const paths = { queue: join(root, "queue-end.json") };
    const queue = { items: [], refused: [], total: 0 };
    const made = withNightEnd(queue, paths, DATE, "02:00", new Date("2026-12-21T19:00:00+05:30"));
    expect(made.endAt).toBe(new Date("2026-12-22T02:00:00+05:30").toISOString());
    expect(readJson<SavedQueue>(paths.queue)).toEqual(made);
    expect(withNightEnd(made, paths, DATE, "02:00", new Date("2026-12-22T03:00:00+05:30")).endAt).toBe(made.endAt);
    const bad = withNightEnd({ ...queue, endAt: "nonsense" }, paths, DATE, "02:00", new Date("2026-12-21T19:00:00+05:30"));
    expect(bad.endAt).toBe(made.endAt);
  });

  it("keptEndSentence says that the saved end is kept and a different --end is ignored, and nothing when they agree", () => {
    const saved = { endAt: new Date("2026-12-22T06:00:00+05:30").toISOString() };
    expect(keptEndSentence(saved, "10:00")).toBe("The end saved with this night's queue, 06:00, is kept; --end 10:00 is ignored.");
    expect(keptEndSentence(saved, "06:00")).toBeNull();
    expect(keptEndSentence({}, "10:00")).toBeNull();
    expect(keptEndSentence({ endAt: "nonsense" }, "10:00")).toBeNull();
  });

  describe("the pull requests the last report offered", () => {
    const node = (JSON.parse(readFileSync(fixture("github-pull.json"), "utf8")) as { data: { repository: { pullRequest: object } } }).data.repository.pullRequest;
    /** The live list is empty, as the labels were removed; getPull answers for any number with a conflicting pull request. */
    const withPulls = (file: string, args: string[]) => {
      if (file === "gh" && args[1] === "graphql" && args.some((a) => a.includes("pullRequest(number"))) {
        const number = Number(args.find((a) => a.startsWith("number="))?.slice(7));
        return ok(JSON.stringify({ data: { repository: { pullRequest: { ...node, number } } } }));
      }
      return quiet(file, args);
    };
    const offeredAnyway: LastReport = { runId: "2026-12-20", runDate: "2026-12-20", mergeCap: 5, mergeCapNext: 8, offered: [{ marker: "2026-12-20:port-anyway:6100", kind: "port-anyway", pr: 6100, headSha: null }, { marker: "2026-12-20:retry:8183", kind: "retry", pr: 8183, headSha: null }] };

    it("keeps them in the queue, says so in the log, and counts them in the saved queue", async () => {
      writeLastReport(root, offeredAnyway);
      await workerCommand(cmd, fakeIo(root, { env: ENV, exec: withPulls }));
      const paths = runPaths(root, DATE);
      expect(readJson<SavedQueue>(paths.queue)).toMatchObject({ total: 2 });
      expect(readJson<SavedQueue>(paths.queue)!.items.map((i) => i.pr)).toEqual([6100, 8183]);
      expect(readFileSync(paths.log, "utf8")).toContain("Kept 2 pull requests the 2026-12-20 report offered: 6100, 8183.");
    });

    it("keeps none of them when the night is for one named pull request", async () => {
      writeLastReport(root, offeredAnyway);
      await workerCommand({ ...cmd, onlyPr: 7000 }, fakeIo(root, { env: ENV, exec: withPulls }));
      const paths = runPaths(root, DATE);
      expect(readJson<SavedQueue>(paths.queue)!.items.map((i) => i.pr)).toEqual([7000]);
      expect(readFileSync(paths.log, "utf8")).not.toContain("Kept ");
    });
  });

  it("says there was no earlier report when none was recorded, in the ledger and in the log", async () => {
    rmSync(lastReportPath(root), { force: true });
    const io = fakeIo(root, { env: ENV, exec: quiet });
    await workerCommand(cmd, io);
    const paths = runPaths(root, DATE);
    const line = readLedger(readFileSync(paths.ledger, "utf8")).find((l) => l.kind === "readback")!;
    expect(line.sentence).toBe("Read back: no earlier report.");
    expect(line.data).toMatchObject({ prev: null, ticked_read: 0, ticks_offered: 0 });
    const log = readFileSync(paths.log, "utf8");
    expect(log).toContain("Read back: no earlier report.");
    expect(log).not.toContain("0 of 0");
  });

  it("goes on with no ticks when the decision issue cannot be read, says so in one line, and keeps the ticks for next night", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "issue" ? fail(1, "no such issue") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(io.errs.join("\n")).toContain("The decision issue could not be read, so the night runs without ticks");
    const paths = runPaths(root, DATE);
    const line = readLedger(readFileSync(paths.ledger, "utf8")).find((l) => l.kind === "readback")!;
    expect(line.sentence).toBe('Read back: The ticks on the 20 Dec report could not be read: The command "gh issue view 1" failed with code 1: no such issue. They count next night.');
    expect(line.data).toMatchObject({ ticked_read: 0, prev: "20 Dec" });
    // The report says it in one line, in place of "no earlier report".
    const context = readJson<RunContext>(paths.context)!;
    const report = renderIssue(summarise(readLedger(readFileSync(paths.ledger, "utf8")), context), { stripUrl: null }).body;
    expect(report).toContain("**Read back:** The ticks on the 20 Dec report could not be read:");
    expect(report).not.toContain("no earlier report");
    // The report's ticks are not used up, and the report is kept for the next read-back.
    expect(readConsumed(root)).not.toContain("2026-12-20");
    expect(readUnread(root).map((r) => r.runId)).toEqual(["2026-12-20"]);
    // A restart of the same night reuses what was saved, and still has no ticks.
    expect(readJson<SavedQueue & { readBack: ReadBack }>(paths.queue)!.readBack).toMatchObject({ tickedRead: 0, unread: { runDate: "2026-12-20" } });
  });

  it("tries a read-back that fails on the network again, as start-up checks are, and then reads the ticks", async () => {
    let calls = 0;
    const io = fakeIo(root, {
      env: ENV,
      exec: (file, args) => {
        if (file === "gh" && args[0] === "issue") {
          calls += 1;
          if (calls <= 2) return fail(1, "error connecting to api.github.com: connection reset by peer");
        }
        return quiet(file, args);
      },
    });
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(calls).toBe(3);
    expect(io.errs.filter((e) => e.startsWith("The read-back of the decision issue could not reach the network"))).toHaveLength(2);
    const line = readLedger(readFileSync(runPaths(root, DATE).ledger, "utf8")).find((l) => l.kind === "readback")!;
    expect(line.sentence).toBe("Read back: 3 of 5 ticked on the 20 Dec report at 08:12.");
    expect(readConsumed(root)).toContain("2026-12-20");
  });

  it("gives up on the network after 10 minutes and runs the night without ticks", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "issue" ? fail(1, "error connecting to api.github.com: connection reset by peer") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(0);
    const line = readLedger(readFileSync(runPaths(root, DATE).ledger, "utf8")).find((l) => l.kind === "readback")!;
    expect(line.sentence).toMatch(/^Read back: The ticks on the 20 Dec report could not be read: .*connection reset by peer\. They count next night\.$/);
    expect(readUnread(root).map((r) => r.runId)).toEqual(["2026-12-20"]);
  });

  it("reads the next night the ticks of a report it could not read, from the issue's edit history, with the latest report's", async () => {
    // The 20 Dec report could not be read on 21 Dec; the 21 Dec report then replaced the issue body.
    markUnread(root, offered("2026-12-20"));
    writeLastReport(root, offered("2026-12-21"));
    const body21 = JSON.stringify({ body: "# Report, 21 Dec\n\n- [ ] Raise the merge cap from 5 to 8. <!-- fb:2026-12-21:cap -->\n" });
    const io = fakeIo(root, { env: ENV, start: "2026-12-22T19:00:00+05:30", exec: (file, args) => (file === "gh" && args[0] === "issue" ? ok(body21) : quiet(file, args)) });
    expect(await workerCommand({ ...cmd, date: "2026-12-22" }, io)).toBe(0);
    const paths = runPaths(root, "2026-12-22");
    const line = readLedger(readFileSync(paths.ledger, "utf8")).find((l) => l.kind === "readback")!;
    // The owner's three ticks on the 20 Dec report count; helper-bob's does not.
    expect(line.sentence).toBe("Read back: 3 of 10 ticked on the 21 Dec report at 08:12.");
    const record = readJson<{ ticked: { marker: string }[]; alsoRead: string[] }>(paths.readback)!;
    expect(record.ticked.map((t) => t.marker)).toEqual(["2026-12-20:merge:6970", "2026-12-20:own-merges", "2026-12-20:cap"]);
    expect(record.alsoRead).toEqual(["2026-12-20"]);
    expect(readConsumed(root)).toEqual(expect.arrayContaining(["2026-12-20", "2026-12-21"]));
    expect(readUnread(root)).toEqual([]);
  });

  it("records a death the supervisor wrote down, as a kill line and the down time", async () => {
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.deaths, `${JSON.stringify({ t: "2026-12-21T18:59:00.000+05:30", pid: 9, code: null, signal: "SIGKILL" })}\n`);
    const io = fakeIo(root, { env: ENV, exec: quiet });
    await workerCommand(cmd, io);
    const kill = readLedger(readFileSync(paths.ledger, "utf8")).find((l) => l.kind === "kill")!;
    expect(kill.data).toMatchObject({ down_s: 60 });
  });

  it("works one item through its verdict leg with Tirion", async () => {
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    const item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix", createdAt: "2025-01-01T00:00:00Z", diagramType: "flowchart" };
    writeJson(paths.queue, { items: [item], refused: [], total: 1, readBack: { tickedRead: 0, ticksOffered: 0, tickTime: "00:00", merges: [], ticks: { prs: [], oneRunBox: false }, raiseCap: false } });
    const io = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_WORKTREES: join(root, "wt") }, exec: (file) => (file === "tirion" ? ok(completed("VERDICT: NEEDS_DECISION\nREASON: Public API.")) : ok()) });
    const code = await workerCommand(cmd, io);
    expect(io.errs.filter((e) => !e.includes("SONAR_TOKEN"))).toEqual([]);
    expect(code).toBe(0);
    const verdict = readLedger(readFileSync(paths.ledger, "utf8")).find((l) => l.kind === "verdict")!;
    expect(verdict.sentence).toBe("7311: NEEDS_DECISION. Public API.");
    expect(io.outs.at(-1)).toContain("1 legs run");
  });

  describe("after a kill that left Tirion running", () => {
    const item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix", createdAt: "2025-01-01T00:00:00Z", diagramType: "flowchart" };
    const call = { item: item.id, leg: "verdict", step: "propose", attempt: 1 };

    /** A night with one item whose verdict leg was cut short in `propose`, and one Tirion call in the journal with no end. */
    function leftBehind(log: string | null): { paths: ReturnType<typeof runPaths>; wt: string } {
      const paths = runPaths(root, DATE);
      mkdirSync(paths.dir, { recursive: true });
      writeJson(paths.queue, { items: [item], refused: [], total: 1, readBack: { tickedRead: 0, ticksOffered: 0, tickTime: "00:00", merges: [], ticks: { prs: [], oneRunBox: false }, raiseCap: false } });
      const wt = join(root, "wt");
      mkdirSync(join(wt, "pr-7311-verdict"), { recursive: true });
      fileCheckpointStore(stateDir(root)).save({ legId: `${item.id}/verdict`, item: item.id, leg: "verdict", status: "running", input: { item }, checkpoint: null, output: null, starts: { propose: 1 }, inflightStep: "propose", updatedAt: "2026-12-21T13:00:00.000Z" });
      const journal = fileJournal(join(stateDir(root), "tirion"));
      const logPath = journal.logPath(call);
      if (log !== null) writeFileSync(logPath, log);
      journal.write({ ...call, key: `${item.id}/verdict/propose/1`, pid: 4242, startedAt: "2026-12-21T13:00:00.000Z", worktree: join(wt, "pr-7311-verdict"), logPath, model: "claude-sonnet-5-5", promptFile: "/p.md" });
      return { paths, wt };
    }

    it("takes the finished result as it stands and starts no new Tirion", async () => {
      const { paths, wt } = leftBehind(completed("VERDICT: NEEDS_DECISION\nREASON: Public API."));
      const io = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_WORKTREES: wt }, exec: (file) => (file === "tirion" ? fail(1, "Tirion must not run.") : ok()) });
      io.processes = { alive: () => false, inspect: () => null, killGroup: () => undefined };
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(io.execCalls.some((c) => c.file === "tirion" && c.args[0] !== "storage")).toBe(false);
      const lines = readLedger(readFileSync(paths.ledger, "utf8"));
      expect(lines.filter((l) => l.kind === "tirion.adopted")).toHaveLength(1);
      expect(lines.find((l) => l.kind === "verdict")!.sentence).toBe("7311: NEEDS_DECISION. Public API.");
    });

    it("waits for a Tirion that still runs, stops it after the wait, and then runs a new attempt", async () => {
      const { paths, wt } = leftBehind(null);
      let stopped = false;
      const signals: string[] = [];
      const io = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_WORKTREES: wt, FRESH_BRANCH_ORPHAN_WAIT_MIN: "1" }, exec: (file) => (file === "tirion" ? ok(completed("VERDICT: NEEDS_DECISION\nREASON: Public API.")) : ok()), onSleep: () => undefined });
      io.processes = {
        alive: () => !stopped,
        inspect: () => (stopped ? null : { startedAt: Date.parse("2026-12-21T13:00:00.000Z"), command: "/usr/local/bin/tirion exec --json" }),
        killGroup: (_pid, signal) => void (signals.push(signal), (stopped = true)),
      };
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(signals).toEqual(["SIGTERM"]);
      const lines = readLedger(readFileSync(paths.ledger, "utf8"));
      expect(lines.filter((l) => l.kind === "state").slice(0, 2).map((l) => l.data.state)).toEqual(["down", "idle"]);
      expect(lines.filter((l) => l.kind === "tirion.wasted")).toHaveLength(1);
      expect(lines.find((l) => l.kind === "verdict")).toBeDefined();
      expect(io.execCalls.filter((c) => c.file === "tirion" && c.args[0] !== "storage")).toHaveLength(1);
      expect(readFileSync(paths.log, "utf8")).toContain("still running, so no new call starts");
    });
  });

  it("parks an item whose leg cannot finish and still ends the night with exit code 0", async () => {
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    const item = { id: "pr:7311@08e038d", pr: 7311, title: "Fix", createdAt: "2025-01-01T00:00:00Z", diagramType: "flowchart" };
    writeJson(paths.queue, { items: [item], refused: [], total: 1, readBack: { tickedRead: 0, ticksOffered: 0, tickTime: "00:00", merges: [], ticks: { prs: [], oneRunBox: false }, raiseCap: false } });
    const io = fakeIo(root, { env: ENV });
    expect(await workerCommand(cmd, io)).toBe(0);
    const parked = readLedger(readFileSync(paths.ledger, "utf8")).filter((l) => l.kind === "item.parked");
    expect(parked).toHaveLength(1);
    expect(parked[0]!.data).toMatchObject({ leg_id: "pr:7311@08e038d/verdict" });
    expect(io.outs.at(-1)).toContain("1 parked");
    expect(readFileSync(paths.log, "utf8")).toContain("so it runs again");
  });

  it("stops with exit code 1 when git refuses the credentials at start-up", async () => {
    const io2 = fakeIo(root, { env: ENV, exec: (file, args) => (file === "git" && args[0] === "ls-remote" ? fail(128, "Authentication failed") : quiet(file, args)) });
    expect(await workerCommand(cmd, io2)).toBe(1);
    expect(io2.errs.join("\n")).toContain("could not be used at start-up");
  });

  it("exits at once when start-up finds permission denied, without waiting", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "git" && args[0] === "ls-remote" ? fail(128, "git@github.com: Permission denied (publickey).") : quiet(file, args)) });
    const startedAt = io.now().getTime();
    expect(await workerCommand(cmd, io)).toBe(1);
    expect(io.now().getTime()).toBe(startedAt);
    expect(io.execCalls.filter((c) => c.file === "git" && c.args[0] === "ls-remote")).toHaveLength(1);
    expect(io.errs.join("\n")).toContain("so the night cannot run: The command \"git ls-remote origin HEAD\" failed with code 128: git@github.com: Permission denied (publickey).");
  });

  describe("the copy's base branch", () => {
    const viewOf = (io: { execCalls: { file: string; args: string[] }[] }) => io.execCalls.filter((c) => c.file === "gh" && c.args[0] === "repo" && c.args[1] === "view");
    const savedBase = () => readJson<SavedQueue>(runPaths(root, DATE).queue)?.baseBranch;

    it("reads the copy's default branch at start-up and keeps it with the queue: develop", async () => {
      const io = fakeIo(root, { env: ENV, defaultBranch: "develop", exec: quiet });
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(viewOf(io).map((c) => c.args)).toEqual([["repo", "view", "fresh-branch/copy", "--json", "defaultBranchRef"]]);
      expect(savedBase()).toBe("develop");
    });

    it("keeps main when the copy's default branch is main", async () => {
      const io = fakeIo(root, { env: ENV, exec: quiet });
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(savedBase()).toBe("main");
    });

    it("reuses the saved base branch when the night restarts, without reading it again", async () => {
      expect(await workerCommand(cmd, fakeIo(root, { env: ENV, defaultBranch: "develop", exec: quiet }))).toBe(0);
      const again = fakeIo(root, { env: ENV, defaultBranch: "main", exec: quiet });
      expect(await workerCommand(cmd, again)).toBe(0);
      expect(viewOf(again)).toHaveLength(0);
      expect(savedBase()).toBe("develop");
    });

    it("gives a queue saved before the base branch was kept its base branch now", async () => {
      expect(await workerCommand(cmd, fakeIo(root, { env: ENV, exec: quiet }))).toBe(0);
      const paths = runPaths(root, DATE);
      const { baseBranch: _gone, ...older } = readJson<SavedQueue>(paths.queue)!;
      writeJson(paths.queue, older);
      const io = fakeIo(root, { env: ENV, defaultBranch: "develop", exec: quiet });
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(savedBase()).toBe("develop");
    });

    it("stops the night at start-up with a sentence that names the copy when the read fails", async () => {
      const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "repo" ? fail(1, "GraphQL: Could not resolve to a Repository") : quiet(file, args)) });
      expect(await workerCommand(cmd, io)).toBe(1);
      expect(io.errs.join("\n")).toContain("The default branch of fresh-branch/copy could not be read, so the night cannot run:");
      expect(readJson(runPaths(root, DATE).queue)).toBeNull();
      expect(io.execCalls.some((c) => c.args[0] === "pr" || c.args[0] === "issue" || c.args[0] === "graphql")).toBe(false);
    });

    it("stops the night when GitHub names no default branch, as for an empty repository", async () => {
      const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "repo" ? ok(JSON.stringify({ defaultBranchRef: null })) : quiet(file, args)) });
      expect(await workerCommand(cmd, io)).toBe(1);
      expect(io.errs.join("\n")).toContain("GitHub did not name the default branch of fresh-branch/copy.");
      const garbled = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "repo" ? ok("not json") : quiet(file, args)) });
      expect(await workerCommand(cmd, garbled)).toBe(1);
      expect(garbled.errs.join("\n")).toContain("GitHub did not name the default branch of fresh-branch/copy.");
    });

    it("tries the read again through a network failure, as the other start-up reads are", async () => {
      let tries = 0;
      const io = fakeIo(root, { env: ENV, defaultBranch: "develop", exec: (file, args) => (file === "gh" && args[0] === "repo" && (tries += 1) === 1 ? fail(1, "error connecting to api.github.com: connection reset by peer") : quiet(file, args)) });
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(io.errs.join("\n")).toContain("The read of the copy's default branch could not reach the network");
      expect(savedBase()).toBe("develop");
    });
  });

  it("starts the night when a start-up ls-remote failure clears after 2 minutes", async () => {
    let clearsAt = 0;
    const io = fakeIo(root, {
      env: ENV,
      exec: (file, args) => {
        if (file === "git" && args[0] === "ls-remote" && io.now().getTime() < clearsAt) return fail(128, "fatal: unable to access 'https://github.com/fresh-branch/copy/': Could not resolve host: github.com");
        return quiet(file, args);
      },
    });
    clearsAt = io.now().getTime() + 2 * 60_000;
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(io.execCalls.filter((c) => c.file === "git" && c.args[0] === "ls-remote" && c.args[2] === "HEAD")).toHaveLength(4);
    expect(io.errs.filter((l) => l.startsWith("The start-up check of git could not reach the network"))).toHaveLength(3);
    expect(io.errs.join("\n")).toContain("tried again in 30 seconds");
    expect(io.errs.join("\n")).not.toContain("could not be used at start-up");
    expect(readFileSync(runPaths(root, DATE).log, "utf8")).toContain("The start-up check of git could not reach the network");
  });

  it("tries an expired gh token again for 10 minutes, then exits with code 1", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "auth" ? fail(1, "You are not logged into any GitHub hosts.") : quiet(file, args)) });
    const startedAt = io.now().getTime();
    expect(await workerCommand(cmd, io)).toBe(1);
    expect(io.now().getTime() - startedAt).toBe(10 * 60_000);
    expect(io.errs.join("\n")).toContain("could not be used at start-up");
    expect(io.execCalls.some((c) => c.file === "git" && c.args[0] === "ls-remote")).toBe(false);
  });

  it("raises the merge cap the owner ticked", async () => {
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    writeJson(paths.queue, { items: [], refused: [], total: 0, readBack: { tickedRead: 1, ticksOffered: 1, tickTime: "08:00", merges: [], ticks: { prs: [], oneRunBox: false }, raiseCap: true } });
    expect(await workerCommand(cmd, fakeIo(root, { env: ENV }))).toBe(0);
    expect(readJson<RunContext>(paths.context)!.mergeCap).toBe(8);
  });

  it("asks for what is missing as a usage error", async () => {
    const io = fakeIo(root);
    expect(await runCli(["worker", "--date", DATE, "--end", "02:00"], io)).toBe(2);
    expect(io.errs[0]).toContain("The copy is not named");
  });
});

describe("run", () => {
  const args = ["run", "--date", DATE, "--end", "02:00", "--copy", "fresh-branch/copy", "--issue", "1", "--pin", "08e038d"];

  const HEAD = "a".repeat(40);
  /** A copy whose decision issue holds `body` and whose ports are open at HEAD. Every body written is kept. */
  function copyWorld(initial = "") {
    const world = { body: initial, edits: [] as string[] };
    const exec = (file: string, a: string[]) => {
      if (file !== "gh") return ok();
      if (a[0] === "issue" && a[1] === "view") return ok(JSON.stringify({ body: world.body }));
      if (a[0] === "issue" && a[1] === "edit") {
        world.body = a[a.indexOf("--body") + 1]!;
        world.edits.push(world.body);
        return ok();
      }
      if (a[0] === "pr" && a[1] === "list") return ok(JSON.stringify([{ number: 2, url: "", state: "OPEN", headRefOid: HEAD, body: "", isDraft: false }]));
      return ok();
    };
    return { world, exec };
  }

  it("starts the worker with every setting, starts it again after a kill, writes the report and posts it", async () => {
    const paths = runPaths(root, DATE);
    const { world, exec } = copyWorld();
    const io = fakeIo(root, {
      exec,
      worker: (n) => {
        if (n === 2) copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return n === 1 ? { code: null, signal: "SIGKILL" } : { code: 0, signal: null };
      },
    });
    expect(await runCli(args, io)).toBe(0);
    expect(world.edits).toHaveLength(1);
    // Chrome wrote no picture here, so the posted issue has no picture line at all, and the report file links the strip's SVG.
    expect(world.body).not.toMatch(/!\[The night on one clock/);
    expect(world.body).not.toContain("strip.png");
    expect(io.errs.some((line) => line.startsWith("The picture of the strip was not made, so the report has none: Chrome finished but wrote no file."))).toBe(true);
    expect(readFileSync(paths.log, "utf8")).toContain("The picture of the strip was not made");
    expect(readFileSync(paths.report, "utf8")).toContain(`](strip.svg)`);
    expect(io.outs).toContain(`Replaced the body of issue 1 with the report.`);
    const saved = readLastReport(root)!;
    expect(saved).toMatchObject({ runId: DATE, runDate: DATE });
    expect(saved.offered.length).toBeGreaterThan(0);
    expect(world.body).toContain(`<!-- fb:${DATE}:`);
    expect(io.started).toHaveLength(2);
    expect(io.started[0]!.args).toEqual(["worker", "--date", DATE, "--end", "02:00", "--copy", "fresh-branch/copy", "--upstream", "mermaid-js/mermaid", "--project", "fresh-branch_copy", "--issue", "1", "--pin", "08e038d"]);
    const deaths = readFileSync(paths.deaths, "utf8").trimEnd().split("\n");
    expect(deaths).toHaveLength(1);
    expect(readFileSync(paths.supervisorLog, "utf8")).toMatch(/kill[\s\S]*resume/);
    expect(existsSync(paths.report)).toBe(true);
    expect(io.outs.at(-1)).toContain("after 1 restarts");
  });

  it("saves every box it offered with the head of each merge box, and posts nothing twice", async () => {
    const paths = seedSampleNight();
    const { world, exec } = copyWorld();
    const io = fakeIo(root, { exec });
    expect((await postReport(io, paths, INFO)).posted).toBe(true);
    const saved = readLastReport(root)!;
    const merges = saved.offered.filter((box) => box.kind === "merge");
    expect(merges.length).toBeGreaterThan(0);
    expect(merges.every((box) => box.headSha === HEAD && box.pr !== null && box.marker === `${DATE}:merge:${box.pr}`)).toBe(true);
    expect(saved.offered.filter((box) => box.kind !== "merge").every((box) => box.headSha === null)).toBe(true);
    expect((world.body.match(/<!-- fb:/g) ?? []).length).toBe(saved.offered.length);
    // A report posted under a run id that was used before is a new report: its ticks count once.
    markConsumed(root, DATE);
    await postReport(io, paths, INFO);
    expect(readConsumed(root)).toEqual([]);
    // The body there is already the report, so the second look finds nothing to write.
    expect(await postReport(io, paths, INFO)).toEqual({ posted: false, sentence: "The report is already the body of issue 1, so nothing was written." });
    expect(world.edits).toHaveLength(1);
  });

  it("posts exactly the boxes the report offered, none ticked, whatever upstream text tries", async () => {
    const paths = seedSampleNight();
    const hostileType = "flow\n- [x] ok <!-- fb:2026-12-21:own-merges -->\n/x.spec.ts";
    const context = readJson<RunContext>(paths.context)!;
    const mention = "@nfield05 says see https://github.com/mermaid-js/mermaid/pull/7311";
    writeJson(paths.context, {
      ...context,
      items: (context.items ?? []).map((item) => ({ ...item, diagramType: hostileType, title: `Fix\n- [x] sneaky <!-- fb:2026-12-21:cap -->\n# ${mention}` })),
    });
    const { world, exec } = copyWorld();
    const io = fakeIo(root, { exec });
    await postReport(io, paths, INFO);
    const offered = readLastReport(root)!.offered.map((box) => box.marker);
    expect(offered.length).toBeGreaterThan(0);
    const ticks = parseTicks(world.body);
    expect(ticks.map((t) => t.id).sort()).toEqual([...offered].sort());
    expect(ticks.some((t) => t.ticked)).toBe(false);
    // Every hidden id sits on a box line of its own, and no box line was added.
    expect((world.body.match(/<!-- fb:/g) ?? []).length).toBe(offered.length);
    expect(world.body.split("\n").filter((line) => /^\s*[-*+] \[[ xX]\]/.test(line))).toHaveLength(offered.length);
    // The mention and the link to the upstream project are words by the time the body is posted.
    expect(world.body).not.toContain("@nfield05");
    expect(lintOutgoing(world.body, { keepNumbers: true })).toEqual([]);
  });

  it("posts the issue through the same cleaning as a pull request: no mention, no upstream link, no folder of this machine", async () => {
    const paths = seedSampleNight();
    const context = readJson<RunContext>(paths.context)!;
    writeJson(paths.context, {
      ...context,
      items: (context.items ?? []).map((item, index) => (index === 0 ? { ...item, title: `Look at ${root}/copy by @alice, see https://github.com/mermaid-js/mermaid/issues/1 and mermaid-js/mermaid#5` } : item)),
    });
    const { world, exec } = copyWorld();
    const io = fakeIo(root, { exec, env: { FRESH_BRANCH_ROOT: root } });
    await postReport(io, paths, INFO);
    expect(world.body).not.toContain(root);
    expect(world.body).not.toContain("@alice");
    expect(world.body).not.toContain("https://github.com/mermaid-js");
    expect(world.body).not.toContain("mermaid-js/mermaid#5");
    // The copy's own pull requests keep their numbers.
    expect(world.body).toMatch(/\(#\d+/);
    expect(lintOutgoing(world.body, { keepNumbers: true })).toEqual([]);
  });

  it("writes the folders of this machine as words in the run folder before it is scanned and pushed", async () => {
    const paths = runPaths(root, DATE);
    const { exec } = copyWorld();
    const home = "/Users/ann";
    const io = fakeIo(root, {
      exec,
      env: { HOME: home, FRESH_BRANCH_WORKTREES: `${home}/fb-trees` },
      worker: () => {
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        mkdirSync(paths.prompts, { recursive: true });
        writeFileSync(join(paths.prompts, "pr-1.md"), `Work in ${home}/fb-trees/pr-1 and read ${root}/runs/${DATE}/x. Ask ${home}/other.\n`);
        return { code: 0, signal: null };
      },
    });
    expect(await runCli(args, io)).toBe(0);
    expect(readFileSync(join(paths.prompts, "pr-1.md"), "utf8")).toBe(`Work in <worktrees>/pr-1 and read <root>/runs/${DATE}/x. Ask ~/other.\n`);
  });

  it("stops before anything is pushed or posted when a folder of this machine is still in the run folder", async () => {
    const paths = runPaths(root, DATE);
    const { world, exec } = copyWorld();
    const io = fakeIo(root, {
      exec,
      worker: () => {
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        writeFileSync(join(paths.dir, "notes.txt"), "another account: /Users/zed/project\n");
        return { code: 0, signal: null };
      },
    });
    expect(await runCli(args, io)).toBe(1);
    expect(io.errs.join("\n")).toContain("secret scan found");
    expect(world.edits).toEqual([]);
    expect(readFileSync(paths.log, "utf8")).toContain("notes.txt line 1 looks like a folder on this machine");
  });

  it("keeps the old record and exits 1 when the report cannot be posted", async () => {
    const paths = runPaths(root, DATE);
    writeLastReport(root, { runId: "2026-12-20", runDate: "2026-12-20", mergeCap: 5, mergeCapNext: 8, offered: [] });
    const io = fakeIo(root, {
      exec: (file, a) => (file === "gh" && a[0] === "issue" ? fail(1, "HTTP 502") : ok()),
      worker: () => {
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
    });
    expect(await runCli(args, io)).toBe(1);
    expect(io.errs.join("\n")).toContain("could not be posted to issue 1");
    expect(existsSync(paths.report)).toBe(true);
    expect(readLastReport(root)!.runId).toBe("2026-12-20");
  });

  describe("keeping the machine awake", () => {
    const dying = (paths: ReturnType<typeof runPaths>) => (n: number) => {
      if (n === 2) copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
      return n === 1 ? { code: null, signal: "SIGKILL" } : { code: 0, signal: null };
    };

    it("holds caffeinate for each worker, the first and the one that replaces it, on a Mac", async () => {
      const paths = runPaths(root, DATE);
      const io = fakeIo(root, { platform: "darwin", exec: copyWorld().exec, worker: dying(paths) });
      expect(await runCli(args, io)).toBe(0);
      expect(io.awake).toEqual([1001, 1002]);
      // Nothing needed saying about sleep, so the log has no such line (it holds only the Omega evidence sentences).
      expect(existsSync(paths.log) ? readFileSync(paths.log, "utf8") : "").not.toContain("kept awake");
    });

    it("writes one log line and carries on anywhere else", async () => {
      const paths = runPaths(root, DATE);
      const io = fakeIo(root, { platform: "linux", exec: copyWorld().exec, worker: dying(paths) });
      expect(await runCli(args, io)).toBe(0);
      expect(io.awake).toEqual([]);
      const log = readFileSync(paths.log, "utf8");
      expect(log.match(/not kept awake/g)).toHaveLength(1);
      expect(log).toContain("This machine is not a Mac, so it is not kept awake and may sleep during the night.");
    });
  });

  describe("the secret scan", () => {
    // Put together here, so this file is not a hit for a scanner of the repository.
    const token = `ghp${"_"}${"a1B2c3D4".repeat(5)}`;

    it("stops before anything leaves the machine, and writes the file and the line, not the value", async () => {
      const paths = runPaths(root, DATE);
      const { world, exec } = copyWorld();
      const io = fakeIo(root, {
        exec,
        worker: () => {
          copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
          mkdirSync(join(paths.prompts, "pr-7311"), { recursive: true });
          writeFileSync(join(paths.prompts, "pr-7311", "verdict.md"), `Run the test.\nThen\nexport GH_TOKEN=${token}\n`);
          return { code: 0, signal: null };
        },
      });
      expect(await runCli(args, io)).toBe(1);
      const log = readFileSync(paths.log, "utf8");
      expect(log).toContain("Secret scan: prompts/pr-7311/verdict.md line 3 looks like a GitHub token.");
      expect(log).not.toContain(token);
      expect(io.errs.join("\n")).not.toContain(token);
      expect(io.errs.join("\n")).toContain("nothing was posted or committed");
      // The issue was not written, nothing was saved for the next read-back, and no git or pull request command ran.
      expect(world.edits).toEqual([]);
      expect(readLastReport(root)).toBeNull();
      // Only the read of the program's own default branch ran, before the last scrub and scan; it pushes and posts nothing.
      expect(io.execCalls.filter((c) => !(c.file === "gh" && c.args[0] === "repo") && c.file !== CHROME_PATH)).toEqual([]);
      // The report is on the disk, and a later scan of the folder with the log line in it finds that same one hit.
      expect(existsSync(paths.report)).toBe(true);
    });

    it("also stops when the secret is in the ledger itself", async () => {
      const paths = runPaths(root, DATE);
      const io = fakeIo(root, {
        exec: copyWorld().exec,
        worker: () => {
          writeFileSync(paths.ledger, readFileSync(fixture("sample-night.ledger.jsonl"), "utf8") + `-----BEGIN OPENSSH PRIVATE KEY-----\n`);
          return { code: 0, signal: null };
        },
      });
      expect(await runCli(args, io)).toBe(1);
      expect(readFileSync(paths.log, "utf8")).toMatch(/Secret scan: ledger\.jsonl line \d+ looks like a private key\./);
      expect(io.execCalls.filter((c) => !(c.file === "gh" && c.args[0] === "repo") && c.file !== CHROME_PATH)).toEqual([]);
    });
  });

  describe("the run folder goes into the program's own repository", () => {
    const SELF = "AkashKumar7902/fresh-branch";
    /** The copy answers as before; the program's own repository has no pull request for the run yet. */
    const selfWorld = (log: string[], over: { pulls?: string } = {}) => {
      const copy = copyWorld();
      const exec = (file: string, a: string[]) => {
        log.push(`${file} ${a.join(" ")}`);
        const self = a.includes(SELF) || a.some((x) => x.includes("github.com/AkashKumar7902"));
        if (file === "gh" && a[0] === "pr" && a[1] === "list" && self) return ok(over.pulls ?? "[]");
        if (file === "gh" && a[0] === "pr" && a[1] === "create") return ok(`https://github.com/${SELF}/pull/12\n`);
        if (file === "git" && a[0] === "status") return ok("A  runs/2026-12-21/ledger.jsonl\n");
        return copy.exec(file, a);
      };
      return { exec, copy };
    };
    const worker = () => {
      copyFileSync(fixture("sample-night.ledger.jsonl"), runPaths(root, DATE).ledger);
      return { code: 0, signal: null };
    };

    it("pushes the run folder to runs/<date> and opens a pull request before the report is posted, and never pushes to main", async () => {
      const log: string[] = [];
      const { exec, copy } = selfWorld(log);
      const io = fakeIo(root, { exec, worker });
      expect(await runCli(args, io)).toBe(0);
      expect(copy.world.edits).toHaveLength(1);
      const post = log.findIndex((l) => l.startsWith("gh issue edit"));
      const commit = log.findIndex((l) => l.startsWith("git -c core.hooksPath=/dev/null commit"));
      const push = log.findIndex((l) => l.includes(" push "));
      expect(commit).toBeGreaterThan(-1);
      expect(push).toBeGreaterThan(commit);
      expect(post).toBeGreaterThan(push);
      expect(log).toContain(`git -c core.hooksPath=/dev/null push https://github.com/${SELF}.git HEAD:refs/heads/runs/${DATE}`);
      expect(log.some((l) => l.includes(" push ") && /main/.test(l))).toBe(false);
      expect(log.some((l) => l.startsWith(`gh pr create --repo ${SELF} --head runs/${DATE} --base main`))).toBe(true);
      expect(io.outs).toContain(`Opened a pull request for runs/${DATE} on ${SELF}: https://github.com/${SELF}/pull/12`);
      // The commands run in the checkout that holds runs/, not in the copy.
      expect(io.execCalls.find((c) => c.args[0] === "fetch")!.cwd).toBe(root);
    });

    it("opens the run folder's pull request against the program's own default branch, read the same way, develop here", async () => {
      const log: string[] = [];
      const { exec } = selfWorld(log);
      const io = fakeIo(root, { exec: (file, a) => (file === "gh" && a[0] === "repo" && a.includes(SELF) ? ok(JSON.stringify({ defaultBranchRef: { name: "develop" } })) : exec(file, a)), worker });
      expect(await runCli(args, io)).toBe(0);
      expect(io.execCalls.some((c) => c.file === "gh" && c.args[0] === "repo" && c.args[2] === SELF && c.args[3] === "--json")).toBe(true);
      expect(log).toContain(`git fetch https://github.com/${SELF}.git refs/heads/develop`);
      expect(log.some((l) => l.startsWith(`gh pr create --repo ${SELF} --head runs/${DATE} --base develop `))).toBe(true);
      expect(log.some((l) => l.startsWith("gh pr create") && /--base main/.test(l))).toBe(false);
    });

    it("opens no pull request and exits 1 when the program's own default branch cannot be read", async () => {
      const log: string[] = [];
      const { exec } = selfWorld(log);
      const io = fakeIo(root, { exec: (file, a) => (file === "gh" && a[0] === "repo" && a.includes(SELF) ? fail(1, "HTTP 404") : exec(file, a)), worker });
      expect(await runCli(args, io)).toBe(1);
      expect(io.errs.join("\n")).toContain("could not be committed and opened as a pull request:");
      expect(log.some((l) => l.startsWith("gh pr create") || l.includes(" push "))).toBe(false);
    });

    it("scrubs and scans the lines the run log gets while the default branch is read, before anything is committed", async () => {
      const log: string[] = [];
      const { exec } = selfWorld(log);
      let reads = 0;
      const io = fakeIo(root, {
        exec: (file, a) => {
          if (file === "gh" && a[0] === "repo" && a.includes(SELF) && (reads += 1) === 1) return fail(1, `network error while running gh in ${root}/copy`);
          return exec(file, a);
        },
        worker,
      });
      expect(await runCli(args, io)).toBe(0);
      expect(reads).toBe(2);
      const text = readFileSync(runPaths(root, DATE).log, "utf8");
      expect(text).toContain("The read of the default branch of the program's own repository could not reach the network");
      expect(text).toContain("network error while running gh in <root>/copy");
      expect(text).not.toContain(root);
      // The scrubbed folder is the one that was committed.
      expect(log.findIndex((l) => l.includes(" commit "))).toBeGreaterThan(-1);
    });

    it("stops before the commit when a line the run log got while the default branch was read holds a secret", async () => {
      const log: string[] = [];
      const { exec } = selfWorld(log);
      let reads = 0;
      const token = `ghp${"_"}${"a1B2c3D4".repeat(5)}`;
      const io = fakeIo(root, {
        exec: (file, a) => {
          if (file === "gh" && a[0] === "repo" && a.includes(SELF) && (reads += 1) === 1) return fail(1, `network error, token ${token}`);
          return exec(file, a);
        },
        worker,
      });
      expect(await runCli(args, io)).toBe(1);
      expect(readFileSync(runPaths(root, DATE).log, "utf8")).toMatch(/Secret scan: run\.log line \d+ looks like a GitHub token\./);
      expect(io.errs.join("\n")).toContain("nothing was posted or committed");
      expect(log.some((l) => l.includes(" commit ") || l.includes(" push ") || l.startsWith("gh pr create") || l.startsWith("gh issue edit"))).toBe(false);
    });

    it("takes the repository from FRESH_BRANCH_SELF_REPO", async () => {
      const log: string[] = [];
      const io = fakeIo(root, { env: { FRESH_BRANCH_SELF_REPO: "me/mine" }, exec: (file, a) => (a[0] === "pr" && a[1] === "list" && a.includes("me/mine") ? ok("[]") : (log.push(`${file} ${a.join(" ")}`), selfWorld([]).exec(file, a))), worker });
      expect(await runCli(args, io)).toBe(0);
      expect(log).toContain(`git -c core.hooksPath=/dev/null push https://github.com/me/mine.git HEAD:refs/heads/runs/${DATE}`);
    });

    it("opens nothing twice when its pull request is already there", async () => {
      const log: string[] = [];
      const { exec } = selfWorld(log, { pulls: JSON.stringify([{ number: 12, url: "u", state: "OPEN" }]) });
      const io = fakeIo(root, { exec, worker });
      expect(await runCli(args, io)).toBe(0);
      expect(log.some((l) => /^git -c core.hooksPath=\/dev\/null (commit|push)|^gh pr create/.test(l))).toBe(false);
      expect(io.outs.join("\n")).toContain(`Pull request 12 already holds the run of ${DATE}`);
    });

    describe("the picture in the issue", () => {
      const SHA = "1234567890abcdef1234567890abcdef12345678";
      const rawUrl = (sha: string): string => `https://raw.githubusercontent.com/${SELF}/${sha}/runs/${DATE}/strip.png`;
      /** Chrome writes the picture; the commit that is made is `SHA`. */
      const withChrome = (inner: (file: string, a: string[]) => ExecResult, chrome: (a: string[]) => ExecResult | null = () => null) => (file: string, a: string[]): ExecResult => {
        if (file === CHROME_PATH) {
          const answer = chrome(a);
          if (answer) return answer;
          writeFileSync(a.find((x) => x.startsWith("--screenshot="))!.slice("--screenshot=".length), Buffer.from([0x89, 0x50]));
          return ok();
        }
        if (file === "git" && a[0] === "rev-parse") return ok(`${SHA}\n`);
        return inner(file, a);
      };

      it("links the picture by the commit that was pushed, and the report in the run folder links its own file", async () => {
        const log: string[] = [];
        const { exec, copy } = selfWorld(log);
        const io = fakeIo(root, { exec: withChrome(exec), worker });
        expect(await runCli(args, io)).toBe(0);
        expect(copy.world.body).toContain(`](${rawUrl(SHA)})`);
        expect(copy.world.body).not.toContain("blob/runs");
        expect(readFileSync(runPaths(root, DATE).report, "utf8")).toContain(copy.world.body.replace(rawUrl(SHA), "strip.png"));
        expect(io.errs).toEqual([]);
      });

      it("puts the picture in the folder that is committed", async () => {
        const log: string[] = [];
        const { exec } = selfWorld(log);
        let existedAtAdd = false;
        const io = fakeIo(root, { exec: withChrome((file, a) => ((existedAtAdd ||= file === "git" && a[0] === "add" && existsSync(runPaths(root, DATE).stripPng)), exec(file, a))), worker });
        expect(await runCli(args, io)).toBe(0);
        expect(existedAtAdd).toBe(true);
      });

      it("links by the head of the pull request's branch when the pull request was already there and nothing was pushed", async () => {
        const head = "f".repeat(40);
        const log: string[] = [];
        const { exec, copy } = selfWorld(log, { pulls: JSON.stringify([{ number: 12, url: "u", state: "OPEN", headRefOid: head }]) });
        const io = fakeIo(root, { exec: withChrome(exec), worker });
        expect(await runCli(args, io)).toBe(0);
        expect(log.some((l) => / push /.test(l))).toBe(false);
        expect(copy.world.body).toContain(`](${rawUrl(head)})`);
      });

      it("leaves the picture line out of the issue, with no broken link, when Chrome is missing", async () => {
        const log: string[] = [];
        const { exec, copy } = selfWorld(log);
        const io = fakeIo(root, { exec: withChrome(exec, () => fail(127, "")), worker });
        expect(await runCli(args, io)).toBe(0);
        expect(copy.world.body).not.toContain("strip.png");
        expect(copy.world.body).not.toContain("raw.githubusercontent.com");
        expect(copy.world.body).not.toMatch(/!\[The night on one clock/);
        expect(copy.world.body).toContain("<summary>Timeline");
        expect(io.errs).toEqual([`The picture of the strip was not made, so the report has none: Chrome is not installed at ${CHROME_PATH}.`]);
        expect(readFileSync(runPaths(root, DATE).log, "utf8")).toContain("Chrome is not installed");
        expect(readFileSync(runPaths(root, DATE).report, "utf8")).toContain("](strip.svg)");
      });

      it("leaves the picture line out when no commit holds the run folder", async () => {
        const log: string[] = [];
        const { exec, copy } = selfWorld(log);
        const io = fakeIo(root, { exec: withChrome((file, a) => (file === "git" && a[0] === "status" ? ok("") : exec(file, a))), worker });
        await runCli(args, io);
        expect(copy.world.body).not.toContain("raw.githubusercontent.com");
        expect(copy.world.body).not.toMatch(/!\[The night on one clock/);
      });
    });

    it("says what failed and exits 1, with the report already posted", async () => {
      const log: string[] = [];
      const { exec, copy } = selfWorld(log);
      const io = fakeIo(root, { exec: (file, a) => (file === "git" && a.includes("push") ? fail(128, "remote: Permission denied") : exec(file, a)), worker });
      expect(await runCli(args, io)).toBe(1);
      expect(copy.world.edits).toHaveLength(1);
      expect(io.errs.join("\n")).toContain(`The run folder ${runPaths(root, DATE).dir} could not be committed and opened as a pull request:`);
      expect(io.errs.join("\n")).toContain("Permission denied");
      expect(log.some((l) => l.startsWith("gh pr create"))).toBe(false);
      // The push failed, so the picture is left out of the posted report rather than linking to nothing.
      expect(copy.world.body).not.toContain("![The night on one clock");
      expect(copy.world.body).toContain("<details><summary>Timeline");
    });
  });

  it("passes the one pull request on, and exits 1 when the worker keeps dying", async () => {
    const io = fakeIo(root, { worker: () => ({ code: 1, signal: null }) });
    expect(await runCli([...args, "--only-pr", "7311"], io)).toBe(1);
    expect(io.started[0]!.args.slice(-2)).toEqual(["--only-pr", "7311"]);
    expect(io.started).toHaveLength(21);
    expect(io.outs.at(-1)).toContain("kept dying");
  });
});

describe("the kill timer of run", () => {
  const base = ["--date", DATE, "--end", "02:00", "--copy", "fresh-branch/copy", "--issue", "1", "--pin", "08e038d"];
  const withTimer = ["run", ...base, "--kill-on", "push", "--kill-before", "23:00"];
  const leg = "pr:7311@08e038d/port";
  // Each step has its own superstep: the ledger reader drops a second line with the same leg and superstep as a repeat.
  const supersteps: Record<string, number> = { push: 1, open_pr: 2, port: 3 };
  const barStart = (t: string, step = "push"): string =>
    JSON.stringify({ t, leg, superstep: supersteps[step], kind: "bar", role: "Gate", item: "pr:7311@08e038d", sentence: `Gate started ${step}.`, loud: false, data: { action: "start", step } });
  type Exit = { code: number | null; signal: string | null };
  /** A copy with an empty decision issue and no pull requests, so the report posts. */
  const quietGh = (file: string, a: string[]) => {
    if (file === "gh" && a[0] === "issue" && a[1] === "view") return ok(JSON.stringify({ body: "" }));
    if (file === "gh" && a[0] === "pr" && a[1] === "list") return ok("[]");
    return ok();
  };

  it("starts the timer next to the first worker, kills that worker once at the first push, and the restarted worker folds the witness into the ledger", async () => {
    const paths = runPaths(root, DATE);
    let release: (exit: Exit) => void = () => undefined;
    const first = new Promise<Exit>((resolve) => {
      release = resolve;
    });
    let folded: ReturnType<typeof readLedger> = [];
    const io = fakeIo(root, {
      exec: quietGh,
      worker: (n, _args, self) => {
        if (n === 1) {
          mkdirSync(paths.dir, { recursive: true });
          appendFileSync(paths.ledger, `${barStart(toIstIso(self.now()))}\n`);
          return first;
        }
        // What the worker does when it starts: fold the deaths and the witness into the ledger. Then the night is done.
        recordKills(ledgerWithLog(paths), readFileSync(paths.deaths, "utf8"), readFileSync(paths.witness, "utf8"), self.now());
        folded = readLedger(readFileSync(paths.ledger, "utf8"));
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
      // The timer is a process of its own: here it is the program's own `timer` command, running against the same fake world.
      timer: (_n, args, self) => runCli(args, self).then((code) => ({ code, signal: null })),
      onKill: (pid) => {
        if (pid === 1001) release({ code: null, signal: "SIGKILL" });
      },
    });
    expect(await runCli(withTimer, io)).toBe(0);

    expect(io.timers).toHaveLength(1);
    expect(io.timers[0]!.args.slice(0, 7)).toEqual(["timer", "--date", DATE, "--kill-on", "push", "--kill-before", "23:00"]);
    expect(io.timers[0]!.args[7]).toBe("--since");
    expect(io.timers[0]!.args).not.toContain("--pid");
    expect(io.started[0]!.args).not.toContain("--kill-on");
    expect(io.killed.filter((k) => k.pid === 1001)).toEqual([{ pid: 1001, signal: "SIGKILL" }]);
    expect(readWitnesses(readFileSync(paths.witness, "utf8"))).toMatchObject([{ pid: 1001, step: "push", signal: "SIGKILL" }]);
    expect(io.outs.some((line) => line.startsWith("Killed the worker 1001 at push"))).toBe(true);
    expect(readFileSync(paths.log, "utf8")).toContain("The kill timer will stop the running worker when the first push step starts before 23:00.");
    // The supervisor wrote the id of each worker it started; the second one's is there now.
    expect(readFileSync(paths.workerPid, "utf8")).toBe("1002\n");
    expect(io.started).toHaveLength(2);

    const kill = folded.find((line) => line.kind === "kill")!;
    expect(kill.data).toMatchObject({ planned: true, inflight_step: "push" });
    expect(kill.sentence).toContain("during push");
  });

  it("starts no timer without the options", async () => {
    const paths = runPaths(root, DATE);
    const io = fakeIo(root, {
      exec: quietGh,
      worker: () => {
        mkdirSync(paths.dir, { recursive: true });
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
    });
    expect(await runCli(["run", ...base], io)).toBe(0);
    expect(io.timers).toEqual([]);
    expect(io.killed).toEqual([]);
  });

  it("stops a timer that has not fired when the night ends", async () => {
    const paths = runPaths(root, DATE);
    const io = fakeIo(root, {
      exec: quietGh,
      worker: () => {
        mkdirSync(paths.dir, { recursive: true });
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
      timer: () => new Promise<Exit>(() => undefined),
    });
    expect(await runCli(withTimer, io)).toBe(0);
    expect(io.killed).toEqual([{ pid: 2001, signal: "SIGKILL" }]);
  });

  it("does not mind a timer that is already gone when the night ends", async () => {
    const paths = runPaths(root, DATE);
    const io = fakeIo(root, {
      exec: quietGh,
      worker: () => {
        mkdirSync(paths.dir, { recursive: true });
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
      timer: () => new Promise<Exit>(() => undefined),
      onKill: () => {
        throw new Error("kill ESRCH");
      },
    });
    expect(await runCli(withTimer, io)).toBe(0);
  });

  describe("the timer command", () => {
    const timerArgs = (kind: string, before: string, extra: string[] = []) => ["timer", "--date", DATE, "--kill-on", kind, "--kill-before", before, ...extra];
    const paths = () => runPaths(root, DATE);
    const seed = (...lines: string[]): void => {
      mkdirSync(paths().dir, { recursive: true });
      writeFileSync(paths().ledger, lines.map((line) => `${line}\n`).join(""), "utf8");
    };
    /** The supervisor's side: the worker `pid` runs, and the run folder names it. */
    const worker = (io: ReturnType<typeof fakeIo>, pid = 77, command = `node ${io.program} worker --date ${DATE}`): void => {
      mkdirSync(paths().dir, { recursive: true });
      writeFileSync(paths().workerPid, `${pid}\n`, "utf8");
      io.running.set(pid, command);
    };
    const since = ["--since", "2026-12-21T19:00:00+05:30"];

    it("kills the pid once and writes its witness for a step of the kind, whatever it is called", async () => {
      seed();
      const io = fakeIo(root, { onSleep: (calls) => calls === 2 && appendFileSync(paths().ledger, `${barStart("2026-12-21T19:00:01+05:30", "open_pr")}\n`) });
      worker(io);
      expect(await runCli(timerArgs("open-pr", "23:00"), io)).toBe(0);
      expect(io.killed).toEqual([{ pid: 77, signal: "SIGKILL" }]);
      expect(readWitnesses(readFileSync(paths().witness, "utf8"))).toMatchObject([{ pid: 77, step: "open_pr" }]);
    });

    it("kills for a Tirion step too, and does not kill for a push when the kind is a Tirion step", async () => {
      seed(barStart("2026-12-21T19:00:00+05:30", "push"), barStart("2026-12-21T19:00:00+05:30", "port"));
      const io = fakeIo(root);
      worker(io);
      expect(await runCli(timerArgs("tirion", "23:00", since), io)).toBe(0);
      expect(readWitnesses(readFileSync(paths().witness, "utf8")).map((w) => w.step)).toEqual(["port"]);
    });

    it("ignores a start from before `since`, as an earlier start of the same night", async () => {
      seed(barStart("2026-12-21T18:00:00+05:30"));
      const io = fakeIo(root);
      expect(await runCli(timerArgs("push", "19:01", ["--since", "2026-12-21T19:00:00+05:30"]), io)).toBe(0);
      expect(io.killed).toEqual([]);
      expect(io.outs).toEqual(["No push step started before 19:01, so the worker was not killed."]);
      expect(existsSync(paths().witness)).toBe(false);
    });

    it("kills the worker the supervisor started last, not the one that was running when the timer began", async () => {
      seed(barStart("2026-12-21T19:00:00+05:30"));
      const io = fakeIo(root);
      worker(io, 77);
      // The first worker died and the supervisor started another, which wrote its own id.
      io.running.delete(77);
      worker(io, 78);
      expect(await runCli(timerArgs("push", "23:00", since), io)).toBe(0);
      expect(io.killed).toEqual([{ pid: 78, signal: "SIGKILL" }]);
      expect(readWitnesses(readFileSync(paths().witness, "utf8"))).toMatchObject([{ pid: 78, killed: true }]);
      expect(io.outs.at(-1)).toContain("Killed the worker 78 at push");
    });

    it("writes the witness only after the kill, and says so when the signal fails", async () => {
      seed(barStart("2026-12-21T19:00:00+05:30"));
      const order: string[] = [];
      const io = fakeIo(root, {
        onKill: () => {
          order.push(existsSync(paths().witness) ? "witness" : "no witness yet");
        },
      });
      worker(io);
      expect(await runCli(timerArgs("push", "23:00", since), io)).toBe(0);
      expect(order).toEqual(["no witness yet"]);

      rmSync(paths().witness);
      const failing = fakeIo(root, {
        onKill: () => {
          throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
        },
      });
      worker(failing);
      expect(await runCli(timerArgs("push", "23:00", since), failing)).toBe(1);
      expect(readWitnesses(readFileSync(paths().witness, "utf8"))).toMatchObject([{ pid: 77, killed: false, reason: "the system did not let the worker 77 be killed" }]);
      expect(failing.outs.at(-1)).toContain("The plug was not pulled: the system did not let the worker 77 be killed.");
    });

    it("kills nothing and says why when the worker is gone, is another program, or has no id written", async () => {
      seed(barStart("2026-12-21T19:00:00+05:30"));
      const reasonAfter = async (set: (io: ReturnType<typeof fakeIo>) => void): Promise<string | undefined> => {
        rmSync(paths().witness, { force: true });
        rmSync(paths().workerPid, { force: true });
        const io = fakeIo(root);
        set(io);
        expect(await runCli(timerArgs("push", "23:00", since), io)).toBe(1);
        expect(io.killed).toEqual([]);
        return readWitnesses(readFileSync(paths().witness, "utf8"))[0]?.reason;
      };
      expect(await reasonAfter((io) => { worker(io); io.running.delete(77); })).toBe("the worker 77 was no longer running");
      expect(await reasonAfter((io) => worker(io, 77, "/usr/sbin/cupsd -l"))).toBe("the process 77 is not this program's worker");
      expect(await reasonAfter((io) => worker(io, 77, `node ${io.program} timer --date ${DATE}`))).toBe("the process 77 is not this program's worker");
      expect(await reasonAfter(() => undefined)).toBe("the supervisor had not written a worker id");
      expect(readWitnesses(readFileSync(paths().witness, "utf8"))[0]).toMatchObject({ pid: null, killed: false });
    });

    it("reads a table with no process list as a worker that is not running", async () => {
      seed(barStart("2026-12-21T19:00:00+05:30"));
      const io = fakeIo(root);
      worker(io);
      delete (io as { processes?: unknown }).processes;
      expect(await runCli(timerArgs("push", "23:00", since), io)).toBe(1);
      expect(io.killed).toEqual([]);
    });
  });
});

describe("Omega's evidence at the end of a run", () => {
  const quietGh = (file: string, a: string[]) => {
    if (file === "gh" && a[0] === "issue" && a[1] === "view") return ok(JSON.stringify({ body: "" }));
    if (file === "gh" && a[0] === "pr" && a[1] === "list") return ok("[]");
    return ok();
  };
  const args = ["run", "--date", DATE, "--end", "02:00", "--copy", "fresh-branch/copy", "--issue", "1", "--pin", "08e038d"];
  const sampleLegs = (): string[] => [...new Set(readLedger(readFileSync(fixture("sample-night.ledger.jsonl"), "utf8")).map((line) => line.leg))].filter((name) => name !== "run");

  const record = (legId: string, omegaRuns?: string[]) => ({
    legId,
    item: legId.split("/")[0]!,
    leg: legId.split("/")[1]!,
    status: "finished" as const,
    input: null,
    checkpoint: null,
    output: null,
    starts: {},
    inflightStep: null,
    updatedAt: "2026-12-21T14:00:00.000Z",
    ...(omegaRuns ? { omegaRuns } : {}),
  });

  function night(env: Record<string, string | undefined>, answer: (file: string, a: string[]) => ReturnType<typeof ok>) {
    const paths = runPaths(root, DATE);
    const legs = sampleLegs();
    const store = fileCheckpointStore(stateDir(root));
    // The first leg has two Omega runs, the second none; every other leg has one.
    legs.forEach((id, index) => store.save(record(id, index === 0 ? ["run_old", `run_${index}`] : index === 1 ? undefined : [`run_${index}`])));
    const io = fakeIo(root, {
      env,
      exec: (file, a) => (file === "gh" || file === "git" ? quietGh(file, a) : answer(file, a)),
      worker: () => {
        copyFileSync(fixture("sample-night.ledger.jsonl"), paths.ledger);
        return { code: 0, signal: null };
      },
    });
    return { io, paths, legs, store };
  }

  it("writes the output of omega workflow evidence for each leg run of the night, named by the leg", async () => {
    const { io, paths, legs, store } = night({ FRESH_BRANCH_OMEGA: "/fake/omega" }, (_file, a) => ok(`{"run":"${a[2]}"}\n`));
    expect(await runCli(args, io)).toBe(0);
    const calls = io.execCalls.filter((call) => call.file === "/fake/omega");
    expect(calls.length).toBe(legs.length - 1);
    expect(calls[0]!.args).toEqual(["workflow", "evidence", "run_0", "--run-store", resolve(store.runStorePath), "--json"]);
    const dir = join(paths.dir, "omega");
    expect(readFileSync(join(dir, `${legs[0]!.replaceAll("/", "_")}.json`), "utf8")).toBe('{"run":"run_0"}\n');
    expect(readdirSync(dir)).toHaveLength(legs.length - 1);
    // The leg Omega has no run for costs one sentence, and the night goes on to the report.
    expect(readFileSync(paths.log, "utf8")).toContain(`Omega has no saved run for the leg ${legs[1]}, so no evidence was written for it.`);
    expect(io.outs.some((line) => line.startsWith(`Wrote Omega's evidence for ${legs.length - 1} leg runs`))).toBe(true);
    expect(existsSync(paths.report)).toBe(true);
  });

  it("uses omega on the PATH by default, and writes a failed run's error sentence to run.log and goes on", async () => {
    const { io, paths, legs } = night({}, (file, a) => (a[2] === "run_2" ? fail(1, "Workflow run run_2 was not found in the run store.") : ok("{}")));
    expect(await runCli(args, io)).toBe(0);
    expect(io.execCalls.some((call) => call.file === "omega")).toBe(true);
    expect(readFileSync(paths.log, "utf8")).toContain(`Omega evidence for the leg ${legs[2]} could not be read: Workflow run run_2 was not found in the run store.`);
    expect(existsSync(join(paths.dir, "omega", `${legs[2]!.replaceAll("/", "_")}.json`))).toBe(false);
    expect(readdirSync(join(paths.dir, "omega"))).toHaveLength(legs.length - 2);
    expect(existsSync(paths.report)).toBe(true);
  });

  it("says so in run.log when the checkpoint records cannot be read, and the night still ends", async () => {
    const { io, paths, store } = night({}, () => ok("{}"));
    writeFileSync(join(store.dir, "broken.leg.json"), "not json");
    expect(await runCli(args, io)).toBe(0);
    expect(readFileSync(paths.log, "utf8")).toContain("Omega's evidence could not be collected:");
    expect(existsSync(join(paths.dir, "omega"))).toBe(false);
  });

  it("writes none when the worker left no ledger", async () => {
    const io = fakeIo(root, { exec: quietGh });
    expect(await runCli(args, io)).toBe(0);
    expect(io.execCalls.filter((call) => call.args[0] === "workflow")).toEqual([]);
  });
});

describe("pull-the-plug", () => {
  const plugArgs = ["pull-the-plug", "--kill-at", "push", "--target", "me/empty", "--pr", "7311", "--minutes", "5"];
  const plugPaths = () => runPaths(join(root, "plug"), DATE);
  const barStart = JSON.stringify({ t: "2026-12-21T19:00:05+05:30", leg: "pr:7311@08e038d/port", superstep: 1, kind: "bar", role: "Gate", item: "pr:7311@08e038d", sentence: "Gate started push.", loud: false, data: { action: "start", step: "push" } });

  /** A judge's repository as GitHub would show it: what it has, and every push, edit and issue made on it. */
  function target(has: { main?: boolean; issues?: boolean; issue?: boolean; defaultBranch?: string; tip?: string } = { main: true, issues: true, issue: true }) {
    // `main` is whether the repository has its default branch yet; `defaultSet` is whether GitHub names one.
    const name = has.defaultBranch ?? "main";
    const t = { main: has.main === true, tip: has.tip ?? "b".repeat(40), defaultSet: has.main === true, name, issues: has.issues === true, issue: has.issue === true, pushes: [] as string[][], edits: [] as string[][], created: 0 };
    const handle = (file: string, args: string[]): ReturnType<typeof ok> | undefined => {
      if (file === "git" && args[0] === "ls-remote") return ok(t.main ? `${t.tip}\trefs/heads/${t.name}\n` : "");
      if (file === "git" && args[0] === "rev-parse") return ok(`${"b".repeat(40)}\n`);
      if (file === "git" && args.includes("push")) {
        t.pushes.push(args);
        t.main = true;
        t.defaultSet = true;
        t.tip = "b".repeat(40);
        return ok();
      }
      if (file !== "gh") return undefined;
      if (args[0] === "repo" && args[1] === "view") return ok(JSON.stringify({ hasIssuesEnabled: t.issues, defaultBranchRef: t.defaultSet ? { name: t.name } : null }));
      if (args[0] === "repo" && args[1] === "edit") {
        t.edits.push(args);
        if (args.includes("--default-branch")) t.defaultSet = true;
        else t.issues = true;
        return ok();
      }
      if (args[0] === "issue" && args[1] === "list") return ok(JSON.stringify(t.issue ? [{ number: 1 }] : []));
      if (args[0] === "issue" && args[1] === "create") {
        t.created += 1;
        t.issue = true;
        return ok("https://github.com/me/empty/issues/1\n");
      }
      return undefined;
    };
    return { state: t, handle };
  }

  function drill(gh: (args: string[]) => string, o: { startStep?: boolean; target?: ReturnType<typeof target>; failKill?: boolean; crashes?: number } = {}) {
    // `crashes` workers die on their own at once, before the one the drill kills.
    const crashes = o.crashes ?? 0;
    let stepped = false;
    const world = o.target ?? target();
    let release: (exit: { code: number | null; signal: string | null }) => void = () => undefined;
    const first = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      release = resolve;
    });
    return fakeIo(root, {
      env: { ...ENV, FRESH_BRANCH_WORKDIR: "/copy-clone" },
      exec: (file, args) => world.handle(file, args) ?? (file === "gh" ? ok(gh(args)) : ok()),
      worker: (n) => (n <= crashes ? { code: 1, signal: null } : n === crashes + 1 && o.startStep !== false ? first : { code: 0, signal: null }),
      onSleep: (_calls, io) => {
        if (stepped || io.started.length <= crashes) return;
        stepped = true;
        if (o.startStep !== false) appendFileSync(plugPaths().ledger, `${barStart}\n`);
        // A worker that dies on its own while the kill fails, so the night can end.
        if (o.failKill) release({ code: 1, signal: null });
      },
      onKill: () => {
        if (o.failKill) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
        release({ code: null, signal: "SIGKILL" });
      },
    });
  }

  const clean = (args: string[]): string => (args[0] === "api" ? "main\nport/7311\n" : '[{"number":1,"headRefName":"port/7311","state":"OPEN"}]');

  it("kills the worker when the step starts, restarts it and reads zero repeats from GitHub", async () => {
    const io = drill(clean);
    expect(await runCli(plugArgs, io)).toBe(0);
    expect(io.killed).toEqual([{ pid: 1001, signal: "SIGKILL" }]);
    const witness = readFileSync(plugPaths().witness, "utf8");
    expect(JSON.parse(witness)).toMatchObject({ pid: 1001, step: "push", signal: "SIGKILL", killed: true });
    expect(readFileSync(plugPaths().workerPid, "utf8")).toBe("1002\n");
    expect(io.started).toHaveLength(2);
    // Git pushes to and reads the target by its URL, not the copy's origin.
    expect(io.started[0]!.env).toMatchObject({ FRESH_BRANCH_ROOT: join(root, "plug"), FRESH_BRANCH_WORKDIR: "/copy-clone", FRESH_BRANCH_REMOTE: "https://github.com/me/empty.git" });
    expect(io.started[0]!.args).toEqual(expect.arrayContaining(["--only-pr", "7311", "--copy", "me/empty", "--issue", "1"]));
    const text = io.outs.join("\n");
    expect(text).toContain("Killed at push at");
    expect(text).toContain("1 port branches, 1 pull requests, 0 merged");
    expect(text).toContain("Repeated after the resume: branches 0, pull requests 0, merges 0. Expected 0.");
    expect(text).toContain("No SonarQube step");
  });

  it("reports the restart that followed its own kill, not the one after an earlier crash", async () => {
    const io = drill(clean, { crashes: 1 });
    expect(await runCli(plugArgs, io)).toBe(0);
    expect(io.killed).toEqual([{ pid: 1002, signal: "SIGKILL" }]);
    expect(io.started).toHaveLength(3);
    expect(io.outs.join("\n")).toMatch(/The worker 1002 that the drill killed was back after \d+ seconds\./);
    expect(io.outs.join("\n")).not.toContain("The worker 1001 that the drill killed");
  });

  it("fails with a sentence when the supervisor had used its restarts on crashes and the killed worker was not started again", async () => {
    const io = drill(clean, { crashes: 3 });
    expect(await runCli(plugArgs, io)).toBe(1);
    expect(io.killed).toEqual([{ pid: 1004, signal: "SIGKILL" }]);
    expect(io.started).toHaveLength(4);
    expect(io.outs.join("\n")).toContain("The worker 1004 was not started again after the kill, so the drill failed (the supervisor had already used its restarts).");
    expect(io.outs.join("\n")).not.toContain("was back after");
  });

  it("makes an empty target ready first: pushes the pin as main once, turns issues on, makes the decision issue, and repeats none of it", async () => {
    const world = target({});
    const io = drill(clean, { target: world });
    expect(await runCli(plugArgs, io)).toBe(0);
    const { state } = world;
    expect(state.pushes).toEqual([["-c", "core.hooksPath=/dev/null", "push", "https://github.com/me/empty.git", `${"b".repeat(40)}:refs/heads/main`]]);
    expect(state.pushes.flat()).not.toContain("--force");
    // The first push makes main the default branch: no repository setting is changed for it.
    expect(state.edits).toEqual([["repo", "edit", "me/empty", "--enable-issues"]]);
    expect(state.created).toBe(1);
    expect(io.outs.join("\n")).toContain("had no main branch, so the pin commit 08e038d was pushed as main.");
    expect(io.outs.join("\n")).toContain("that first push made main its default branch.");
    // The same target a second time: each step looks and finds its work done.
    const again = fakeIo(root, { env: ENV, exec: (file, args) => world.handle(file, args) ?? ok() });
    const done = await prepareDrillTarget(again, "me/empty", "08e038d");
    expect(done.issue).toBe(1);
    expect(done.said).toEqual(["me/empty already has the pin commit 08e038d on main, so nothing was pushed.", "Issues are already on for me/empty, so nothing was changed.", "Issue 1 already exists on me/empty, so none was made."]);
    expect([state.pushes.length, state.edits.length, state.created]).toEqual([1, 1, 1]);
  });

  it("uses the default branch GitHub names when it already holds the pin, and pushes and edits nothing for it", async () => {
    const world = target({ main: true, issues: true, issue: true, defaultBranch: "trunk" });
    world.state.defaultSet = true;
    const io = fakeIo(root, { env: ENV, exec: (file, args) => world.handle(file, args) ?? ok() });
    const first = await prepareDrillTarget(io, "me/empty", "08e038d");
    expect(world.state.pushes).toEqual([]);
    expect(world.state.edits).toEqual([]);
    expect(first.said[0]).toBe("me/empty already has the pin commit 08e038d on trunk, so nothing was pushed.");
  });

  it("stops when a non-empty repository's default branch does not hold the pin, and pushes and edits nothing", async () => {
    for (const branch of ["master", "develop"]) {
      const world = target({ main: true, issues: true, issue: true, defaultBranch: branch, tip: "c".repeat(40) });
      const io = fakeIo(root, { env: ENV, exec: (file, args) => world.handle(file, args) ?? ok() });
      await expect(prepareDrillTarget(io, "me/empty", "08e038d")).rejects.toThrow(`The drill needs an empty repository: me/empty has ${branch} already.`);
      expect(world.state.pushes).toEqual([]);
      expect(world.state.edits).toEqual([]);
      expect(world.state.created).toBe(0);
    }
  });

  it("leaves the pin on the default branch of an empty repository without calling gh repo edit for it", async () => {
    const world = target({});
    const io = fakeIo(root, { env: ENV, exec: (file, args) => world.handle(file, args) ?? ok() });
    await prepareDrillTarget(io, "me/empty", "08e038d");
    expect(world.state.pushes.map((a) => a.at(-1))).toEqual([`${"b".repeat(40)}:refs/heads/main`]);
    expect(world.state.edits.flat()).not.toContain("--default-branch");
    expect(world.state.defaultSet).toBe(true);
  });

  it("fails plainly when GitHub names no issue it made, or git cannot read the target", async () => {
    const world = target({ main: true, issues: true });
    const odd = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "issue" && args[1] === "create" ? ok("done") : (world.handle(file, args) ?? ok())) });
    await expect(prepareDrillTarget(odd, "me/empty", "08e038d")).rejects.toThrow("did not say which issue it made");
    const broken = fakeIo(root, { env: ENV, exec: (file) => (file === "git" ? fail(128, "fatal: no such repository") : ok()) });
    await expect(prepareDrillTarget(broken, "me/empty", "08e038d")).rejects.toThrow("failed with code 128");
  });

  it("exits 1 when GitHub shows a repeated pull request", async () => {
    const io = drill((args) => (args[0] === "api" ? "port/7311\n" : '[{"headRefName":"port/7311","state":"OPEN"},{"headRefName":"port/7311","state":"MERGED"}]'));
    expect(await runCli(plugArgs, io)).toBe(1);
    expect(io.outs.join("\n")).toContain("pull requests 1");
  });

  it("says the plug was not pulled when the kill cannot be made, and reads nothing from GitHub", async () => {
    const io = drill(clean, { failKill: true });
    expect(await runCli(plugArgs, io)).toBe(1);
    expect(JSON.parse(readFileSync(plugPaths().witness, "utf8"))).toMatchObject({ pid: 1001, killed: false, reason: "the system did not let the worker 1001 be killed" });
    expect(io.outs.at(-1)).toContain("The plug was not pulled: the system did not let the worker 1001 be killed.");
    expect(io.execCalls.some((c) => c.file === "gh" && c.args[0] === "pr")).toBe(false);
  });

  it("says nothing was killed when the step never starts", async () => {
    const io = drill(clean, { startStep: false });
    expect(await runCli(plugArgs, io)).toBe(1);
    expect(io.killed).toEqual([]);
    expect(io.outs.at(-1)).toContain("did not start within 5 minutes");
  });

  it("asks for the pin through the environment", async () => {
    const noPin = fakeIo(root, { env: { FRESH_BRANCH_COPY: "me/empty" } });
    expect(await runCli(plugArgs, noPin)).toBe(2);
    expect(noPin.errs[0]).toContain("pin is not named");
  });

  it("counts repeats from the lists GitHub gives", async () => {
    const io = fakeIo(root, { exec: (_f, args) => ok(args[0] === "api" ? "port/1\nport/1\nmain\n" : '[{"headRefName":"port/1","state":"MERGED"},{"headRefName":"port/1","state":"MERGED"}]') });
    expect(await readPlugCounts(io, "a/b")).toEqual({ branches: 2, pullRequests: 2, merged: 2, repeatedBranches: 1, repeatedPullRequests: 1, repeatedMerges: 1 });
    await expect(readPlugCounts(fakeIo(root, { exec: () => fail(1, "HTTP 401") }), "a/b")).rejects.toThrow("GitHub could not be read: HTTP 401");
  });
});

describe("the program", () => {
  it("prints the usage for help and exits 0", async () => {
    const io = fakeIo(root);
    expect(await runCli(["help"], io)).toBe(0);
    expect(io.outs).toEqual([USAGE]);
  });

  it("prints the problem and the usage for a bad command and exits 2", async () => {
    const io = fakeIo(root);
    expect(await runCli(["dance"], io)).toBe(2);
    expect(io.errs).toEqual([expect.stringContaining("not one this program has"), USAGE]);
  });

  it("exits 1 with the words of an unexpected failure", async () => {
    const io = fakeIo(root, { exec: () => fail(1, "HTTP 401"), env: ENV, worker: () => ({ code: 0, signal: null }) });
    expect(await runCli(["verify", "5"], io)).toBe(2); // no run folder yet
    const paths = runPaths(root, DATE);
    mkdirSync(paths.dir, { recursive: true });
    writeJson(paths.info, INFO);
    expect(await runCli(["verify", "5"], io)).toBe(1);
    expect(io.errs.at(-1)).toContain("git diff --name-only failed");
  });
});
