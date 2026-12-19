// Nothing from this machine's folders goes out: the root folder, the worktrees folder and the home folder are written as
// `<root>`, `<worktrees>` and `~` in every text that leaves (the issue, pull requests, commit messages, the run folder).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { trimEndOf } from "./lineText.js";

export interface LocalRoots {
  /** The folder that holds `runs/` and `state/`. */
  root: string;
  /** Where the fresh worktrees go. */
  worktrees: string;
  /** The home folder of whoever runs the program. */
  home: string;
}

function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? trimEndOf(path, "\\/") : path;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The text with each local folder written as a word. The longest folder is replaced first, so a worktrees folder inside
 * the home folder is `<worktrees>` and not `~/...`. A folder is replaced wherever it occurs, also right after a letter
 * (the `n` of a JSON `\n`), but only as a whole path: `/Users/a/product` leaves `/Users/a/product2` alone. The folder
 * names that are empty or only `/` are never replaced.
 */
export function scrubLocal(text: string, roots: LocalRoots): string {
  const named: [string, string][] = [
    [roots.worktrees, "<worktrees>"],
    [roots.root, "<root>"],
    [roots.home, "~"],
  ];
  const folders = named
    .map(([path, word]): [string, string] => [withoutTrailingSlash(path), word])
    .filter(([path]) => path.length > 1)
    .sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [path, word] of folders) {
    out = out.replace(new RegExp(`${escapeRegExp(path)}(?![\\w-])`, "g"), () => word);
  }
  return out;
}

/** Whether a file is text: a file that holds a zero byte (a picture, an archive) is not. */
function isText(bytes: Buffer): boolean {
  return !bytes.includes(0);
}

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...filesUnder(join(dir, entry.name)));
    else if (entry.isFile()) found.push(join(dir, entry.name));
  }
  return found;
}

/**
 * Rewrites every text file under the folder with its local folders replaced, before the folder is committed. A file with
 * no local folder in it is not written again. Returns the files that changed, as paths under the folder.
 */
export function scrubFolder(dir: string, roots: LocalRoots): string[] {
  let files: string[];
  try {
    files = filesUnder(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const changed: string[] = [];
  for (const file of files) {
    const bytes = readFileSync(file);
    if (!isText(bytes)) continue;
    const text = bytes.toString("utf8");
    const scrubbed = scrubLocal(text, roots);
    if (scrubbed === text) continue;
    writeFileSync(file, scrubbed, "utf8");
    changed.push(file.slice(dir.length + 1));
  }
  return changed;
}
