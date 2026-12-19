import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  adoptable,
  backgroundedCommand,
  buildArgs,
  classify,
  cleanTirionStorage,
  journalKey,
  parseJsonl,
  resetTimeOf,
  runTirion,
  shellRules,
  stoppedByOwnCheck,
  storageCleanArgs,
  TIRION_PROGRAM,
  type TirionJob,
  type TirionResult,
} from "../src/tirion.js";
import { parseVerdict } from "../src/crew.js";
import { isoAfterReset } from "../src/tirion.js";
import { grows } from "./fast.js";

describe("the reset time in a message", () => {
  it("is read after 'reset' or 'resets' with at most 20 other characters between, as before", () => {
    expect(resetTimeOf({ message: "Limit hit; it resets at 2026-12-21T23:00:00+05:30." })).toBe(Date.parse("2026-12-21T23:00:00+05:30"));
    expect(isoAfterReset(`reset${" ".repeat(20)}2026-12-21t23:00z`)).toBe("2026-12-21t23:00z");
    expect(isoAfterReset(`reset${" ".repeat(21)}2026-12-21T23:00Z`)).toBeUndefined();
    expect(isoAfterReset(`RESETS${" ".repeat(20)}2026-12-21T23:00:01.5Z`)).toBe("2026-12-21T23:00:01.5Z");
    expect(isoAfterReset(`resets${" ".repeat(21)}2026-12-21T23:00Z`)).toBeUndefined();
    expect(isoAfterReset("reset 1 then reset at 2026-12-21T23:00Z")).toBe("2026-12-21T23:00Z");
    expect(isoAfterReset(`reset ${"x".repeat(30)} reset 2026-12-21T23:00Z`)).toBe("2026-12-21T23:00Z");
    expect(isoAfterReset("reset at 2026-12-21")).toBeUndefined();
  });

  it("is quick on a long run of the word or of digits after it", () => {
    const value = grows((n) => [isoAfterReset("reset".repeat(n)), isoAfterReset(`reset ${"1".repeat(n)}`), resetTimeOf({ message: `resets${" 2026-12-21".repeat(n)}` })]);
    expect(value).toEqual([undefined, undefined, null]);
  });
});
import type { JournalEntry, JournalStore } from "../src/journal.js";

describe("clearing Tirion's code index", () => {
  it("names the same program as the runs do", () => {
    expect(buildArgs(job).argv[0]).toBe(TIRION_PROGRAM);
  });

  it("builds the one-workspace and the all-workspaces command", () => {
    expect(storageCleanArgs("workspace")).toEqual(["storage", "clean", "--class", "derived", "--yes"]);
    expect(storageCleanArgs("all-workspaces")).toEqual(["storage", "clean", "--class", "derived", "--all-workspaces", "--yes"]);
  });

  it("runs it in the given directory and says nothing when it succeeds", async () => {
    const calls: unknown[][] = [];
    const logs: string[] = [];
    const ok = await cleanTirionStorage(async (...args) => (calls.push(args), { code: 0, stdout: "" }), "/wt/pr-1", "workspace", (l) => logs.push(l));
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 3)).toEqual(["tirion", ["storage", "clean", "--class", "derived", "--yes"], "/wt/pr-1"]);
    expect(logs).toEqual([]);
  });

  it("logs one sentence for a failed exit, with or without a reason", async () => {
    const logs: string[] = [];
    expect(await cleanTirionStorage(async () => ({ code: 3, stdout: "", stderr: "Locked.\nMore." }), "/wt/a", "workspace", (l) => logs.push(l))).toBe(false);
    expect(await cleanTirionStorage(async () => ({ code: 127, stdout: "" }), "/work", "all-workspaces", (l) => logs.push(l))).toBe(false);
    expect(logs).toEqual([
      "Tirion's code index for /wt/a could not be cleared: the clean command failed with exit code 3. Locked.",
      "Tirion's idle code indexes could not be cleared: the clean command failed with exit code 127.",
    ]);
  });

  it("logs a runner that throws, and stays silent without a log", async () => {
    const logs: string[] = [];
    expect(await cleanTirionStorage(async () => Promise.reject(new Error("Spawn failed.")), "/wt/a", "workspace", (l) => logs.push(l))).toBe(false);
    expect(await cleanTirionStorage(async () => Promise.reject("odd"), "/wt/a", "workspace")).toBe(false);
    expect(logs).toEqual(["Tirion's code index for /wt/a could not be cleared. Spawn failed."]);
  });
});

const job: TirionJob = {
  mode: "build",
  promptFile: "/tmp/prompt.md",
  model: "claude-sonnet-5-5",
  timeoutSec: 1800,
  sandbox: "best-effort",
};

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function result(overrides: Partial<TirionResult> = {}): TirionResult {
  return {
    sessionId: "ses_x",
    outcome: "completed",
    failure: null,
    toolCalls: 0,
    finalText: "",
    usage: null,
    startedAt: null,
    endedAt: null,
    ...overrides,
  };
}

describe("the Claude window reset time", () => {
  it("reads a reset field or an ISO time in the message, else none", () => {
    expect(resetTimeOf({ reset_at: "2026-12-21T23:00:00+05:30" })).toBe(Date.parse("2026-12-21T23:00:00+05:30"));
    expect(resetTimeOf({ resets_at: 1_766_336_400 })).toBe(1_766_336_400_000);
    expect(resetTimeOf({ reset_unix_ms: 1_766_336_400_000 })).toBe(1_766_336_400_000);
    expect(resetTimeOf({ message: "Usage limit reached; resets at 2026-12-21T17:30:00Z." })).toBe(Date.parse("2026-12-21T17:30:00Z"));
    expect(resetTimeOf({ message: "Usage limit reached.", reset_at: "soon" })).toBeNull();
  });

  it("is carried on the parsed result of a window-limit failure", () => {
    const text = JSON.stringify({ type: "failed", ts_unix_ms: 1, data: { message: "Usage limit reached.", reset_at: "2026-12-21T17:30:00Z" } });
    const parsed = parseJsonl(text);
    expect(classify(parsed)).toBe("window_limit");
    expect(parsed.resetAt).toBe(Date.parse("2026-12-21T17:30:00Z"));
    expect(parseJsonl(JSON.stringify({ type: "failed", data: { message: "x" } })).resetAt).toBeUndefined();
  });
});

describe("buildArgs", () => {
  it("builds the argv and the environment additions", () => {
    const { argv, env } = buildArgs(job);
    expect(argv).toEqual([
      "tirion", "--prompt", "@/tmp/prompt.md", "--mode", "build", "--access", "workspace",
      "--shell-sandbox", "best-effort", "--prompt-permission-mode", "allow-and-record",
      "--format", "jsonl", "--timeout", "1800",
    ]);
    expect(env).toEqual({
      TIRION_BUILD_PROVIDER_PROFILE: "claude_code",
      TIRION_BUILD_BASE_MODEL: "claude-sonnet-5-5",
    });
  });

  it("passes ask mode and sandbox off through", () => {
    const { argv } = buildArgs({ ...job, mode: "ask", sandbox: "off" });
    expect(argv[argv.indexOf("--mode") + 1]).toBe("ask");
    expect(argv[argv.indexOf("--shell-sandbox") + 1]).toBe("off");
  });
});

describe("parseJsonl on real Tirion output", () => {
  it("reads text_delta events whose data is a plain string, so the verdict is not lost", () => {
    const r = parseJsonl(fixture("tirion-verdict-real.jsonl"));
    expect(r.outcome).toBe("completed");
    expect(r.finalText).toMatch(/VERDICT: NEEDS_DECISION\s*$/m);
    expect(r.finalText).toMatch(/^REASON: .+/m);
    expect(parseVerdict(r.finalText)).toMatchObject({ verdict: "NEEDS_DECISION" });
    expect(parseVerdict(r.finalText).reason).not.toBe("");
    expect(classify(r)).toBe("ok");
  });

  it("still reads the older form with the text in data.text, and mixes the two", () => {
    const text = [JSON.stringify({ type: "text_delta", data: "a " }), JSON.stringify({ type: "text_delta", data: { text: "b " } }), JSON.stringify({ type: "text_delta", data: 7 })].join("\n");
    expect(parseJsonl(text).finalText).toBe("a b ");
  });
});

describe("parseJsonl", () => {
  it("reads a provider failure", () => {
    const r = parseJsonl(fixture("tirion-provider-dropped.jsonl"));
    expect(r.sessionId).toBe("ses_drop01");
    expect(r.outcome).toBe("failed");
    expect(r.failure).toContain("Claude Code stopped before it answered");
    expect(r.toolCalls).toBe(1);
    expect(r.finalText).toBe("Reading the moved file");
    expect(r.usage).toBeNull();
    expect(r.startedAt).toBe(1766321363000);
    expect(r.endedAt).toBe(1766321368000);
  });

  it("reads a successful run", () => {
    const r = parseJsonl(fixture("tirion-completed.jsonl"));
    expect(r.sessionId).toBe("ses_ok02");
    expect(r.outcome).toBe("completed");
    expect(r.failure).toBeNull();
    expect(r.toolCalls).toBe(2);
    expect(r.finalText).toBe("VALID_TO_PORT. The bug survives the rewrite.");
    expect(r.usage).toEqual({ inputTokens: 1200, outputTokens: 340 });
    expect(r.endedAt).toBe(1766321406000);
  });

  it("is tolerant of empty, odd and unknown input", () => {
    const r = parseJsonl('\n[1,2]\n"text"\n{"type":"mystery","data":5}\n{"data":{}}\n');
    expect(r.outcome).toBe("unknown");
    expect(r.sessionId).toBeNull();
    expect(r.toolCalls).toBe(0);
    expect(parseJsonl("")).toEqual(result({ sessionId: null, outcome: "unknown", toolCalls: 0 }));
  });

  it("treats a failed event with no outcome as failed, and a bare failure as a sentence", () => {
    expect(parseJsonl('{"type":"failed","data":{"message":"Boom."}}').outcome).toBe("failed");
    const bare = parseJsonl('{"type":"failed","data":{}}');
    expect(bare.failure).toBe("Tirion reported a failure.");
  });

  it("maps outcome statuses and keeps the earliest and latest times", () => {
    const out = (status: string) => parseJsonl(`{"type":"run_outcome","data":{"outcome":{"status":"${status}"}}}`);
    expect(out("success").outcome).toBe("completed");
    expect(out("error").outcome).toBe("failed");
    expect(out("cancelled").outcome).toBe("incomplete");
    expect(out("weird").outcome).toBe("unknown");
    const timed = out("timed_out");
    expect(timed.outcome).toBe("incomplete");
    expect(timed.failure).toBe("Tirion timed out.");
    const times = parseJsonl('{"type":"x","ts_unix_ms":50}\n{"type":"x","ts_unix_ms":10}\n{"type":"x","ts_unix_ms":30}');
    expect([times.startedAt, times.endedAt]).toEqual([10, 50]);
  });

  it("reads the session id from the event when the data lacks it, and half a usage record", () => {
    const r = parseJsonl(
      '{"type":"stream_header","session_id":"ses_top","data":{}}\n{"type":"session_usage","data":{"cost":{"output_tokens":7}}}',
    );
    expect(r.sessionId).toBe("ses_top");
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 7 });
  });
});

describe("classify", () => {
  it("calls a clean completed run ok", () => {
    expect(classify(parseJsonl(fixture("tirion-completed.jsonl")))).toBe("ok");
  });
  it("recognises a dropped provider", () => {
    expect(classify(parseJsonl(fixture("tirion-provider-dropped.jsonl")))).toBe("provider_dropped");
  });
  it("recognises a timeout", () => {
    expect(classify(result({ outcome: "incomplete", failure: "The run timed out after 1800 seconds." }))).toBe("timed_out");
    expect(classify(parseJsonl('{"type":"run_outcome","data":{"outcome":{"status":"timed_out"}}}'))).toBe("timed_out");
  });
  it("recognises a usage or rate limit", () => {
    expect(classify(result({ outcome: "failed", failure: "You have hit your usage limit." }))).toBe("window_limit");
    expect(classify(result({ outcome: "failed", failure: "Rate limit exceeded." }))).toBe("window_limit");
  });
  it("calls everything else failed", () => {
    expect(classify(result({ outcome: "failed", failure: "Something else broke." }))).toBe("failed");
    expect(classify(result({ outcome: "incomplete" }))).toBe("failed");
    expect(classify(result({ outcome: "unknown" }))).toBe("failed");
    expect(classify(result({ outcome: "completed", failure: "Late error." }))).toBe("failed");
  });
});

describe("stoppedByOwnCheck", () => {
  it("recognises the completion-recovery warning in Tirion's real error output, and nothing else", () => {
    expect(stoppedByOwnCheck(fixture("tirion-proof-check-stopped.err"))).toBe(true);
    expect(stoppedByOwnCheck("warning: stopped early because the model did not produce a usable result after retrying.")).toBe(false);
    expect(stoppedByOwnCheck("")).toBe(false);
  });

  it("comes back from runTirion with the error output the spawn kept", async () => {
    const job: TirionJob = { mode: "build", promptFile: "/p.md", model: "m", timeoutSec: 60, sandbox: "off" };
    const run = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 1, stdout: '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"recovery_exhausted"}}}', stderr: fixture("tirion-proof-check-stopped.err") }) });
    expect(run.classification).toBe("failed");
    expect(stoppedByOwnCheck(run.stderr)).toBe(true);
    const bare = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 0, stdout: "" }) });
    expect(bare.stderr).toBe("");
  });
});

describe("the shell call that ran past 120 seconds", () => {
  const log = fixture("pr_8183_6c8d62a_port_port-1.jsonl");
  const err = fixture("pr_8183_6c8d62a_port_port-1.jsonl.err");
  const COMMAND = "./node_modules/.bin/vitest run packages/conformance/src/flowchart packages/diagram-flowchart packages/diagram-agentflow packages/shared 2>&1 | tail -30; ./node_modules/.bin/tsc --noEmit -p packages/diagram-flowchart 2>&1 | tail -10";

  it("is read from the yield event's call id in the real log, with or without the error output", () => {
    expect(backgroundedCommand(log, err)).toBe(COMMAND);
    expect(backgroundedCommand(log, "")).toBe(COMMAND);
    const started = (command: string, id = "c") => JSON.stringify({ type: "tool_call_started", data: { call_id: id, name: "shell", arguments: { command } } });
    const read = JSON.stringify({ type: "tool_call_started", data: { call_id: "d", name: "read_slice", arguments: { path: "a.ts" } } });
    const yielded = (ms: number, id = "c") => JSON.stringify({ type: "tool_call_completed", data: { call_id: id, content: { status: "running", yield_time_ms: ms } } });
    const exited = (id: string) => JSON.stringify({ type: "tool_call_completed", data: { call_id: id, content: { status: "exited" } } });
    const stderr = "warning: session finalization is waiting for 1 background task (#24 shell running \u2014 shell yielded its task handle after 120000 ms and is still running)";
    // A yield of any length counts, and names the call that yielded, not the last one started.
    expect(backgroundedCommand([started("a"), yielded(10000)].join("\n"), "")).toBe("a");
    expect(backgroundedCommand([started("long", "a"), yielded(120000, "a"), started("quick", "b"), exited("b")].join("\r\n"), "")).toBe("long");
    expect(backgroundedCommand([started("a", "a"), started("b", "b"), yielded(120000, "b")].join("\n"), "")).toBe("b");
    // With no yield in the log, the error output says one yielded: the shell call that started and never came back.
    expect(backgroundedCommand([started("sleep 200"), read].join("\n"), stderr)).toBe("sleep 200");
    expect(backgroundedCommand([started("x", "x"), started("y", "y"), exited("y")].join("\n"), stderr)).toBe("x");
    // No yield, a yield whose call named no command, a log with no command, or text that is not JSON gives nothing.
    expect(backgroundedCommand(started("a"), "")).toBeNull();
    expect(backgroundedCommand([started("a", "a"), exited("a")].join("\n"), stderr)).toBeNull();
    expect(backgroundedCommand(yielded(120000), "")).toBeNull();
    expect(backgroundedCommand(`not json\n[1]\n{"type":"tool_call_started","data":{"call_id":"c","arguments":{"command":"  "}}}\n{"type":"x","data":{}}\n${yielded(120000)}\n\n`, "")).toBeNull();
    expect(backgroundedCommand("", "")).toBeNull();
  });

  it("names the capture command that yielded at 10000 ms in the real 7513 log before the session dropped", async () => {
    const out = fixture("pr_7513_6ce8daa_port_port-1.run10.jsonl");
    const stderr = fixture("pr_7513_6ce8daa_port_port-1.run10.jsonl.err");
    const capture = "cd /Users/akashkumar/fresh-branch-worktrees/pr-7513/packages/conformance && timeout 100 ../../node_modules/.bin/tsx --conditions=mermaid-source src/capture/cli.ts er 2>&1 | tail -10; git -C ../.. status --short";
    expect(backgroundedCommand(out, stderr)).toBe(capture);
    const job: TirionJob = { mode: "build", promptFile: "/p.md", model: "m", timeoutSec: 60, sandbox: "off" };
    const dropped = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 1, stdout: out, stderr }) });
    expect(dropped.classification).toBe("provider_dropped");
    expect(dropped.slowCommand).toBe(capture);
  });

  it("comes back from runTirion on a dropped session, and on no other", async () => {
    const job: TirionJob = { mode: "build", promptFile: "/p.md", model: "m", timeoutSec: 60, sandbox: "off" };
    const dropped = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 1, stdout: log, stderr: err }) });
    expect(dropped.classification).toBe("provider_dropped");
    expect(dropped.slowCommand).toBe(COMMAND);
    const plain = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 1, stdout: fixture("tirion-provider-dropped.jsonl") }) });
    expect(plain.classification).toBe("provider_dropped");
    expect(plain.slowCommand).toBeUndefined();
    const done = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 0, stdout: fixture("tirion-completed.jsonl"), stderr: err }) });
    expect(done.slowCommand).toBeUndefined();
  });
});

describe("shellRules", () => {
  it("for the port, repair and proof prompts keeps every command under 60 seconds and names the one check to run", () => {
    const text = shellRules("work");
    expect(text.startsWith("Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed.")).toBe(true);
    expect(text).toContain("Never use run_in_background");
    expect(text).toContain("never use sleep");
    expect(text).toContain("No network");
    expect(text).toContain("never commit");
    expect(text).not.toContain("8 seconds");
    expect(text).not.toContain("\n");
  });

  it("states every rule", () => {
    const text = shellRules();
    expect(text).toContain("8 seconds");
    expect(text).toContain("test command");
    expect(text).toContain("foreground");
    expect(text).toContain("Never use run_in_background");
    expect(text).toContain("never use sleep");
    expect(text).toContain("./node_modules/.bin/<tool>");
    expect(text).toContain("instead of pnpm exec");
    expect(text).toContain("No network");
    expect(text).toContain("never commit");
    expect(text).not.toContain("\n");
  });
});

describe("journal", () => {
  it("keys a call on item, leg and attempt", () => {
    expect(journalKey("pr:6100@08e038d", "porter", 2)).toBe("pr:6100@08e038d/porter/2");
  });
  it("adopts only a completed result with an intact worktree", () => {
    expect(adoptable(result(), true)).toBe(true);
    expect(adoptable(result(), false)).toBe(false);
    expect(adoptable(result({ outcome: "failed", failure: "x" }), true)).toBe(false);
    expect(adoptable(result({ outcome: "incomplete" }), true)).toBe(false);
    expect(adoptable(result({ failure: "late" }), true)).toBe(false);
  });
});

describe("runTirion", () => {
  it("spawns through the injected function and classifies the output", async () => {
    const calls: Array<{ argv: string[]; env: Record<string, string>; cwd: string }> = [];
    const run = await runTirion(job, {
      cwd: "/work/tree",
      spawn: async (argv, env, cwd) => {
        calls.push({ argv, env, cwd });
        return { code: 0, stdout: fixture("tirion-completed.jsonl") };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cwd).toBe("/work/tree");
    expect(calls[0]?.argv[0]).toBe("tirion");
    expect(calls[0]?.env.TIRION_BUILD_BASE_MODEL).toBe("claude-sonnet-5-5");
    expect(run.classification).toBe("ok");
    expect(run.code).toBe(0);
    expect(run.result.sessionId).toBe("ses_ok02");
  });

  it("writes the journal before the call, with the process id, and with the end when it is over", async () => {
    const writes: JournalEntry[] = [];
    const store: JournalStore = { write: (e) => void writes.push(e), list: () => [], logPath: () => "/state/tirion/x.jsonl" };
    const seen: Array<{ logPath: string | undefined; timeoutSec: number | undefined }> = [];
    const run = await runTirion(job, {
      cwd: "/work/tree",
      journal: { store, call: { item: "pr:1@abc", leg: "verdict", step: "propose", attempt: 2 }, now: () => new Date("2026-12-21T13:30:00Z") },
      spawn: async (_argv, _env, _cwd, hooks) => {
        seen.push({ logPath: hooks?.logPath, timeoutSec: hooks?.timeoutSec });
        expect(writes).toHaveLength(1);
        hooks?.started(4242);
        return { code: 0, stdout: fixture("tirion-completed.jsonl") };
      },
    });
    expect(run.classification).toBe("ok");
    expect(seen).toEqual([{ logPath: "/state/tirion/x.jsonl", timeoutSec: 1800 }]);
    expect(writes).toHaveLength(3);
    expect(writes[0]).toEqual({ key: "pr:1@abc/verdict/propose/2", item: "pr:1@abc", leg: "verdict", step: "propose", attempt: 2, pid: null, startedAt: "2026-12-21T13:30:00.000Z", worktree: "/work/tree", logPath: "/state/tirion/x.jsonl", model: "claude-sonnet-5-5", promptFile: "/tmp/prompt.md" });
    expect(writes[1]).toMatchObject({ pid: 4242 });
    expect(writes[1]!.endedAt).toBeUndefined();
    expect(writes[2]).toMatchObject({ pid: 4242, endedAt: "2026-12-21T13:30:00.000Z", exitCode: 0, classification: "ok" });
  });

  it("ends the journal entry as failed when Tirion cannot be started, and says why", async () => {
    const writes: JournalEntry[] = [];
    const store: JournalStore = { write: (e) => void writes.push(e), list: () => [], logPath: () => "/l" };
    const journal = { store, call: { item: "i", leg: "port", step: "port", attempt: 1 }, now: () => new Date(0) };
    await expect(runTirion(job, { cwd: "/w", journal, spawn: async () => { throw new Error("no tirion"); } })).rejects.toThrow("no tirion");
    expect(writes.at(-1)).toMatchObject({ classification: "failed", exitCode: null });
    expect(writes.at(-1)!.endedAt).toBeDefined();
  });

  it("passes the night's stop time to the spawn and says a run it stopped ended with the night", async () => {
    const seen: (number | undefined)[] = [];
    const store: JournalStore = { write: () => undefined, list: () => [], logPath: () => "/l.jsonl" };
    const journal = { store, call: { item: "i", leg: "verdict", step: "propose", attempt: 1, key: "k" }, now: () => new Date(0) };
    const stopped = await runTirion(job, {
      cwd: "/w",
      journal,
      stopAtMs: 42,
      spawn: async (_argv, _env, _cwd, hooks) => {
        seen.push(hooks?.stopAtMs);
        return { code: 143, stdout: "", timedOut: true, nightEnded: true };
      },
    });
    expect(seen).toEqual([42]);
    expect(stopped).toMatchObject({ classification: "timed_out", nightEnded: true });
    expect(stopped.result.failure).toBe("Tirion was stopped at the end of the night.");
    const plain = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 143, stdout: "", timedOut: true }) });
    expect(plain.nightEnded).toBeUndefined();
  });

  it("calls a run the watchdog stopped timed out, whatever its log says", async () => {
    const stopped = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 143, stdout: "", timedOut: true }) });
    expect(stopped.classification).toBe("timed_out");
    expect(stopped.result.failure).toContain("timed out");
    const cut = await runTirion(job, { cwd: "/w", spawn: async () => ({ code: 143, stdout: fixture("tirion-completed.jsonl"), timedOut: true }) });
    expect(cut.classification).toBe("timed_out");
  });

  it("reads a run_outcome with status ok as a completed run", () => {
    const text = JSON.stringify({ type: "run_outcome", data: { outcome: { status: "ok" } } });
    expect(parseJsonl(text).outcome).toBe("completed");
  });

  it("reports a dropped provider", async () => {
    const run = await runTirion(job, {
      cwd: "/w",
      spawn: async () => ({ code: 1, stdout: fixture("tirion-provider-dropped.jsonl") }),
    });
    expect(run.classification).toBe("provider_dropped");
    expect(run.code).toBe(1);
  });
});
