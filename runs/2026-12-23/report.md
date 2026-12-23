# Report, 23 Dec: Needs you

**37 decisions are yours.** Of the 33 pull requests stranded by v13, 33 have a verdict (0 new tonight), 0 were ported and 0 merged. 25 ticked ports were not reached, so their boxes are offered again.

The next run reads these boxes at 19:00 IST on 24 Dec. An unticked box changes nothing.

- [ ] Merge 6970 (#5, sankey). <!-- fb:2026-12-23:merge:6970 -->
- [ ] Merge 7611 (#7, class). <!-- fb:2026-12-23:merge:7611 -->
- [ ] Port 6882 (er) anyway: making the relationship label optional in ER diagrams makes v13 accept `A ||--|{ B` with no label, which v12.2.0's runtime rejects, and no decision file authorizes that change. <!-- fb:2026-12-23:port-anyway:6882@ee0d320 -->
- [ ] Port 8447 (flowchart) anyway: v13 reproduces v12's string-blind `%%` line-comment removal on purpose (D114, `parser-kit/source-view.ts`), so keeping `%%` lines inside quoted strings would give accepted input a different parse than v12's runtime, and no D-id approves… <!-- fb:2026-12-23:port-anyway:8447@8f49fa1 -->
- [ ] Try 6100 again. Parked, below. <!-- fb:2026-12-23:retry:6100@b264dbc -->
- [ ] Try 7106 again. Parked, below. <!-- fb:2026-12-23:retry:7106@5e74f76 -->
- [ ] Let the next run merge up to 5 of its own ports: every contributor's value kept, all three checks green. <!-- fb:2026-12-23:own-merges -->

<details><summary>30 more decisions</summary>

- [ ] Merge 8183 (#8, flowchart). <!-- fb:2026-12-23:merge:8183 -->
- [ ] Port 8514 (quadrant-chart) anyway: v13's quadrant lexer (`packages/diagram-quadrant/grammar/quadrant.ebnf`, `/1|0(?:.\d+)?/`) rejects `1.0` just as v12's runtime does, so the bug is still present. <!-- fb:2026-12-23:port-anyway:8514@acb4058 -->
- [ ] Port 8524 (treemap) anyway: v13 deliberately keeps v12's treemap trailing-blank behaviour (D401: a blank at the end of a line indents the next row, with the `TREEMAP_TRAILING_BLANK` warning), so the PR would make v13 accept input v12's runtime rejects and change an… <!-- fb:2026-12-23:port-anyway:8524@154c8c9 -->
- [ ] Port 8538 (kanban) anyway: The PR makes kanban reject `style <id> <css>` lines that v12's runtime accepts (as an extra column) and v13 still parses the same way, which is the "reject input v12 accepts" case under AGENTS.md "v12 decides syntax" and "Escalate… <!-- fb:2026-12-23:port-anyway:8538@6a31f99 -->
- [ ] Port 8547 (xychart) anyway: v13 intentionally reproduces v12's runtime, where only lower-case `horizontal` turns the chart (`xychart HORIZONTAL` draws vertical), and the PR changes that result for input v12 accepts, so it needs a maintainer's D-id file (none exists… <!-- fb:2026-12-23:port-anyway:8547@968bfaf -->
- [ ] Port 8548 (xychart) anyway: v13's xychart lexer deliberately copies v12's runtime rule, which matches `vertical`/`horizontal` anywhere with no `\b`, so the PR would make v13 accept input v12's runtime rejects (for example `title verticality`), which needs a… <!-- fb:2026-12-23:port-anyway:8548@e9d1755 -->
- [ ] Port 8561 (venn) anyway: The PR makes v13 accept `set-theory`-style identifiers that v12's runtime rejects with a lexical error, which v13 reproduces on purpose (`lexer.spec.ts:76`). <!-- fb:2026-12-23:port-anyway:8561@f0264b6 -->
- [ ] Port 8563 (venn) anyway: v13's venn lexer deliberately reproduces v12's `[^\}]%%` comment rule that eats the preceding character (pinned in `lexer.spec.ts`), so removing it would change results for input v12's runtime accepts (a kept identifier and a new error for… <!-- fb:2026-12-23:port-anyway:8563@9d5ed99 -->
- [ ] Port 8578 (radar) anyway: The PR makes radar accept names such as `circles`, `trueNorth` and `titles` that v12's runtime rejects, so v13 would accept input v12 rejects and contradict D357 ("radar names that start with a keyword are rejected, as in v12"); a… <!-- fb:2026-12-23:port-anyway:8578@195eb04 -->
- [ ] Port 8797 (railroad) anyway: The PR makes v13 accept ABNF input that v12's runtime rejects (a trailing blank, a following rule on the same line, or `; ;` after a terminator), and v13's lexer and golden deliberately match v12 here. <!-- fb:2026-12-23:port-anyway:8797@9005c03 -->
- [ ] Port 8811 (c4) anyway: v13 keeps v12's by-position reading of `UpdateLayoutConfig` on purpose (D452, MIGRATION.md, and a `parse.spec.ts` test), so the PR would give accepted input a different model than v12's runtime, which needs a maintainer decision file even… <!-- fb:2026-12-23:port-anyway:8811@9e73f46 -->
- [ ] Port 8831 (treemap) anyway: The PR makes treemap accept trailing blanks that v12's runtime rejects, and D401 keeps v12's rejection (`STRAY_BLANK`) and calls accepting a superset "a later syntax decision", so a maintainer must answer in a new… <!-- fb:2026-12-23:port-anyway:8831@995f909 -->
- [ ] Port 8892 (architecture) anyway: v13 deliberately rejects ids starting with `L`, `R`, `T` or `B`, as v12's runtime does (architecture.ebnf, D812 and D902, pinned in `lexer.spec.ts` and `parse.spec.ts`), so the PR would make v13 accept input v12 rejects, and no `D<n>.md`… <!-- fb:2026-12-23:port-anyway:8892@9f020ce -->
- [ ] Port 8893 (gantt) anyway: The bug still reproduces on v13, because `manualEnd` is only true for `YYYY-MM-DD` ends, as in v12, so the fix would give accepted input a different schedule than v12's runtime. <!-- fb:2026-12-23:port-anyway:8893@5958839 -->
- [ ] Port 8899 anyway: v13's source-view (D114) mirrors v12's `encodeEntities`, which only drops the trailing `;` for lowercase `style`/`classDef`. <!-- fb:2026-12-23:port-anyway:8899@d6117d1 -->
- [ ] Port 8923 (gantt) anyway: v13 deliberately keeps v12's runtime `Object.keys` section order (integer-like names first) in `diagram-gantt/src/layout/rows.ts`, and `layout.spec.ts` pins it, so the PR's fix would give accepted input a different result than v12's… <!-- fb:2026-12-23:port-anyway:8923@2f964b2 -->
- [ ] Port 8927 (gantt) anyway: The bug still reproduces on v13, which ports v12's `getEndDate` unchanged (bad-duration warning, zero-length task). <!-- fb:2026-12-23:port-anyway:8927@bae5143 -->
- [ ] Try 7155 again. Parked, below. <!-- fb:2026-12-23:retry:7155@256e81b -->
- [ ] Try 7513 again. Parked, below. <!-- fb:2026-12-23:retry:7513@6ce8daa -->
- [ ] Try 7537 again. Parked, below. <!-- fb:2026-12-23:retry:7537@5cfc1bd -->
- [ ] Try 7610 again. Parked, below. <!-- fb:2026-12-23:retry:7610@0b97250 -->
- [ ] Try 7733 again. Parked, below. <!-- fb:2026-12-23:retry:7733@2a35140 -->
- [ ] Try 7998 again. Not reached, below. <!-- fb:2026-12-23:retry:7998@d96085c -->
- [ ] Try 8010 again. Not reached, below. <!-- fb:2026-12-23:retry:8010@144f112 -->
- [ ] Try 8256 again. Not reached, below. <!-- fb:2026-12-23:retry:8256@b1e8a26 -->
- [ ] Try 8295 again. Not reached, below. <!-- fb:2026-12-23:retry:8295@9a3df83 -->
- [ ] Try 8362 again. Not reached, below. <!-- fb:2026-12-23:retry:8362@9bf23ec -->
- [ ] Try 8378 again. Not reached, below. <!-- fb:2026-12-23:retry:8378@17c4c80 -->
- [ ] Try 8430 again. Not reached, below. <!-- fb:2026-12-23:retry:8430@5805188 -->
- [ ] Try 8437 again. Not reached, below. <!-- fb:2026-12-23:retry:8437@0e125e7 -->

</details>

### Went wrong

Parked: 6100. parked at port (re_examine). The package tests of packages/conformance/src/timeline, packages/core, packages/diagram-timeline, packages/language-service did not finish in 10 minutes, so they were not checked. 7106. parked at port (re_examine). The Porter changed the proof. The package tests of packages/conformance/src/architecture, packages/diagram-architecture, packages/language-service-codemirror, packages/language-service-monaco found 4 failed tests the pin did not have: packages/language-service-codemirror/src/adapter.spec.ts &gt; mermaidService (D155) waits for the facets, so the first snapshot is complete; packages/language-service-codemirror/src/language.spec.ts &gt; the Lezer language (#21 grammar) parses the 50k bench fixture at least 5× faster than before #171; packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid awaits the service preload before registering anything (D155); packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid registers the language id, Monarch tokens, configuration and every provider. 7155. parked at port (port). Tirion ended 3 attempts at port with nothing. 7513. parked at port (re_examine). The package tests of packages/diagram-er, packages/conformance/src/er found 1 failed test the pin did not have: packages/conformance/src/er/parser-stress.spec.ts &gt; ER parser is linear attributes of one entity. 7537. parked at port (re_examine). The package tests of packages/conformance/src/gantt, packages/diagram-gantt, packages/docs found 3 failed tests the pin did not have: packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt AST round-trip over the parsed corpus (R-PARSE-8) maps each drawn task and section to exactly one data-ast element of its kind. 7610. parked at port (re_examine). The Porter changed the proof. The package tests of packages/conformance/src/class, packages/diagram-class, packages/language-service-codemirror, packages/language-service-monaco found 1 failed test the pin did not have: packages/language-service-monaco/src/adapters-agree.spec.ts &gt; the first paint (D134) CodeMirror and Monaco colour a class document alike, with its own grammar. 7733. parked at port (re_examine). The package tests of packages/conformance/src/gantt, packages/core, packages/diagram-gantt, packages/docs, packages/language-service did not finish in 10 minutes, so they were not checked.

**Held:** 6100. The Examiner's package tests check failed. The package tests of packages/conformance/src/timeline, packages/core, packages/diagram-timeline, packages/language-service did not finish in 10 minutes, so they were not checked. 7106. The Examiner's proof changed and package tests check failed. The Porter changed the proof. The package tests of packages/conformance/src/architecture, packages/diagram-architecture, packages/language-service-codemirror, packages/language-service-monaco found 4 failed tests the pin did not have: packages/language-service-codemirror/src/adapter.spec.ts &gt; mermaidService (D155) waits for the facets, so the first snapshot is complete; packages/language-service-codemirror/src/language.spec.ts &gt; the Lezer language (#21 grammar) parses the 50k bench fixture at least 5× faster than before #171; packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid awaits the service preload before registering anything (D155); packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid registers the language id, Monarch tokens, configuration and every provider. 7513. The Examiner's package tests check failed. The package tests of packages/diagram-er, packages/conformance/src/er found 1 failed test the pin did not have: packages/conformance/src/er/parser-stress.spec.ts &gt; ER parser is linear attributes of one entity. 7537. The Examiner's package tests check failed. The package tests of packages/conformance/src/gantt, packages/diagram-gantt, packages/docs found 3 failed tests the pin did not have: packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt AST round-trip over the parsed corpus (R-PARSE-8) maps each drawn task and section to exactly one data-ast element of its kind. 7610. The Examiner's proof changed and package tests check failed. The Porter changed the proof. The package tests of packages/conformance/src/class, packages/diagram-class, packages/language-service-codemirror, packages/language-service-monaco found 1 failed test the pin did not have: packages/language-service-monaco/src/adapters-agree.spec.ts &gt; the first paint (D134) CodeMirror and Monaco colour a class document alike, with its own grammar. 7733. The Examiner's package tests check failed. The package tests of packages/conformance/src/gantt, packages/core, packages/diagram-gantt, packages/docs, packages/language-service did not finish in 10 minutes, so they were not checked.
**Lost:** 43 Tirion minutes on 7 attempts that ended with nothing.
**Not reached:** 25.
**Unplanned stops:** none.

### Done

**Read back:** 34 of 37 ticked on the 22 Dec report, at 00:05.

<details><summary>Timeline, 12 lines, all times IST</summary>

![The night on one clock, 00:09 to 07:13 IST](strip.png)

00:09  Read back: 34 of 37 ticked on the 22 Dec report at 00:05.
00:15  6100: the contributor's test fails on v13 untouched.
01:24  6100: sent back to the Porter once. The package tests of packages/conformance/src/timeline, packages/core, packages/diagram-timeline, packages/language-service did not finish in 10 minutes, so they were not checked.
02:14  6100: blocked by the Examiner's package tests check. The package tests of packages/conformance/src/timeline, packages/core, packages/diagram-timeline, packages/language-service did not finish in 10 minutes, so they were not checked.
02:14  6100: parked at port (re_examine). The package tests of packages/conformance/src/timeline, packages/core, packages/diagram-timeline, packages/language-service did not finish in 10 minutes, so they were not checked.
02:24  6882: The port needs a decision: making the relationship label optional in ER diagrams makes v13 accept `A ||--|{ B` with no label, which v12.2.0's runtime rejects, and no decision file authorizes that change.
03:27  7106: blocked by the Examiner's proof changed and package tests check. The Porter changed the proof. The package tests of packages/conformance/src/architecture, packages/diagram-architecture, packages/language-service-codemirror, packages/language-service-monaco found 4 failed tests the pin did not have: packages/language-service-codemirror/src/adapter.spec.ts &gt; mermaidService (D155) waits for the facets, so the first snapshot is complete; packages/language-service-codemirror/src/language.spec.ts &gt; the Lezer language (#21 grammar) parses the 50k bench fixture at least 5× faster than before #171; packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid awaits the service preload before registering anything (D155); packages/language-service-monaco/src/monaco.spec.ts &gt; registerMermaid registers the language id, Monarch tokens, configuration and every provider.
04:42  7513: blocked by the Examiner's package tests check. The package tests of packages/diagram-er, packages/conformance/src/er found 1 failed test the pin did not have: packages/conformance/src/er/parser-stress.spec.ts &gt; ER parser is linear attributes of one entity.
05:36  7537: blocked by the Examiner's package tests check. The package tests of packages/conformance/src/gantt, packages/diagram-gantt, packages/docs found 3 failed tests the pin did not have: packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts &gt; gantt AST round-trip over the parsed corpus (R-PARSE-8) maps each drawn task and section to exactly one data-ast element of its kind.
06:10  7610: blocked by the Examiner's proof changed and package tests check. The Porter changed the proof. The package tests of packages/conformance/src/class, packages/diagram-class, packages/language-service-codemirror, packages/language-service-monaco found 1 failed test the pin did not have: packages/language-service-monaco/src/adapters-agree.spec.ts &gt; the first paint (D134) CodeMirror and Monaco colour a class document alike, with its own grammar.
07:11  7733: blocked by the Examiner's package tests check. The package tests of packages/conformance/src/gantt, packages/core, packages/diagram-gantt, packages/docs, packages/language-service did not finish in 10 minutes, so they were not checked.
07:13  Ended 07:13. 25 not reached.

</details>
<details><summary>VALID_TO_PORT (18): 3 ported, 3 passed SonarQube, 0 merged</summary>

6100 not ported · #5858 - fix: Timeline node width made dynamic · answered D953 · test fails on v13
6970 → #5 open · fix(sankey): prevent link thickness changes with showValues · answered D954 · test fails on v13, passes on the port · SonarQube passed on try 1
7106 not ported · 7022: Fix parser error when service IDs start with edge direction letters (L, R, T, B) · answered D956 · test fails on v13
7155 not ported · 7125: Support merging master/main into other branches in GitGraph · answered D957 · test fails on v13
7513 not ported · fix: allow spaces between cardinality and connector in ER relationships · answered D958 · test fails on v13
7537 not ported · bug/7471: fix gantt font size and auto scale the barHeight and allow gantt to take themeVariables · answered D959 · test fails on v13
7610 not ported · fix: support nested generic types in class diagram definitions · answered D960 · test fails on v13
7611 → #7 open · fix: support dashed CSS properties and functions in class diagram styles · answered D961 · test fails on v13, passes on the port · SonarQube passed on try 1
7733 not ported · feat(gantt): support configurable workday hours for hour durations · answered D962 · test fails on v13
7998 not ported · fix(sankey): allow non-ASCII characters in unquoted node names · answered D964
8010 not ported · fix(class): reuse declared classes in lollipop relationships · answered D965
8183 → #8 open · fix(flowchart): warn when a click callback is ignored · test fails on v13, passes on the port · SonarQube passed on try 1
8256 not ported · fix(xychart): support accented Latin axis labels · answered D966
8295 not ported · fix(sankey): allow non-ASCII characters in labels · answered D967
8362 not ported · fix(class): render generics with more than two type arguments · answered D968
8378 not ported · feat(class): accept guillemet annotation delimiters · answered D969
8430 not ported · fix(gantt): honor explicit end dates with custom formats · answered D970
8437 not ported · feat(mindmap): support accTitle and accDescr · answered D971

</details>
<details><summary>NEEDS_DECISION (18)</summary>

6882 · 6777: Make relationship-label optional in ER diagrams · test fails on v13 · "The port needs a decision: making the relationship label optional in ER diagrams makes v13 accept `A ||--|{ B` with no label, which v12.2.0's runtime rejects, and no decision file authorizes that change." (Porter)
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
<details><summary>OBSOLETE_IN_V13 (0)</summary>

None.

</details>
<details><summary>Parked (7) · Over the cap (0) · Refused (0) · After the pin (0) · Not reached (25)</summary>

Parked: 6100, parked at port (re_examine), 7106, parked at port (re_examine), 7155, parked at port (port), 7513, parked at port (re_examine), 7537, parked at port (re_examine), 7610, parked at port (re_examine) and 7733, parked at port (re_examine)
Over the cap: none
Refused: none
After the pin: none
Not reached: 7998, 8010, 8256, 8295, 8362, 8378, 8430, 8437, 8447, 8514, 8524, 8538, 8547, 8548, 8561, 8563, 8578, 8797, 8811, 8831, 8892, 8893, 8899, 8923, 8927

</details>
<details><summary>SonarQube: 0 ports scanned, 0 passed first time, 0 new issues</summary>

No scan raised a condition.

</details>
<details><summary>Where the 423 min went</summary>

Local tests: 217 min
Tirion working: 206 min
Idle: 0 min
Review: 0 min
Waiting only: 0 min
Down: 0 min
Claude window wait: 0 min

</details>

