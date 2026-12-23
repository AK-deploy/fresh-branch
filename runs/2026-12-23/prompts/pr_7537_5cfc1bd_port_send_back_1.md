Port pull request 7537 ("bug/7471: fix gantt font size and auto scale the barHeight and allow gantt to take themeVariables") onto this tree so that the proof spec passes. You have no network, so the pull request's description is in <root>/runs/2026-12-23/prompts/pr-7537.description.md and its diff is in <root>/runs/2026-12-23/prompts/pr-7537.diff. Do not edit the proof, generated files, CI or Sonar settings. Do not rebase, merge or cherry-pick.
Mermaid's own skill is in .agents/skills/migrate-pr-v13/SKILL.md.
Follow Mermaid's skill Steps 3 and 4 for the change itself; for Step 5, run only the spec files next to what you change and `./node_modules/.bin/eslint <files you changed>`; the program runs the package tests, the type check, the generated-files check and the v12 capture after you.
Mermaid's rules (AGENTS.md: 'v12 decides syntax', 'Escalate decisions', and the line on changes that differ from v12 on purpose; the skill's Step 2 table). What v12's runtime accepts, v13 accepts, with the same result. A port that makes v13 accept input v12's runtime rejects, reject input it accepts, or give accepted input a different result than v12's runtime gives (a different parse, model, schedule or warning), or that changes a v12 default, a public API or a runtime dependency, or contradicts a D-id, DESIGN or REQUIREMENTS, needs a maintainer's answer, even when v12's result is a bug: its verdict is NEEDS_DECISION. A port that leaves syntax, results and defaults as v12's runtime has them, such as a render or docs fix, needs no answer: VALID_TO_PORT. A maintainer's answer is a file `v13/docs/decisions/D<n>.md`; when one is named below for this pull request, it answers the question it names.
When the port differs from v12 on a maintainer's answer, record a one-sentence entry in `packages/conformance/divergences/<type>.json` and a note in `v13/docs/migration/` that cite the decision, as the skill says.
Do not run `pnpm regen` and do not run `pnpm` at all: the generated-files check is run for you. Call `./node_modules/.bin/<tool>` directly.
Do not edit generated files by hand. After your edit the program runs the generated-files check and regenerates them itself.
Do not run `capture:v12` yourself: it takes minutes. When the port adds or changes a fixture that a conformance capture reads, or a spec reports a stale capture, write a line `CAPTURE: <type>: <one sentence saying why>` before your PORT line.
The question for this pull request: Letting `themeVariables.fontSize` scale gantt bar, padding, tick and `vert` sizes gives accepted input a different result than v12's runtime (a render result changed on purpose, which AGENTS.md "Escalate decisions" and D636 send to the maintainer), and v13's gantt layout pins these constants to v12 values (D108).
The owner answered this question on 2026-12-22 in https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2: port it. Record the answer as `v13/docs/decisions/D959.md` in the format of `v13/docs/decisions/README.md`: a heading `# D959: <what is decided>`, then full sentences saying what v13 now does, that it differs from v12's runtime, and what it amends by id if anything, then this last line exactly: `(AkashKumar7902, 2026-12-22, https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2.)`. Each divergence entry and migration note this port adds cites D959.

The Examiner blocked the port and sent it back once. Fix exactly this, in the same files:
- The package tests of packages/conformance/src/gantt, packages/diagram-gantt, packages/docs found 3 failed tests the pin did not have: packages/conformance/src/gantt/render.spec.ts > gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts > gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6); packages/conformance/src/gantt/render.spec.ts > gantt AST round-trip over the parsed corpus (R-PARSE-8) maps each drawn task and section to exactly one data-ast element of its kind.
- What the check printed:
The package tests check printed:
packages/conformance/src/gantt/render.spec.ts > gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6)
Error: STACK_TRACE_ERROR
    at task (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1784:27)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1817:16)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1563:28)
    at chain (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:599:14)
    at <worktrees>/pr-7537/packages/conformance/src/gantt/render.spec.ts:116:3

packages/conformance/src/gantt/render.spec.ts > gantt render properties over the parsed corpus is deterministic: a fresh API object renders the same bytes (R-ARCH-6)
Error: STACK_TRACE_ERROR
    at task (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1784:27)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1817:16)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1563:28)
    at chain (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:599:14)
    at <worktrees>/pr-7537/packages/conformance/src/gantt/render.spec.ts:116:3

packages/conformance/src/gantt/render.spec.ts > gantt AST round-trip over the parsed corpus (R-PARSE-8) maps each drawn task and section to exactly one data-ast element of its kind
Error: STACK_TRACE_ERROR
    at task (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1784:27)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1817:16)
    at Object.<anonymous> (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:1563:28)
    at chain (file://<worktrees>/pr-7537/node_modules/.pnpm/@vitest+runner@4.1.12/node_modules/@vitest/runner/dist/chunk-artifact.js:599:14)
    at <worktrees>/pr-7537/packages/conformance/src/gantt/render.spec.ts:165:3
Finish with one line: `PORT: DONE`, or `PORT: PROOF_WRONG <one sentence>` if the proof spec tests something other than the bug (for example syntax that v12 and v13 both reject), or `PORT: NEEDS_DECISION <one sentence>` if making the proof pass needs a v12 syntax or default change, public API, or loosening an existing test. A tool limit, a slow command or a failing command is never NEEDS_DECISION. Ask for a capture with a CAPTURE line; for anything else you cannot do, end with `PORT: STUCK <one sentence>`.

Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed. Never use run_in_background, and never use sleep. No network commands, and never commit.
