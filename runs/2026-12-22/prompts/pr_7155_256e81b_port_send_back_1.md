Port pull request 7155 ("7125: Support merging master/main into other branches in GitGraph") onto this tree so that the proof spec passes. You have no network, so the pull request's description is in <root>/runs/2026-12-22/prompts/pr-7155.description.md and its diff is in <root>/runs/2026-12-22/prompts/pr-7155.diff. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.
Mermaid's own skill is in .agents/skills/migrate-pr-v13/SKILL.md.
Follow Mermaid's skill Steps 3 and 4 for the change itself; for Step 5, run only the spec files next to what you change and `./node_modules/.bin/eslint <files you changed>`; the program runs the package tests, the type check, the generated-files check and the v12 capture after you.
Mermaid's rules (AGENTS.md: 'v12 decides syntax', 'Escalate decisions', and the line on changes that differ from v12 on purpose; the skill's Step 2 table). What v12's runtime accepts, v13 accepts, with the same result. A port that makes v13 accept input v12's runtime rejects, reject input it accepts, or give accepted input a different result than v12's runtime gives (a different parse, model, schedule or warning), or that changes a v12 default, a public API or a runtime dependency, or contradicts a D-id, DESIGN or REQUIREMENTS, needs a maintainer's answer, even when v12's result is a bug: its verdict is NEEDS_DECISION. A port that leaves syntax, results and defaults as v12's runtime has them, such as a render or docs fix, needs no answer: VALID_TO_PORT. A maintainer's answer is a file `v13/docs/decisions/D<n>.md`; when one is named below for this pull request, it answers the question it names.
When the port differs from v12 on a maintainer's answer, record a one-sentence entry in `packages/conformance/divergences/<type>.json` and a note in `v13/docs/migration/` that cite the decision, as the skill says.
Do not run `pnpm regen` and do not run `pnpm` at all: the generated-files check is run for you. Call `./node_modules/.bin/<tool>` directly.
Do not edit generated files by hand. After your edit the program runs the generated-files check and regenerates them itself.
Do not run `capture:v12` yourself: it takes minutes. When the port adds or changes a fixture that a conformance capture reads, or a spec reports a stale capture, write a line `CAPTURE: <type>: <one sentence saying why>` before your PORT line.
The question for this pull request: The PR makes v13 accept `merge` input that v12's runtime rejects (`GIT_MERGE_INTO_ITSELF` and `GIT_MERGE_SAME_HEAD`, still enforced in `packages/diagram-gitgraph/src/parser/build.ts`), which changes v12 semantics under AGENTS.md's "v12 decides syntax" and "Escalate decisions" rules, and no D-id answers it.
The owner answered this question on 2026-12-22 in https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2: port it. Record the answer as `v13/docs/decisions/D957.md` in the format of `v13/docs/decisions/README.md`: a heading `# D957: <what is decided>`, then full sentences saying what v13 now does, that it differs from v12's runtime, and what it amends by id if anything, then this last line exactly: `(AkashKumar7902, 2026-12-22, https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2.)`. Each divergence entry and migration note this port adds cites D957.

The Examiner blocked the port and sent it back once. Fix exactly this, in the same files:
- An existing spec was weakened (skip-added). The port has 19 type errors the pin did not have: packages/diagram-gitgraph/src/v12-specs/merge-same-head.spec.ts: error TS2532: Object is possibly 'undefined'.; packages/diagram-gitgraph/src/v12-specs/merge-same-head.spec.ts: error TS2532: Object is possibly 'undefined'.; packages/diagram-gitgraph/src/v12-specs/merge-same-head.spec.ts: error TS2532: Object is possibly 'undefined'.; and more. The package tests of packages/diagram-gitgraph, packages/language-service, packages/conformance/src/gitgraph found 9 failed tests the pin did not have: packages/conformance/src/gitgraph/layout-corpus.spec.ts > gitGraph layout invariants on parser-produced fixtures hold over the corpus, every direction, parallel on and off, both geometries and option sets; packages/conformance/src/gitgraph/lexer-parity.spec.ts > gitGraph lexer parity with @mermaid-js/parser@2.0.1 (Chevrotain) emits the same tokens over the e2e fixtures, the v12 spec strings and the quirks; packages/conformance/src/gitgraph/parity.spec.ts > gitGraph oracle parity with mermaid@12 matches accept/reject and the model over the gate corpus; packages/conformance/src/gitgraph/render.spec.ts > gitGraph render properties over the gate corpus renders the corpus in every theme; packages/conformance/src/gitgraph/service-symbols.spec.ts > gitGraph definition, references and folding through the service match v12 over the gate corpus; packages/conformance/src/gitgraph/grammar/differential.spec.ts > gitGraph grammar differential agrees with the hand-written parser and mermaid@12 over the corpus; packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts > gitGraph grammar lexer builds the lexer input v12 lexed; packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts > gitGraph grammar lexer emits the Chevrotain token stream; packages/conformance/src/gitgraph/grammar/sentences.spec.ts > gitGraph grammar differential (generated sentences) agrees on generated sentences. The v12 capture of gitGraph failed with exit code 1 after 4.5 seconds.
- What the check printed:
...onformance
    at field (<worktrees>/pr-7155/packages/conformance/src/capture/reader.ts:60:22)
    at Object.get (<worktrees>/pr-7155/packages/conformance/src/capture/reader.ts:74:26)
    at Object.parse (<worktrees>/pr-7155/packages/conformance/src/grammar-capture.ts:167:62)
    at <worktrees>/pr-7155/packages/conformance/src/gitgraph/grammar/differential.spec.ts:23:28
    at async file://<worktrees>/pr-7155/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:20

packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts > gitGraph grammar lexer builds the lexer input v12 lexed
StaleCaptureError: gitgraph.jsonl has no line for the source sha256:3e19cba2ebe103f2: run `pnpm capture:v12 gitgraph` in packages/conformance
    at line (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:66:13)
    at stored (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:81:19)
    at Object.tokens (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:95:21)
    at Object.input (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:273:48)
    at <worktrees>/pr-7155/packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts:19:32

packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts > gitGraph grammar lexer emits the Chevrotain token stream
StaleCaptureError: gitgraph.jsonl has no line for the source sha256:3e19cba2ebe103f2: run `pnpm capture:v12 gitgraph` in packages/conformance
    at line (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:66:13)
    at stored (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:81:19)
    at Object.tokens (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:95:21)
    at Object.input (<worktrees>/pr-7155/packages/conformance/src/capture/lexers.ts:273:48)
    at <worktrees>/pr-7155/packages/conformance/src/gitgraph/grammar/grammar-lexer.spec.ts:35:34

packages/conformance/src/gitgraph/grammar/sentences.spec.ts > gitGraph grammar differential (generated sentences) agrees on generated sentences
StaleCaptureError: gitgraph.jsonl has no line for "sentence/179bd54594810f7c": run `pnpm capture:v12 gitgraph` in packages/conformance
    at field (<worktrees>/pr-7155/packages/conformance/src/capture/reader.ts:60:22)
    at Object.get (<worktrees>/pr-7155/packages/conformance/src/capture/reader.ts:74:26)
    at parse (<worktrees>/pr-7155/packages/conformance/src/grammar-capture.ts:167:62)
    at sentence (<worktrees>/pr-7155/packages/conformance/src/grammar-capture.ts:170:25)
    at Object.v12 (<worktrees>/pr-7155/packages/conformance/src/grammar-sentences.ts:39:14)

The capture check printed:
$ tsx --conditions=mermaid-source src/capture/cli.ts gitGraph
unknown type: gitGraph
usage: pnpm capture:v12 <type…> | --all
types: agentflow, architecture, block, c4, class, cynefin, er, eventmodeling, flowchart, gantt, gitgraph, info, ishikawa, journey, kanban, mindmap, packet, pie, quadrant, radar, railroad, requirement, sankey, sequence, state, timeline, treeView, treemap, usecase, venn, wardley, xychart
[ELIFECYCLE] Command failed with exit code 1.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in <worktrees>/pr-7155/packages/conformance
Finish with one line: `PORT: DONE`, or `PORT: PROOF_WRONG <one sentence>` if the proof spec tests something other than the bug (for example syntax that v12 and v13 both reject), or `PORT: NEEDS_DECISION <one sentence>` if making the proof pass needs a v12 syntax or default change, public API, or loosening an existing test. A tool limit, a slow command or a failing command is never NEEDS_DECISION. Ask for a capture with a CAPTURE line; for anything else you cannot do, end with `PORT: STUCK <one sentence>`.

Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed. Never use run_in_background, and never use sleep. No network commands, and never commit.
