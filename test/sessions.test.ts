import { describe, expect, it } from "vitest";
import { isOurCommit } from "../src/gitOps.js";
import type { JournalEntry } from "../src/journal.js";
import { PORTER_STEPS, builtSentence, portSessionIds, sessionTrailers } from "../src/sessions.js";
import { cleanOutgoing } from "../src/textLint.js";

const ITEM = "pr:7311@08e038d";

function entry(step: string, attempt: number, startedAt: string, over: Partial<JournalEntry> = {}): JournalEntry {
  return { key: `${ITEM}/port/${step}/${attempt}`, item: ITEM, leg: "port", step, attempt, pid: null, startedAt, worktree: "/wt", logPath: `/logs/${step}-${attempt}.jsonl`, model: "m", promptFile: "/p.md", ...over };
}

const log = (id: string | null): string => `${JSON.stringify({ type: "stream_header", data: id === null ? { mode: "build" } : { session_id: id, mode: "build" } })}\n`;
const reader = (logs: Record<string, string>) => (path: string): string | null => logs[path] ?? null;

describe("portSessionIds", () => {
  it("reads the Porter's call and its send-back in the order they started, each id once", () => {
    const entries = [
      entry("send_back", 1, "2026-12-21T13:40:00.000Z"),
      entry("port", 1, "2026-12-21T13:30:00.000Z"),
      entry("review_send_back", 1, "2026-12-21T13:50:00.000Z"),
    ];
    const read = reader({ "/logs/port-1.jsonl": log("sess_one"), "/logs/send_back-1.jsonl": log("sess_two"), "/logs/review_send_back-1.jsonl": log("sess_two") });
    expect(portSessionIds(entries, ITEM, read)).toEqual(["sess_one", "sess_two"]);
  });

  it("adds nothing for a log with no session id, a missing log, or an id the outgoing cleaning could change", () => {
    const entries = [entry("port", 1, "2026-12-21T13:30:00.000Z"), entry("send_back", 1, "2026-12-21T13:40:00.000Z"), entry("late_send_back", 1, "2026-12-21T13:50:00.000Z"), entry("port_again", 1, "2026-12-21T13:55:00.000Z")];
    const read = reader({ "/logs/port-1.jsonl": log(null), "/logs/late_send_back-1.jsonl": log("sess_#12"), "/logs/port_again-1.jsonl": "not json\n" });
    expect(portSessionIds(entries, ITEM, read)).toEqual([]);
  });

  it("finds nothing when the journal has no call of the port leg's Porter", () => {
    expect(portSessionIds([], ITEM, reader({}))).toEqual([]);
    const others = [
      entry("propose", 1, "2026-12-21T13:00:00.000Z", { leg: "verdict" }),
      entry("port", 1, "2026-12-21T13:10:00.000Z", { leg: "gate-1" }),
      entry("proof", 1, "2026-12-21T13:20:00.000Z"),
      entry("port", 1, "2026-12-21T13:30:00.000Z", { item: "pr:1@abc1234" }),
    ];
    const read = (): string => log("sess_other");
    expect(portSessionIds(others, ITEM, read)).toEqual([]);
  });

  it("counts every step where the Porter works and no other", () => {
    expect([...PORTER_STEPS].sort()).toEqual(["late_send_back", "port", "port_again", "review_send_back", "send_back"]);
  });
});

describe("the trailers and the sentence", () => {
  it("writes one trailer line per id, in order, and nothing for none", () => {
    expect(sessionTrailers(["sess_a", "sess_b"])).toEqual(["Tirion-Session: sess_a", "Tirion-Session: sess_b"]);
    expect(sessionTrailers([])).toEqual([]);
  });

  it("says the sessions as plain text, and says nothing when there are none", () => {
    expect(builtSentence(["sess_a", "sess_b"])).toBe("Built by Tirion in sessions sess_a, sess_b.");
    expect(builtSentence(["sess_a"])).toBe("Built by Tirion in session sess_a.");
    expect(builtSentence([])).toBe("");
  });

  it("leaves the ids alone under the outgoing cleaning, and the commit stays ours", () => {
    const ids = ["sess_fb16d40e8155da5d", "sess_0123-abc_DEF"];
    const message = `Port 7311: fix\n\n${sessionTrailers(ids).join("\n")}\nFresh-Branch-Leg: 7311-08e038d-port`;
    expect(cleanOutgoing(message)).toBe(message);
    expect(isOurCommit(message)).toBe(true);
  });
});
