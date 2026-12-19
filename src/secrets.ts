// The secret scan: before anything leaves the machine, every file of the run folder is read for tokens and keys.
// Product design: section 6 "The run" (the run folder is scanned for secrets before it goes anywhere).
// A hit is reported as a file and a line, with a plain name for the kind of secret. The matched value is never kept.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { lines as splitLines } from "./lineText.js";

interface SecretPattern {
  /** What the secret is, in plain words. It never repeats the text the pattern looks for, so a log line is not itself a hit. */
  kind: string;
  pattern: RegExp;
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { kind: "a GitHub token", pattern: /ghp_/ },
  { kind: "a GitHub token", pattern: /gho_/ },
  { kind: "a GitHub token", pattern: /github_pat_/ },
  { kind: "a SonarQube token", pattern: /sqp_/ },
  { kind: "a SonarQube token", pattern: /squ_/ },
  { kind: "a SonarQube token", pattern: /sqa_/ },
  { kind: "an Anthropic key", pattern: /sk-ant-/ },
  { kind: "an AWS access key", pattern: /AKIA[0-9A-Z]{16}/ },
  { kind: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY/ },
  // A folder of this machine is not a secret, but it does not leave either. The folder is scrubbed first, so a hit means one was missed.
  { kind: "a folder on this machine", pattern: /\/Users\// },
  { kind: "a folder on this machine", pattern: /\/home\// },
];

export interface SecretHit {
  /** The file, relative to the folder that was scanned, written with `/`. */
  file: string;
  /** The line, counted from 1. */
  line: number;
  kind: string;
}

/** The hits in one text. A line that matches two patterns of the same kind is one hit. */
export function scanText(file: string, text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  const lines = splitLines(text);
  for (let index = 0; index < lines.length; index += 1) {
    const kinds = new Set<string>();
    for (const { kind, pattern } of SECRET_PATTERNS) {
      if (pattern.test(lines[index]!)) kinds.add(kind);
    }
    for (const kind of kinds) hits.push({ file, line: index + 1, kind });
  }
  return hits;
}

function filesUnder(dir: string, prefix = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...filesUnder(join(dir, entry.name), relative));
    else if (entry.isFile()) found.push(relative);
  }
  return found;
}

/** Reads every file under the run folder, folders inside it included. A folder that is not there has nothing to hide. */
export function scanFolder(dir: string): SecretHit[] {
  let files: string[];
  try {
    files = filesUnder(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return files.flatMap((file) => scanText(file, readFileSync(join(dir, file), "latin1")));
}

/** One plain sentence per hit, without the value. */
export function hitSentence(hit: SecretHit): string {
  return `Secret scan: ${hit.file} line ${hit.line} looks like ${hit.kind}.`;
}
