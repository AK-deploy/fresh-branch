import { describe, expect, it } from "vitest";
import { portBody, upstreamPrUrl } from "../src/prBody.js";
import { cleanOutgoing } from "../src/textLint.js";

const STAT = " packages/mermaid/src/diagrams/gantt/ganttDb.ts | 12 ++++++++----\n 1 file changed, 8 insertions(+), 4 deletions(-)";

const FULL = {
  pr: 7035,
  upstream: "mermaid-js/mermaid",
  title: "Fix for Gantt end date",
  author: "EHel00",
  verdict: { verdict: "VALID_TO_PORT", reason: "The end date is read in the wrong format." },
  decided: "Decided in D954 (https://github.com/fresh-branch/copy/issues/1).",
  stat: STAT,
  checks: ["7035: The proof passes on the port. It took 1.1 seconds.", "7035: Lint found no error in 5 changed files. It took 7.2 seconds."].map((s) => s.replace(/^7035: /, "")),
  captures: ["Rewrote the v12 capture of gantt with `pnpm --filter @mermaid-js/conformance capture:v12 gantt`, because the Porter said: The fixture changed."],
  notes: ["Move the helper above the doc comment.", "Rename the variable."],
};

describe("portBody", () => {
  it("says where the port came from, then the rest in order, with the marker last", () => {
    const body = cleanOutgoing(portBody(FULL));
    const at = (text: string): number => body.indexOf(text);
    const order = [
      "Ported from https://redirect.github.com/mermaid-js/mermaid/pull/7035: Fix for Gantt end date, by EHel00.",
      "The verdict: VALID_TO_PORT. The end date is read in the wrong format.",
      "Decided in D954 (https://github.com/fresh-branch/copy/issues/1).",
      "### Files changed",
      "ganttDb.ts | 12",
      "### Checks",
      "- The proof passes on the port. It took 1.1 seconds.",
      "### v12 captures",
      "because the Porter said: The fixture changed.",
      "### Reviewer's notes",
      "- Move the helper above the doc comment.",
      "<!-- item:7035 -->",
    ].map(at);
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body.trimEnd().endsWith("<!-- item:7035 -->")).toBe(true);
    expect(body).not.toContain("@EHel00");
  });

  it("writes the author without an at sign, even when given with one", () => {
    expect(portBody({ ...FULL, author: "@EHel00" })).toContain(", by EHel00.");
  });

  it("leaves out each part that has nothing to say, with its heading", () => {
    const body = portBody({ pr: 7035, upstream: "mermaid-js/mermaid", title: "Fix", checks: [], captures: [], notes: [], stat: "  \n" });
    expect(body).toBe("Ported from https://redirect.github.com/mermaid-js/mermaid/pull/7035: Fix.\n\n<!-- item:7035 -->\n");
    expect(body).not.toContain("###");
    expect(body).not.toContain("verdict");
  });

  it("says not checked for a verdict that was null, and names no link when the upstream is unknown", () => {
    const body = portBody({ pr: 5, upstream: "", title: "T", verdict: { verdict: null, reason: "" } });
    expect(body).toContain("Ported from upstream pull request 5: T.");
    expect(body).toContain("The verdict: not checked.");
  });

  it("ends the built part with the sessions as plain text, and says nothing without them", () => {
    const body = portBody({ ...FULL, sessions: ["sess_a", "sess_b"] });
    expect(body).toContain("\n\nBuilt by Tirion in sessions sess_a, sess_b.\n\n### Checks");
    expect(body.indexOf("ganttDb.ts | 12")).toBeLessThan(body.indexOf("Built by Tirion"));
    expect(cleanOutgoing(body)).toContain("Built by Tirion in sessions sess_a, sess_b.");
    expect(portBody({ ...FULL, sessions: [] })).not.toContain("Built by Tirion");
    expect(portBody(FULL)).not.toContain("Built by Tirion");
  });

  it("links through the redirect host", () => {
    expect(upstreamPrUrl("mermaid-js/mermaid", 9)).toBe("https://redirect.github.com/mermaid-js/mermaid/pull/9");
  });
});
