import { describe, expect, it } from "vitest";
import {
  addedEntries,
  checkDecisionFile,
  chooseDecisionId,
  decidedSentence,
  decisionIdsIn,
  decisionIdsInTable,
  decisionLine,
  onlyReplacedBy,
  replacedByLine,
  decisionPath,
  istDate,
  nextDecisionId,
  ownerAnswerText,
  readGiven,
  strayDecisionFiles,
  strayDecisionSentence,
  writeGiven,
} from "../src/decisions.js";
import type { GivenDecision } from "../src/decisions.js";

describe("decision files nobody made", () => {
  const files = ["v13/docs/decisions/D999.md", "./v13/docs/decisions/D953.md", "v13/docs/decisions/README.md", "packages/a.ts"];
  it("lets a port with an owner's answer add only its own D<n>.md", () => {
    expect(strayDecisionFiles(files, 953)).toEqual(["v13/docs/decisions/D999.md", "v13/docs/decisions/README.md"]);
  });
  it("lets a port with no owner's answer add nothing there", () => {
    expect(strayDecisionFiles(files, null)).toEqual(["v13/docs/decisions/D999.md", "v13/docs/decisions/D953.md", "v13/docs/decisions/README.md"]);
    expect(strayDecisionSentence(["v13/docs/decisions/D999.md"])).toBe("The port wrote a decision nobody made: v13/docs/decisions/D999.md.");
  });

  it("lets a port with an owner's answer point an existing decision to its own, as the decisions README says", () => {
    const withPointer = ["v13/docs/decisions/D953.md", "./v13/docs/decisions/D850.md", "v13/docs/decisions/D851.md"];
    expect(strayDecisionFiles(withPointer, 953, ["v13/docs/decisions/D850.md"])).toEqual(["v13/docs/decisions/D851.md"]);
    // With no answer of its own, a port cannot replace anything.
    expect(strayDecisionFiles(withPointer, null, ["v13/docs/decisions/D850.md"])).toEqual(["v13/docs/decisions/D953.md", "v13/docs/decisions/D850.md", "v13/docs/decisions/D851.md"]);
  });

  it("reads a change that only appends `Replaced by D<id>.` naming the port's own id, as the copy's D634 and D668 have it", () => {
    const d850 = "# D850: Gantt reads host time\n\nGantt reads the host's local time.\n\n(Knut, 2026-12-01, spec #1100.)\n";
    expect(replacedByLine(953)).toBe("Replaced by D953.");
    expect(onlyReplacedBy(d850, `${d850}\nReplaced by D953.\n`, 953)).toBe(true);
    expect(onlyReplacedBy(d850, `${d850}Replaced by D953.`, 953)).toBe(true);
    expect(onlyReplacedBy(d850.replace(/\n$/, ""), `${d850}\n\nReplaced by D953.\n\n`, 953)).toBe(true);
    // Another id, another line, an edit of the old text, a new file or no decision of its own: not a pointer.
    expect(onlyReplacedBy(d850, `${d850}\nReplaced by D952.\n`, 953)).toBe(false);
    expect(onlyReplacedBy(d850, `${d850}\nReplaced by D953 for the betas.\n`, 953)).toBe(false);
    expect(onlyReplacedBy(d850, `${d850}\nIt also covers pie.\nReplaced by D953.\n`, 953)).toBe(false);
    expect(onlyReplacedBy(d850, `${d850.replace("local", "UTC")}\nReplaced by D953.\n`, 953)).toBe(false);
    expect(onlyReplacedBy(d850, d850, 953)).toBe(false);
    expect(onlyReplacedBy(null, "Replaced by D953.\n", 953)).toBe(false);
    expect(onlyReplacedBy(d850, null, 953)).toBe(false);
    expect(onlyReplacedBy(d850, `${d850}\nReplaced by D953.\n`, null)).toBe(false);
  });
});

describe("the rows of DECISIONS.md", () => {
  it("reads the id of each row that starts with | D<n> |, and nothing else", () => {
    const table = [
      "# Decisions",
      "",
      "| ID | Decision |",
      "|----|----------|",
      "| D1 | v13 is the next major of the `mermaid` npm package. |",
      "| D2 | Compat contract: syntax sacred (refined by D22). |",
      "|D270| Gantt reads the host's time. |",
      "See D508 below.",
      "  | D9 | indented, not a row start |",
      "| D508 | Something. |",
    ].join("\r\n");
    expect(decisionIdsInTable(table)).toEqual([1, 2, 270, 508]);
    expect(decisionIdsInTable(null)).toEqual([]);
  });
});

const GIVEN: GivenDecision = { pr: 8579, item: "pr:8579@ffc35e3", id: 953, login: "owner", at: "2026-12-21T20:00:00Z", url: "https://github.com/fresh-branch/copy/issues/1", question: "It rejects `0x5`, which v12 accepts (D226)." };

describe("the decision id", () => {
  it("reads the ids of D<n>.md files only", () => {
    expect(decisionIdsIn(["D950.md", "v13/docs/decisions/D952.md", "README.md", "D12.txt", "xD9.md", ""])).toEqual([950, 952]);
  });

  it("is one more than the highest id in the tree and than any other port's unmerged id", () => {
    expect(nextDecisionId([950, 952], [], 8579)).toBe(953);
    expect(nextDecisionId([950, 952], [{ pr: 8010, id: 953, merged: false }], 8579)).toBe(954);
    expect(nextDecisionId([950, 952], [{ pr: 8010, id: 953, merged: true }], 8579)).toBe(953);
    expect(nextDecisionId([], [], 8579)).toBe(1);
  });

  it("keeps the id the pull request was given while nothing took it since", () => {
    expect(nextDecisionId([952], [{ pr: 8579, id: 953, merged: false }, { pr: 8010, id: 954, merged: false }], 8579)).toBe(953);
    // The tree now has that id (another port merged it), so a new one is given.
    expect(nextDecisionId([953], [{ pr: 8579, id: 953, merged: false }], 8579)).toBe(954);
  });

  it("keeps D953 for the 7035 send-back and says why an id moved", () => {
    // Base highest D952; the port's own D953.md is not among the ids taken.
    expect(chooseDecisionId([950, 952], [{ pr: 7035, id: 953, merged: false }], 7035)).toEqual({ id: 953, had: 953, kept: true, reason: null });
    expect(chooseDecisionId([950, 952], [], 7035)).toEqual({ id: 953, had: null, kept: false, reason: null });
    expect(chooseDecisionId([952, 953], [{ pr: 7035, id: 953, merged: false }], 7035).reason).toBe("The decision id of pull request 7035 moved from D953 to D954: D953 is now taken on the port's base or on the base branch.");
    expect(chooseDecisionId([952], [{ pr: 7035, id: 953, merged: false }, { pr: 8010, id: 953, merged: false }], 7035)).toMatchObject({ id: 954, had: 953, kept: false });
    // A merged earlier id of the same pull request is no longer its own.
    expect(chooseDecisionId([952], [{ pr: 7035, id: 953, merged: true }], 7035)).toMatchObject({ id: 953, had: null });
  });
});

describe("what the Porter is told and what goes out", () => {
  it("writes the date on the IST clock, the last line and the decided sentence", () => {
    expect(istDate("2026-12-21T20:00:00Z")).toBe("2026-12-22");
    expect(istDate("not a time")).toBe("not a time");
    expect(decisionLine(GIVEN)).toBe("(owner, 2026-12-22, https://github.com/fresh-branch/copy/issues/1.)");
    expect(decidedSentence(GIVEN)).toBe("Decided in D953 (https://github.com/fresh-branch/copy/issues/1).");
    expect(decisionPath(953)).toBe("v13/docs/decisions/D953.md");
  });

  it("tells the Porter the question, the answer, the file, its format and its last line", () => {
    const text = ownerAnswerText(GIVEN);
    expect(text).toContain("The question for this pull request: It rejects `0x5`, which v12 accepts (D226).");
    expect(text).toContain("The owner answered this question on 2026-12-22 in https://github.com/fresh-branch/copy/issues/1: port it.");
    expect(text).toContain("a heading `# D953: <what is decided>`");
    expect(text).toContain("then this last line exactly: `(owner, 2026-12-22, https://github.com/fresh-branch/copy/issues/1.)`.");
    expect(text).toContain("Each divergence entry and migration note this port adds cites D953.");
  });
});

describe("the entries a port added", () => {
  const a = { id: "a", reason: "Old (D226)." };
  const b = { id: "b", reason: "New (D953)." };
  it("compares JSON arrays entry by entry, whatever the formatting", () => {
    expect(addedEntries(JSON.stringify([a]), JSON.stringify([a, b], null, 2))).toEqual([JSON.stringify(b)]);
    expect(addedEntries(null, JSON.stringify([b]))).toEqual([JSON.stringify(b)]);
    expect(addedEntries(JSON.stringify([a]), null)).toEqual([]);
  });

  it("reads a file that is not a JSON array line by line", () => {
    expect(addedEntries("[\n  old line\n", "[\n  old line\n  new line (D953)\n]")).toEqual(["new line (D953)"]);
  });
});

describe("the decision file check", () => {
  const LINE = decisionLine(GIVEN);
  const FILE = `# D953: Quadrant points keep v12's number syntax\n\nv13 now rejects hex. This differs from v12's runtime. It amends D226.\n\n${LINE}\n\n`;

  it("passes a file in the format whose divergence entries cite the id", () => {
    const out = checkDecisionFile({ id: 953, line: LINE, text: FILE, added: [{ file: "d/q.json", entries: ['{"reason":"Hex (D953)."}'] }] });
    expect(out).toMatchObject({ ok: true, missing: [] });
  });

  it("names each miss in a sentence", () => {
    expect(checkDecisionFile({ id: 953, line: LINE, text: null, added: [] }).sentence).toBe("The decision file v13/docs/decisions/D953.md is missing.");
    const bad = checkDecisionFile({ id: 953, line: LINE, text: "# D95: x\n\n(owner.)\n", added: [{ file: "d/q.json", entries: ['{"reason":"D9530"}', '{"reason":"none"}'] }] });
    expect(bad.ok).toBe(false);
    expect(bad.missing).toEqual([
      'The first line of v13/docs/decisions/D953.md does not start with "# D953: ".',
      `The last line of v13/docs/decisions/D953.md is not "${LINE}".`,
      "2 divergence entries added to d/q.json do not cite D953.",
    ]);
  });
});

describe("the state store's file", () => {
  it("reads nothing from a missing or broken file and replaces a pull request's earlier entry", () => {
    expect(readGiven(null)).toEqual([]);
    expect(readGiven("not json")).toEqual([]);
    expect(readGiven('{"given": 3}')).toEqual([]);
    const text = writeGiven([GIVEN, { ...GIVEN, pr: 8010, id: 954 }], { ...GIVEN, id: 955 });
    expect(readGiven(text).map((g) => [g.pr, g.id])).toEqual([[8010, 954], [8579, 955]]);
  });
});
