Port pull request 7998 ("fix(sankey): allow non-ASCII characters in unquoted node names") onto this tree so that the proof spec passes. You have no network, so the pull request's description is in <root>/runs/2026-12-22/prompts/pr-7998.description.md and its diff is in <root>/runs/2026-12-22/prompts/pr-7998.diff. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.
Mermaid's own skill is in .agents/skills/migrate-pr-v13/SKILL.md.
Follow Mermaid's skill Steps 3 and 4 for the change itself; for Step 5, run only the spec files next to what you change and `./node_modules/.bin/eslint <files you changed>`; the program runs the package tests, the type check, the generated-files check and the v12 capture after you.
Mermaid's rules (AGENTS.md: 'v12 decides syntax', 'Escalate decisions', and the line on changes that differ from v12 on purpose; the skill's Step 2 table). What v12's runtime accepts, v13 accepts, with the same result. A port that makes v13 accept input v12's runtime rejects, reject input it accepts, or give accepted input a different result than v12's runtime gives (a different parse, model, schedule or warning), or that changes a v12 default, a public API or a runtime dependency, or contradicts a D-id, DESIGN or REQUIREMENTS, needs a maintainer's answer, even when v12's result is a bug: its verdict is NEEDS_DECISION. A port that leaves syntax, results and defaults as v12's runtime has them, such as a render or docs fix, needs no answer: VALID_TO_PORT. A maintainer's answer is a file `v13/docs/decisions/D<n>.md`; when one is named below for this pull request, it answers the question it names.
When the port differs from v12 on a maintainer's answer, record a one-sentence entry in `packages/conformance/divergences/<type>.json` and a note in `v13/docs/migration/` that cite the decision, as the skill says.
Do not run `pnpm regen` and do not run `pnpm` at all: the generated-files check is run for you. Call `./node_modules/.bin/<tool>` directly.
Do not edit generated files by hand. After your edit the program runs the generated-files check and regenerates them itself.
Do not run `capture:v12` yourself: it takes minutes. When the port adds or changes a fixture that a conformance capture reads, or a spec reports a stale capture, write a line `CAPTURE: <type>: <one sentence saying why>` before your PORT line.
The question for this pull request: v12's runtime rejects unquoted non-ASCII sankey names and v13 deliberately keeps that ("Names stay printable ASCII", `290-sankey.md` and `sankey.ebnf`), so accepting them changes v12 syntax and needs a maintainer's `v13/docs/decisions/D<n>.md` (D636), and none names this PR.
The owner answered this question on 2026-12-22 in https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2: port it. Record the answer as `v13/docs/decisions/D964.md` in the format of `v13/docs/decisions/README.md`: a heading `# D964: <what is decided>`, then full sentences saying what v13 now does, that it differs from v12's runtime, and what it amends by id if anything, then this last line exactly: `(AkashKumar7902, 2026-12-22, https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2.)`. Each divergence entry and migration note this port adds cites D964.

The Examiner blocked the port and sent it back once. Fix exactly this, in the same files:
- Generated files are out of date: ${key}: no ${what} rule /${unnamed.pattern}/ in ${unnamed.mode}, pnpm gen:grammar, pnpm regen. The package tests of packages/conformance/src/sankey, packages/diagram-sankey found 2 failed tests the pin did not have: packages/conformance/src/sankey/layout-d3.spec.ts > sankey boxes equal d3-sankey 0.12.3 on the gate corpus, every align and config; packages/conformance/src/sankey/grammar/sentences.spec.ts > sankey grammar differential (generated sentences) agrees on generated sentences.
- What the check printed:
...e /${unnamed.pattern}/ in ${unnamed.mode}`);
              ^

Error: Text: no NON_ESCAPED_TEXT rule /[\x20-\x21\x23-\x2B\x2D-\x7E]*/ in csv
    at <anonymous> (<worktrees>/pr-7998/tools/gen-grammar/src/categories.ts:143:15)
    at Array.map (<anonymous>)
    at categoryTable (<worktrees>/pr-7998/tools/gen-grammar/src/categories.ts:132:24)
    at categoriesModule (<worktrees>/pr-7998/tools/gen-grammar/src/categories.ts:172:30)
    at generateFor (<worktrees>/pr-7998/tools/gen-grammar/src/generate.ts:225:7)
    at generate (<worktrees>/pr-7998/tools/gen-grammar/src/generate.ts:252:26)
    at <anonymous> (<worktrees>/pr-7998/tools/gen-grammar/src/cli.ts:15:15)
    at ModuleJob.run (node:internal/modules/esm/module_job:439:25)
    at async onImport.tracePromise.__proto__ (node:internal/modules/esm/loader:646:26)
    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5)

Node.js v26.3.1
ok     pnpm gen:registry --check (1.6 s)
(node:33668) [DEP0205] DeprecationWarning: `module.register()` is deprecated. Use `module.registerHooks()` instead.
(Use `node --trace-deprecation ...` to show where the warning was created)
ok     pnpm check:config (1.7 s)
(node:33669) [DEP0205] DeprecationWarning: `module.register()` is deprecated. Use `module.registerHooks()` instead.
(Use `node --trace-deprecation ...` to show where the warning was created)
ok     vitest run packages/language-service/src/goldens.spec.ts -t no-diagram (2.1 s)

 RUN  v4.1.12 <worktrees>/pr-7998


 Test Files  1 passed (1)
      Tests  1 passed | 1063 skipped (1064)
   Start at  21:26:52
   Duration  1.45s (transform 22.67s, setup 0ms, import 259ms, tests 1.03s, environment 0ms)
ok     pnpm gen:theme --check (4.3 s)
(node:33671) [DEP0205] DeprecationWarning: `module.register()` is deprecated. Use `module.registerHooks()` instead.
(Use `node --trace-deprecation ...` to show where the warning was created)

(node:33657) [DEP0205] DeprecationWarning: `module.register()` is deprecated. Use `module.registerHooks()` instead.
(Use `node --trace-deprecation ...` to show where the warning was created)

Generated files are stale. Run the step that writes them and commit the result:
  `pnpm gen:grammar`
or run `pnpm regen` for every step.

The package tests check printed:
packages/conformance/src/sankey/layout-d3.spec.ts > sankey boxes equal d3-sankey 0.12.3 on the gate corpus, every align and config
AssertionError: expected [ …(5) ] to deeply equal [ Array(4) ]
    at <worktrees>/pr-7998/packages/conformance/src/sankey/layout-d3.spec.ts:145:29
    at file://<worktrees>/pr-7998/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:302:11
    at file://<worktrees>/pr-7998/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:26
    at file://<worktrees>/pr-7998/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:2326:20
    at new Promise (<anonymous>)

packages/conformance/src/sankey/grammar/sentences.spec.ts > sankey grammar differential (generated sentences) agrees on generated sentences
AssertionError: expected [ …(30) ] to deeply equal []
    at checkSentences (<worktrees>/pr-7998/packages/conformance/src/grammar-sentences.ts:78:30)
    at <worktrees>/pr-7998/packages/conformance/src/sankey/grammar/sentences.spec.ts:17:7
    at async file://<worktrees>/pr-7998/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1903:20
Finish with one line: `PORT: DONE`, or `PORT: PROOF_WRONG <one sentence>` if the proof spec tests something other than the bug (for example syntax that v12 and v13 both reject), or `PORT: NEEDS_DECISION <one sentence>` if making the proof pass needs a v12 syntax or default change, public API, or loosening an existing test. A tool limit, a slow command or a failing command is never NEEDS_DECISION. Ask for a capture with a CAPTURE line; for anything else you cannot do, end with `PORT: STUCK <one sentence>`.

Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed. Never use run_in_background, and never use sleep. No network commands, and never commit.
