// A fake crew and a fake clock for the leg and worker tests. Every side effect is counted in `effects`.
import type { DraftPrRequest, GitOps, PrInfo, PrState } from "../src/gitOps.js";
import type { Crew, GateReading, Item, TirionCall, Verdict } from "../src/legs.js";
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
  kind: "commit" | "push" | "open_pr" | "merge" | "issue_edit" | "tirion";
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

export interface ItemScript {
  verdict: Verdict;
  reason: string;
  base: "pass" | "fail" | "not_run";
  carried?: boolean;
  /** One reading per gate try, in order. */
  gates?: GateReading[];
  review?: "pass" | "downgraded";
  green?: boolean;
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
  issueBody = "Decision issue.";
  /** Minutes each Tirion call takes on the fake clock. */
  tirionMinutes = 10;
  /** Minutes from a push until SonarQube has a result for it. */
  gateDelayMinutes = 8;
  readonly remote = new Map<string, string>();
  readonly prs: PrInfo[] = [];
  readonly commits = new Map<string, { sha: string; message: string }[]>();
  readonly pushedAt = new Map<string, number>();
  readonly shaItem = new Map<string, number>();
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
        return self.act("open_pr", request.head, () => {
          const pr: PrInfo = { number: self.prs.length + 2, url: `https://example.test/copy/pull#${request.head}`, state: "OPEN", headSha: self.remote.get(request.head) ?? "", body: request.body };
          self.prs.push(pr);
          return pr;
        });
      },
      async prState(number): Promise<PrState> {
        return self.prs.find((p) => p.number === number)?.state ?? "OPEN";
      },
      async mergeSquash(number) {
        self.act("merge", String(number), () => {
          const pr = self.prs.find((p) => p.number === number);
          if (pr) pr.state = "MERGED";
          else self.prs.push({ number, url: "", state: "MERGED", headSha: "", body: "" });
        });
      },
      async push(branch, sha) {
        self.act("push", `${branch}@${sha}`, () => {
          self.remote.set(branch, sha);
          self.pushedAt.set(sha, self.clock.ms);
        });
      },
    };
  }

  private maybeKill(at: Kill["at"], when: Kill["when"]): void {
    if (!this.kill || this.kill.at !== at || this.kill.when !== when) return;
    const count = this.seen.get(at) ?? 0;
    if (count + (when === "before" ? 1 : 0) !== (this.kill.nth ?? 1)) return;
    this.kill = null;
    throw new Error(`simulated kill ${when} ${at}`);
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

  private tirion(call: TirionCall): void {
    this.tirionCalls.push(call);
    this.clock.advance(this.tirionMinutes);
    this.act("tirion", call.key, () => undefined);
  }

  async proposeVerdict(item: Item, call: TirionCall) {
    this.calls.push(`propose ${item.pr}`);
    this.tirion(call);
    const script = this.scripts[item.pr]!;
    return { verdict: script.verdict, reason: script.reason };
  }
  async writeProof(item: Item, call: TirionCall) {
    this.calls.push(`proof ${item.pr}`);
    this.tirion(call);
    return { carried: this.scripts[item.pr]!.carried ?? true, kept: 5, values: 5 };
  }
  async baseRun(item: Item) {
    this.check("baseRun");
    this.calls.push(`base ${item.pr}`);
    this.clock.advance(2);
    return this.scripts[item.pr]!.base;
  }
  async port(item: Item, call: TirionCall, notes: readonly string[]) {
    this.calls.push(`${notes.length > 0 ? "repair" : "port"} ${item.pr}`);
    this.tirion(call);
  }
  async examine(item: Item) {
    this.check("examine");
    this.calls.push(`examine ${item.pr}`);
    this.clock.advance(3);
    const green = this.scripts[item.pr]!.green ?? true;
    return { green, fixturesOutsideType: green ? 0 : 2, sentence: green ? "All checks are green." : "Two fixtures changed outside the diagram type." };
  }
  async review(item: Item) {
    this.check("review");
    this.calls.push(`review ${item.pr}`);
    this.clock.advance(1);
    return { outcome: this.scripts[item.pr]!.review ?? "pass", note: "The diff matches the proof." };
  }
  async findCommit(branch: string, marker: string) {
    return this.commits.get(branch)?.find((c) => c.message.includes(marker))?.sha ?? null;
  }
  async commit(branch: string, message: string) {
    return this.act("commit", branch, () => {
      this.shaCount += 1;
      const sha = `${String(this.shaCount).padStart(7, "0")}${"a".repeat(33)}`;
      const list = this.commits.get(branch) ?? [];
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
