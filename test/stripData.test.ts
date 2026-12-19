import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLedger } from "../src/ledger.js";
import type { LedgerLine } from "../src/ledger.js";
import { summarise } from "../src/report.js";
import type { RunContext } from "../src/report.js";
import { renderStrip } from "../src/strip.js";
import { barsFrom, stripSummaryFrom } from "../src/stripData.js";

const read = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const lines = readLedger(read("sample-night.ledger.jsonl"));
const context = JSON.parse(read("sample-night.context.json")) as RunContext;
const summary = summarise(lines, context);

function bar(role: LedgerLine["role"], action: "start" | "stop", t: string, step = "port", item = "pr:1@abc1234"): LedgerLine {
  return { t, leg: `${item}/port`, superstep: 1, kind: "bar", role, item, sentence: `${role} ${action}.`, loud: false, data: { action, step } };
}

describe("stripSummaryFrom", () => {
  const strip = stripSummaryFrom(lines, summary);

  it("takes the run's times and machine", () => {
    expect(strip.run.started_at).toBe(lines[0]!.t);
    expect(strip.run.ended_hm).toBe("01:23");
    expect(strip.run.report_date).toBe("21 Dec");
    expect(strip.run.machine).toContain("M1 MacBook Air");
    expect(stripSummaryFrom(lines, summary, "A test machine").run.machine).toBe("A test machine");
  });

  it("finds the kill and the resume with the down time", () => {
    expect(strip.kill).toMatchObject({ kill_hms: "22:17:58", resume_hms: "22:18:40", down_s: 42 });
  });

  it("finds the wait for the Claude window", () => {
    expect(strip.window_wait).toEqual({ reset_hms: "00:30:45" });
  });

  it("leaves the state and bar lines out of the events and keeps the others", () => {
    expect(strip.events.length).toBe(lines.filter((l) => l.kind !== "state" && l.kind !== "bar").length);
    expect(strip.events.every((e) => e.kind !== "bar" && e.kind !== "state")).toBe(true);
  });

  it("draws one wait bar for each stretch the Gate waited on SonarQube", () => {
    expect(strip.bars.filter((b) => b.kind === "wait").length).toBe(lines.filter((l) => l.kind === "state" && l.data.state === "waiting").length);
  });

  it("carries the boxes and the item verdicts", () => {
    expect(strip.totals.boxes).toHaveLength(summary.boxes.length);
    expect(strip.items.length).toBe(summary.items.length);
  });

  it("feeds the renderer without error, the same way each time", () => {
    const a = renderStrip(strip, { width: 1280 });
    expect(a.startsWith("<svg")).toBe(true);
    expect(renderStrip(stripSummaryFrom(lines, summary), { width: 1280 })).toBe(a);
  });

  it("has no kill and no wait for a night without them", () => {
    const calm = lines.filter((l) => l.kind !== "kill" && l.kind !== "resume" && l.kind !== "window.wait");
    const s = stripSummaryFrom(calm, summarise(calm, context));
    expect(s.kill).toBeUndefined();
    expect(s.window_wait).toBeUndefined();
  });

  it("works for a ledger with no lines at all", () => {
    const s = stripSummaryFrom([], summarise([], context));
    expect(s.events).toEqual([]);
    expect(s.bars).toEqual([]);
  });

  it("reports a kill with no resume yet", () => {
    const killOnly = lines.filter((l) => l.kind !== "resume");
    const s = stripSummaryFrom(killOnly, summarise(killOnly, context));
    expect(s.kill?.resume_at).toBeUndefined();
    expect(s.kill?.down_s).toBeUndefined();
  });
});

describe("barsFrom", () => {
  it("pairs a start with its stop", () => {
    const bars = barsFrom([bar("Porter", "start", "2026-12-21T20:00:00+05:30"), bar("Porter", "stop", "2026-12-21T20:10:00+05:30")], "2026-12-21T21:00:00+05:30");
    expect(bars).toEqual([{ role: "Porter", start: "2026-12-21T20:00:00+05:30", end: "2026-12-21T20:10:00+05:30", kind: "work", item: "pr:1@abc1234" }]);
  });

  it("ends a bar that never stopped at the run's end", () => {
    const bars = barsFrom([bar("Porter", "start", "2026-12-21T20:00:00+05:30")], "2026-12-21T21:00:00+05:30");
    expect(bars[0]!.end).toBe("2026-12-21T21:00:00+05:30");
  });

  it("ends a bar that was cut short at the kill line", () => {
    const kill: LedgerLine = { t: "2026-12-21T20:05:00+05:30", leg: "run", superstep: 9, kind: "kill", role: "Supervisor", item: null, sentence: "Killed.", loud: true, data: {} };
    const bars = barsFrom([bar("Porter", "start", "2026-12-21T20:00:00+05:30"), kill], "2026-12-21T21:00:00+05:30");
    expect(bars[0]!.end).toBe(kill.t);
  });

  it("ends the first try where the same step starts again after a kill", () => {
    const bars = barsFrom(
      [bar("Porter", "start", "2026-12-21T20:00:00+05:30"), bar("Porter", "start", "2026-12-21T20:30:00+05:30"), bar("Porter", "stop", "2026-12-21T20:40:00+05:30")],
      "2026-12-21T21:00:00+05:30",
    );
    expect(bars.map((b) => [b.start.slice(11, 16), b.end.slice(11, 16)])).toEqual([["20:00", "20:30"], ["20:30", "20:40"]]);
  });

  it("marks a bar wasted when a Tirion attempt ended without a result", () => {
    const wasted: LedgerLine = { t: "2026-12-21T20:12:00+05:30", leg: "x", superstep: 3, kind: "tirion.wasted", role: "Porter", item: "pr:1@abc1234", sentence: "Wasted.", loud: false, data: {} };
    const bars = barsFrom([bar("Porter", "start", "2026-12-21T20:00:00+05:30"), bar("Porter", "stop", "2026-12-21T20:10:00+05:30"), wasted], "2026-12-21T21:00:00+05:30");
    expect(bars[0]!.kind).toBe("wasted");
  });

  it("draws no bar for a role that has no row", () => {
    expect(barsFrom([bar("Clerk", "start", "2026-12-21T20:00:00+05:30"), bar("Clerk", "stop", "2026-12-21T20:10:00+05:30")], "2026-12-21T21:00:00+05:30")).toEqual([]);
  });
});
