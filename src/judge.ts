// The judge's replay: rebuild the report from the committed ledger, then check every pull request number, head,
// merge and gate result it names against GitHub's and SonarQube's public read APIs. No token is used.
// Product design: section 9 "Judge experience" (the judge-replay row).
import type { LedgerLine } from "./ledger.js";
import { renderIssue, summarise } from "./report.js";
import type { LedgerSummary, RunContext } from "./report.js";
import type { GetJson } from "./realDeps.js";
import type { FetchJson } from "./sonar.js";

export interface JudgeRow {
  check: "branch" | "head" | "merge" | "gate";
  subject: string;
  claimed: string;
  found: string;
  ok: boolean;
}

export interface JudgeReport {
  header: string;
  rows: JudgeRow[];
  mismatches: number;
}

interface GitHubPull {
  number: number;
  state: string;
  merged: boolean;
  headRef: string;
  headSha: string;
}

const PAGE = 100;
const MAX_PAGES = 9; // fewer than ten list calls

type Json = Record<string, unknown>;

function obj(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

/** Every pull request of the copy, from GitHub's public list, a hundred to a page. */
export async function listCopyPulls(getJson: GetJson, copy: string): Promise<Map<number, GitHubPull>> {
  const pulls = new Map<number, GitHubPull>();
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await getJson(`https://api.github.com/repos/${copy}/pulls?state=all&per_page=${PAGE}&page=${page}`);
    const list = Array.isArray(body) ? body : [];
    for (const entry of list) {
      const pull = obj(entry);
      const head = obj(pull["head"]);
      const number = Number(pull["number"]);
      if (!Number.isInteger(number)) continue;
      pulls.set(number, {
        number,
        state: String(pull["state"] ?? ""),
        merged: typeof pull["merged_at"] === "string" && pull["merged_at"] !== "",
        headRef: String(head["ref"] ?? ""),
        headSha: String(head["sha"] ?? ""),
      });
    }
    if (list.length < PAGE) break;
  }
  return pulls;
}

/** The status SonarQube's public list gives for each pull request of the project, by number. */
export async function listGateStatuses(fetchJson: FetchJson, project: string): Promise<Map<number, string>> {
  const body = obj(await fetchJson("api/project_pull_requests/list", { project }));
  const statuses = new Map<number, string>();
  const list = Array.isArray(body["pullRequests"]) ? body["pullRequests"] : [];
  for (const entry of list) {
    const pr = obj(entry);
    const number = Number(pr["key"]);
    if (!Number.isInteger(number)) continue;
    statuses.set(number, String(obj(pr["status"])["qualityGateStatus"] ?? "NONE"));
  }
  return statuses;
}

/** The head each port.ready line recorded, by the copy's pull request number. */
export function recordedHeads(lines: readonly LedgerLine[]): Map<number, string> {
  const heads = new Map<number, string>();
  for (const line of lines) {
    if (line.kind !== "port.ready") continue;
    const pr = Number(line.data.pr_number);
    const sha = line.data.head_sha;
    if (Number.isInteger(pr) && typeof sha === "string" && sha !== "") heads.set(pr, sha);
  }
  return heads;
}

async function containsCommit(getJson: GetJson, copy: string, pr: number, sha: string): Promise<boolean> {
  const body = await getJson(`https://api.github.com/repos/${copy}/pulls/${pr}/commits?per_page=${PAGE}`);
  return Array.isArray(body) && body.some((entry) => obj(entry)["sha"] === sha);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface JudgeInput {
  lines: readonly LedgerLine[];
  context: RunContext;
  copy: string;
  project: string;
}

/** Checks what the report names. A read that fails is a mismatch with the reason, never a silent pass. */
export async function judgeReplay(input: JudgeInput, getJson: GetJson, sonarJson: FetchJson): Promise<JudgeReport> {
  const summary: LedgerSummary = summarise(input.lines, input.context);
  const rebuilt = renderIssue(summary, { stripUrl: "strip.png" });
  const rows: JudgeRow[] = [];
  const ported = summary.items.filter((item) => item.copyPr !== undefined);

  let pulls: Map<number, GitHubPull> | null = null;
  let githubError = "";
  try {
    pulls = await listCopyPulls(getJson, input.copy);
  } catch (error) {
    githubError = `GitHub could not be read: ${reason(error)}`;
  }
  let gates: Map<number, string> | null = null;
  let sonarError = "";
  try {
    gates = await listGateStatuses(sonarJson, input.project);
  } catch (error) {
    sonarError = `SonarQube could not be read: ${reason(error)}`;
  }

  const heads = recordedHeads(input.lines);
  for (const item of ported) {
    const copyPr = item.copyPr!;
    const subject = `#${copyPr} (${item.pr})`;
    const pull = pulls?.get(copyPr);

    const branch = `port/${item.pr}`;
    rows.push({ check: "branch", subject, claimed: branch, found: pulls === null ? githubError : (pull?.headRef ?? "no such pull request"), ok: pull?.headRef === branch });

    const sha = heads.get(copyPr);
    if (sha !== undefined) {
      let found = pulls === null ? githubError : pull ? pull.headSha.slice(0, 7) : "no such pull request";
      let ok = pull?.headSha === sha;
      if (pull && !ok) {
        try {
          ok = await containsCommit(getJson, input.copy, copyPr, sha);
          found = ok ? `${sha.slice(0, 7)} in its commits` : `${pull.headSha.slice(0, 7)}, not ${sha.slice(0, 7)}`;
        } catch (error) {
          found = `GitHub could not be read: ${reason(error)}`;
        }
      }
      rows.push({ check: "head", subject, claimed: sha.slice(0, 7), found, ok });
    }

    const claimedMerged = item.state === "merged";
    rows.push({
      check: "merge",
      subject,
      claimed: claimedMerged ? "merged" : "not merged",
      found: pulls === null ? githubError : pull ? (pull.merged ? "merged" : "not merged") : "no such pull request",
      ok: pull !== undefined && pull.merged === claimedMerged,
    });

    if (item.gateStatus !== "none") {
      const want = item.gateStatus === "passed" ? "OK" : "ERROR";
      const got = gates === null ? sonarError : (gates.get(copyPr) ?? "no analysis");
      rows.push({ check: "gate", subject, claimed: want, found: got, ok: got === want });
    }
  }

  const restarts = input.lines.filter((line) => line.kind === "kill").length;
  const header = `Report of ${summary.reportDate}: rebuilt from the ledger (${rebuilt.body.split("\n").length} lines). Items ${summary.items.length}, restarts ${restarts}, ${rows.length} claims checked.`;
  return { header, rows, mismatches: rows.filter((row) => !row.ok).length };
}

const COLUMNS = ["check", "item", "claimed", "found", "result"] as const;

/** Aligned plain-text columns, then the number of mismatches on the last line. */
export function formatJudge(report: JudgeReport): string {
  const table: string[][] = [
    [...COLUMNS],
    ...report.rows.map((row) => [row.check, row.subject, row.claimed, row.found, row.ok ? "match" : "MISMATCH"]),
  ];
  const widths = COLUMNS.map((_, i) => Math.max(...table.map((r) => r[i]!.length)));
  const lines = table.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  "));
  return [report.header, "", ...lines, "", `Mismatches: ${report.mismatches}`].join("\n");
}
