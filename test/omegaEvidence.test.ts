import { describe, expect, it } from "vitest";
import { evidenceFileName, legRunsOf, omegaBinary, writeEvidence } from "../src/omegaEvidence.js";
import type { EvidenceDeps } from "../src/omegaEvidence.js";
import { LONG, growsAsync } from "./fast.js";
import type { ExecResult } from "../src/realDeps.js";

const LEG = "pr:7311@08e038d/port";

function harness(answer: (args: string[]) => ExecResult) {
  const calls: { file: string; args: string[]; timeoutMs?: number }[] = [];
  const files = new Map<string, string>();
  const made: string[] = [];
  const logs: string[] = [];
  const deps: EvidenceDeps = {
    exec: async (file, args, opts) => {
      calls.push({ file, args, timeoutMs: opts?.timeoutMs });
      return answer(args);
    },
    makeDir: (dir) => void made.push(dir),
    writeFile: (path, text) => void files.set(path, text),
    log: (line) => void logs.push(line),
  };
  return { deps, calls, files, made, logs };
}

const good = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });

describe("omegaBinary", () => {
  it("is omega on the PATH unless FRESH_BRANCH_OMEGA names another", () => {
    expect(omegaBinary({})).toBe("omega");
    expect(omegaBinary({ FRESH_BRANCH_OMEGA: "  " })).toBe("omega");
    expect(omegaBinary({ FRESH_BRANCH_OMEGA: "/opt/omega/bin/omega" })).toBe("/opt/omega/bin/omega");
  });
});

describe("evidenceFileName", () => {
  it("replaces every slash of the leg id with an underscore", () => {
    expect(evidenceFileName(LEG)).toBe("pr:7311@08e038d_port.json");
    expect(evidenceFileName("pr:1@abc1234/gate-2")).toBe("pr:1@abc1234_gate-2.json");
  });
});

describe("legRunsOf", () => {
  it("lists each leg of the ledger once, with its last Omega run, and none of the run's own lines", () => {
    const lines = [{ leg: "run" }, { leg: LEG }, { leg: LEG }, { leg: "pr:7311@08e038d/verdict" }, { leg: "pr:9@08e038d/port" }];
    const records = [
      { legId: LEG, omegaRuns: ["workflow_run_a", "workflow_run_b"] },
      { legId: "pr:7311@08e038d/verdict" },
      { legId: "pr:5@08e038d/port", omegaRuns: ["workflow_run_other"] },
    ];
    expect(legRunsOf(lines, records)).toEqual([
      { legId: LEG, runId: "workflow_run_b" },
      { legId: "pr:7311@08e038d/verdict", runId: null },
      { legId: "pr:9@08e038d/port", runId: null },
    ]);
  });
});

describe("writeEvidence", () => {
  const job = { omega: "omega", runStorePath: "/state/omega/runs.json", outDir: "/runs/2026-12-21/omega" };

  it("runs omega workflow evidence for each leg run and writes what it printed", async () => {
    const h = harness((args) => good(`{"runId":"${args[2]}"}`));
    const done = await writeEvidence(h.deps, { ...job, omega: "/x/omega", timeoutMs: 5000, legs: [{ legId: LEG, runId: "workflow_run_b" }, { legId: "pr:1@abc1234/verdict", runId: "workflow_run_c" }] });
    expect(h.calls).toEqual([
      { file: "/x/omega", args: ["workflow", "evidence", "workflow_run_b", "--run-store", "/state/omega/runs.json", "--json"], timeoutMs: 5000 },
      { file: "/x/omega", args: ["workflow", "evidence", "workflow_run_c", "--run-store", "/state/omega/runs.json", "--json"], timeoutMs: 5000 },
    ]);
    expect(h.made).toEqual([job.outDir]);
    expect(h.files.get(`${job.outDir}/pr:7311@08e038d_port.json`)).toBe('{"runId":"workflow_run_b"}\n');
    expect(done.written).toEqual([`${job.outDir}/pr:7311@08e038d_port.json`, `${job.outDir}/pr:1@abc1234_verdict.json`]);
    expect(done.failed).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it("keeps a newline it was given and passes no time-out when none is set", async () => {
    const h = harness(() => good("{}\n"));
    await writeEvidence(h.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
    expect([...h.files.values()]).toEqual(["{}\n"]);
    expect(h.calls[0]!.timeoutMs).toBeUndefined();
  });

  it("writes one sentence to the log for a run it cannot read and goes on with the next", async () => {
    const h = harness((args) => (args[2] === "bad" ? { code: 1, stdout: "", stderr: "Workflow run bad was not found.\nmore" } : good("{}")));
    const done = await writeEvidence(h.deps, { ...job, legs: [{ legId: LEG, runId: "bad" }, { legId: "pr:1@abc1234/verdict", runId: "ok" }] });
    expect(h.logs).toEqual([`Omega evidence for the leg ${LEG} could not be read: Workflow run bad was not found.`]);
    expect(done).toEqual({ written: [`${job.outDir}/pr:1@abc1234_verdict.json`], failed: [LEG] });
  });

  it("says what happened when the command gives no words, or the program is missing", async () => {
    const silent = harness(() => ({ code: 3, stdout: "", stderr: "" }));
    await writeEvidence(silent.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
    expect(silent.logs).toEqual([`Omega evidence for the leg ${LEG} could not be read: the command ended with code 3.`]);
    const missing = harness(() => ({ code: 127, stdout: "", stderr: "omega was not found." }));
    await writeEvidence(missing.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
    expect(missing.logs[0]).toContain("omega was not found.");
  });

  it("names a leg that has no Omega run without running the command", async () => {
    const h = harness(() => good("{}"));
    const done = await writeEvidence(h.deps, { ...job, legs: [{ legId: LEG, runId: null }] });
    expect(h.calls).toEqual([]);
    expect(h.logs).toEqual([`Omega has no saved run for the leg ${LEG}, so no evidence was written for it.`]);
    expect(done.failed).toEqual([LEG]);
  });

  it("logs a file it cannot write and goes on", async () => {
    const h = harness(() => good("{}"));
    h.deps.writeFile = () => {
      throw new Error("disk full.");
    };
    const done = await writeEvidence(h.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
    expect(h.logs).toEqual([`Omega evidence for the leg ${LEG} could not be written to ${job.outDir}/pr:7311@08e038d_port.json: disk full.`]);
    expect(done).toEqual({ written: [], failed: [LEG] });
  });

  it("is quick on an error with a long run of spaces and full stops inside it", async () => {
    const whyOf = (n: number): string => `Bad${" .".repeat(n)}x`;
    const readLogs = await growsAsync(async (n) => {
      const h = harness(() => ({ code: 1, stdout: "", stderr: whyOf(n) }));
      await writeEvidence(h.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
      return h.logs;
    });
    expect(readLogs).toEqual([`Omega evidence for the leg ${LEG} could not be read: ${whyOf(LONG)}.`]);
    const writeLogs = await growsAsync(async (n) => {
      const w = harness(() => good("{}"));
      w.deps.writeFile = () => {
        throw new Error(whyOf(n));
      };
      await writeEvidence(w.deps, { ...job, legs: [{ legId: LEG, runId: "r" }] });
      return w.logs;
    });
    expect(writeLogs[0]).toMatch(/x\.$/);
  });

  it("does nothing, and makes no folder, when the night had no legs", async () => {
    const h = harness(() => good("{}"));
    expect(await writeEvidence(h.deps, { ...job, legs: [] })).toEqual({ written: [], failed: [] });
    expect(h.made).toEqual([]);
  });
});
