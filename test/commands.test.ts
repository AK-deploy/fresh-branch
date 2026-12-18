import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import { contextFor, dayLabel, endTime, istParts, judgeCommand, latestInfo, postReport, readPlugCounts, reportCommand, resolveInfo, runCli, verifyCommand, workerCommand, writeReport } from "../src/commands.js";
import { fileCheckpointStore, stateDir } from "../src/checkpoints.js";
import { fileJournal } from "../src/journal.js";
import { readLedger } from "../src/ledger.js";
import type { RunContext } from "../src/report.js";
import { summarise } from "../src/report.js";
import { readJson, runPaths, writeJson } from "../src/runFolder.js";
import type { RunInfo, SavedQueue } from "../src/runFolder.js";
import type { ReadBack } from "../src/queue.js";
import { readLastReport, writeLastReport } from "../src/lastReport.js";
import type { LastReport } from "../src/lastReport.js";
import { fail, fakeIo, ok } from "./fakeIo.js";

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const DATE = "2026-12-21";
const INFO: RunInfo = { date: DATE, copy: "fresh-branch/copy", upstream: "mermaid-js/mermaid", project: "fresh-branch_copy", issue: 1, pin: "08e038d" };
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
    expect(plain.items).toEqual([{ pr: 1, title: "T", diagramType: "gantt", openedDate: "2025-05-06" }]);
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
    expect(io.execCalls).toEqual([]);
  });

  it("builds the context from the saved queue when there is no context file", () => {
    const paths = seedSampleNight();
    rmSync(paths.context);
    expect(writeReport(paths, DATE).lines).toBeGreaterThan(100);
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
    writeLastReport(root, offered());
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

  it("does not say the token is missing when it is there, and does not write the first lines twice", async () => {
    const io = fakeIo(root, { env: { ...ENV, SONAR_TOKEN: "x" }, exec: quiet });
    await workerCommand(cmd, io);
    await workerCommand(cmd, io);
    expect(io.errs.join("\n")).not.toContain("SONAR_TOKEN");
    const lines = readLedger(readFileSync(runPaths(root, DATE).ledger, "utf8"));
    expect(lines.filter((l) => l.kind === "readback")).toHaveLength(1);
  });

  it("goes on with no ticks when the decision issue cannot be read", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "issue" ? fail(1, "no such issue") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(0);
    expect(io.errs.join("\n")).toContain("no box counts as ticked");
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
      io.processes = { alive: () => false, killGroup: () => undefined };
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(io.execCalls.some((c) => c.file === "tirion")).toBe(false);
      const lines = readLedger(readFileSync(paths.ledger, "utf8"));
      expect(lines.filter((l) => l.kind === "tirion.adopted")).toHaveLength(1);
      expect(lines.find((l) => l.kind === "verdict")!.sentence).toBe("7311: NEEDS_DECISION. Public API.");
    });

    it("waits for a Tirion that still runs, stops it after the wait, and then runs a new attempt", async () => {
      const { paths, wt } = leftBehind(null);
      let stopped = false;
      const signals: string[] = [];
      const io = fakeIo(root, { env: { ...ENV, FRESH_BRANCH_WORKTREES: wt, FRESH_BRANCH_ORPHAN_WAIT_MIN: "1" }, exec: (file) => (file === "tirion" ? ok(completed("VERDICT: NEEDS_DECISION\nREASON: Public API.")) : ok()), onSleep: () => undefined });
      io.processes = { alive: () => !stopped, killGroup: (_pid, signal) => void (signals.push(signal), (stopped = true)) };
      expect(await workerCommand(cmd, io)).toBe(0);
      expect(signals).toEqual(["SIGTERM"]);
      const lines = readLedger(readFileSync(paths.ledger, "utf8"));
      expect(lines.filter((l) => l.kind === "state").slice(0, 2).map((l) => l.data.state)).toEqual(["down", "idle"]);
      expect(lines.filter((l) => l.kind === "tirion.wasted")).toHaveLength(1);
      expect(lines.find((l) => l.kind === "verdict")).toBeDefined();
      expect(io.execCalls.filter((c) => c.file === "tirion")).toHaveLength(1);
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

  it("stops with exit code 1 when GitHub or git refuses the credentials at start-up", async () => {
    const io = fakeIo(root, { env: ENV, exec: (file, args) => (file === "gh" && args[0] === "auth" ? fail(1, "You are not logged into any GitHub hosts.") : quiet(file, args)) });
    expect(await workerCommand(cmd, io)).toBe(1);
    expect(io.errs.join("\n")).toContain("could not be used at start-up");
    const io2 = fakeIo(root, { env: ENV, exec: (file, args) => (file === "git" && args[0] === "ls-remote" ? fail(128, "Authentication failed") : quiet(file, args)) });
    expect(await workerCommand(cmd, io2)).toBe(1);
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
    expect(readFileSync(paths.report, "utf8")).toContain(world.body);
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
    // The body there is already the report, so the second look finds nothing to write.
    expect(await postReport(io, paths, INFO)).toEqual({ posted: false, sentence: "The report is already the body of issue 1, so nothing was written." });
    expect(world.edits).toHaveLength(1);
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

  it("passes the one pull request on, and exits 1 when the worker keeps dying", async () => {
    const io = fakeIo(root, { worker: () => ({ code: 1, signal: null }) });
    expect(await runCli([...args, "--only-pr", "7311"], io)).toBe(1);
    expect(io.started[0]!.args.slice(-2)).toEqual(["--only-pr", "7311"]);
    expect(io.started).toHaveLength(21);
    expect(io.outs.at(-1)).toContain("kept dying");
  });
});

describe("pull-the-plug", () => {
  const plugArgs = ["pull-the-plug", "--kill-at", "push", "--target", "me/empty", "--pr", "7311", "--minutes", "5"];
  const plugPaths = () => runPaths(join(root, "plug"), DATE);
  const barStart = JSON.stringify({ t: "2026-12-21T19:00:05+05:30", leg: "pr:7311@08e038d/port", superstep: 1, kind: "bar", role: "Gate", item: "pr:7311@08e038d", sentence: "Gate started push.", loud: false, data: { action: "start", step: "push" } });

  function drill(gh: (args: string[]) => string, o: { startStep?: boolean } = {}) {
    let release: (exit: { code: number | null; signal: string | null }) => void = () => undefined;
    const first = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      release = resolve;
    });
    return fakeIo(root, {
      env: { ...ENV, FRESH_BRANCH_WORKDIR: "/copy-clone" },
      exec: (file, args) => (file === "gh" ? ok(gh(args)) : ok()),
      worker: (n) => (n === 1 && o.startStep !== false ? first : { code: 0, signal: null }),
      onSleep: (calls) => {
        if (calls === 1 && o.startStep !== false) appendFileSync(plugPaths().ledger, `${barStart}\n`);
      },
      onKill: () => release({ code: null, signal: "SIGKILL" }),
    });
  }

  const clean = (args: string[]): string => (args[0] === "api" ? "main\nport/7311\n" : '[{"number":1,"headRefName":"port/7311","state":"OPEN"}]');

  it("kills the worker when the step starts, restarts it and reads zero repeats from GitHub", async () => {
    const io = drill(clean);
    expect(await runCli(plugArgs, io)).toBe(0);
    expect(io.killed).toEqual([{ pid: 1001, signal: "SIGKILL" }]);
    const witness = readFileSync(plugPaths().witness, "utf8");
    expect(JSON.parse(witness)).toMatchObject({ pid: 1001, step: "push", signal: "SIGKILL" });
    expect(io.started).toHaveLength(2);
    expect(io.started[0]!.env).toMatchObject({ FRESH_BRANCH_ROOT: join(root, "plug"), FRESH_BRANCH_WORKDIR: "/copy-clone" });
    expect(io.started[0]!.args).toEqual(expect.arrayContaining(["--only-pr", "7311", "--copy", "me/empty", "--issue", "1"]));
    const text = io.outs.join("\n");
    expect(text).toContain("Killed at push at");
    expect(text).toContain("1 port branches, 1 pull requests, 0 merged");
    expect(text).toContain("Repeated after the resume: branches 0, pull requests 0, merges 0. Expected 0.");
    expect(text).toContain("No SonarQube step");
  });

  it("exits 1 when GitHub shows a repeated pull request", async () => {
    const io = drill((args) => (args[0] === "api" ? "port/7311\n" : '[{"headRefName":"port/7311","state":"OPEN"},{"headRefName":"port/7311","state":"MERGED"}]'));
    expect(await runCli(plugArgs, io)).toBe(1);
    expect(io.outs.join("\n")).toContain("pull requests 1");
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
