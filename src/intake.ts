// Intake: the queue rule, the refusal codes, the queue order and the item id.
// Pure functions over plain pull request records. No git, no network.

export type AuthorType = "User" | "Bot";
export type Mergeable = "CONFLICTING" | "MERGEABLE" | "UNKNOWN";
export type PullState = "OPEN" | "CLOSED" | "MERGED";

export interface LinkedIssue {
  number: number;
  state: "OPEN" | "CLOSED";
  labels: string[];
  /** Login of whoever closed the issue. Only set on a closed issue. */
  closedByLogin?: string;
  /** The closing comment the sweep left on the issue, for example "no longer reproduces". */
  sweepComment?: string;
}

export interface PullRecord {
  number: number;
  title: string;
  author: string;
  authorType: AuthorType;
  isDraft: boolean;
  /** ISO 8601 time. */
  createdAt: string;
  mergeable: Mergeable;
  additions: number;
  deletions: number;
  files: string[];
  linkedIssues: LinkedIssue[];
  isMaintainer: boolean;
  /** The commit the pull request's branch points at upstream. Leg ids carry its first seven characters. */
  headSha?: string;
  /** Left out by listOpenPulls callers that already know the PR is open. A missing state counts as open. */
  state?: PullState;
}

export interface QueueOptions {
  /** Only PRs created before this moment are in the queue. */
  pinDate: string | Date;
  /** Largest added plus deleted line count. Default 200. */
  maxLines?: number;
  /** Labels that mark an open linked issue as triaged. */
  labels?: readonly string[];
  /** Logins whose closing of an issue counts as the sweep. Default: none. */
  sweepLogins?: readonly string[];
}

export type RefusalCode = "generated_file" | "scripts" | "settings" | "dependencies";

export const DEFAULT_MAX_LINES = 200;
export const DEFAULT_LABELS: readonly string[] = ["Ready for agent", "Status: Approved"];

function normalizePath(path: string): string {
  let result = path.replaceAll("\\", "/");
  while (result.startsWith("./")) result = result.slice(2);
  return result;
}

function segments(path: string): string[] {
  return normalizePath(path).split("/");
}

function directorySegments(path: string): string[] {
  return segments(path).slice(0, -1);
}

function baseName(path: string): string {
  return segments(path).at(-1) ?? "";
}

export function isTestFile(path: string): boolean {
  const name = baseName(path);
  if (name.endsWith(".spec.ts") || name.endsWith(".test.ts")) return true;
  return directorySegments(path).some(
    (dir) => dir === "__tests__" || dir === "cypress" || dir === "tests",
  );
}

function toTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function issueQualifies(issue: LinkedIssue, labels: readonly string[], sweepLogins: readonly string[]): boolean {
  if (issue.state === "OPEN") {
    const wanted = labels.map((label) => label.trim().toLowerCase());
    return issue.labels.some((label) => wanted.includes(label.trim().toLowerCase()));
  }
  return issue.closedByLogin !== undefined && sweepLogins.includes(issue.closedByLogin);
}

export function queueRule(pr: PullRecord, opts: QueueOptions): boolean {
  if (pr.state !== undefined && pr.state !== "OPEN") return false;
  if (pr.isMaintainer || pr.authorType === "Bot") return false;
  if (pr.isDraft) return false;
  const created = toTime(pr.createdAt);
  const pin = toTime(opts.pinDate);
  if (Number.isNaN(created) || Number.isNaN(pin) || created >= pin) return false;
  // An unknown state is kept: Intake asks GitHub again, and a pull request that stays unknown is queued and marked.
  if (pr.mergeable === "MERGEABLE") return false;
  if (pr.additions + pr.deletions > (opts.maxLines ?? DEFAULT_MAX_LINES)) return false;
  if (!pr.files.some(isTestFile)) return false;
  const labels = opts.labels ?? DEFAULT_LABELS;
  const sweepLogins = opts.sweepLogins ?? [];
  return pr.linkedIssues.some((issue) => issueQualifies(issue, labels, sweepLogins));
}

const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
]);

function isGenerated(path: string): boolean {
  const normal = normalizePath(path);
  return normal.startsWith("docs/config/setup/") || directorySegments(normal).includes("generated");
}

function isScript(path: string): boolean {
  const dirs = directorySegments(path);
  return dirs.includes("scripts") || dirs.includes(".husky") || baseName(path).endsWith(".sh");
}

function isSetting(path: string): boolean {
  const normal = normalizePath(path);
  const dirs = directorySegments(normal);
  const name = baseName(normal);
  if (dirs.includes(".github") || dirs.includes(".vscode")) return true;
  if (name === "sonar-project.properties") return true;
  if (name.startsWith(".eslintrc") || /^eslint\.config\.[cm]?[jt]s$/.test(name)) return true;
  if (name.startsWith(".prettierrc") || /^prettier\.config\.[cm]?[jt]s$/.test(name)) return true;
  return false;
}

function isDependency(path: string): boolean {
  const name = baseName(path);
  return name === "package.json" || LOCKFILES.has(name);
}

/** The first reason a PR must not be worked, or null. Checked in the order of the codes. */
export function refusal(pr: Pick<PullRecord, "files">, _opts?: QueueOptions): RefusalCode | null {
  if (pr.files.some(isGenerated)) return "generated_file";
  if (pr.files.some(isScript)) return "scripts";
  if (pr.files.some(isSetting)) return "settings";
  if (pr.files.some(isDependency)) return "dependencies";
  return null;
}

/** Oldest first by creation time, ties by number. Returns a new array. */
export function orderQueue<T extends Pick<PullRecord, "number" | "createdAt">>(prs: readonly T[]): T[] {
  return [...prs].sort((a, b) => {
    const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (diff !== 0 && !Number.isNaN(diff)) return diff;
    return a.number - b.number;
  });
}

/**
 * `pr:<number>@<sha7>`, where sha7 is the upstream pull request's head, so a new upstream head gives new legs and an
 * unchanged one keeps its finished legs. The fallback is used only when the head is not known.
 */
export function itemId(pr: Pick<PullRecord, "number" | "headSha">, fallbackSha7: string): string {
  const head = pr.headSha && /^[0-9a-f]{7,}$/.test(pr.headSha) ? pr.headSha.slice(0, 7) : fallbackSha7;
  return `pr:${pr.number}@${head}`;
}
