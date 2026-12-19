// Reading SonarQube Cloud for one pull request on the copy. Read-only: nothing here changes an issue or a hotspot.
// Product design: section 5, "What is read from SonarQube".

/** Calls one SonarQube Web API path with query parameters and returns the parsed JSON body. The program supplies the token. */
export type FetchJson = (path: string, params: Record<string, string>) => Promise<unknown>;

export type GateStatus = "OK" | "ERROR" | "NONE";

export interface FailedCondition {
  metric: string;
  value: string;
  threshold: string;
  comparator: string;
}

export interface GateResult {
  status: GateStatus;
  failed: FailedCondition[];
}

export interface NewIssue {
  rule: string;
  /** Path of the file inside the project, without the project key. */
  file: string;
  /** Null when SonarQube reports the issue on the whole file. */
  line: number | null;
  message: string;
}

export interface UncoveredFile {
  file: string;
  uncoveredLines: number;
  /** Coverage of the new lines in this file, in percent. Null when SonarQube gives none. */
  coverage: number | null;
}

export interface PrAnalysis {
  key: string;
  sha: string;
  analysisDate: string | null;
  qualityGateStatus: GateStatus;
}

/** The only endpoints this client calls. All are reads. Any other path is refused before a request is made. */
export const READ_ONLY_PATHS = [
  "api/project_pull_requests/list",
  "api/qualitygates/project_status",
  "api/issues/search",
  "api/measures/component_tree",
  "api/project_analyses/search",
] as const;

const PAGE_SIZE = 500;
/** SonarQube refuses to page past 10,000 results, so more pages than this cannot exist. */
const MAX_PAGES = 20;

type Json = Record<string, unknown>;

function asObject(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`SonarQube answered ${what} with something that is not a JSON object.`);
  }
  return value as Json;
}

function asArray(value: unknown): Json[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is Json => typeof entry === "object" && entry !== null);
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
}

function toGateStatus(value: unknown): GateStatus {
  if (value === "OK" || value === "ERROR") return value;
  return "NONE";
}

function stripProject(projectKey: string, component: string): string {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

/** The value of a new-code measure. SonarQube puts it under `period` for pull requests and under `value` for others. */
function measureValue(measure: Json): string | null {
  const period = measure["period"];
  if (typeof period === "object" && period !== null) {
    const fromPeriod = text((period as Json)["value"]);
    if (fromPeriod !== null) return fromPeriod;
  }
  return text(measure["value"]);
}

/** The newest analysis of a branch: the commit SonarQube read, and when. */
export interface BranchAnalysis {
  sha: string | null;
  date: string | null;
}

export interface SonarClient {
  /** The pull request's analysis for exactly this head, or null while SonarQube has not analysed that head yet. */
  prAnalysis(projectKey: string, prNumber: number, headSha: string): Promise<PrAnalysis | null>;
  gate(projectKey: string, prNumber: number): Promise<GateResult>;
  newIssues(projectKey: string, prNumber: number): Promise<NewIssue[]>;
  uncovered(projectKey: string, prNumber: number): Promise<UncoveredFile[]>;
  /** The newest analysis of a named branch, or null when SonarQube has none. There is no default branch name. */
  lastAnalysis(projectKey: string, branch: string): Promise<BranchAnalysis | null>;
}

export function sonarClient(fetchJson: FetchJson): SonarClient {
  async function get(path: string, params: Record<string, string>): Promise<Json> {
    if (!(READ_ONLY_PATHS as readonly string[]).includes(path)) {
      throw new Error(`The path ${path} is not one of the SonarQube reads this program is allowed to make.`);
    }
    return asObject(await fetchJson(path, params), path);
  }

  /** Reads every page of a paged endpoint and hands each page's body to `take`. */
  async function eachPage(path: string, params: Record<string, string>, take: (body: Json) => void): Promise<void> {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await get(path, { ...params, p: String(page), ps: String(PAGE_SIZE) });
      take(body);
      const paging = body["paging"];
      const info = typeof paging === "object" && paging !== null ? (paging as Json) : {};
      const total = Number(info["total"]);
      const size = Number(info["pageSize"]) > 0 ? Number(info["pageSize"]) : PAGE_SIZE;
      if (!Number.isFinite(total) || page * size >= total) return;
    }
  }

  return {
    async prAnalysis(projectKey, prNumber, headSha) {
      const body = await get("api/project_pull_requests/list", { project: projectKey });
      for (const entry of asArray(body["pullRequests"])) {
        if (text(entry["key"]) !== String(prNumber)) continue;
        const commit = entry["commit"];
        const sha = typeof commit === "object" && commit !== null ? text((commit as Json)["sha"]) : null;
        if (sha !== headSha) continue;
        const status = entry["status"];
        return {
          key: String(prNumber),
          sha,
          analysisDate: text(entry["analysisDate"]),
          qualityGateStatus: toGateStatus(typeof status === "object" && status !== null ? (status as Json)["qualityGateStatus"] : null),
        };
      }
      return null;
    },

    async gate(projectKey, prNumber) {
      const body = await get("api/qualitygates/project_status", { projectKey, pullRequest: String(prNumber) });
      const status = asObject(body["projectStatus"], "api/qualitygates/project_status");
      const failed: FailedCondition[] = [];
      for (const condition of asArray(status["conditions"])) {
        if (condition["status"] !== "ERROR") continue;
        failed.push({
          metric: text(condition["metricKey"]) ?? "unknown",
          value: text(condition["actualValue"]) ?? "",
          threshold: text(condition["errorThreshold"]) ?? "",
          comparator: text(condition["comparator"]) ?? "",
        });
      }
      return { status: toGateStatus(status["status"]), failed };
    },

    async newIssues(projectKey, prNumber) {
      const issues: NewIssue[] = [];
      await eachPage(
        "api/issues/search",
        { componentKeys: projectKey, pullRequest: String(prNumber), resolved: "false", inNewCodePeriod: "true" },
        (body) => {
          for (const issue of asArray(body["issues"])) {
            const line = issue["line"];
            issues.push({
              rule: text(issue["rule"]) ?? "unknown",
              file: stripProject(projectKey, text(issue["component"]) ?? ""),
              line: typeof line === "number" ? line : null,
              message: text(issue["message"]) ?? "",
            });
          }
        },
      );
      return issues;
    },

    async uncovered(projectKey, prNumber) {
      const files: UncoveredFile[] = [];
      await eachPage(
        "api/measures/component_tree",
        {
          component: projectKey,
          pullRequest: String(prNumber),
          metricKeys: "new_uncovered_lines,new_coverage",
          qualifiers: "FIL",
        },
        (body) => {
          for (const component of asArray(body["components"])) {
            let lines = 0;
            let coverage: number | null = null;
            for (const measure of asArray(component["measures"])) {
              const value = measureValue(measure);
              if (value === null || value === "") continue;
              if (measure["metric"] === "new_uncovered_lines") lines = Number(value);
              if (measure["metric"] === "new_coverage") coverage = Number(value);
            }
            if (Number.isNaN(lines) || lines <= 0) continue;
            const path = text(component["path"]) ?? stripProject(projectKey, text(component["key"]) ?? "");
            files.push({ file: path, uncoveredLines: lines, coverage });
          }
        },
      );
      return files;
    },

    async lastAnalysis(projectKey, branch) {
      const body = await get("api/project_analyses/search", { project: projectKey, branch, ps: "1" });
      const first = asArray(body["analyses"])[0];
      if (!first) return null;
      return { sha: text(first["revision"]), date: text(first["date"]) };
    },
  };
}
