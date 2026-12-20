// A fake crew and a fake clock for the leg and worker tests. Every side effect is counted in `effects`.
import { NightStopped } from "../src/failures.js";
import type { DraftPrRequest, GitOps, PrInfo, PrState } from "../src/gitOps.js";
import type { ExamCheck } from "../src/examiner.js";
import type { BaseReading, BaseResult, Crew, GateReading, Item, PortSaid, PortTree, RepairSource, TirionCall, TrialMerge, Verdict } from "../src/legs.js";
import type { Clock } from "../src/worker.js";

export class FakeClock implements Clock {
  ms: number;
  sleeps: number[] = [];
  constructor(start: string) {
    this.ms = Date.parse(start);
  }
  now(): Date {
    return new Date(this.ms);
  }
  advance(minutes: number): void {
    this.ms += minutes * 60_000;
  }
  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.ms += ms;
  }
}

export interface Effect {
  kind: "commit" | "push" | "open_pr" | "ready" | "merge" | "issue_edit" | "tirion";
  detail: string;
}

export interface Kill {
  /** The effect or crew call to stop at. */
  at: Effect["kind"] | "examine" | "review" | "baseRun";
  /** "before": throw instead of acting. "after": act, then throw, as a kill just after the act would. */
  when: "before" | "after";
  /** Which occurrence, counting from 1. Default 1. */
  nth?: number;
}

/** A kill of the worker process: like a whole-night cause, nothing inside the worker catches it. */
export class SimulatedKill extends NightStopped {}

/**
 * A scripted failure: the named crew call ("propose 6970", "port 6970", "gate 6970", "pr create port/6970", ...)
 * throws `times` times, or, when `until` is given, every time until the fake clock reaches it.
 */
export interface Failure {
  call: string;
  error: () => Error;
  times: number;
  /** A moment in milliseconds: the call fails every time before it, as an outage would. */
  until?: number;
}

export interface ItemScript {
  /** Null: Tirion's answer could not be read. */
  verdict: Verdict | null;
  reason: string;
  base: BaseResult | BaseReading;
  /** The base run's answers in turn: the contributor's test, then the rewritten one. The last repeats. Overrides `base`. */
  bases?: (BaseResult | BaseReading)[];
  carried?: boolean;
  /** What each proof step says about the values kept, in turn; the last repeats. Overrides `carried`. */
  carrieds?: boolean[];
  /** One reading per gate try, in order. */
  gates?: GateReading[];
  review?: "pass" | "fix" | "decision";
  /** The Reviewer's answers in turn; the last one repeats. Overrides `review`. */
  reviews?: ("pass" | "fix" | "decision")[];
  /** What `outgoingNotes` answers: the decision sentence and the body lines. */
  notes?: { decided?: string; body: string[] };
  /** The Reviewer's small points, given with every answer. */
  reviewNotes?: string[];
  /** What `portSessions` answers: the Tirion session ids of the port's Porter calls. */
  sessions?: string[];
  /** What `portFacts` answers: the upstream and the diff stat. */
  facts?: { upstream: string; stat: string };
  green?: boolean;
  /** The Examiner's answers in turn; the last one repeats. Overrides `green`. */
  greens?: boolean[];
  /** The check lines the Examiner reports with its answer. */
  checks?: ExamCheck[];
  /** What the Porter says at the end of each port or repair call in turn, as its PORT line. The last repeats. Default: done. */
  says?: PortSaid[];
  /** What the trial merge with main finds. Default clean, with the proof passing. */
  trial?: "clean" | "conflict" | "proof_fails";
}

export const OK_GATE: GateReading = { gate: { status: "OK", failed: [] }, issues: [] };
export const NEW_ISSUES_GATE: GateReading = {
  gate: { status: "ERROR", failed: [{ metric: "new_violations", value: "2", threshold: "0", comparator: "GT" }] },
  issues: [
    { rule: "typescript:S1854", file: "packages/mermaid/src/diagrams/flowchart/flowDb.ts", line: 88, message: "Remove this useless assignment to a local variable" },
  ],
};

export class FakeCrew implements Crew {
  effects: Effect[] = [];
  calls: string[] = [];
  tirionCalls: TirionCall[] = [];
  kill: Kill | null = null;
  failures: Failure[] = [];
  issueBody = "Decision issue.";
  /** Minutes each Tirion call takes on the fake clock. */
  tirionMinutes = 10;
  /** Minutes from a push until SonarQube has a result for it. */
  gateDelayMinutes = 8;
  /** The copy's default branch, as the real crew keeps it. */
  baseBranch = "main";
  /** Minutes from a merge until SonarQube's analysis of the base branch reaches the new head. */
  mainDelayMinutes = 3;
  /** The notes each Tirion port call was given, and who gave them. */
  readonly portNotes: { name: string; notes: readonly string[]; from: RepairSource | undefined; tree: PortTree | undefined }[] = [];
  /** When each commit on main was merged, and the newest head SonarQube analysed. */
  private mainMergedAt = new Map<string, number>();
  private mainAnalysed: string | null = null;
  private mainCount = 0;
  private turns = new Map<string, number>();
  readonly remote = new Map<string, string>();
  readonly prs: PrInfo[] = [];
  readonly commits = new Map<string, { sha: string; message: string }[]>();
  readonly pushedAt = new Map<string, number>();
  readonly shaItem = new Map<string, number>();
  /** Each commit's parent and message, ours and foreign alike. */
  readonly parents = new Map<string, string | null>();
  readonly messages = new Map<string, string>();
  /** Branches fetched from the copy, in order. */
  readonly fetched: string[] = [];
  private seen = new Map<string, number>();
  private gateTry = new Map<number, number>();
  private shaTry = new Map<string, number>();
  private shaCount = 0;
  readonly git: GitOps;

  constructor(
    readonly clock: FakeClock,
    readonly scripts: Record<number, ItemScript>,
  ) {
    const self = this;
    this.git = {
      async lsRemoteBranch(branch) {
        return self.remote.get(branch) ?? null;
      },
      async findPrByHead(branch) {
        return [...self.prs].reverse().find((p) => p.url.endsWith(`#${branch}`)) ?? null;
      },
      async createDraftPr(request: DraftPrRequest) {
        self.calls.push(`pr create ${request.head}`);
        self.maybeFail(`pr create ${request.head}`);
        return self.act("open_pr", request.head, () => {
          const pr: PrInfo = { number: self.prs.length + 2, url: `https://example.test/copy/pull#${request.head}`, state: "OPEN", headSha: self.remote.get(request.head) ?? "", body: request.body, isDraft: true };
          self.prs.push(pr);
          return pr;
        });
      },
      async prState(number): Promise<PrState> {
        return self.prs.find((p) => p.number === number)?.state ?? "OPEN";
      },
      async viewPr(number) {
        const pr = self.prs.find((p) => p.number === number);
        if (!pr) throw new Error(`The fake copy has no pull request ${number}.`);
        return { ...pr };
      },
      async markReady(number) {
        self.act("ready", String(number), () => {
          self.prs.find((p) => p.number === number)!.isDraft = false;
        });
      },
      async mergeSquash(number, headSha) {
        const pr = self.prs.find((p) => p.number === number);
        if (pr?.isDraft) throw new Error(`GitHub refuses to merge pull request ${number} while it is a draft.`);
        if (pr && pr.headSha !== headSha) throw new Error(`Pull request ${number} is no longer at ${headSha}.`);
        self.act("merge", String(number), () => {
          self.mainCount += 1;
          const main = `main${String(self.mainCount).padStart(3, "0")}`;
          if (pr) Object.assign(pr, { state: "MERGED", mergeCommit: main });
          else self.prs.push({ number, url: "", state: "MERGED", headSha: "", body: "", mergeCommit: main });
          self.remote.set(self.baseBranch, main);
          self.mainMergedAt.set(main, self.clock.ms);
        });
      },
      async push(branch, sha) {
        self.act("push", `${branch}@${sha}`, () => {
          self.remote.set(branch, sha);
          self.pushedAt.set(sha, self.clock.ms);
        });
      },
      async fetchBranch(branch) {
        self.fetched.push(branch);
      },
      async isAncestor(ancestor, tip) {
        for (let at: string | null | undefined = tip; at; at = self.parents.get(at)) if (at === ancestor) return true;
        return false;
      },
      async commitsBetween(base, tip) {
        const out: { sha: string; message: string }[] = [];
        for (let at: string | null | undefined = tip; at && at !== base; at = self.parents.get(at)) out.push({ sha: at, message: self.messages.get(at) ?? "" });
        return out;
      },
    };
  }

  /** An open pull request on the copy, as a port from an earlier night left it. */
  seedPr(number: number, headSha: string, branch: string, isDraft = true): void {
    this.prs.push({ number, url: `https://example.test/copy/pull#${branch}`, state: "OPEN", headSha, body: "", isDraft });
  }

  /** The next answer from a scripted list, the last one repeating. */
  private turn<T>(key: string, list: readonly T[] | undefined, fallback: T): T {
    if (!list || list.length === 0) return fallback;
    const at = this.turns.get(key) ?? 0;
    this.turns.set(key, at + 1);
    return list[Math.min(at, list.length - 1)]!;
  }

  /** Someone else pushes a commit without our trailer to the branch on the copy. */
  pushForeign(branch: string, sha: string, message = "A fix pushed by hand."): void {
    this.parents.set(sha, this.remote.get(branch) ?? null);
    this.messages.set(sha, message);
    this.remote.set(branch, sha);
  }

  private maybeKill(at: Kill["at"], when: Kill["when"]): void {
    if (!this.kill || this.kill.at !== at || this.kill.when !== when) return;
    const count = this.seen.get(at) ?? 0;
    if (count + (when === "before" ? 1 : 0) !== (this.kill.nth ?? 1)) return;
    this.kill = null;
    throw new SimulatedKill(`simulated kill ${when} ${at}`);
  }

  private maybeFail(call: string): void {
    const failure = this.failures.find((f) => f.call === call && (f.until === undefined ? f.times > 0 : this.clock.ms < f.until));
    if (!failure) return;
    failure.times -= 1;
    throw failure.error();
  }

  private act<T>(kind: Effect["kind"], detail: string, fn: () => T): T {
    this.maybeKill(kind, "before");
    const out = fn();
    this.effects.push({ kind, detail });
    this.seen.set(kind, (this.seen.get(kind) ?? 0) + 1);
    this.maybeKill(kind, "after");
    return out;
  }

  private check(at: "examine" | "review" | "baseRun"): void {
    this.maybeKill(at, "before");
    this.seen.set(at, (this.seen.get(at) ?? 0) + 1);
  }

  count(kind: Effect["kind"]): number {
    return this.effects.filter((e) => e.kind === kind).length;
  }

  private tirion(call: TirionCall, name: string): void {
    this.tirionCalls.push(call);
    this.clock.advance(this.tirionMinutes);
    this.maybeFail(name);
    this.act("tirion", call.key, () => undefined);
  }

  async proposeVerdict(item: Item, call: TirionCall) {
    this.calls.push(`propose ${item.pr}`);
    this.tirion(call, `propose ${item.pr}`);
    const script = this.scripts[item.pr]!;
    return { verdict: script.verdict, reason: script.reason };
  }
  /** The sentence each proof step was given about a proof a Porter found wrong, or undefined. */
  readonly proofWrong: (string | undefined)[] = [];
  async writeProof(item: Item, call: TirionCall, wrong?: string) {
    this.calls.push(`proof ${item.pr}`);
    this.proofWrong.push(wrong);
    this.tirion(call, `proof ${item.pr}`);
    const script = this.scripts[item.pr]!;
    const carried = this.turn(`carried ${item.pr}`, script.carrieds, script.carried ?? true);
    return { carried, kept: carried ? 5 : 4, values: 5 };
  }
  async reproduceProof(item: Item, call: TirionCall) {
    this.calls.push(`reproduce ${item.pr}`);
    this.tirion(call, `reproduce ${item.pr}`);
    return { kept: 4, values: 5 };
  }
  async baseRun(item: Item) {
    this.check("baseRun");
    this.calls.push(`base ${item.pr}`);
    this.clock.advance(2);
    const script = this.scripts[item.pr]!;
    return this.turn(`base ${item.pr}`, script.bases, script.base);
  }
  async port(item: Item, call: TirionCall, notes: readonly string[], from?: RepairSource, tree?: PortTree) {
    const name = `${notes.length === 0 ? "port" : from === "reviewer" || from === "examiner" ? "send_back" : "repair"} ${item.pr}`;
    this.calls.push(name);
    this.portNotes.push({ name, notes, from, tree });
    this.tirion(call, name);
    return this.turn<PortSaid>(`says ${item.pr}`, this.scripts[item.pr]!.says, { kind: "done" });
  }
  /** Worktrees removed, as "verdict 6970" or "port 6970", in order. */
  readonly released: string[] = [];
  async releaseWorktree(item: Item, which: "verdict" | "port"): Promise<void> {
    this.released.push(`${which} ${item.pr}`);
  }
  async examine(item: Item) {
    this.check("examine");
    this.calls.push(`examine ${item.pr}`);
    this.clock.advance(3);
    this.maybeFail(`examine ${item.pr}`);
    const script = this.scripts[item.pr]!;
    const green = this.turn(`examine ${item.pr}`, script.greens, script.green ?? true);
    const checks = script.checks ? { checks: script.checks } : {};
    return green
      ? { green, fixturesOutsideType: 0, sentence: "All checks are green.", ...checks }
      : { green, fixturesOutsideType: 2, check: "render comparison", sentence: "Two fixtures changed outside the diagram type.", output: "a.svg\nb.svg", ...checks };
  }
  /** The items each review was given, as the leg passed them. */
  readonly reviewed: Item[] = [];
  async review(item: Item) {
    this.check("review");
    this.calls.push(`review ${item.pr}`);
    this.reviewed.push(item);
    this.clock.advance(1);
    this.maybeFail(`review ${item.pr}`);
    const script = this.scripts[item.pr]!;
    const outcome = this.turn(`review ${item.pr}`, script.reviews, script.review ?? "pass");
    const note = outcome === "pass" ? "" : outcome === "fix" ? "Add the divergence entry for the new warning." : "The change goes further than the proof.";
    const notes = script.reviewNotes ?? [];
    return { outcome, note, ...(notes.length > 0 ? { notes } : {}) };
  }
  async outgoingNotes(item: Item) {
    return this.scripts[item.pr]?.notes ?? { body: [] };
  }
  async portSessions(item: Item) {
    return this.scripts[item.pr]?.sessions ?? [];
  }
  async portFacts(item: Item) {
    return this.scripts[item.pr]?.facts ?? { upstream: "mermaid-js/mermaid", stat: "" };
  }
  async trialMerge(item: Item, headSha: string): Promise<TrialMerge> {
    this.calls.push(`trial ${item.pr} ${headSha.slice(0, 7)}`);
    const trial = this.scripts[item.pr]?.trial ?? "clean";
    if (trial === "conflict") return { outcome: "conflict", proof: "not_run", sentence: `port/${item.pr} conflicts with ${this.baseBranch} in flowDb.ts.` };
    const proof = trial === "proof_fails" ? "fail" : "pass";
    return { outcome: "clean", proof, sentence: `The proof ${proof === "pass" ? "passes" : "fails"} on port/${item.pr} merged with the current ${this.baseBranch}.` };
  }
  async baseAnalysis(): Promise<string | null> {
    this.calls.push("main analysis");
    for (const [sha, at] of this.mainMergedAt) if (this.clock.ms >= at + this.mainDelayMinutes * 60_000) this.mainAnalysed = sha;
    return this.mainAnalysed;
  }
  async findCommit(branch: string, marker: string) {
    return this.commits.get(branch)?.find((c) => c.message.includes(marker))?.sha ?? null;
  }
  async commit(branch: string, message: string) {
    return this.act("commit", branch, () => {
      this.shaCount += 1;
      const sha = `${String(this.shaCount).padStart(7, "0")}${"a".repeat(33)}`;
      const list = this.commits.get(branch) ?? [];
      this.parents.set(sha, list.at(-1)?.sha ?? null);
      this.messages.set(sha, message);
      list.push({ sha, message });
      this.commits.set(branch, list);
      this.shaItem.set(sha, Number(branch.replace("port/", "")));
      return sha;
    });
  }
  async readGate(headSha: string): Promise<GateReading | null> {
    this.calls.push(`gate ${headSha.slice(0, 7)}`);
    const pushed = this.pushedAt.get(headSha);
    if (pushed === undefined || this.clock.ms < pushed + this.gateDelayMinutes * 60_000) return null;
    const pr = this.shaItem.get(headSha)!;
    this.maybeFail(`gate ${pr}`);
    if (!this.shaTry.has(headSha)) {
      const index = this.gateTry.get(pr) ?? 0;
      this.gateTry.set(pr, index + 1);
      this.shaTry.set(headSha, index);
    }
    const list = this.scripts[pr]!.gates ?? [OK_GATE];
    return list[Math.min(this.shaTry.get(headSha)!, list.length - 1)]!;
  }
  async readIssue() {
    return this.issueBody;
  }
  async editIssue(body: string) {
    this.act("issue_edit", body.slice(-60), () => {
      this.issueBody = body;
    });
  }
}
