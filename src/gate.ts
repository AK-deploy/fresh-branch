// The Gate's decisions: pass, hand back to the Porter, or park; and whether a merge is allowed.
// Pure functions. Product design: section 5, the Gate row and "Trust ramp and caps".
import type { FailedCondition, GateResult, NewIssue, UncoveredFile } from "./sonar.js";

/** The Porter gets at most this many tries. After the third failed gate the item is parked. */
export const MAX_ATTEMPTS = 3;

export type Decision =
  | { action: "pass" }
  | {
      action: "handback";
      /** One plain sentence per failed condition. */
      conditions: string[];
      /** One plain sentence per new issue. */
      issues: string[];
    }
  | {
      action: "park";
      reason: "attempts" | "hotspot" | "no_gate";
      /** Plain sentences saying why, for the report. */
      sentences: string[];
    };

const METRIC_NAMES: Record<string, string> = {
  new_violations: "new issues",
  new_coverage: "new-code coverage",
  new_duplicated_lines_density: "duplicated lines in new code",
  new_security_hotspots_reviewed: "reviewed security hotspots",
  new_reliability_rating: "reliability rating of new code",
  new_security_rating: "security rating of new code",
  new_maintainability_rating: "maintainability rating of new code",
};

const PERCENT_METRICS = new Set(["new_coverage", "new_duplicated_lines_density", "new_security_hotspots_reviewed"]);

const HOTSPOT_METRIC = /hotspot/;

export function metricName(metric: string): string {
  return METRIC_NAMES[metric] ?? metric.replaceAll("_", " ");
}

function withUnit(metric: string, value: string): string {
  return PERCENT_METRICS.has(metric) && value !== "" ? `${value}%` : value;
}

export function describeCondition(condition: FailedCondition): string {
  const value = withUnit(condition.metric, condition.value);
  const threshold = withUnit(condition.metric, condition.threshold);
  return `SonarQube failed it on ${metricName(condition.metric)} (${value}, needs ${threshold}).`;
}

export function describeIssue(issue: NewIssue): string {
  const place = issue.line === null ? issue.file : `${issue.file} line ${issue.line}`;
  return `SonarQube rule ${issue.rule} at ${place}: ${issue.message}`;
}

/** One sentence for the Porter about new lines SonarQube found no test for. */
export function describeUncovered(file: UncoveredFile): string {
  const lines = file.uncoveredLines === 1 ? "1 new line" : `${file.uncoveredLines} new lines`;
  const coverage = file.coverage === null ? "" : ` (new-code coverage ${file.coverage}%)`;
  return `SonarQube found ${lines} without a test in ${file.file}${coverage}. Add tests that run them.`;
}

/**
 * A failed scan as a `gate.failed` or `gate.parked` ledger line carries it: every failed condition and new issue, with the
 * first of each repeated at the top (`condition`, `value`, `threshold`, `file`, `rule`, `message`), where the report
 * reads them. A result that is not a failure carries nothing.
 */
export function failedScanData(gate: GateResult, issues: readonly NewIssue[]): Record<string, unknown> {
  if (gate.status !== "ERROR") return {};
  const conditions = gate.failed.map((c) => ({ condition: metricName(c.metric), value: withUnit(c.metric, c.value), threshold: withUnit(c.metric, c.threshold) }));
  const found = issues.map(({ file, rule, message }) => ({ file, rule, message }));
  return { ...conditions[0], ...found[0], conditions, issues: found };
}

/**
 * What to do with one gate result. `attempt` counts from 1 and is the try that produced this result.
 * A result of NONE is never a pass: with no verdict from SonarQube the item waits for the owner.
 * A failed hotspot condition is not for the Porter: nobody acts on a hotspot during the run.
 */
export function decide(attempt: number, gateResult: GateResult, issues: readonly NewIssue[]): Decision {
  if (gateResult.status === "OK") return { action: "pass" };
  if (gateResult.status === "NONE") {
    return { action: "park", reason: "no_gate", sentences: ["SonarQube has not given a gate result for this pull request."] };
  }

  const hotspots = gateResult.failed.filter((c) => HOTSPOT_METRIC.test(c.metric));
  const fixable = gateResult.failed.filter((c) => !HOTSPOT_METRIC.test(c.metric));
  if (fixable.length === 0 && hotspots.length > 0) {
    return {
      action: "park",
      reason: "hotspot",
      sentences: [
        ...hotspots.map(describeCondition),
        "A new security hotspot waits for the owner. Nothing is changed during the run.",
      ],
    };
  }

  const conditions = fixable.map(describeCondition);
  const issueSentences = issues.map(describeIssue);
  if (attempt >= MAX_ATTEMPTS) {
    return {
      action: "park",
      reason: "attempts",
      sentences: [`SonarQube still failed it after ${MAX_ATTEMPTS} tries.`, ...conditions, ...issueSentences],
    };
  }
  return { action: "handback", conditions, issues: issueSentences };
}

/** What the owner ticked in the last report. */
export interface Ticks {
  /** Pull requests whose own box was ticked. */
  prs: readonly number[];
  /** The one-run box: let the next run merge up to the cap of its own ports. */
  oneRunBox: boolean;
}

/** What the Gate knows about one port when it considers a merge. */
export interface MergeCandidate {
  pr: number;
  /** SonarQube passed the head that would be merged. */
  gatePassed: boolean;
  /** The contributor's proof was carried over, not rewritten. */
  proofCarried: boolean;
  /** How many fixtures changed outside the diagram type. */
  fixturesOutsideType: number;
  /** The Examiner's three checks are all green. */
  checksGreen: boolean;
  /** The Reviewer downgraded the port. The one-run box never covers it. */
  downgraded?: boolean;
}

export type MergeReason =
  | "ticked"
  | "one_run_box"
  | "no_cap"
  | "cap_reached"
  | "gate_not_passed"
  | "checks_not_green"
  | "not_ticked"
  | "proof_rewritten"
  | "fixtures_outside_type"
  | "downgraded"
  | "head_changed";

export interface MergeAnswer {
  allowed: boolean;
  reason: MergeReason;
  sentence: string;
  /** For `head_changed`: the head the copy pull request had when the merge leg read it. */
  liveHead?: string;
}

const SENTENCES: Record<MergeReason, string> = {
  ticked: "The owner ticked this port, so it may merge.",
  one_run_box: "The one-run box covers this port: its proof is carried, no fixture changed outside the diagram type and all checks are green.",
  no_cap: "This run may not merge anything.",
  cap_reached: "This run has reached its merge cap.",
  gate_not_passed: "SonarQube has not passed this head.",
  checks_not_green: "The checks are not all green.",
  not_ticked: "Nothing the owner ticked covers this port.",
  proof_rewritten: "The proof was rewritten, so only a tick on this port covers it.",
  fixtures_outside_type: "A fixture changed outside the diagram type, so only a tick on this port covers it.",
  downgraded: "The Reviewer downgraded this port, so only a tick on this port covers it.",
  head_changed: "The port branch changed after the report.",
};

function answer(allowed: boolean, reason: MergeReason): MergeAnswer {
  return { allowed, reason, sentence: SENTENCES[reason] };
}

/**
 * Whether the Gate may merge this port now. A merge needs the cap not reached, a passed gate and green checks,
 * and then either a tick naming this pull request or the one-run box with a carried proof and no fixture outside the type.
 * No merge is ever allowed that nothing ticked covers.
 */
export function mergeAllowed(item: MergeCandidate, ticks: Ticks, cap: number, mergedSoFar: number): MergeAnswer {
  // A cap that is not a number is no cap.
  if (Number.isNaN(cap) || cap <= 0) return answer(false, "no_cap");
  if (mergedSoFar >= cap) return answer(false, "cap_reached");
  if (!item.gatePassed) return answer(false, "gate_not_passed");
  if (!item.checksGreen) return answer(false, "checks_not_green");
  if (ticks.prs.includes(item.pr)) return answer(true, "ticked");
  if (!ticks.oneRunBox) return answer(false, "not_ticked");
  if (item.downgraded === true) return answer(false, "downgraded");
  if (!item.proofCarried) return answer(false, "proof_rewritten");
  if (item.fixturesOutsideType > 0) return answer(false, "fixtures_outside_type");
  return answer(true, "one_run_box");
}
