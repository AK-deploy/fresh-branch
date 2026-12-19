import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COLOURS, decisions, renderStrip, STRIP_ROLES, type StripSummary } from "../src/strip.js";
import { nbspInParentheses } from "../src/strip.js";
import { FAST_MS, LONG, timed } from "./fast.js";

describe("nbspInParentheses", () => {
  it("makes the spaces inside each (...) pair non-breaking as before", () => {
    expect(nbspInParentheses("a (b c) d (e (f g) h) i (j k")).toBe("a (b\u00a0c) d (e\u00a0(f\u00a0g) h) i (j k");
    expect(nbspInParentheses(") a b (")).toBe(") a b (");
  });

  it("is quick on a long run of opening parentheses", () => {
    const { value, ms } = timed(() => nbspInParentheses(`${"( ".repeat(LONG)}`));
    expect(value).toBe("( ".repeat(LONG));
    expect(ms).toBeLessThan(FAST_MS);
  });
});

const night = JSON.parse(readFileSync(new URL("./fixtures/strip-night.json", import.meta.url), "utf8")) as StripSummary;

function withoutKill(): StripSummary {
  const { kill: _kill, ...rest } = night;
  return rest;
}

const stopLines = (svg: string): string[] => svg.match(new RegExp(`<line [^>]*stroke="${COLOURS.stop.replace(/[().]/g, "\\$&")}"[^>]*/>`, "g")) ?? [];
const labelCount = (svg: string): number => (svg.match(/class="fb-label"/g) ?? []).length;

describe("renderStrip", () => {
  it("gives identical bytes for the same input", () => {
    const a = renderStrip(night, { width: 1280 });
    const b = renderStrip(JSON.parse(JSON.stringify(night)) as StripSummary, { width: 1280 });
    expect(a).toBe(b);
    expect(a.startsWith("<svg ")).toBe(true);
    expect(a.endsWith("</svg>")).toBe(true);
    expect(renderStrip(night, { width: 1920, until: "2026-12-21T22:40:00+05:30" })).toBe(
      renderStrip(night, { width: 1920, until: "2026-12-21T22:40:00+05:30" }),
    );
  });

  it("draws seven rows, one per role, from the rows' own geometry", () => {
    for (const width of [1920, 1280]) {
      const svg = renderStrip(night, { width });
      const top = Number(/data-rows-top="([\d.]+)"/.exec(svg)?.[1]);
      const bottom = Number(/data-rows-bottom="([\d.]+)"/.exec(svg)?.[1]);
      const pitch = width >= 1600 ? 48 : 34;
      expect(STRIP_ROLES).toHaveLength(7);
      expect((bottom - top) / pitch).toBe(7);
      for (const role of STRIP_ROLES) expect(svg).toContain(`>${role}</text>`);
      expect(svg).not.toContain(">Clerk</text>");
    }
  });

  it("draws the kill hairline and the resume hairline when the summary has a kill", () => {
    const svg = renderStrip(night, { width: 1920 });
    expect(stopLines(svg)).toHaveLength(1);
    const kill = /<line x1="([\d.]+)"[^>]*stroke="oklch\(0\.55 0\.21 28\)"/.exec(svg);
    expect(kill).not.toBeNull();
    expect(svg).toContain("Killed");
    expect(svg).toContain("22:17:58");
    expect(svg).toContain("down 42\u00a0s.");
  });

  it("holds the kill and resume lines at true length", () => {
    const svg = renderStrip(night, { width: 1920, labels: 0 });
    const xs = [...svg.matchAll(/<line x1="([\d.]+)" y1="[\d.]+" x2="[\d.]+" y2="[\d.]+" stroke="([^"]+)"/g)];
    const kill = xs.find((m) => m[2] === COLOURS.stop);
    expect(kill).toBeDefined();
    const killX = Number(kill![1]);
    // 42 seconds across a 1920 strip of 8 hours (19:00 to 02:00 is 7, so 1920-60-60-160 px) is a few pixels.
    const resume = xs.find((m) => m[2] === COLOURS.ink && Math.abs(Number(m[1]) - killX) > 0.5 && Math.abs(Number(m[1]) - killX) < 6);
    expect(resume).toBeDefined();
    const gap = Number(resume![1]) - killX;
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThan(5);
  });

  it("draws no kill hairline and no kill words without a kill", () => {
    const svg = renderStrip(withoutKill(), { width: 1920 });
    expect(stopLines(svg)).toHaveLength(0);
    expect(svg).not.toContain("Killed");
  });

  it("says the kill without the down time when asked", () => {
    expect(renderStrip(night, { width: 1920, killDown: false })).not.toContain("down 42");
  });

  it("honours the width", () => {
    for (const width of [640, 1280, 1600, 1920]) {
      const svg = renderStrip(night, { width });
      expect(svg).toContain(`width="${width}"`);
      expect(svg).toContain(`viewBox="0 0 ${width} `);
    }
    expect(renderStrip(night, { width: 1280 })).not.toBe(renderStrip(night, { width: 1920 }));
  });

  it("caps the labels at the number asked for, and at 12 and 5 by default", () => {
    expect(labelCount(renderStrip(night, { width: 1920, labels: 0 }))).toBe(0);
    expect(labelCount(renderStrip(night, { width: 1920, labels: 1 }))).toBe(1);
    expect(labelCount(renderStrip(night, { width: 1920, labels: 3 }))).toBeLessThanOrEqual(3);
    expect(labelCount(renderStrip(night, { width: 1920, labels: 3 }))).toBeGreaterThan(0);
    expect(labelCount(renderStrip(night, { width: 1920 }))).toBeLessThanOrEqual(12);
    expect(labelCount(renderStrip(night, { width: 1280 }))).toBeLessThanOrEqual(5);
    expect(labelCount(renderStrip(night, { width: 1280, labels: 5 }))).toBeGreaterThan(0);
    expect(labelCount(renderStrip(night, { width: 1920, labels: -2 }))).toBe(0);
  });

  it("gives the kill the first label, in the stopped hue", () => {
    const svg = renderStrip(night, { width: 1920, labels: 1 });
    expect(svg).toContain(`<tspan font-weight="700" fill="${COLOURS.stop}">Killed</tspan>`);
  });

  it("uses red only for stopped and teal for needs-you", () => {
    const svg = renderStrip(night, { width: 1920 });
    const squares = svg.match(/class="fb-mark"/g) ?? [];
    expect(squares).toHaveLength(night.totals.boxes.length);
    for (const m of svg.matchAll(/<rect [^>]*fill="([^"]+)"[^>]*class="fb-mark"/g)) expect(m[1]).toBe(COLOURS.need);
    expect(svg).toContain(`fill="${COLOURS.stop}" stroke="${COLOURS.paper}"`);
  });

  it("colours the words 'parked' and 'yours to decide' in their hues", () => {
    const svg = renderStrip(night, { width: 1920, labels: 40 });
    expect(svg).toContain(`fill="${COLOURS.stop}">parked</tspan>`);
    expect(svg).toContain(`fill="${COLOURS.need}">yours\u00a0to\u00a0decide</tspan>`);
  });

  it("draws only what the summary held by the 'until' time, plus the now line", () => {
    const early = renderStrip(night, { width: 1920, until: "2026-12-21T20:30:00+05:30" });
    expect(stopLines(early)).toHaveLength(0);
    expect(early).toContain(">20:30</text>");
    expect(early).toContain("19:02 to 20:30 IST");
    const down = renderStrip(night, { width: 1920, until: "2026-12-21T22:18:10+05:30" });
    expect(stopLines(down)).toHaveLength(1);
    expect(down).toContain(">Killed</tspan>");
    expect(down).not.toContain("back 22:18:40");
    const after = renderStrip(night, { width: 1920, until: "2026-12-21T22:40:00+05:30" });
    expect(after).toContain("back");
    expect(after).toContain("22:18:40");
    const mid = renderStrip(night, { width: 1920, until: "2026-12-22T00:20:00+05:30", labels: 40 });
    expect(mid).toContain(">Claude window:</text>");
    expect(mid).toContain("waiting since 00:12.");
    const roomy = renderStrip(night, { width: 1280, until: "2026-12-22T01:10:00+05:30" });
    expect(roomy).toMatch(/>01:10<\/text>/);
    expect(roomy).not.toMatch(/text-anchor="end"[^>]*>01:10<\/text>/);
    // Too near the right edge for the clock to sit right of the line: it hangs left.
    const late = renderStrip(night, { width: 600, until: "2026-12-22T01:23:00+05:30" });
    expect(late).toMatch(/text-anchor="end"[^>]*>01:23<\/text>/);
    expect(renderStrip(night, { width: 1920, until: "2026-12-22T01:23:53+05:30" })).not.toContain(">01:23</text>");
  });

  it("draws the optional marks: PR numbers, a thread, the ruler, the footer and the lens window", () => {
    const threadId = night.items.find((i) => i.pr === 7611)!.id;
    const svg = renderStrip(night, {
      width: 1920,
      prs: true,
      thread: threadId,
      ruler: true,
      footer: true,
      lensWindow: { from: "2026-12-21T22:15:00+05:30", to: "2026-12-21T22:21:00+05:30" },
      labels: 6,
    });
    expect(svg).toContain(">7611</text>");
    expect(svg).toContain(`fill="${COLOURS.ink}" font-weight="700">7611`);
    expect(svg).toContain(`${night.run.run_minutes}\u00a0min, 19:02 to 01:23`);
    expect(svg).toContain(`${night.run.machine}.`);
    expect(svg).toContain('fill="none" stroke=');
    expect(svg).toContain('stroke-width="1.5"/><rect');
    expect(renderStrip(night, { width: 1920, prs: true, until: "2026-12-21T20:30:00+05:30" })).toContain("<text");
  });

  it("takes the type from a named scale and from overrides, and a fixed height", () => {
    const phone = renderStrip(night, { width: 640, scale: "phone", labels: 0 });
    expect(phone).toContain('font-size="16"');
    const live = renderStrip(night, { width: 1000, scale: "live", labels: 0 });
    expect(live).toContain('font-size="20"');
    const big = renderStrip(night, { width: 1280, type: { S: 24 }, height: 500, labels: 0 });
    expect(big).toContain('height="500"');
    expect(big).toContain('font-size="24"');
  });

  it("escapes text from the summary", () => {
    const hostile: StripSummary = {
      ...night,
      run: { ...night.run, report_date: '21 <Dec> & "so"', machine: "M1 <b>" },
    };
    const svg = renderStrip(hostile, { width: 1280, footer: true });
    expect(svg).toContain("21 &lt;Dec&gt; &amp; &quot;so&quot;");
    expect(svg).toContain("M1 &lt;b&gt;.");
    expect(svg).not.toContain("<b>");
  });

  it("draws hatched window wait, wait outlines, wasted bars and the run's end", () => {
    const svg = renderStrip(night, { width: 1920 });
    expect(svg).toContain('fill="url(#fb-hatch)"');
    expect(svg).toContain(`stroke="${COLOURS.waitLine}"`);
    expect(svg).toContain(`fill="${COLOURS.wasted}"`);
    const noWindow: StripSummary = { ...night, window_wait: undefined };
    expect(renderStrip(noWindow, { width: 1920 })).not.toContain('fill="url(#fb-hatch)"');
  });

  it("copes with a summary that has no events, bars or boxes", () => {
    const bare: StripSummary = { ...withoutKill(), items: [], events: [], bars: [], totals: { boxes: [] } };
    const svg = renderStrip(bare, { width: 1280, footer: true, ruler: true });
    expect(svg).toContain("<svg ");
    for (const role of STRIP_ROLES) expect(svg).toContain(`>${role}</text>`);
  });

  it("shows a kill that never resumed without a resume line or a back time", () => {
    const { resume_at: _a, resume_hms: _b, down_s: _c, ...killOnly } = night.kill!;
    const svg = renderStrip({ ...night, kill: killOnly }, { width: 1920 });
    expect(svg).toContain(">Killed</tspan>");
    expect(svg).not.toContain(", back");
    expect(svg).not.toContain("22:18:40");
  });
});

describe("decisions", () => {
  it("places one square per box, each on the row that raised it", () => {
    const placed = decisions(night);
    expect(placed).toHaveLength(night.totals.boxes.length);
    for (const d of placed) expect((STRIP_ROLES as readonly string[]).includes(d.role)).toBe(true);
    expect(placed.find((d) => d.box.kind === "merge")).toBeDefined();
    expect(placed.find((d) => d.box.kind === "retry")?.role).toBe("Gate");
  });

  it("places a port-anyway box at the proof.disagree line that raised it, on the Verdict row", () => {
    const t = "2026-12-21T20:10:00+05:30";
    const raised: StripSummary = {
      ...night,
      items: [{ id: "pr:6970@f91e089", pr: 6970, verdict: "NEEDS_DECISION" }],
      events: [
        { t, hm: "20:10", role: "Verdict", item: "pr:6970@f91e089", kind: "proof.disagree", loud: true, sentence: "6970: the contributor's test passes on v13, but the code reading says the bug is still there." },
        { t: "2026-12-21T20:30:00+05:30", hm: "20:30", role: "Verdict", item: "pr:6970@f91e089", kind: "verdict", loud: true, sentence: "6970: NEEDS_DECISION. Both pass." },
      ],
      totals: { boxes: [{ kind: "port-anyway", pr: 6970 }] },
    };
    const placed = decisions(raised);
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ role: "Verdict", t: Date.parse(t) });
    expect(placed[0]!.event.kind).toBe("proof.disagree");
  });

  it("skips a box that no event raised", () => {
    const orphan: StripSummary = { ...night, totals: { boxes: [{ kind: "cap", pr: 1 }, { kind: "mystery", pr: null }] } };
    expect(decisions({ ...orphan, events: [] })).toEqual([]);
  });
});
