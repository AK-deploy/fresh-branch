import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_ATTEMPTS,
  decide,
  describeCondition,
  describeIssue,
  failedScanData,
  mergeAllowed,
  metricName,
  type MergeCandidate,
  type Ticks,
} from "../src/gate.js";
import { sonarClient } from "../src/sonar.js";

describe("failedScanData", () => {
  it("carries every failed condition and new issue of a failed gate, and nothing for any other result", () => {
    const failed = [
      { metric: "new_violations", value: "1", threshold: "0", comparator: "GT" },
      { metric: "new_coverage", value: "58.0", threshold: "80", comparator: "LT" },
    ];
    const issue = { rule: "typescript:S1854", file: "a.ts", line: 3, message: "Remove this." };
    expect(failedScanData({ status: "ERROR", failed }, [issue])).toEqual({
      condition: "new issues",
      value: "1",
      threshold: "0",
      file: "a.ts",
      rule: "typescript:S1854",
      message: "Remove this.",
      conditions: [
        { condition: "new issues", value: "1", threshold: "0" },
        { condition: "new-code coverage", value: "58.0%", threshold: "80%" },
      ],
      issues: [{ file: "a.ts", rule: "typescript:S1854", message: "Remove this." }],
    });
    expect(failedScanData({ status: "OK", failed: [] }, [])).toEqual({});
    expect(failedScanData({ status: "NONE", failed: [] }, [])).toEqual({});
  });
});

describe("mergeAllowed with a cap that is not a positive number", () => {
  it("allows no merge, as before", () => {
    const item: MergeCandidate = { pr: 1, gatePassed: true, proofCarried: true, fixturesOutsideType: 0, checksGreen: true };
    for (const cap of [0, -1, Number.NaN]) expect(mergeAllowed(item, { prs: [1], oneRunBox: false }, cap, 0)).toMatchObject({ allowed: false, reason: "no_cap" });
    expect(mergeAllowed(item, { prs: [1], oneRunBox: false }, 1, 0).allowed).toBe(true);
  });
});
import type { GateResult, NewIssue } from "../src/sonar.js";

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
}

async function gateFrom(name: string): Promise<GateResult> {
  return sonarClient(async () => fixture(name)).gate("p", 1);
}

const issues: NewIssue[] = [
  { rule: "typescript:S1854", file: "src/flowDb.ts", line: 214, message: "Remove this useless assignment." },
  { rule: "typescript:S2208", file: "src/index.ts", line: null, message: "Do not use wildcard imports." },
];

describe("decide", () => {
  it("passes an OK gate on any try", async () => {
    const ok = await gateFrom("sonar-gate-ok.json");
    for (const attempt of [1, 2, 3]) expect(decide(attempt, ok, [])).toEqual({ action: "pass" });
  });

  it("hands a failed gate back with plain sentences on tries 1 and 2", async () => {
    const failed = await gateFrom("sonar-gate-error.json");
    for (const attempt of [1, 2]) {
      expect(decide(attempt, failed, issues)).toEqual({
        action: "handback",
        conditions: [
          "SonarQube failed it on new issues (2, needs 0).",
          "SonarQube failed it on new-code coverage (70.3%, needs 80%).",
        ],
        issues: [
          "SonarQube rule typescript:S1854 at src/flowDb.ts line 214: Remove this useless assignment.",
          "SonarQube rule typescript:S2208 at src/index.ts: Do not use wildcard imports.",
        ],
      });
    }
  });

  it("parks a failed gate after the third try and keeps the reasons", async () => {
    const failed = await gateFrom("sonar-gate-error.json");
    const decision = decide(MAX_ATTEMPTS, failed, issues);
    expect(decision.action).toBe("park");
    if (decision.action !== "park") return;
    expect(decision.reason).toBe("attempts");
    expect(decision.sentences[0]).toBe("SonarQube still failed it after 3 tries.");
    expect(decision.sentences).toContain("SonarQube failed it on new issues (2, needs 0).");
    expect(decision.sentences).toContain("SonarQube rule typescript:S1854 at src/flowDb.ts line 214: Remove this useless assignment.");
    expect(decide(4, failed, issues).action).toBe("park");
  });

  it("never passes a gate SonarQube has no result for", async () => {
    const none = await gateFrom("sonar-gate-none.json");
    expect(decide(1, none, [])).toEqual({
      action: "park",
      reason: "no_gate",
      sentences: ["SonarQube has not given a gate result for this pull request."],
    });
  });

  it("parks a hotspot failure at once, since nobody fixes a hotspot during the run", async () => {
    const hotspot = await gateFrom("sonar-gate-hotspot.json");
    const decision = decide(1, hotspot, []);
    expect(decision).toMatchObject({ action: "park", reason: "hotspot" });
    if (decision.action === "park") {
      expect(decision.sentences[0]).toBe("SonarQube failed it on reviewed security hotspots (0%, needs 100%).");
    }
  });

  it("keeps the hotspot out of what the Porter sees when other conditions failed too", () => {
    const mixed: GateResult = {
      status: "ERROR",
      failed: [
        { metric: "new_security_hotspots_reviewed", value: "0", threshold: "100", comparator: "LT" },
        { metric: "new_violations", value: "1", threshold: "0", comparator: "GT" },
      ],
    };
    expect(decide(1, mixed, [])).toEqual({
      action: "handback",
      conditions: ["SonarQube failed it on new issues (1, needs 0)."],
      issues: [],
    });
  });

  it("hands back an error status that lists no condition", () => {
    expect(decide(1, { status: "ERROR", failed: [] }, [])).toEqual({ action: "handback", conditions: [], issues: [] });
  });
});

describe("sentences", () => {
  it("names known metrics and falls back to the key", () => {
    expect(metricName("new_violations")).toBe("new issues");
    expect(metricName("new_some_thing")).toBe("new some thing");
  });

  it("writes no percent sign for a count and none for an empty value", () => {
    expect(describeCondition({ metric: "new_violations", value: "2", threshold: "0", comparator: "GT" })).toBe(
      "SonarQube failed it on new issues (2, needs 0).",
    );
    expect(describeCondition({ metric: "new_coverage", value: "", threshold: "80", comparator: "LT" })).toBe(
      "SonarQube failed it on new-code coverage (, needs 80%).",
    );
  });

  it("describes an issue with and without a line", () => {
    expect(describeIssue(issues[0]!)).toContain("line 214");
    expect(describeIssue(issues[1]!)).not.toContain("line");
  });
});

describe("mergeAllowed", () => {
  const good: MergeCandidate = { pr: 6970, gatePassed: true, proofCarried: true, fixturesOutsideType: 0, checksGreen: true };
  const none: Ticks = { prs: [], oneRunBox: false };

  it("6. never lets the one-run box cover a port the Reviewer downgraded; its own tick still does", () => {
    expect(mergeAllowed({ ...good, downgraded: true }, { prs: [], oneRunBox: true }, 5, 0)).toMatchObject({ allowed: false, reason: "downgraded" });
    expect(mergeAllowed({ ...good, downgraded: true }, { prs: [6970], oneRunBox: true }, 5, 0).allowed).toBe(true);
  });

  it("allows a merge a tick names", () => {
    const answer = mergeAllowed(good, { prs: [6970], oneRunBox: false }, 5, 0);
    expect(answer).toMatchObject({ allowed: true, reason: "ticked" });
  });

  it("allows a ticked port whose proof was rewritten or whose fixtures changed", () => {
    const ticks: Ticks = { prs: [6970], oneRunBox: false };
    expect(mergeAllowed({ ...good, proofCarried: false }, ticks, 5, 0).allowed).toBe(true);
    expect(mergeAllowed({ ...good, fixturesOutsideType: 2 }, ticks, 5, 0).allowed).toBe(true);
  });

  it("allows the one-run box for a carried proof with no outside fixture and green checks", () => {
    expect(mergeAllowed(good, { prs: [], oneRunBox: true }, 5, 0)).toMatchObject({ allowed: true, reason: "one_run_box" });
  });

  it("keeps the one-run box off a rewritten proof or an outside fixture", () => {
    const box: Ticks = { prs: [], oneRunBox: true };
    expect(mergeAllowed({ ...good, proofCarried: false }, box, 5, 0)).toMatchObject({ allowed: false, reason: "proof_rewritten" });
    expect(mergeAllowed({ ...good, fixturesOutsideType: 1 }, box, 5, 0)).toMatchObject({
      allowed: false,
      reason: "fixtures_outside_type",
    });
  });

  it("allows nothing that no tick covers", () => {
    expect(mergeAllowed(good, none, 5, 0)).toMatchObject({ allowed: false, reason: "not_ticked" });
    expect(mergeAllowed(good, { prs: [1, 2], oneRunBox: false }, 5, 0).allowed).toBe(false);
  });

  it("stops at the cap even for a ticked port", () => {
    const ticks: Ticks = { prs: [6970], oneRunBox: true };
    expect(mergeAllowed(good, ticks, 5, 4).allowed).toBe(true);
    expect(mergeAllowed(good, ticks, 5, 5)).toMatchObject({ allowed: false, reason: "cap_reached" });
    expect(mergeAllowed(good, ticks, 5, 9).allowed).toBe(false);
  });

  it("allows no merge on a first run, when the cap is zero", () => {
    expect(mergeAllowed(good, { prs: [6970], oneRunBox: true }, 0, 0)).toMatchObject({ allowed: false, reason: "no_cap" });
  });

  it("needs a passed gate and green checks even with a tick", () => {
    const ticks: Ticks = { prs: [6970], oneRunBox: true };
    expect(mergeAllowed({ ...good, gatePassed: false }, ticks, 5, 0)).toMatchObject({ allowed: false, reason: "gate_not_passed" });
    expect(mergeAllowed({ ...good, checksGreen: false }, ticks, 5, 0)).toMatchObject({ allowed: false, reason: "checks_not_green" });
  });

  it("counts merges one by one until the cap", () => {
    const box: Ticks = { prs: [], oneRunBox: true };
    let merged = 0;
    for (let pr = 1; pr <= 8; pr++) {
      if (mergeAllowed({ ...good, pr }, box, 5, merged).allowed) merged++;
    }
    expect(merged).toBe(5);
  });
});
