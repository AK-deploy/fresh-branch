import { describe, expect, it } from "vitest";
import { MAX_REVIEW_NOTES, NO_REVIEW_ANSWER, REVIEW_DIFF_LIMIT, namesRuleOrDecision, parseNotes, parseReview, realDecision, reviewPrompt } from "../src/reviewer.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("the Reviewer's lines on long hostile text", () => {
  it("reads decorated PASS, FIX, DECISION and NOTE lines as before", () => {
    expect(parseReview(0, "> **FIX:** rename the helper. **\nNOTE: `name` it plainly.\n- NOTE : second\nNOTES: no")).toEqual({
      outcome: "fix",
      note: "rename the helper.",
      notes: ["name` it plainly.", "second"],
    });
    expect(parseReview(0, "FIX: a\n**PASS**.")).toEqual({ outcome: "pass", note: "" });
    expect(parseReview(0, "FIX: a\nPASS but\nPASSED\nFIXES: b").note).toBe("a");
    expect(parseReview(0, "DECISION:  **")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
  });

  it("is quick on long runs of blank lines, spaces and decorations", () => {
    const { value, ms } = timed(() => [
      parseReview(0, `${"\n".repeat(LONG)}x`),
      parseReview(0, `FIX: a${" *".repeat(LONG)}b`),
      parseReview(0, `PASS${" ".repeat(LONG)}x`),
      parseNotes(`${"\n".repeat(LONG)}NOTE: a`),
      parseNotes(`NOTE:${" `".repeat(LONG)}`),
    ]);
    expect(value[0]).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
    expect(value[1]).toEqual({ outcome: "fix", note: `a${" *".repeat(LONG)}b` });
    expect(value[2]).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
    expect(value[3]).toEqual(["a"]);
    expect(value[4]).toEqual([]);
    expect(ms).toBeLessThan(FAST_MS);
  });
});

describe("only a real question is a DECISION", () => {
  it("keeps a DECISION that names a rule or a D-id in the tree", () => {
    expect(namesRuleOrDecision("It changes what v12 decides syntax for.", [])).toBe(true);
    expect(namesRuleOrDecision("Escalate decisions: a new default.", [])).toBe(true);
    expect(namesRuleOrDecision("The result differs from v12 on purpose.", [])).toBe(true);
    expect(namesRuleOrDecision("It contradicts D226.", [226])).toBe(true);
    expect(namesRuleOrDecision("It contradicts D999.", [226])).toBe(false);
    const answer = { outcome: "decision" as const, note: "It contradicts D226." };
    expect(realDecision(answer, [226])).toEqual(answer);
  });

  it("reads a DECISION that names neither as a FIX with its sentence", () => {
    expect(realDecision({ outcome: "decision", note: "The tests are slow." }, [1, 2])).toEqual({ outcome: "fix", note: "The tests are slow." });
    // No answer at all, a PASS and a FIX stay as they are.
    expect(realDecision({ outcome: "decision", note: NO_REVIEW_ANSWER }, [])).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
    expect(realDecision({ outcome: "pass", note: "" }, [])).toEqual({ outcome: "pass", note: "" });
  });
});

const BASE = { pr: 7513, title: "fix(er): keep the label", url: "https://github.com/mermaid-js/mermaid/pull/7513", rules: "Mermaid's rules.", checks: ["The generated files check found nothing the pin did not have."], base: "1234567", diff: "+a\n" };

describe("parseReview", () => {
  it("reads PASS, FIX and DECISION, the last one counting", () => {
    expect(parseReview(0, "PASS")).toEqual({ outcome: "pass", note: "" });
    expect(parseReview(0, "FIX: Add the migration note.")).toEqual({ outcome: "fix", note: "Add the migration note." });
    expect(parseReview(0, "DECISION: Changes a v12 default (D401).")).toEqual({ outcome: "decision", note: "Changes a v12 default (D401)." });
    expect(parseReview(0, "FIX: a\nDECISION: b").outcome).toBe("decision");
  });

  it("keeps the NOTE lines with PASS, and with FIX, and they are not a send-back by themselves", () => {
    const passed = parseReview(0, "NOTE: Move the helper above the doc comment.\n- **NOTE:** Rename `x`.\nPASS");
    expect(passed).toEqual({ outcome: "pass", note: "", notes: ["Move the helper above the doc comment.", "Rename `x`."] });
    expect(parseReview(0, "NOTE: Wording.\nFIX: Add the migration note.")).toEqual({ outcome: "fix", note: "Add the migration note.", notes: ["Wording."] });
    expect(parseReview(0, "NOTE: Style.\nDECISION: Changes a default (D1).")).toEqual({ outcome: "decision", note: "Changes a default (D1).", notes: ["Style."] });
    expect(parseReview(0, "NOTE: Only a note.")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER, notes: ["Only a note."] });
    expect(parseReview(0, "NOTE: Style.\nFIX:")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER, notes: ["Style."] });
  });

  it("keeps five notes of six, in order, and skips an empty one", () => {
    const six = Array.from({ length: 6 }, (_, i) => `NOTE: Point ${i + 1}.`).join("\n");
    const out = parseReview(0, `${six}\nNOTE:\nPASS`);
    expect(MAX_REVIEW_NOTES).toBe(5);
    expect(out.notes).toEqual(["Point 1.", "Point 2.", "Point 3.", "Point 4.", "Point 5."]);
    expect(parseNotes("no notes")).toEqual([]);
  });

  it("reads no notes from a failed run", () => {
    expect(parseReview(1, "NOTE: Style.\nPASS")).toEqual({ outcome: "decision", note: NO_REVIEW_ANSWER });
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

  it("tells the Reviewer what a FIX is and that small points are notes", () => {
    const prompt = reviewPrompt(BASE);
    expect(prompt).toContain("Answer FIX only for a change a maintainer would require before merging: Mermaid's rules, correctness, missing tests, docs or comments that now say something untrue, missing divergence entries, migration notes, fixtures or decision files, changes beyond the pull request.");
    expect(prompt).toContain("Smaller points (placement, naming, wording, style) are never FIX: write each as a line `NOTE: <one sentence>`, at most five, before your last line.");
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
