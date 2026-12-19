import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scrubFolder, scrubLocal } from "../src/localPaths.js";
import type { LocalRoots } from "../src/localPaths.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("a local folder written with slashes at its end", () => {
  it("is still replaced as a whole path, and a long run of slashes at its end is quick", () => {
    const roots: LocalRoots = { root: "/Users/ann/fresh-branch//\\", worktrees: "/w", home: "/h" };
    expect(scrubLocal("in /Users/ann/fresh-branch/runs", roots)).toBe("in <root>/runs");
    const { value, ms } = timed(() => scrubLocal("in /a/runs", { root: `/a${"/\\".repeat(LONG)}`, worktrees: "/w", home: "/h" }));
    expect(value).toBe("in <root>/runs");
    expect(ms).toBeLessThan(FAST_MS);
  });
});
import { scanFolder } from "../src/secrets.js";

const ROOTS: LocalRoots = { root: "/Users/ann/fresh-branch", worktrees: "/Users/ann/fresh-branch-worktrees", home: "/Users/ann" };

describe("scrubLocal", () => {
  it("writes the root, the worktrees folder and the home folder as words", () => {
    expect(scrubLocal("in /Users/ann/fresh-branch/runs/x and /Users/ann/fresh-branch-worktrees/pr-1, ls /Users/ann/.config", ROOTS)).toBe(
      "in <root>/runs/x and <worktrees>/pr-1, ls ~/.config",
    );
  });

  it("takes the longest folder first when one holds another", () => {
    const nested: LocalRoots = { root: "/home/b/fb", worktrees: "/home/b/fb/trees", home: "/home/b" };
    expect(scrubLocal("/home/b/fb/trees/pr-2 /home/b/fb/runs /home/b/x", nested)).toBe("<worktrees>/pr-2 <root>/runs ~/x");
  });

  it("replaces a folder as a whole path, with a trailing slash or a full stop after it", () => {
    expect(scrubLocal("/Users/ann2/x and /Users/annex and see /Users/ann.", ROOTS)).toBe("/Users/ann2/x and /Users/annex and see ~.");
    expect(scrubLocal("cd /Users/ann/fresh-branch/", { ...ROOTS, root: "/Users/ann/fresh-branch/" })).toBe("cd <root>/");
  });

  it("never replaces an empty folder or the top folder", () => {
    expect(scrubLocal("a/b /x", { root: "", worktrees: "/", home: "" })).toBe("a/b /x");
  });

  it("scrubs the sentence of a failed git command", () => {
    const sentence = 'The command "git -C /Users/ann/fresh-branch-worktrees/pr-7 status" failed with code 128: fatal: not a git repository: /Users/ann/fresh-branch/copy/.git';
    expect(scrubLocal(sentence, ROOTS)).toBe('The command "git -C <worktrees>/pr-7 status" failed with code 128: fatal: not a git repository: <root>/copy/.git');
  });
});

describe("scrubFolder", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fresh-branch-scrub-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("rewrites every text file under the folder and leaves the others, so the scan finds no folder of this machine", () => {
    mkdirSync(join(dir, "prompts"));
    writeFileSync(join(dir, "run.log"), "tree /Users/ann/fresh-branch-worktrees/pr-1\n");
    writeFileSync(join(dir, "prompts", "pr-1.md"), "Work in /Users/ann/fresh-branch-worktrees/pr-1 and read /Users/ann/fresh-branch/runs/d/x.\n");
    writeFileSync(join(dir, "clean.txt"), "nothing here\n");
    const picture = Buffer.from([0x89, 0x50, 0x00, ...Buffer.from("/Users/ann/x")]);
    writeFileSync(join(dir, "strip.png"), picture);
    expect(scrubFolder(dir, ROOTS).sort()).toEqual(["prompts/pr-1.md", "run.log"]);
    expect(readFileSync(join(dir, "run.log"), "utf8")).toBe("tree <worktrees>/pr-1\n");
    expect(readFileSync(join(dir, "prompts", "pr-1.md"), "utf8")).toBe("Work in <worktrees>/pr-1 and read <root>/runs/d/x.\n");
    expect(readFileSync(join(dir, "strip.png")).equals(picture)).toBe(true);
    // Only the picture still holds a folder; it is not text, and the scan says so.
    expect(scanFolder(dir).map((hit) => hit.file)).toEqual(["strip.png"]);
  });

  it("has nothing to do for a folder that is not there, and raises any other error", () => {
    expect(scrubFolder(join(dir, "missing"), ROOTS)).toEqual([]);
    writeFileSync(join(dir, "plain"), "x");
    expect(() => scrubFolder(join(dir, "plain"), ROOTS)).toThrow();
  });
});
