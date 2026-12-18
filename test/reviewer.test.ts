import { describe, expect, it } from "vitest";
import { NO_REVIEW_ANSWER, REVIEW_DIFF_LIMIT, parseReview, reviewPrompt } from "../src/reviewer.js";

const BASE = { pr: 7513, title: "fix(er): keep the label", url: "https://github.com/mermaid-js/mermaid/pull/7513", rules: "Mermaid's rules.", checks: ["The generated files check found nothing the pin did not have."], base: "1234567", diff: "+a\n" };

describe("parseReview", () => {
  it("reads PASS, FIX and DECISION, the last one counting", () => {
    expect(parseReview(0, "PASS")).toEqual({ outcome: "pass", note: "" });
    expect(parseReview(0, "FIX: Add the migration note.")).toEqual({ outcome: "fix", note: "Add the migration note." });
    expect(parseReview(0, "DECISION: Changes a v12 default (D401).")).toEqual({ outcome: "decision", note: "Changes a v12 default (D401)." });
    expect(parseReview(0, "FIX: a\nDECISION: b").outcome).toBe("decision");
  });

  it("reads no DOWNGRADE line, and no line is a decision", () => {
    expect(parseReview(0, "DOWNGRADE: Touches the public API.")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
    expect(parseReview(0, "")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
    expect(parseReview(2, "PASS")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
  });
});

describe("reviewPrompt", () => {
  it("says when there is no verdict or decision, and when no check sentence was recorded", () => {
    const prompt = reviewPrompt({ ...BASE, checks: [] });
    expect(prompt).toContain("The verdict is not recorded for this port.");
    expect(prompt).toContain("No owner's decision is named for this pull request.");
    expect(prompt).toContain("- No check sentence was recorded.");
    expect(reviewPrompt({ ...BASE, verdict: { verdict: null, reason: "" } })).toContain("The verdict: not checked.");
  });

  it("keeps a diff of exactly the limit whole, and cuts one character more", () => {
    const whole = reviewPrompt({ ...BASE, diff: "x".repeat(REVIEW_DIFF_LIMIT) });
    expect(whole).not.toContain("Read the rest with");
    const cut = reviewPrompt({ ...BASE, diff: `${"x".repeat(REVIEW_DIFF_LIMIT)}Y` });
    expect(cut).toContain(`The diff is ${REVIEW_DIFF_LIMIT + 1} characters long.`);
    expect(cut).toContain("Read the rest with `git diff 1234567`.");
    expect(cut).not.toContain("xY");
  });
});
