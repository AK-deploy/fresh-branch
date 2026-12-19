import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLedger } from "../src/ledger.js";
import type { IssueEdit } from "../src/github.js";
import type { LastReport } from "../src/lastReport.js";
import { judgeTicks, nextRunActions, parseTicks, whoTicked } from "../src/readback.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("parseTicks, read in parts", () => {
  it("reads a box line with its hidden id at the end as before", () => {
    expect(parseTicks("* [x] Merge it <!--fb:2026-12-21:merge:7311-->  \n- [ ] Raise <!-- fb:r_1.a-b:cap -->")).toEqual([
      { id: "2026-12-21:merge:7311", kind: "merge", pr: 7311, ticked: true },
      { id: "r_1.a-b:cap", kind: "cap", pr: null, ticked: false },
    ]);
    for (const line of [
      "- [x] a --> b <!-- fb:2026-12-21:merge:7311 -->",
      "- [x] a <!-- fb:2026-12-21:merge:7311 --> x",
      "- [x] a <!-- fb:2026-12-21:merge:7311 --> -->",
      "- [x] a <!-- fb:2026-12-21:merge:7311:9 -->",
      "- [x] a <!-- fb:_x:merge:7311 -->",
      "- [x] a <!-- fb:2026-12-21:Merge:7311 -->",
      "- [x] a <!-- fb:2026-12-21:merge:73a -->",
      "- [x] a <!-- xb:2026-12-21:merge:7311 -->",
      "-[x] a <!-- fb:2026-12-21:merge:7311 -->",
    ]) {
      expect(parseTicks(line)).toEqual([]);
    }
  });

  it("is quick on a long box line with no id, or a comment that never closes", () => {
    const { value, ms } = timed(() => [parseTicks(`- [ ] ${"a".repeat(LONG)}`), parseTicks(`- [ ] <!--${" ".repeat(LONG)}`), parseTicks(`- [ ] ${"<!-".repeat(LONG)}`)]);
    expect(value).toEqual([[], [], []]);
    expect(ms).toBeLessThan(FAST_MS);
  });
});
import { boxId, renderIssue, summarise, type RunContext } from "../src/report.js";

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
    const offered = summary.boxes.map((b) => boxId(summary.runId, b));
    // A port-anyway, sweep-port or retry box names the upstream head the report judged.
    expect(ticks.filter((t) => t.kind === "retry").every((t) => t.head === "08e038d")).toBe(true);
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

/** An edit of the issue: GitHub's record holds the whole body at that revision. */
const edit = (login: string | null, editedAt: string, ...lines: string[]): IssueEdit => ({ login, editedAt, body: lines.join("\n") });
const MERGE = "- [x] Merge 6970. <!-- fb:2026-12-21:merge:6970 -->";
const OPEN_MERGE = "- [ ] Merge 6970. <!-- fb:2026-12-21:merge:6970 -->";
const RETRY = "- [x] Try 2 again. <!-- fb:2026-12-21:retry:2 -->";

describe("whoTicked", () => {
  it("reads GitHub's real edit history: the owner ticked merge 1 at the time of the newest revision", () => {
    const edits = (JSON.parse(read("user-content-edits.real.json")) as { data: { repository: { issue: { userContentEdits: { nodes: { editedAt: string; editor: { login: string }; diff: string }[] } } } } }).data.repository.issue.userContentEdits.nodes.map((n) => ({ login: n.editor.login, editedAt: n.editedAt, body: n.diff }));
    const who = whoTicked(edits);
    expect([...who]).toEqual([["test:merge:1", { login: "AkashKumar7902", at: "2026-12-18T12:27:41Z" }]]);
    const current = parseTicks(edits[0]!.body);
    expect(current.map((t) => [t.id, t.ticked])).toEqual([["test:merge:1", true], ["test:merge:2", false]]);
    const last: LastReport = { runId: "test", runDate: "2026-12-18", mergeCap: 5, mergeCapNext: 8, offered: current.map((t) => ({ marker: t.id, kind: t.kind, pr: t.pr, headSha: null })) };
    const out = judgeTicks({ ticks: current, edits, owner: "AkashKumar7902", last });
    expect(out.counted).toEqual([{ marker: "test:merge:1", kind: "merge", pr: 1, login: "AkashKumar7902", time: "2026-12-18T12:27:41Z" }]);
    expect(out.ignored).toEqual([]);
  });

  it("takes the login and time of the revision that ticked the box after one that had it unticked", () => {
    const who = whoTicked([edit("owner", "2026-12-21T02:00:00Z", MERGE), edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE)]);
    expect(who.get("2026-12-21:merge:6970")).toEqual({ login: "owner", at: "2026-12-21T02:00:00Z" });
  });

  it("takes a box that was absent from the revision before it", () => {
    const who = whoTicked([edit("owner", "2026-12-21T02:00:00Z", MERGE, RETRY), edit("bob", "2026-12-21T01:00:00Z", RETRY)]);
    expect(who.get("2026-12-21:merge:6970")?.login).toBe("owner");
    expect(who.get("2026-12-21:retry:2")?.login).toBe("bob");
  });

  it("keeps the first tick when later revisions leave the box ticked, whoever edits them", () => {
    const edits = [edit("bob", "2026-12-21T03:00:00Z", MERGE, RETRY), edit("owner", "2026-12-21T02:00:00Z", MERGE), edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE)];
    const who = whoTicked(edits);
    expect(who.get("2026-12-21:merge:6970")).toEqual({ login: "owner", at: "2026-12-21T02:00:00Z" });
    expect(who.get("2026-12-21:retry:2")).toEqual({ login: "bob", at: "2026-12-21T03:00:00Z" });
  });

  it("takes the newest tick when a box was ticked, unticked and ticked again", () => {
    const edits = [edit("bob", "2026-12-21T04:00:00Z", MERGE), edit("owner", "2026-12-21T03:00:00Z", OPEN_MERGE), edit("owner", "2026-12-21T02:00:00Z", MERGE), edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE)];
    expect(whoTicked(edits).get("2026-12-21:merge:6970")).toEqual({ login: "bob", at: "2026-12-21T04:00:00Z" });
  });

  it("does not count a box that was ticked and later unticked", () => {
    const edits = [edit("owner", "2026-12-21T03:00:00Z", OPEN_MERGE), edit("owner", "2026-12-21T02:00:00Z", MERGE), edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE)];
    expect(whoTicked(edits).size).toBe(0);
    const removed = [edit("owner", "2026-12-21T03:00:00Z", "Nothing here."), edit("owner", "2026-12-21T02:00:00Z", MERGE)];
    expect(whoTicked(removed).size).toBe(0);
    // A tick the body still shows is not counted when the history says it was unticked: nobody ticked it.
    const out = judgeTicks({ ticks: parseTicks(MERGE), edits, owner: "owner", last: { runId: "2026-12-21", runDate: "2026-12-21", mergeCap: 5, mergeCapNext: 8, offered: [{ marker: "2026-12-21:merge:6970", kind: "merge", pr: 6970, headSha: null }] } });
    expect(out.counted).toEqual([]);
    expect(out.ignored[0]!.reason).toBe("GitHub's edit history does not show who ticked it.");
  });

  it("takes the first revision as the tick of a box that was ticked from the start", () => {
    expect(whoTicked([edit("owner", "2026-12-21T01:00:00Z", MERGE), edit("owner", "2026-12-21T01:00:00Z", MERGE)]).get("2026-12-21:merge:6970")).toEqual({ login: "owner", at: "2026-12-21T01:00:00Z" });
    expect(whoTicked([]).size).toBe(0);
  });

  it("puts the revisions oldest first by their times, and keeps GitHub's order for equal times", () => {
    const older = edit("bob", "2026-12-21T01:00:00Z", OPEN_MERGE);
    const newer = edit("owner", "2026-12-21T03:00:00Z", MERGE);
    expect(whoTicked([older, newer]).get("2026-12-21:merge:6970")?.login).toBe("owner");
    expect(whoTicked([newer, older]).get("2026-12-21:merge:6970")?.login).toBe("owner");
    const same = whoTicked([edit("owner", "2026-12-21T01:00:00Z", MERGE), edit("bob", "2026-12-21T01:00:00Z", OPEN_MERGE)]);
    expect(same.get("2026-12-21:merge:6970")?.login).toBe("owner");
  });

  it("keeps an edit whose editor is not named, and copes with a time it cannot read", () => {
    const who = whoTicked([edit(null, "not a time", MERGE, RETRY), edit("owner", "also not a time", RETRY.replace("[x]", "[ ]"))]);
    expect(who.get("2026-12-21:merge:6970")).toEqual({ login: null, at: "not a time" });
    expect(who.get("2026-12-21:retry:2")?.login).toBeNull();
  });

  it("counts a box listed twice as ticked only when every line is, so a line added by someone else cannot tick it", () => {
    expect(whoTicked([edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE, MERGE)]).get("2026-12-21:merge:6970")).toBeUndefined();
    expect(whoTicked([edit("owner", "2026-12-21T01:00:00Z", MERGE, MERGE)]).get("2026-12-21:merge:6970")?.login).toBe("owner");
  });
});

describe("a line that is not a box line by itself", () => {
  const OPEN_OWN = "- [ ] Let the next run merge up to 5 of its own ports. <!-- fb:2026-12-21:own-merges -->";

  it("reads a box only from a line that is `- [x] ... <!-- fb:... -->` on its own", () => {
    // A comment mark inside the text, a second id on the line or a marker on a line of its own is not a box line.
    expect(parseTicks("- [x] ok <!-- hidden --> text <!-- fb:2026-12-21:own-merges -->")).toEqual([]);
    expect(parseTicks("- [x] ok\n<!-- fb:2026-12-21:own-merges -->")).toEqual([]);
    expect(parseTicks("- [x] ok <!-- fb:2026-12-21:cap --> and then --> <!-- fb:2026-12-21:own-merges -->")).toEqual([]);
  });

  it("reads a line after a bare \\r, a \\r\\n or a U+2028 as a line of its own", () => {
    for (const sep of ["\r", "\r\n", "\n", "\u2028", "\u2029"]) {
      const ticks = parseTicks(`- [x] ok${sep}- [x] x <!-- fb:2026-12-21:own-merges -->${sep}- [ ] y <!-- fb:2026-12-21:cap -->`);
      expect(ticks.map((t) => [t.kind, t.ticked])).toEqual([["own-merges", true], ["cap", false]]);
    }
    // A marker split from its text by a line break is still not a box line.
    expect(parseTicks("- [x] ok\r<!-- fb:2026-12-21:own-merges -->")).toEqual([]);
  });

  it("does not let a ticked line planted beside an unticked box tick it", () => {
    const planted = `${OPEN_OWN}\n- [x] ok <!-- fb:2026-12-21:own-merges -->`;
    expect(whoTicked([edit("owner", "2026-12-21T01:00:00Z", planted)]).size).toBe(0);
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
  const OLD = "- [x] Old. <!-- fb:2026-12-20:merge:6970 -->";
  const TYPED = "- [x] Typed. <!-- fb:2026-12-21:merge:5 -->";
  const OPEN_CAP = "- [ ] Open. <!-- fb:2026-12-21:cap -->";
  const body = [MERGE, RETRY, OLD, OPEN_CAP, TYPED].join("\n");
  // Newest first, as GitHub lists them: each revision is the whole body.
  const edits = [
    edit("owner", "2026-12-21T03:00:00Z", MERGE, RETRY, OLD, OPEN_CAP, TYPED),
    edit("Bob", "2026-12-21T02:00:00Z", OPEN_MERGE, RETRY, OLD, OPEN_CAP, TYPED),
    edit("owner", "2026-12-21T01:00:00Z", OPEN_MERGE, "- [ ] Try 2 again. <!-- fb:2026-12-21:retry:2 -->", OLD, OPEN_CAP, TYPED),
    edit("owner", "2026-12-21T00:30:00Z", OPEN_MERGE, "- [ ] Try 2 again. <!-- fb:2026-12-21:retry:2 -->", "- [ ] Old. <!-- fb:2026-12-20:merge:6970 -->", OPEN_CAP, "- [ ] Typed. <!-- fb:2026-12-21:merge:5 -->"),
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
    const unnamed = judgeTicks({ ticks: parseTicks(MERGE), edits: [edit(null, "2026-12-21T03:00:00Z", MERGE)], owner: "owner", last });
    expect(unnamed.ignored[0]!.reason).toBe("GitHub's edit history does not show who ticked it.");
  });

  it("counts nothing without a record of the offered report, and a box listed twice once", () => {
    expect(judgeTicks({ ticks: parseTicks(MERGE), edits, owner: "owner", last: null }).ignored[0]!.reason).toBe("No report was recorded as offered, so no box counts.");
    const twice = judgeTicks({ ticks: parseTicks(`${MERGE}\n${MERGE}`), edits, owner: "owner", last });
    expect(twice.counted).toHaveLength(1);
  });

  it("ignores the ticks of a report an earlier run already used, and still says a tick of another run is of another run", () => {
    const out = judgeTicks({ ticks: parseTicks(body), edits, owner: "owner", last, consumed: true });
    expect(out.counted).toEqual([]);
    expect(out.ignored.map((t) => [t.marker, t.reason])).toEqual([
      ["2026-12-21:merge:6970", "An earlier run already used the ticks on the report from 2026-12-21, so they do not count again."],
      ["2026-12-21:retry:2", "An earlier run already used the ticks on the report from 2026-12-21, so they do not count again."],
      ["2026-12-20:merge:6970", "It was ticked on a report of another run, not the one from 2026-12-21."],
      ["2026-12-21:merge:5", "An earlier run already used the ticks on the report from 2026-12-21, so they do not count again."],
    ]);
  });
});
