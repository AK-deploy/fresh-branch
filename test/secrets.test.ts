import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SECRET_PATTERNS, hitSentence, scanFolder, scanText } from "../src/secrets.js";

// The fake secrets are put together here, so this file is not itself a hit for any scanner that reads the repository.
const body = (n: number): string => "a1B2c3D4".repeat(Math.ceil(n / 8)).slice(0, n);
const SECRETS: Record<string, string> = {
  "a GitHub token (ghp)": `ghp${"_"}${body(36)}`,
  "a GitHub token (gho)": `gho${"_"}${body(36)}`,
  "a GitHub token (fine-grained)": `github_pat${"_"}${body(40)}`,
  "a SonarQube token (sqp)": `sqp${"_"}${body(40)}`,
  "a SonarQube token (squ)": `squ${"_"}${body(40)}`,
  "a SonarQube token (sqa)": `sqa${"_"}${body(40)}`,
  "an Anthropic key": `sk${"-"}ant${"-"}api03-${body(30)}`,
  "an AWS access key": `AK${"IA"}${"ABCDEFGH12345678"}`,
  "a private key": `${"-----"}BEGIN RSA PRIVATE KEY${"-----"}`,
};

describe("scanText", () => {
  it.each(Object.entries(SECRETS))("finds %s, on its line, without keeping its value", (_name, secret) => {
    const hits = scanText("notes.md", `first line\nthe key is ${secret} here\nlast line`);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ file: "notes.md", line: 2 });
    expect(JSON.stringify(hits)).not.toContain(secret);
    expect(hitSentence(hits[0]!)).not.toContain(secret);
  });

  it("does not count an AWS prefix with too few characters, or plain text", () => {
    expect(scanText("a", `AK${"IA"}SHORT`)).toEqual([]);
    expect(scanText("a", "Nothing here. The token comes from the environment.\n")).toEqual([]);
    expect(scanText("a", "")).toEqual([]);
  });

  it("gives one hit for a kind on a line, and one for each kind", () => {
    const line = `${SECRETS["a GitHub token (ghp)"]} ${SECRETS["a GitHub token (gho)"]}`;
    expect(scanText("a", line)).toHaveLength(1);
    expect(scanText("a", `${line} ${SECRETS["an Anthropic key"]}`).map((h) => h.kind).sort()).toEqual(["a GitHub token", "an Anthropic key"]);
  });

  it("names every pattern's kind in words that are not themselves a pattern", () => {
    const sentence = hitSentence({ file: "run.log", line: 4, kind: "a GitHub token" });
    expect(sentence).toBe("Secret scan: run.log line 4 looks like a GitHub token.");
    expect(scanText("run.log", sentence)).toEqual([]);
    for (const { kind } of SECRET_PATTERNS) expect(scanText("run.log", hitSentence({ file: "f", line: 1, kind }))).toEqual([]);
  });
});

describe("scanFolder", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fresh-branch-scan-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads every file, folders inside the run folder included, and lists the hits in file order", () => {
    mkdirSync(join(dir, "prompts", "pr-1"), { recursive: true });
    writeFileSync(join(dir, "ledger.jsonl"), "{}\n");
    writeFileSync(join(dir, "run.log"), `one\ntwo\n${SECRETS["a SonarQube token (sqp)"]}\n`);
    writeFileSync(join(dir, "prompts", "pr-1", "verdict.md"), `${SECRETS["an Anthropic key"]}\n`);
    expect(scanFolder(dir)).toEqual([
      { file: "prompts/pr-1/verdict.md", line: 1, kind: "an Anthropic key" },
      { file: "run.log", line: 3, kind: "a SonarQube token" },
    ]);
  });

  it("finds nothing in a clean folder or one that is not there, and does not follow a link out of the folder", () => {
    writeFileSync(join(dir, "report.md"), "A clean report.\n");
    const outside = mkdtempSync(join(tmpdir(), "fresh-branch-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), `${SECRETS["an AWS access key"]}\n`);
      symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt"));
      expect(scanFolder(dir)).toEqual([]);
      expect(scanFolder(join(dir, "missing"))).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("finds a folder of this machine in a file, without repeating the folder in its sentence", () => {
    writeFileSync(join(dir, "run.log"), "ok\nthe tree is /Users/ann/x\nand /home/ann/y\n");
    const hits = scanFolder(dir);
    expect(hits).toEqual([
      { file: "run.log", line: 2, kind: "a folder on this machine" },
      { file: "run.log", line: 3, kind: "a folder on this machine" },
    ]);
    expect(hitSentence(hits[0]!)).toBe("Secret scan: run.log line 2 looks like a folder on this machine.");
    expect(scanText("a.md", "/Userset /homes/ /usr/home")).toEqual([]);
  });

  it("raises an error it cannot explain, such as a file given where a folder is expected", () => {
    writeFileSync(join(dir, "plain"), "x");
    expect(() => scanFolder(join(dir, "plain"))).toThrow();
  });
});
