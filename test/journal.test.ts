import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adoptionKey, fileJournal, journalFileName } from "../src/journal.js";
import type { JournalEntry } from "../src/journal.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fb-journal-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const call = { item: "pr:7311@08e038d", leg: "verdict", step: "propose", attempt: 2 };

function entry(over: Partial<JournalEntry> = {}): JournalEntry {
  return { ...call, key: "pr:7311@08e038d/verdict/propose/2", pid: 4242, startedAt: "2026-12-21T13:30:00.000Z", worktree: "/wt/pr-7311-verdict", logPath: "/x.jsonl", model: "claude-sonnet-5-5", promptFile: "/p.md", ...over };
}

describe("the Tirion journal", () => {
  it("names a file after the leg key and the attempt, and a step without its attempt", () => {
    expect(journalFileName(call)).toBe("pr_7311_08e038d_verdict_propose-2.json");
    expect(adoptionKey(call)).toBe("pr:7311@08e038d/verdict/propose");
  });

  it("writes an entry as a file and gives it back, whole and replaced by the next write", () => {
    const journal = fileJournal(join(dir, "state", "tirion"));
    journal.write(entry({ pid: null }));
    journal.write(entry());
    journal.write(entry({ endedAt: "2026-12-21T13:50:00.000Z", exitCode: 0, classification: "ok" }));
    expect(readdirSync(join(dir, "state", "tirion"))).toEqual(["pr_7311_08e038d_verdict_propose-2.json"]);
    expect(journal.list()).toEqual([entry({ endedAt: "2026-12-21T13:50:00.000Z", exitCode: 0, classification: "ok" })]);
  });

  it("lists the oldest start first, and skips logs, temporary files and files that are not entries", () => {
    const folder = join(dir, "t");
    const journal = fileJournal(folder);
    journal.write(entry({ attempt: 3, key: "k3", startedAt: "2026-12-21T14:00:00.000Z" }));
    journal.write(entry({ attempt: 1, key: "k1", startedAt: "2026-12-21T13:00:00.000Z" }));
    writeFileSync(journal.logPath(call), "{}\n");
    writeFileSync(join(folder, "broken.json"), "{ not json");
    writeFileSync(join(folder, "other.json"), JSON.stringify({ hello: 1 }));
    writeFileSync(join(folder, "half.json.123.tmp"), "{");
    expect(journal.list().map((e) => e.key)).toEqual(["k1", "k3"]);
  });

  it("puts the log next to the entry, with the same name", () => {
    mkdirSync(join(dir, "a"));
    const journal = fileJournal(join(dir, "a"));
    expect(basename(journal.logPath(call))).toBe("pr_7311_08e038d_verdict_propose-2.jsonl");
  });
});
