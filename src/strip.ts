// The strip: one row per role on one IST clock, drawn from the night's summary.
// Product design: section 8 "The strip spec". Ported from the designers' strip.js (ui/final).
// Pure: the same summary and options always give the same bytes. No DOM, no clock, no files.

/** The seven rows, top to bottom. The Clerk has no row: the strip is the Clerk's output. */
export const STRIP_ROLES = ["Intake", "Verdict", "Proof", "Porter", "Examiner", "Reviewer", "Gate"] as const;
export type StripRole = (typeof STRIP_ROLES)[number];

export interface StripEvent {
  /** ISO time with the +05:30 offset. */
  t: string;
  /** The clock time, such as `22:17`. */
  hm: string;
  role: string;
  item: string | null;
  kind: string;
  loud: boolean;
  sentence: string;
}

export interface StripBar {
  role: string;
  start: string;
  end: string;
  kind: "work" | "wasted" | "wait";
  item: string | null;
}

export interface StripItem {
  id: string;
  pr: number;
  verdict?: string;
  carried_from?: unknown;
}

export interface StripBox {
  kind: string;
  pr: number | null;
}

export interface StripKill {
  kill_at: string;
  kill_hms: string;
  inflight_step: string;
  resume_at?: string;
  resume_hms?: string;
  down_s?: number;
}

/** The parts of the night's summary the strip reads. Extra fields are ignored. */
export interface StripSummary {
  run: {
    started_at: string;
    ended_at: string;
    started_hm: string;
    ended_hm: string;
    report_date: string;
    run_minutes: number;
    machine: string;
  };
  /** Absent when the worker was never stopped: the strip then has no kill or resume line. */
  kill?: StripKill;
  window_wait?: { reset_hms: string };
  items: StripItem[];
  events: StripEvent[];
  bars: StripBar[];
  totals: { boxes: StripBox[] };
}

export type StripScale = "film" | "readme" | "live" | "phone";

interface Geometry {
  S: number;
  M: number;
  L: number;
  rule: number;
  gap: number;
  pitch: number;
  bar: number;
  sq: number;
  maxLabel: number;
  tick: number;
  ml: number;
  name: number;
  mr: number;
  hourEvery: number;
}

export interface StripOptions {
  /** 1920 (film) or 1280 (README, report). Anything at 1600 or more uses the film type. */
  width: number;
  /** Draw only what the summary held up to this ISO time, plus the now line. */
  until?: string;
  /** How many loud events get a sentence: 12 at film width, 5 below it. */
  labels?: number;
  scale?: StripScale;
  /** Override the type sizes and spacing, such as `{ S: 24 }`. */
  type?: Partial<Geometry>;
  /** Draw the row of PR numbers above the rows, at each item's intake. */
  prs?: boolean;
  /** An item id: its path down the roles. */
  thread?: string;
  /** The span of the run under the rows. */
  ruler?: boolean;
  /** The machine the run happened on, under everything. */
  footer?: boolean;
  /** False when a sentence beside the strip already gives the down time. */
  killDown?: boolean;
  /** Outline the stretch a lens below would blow up. */
  lensWindow?: { from: string; to: string };
  height?: number;
}

/** A box raised by the report, placed at the event and the row that raised it. */
export interface Decision {
  box: StripBox;
  t: number;
  role: StripRole;
  event: StripEvent;
}

// One meaning each. ui/final/DESIGN.md has the full list.
export const COLOURS = {
  paper: "oklch(1 0 0)",
  ink: "oklch(0.15 0 0)",
  ink2: "oklch(0.45 0 0)",
  work: "oklch(0.62 0 0)",
  wasted: "oklch(0.80 0 0)",
  waitLine: "oklch(0.55 0 0)",
  rule: "oklch(0.91 0 0)",
  stop: "oklch(0.55 0.21 28)",
  need: "oklch(0.46 0.1 205)",
} as const;
const C = COLOURS;

// One type scale across surfaces (16 20 28 40 56). S labels, role names, PR numbers; M the now clock; L the hours.
const SCALE: Record<StripScale, Geometry> = {
  film: { S: 28, M: 28, L: 40, rule: 8, gap: 16, pitch: 48, bar: 30, sq: 14, maxLabel: 560, tick: 8, ml: 60, name: 160, mr: 60, hourEvery: 1 },
  readme: { S: 20, M: 20, L: 28, rule: 6, gap: 12, pitch: 34, bar: 24, sq: 12, maxLabel: 400, tick: 6, ml: 60, name: 120, mr: 60, hourEvery: 1 },
  live: { S: 20, M: 28, L: 40, rule: 8, gap: 12, pitch: 36, bar: 24, sq: 12, maxLabel: 400, tick: 6, ml: 60, name: 130, mr: 60, hourEvery: 1 },
  phone: { S: 16, M: 20, L: 20, rule: 6, gap: 8, pitch: 30, bar: 20, sq: 11, maxLabel: 240, tick: 5, ml: 16, name: 84, mr: 16, hourEvery: 2 },
};

const IST = 330 * 60000;
const HOUR = 3600000;
const FAMILY = "Archivo, sans-serif";
const TNUM = "font-variant-numeric:tabular-nums";

// Loud events that leave a decision for the owner, and how much room each earns. Lower is more important.
const PRIO: Record<string, number> = {
  kill: 0,
  "gate.parked": 1,
  "run.end": 2,
  "window.wait": 3,
  "sweep.disagree": 4,
  "proof.disagree": 4,
  "reviewer.downgraded": 5,
  "port.needs_decision": 5,
  "proof.rejected": 6,
  "proof.rewritten": 6,
  "examiner.blocked": 7,
  verdict: 8,
  "cap.reached": 9,
  readback: 10,
};
const NEED = new Set(["sweep.disagree", "proof.disagree", "proof.rewritten", "reviewer.downgraded", "port.needs_decision", "examiner.blocked", "cap.reached"]);
// The words in a label that say "needs you"; they take the hue, the time beside them stays ink.
const NEED_WORDS = /yours\sto\sdecide|waits\sfor\sa\stick/;

// Which events raise each kind of box in the report.
const RAISED_BY: Record<string, string[]> = {
  merge: ["proof.rewritten"],
  "port-anyway": ["proof.disagree", "reviewer.downgraded", "port.needs_decision", "examiner.blocked", "verdict"],
  "sweep-port": ["sweep.disagree"],
  retry: ["gate.parked", "merge.conflict"],
  cap: ["cap.reached"],
  "own-merges": ["run.end"],
};

// ---------------------------------------------------------------------------------------------
// Small helpers

function ms(iso: string): number {
  return Date.parse(iso);
}

function r1(v: number): number {
  return Math.round(v * 10) / 10;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function two(n: number): string {
  return (n < 10 ? "0" : "") + n;
}

/** The IST clock time of an instant in milliseconds, such as `22:17`. */
function hm(t: number): string {
  const d = new Date(t + IST);
  return two(d.getUTCHours()) + ":" + two(d.getUTCMinutes());
}

/** The text with each space inside a `(...)` pair made non-breaking, read with one pass and no pattern. */
export function nbspInParentheses(s: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = s.indexOf("(", from);
    const close = open < 0 ? -1 : s.indexOf(")", open + 1);
    if (close < 0) break;
    out += s.slice(from, open) + s.slice(open, close + 1).replaceAll(" ", "\u00a0");
    from = close + 1;
  }
  return out + s.slice(from);
}

/** The log's sentences, set for reading: Mermaid's verdict tokens become their words, quotes curl. */
function say(s: string): string {
  const words = s
    .replace(/: downgraded to NEEDS_DECISION\./, ": downgraded, yours\u00a0to\u00a0decide.")
    .replace(/: NEEDS_DECISION\./, ": yours\u00a0to\u00a0decide.")
    .replace(/: ALREADY_FIXED\./, ": already fixed.")
    .replace(/: OBSOLETE_IN_V13\./, ": obsolete in v13.")
    .replace(/: VALID_TO_PORT\./, ": valid to port.");
  return nbspInParentheses(words)
    .replace(/(^|[\s(])"/g, "$1\u201c")
    .replace(/"/g, "\u201d")
    .replace(/'/g, "\u2019");
}

/** Archivo advance widths in em, close enough to pack labels without measuring a page. */
function textW(s: string, fs: number, bold = false): number {
  let w = 0;
  for (const ch of s) {
    if (ch === " ") w += 0.25;
    else if ("il.,:;'|!\u2019".includes(ch)) w += 0.26;
    else if ("ftjr()\"-\u201c\u201d".includes(ch)) w += 0.36;
    else if ("MWmw".includes(ch)) w += 0.82;
    else if (ch >= "A" && ch <= "Z") w += 0.64;
    else if (ch >= "0" && ch <= "9") w += 0.57;
    else w += 0.53;
  }
  return w * fs * (bold ? 1.05 : 1);
}

function wrap(body: string, fs: number, firstW: number, maxW: number): string[] {
  const words = body.split(" ");
  const lines: string[] = [];
  let cur = "";
  let lim = firstW;
  for (const word of words) {
    const t = cur ? cur + " " + word : word;
    if (cur && textW(t, fs) > lim) {
      lines.push(cur);
      cur = word;
      lim = maxW;
    } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function text(x: number, y: number, fs: number, body: string, attrs = ""): string {
  return `<text x="${r1(x)}" y="${r1(y)}" font-size="${fs}"${attrs}>${body}</text>`;
}

function line(x1: number, y1: number, x2: number, y2: number, col: string, w = 1, extra = ""): string {
  return `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${col}" stroke-width="${w}"${extra}/>`;
}

function rect(x: number, y: number, w: number, h: number, fill: string, extra = ""): string {
  return `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" fill="${fill}"${extra}/>`;
}

function geometryFor(o: Pick<StripOptions, "width" | "scale" | "type">): Geometry {
  const base = SCALE[o.scale ?? (o.width >= 1600 ? "film" : "readme")];
  return { ...base, ...o.type };
}

// ---------------------------------------------------------------------------------------------
// The clock

interface Axis {
  ML: number;
  x0: number;
  x1: number;
  a0: number;
  a1: number;
  t0: number;
  tEnd: number;
  X: (t: number) => number;
}

/** The clock: whole IST hours around the run. */
function axisFor(N: StripSummary, W: number, s: Geometry): Axis {
  const x0 = s.ml + s.name;
  const x1 = W - s.mr;
  const t0 = ms(N.run.started_at);
  const tEnd = ms(N.run.ended_at);
  const a0 = t0 - ((t0 + IST) % HOUR);
  const a1 = tEnd - ((tEnd + IST) % HOUR) + HOUR;
  return { ML: s.ml, x0, x1, a0, a1, t0, tEnd, X: (t) => x0 + ((t - a0) / (a1 - a0)) * (x1 - x0) };
}

interface WindowSpan {
  a: number;
  b: number;
  ev: StripEvent;
}

/** The Claude window wait, from its event to the reset time in the summary. */
function windowSpan(N: StripSummary): WindowSpan | null {
  const ev = N.events.find((e) => e.kind === "window.wait");
  if (!ev || !N.window_wait) return null;
  const a = ms(ev.t);
  let b = ms(ev.t.slice(0, 11) + N.window_wait.reset_hms + "+05:30");
  if (b < a) b += 86400000;
  return { a, b, ev };
}

function isStripRole(role: string): role is StripRole {
  return (STRIP_ROLES as readonly string[]).includes(role);
}

/**
 * Every box the report offers, placed at the event and the row that raised it, so the squares on the strip
 * are the same count as "need you". A box with no event of its own tonight (carried from the last report)
 * sits at the read-back; the standing offer to merge its own ports sits at the run's end.
 */
export function decisions(N: StripSummary): Decision[] {
  const byPr = new Map<number, StripItem>();
  for (const it of N.items) byPr.set(it.pr, it);
  const out: Decision[] = [];
  for (const box of N.totals.boxes) {
    const it = box.pr != null ? byPr.get(box.pr) : undefined;
    let e: StripEvent | undefined;
    for (const kind of RAISED_BY[box.kind] ?? []) {
      e = N.events.find((ev) => {
        if (ev.kind !== kind) return false;
        if (it && ev.item !== it.id) return false;
        return ev.kind !== "verdict" || /NEEDS_DECISION/.test(ev.sentence);
      });
      if (e) break;
    }
    if (!e && it?.carried_from) e = N.events.find((ev) => ev.kind === "readback");
    if (!e) continue;
    const role = e.kind === "proof.rewritten" ? "Proof" : e.role;
    out.push({ box, t: ms(e.t), role: isStripRole(role) ? role : "Gate", event: e });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The renderer

interface Mark {
  kind: "stop" | "merge" | "need";
  t: number;
  role: StripRole;
  dx?: number;
}

type Hair = "kill" | "end" | "window";

interface Cand {
  t: number;
  x: number;
  y: number;
  time: string;
  text: string;
  prio: number;
  kind: string;
  needWords?: boolean;
  stopWord?: string;
  hair?: Hair;
  opts: Opt[];
}

interface Opt {
  a: number;
  b: number;
  right: boolean;
  lines: string[];
}

interface Slot {
  c: Cand;
  lane: number;
  a: number;
  b: number;
  x: number;
  o: Opt;
}

/** Draw the night as an SVG string: one row per role on one IST clock. The same input gives the same bytes. */
export function renderStrip(N: StripSummary, o: StripOptions): string {
  const W = o.width;
  const s = geometryFor(o);
  const A = axisFor(N, W, s);
  const X = A.X;
  const until = o.until ? ms(o.until) : null;
  const seen = (t: number): boolean => until == null || t <= until;
  const nLabels = o.labels ?? (W >= 1600 ? 12 : 5);
  const K = N.kill;
  const kT = K ? ms(K.kill_at) : null;
  const rT = K?.resume_at ? ms(K.resume_at) : null;
  const killSeen = kT != null && seen(kT);
  const resSeen = rT != null && seen(rT);
  const endSeen = seen(A.tEnd);
  // While the worker is down, nothing new reaches the ledger: bars stop at the kill.
  let clip = until;
  if (until != null && kT != null && rT != null && until >= kT && until < rT) clip = kT;

  // Vertical rhythm
  const headH = Math.max(s.rule + Math.round(s.L * 1.04) + s.gap, Math.round(s.rule + s.S * 3.1));
  const prLine = Math.round(s.S * 1.35);
  const prRows = o.prs ? 2 : until != null ? 1 : 0;
  const rowsTop = headH + (prRows ? prRows * prLine + s.gap / 2 : 0);
  const rowsBot = rowsTop + s.pitch * STRIP_ROLES.length;
  const rowY = (role: StripRole): number => rowsTop + STRIP_ROLES.indexOf(role) * s.pitch + (s.pitch - s.bar) / 2;
  const lfs = s.S;
  const lineH = Math.round(lfs * 1.3);

  const items = new Map<string, StripItem>();
  for (const it of N.items) items.set(it.id, it);

  // ---- loud events become marks and label candidates
  const marks: Mark[] = [];
  const cands: Cand[] = [];
  const cand = (c: Omit<Cand, "opts">): void => {
    cands.push({ ...c, opts: [] });
  };
  for (const e of N.events) {
    if (!e.loud || !seen(ms(e.t))) continue;
    const t = ms(e.t);
    const it = e.item ? items.get(e.item) : undefined;
    const need = NEED.has(e.kind) || (e.kind === "verdict" && it?.verdict === "NEEDS_DECISION" && /NEEDS_DECISION/.test(e.sentence));
    if (need) {
      const role = e.kind === "proof.rewritten" ? "Proof" : e.role;
      if (!isStripRole(role)) continue;
      cand({ t, x: X(t), y: rowY(role) + s.bar / 2, time: e.hm, text: say(e.sentence), prio: PRIO[e.kind] ?? 99, kind: e.kind, needWords: true });
    } else if (e.kind === "gate.parked") {
      marks.push({ kind: "stop", t, role: "Gate" });
      cand({ t, x: X(t), y: rowY("Gate") + s.bar / 2, time: e.hm, text: say(e.sentence), prio: PRIO[e.kind] ?? 99, kind: e.kind, stopWord: "parked" });
    } else if (e.kind === "merged") {
      marks.push({ kind: "merge", t, role: "Gate" });
    } else if (e.kind === "readback") {
      cand({ t, x: X(t), y: rowY("Intake") + s.bar / 2, time: e.hm, text: say(e.sentence), prio: PRIO[e.kind] ?? 99, kind: e.kind });
    } else if (e.kind === "run.end") {
      cand({ t, x: X(A.tEnd), y: rowsBot, time: "", text: say(e.sentence), prio: PRIO[e.kind] ?? 99, kind: e.kind, hair: "end" });
    }
  }
  // One square per box in the report. A box raised where a port was parked sits just right of the parked mark.
  for (const d of decisions(N)) {
    if (!seen(d.t)) continue;
    const beside = marks.some((m) => m.kind === "stop" && m.t === d.t && m.role === d.role);
    marks.push({ kind: "need", t: d.t, role: d.role, dx: beside ? s.sq + 4 : 0 });
  }
  if (K && kT != null && killSeen) {
    const down = o.killDown === false ? "." : `, down ${K.down_s ?? 0}\u00a0s.`;
    const sentence = resSeen
      ? `Killed ${K.kill_hms} during ${K.inflight_step}, back ${K.resume_hms ?? ""}${down}`
      : `Killed ${K.kill_hms} during ${K.inflight_step}.`;
    cand({ t: kT, x: X(kT), y: rowsTop, time: "", prio: 0, kind: "kill", hair: "kill", text: say(sentence) });
  }
  const WS = windowSpan(N);
  const wSeen = WS != null && seen(WS.a);
  if (WS && wSeen) {
    cand({
      t: WS.a,
      x: X(WS.a),
      y: rowsBot,
      time: "",
      prio: PRIO["window.wait"] ?? 99,
      kind: "window.wait",
      hair: "window",
      text: until != null && until < WS.b ? `Claude window: waiting since ${WS.ev.hm}.` : say(WS.ev.sentence),
    });
  }

  // ---- choose the labels and pack them into lanes under the rows
  // Two loud events in the same minute at the same place share one label.
  const merged: Cand[] = [];
  for (const c of cands.slice().sort((a, b) => a.t - b.t || a.prio - b.prio)) {
    const m = merged.find((q) => !q.hair && !c.hair && q.time === c.time && Math.abs(q.x - c.x) < 4);
    if (m) {
      m.text += " " + c.text;
      m.prio = Math.min(m.prio, c.prio);
      m.y = Math.min(m.y, c.y);
    } else merged.push(c);
  }
  // The first of each kind ranks by its priority; a second of the same kind waits until every kind has had one.
  const firstOf = new Set<string>();
  for (const c of merged.slice().sort((a, b) => a.t - b.t)) {
    if (firstOf.has(c.kind)) c.prio += 100;
    else firstOf.add(c.kind);
  }
  const chosen = merged.sort((a, b) => a.prio - b.prio || a.t - b.t).slice(0, Math.max(0, nLabels));
  const pad = Math.round(lfs * 1.2);
  const gutter = 7;
  const maxW = s.maxLabel;

  const layout = (c: Cand, mw: number): { lines: string[]; w: number } => {
    const timeW = c.time ? textW(c.time, lfs, true) + lfs * 0.5 : 0;
    let lines = wrap(c.text, lfs, mw - timeW, mw);
    // Balance the lines: the narrowest measure that keeps the same count, so no word sits alone.
    if (lines.length > 1) {
      let lo = mw * 0.4;
      let hi = mw;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (wrap(c.text, lfs, mid - timeW, mid).length > lines.length) lo = mid;
        else hi = mid;
      }
      lines = wrap(c.text, lfs, hi - timeW, hi);
    }
    let w = 0;
    lines.forEach((l, i) => {
      w = Math.max(w, textW(l, lfs) + (i === 0 ? timeW : 0));
    });
    return { lines, w };
  };
  for (const c of chosen) {
    const widths = [maxW, Math.round(maxW * 0.62), Math.round(maxW * 0.42)];
    // Text right of its leader first; the run's end always hangs left of its line.
    if (c.hair !== "end") {
      const room = A.x1 - c.x - gutter;
      for (const mw of widths) {
        const L = layout(c, Math.min(mw, room));
        if (L.lines.length <= 4 && L.w <= room && (mw === maxW || mw < room)) c.opts.push({ a: c.x, b: c.x + gutter + L.w, right: false, lines: L.lines });
      }
    }
    if (c.hair !== "kill") {
      const roomL = c.x - gutter - A.x0;
      for (const mw of widths) {
        const L = layout(c, Math.min(mw, roomL));
        if (L.lines.length <= 4 && L.w <= roomL) c.opts.push({ a: c.x - gutter - L.w, b: c.x, right: true, lines: L.lines });
      }
    }
  }
  // A label further right sits higher, so no leader crosses a label's text.
  // Depth-first over lane and side; deterministic and bounded.
  const fits = (c: Cand, k: number, op: Opt, placed: Slot[]): boolean => {
    for (const p of placed) {
      if (p.lane === k) {
        if (!(op.b + pad < p.a || op.a > p.b + pad)) return false;
      } else if (p.lane > k) {
        if (!(p.x < op.a - 6 || p.x > op.b + 6)) return false;
      } else if (!(c.x < p.a - 6 || c.x > p.b + 6)) return false;
    }
    return true;
  };
  const solve = (list: Cand[], maxLanes: number): Slot[] | null => {
    const order = list.slice().sort((a, b) => b.x - a.x);
    const placed: Slot[] = [];
    let budget = 400000;
    const dfs = (i: number): boolean => {
      if (i === order.length) return true;
      if (--budget < 0) return false;
      const c = order[i]!;
      for (const op of c.opts) {
        for (let k = 0; k < maxLanes; k++) {
          if (fits(c, k, op, placed)) {
            placed.push({ c, lane: k, a: op.a, b: op.b, x: c.x, o: op });
            if (dfs(i + 1)) return true;
            placed.pop();
          }
        }
      }
      return false;
    };
    return dfs(0) ? placed : null;
  };
  // Of the packings found with one to five lanes, keep the shortest; fewer lanes win ties.
  const height = (sol: Slot[]): number => {
    const tall = new Map<number, number>();
    for (const p of sol) tall.set(p.lane, Math.max(tall.get(p.lane) ?? 0, p.o.lines.length));
    let h = 0;
    for (const n of tall.values()) h += n * lineH + s.gap;
    return h;
  };
  let sol = null as Slot[] | null;
  let list = chosen.filter((c) => c.opts.length > 0);
  while (!sol && list.length) {
    for (let nl = 1; nl <= 5; nl++) {
      const found = solve(list, nl);
      if (found && (!sol || height(found) < height(sol))) sol = found;
    }
    if (!sol) list = list.slice().sort((a, b) => a.prio - b.prio || a.t - b.t).slice(0, list.length - 1);
  }
  interface Placed extends Cand {
    lane: number;
    a: number;
    b: number;
    right: boolean;
    lines: string[];
  }
  const placed: Placed[] = (sol ?? []).map((p) => ({ ...p.c, lane: p.lane, a: p.a, b: p.b, right: p.o.right, lines: p.o.lines }));

  // ---- below the rows: ruler, label lanes, footer
  let y = rowsBot + s.tick;
  let rulerY: number | null = null;
  if (o.ruler && endSeen) {
    rulerY = y + s.gap + lfs * 0.4;
    y = rulerY + lfs * 1.6;
  }
  let lanes = 0;
  for (const c of placed) lanes = Math.max(lanes, c.lane + 1);
  const laneTop = [y + s.gap];
  for (let k = 0; k < lanes; k++) {
    let tallest = 1;
    for (const c of placed) if (c.lane === k) tallest = Math.max(tallest, c.lines.length);
    laneTop.push(laneTop[k]! + tallest * lineH + s.gap);
  }
  y = lanes ? laneTop[lanes]! : y + s.gap / 2;
  let footY: number | null = null;
  if (o.footer) {
    footY = y + lfs * 0.9;
    y = footY + lfs * 0.6;
  }
  const H = o.height ?? Math.ceil(y);
  const labelBase = (c: Placed): number => laneTop[c.lane]! + lfs * 0.95;

  // ---- draw
  const out: string[] = [];
  const stillAt = until != null ? hm(until) : N.run.ended_hm;
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FAMILY}" class="fb-strip" ` +
      `data-rows-top="${rowsTop}" data-rows-bottom="${rowsBot}" role="img" aria-label="` +
      esc(`The night of ${N.run.report_date} on one clock, ${N.run.started_hm} to ${stillAt} IST, one row per role.`) +
      '">',
  );
  out.push(
    '<defs><pattern id="fb-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
      line(0, 0, 0, 7, C.ink, 1.6, ' stroke-opacity="0.35"') +
      "</pattern></defs>",
  );
  out.push(rect(0, 0, W, H, C.paper));

  // The heavy rule the hours hang from, and the date and zone said once.
  out.push(rect(A.ML, 0, A.x1 - A.ML, s.rule, C.ink));
  out.push(text(A.ML, s.rule + lfs * 1.45, lfs, esc(N.run.report_date), ` font-weight="600" fill="${C.ink}"`));
  out.push(text(A.ML, s.rule + lfs * 2.7, lfs, "IST", ` fill="${C.ink}"`));

  // Hours: a divider through the head only, a numeral beside it, a tick under the rows.
  // Only the hour that holds the kill is in ink.
  const killHour = kT != null ? kT - ((kT + IST) % HOUR) : null;
  const every = s.hourEvery || 1;
  let hi = 0;
  for (let h = A.a0; h <= A.a1; h += HOUR, hi++) {
    const hx = X(h);
    out.push(line(hx, s.rule, hx, headH - s.gap / 2, C.rule));
    out.push(line(hx, rowsBot, hx, rowsBot + s.tick, C.ink));
    if (h < A.a1 && hi % every === 0) {
      out.push(
        text(hx + s.L * 0.08, s.rule + s.L * 0.86, s.L, hm(h).slice(0, 2), ` font-weight="600" style="font-stretch:110%;${TNUM}" letter-spacing="-0.01em" fill="${killSeen && h === killHour ? C.ink : C.ink2}"`),
      );
    }
  }

  // PR numbers at each item's intake: two lines, packed left to right; one that fits neither is left out.
  const threadItem = o.thread ? items.get(o.thread) : undefined;
  if (o.prs) {
    const ends = [-1e9, -1e9];
    for (const e of N.events) {
      if (e.kind !== "intake" || !seen(ms(e.t))) continue;
      const it = e.item ? items.get(e.item) : undefined;
      if (!it) continue;
      const px = X(ms(e.t));
      const label = String(it.pr);
      const w = textW(label, lfs) + lfs * 0.6;
      for (let k = 0; k < 2; k++) {
        if (px > ends[k]!) {
          ends[k] = px + w;
          const hot = threadItem?.id === it.id;
          out.push(text(px, headH + prLine * (k + 0.78), lfs, label, ` style="${TNUM}" fill="${hot ? C.ink : C.ink2}"${hot ? ' font-weight="700"' : ""}`));
          break;
        }
      }
    }
  }

  // Rows
  STRIP_ROLES.forEach((role, i) => {
    const ry = rowsTop + i * s.pitch;
    out.push(text(A.ML, ry + s.pitch / 2 + lfs * 0.34, lfs, role, ` font-weight="500" fill="${C.ink}"`));
    if (i < STRIP_ROLES.length - 1) out.push(line(A.ML, ry + s.pitch, A.x1, ry + s.pitch, C.rule));
  });
  out.push(line(A.ML, rowsTop, A.x1, rowsTop, C.ink, 1.5));
  out.push(line(A.ML, rowsBot, A.x1, rowsBot, C.ink, 1));

  // Claude window wait, hatched behind the bars
  if (WS && wSeen) {
    const wb = until != null ? Math.min(WS.b, until) : WS.b;
    out.push(rect(X(WS.a), rowsTop + 1, X(wb) - X(WS.a), rowsBot - rowsTop - 1, "url(#fb-hatch)"));
  }

  // Bars: waits outlined, wasted attempts pale, work solid
  const rank = { wait: 0, wasted: 1, work: 2 };
  const bars = N.bars
    .filter((b) => isStripRole(b.role) && (clip == null || ms(b.start) <= clip))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || ms(a.start) - ms(b.start));
  const barEnd = (b: StripBar): number => (clip == null ? ms(b.end) : Math.min(ms(b.end), clip));
  for (const b of bars) {
    const bx = X(ms(b.start));
    const bw = Math.max(X(barEnd(b)) - bx, 1);
    const by = rowY(b.role as StripRole);
    if (b.kind === "wait") {
      out.push(rect(bx + 0.5, by + 0.5, Math.max(bw - 1, 0.5), s.bar - 1, C.paper, ` stroke="${C.waitLine}" stroke-width="1"`));
    } else if (b.kind === "wasted") {
      out.push(rect(bx + 0.5, by + 0.5, Math.max(bw - 1, 0.5), s.bar - 1, C.wasted, ` stroke="${C.ink2}" stroke-width="1"`));
    } else {
      out.push(rect(bx, by, bw, s.bar, C.work));
    }
  }

  // One item's thread: its bars in ink, joined in time order
  if (threadItem) {
    const mine = bars.filter((b) => b.item === threadItem.id && b.kind !== "wait").sort((a, b) => ms(a.start) - ms(b.start));
    mine.forEach((b, i) => {
      const role = b.role as StripRole;
      const en = barEnd(b);
      out.push(rect(X(ms(b.start)), rowY(role), Math.max(X(en) - X(ms(b.start)), 1.5), s.bar, C.ink));
      const q = mine[i + 1];
      if (q && q.role !== b.role) {
        out.push(line(X(en), rowY(role) + s.bar / 2, X(ms(q.start)), rowY(q.role as StripRole) + s.bar / 2, C.ink, 1.5));
      }
    });
  }

  // Merges, decisions and parked items
  // A decision is a square; a stop is a diamond, so the two differ in shape as well as hue.
  for (const m of marks) {
    const mx = X(m.t) + (m.dx ?? 0);
    const my = rowY(m.role);
    const cy = my + s.bar / 2;
    if (m.kind === "merge") {
      out.push(rect(mx - 1.5, my - 3, 3, s.bar + 6, C.ink));
    } else if (m.kind === "stop") {
      const d = s.sq * 0.8;
      out.push(
        `<path d="M${r1(mx)} ${r1(cy - d)}L${r1(mx + d)} ${r1(cy)}L${r1(mx)} ${r1(cy + d)}L${r1(mx - d)} ${r1(cy)}Z" fill="${C.stop}" stroke="${C.paper}" stroke-width="2" paint-order="stroke"/>`,
      );
    } else {
      out.push(rect(mx - s.sq / 2, cy - s.sq / 2, s.sq, s.sq, C.need, ` class="fb-mark" data-t="${m.t}" stroke="${C.paper}" stroke-width="2" paint-order="stroke"`));
    }
  }

  // Kill, resume and end, as hairlines at true length (42 s is 2.8 px on the film strip)
  const byHair = new Map<Hair, Placed>();
  for (const c of placed) if (c.hair) byHair.set(c.hair, c);
  if (kT != null && killSeen) {
    const killLabel = byHair.get("kill");
    out.push(line(X(kT), headH - s.gap / 2, X(kT), killLabel ? labelBase(killLabel) : rowsBot, C.stop));
  }
  if (rT != null && resSeen) out.push(line(X(rT), headH - s.gap / 2, X(rT), rowsBot, C.ink));
  if (endSeen) out.push(line(X(A.tEnd), rowsTop, X(A.tEnd), rowsBot, C.ink));

  // The span of the run
  if (rulerY != null) {
    const ra = X(A.t0);
    const rb = X(A.tEnd);
    out.push(line(ra, rulerY, rb, rulerY, C.ink));
    out.push(line(ra, rulerY - lfs * 0.4, ra, rulerY + lfs * 0.4, C.ink));
    out.push(line(rb, rulerY - lfs * 0.4, rb, rulerY + lfs * 0.4, C.ink));
    const rl = `${N.run.run_minutes}\u00a0min, ${N.run.started_hm} to ${N.run.ended_hm}`;
    const rx = ra + lfs * 0.8;
    const rw = textW(rl, lfs, true) + lfs;
    out.push(rect(rx - lfs * 0.5, rulerY - lfs, rw, lfs * 2, C.paper));
    out.push(text(rx, rulerY + lfs * 0.35, lfs, rl, ` font-weight="600" style="${TNUM}" fill="${C.ink}"`));
  }

  // The stretch a lens below blows up
  if (o.lensWindow) {
    const la = X(ms(o.lensWindow.from));
    const lb = X(ms(o.lensWindow.to));
    out.push(rect(la, rowsTop - 4, lb - la, rowsBot - rowsTop + 8, "none", ` stroke="${C.ink}" stroke-width="1"`));
  }

  // The state is a coloured word in the sentence: "parked" in the stopped hue, "yours to decide" in the needs-you hue.
  const colourWord = (l: string, c: Placed): string => {
    let m: { i: number; w: string; col: string } | null = null;
    if (c.stopWord && l.includes(c.stopWord)) m = { i: l.indexOf(c.stopWord), w: c.stopWord, col: C.stop };
    if (!m && c.needWords) {
      const r = NEED_WORDS.exec(l);
      if (r) m = { i: r.index, w: r[0], col: C.need };
    }
    if (!m) return esc(l);
    return esc(l.slice(0, m.i)) + `<tspan font-weight="700" fill="${m.col}">${esc(m.w)}</tspan>` + esc(l.slice(m.i + m.w.length));
  };

  // Labels on square leaders
  for (const c of placed) {
    const base = labelBase(c);
    if (c.hair !== "kill") out.push(line(c.x, c.hair ? rowsBot : c.y + s.sq / 2 + 1, c.x, base, C.ink));
    const tx = c.right ? c.x - gutter : c.x + gutter;
    c.lines.forEach((l, i) => {
      let body: string;
      if (i === 0 && c.time) {
        body = `<tspan font-weight="700" style="${TNUM}">${esc(c.time)}</tspan><tspan dx="${r1(lfs * 0.5)}">${colourWord(l, c)}</tspan>`;
      } else if (i === 0 && c.hair === "kill") {
        const sp = l.indexOf(" ");
        body = `<tspan font-weight="700" fill="${C.stop}">${esc(l.slice(0, sp))}</tspan>${esc(l.slice(sp))}`;
      } else body = colourWord(l, c);
      out.push(text(tx, base + i * lineH, lfs, body, ` fill="${C.ink}"${c.right ? ' text-anchor="end"' : ""}${i === 0 ? ' class="fb-label"' : ""}`));
    });
  }

  // Now: a 1 px line, the clock right of it on the first PR line. Right of now is always empty.
  if (until != null && until < A.tEnd) {
    const nx = X(until);
    const nowW = textW(hm(until), s.M, true);
    const left = nx + 7 + nowW > A.x1;
    out.push(line(nx, headH - s.gap / 2, nx, rowsBot, C.ink));
    out.push(text(left ? nx - 7 : nx + 7, headH + prLine * 0.78, s.M, hm(until), ` font-weight="700" style="${TNUM}" fill="${C.ink}"${left ? ' text-anchor="end"' : ""}`));
  }

  if (footY != null) out.push(text(A.ML, footY, lfs, esc(N.run.machine + "."), ` style="${TNUM}" fill="${C.ink2}"`));
  out.push("</svg>");
  return out.join("");
}
