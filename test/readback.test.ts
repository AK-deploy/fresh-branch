import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLedger } from "../src/ledger.js";
import type { IssueEdit } from "../src/github.js";
import type { LastReport } from "../src/lastReport.js";
import { judgeTicks, nextRunActions, parseTicks, whoTicked } from "../src/readback.js";
import { renderIssue, summarise, type RunContext } from "../src/report.js";

const read = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function body(ticked: string[]): string {
  const box = (text: string, id: string): string => `- [${ticked.includes(id) ? "x" : " "}] ${text} <!-- fb:${id} -->`;
  return [
    "# Report, 21 Dec: Needs you",
    "",
    box("Merge 6970 (#2, sankey).", "2026-12-21:merge:6970"),
    box("Merge 7311 (#6, flowchart).", "2026-12-21:merge:7311"),
    box("Port 6100 (timeline) anyway.", "2026-12-21:port-anyway:6100"),
    box("Port 7234 (architecture).", "2026-12-21:sweep-port:7234"),
    box("Try 7610 again.", "2026-12-21:retry:7610"),
    box("Let the next run merge up to 5 of its own ports.", "2026-12-21:own-merges"),
    box("Raise the merge cap from 5 to 8.", "2026-12-21:cap"),
    "",
    "- [x] A box with no hidden id at all",
  ].join("\n");
}

describe("parseTicks", () => {
  it("lists every box with a hidden id and whether it is ticked", () => {
    const ticks = parseTicks(body(["2026-12-21:merge:7311", "2026-12-21:cap"]));
    expect(ticks).toHaveLength(7);
    expect(ticks[0]).toEqual({ id: "2026-12-21:merge:6970", kind: "merge", pr: 6970, ticked: false });
    expect(ticks[1]).toEqual({ id: "2026-12-21:merge:7311", kind: "merge", pr: 7311, ticked: true });
    expect(ticks[5]).toEqual({ id: "2026-12-21:own-merges", kind: "own-merges", pr: null, ticked: false });
    expect(ticks[6]).toEqual({ id: "2026-12-21:cap", kind: "cap", pr: null, ticked: true });
  });

  it("reads a capital X, other bullets, indents and Windows line ends", () => {
    const text = "  * [X] Merge 1. <!-- fb:2026-12-21:merge:1 -->\r\n+ [ ] Try 2 again. <!-- fb:2026-12-21:retry:2 -->\r\n";
    expect(parseTicks(text).map((t) => [t.pr, t.ticked])).toEqual([
      [1, true],
      [2, false],
    ]);
  });

  it("skips lines that are not boxes or whose id is not one this program offers", () => {
    const text = [
      "Merge 5. <!-- fb:2026-12-21:merge:5 -->",
      "- [x] Odd kind. <!-- fb:2026-12-21:delete-everything:5 -->",
      "- [x] Merge without a number. <!-- fb:2026-12-21:merge -->",
      "- [x] Cap with a number. <!-- fb:2026-12-21:cap:5 -->",
      "- [x] No date. <!-- fb:merge:5 -->",
      "- [x] Plain text with no id.",
    ].join("\n");
    expect(parseTicks(text)).toEqual([]);
  });

  it("reads back the issue that renderIssue wrote, box for box", () => {
    const context = JSON.parse(read("sample-night.context.json")) as RunContext;
    const summary = summarise(readLedger(read("sample-night.ledger.jsonl")), context);
    const issue = renderIssue(summary, { stripUrl: "s.png" });
    const ticks = parseTicks(issue.body);
    // Shown boxes come first and folded ones after, so compare as sets.
    const offered = summary.boxes.map((b) => `${summary.runId}:${b.kind}${b.pr === null ? "" : `:${b.pr}`}`);
    expect([...ticks.map((t) => t.id)].sort()).toEqual([...offered].sort());
    expect(nextRunActions(ticks, offered)).toEqual({ merges: [], retries: [], portAnyway: [], raiseCap: false, oneRunBox: false });
  });
});

describe("nextRunActions", () => {
  it("turns ticked boxes into what the next run does, in the order they appear", () => {
    const ticks = parseTicks(
      body([
        "2026-12-21:merge:7311",
        "2026-12-21:merge:6970",
        "2026-12-21:port-anyway:6100",
        "2026-12-21:sweep-port:7234",
        "2026-12-21:retry:7610",
        "2026-12-21:own-merges",
        "2026-12-21:cap",
      ]),
    );
    expect(nextRunActions(ticks)).toEqual({
      merges: [6970, 7311],
      retries: [7610],
      portAnyway: [6100, 7234],
      raiseCap: true,
      oneRunBox: true,
    });
  });

  it("does nothing for unticked boxes", () => {
    expect(nextRunActions(parseTicks(body([])))).toEqual({ merges: [], retries: [], portAnyway: [], raiseCap: false, oneRunBox: false });
  });

  it("ignores a ticked box on an id the report never offered", () => {
    const offered = ["2026-12-21:merge:6970", "2026-12-21:cap"];
    const ticks = parseTicks(
      [
        "- [x] Merge 6970. <!-- fb:2026-12-21:merge:6970 -->",
        "- [x] Merge 9999, never offered. <!-- fb:2026-12-21:merge:9999 -->",
        "- [x] Cap from another night. <!-- fb:2026-12-20:cap -->",
        "- [x] Raise the cap. <!-- fb:2026-12-21:cap -->",
        "- [x] Own merges, never offered. <!-- fb:2026-12-21:own-merges -->",
      ].join("\n"),
    );
    expect(nextRunActions(ticks, offered)).toEqual({ merges: [6970], retries: [], portAnyway: [], raiseCap: true, oneRunBox: false });
  });

  it("counts a box that appears twice once", () => {
    const ticks = parseTicks(
      "- [x] Merge 1. <!-- fb:2026-12-21:merge:1 -->\n- [x] Merge 1 again. <!-- fb:2026-12-21:merge:1 -->",
    );
    expect(nextRunActions(ticks).merges).toEqual([1]);
  });
});

const edit = (login: string | null, editedAt: string, ...diff: string[]): IssueEdit => ({ login, editedAt, diff: diff.join("\n") });
const MERGE = "- [x] Merge 6970. <!-- fb:2026-12-21:merge:6970 -->";
const OPEN_MERGE = "- [ ] Merge 6970. <!-- fb:2026-12-21:merge:6970 -->";

describe("whoTicked", () => {
  it("takes the login and time of the edit whose diff added the ticked line", () => {
    const who = whoTicked([edit("owner", "2026-12-21T02:00:00Z", "@@ -1 +1 @@", `-${OPEN_MERGE}`, `+${MERGE}`)]);
    expect(who.get("2026-12-21:merge:6970")).toEqual({ login: "owner", at: "2026-12-21T02:00:00Z" });
  });

  it("takes the newest edit that ticked it, however the history is ordered", () => {
    const older = edit("bob", "2026-12-21T01:00:00Z", `+${MERGE}`);
    const newer = edit("owner", "2026-12-21T03:00:00Z", `+${MERGE}`);
    expect(whoTicked([older, newer]).get("2026-12-21:merge:6970")?.login).toBe("owner");
    expect(whoTicked([newer, older]).get("2026-12-21:merge:6970")?.login).toBe("owner");
  });

  it("does not take an unticked line, a context line, or a line that moved while staying ticked", () => {
    expect(whoTicked([edit("owner", "2026-12-21T02:00:00Z", `+${OPEN_MERGE}`, ` ${MERGE}`)]).size).toBe(0);
    expect(whoTicked([edit("owner", "2026-12-21T02:00:00Z", `-${MERGE}`, `+${MERGE}`)]).size).toBe(0);
  });

  it("keeps an edit whose editor is not named, and copes with a time it cannot read", () => {
    const who = whoTicked([edit(null, "not a time", `+${MERGE}`), edit("owner", "also not a time", "+- [x] Try 2 again. <!-- fb:2026-12-21:retry:2 -->")]);
    expect(who.get("2026-12-21:merge:6970")).toEqual({ login: null, at: "not a time" });
    expect(who.get("2026-12-21:retry:2")?.login).toBe("owner");
  });
});

describe("judgeTicks", () => {
  const last: LastReport = {
    runId: "2026-12-21",
    runDate: "2026-12-21",
    mergeCap: 5,
    mergeCapNext: 8,
    offered: [
      { marker: "2026-12-21:merge:6970", kind: "merge", pr: 6970, headSha: "a" },
      { marker: "2026-12-21:retry:2", kind: "retry", pr: 2, headSha: null },
    ],
  };
  const body = [MERGE, "- [x] Try 2 again. <!-- fb:2026-12-21:retry:2 -->", "- [x] Old. <!-- fb:2026-12-20:merge:6970 -->", "- [ ] Open. <!-- fb:2026-12-21:cap -->", "- [x] Typed. <!-- fb:2026-12-21:merge:5 -->"].join("\n");
  const edits = [
    edit("owner", "2026-12-21T03:00:00Z", `+${MERGE}`),
    edit("Bob", "2026-12-21T02:00:00Z", "+- [x] Try 2 again. <!-- fb:2026-12-21:retry:2 -->"),
    edit("owner", "2026-12-21T01:00:00Z", "+- [x] Old. <!-- fb:2026-12-20:merge:6970 -->", "+- [x] Typed. <!-- fb:2026-12-21:merge:5 -->"),
  ];

  it("counts the owner's tick on an offered box and lists every other tick as ignored, with a reason", () => {
    const out = judgeTicks({ ticks: parseTicks(body), edits, owner: "Owner", last });
    expect(out.counted).toEqual([{ marker: "2026-12-21:merge:6970", kind: "merge", pr: 6970, login: "owner", time: "2026-12-21T03:00:00Z" }]);
    expect(out.ignored.map((t) => [t.marker, t.login, t.reason])).toEqual([
      ["2026-12-21:retry:2", "Bob", "Bob ticked it, and only Owner counts."],
      ["2026-12-20:merge:6970", "owner", "It was ticked on a report of another run, not the one from 2026-12-21."],
      ["2026-12-21:merge:5", "owner", "The report from 2026-12-21 did not offer this box."],
    ]);
  });

  it("ignores a tick the edit history does not explain", () => {
    const out = judgeTicks({ ticks: parseTicks(MERGE), edits: [], owner: "owner", last });
    expect(out.counted).toEqual([]);
    expect(out.ignored).toEqual([{ marker: "2026-12-21:merge:6970", kind: "merge", pr: 6970, login: null, time: null, reason: "GitHub's edit history does not show who ticked it." }]);
    const unnamed = judgeTicks({ ticks: parseTicks(MERGE), edits: [edit(null, "2026-12-21T03:00:00Z", `+${MERGE}`)], owner: "owner", last });
    expect(unnamed.ignored[0]!.reason).toBe("GitHub's edit history does not show who ticked it.");
  });

  it("counts nothing without a record of the offered report, and a box listed twice once", () => {
    expect(judgeTicks({ ticks: parseTicks(MERGE), edits, owner: "owner", last: null }).ignored[0]!.reason).toBe("No report was recorded as offered, so no box counts.");
    const twice = judgeTicks({ ticks: parseTicks(`${MERGE}\n${MERGE}`), edits, owner: "owner", last });
    expect(twice.counted).toHaveLength(1);
  });
});
