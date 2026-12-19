# Report, 19 Dec: Needs you

**40 decisions are yours.** Of the 40 pull requests stranded by v13, 40 have a verdict (40 new tonight), 0 were ported and 0 merged.

The next run reads these boxes at 19:00 IST on 20 Dec. An unticked box changes nothing.

- [ ] Port 6100 (timeline) anyway: v12's runtime hardcoded the width at 150 and ignored `timeline.width`, and v13 deliberately ignores it too (MIGRATION.md line 419, `070-timeline-config.md`), so honouring it changes a result from v12's and needs a maintainer's `D<n>.md`;… <!-- fb:2026-12-19:port-anyway:6100@b264dbc -->
- [ ] Port 6882 (er) anyway: The PR makes `COLON role` optional, so v13 would accept label-less ER relationships that v12's runtime rejects (the v13 grammar is fixed to match v12), and no D-id in `v13/docs/decisions/` approves it; AGENTS.md "v12 decides syntax" and… <!-- fb:2026-12-19:port-anyway:6882@ee0d320 -->
- [ ] Port 6970 (sankey) anyway: The bug still reproduces on v13 because `layout.ts:128` keeps v12's `+15` `showValues` padding, which `layout.spec.ts:58` and `invariants.ts:84` check, and the fix would change v12's default layout and SVG output ("changes v12 semantics"… <!-- fb:2026-12-19:port-anyway:6970@f91e089 -->
- [ ] Port 7035 (gantt) anyway: v13 keeps v12's fixed `YYYY-MM-DD` manual-end check, so the bug is still there, but the PR would give accepted input a different schedule than v12's runtime (a different `endTime`, `renderEndTime` and `manualEnd`), and no D-id covers that,… <!-- fb:2026-12-19:port-anyway:7035@6f071ef -->
- [ ] Port 7106 (architecture) anyway: v13's architecture lexer deliberately matches the v12 runtime (D213, D508), which rejects ids starting with L, R, T or B, so accepting them changes syntax and needs a maintainer's `v13/docs/decisions/D<n>.md` answer and a divergence entry,… <!-- fb:2026-12-19:port-anyway:7106@5e74f76 -->
- [ ] Try 8183 again. Parked, below. <!-- fb:2026-12-19:retry:8183@6c8d62a -->
- [ ] Let the next run merge up to 5 of its own ports: every contributor's value kept, all three checks green. <!-- fb:2026-12-19:own-merges -->

<details><summary>33 more decisions</summary>

- [ ] Port 7155 (git) anyway: The PR makes v13 accept `merge` input that v12's runtime rejects (`GIT_MERGE_INTO_ITSELF` and `GIT_MERGE_SAME_HEAD`, still enforced in `packages/diagram-gitgraph/src/parser/build.ts`), which changes v12 semantics under AGENTS.md's "v12… <!-- fb:2026-12-19:port-anyway:7155@256e81b -->
- [ ] Port 7513 (er) anyway: The bug still exists on v13, because the ported lexer rule `oneBeforeLink` (lexer.ts:210-211, same as the v12 Jison rule) rejects `1 --`. <!-- fb:2026-12-19:port-anyway:7513@6ce8daa -->
- [ ] Port 7537 (gantt) anyway: Letting `themeVariables.fontSize` scale gantt bar, padding, tick and `vert` sizes gives accepted input a different result than v12's runtime (a render result changed on purpose, which AGENTS.md "Escalate decisions" and D636 send to the… <!-- fb:2026-12-19:port-anyway:7537@5cfc1bd -->
- [ ] Port 7610 (class) anyway: v13's class lexer (`class.ebnf` `<generic>` pops at every `~`) and `splitClassName` (`split('~')[1]`) deliberately mirror v12's runtime, so making nested generics like `List~List~Person~~` parse changes v12's syntax result, which AGENTS.md… <!-- fb:2026-12-19:port-anyway:7610@0b97250 -->
- [ ] Port 7611 (class) anyway: The PR's real effect is to make v13 accept input v12's runtime rejects: a `style` line whose first property is dashed (`style C1 font-family:Arial`), because `MINUS` is not in `STYLE_PART_KINDS` or the `style` rule in `class.ebnf`. <!-- fb:2026-12-19:port-anyway:7611@69ed79a -->
- [ ] Port 7733 (gantt) anyway: The PR adds new gantt syntax (`workdayhours`, rejected by v12's runtime), a new public config option `gantt.workdayhours`, and changed `h` duration scheduling, and no D-id in `v13/docs/decisions/` approves any of it, so the "v12 decides… <!-- fb:2026-12-19:port-anyway:7733@2a35140 -->
- [ ] Port 7798 (xychart) anyway: Making a plot written before its `x-axis` use the final axis would change the model and render result v12's runtime gives (the plot is drawn at the axis start), which D386 deliberately keeps with an `XYCHART_PLOT_BEFORE_AXIS` warning, so a… <!-- fb:2026-12-19:port-anyway:7798@fc6704a -->
- [ ] Port 7998 (sankey) anyway: v12's runtime rejects unquoted non-ASCII sankey names and v13 deliberately keeps that ("Names stay printable ASCII", `290-sankey.md` and `sankey.ebnf`), so accepting them changes v12 syntax and needs a maintainer's… <!-- fb:2026-12-19:port-anyway:7998@d96085c -->
- [ ] Port 8010 (class) anyway: The bug still reproduces in v13, which copies v12's always-create-an-interface behaviour for lollipop ends, so the PR gives accepted input a different model than v12's runtime. <!-- fb:2026-12-19:port-anyway:8010@144f112 -->
- [ ] Port 8256 (xychart) anyway: v13's xychart grammar still has `ALPHA /[A-Za-z]+/` like v12, so accepting accented Latin letters makes v13 accept input v12's runtime rejects. <!-- fb:2026-12-19:port-anyway:8256@b1e8a26 -->
- [ ] Port 8275 (class) anyway: v13's class parser deliberately mirrors v12's runtime lexer, where the `<generic>` state pops at the first inner `~`, and its `splitClassName` keeps only the first part of a nested type (`split('~')[1]`), so this PR would make v13 accept… <!-- fb:2026-12-19:port-anyway:8275@c4f06b0 -->
- [ ] Port 8295 (sankey) anyway: v13 deliberately matches v12's runtime, which rejects non-ASCII sankey text (`TEXTDATA` is printable ASCII only; v13's lexer and `parse.spec.ts` ~L275 report "sankey text takes printable ASCII characters only"). <!-- fb:2026-12-19:port-anyway:8295@9a3df83 -->
- [ ] Port 8362 (class) anyway: The bug reproduces on v13 because `packages/shared/src/parser/generic-types.ts` copies v12's `parseGenericTypes` faithfully, but the fix changes the output for already-accepted input (`list~T1, T2, T3~` and the two-generics method) from… <!-- fb:2026-12-19:port-anyway:8362@9bf23ec -->
- [ ] Port 8378 (class) anyway: The PR adds new class-annotation syntax (`«»`, `&laquo;`/`&raquo;` and numeric references) that v13's `class.ebnf` doesn't accept and no D-id covers, and a port that changes accepted input beyond what v12's runtime accepts needs a… <!-- fb:2026-12-19:port-anyway:8378@17c4c80 -->
- [ ] Port 8430 (gantt) anyway: v13 deliberately mirrors v12's runtime, which treats an end as fixed only when it reads as `YYYY-MM-DD` (`schedule.ts:38,203`, pinned by `schedule.spec.ts:210`), and the PR gives accepted input a different schedule than v12's runtime, so… <!-- fb:2026-12-19:port-anyway:8430@5805188 -->
- [ ] Port 8437 (mindmap) anyway: v12's runtime rejects `accTitle` and `accDescr` in mindmap and v13 mirrors that, so porting would make v13 accept input v12 rejects. <!-- fb:2026-12-19:port-anyway:8437@0e125e7 -->
- [ ] Port 8447 (flowchart) anyway: v13 reproduces v12's string-blind `%%` line-comment removal on purpose (D114, `parser-kit/source-view.ts`), so keeping `%%` lines inside quoted strings would give accepted input a different parse than v12's runtime, and no D-id approves… <!-- fb:2026-12-19:port-anyway:8447@8f49fa1 -->
- [ ] Port 8514 (quadrant-chart) anyway: v13's quadrant lexer (`packages/diagram-quadrant/grammar/quadrant.ebnf`, `/1|0(?:.\d+)?/`) rejects `1.0` just as v12's runtime does, so the bug is still present. <!-- fb:2026-12-19:port-anyway:8514@acb4058 -->
- [ ] Port 8524 (treemap) anyway: v13 deliberately keeps v12's treemap trailing-blank behaviour (D401: a blank at the end of a line indents the next row, with the `TREEMAP_TRAILING_BLANK` warning), so the PR would make v13 accept input v12's runtime rejects and change an… <!-- fb:2026-12-19:port-anyway:8524@154c8c9 -->
- [ ] Port 8538 (kanban) anyway: The PR makes kanban reject `style <id> <css>` lines that v12's runtime accepts (as an extra column) and v13 still parses the same way, which is the "reject input v12 accepts" case under AGENTS.md "v12 decides syntax" and "Escalate… <!-- fb:2026-12-19:port-anyway:8538@6a31f99 -->
- [ ] Port 8547 (xychart) anyway: v13 intentionally reproduces v12's runtime, where only lower-case `horizontal` turns the chart (`xychart HORIZONTAL` draws vertical), and the PR changes that result for input v12 accepts, so it needs a maintainer's D-id file (none exists… <!-- fb:2026-12-19:port-anyway:8547@968bfaf -->
- [ ] Port 8548 (xychart) anyway: v13's xychart lexer deliberately copies v12's runtime rule, which matches `vertical`/`horizontal` anywhere with no `\b`, so the PR would make v13 accept input v12's runtime rejects (for example `title verticality`), which needs a… <!-- fb:2026-12-19:port-anyway:8548@e9d1755 -->
- [ ] Port 8561 (venn) anyway: The PR makes v13 accept `set-theory`-style identifiers that v12's runtime rejects with a lexical error, which v13 reproduces on purpose (`lexer.spec.ts:76`). <!-- fb:2026-12-19:port-anyway:8561@f0264b6 -->
- [ ] Port 8563 (venn) anyway: v13's venn lexer deliberately reproduces v12's `[^\}]%%` comment rule that eats the preceding character (pinned in `lexer.spec.ts`), so removing it would change results for input v12's runtime accepts (a kept identifier and a new error for… <!-- fb:2026-12-19:port-anyway:8563@9d5ed99 -->
- [ ] Port 8578 (radar) anyway: The PR makes radar accept names such as `circles`, `trueNorth` and `titles` that v12's runtime rejects, so v13 would accept input v12 rejects and contradict D357 ("radar names that start with a keyword are rejected, as in v12"); a… <!-- fb:2026-12-19:port-anyway:8578@195eb04 -->
- [ ] Port 8797 (railroad) anyway: The PR makes v13 accept ABNF input that v12's runtime rejects (a trailing blank, a following rule on the same line, or `; ;` after a terminator), and v13's lexer and golden deliberately match v12 here. <!-- fb:2026-12-19:port-anyway:8797@9005c03 -->
- [ ] Port 8811 (c4) anyway: v13 keeps v12's by-position reading of `UpdateLayoutConfig` on purpose (D452, MIGRATION.md, and a `parse.spec.ts` test), so the PR would give accepted input a different model than v12's runtime, which needs a maintainer decision file even… <!-- fb:2026-12-19:port-anyway:8811@9e73f46 -->
- [ ] Port 8831 (treemap) anyway: The PR makes treemap accept trailing blanks that v12's runtime rejects, and D401 keeps v12's rejection (`STRAY_BLANK`) and calls accepting a superset "a later syntax decision", so a maintainer must answer in a new… <!-- fb:2026-12-19:port-anyway:8831@995f909 -->
- [ ] Port 8892 (architecture) anyway: v13 deliberately rejects ids starting with `L`, `R`, `T` or `B`, as v12's runtime does (architecture.ebnf, D812 and D902, pinned in `lexer.spec.ts` and `parse.spec.ts`), so the PR would make v13 accept input v12 rejects, and no `D<n>.md`… <!-- fb:2026-12-19:port-anyway:8892@9f020ce -->
- [ ] Port 8893 (gantt) anyway: The bug still reproduces on v13, because `manualEnd` is only true for `YYYY-MM-DD` ends, as in v12, so the fix would give accepted input a different schedule than v12's runtime. <!-- fb:2026-12-19:port-anyway:8893@5958839 -->
- [ ] Port 8899 (unknown) anyway: v13's source-view (D114) mirrors v12's `encodeEntities`, which only drops the trailing `;` for lowercase `style`/`classDef`. <!-- fb:2026-12-19:port-anyway:8899@d6117d1 -->
- [ ] Port 8923 (gantt) anyway: v13 deliberately keeps v12's runtime `Object.keys` section order (integer-like names first) in `diagram-gantt/src/layout/rows.ts`, and `layout.spec.ts` pins it, so the PR's fix would give accepted input a different result than v12's… <!-- fb:2026-12-19:port-anyway:8923@2f964b2 -->
- [ ] Port 8927 (gantt) anyway: The bug still reproduces on v13, which ports v12's `getEndDate` unchanged (bad-duration warning, zero-length task). <!-- fb:2026-12-19:port-anyway:8927@bae5143 -->

</details>

### Went wrong

Parked: 8183. parked at port (re_examine). The package tests of packages/plugin-interactions, packages/conformance did not finish in 10 minutes, so they were not checked.

**Held:** 8183. The Examiner's package tests check failed. The package tests of packages/plugin-interactions, packages/conformance did not finish in 10 minutes, so they were not checked.
**Unplanned stops:** none.

Plug pulled at 18:28:56 as planned, during propose on 6100. Back in 14 s, nothing redone.

### Done

**Read back:** no earlier report.

Oldest: 6100, opened 30 Nov 2024, reading only. Longest: 8183, 49 min, parked. Quickest: 8256, 38 min, reading only.

<details><summary>Timeline, 11 lines, all times IST</summary>

![The night on one clock, 18:28 to 20:16 IST, with the plug pulled at 18:28:56](strip.png)

18:28  Read back: no earlier report.
18:28  Killed 18:28:56 during propose. Back 18:29:04.
18:29  Resumed 6100 at propose, attempt 2.
18:30  6100: NEEDS_DECISION. v12's runtime hardcoded the width at 150 and ignored `timeline.width`, and v13 deliberately ignores it too (MIGRATION.md line 419, `070-timeline-config.md`), so honouring it changes a result from v12's and needs a maintainer's `D<n>.md`; no D-id answers it.
18:50  8183: the contributor's test fails on v13 untouched.
18:50  8183: VALID_TO_PORT. The contributor's test fails on v13 untouched, so the bug is still there. Tirion's reading: v13 already warns once per render with `CALLBACK_IGNORED` when click callbacks are ignored outside `securityLevel: 'loose'` (D554, amended by D854; `plugin-interactions` `looseGate`, tested in `security-level.spec.ts`), and the PR's `flowDb.ts` no longer exists.
19:17  8183: sent back to the Porter once. The package tests of packages/plugin-interactions, packages/conformance did not finish in 10 minutes, so they were not checked.
19:38  8183: blocked by the Examiner's package tests check. The package tests of packages/plugin-interactions, packages/conformance did not finish in 10 minutes, so they were not checked.
19:38  8183: parked at port (re_examine). The package tests of packages/plugin-interactions, packages/conformance did not finish in 10 minutes, so they were not checked.
20:13  8904: OBSOLETE_IN_V13. The PR only tests v12's DOM tooltip path (`FlowDB.setupToolTips` writing DOMPurify-sanitized HTML into a `.mermaidTooltip` div), which v13 removed by design: flowchart tooltips are SVG `<title>` elements (D854, `render.ts:866`) and v13 has no HTML sanitizer (MIGRATION.md `dompurifyConfig` removed), so there is no code or bug to cover.
20:16  Ended 20:16. 0 not reached.

</details>
<details><summary>VALID_TO_PORT (1): 0 ported, 0 passed SonarQube, 0 merged</summary>

8183 not ported · fix(flowchart): warn when a click callback is ignored · test fails on v13

</details>
<details><summary>NEEDS_DECISION (38)</summary>

6100 · #5858 - fix: Timeline node width made dynamic · reading only, the test could not run · "v12's runtime hardcoded the width at 150 and ignored `timeline.width`, and v13 deliberately ignores it too (MIGRATION.md line 419, `070-timeline-config.md`), so honouring it changes a result from v12's and needs a maintainer's `D<n>.md`; no D-id answers it." (Verdict)
6882 · 6777: Make relationship-label optional in ER diagrams · reading only, the test could not run · "The PR makes `COLON role` optional, so v13 would accept label-less ER relationships that v12's runtime rejects (the v13 grammar is fixed to match v12), and no D-id in `v13/docs/decisions/` approves it; AGENTS.md "v12 decides syntax" and "Escalate decisions" require a new `D<n>.md` first." (Verdict)
6970 · fix(sankey): prevent link thickness changes with showValues · reading only, the test could not run · "The bug still reproduces on v13 because `layout.ts:128` keeps v12's `+15` `showValues` padding, which `layout.spec.ts:58` and `invariants.ts:84` check, and the fix would change v12's default layout and SVG output ("changes v12 semantics" in AGENTS.md), so a maintainer decision file is needed; no D-id covers it yet." (Verdict)
7035 · Fix for Gantt end date · reading only, the test could not run · "v13 keeps v12's fixed `YYYY-MM-DD` manual-end check, so the bug is still there, but the PR would give accepted input a different schedule than v12's runtime (a different `endTime`, `renderEndTime` and `manualEnd`), and no D-id covers that, so a maintainer's `D<n>.md` is needed first." (Verdict)
7106 · 7022: Fix parser error when service IDs start with edge direction letters (L, R, T, B) · reading only, the test could not run · "v13's architecture lexer deliberately matches the v12 runtime (D213, D508), which rejects ids starting with L, R, T or B, so accepting them changes syntax and needs a maintainer's `v13/docs/decisions/D<n>.md` answer and a divergence entry, even though v12 treats it as a bug." (Verdict)
7155 · 7125: Support merging master/main into other branches in GitGraph · reading only, the test could not run · "The PR makes v13 accept `merge` input that v12's runtime rejects (`GIT_MERGE_INTO_ITSELF` and `GIT_MERGE_SAME_HEAD`, still enforced in `packages/diagram-gitgraph/src/parser/build.ts`), which changes v12 semantics under AGENTS.md's "v12 decides syntax" and "Escalate decisions" rules, and no D-id answers it." (Verdict)
7513 · fix: allow spaces between cardinality and connector in ER relationships · reading only, the test could not run · "The bug still exists on v13, because the ported lexer rule `oneBeforeLink` (lexer.ts:210-211, same as the v12 Jison rule) rejects `1 --`. Fixing it makes v13 accept input v12's runtime rejects, so under "v12 decides syntax" and D636 it needs a maintainer-written `D<n>.md`, and no existing D-id or divergence entry covers it." (Verdict)
7537 · bug/7471: fix gantt font size and auto scale the barHeight and allow gantt to take themeVariables · reading only, the test could not run · "Letting `themeVariables.fontSize` scale gantt bar, padding, tick and `vert` sizes gives accepted input a different result than v12's runtime (a render result changed on purpose, which AGENTS.md "Escalate decisions" and D636 send to the maintainer), and v13's gantt layout pins these constants to v12 values (D108)." (Verdict)
7610 · fix: support nested generic types in class diagram definitions · reading only, the test could not run · "v13's class lexer (`class.ebnf` `<generic>` pops at every `~`) and `splitClassName` (`split('~')[1]`) deliberately mirror v12's runtime, so making nested generics like `List~List~Person~~` parse changes v12's syntax result, which AGENTS.md "v12 decides syntax" and "Escalate decisions" send to a maintainer; no D-id covers it." (Verdict)
7611 · fix: support dashed CSS properties and functions in class diagram styles · reading only, the test could not run · "The PR's real effect is to make v13 accept input v12's runtime rejects: a `style` line whose first property is dashed (`style C1 font-family:Arial`), because `MINUS` is not in `STYLE_PART_KINDS` or the `style` rule in `class.ebnf`. That falls under AGENTS.md's "v12 decides syntax" and "Escalate decisions" rules, and D706 states that parsers keep rejecting what v12 rejects. No D-id answers this PR. A maintainer needs to write a new `v13/docs/decisions/D<n>.md` (D636)." (Verdict)
7733 · feat(gantt): support configurable workday hours for hour durations · reading only, the test could not run · "The PR adds new gantt syntax (`workdayhours`, rejected by v12's runtime), a new public config option `gantt.workdayhours`, and changed `h` duration scheduling, and no D-id in `v13/docs/decisions/` approves any of it, so the "v12 decides syntax" and "Escalate decisions" rules require a maintainer's `D<n>.md` first." (Verdict)
7798 · Bug: XY chart - fix chart when x label is written after data · reading only, the test could not run · "Making a plot written before its `x-axis` use the final axis would change the model and render result v12's runtime gives (the plot is drawn at the axis start), which D386 deliberately keeps with an `XYCHART_PLOT_BEFORE_AXIS` warning, so a new `v13/docs/decisions/D<n>.md` from a maintainer is needed." (Verdict)
7998 · fix(sankey): allow non-ASCII characters in unquoted node names · reading only, the test could not run · "v12's runtime rejects unquoted non-ASCII sankey names and v13 deliberately keeps that ("Names stay printable ASCII", `290-sankey.md` and `sankey.ebnf`), so accepting them changes v12 syntax and needs a maintainer's `v13/docs/decisions/D<n>.md` (D636), and none names this PR." (Verdict)
8010 · fix(class): reuse declared classes in lollipop relationships · reading only, the test could not run · "The bug still reproduces in v13, which copies v12's always-create-an-interface behaviour for lollipop ends, so the PR gives accepted input a different model than v12's runtime. Under "v12 decides syntax" and "Escalate decisions" that needs a maintainer's answer as a new `D<n>.md` (D636), and no existing D-id covers it." (Verdict)
8256 · fix(xychart): support accented Latin axis labels · reading only, the test could not run · "v13's xychart grammar still has `ALPHA /[A-Za-z]+/` like v12, so accepting accented Latin letters makes v13 accept input v12's runtime rejects. That is a syntax change that needs a maintainer's `D<n>.md`, and none exists for this pull request." (Verdict)
8275 · fix(classDiagram): support nested generic types in class definitions (#7648) · reading only, the test could not run · "v13's class parser deliberately mirrors v12's runtime lexer, where the `<generic>` state pops at the first inner `~`, and its `splitClassName` keeps only the first part of a nested type (`split('~')[1]`), so this PR would make v13 accept `class Foo~List~T~~` and give it a different model and label than v12. The "v12 decides syntax" and "Escalate decisions" rules require a maintainer's answer recorded as `v13/docs/decisions/D<n>.md`, even though v12's behaviour is a bug. I found no existing D-id that covers nested generics in class names." (Verdict)
8295 · fix(sankey): allow non-ASCII characters in labels · reading only, the test could not run · "v13 deliberately matches v12's runtime, which rejects non-ASCII sankey text (`TEXTDATA` is printable ASCII only; v13's lexer and `parse.spec.ts` ~L275 report "sankey text takes printable ASCII characters only"). So the PR's fix would make v13 accept input v12 rejects, and no D-id or divergence entry (`packages/conformance/divergences/sankey.json`) approves that. D398 also has sankey rename refuse names outside printable ASCII, and D561 states that sankey rejects an entity code, as v12 does. A maintainer must answer with a new `v13/docs/decisions/D<n>.md` before anyone ports it." (Verdict)
8362 · fix(class): render generics with more than two type arguments · reading only, the test could not run · "The bug reproduces on v13 because `packages/shared/src/parser/generic-types.ts` copies v12's `parseGenericTypes` faithfully, but the fix changes the output for already-accepted input (`list~T1, T2, T3~` and the two-generics method) from what v12's runtime gives, and no D-id in `v13/docs/decisions` or `v13/docs/DECISIONS.md` covers that, so a maintainer must answer first." (Verdict)
8378 · feat(class): accept guillemet annotation delimiters · reading only, the test could not run · "The PR adds new class-annotation syntax (`«»`, `&laquo;`/`&raquo;` and numeric references) that v13's `class.ebnf` doesn't accept and no D-id covers, and a port that changes accepted input beyond what v12's runtime accepts needs a maintainer's answer per `AGENTS.md` ("v12 decides syntax", "Escalate decisions") and D636." (Verdict)
8430 · fix(gantt): honor explicit end dates with custom formats · reading only, the test could not run · "v13 deliberately mirrors v12's runtime, which treats an end as fixed only when it reads as `YYYY-MM-DD` (`schedule.ts:38,203`, pinned by `schedule.spec.ts:210`), and the PR gives accepted input a different schedule than v12's runtime, so it needs a new `v13/docs/decisions/D<n>.md` (D636) and a gantt divergence entry. No existing D-id covers it." (Verdict)
8437 · feat(mindmap): support accTitle and accDescr · reading only, the test could not run · "v12's runtime rejects `accTitle` and `accDescr` in mindmap and v13 mirrors that, so porting would make v13 accept input v12 rejects. That is new syntax with no D-id approving it, so it needs a maintainer's `D<n>.md` under "v12 decides syntax" and "Escalate decisions"." (Verdict)
8447 · fix: keep lines starting with %% inside quoted strings · reading only, the test could not run · "v13 reproduces v12's string-blind `%%` line-comment removal on purpose (D114, `parser-kit/source-view.ts`), so keeping `%%` lines inside quoted strings would give accepted input a different parse than v12's runtime, and no D-id approves that." (Verdict)
8514 · fix(quadrant): allow 1.0 as a point coordinate · reading only, the test could not run · "v13's quadrant lexer (`packages/diagram-quadrant/grammar/quadrant.ebnf`, `/1|0(?:.\d+)?/`) rejects `1.0` just as v12's runtime does, so the bug is still present. Accepting it would make v13 take input v12 rejects, which AGENTS.md ("v12 decides syntax", "Escalate decisions") sends to a maintainer, and no D-id covers it. That answer would be a new `v13/docs/decisions/D<n>.md` plus a `packages/conformance/divergences/quadrant.json` entry." (Verdict)
8524 · fix(parser): ignore trailing whitespace in treemap rows · reading only, the test could not run · "v13 deliberately keeps v12's treemap trailing-blank behaviour (D401: a blank at the end of a line indents the next row, with the `TREEMAP_TRAILING_BLANK` warning), so the PR would make v13 accept input v12's runtime rejects and change an accepted input's result, which AGENTS.md "v12 decides syntax" and "Escalate decisions" reserve for a maintainer's new `D<n>.md`." (Verdict)
8538 · fix(kanban): reject unsupported style statements · reading only, the test could not run · "The PR makes kanban reject `style <id> <css>` lines that v12's runtime accepts (as an extra column) and v13 still parses the same way, which is the "reject input v12 accepts" case under AGENTS.md "v12 decides syntax" and "Escalate decisions"; no D-id covers it, so it needs a new `v13/docs/decisions/D<n>.md`." (Verdict)
8547 · fix(xychart): treat orientation case-insensitively · reading only, the test could not run · "v13 intentionally reproduces v12's runtime, where only lower-case `horizontal` turns the chart (`xychart HORIZONTAL` draws vertical), and the PR changes that result for input v12 accepts, so it needs a maintainer's D-id file (none exists for #8547 or #8528; the closest record is the "Choice, for the maintainer (#513)" row in MIGRATION.md)." (Verdict)
8548 · fix(xychart): only lex vertical/horizontal as orientation after the header · reading only, the test could not run · "v13's xychart lexer deliberately copies v12's runtime rule, which matches `vertical`/`horizontal` anywhere with no `\b`, so the PR would make v13 accept input v12's runtime rejects (for example `title verticality`), which needs a maintainer's D-id decision (none exists for this PR)." (Verdict)
8561 · fix(venn): allow identifiers starting with keyword prefixes followed by a hyphen · reading only, the test could not run · "The PR makes v13 accept `set-theory`-style identifiers that v12's runtime rejects with a lexical error, which v13 reproduces on purpose (`lexer.spec.ts:76`). That changes accepted input against v12 ("v12 decides syntax", "Escalate decisions"), and no D-id covers it, so a maintainer must answer in a new `D<n>.md`." (Verdict)
8563 · fix(venn): remove lexer rule that swallowed single-char tokens before %% · reading only, the test could not run · "v13's venn lexer deliberately reproduces v12's `[^\}]%%` comment rule that eats the preceding character (pinned in `lexer.spec.ts`), so removing it would change results for input v12's runtime accepts (a kept identifier and a new error for `set A:%%x`), which AGENTS.md's "v12 decides syntax" and "Escalate decisions" send to a maintainer, and no D-id covers it." (Verdict)
8578 · fix(radar): allow identifiers with reserved-word prefixes · reading only, the test could not run · "The PR makes radar accept names such as `circles`, `trueNorth` and `titles` that v12's runtime rejects, so v13 would accept input v12 rejects and contradict D357 ("radar names that start with a keyword are rejected, as in v12"); a maintainer must supersede D357 with a new `v13/docs/decisions/D<n>.md` first." (Verdict)
8797 · fix(parser): keep the railroad-abnf rule terminator out of comments · reading only, the test could not run · "The PR makes v13 accept ABNF input that v12's runtime rejects (a trailing blank, a following rule on the same line, or `; ;` after a terminator), and v13's lexer and golden deliberately match v12 here. AGENTS.md ("v12 decides syntax", "Escalate decisions") therefore requires a maintainer decision, and no `D<n>.md` for #8794 or #8797 exists." (Verdict)
8811 · fix(c4): apply named UpdateLayoutConfig attributes to the setting they name · reading only, the test could not run · "v13 keeps v12's by-position reading of `UpdateLayoutConfig` on purpose (D452, MIGRATION.md, and a `parse.spec.ts` test), so the PR would give accepted input a different model than v12's runtime, which needs a maintainer decision file even though v12's result is a bug." (Verdict)
8831 · fix(parser): ignore trailing whitespace in treemap lines · reading only, the test could not run · "The PR makes treemap accept trailing blanks that v12's runtime rejects, and D401 keeps v12's rejection (`STRAY_BLANK`) and calls accepting a superset "a later syntax decision", so a maintainer must answer in a new `v13/docs/decisions/D<n>.md` first." (Verdict)
8892 · fix(architecture): allow ids that start with a direction letter · reading only, the test could not run · "v13 deliberately rejects ids starting with `L`, `R`, `T` or `B`, as v12's runtime does (architecture.ebnf, D812 and D902, pinned in `lexer.spec.ts` and `parse.spec.ts`), so the PR would make v13 accept input v12 rejects, and no `D<n>.md` approves that." (Verdict)
8893 · fix(gantt): honor explicit end dates in the chart dateFormat when excludes are set · reading only, the test could not run · "The bug still reproduces on v13, because `manualEnd` is only true for `YYYY-MM-DD` ends, as in v12, so the fix would give accepted input a different schedule than v12's runtime. That is a semantics change with no D-id covering it, so it needs a maintainer's decision (D636)." (Verdict)
8899 · fix(flowchart): keep a trailing hex color in linkStyle from being entity-encoded · reading only, the test could not run · "v13's source-view (D114) mirrors v12's `encodeEntities`, which only drops the trailing `;` for lowercase `style`/`classDef`. A trailing-hex `linkStyle` is therefore rejected as in v12, and porting the fix would accept input v12's runtime rejects, which needs a maintainer's `D<n>.md` answer even though v12's behaviour is a bug." (Verdict)
8923 · fix(gantt): keep number-like section labels in declaration order · reading only, the test could not run · "v13 deliberately keeps v12's runtime `Object.keys` section order (integer-like names first) in `diagram-gantt/src/layout/rows.ts`, and `layout.spec.ts` pins it, so the PR's fix would give accepted input a different result than v12's runtime, even though that result is a bug. This is the "different result than v12" case from the rules. No D-id covers it, so a maintainer's answer (a new `v13/docs/decisions/D<n>.md`, plus a gantt divergence and migration note) is needed before porting." (Verdict)
8927 · fix(gantt): accept today as a task end date · reading only, the test could not run · "The bug still reproduces on v13, which ports v12's `getEndDate` unchanged (bad-duration warning, zero-length task). Making `today` a valid end date adds syntax and changes v12's schedule and warning for accepted input, and no `D<n>.md` or D-id covers it, so a maintainer's answer under D636 is required." (Verdict)

</details>
<details><summary>ALREADY_FIXED (0)</summary>

None.

</details>
<details><summary>OBSOLETE_IN_V13 (1): reading only</summary>

8904 · test(flowchart): cover &lt;br&gt; line breaks in tooltips · "The PR only tests v12's DOM tooltip path (`FlowDB.setupToolTips` writing DOMPurify-sanitized HTML into a `.mermaidTooltip` div), which v13 removed by design: flowchart tooltips are SVG `<title>` elements (D854, `render.ts:866`) and v13 has no HTML sanitizer (MIGRATION.md `dompurifyConfig` removed), so there is no code or bug to cover." (Verdict)

</details>
<details><summary>Parked (1) · Over the cap (0) · Refused (0) · After the pin (0) · Not reached (0)</summary>

Parked: 8183, parked at port (re_examine)
Over the cap: none
Refused: none
After the pin: none
Not reached: none

</details>
<details><summary>SonarQube: 0 ports scanned, 0 passed first time, 0 new issues</summary>

No scan raised a condition.

</details>
<details><summary>Where the 108 min went</summary>

Local tests: 44 min
Tirion working: 43 min
Idle: 21 min
Down: 0 min
Review: 0 min
Waiting only: 0 min
Claude window wait: 0 min

</details>

