# Working in this repository

Fresh Branch is a small Node.js program. It is an overnight crew built on Omega (`@future-agi/omega-core`, `-sdk`, `-memory`, all pinned to 1.5.0) that gives each pull request stranded by a project rewrite one of the project's own verdicts, ports the valid ones onto fresh branches in a copy of the project, and leaves a decision issue for the morning.

## Stack
- TypeScript, ES modules (`"type": "module"`), Node 22.18 or later.
- Tests: Vitest. Coverage: `@vitest/coverage-v8`, run by hand with `npm run coverage`. SonarQube Cloud analyses the repository itself (`.sonarcloud.properties`) and gates every pull request; it reads no coverage file.
- No other frameworks. Prefer the Node standard library.

## Commands
- `npm test`: unit tests.
- `npm run coverage`: tests with coverage (LCOV).
- `npm run typecheck`: `tsc --noEmit`.
Run these to check your work. Do not run `npm install`: dependencies are installed for you. If you need a new dependency, say so in your final answer instead of installing it.

## Shell rules for agents
- No shell command may run longer than 8 seconds, except `npm test`, `npm run coverage` and `npm run typecheck`, which may run in the foreground.
- Never use `run_in_background`, never use `sleep`, and never start servers or watchers.
- No network commands (`curl`, `gh`, `git push`, `git fetch`). Never commit; the person running you commits.

## Code rules
- Small modules with pure functions where possible; side effects (git, GitHub, files, processes) behind one small interface per kind so tests can replace them.
- Every module in `src/` has a matching test in `test/`. New code keeps line coverage at 80% or more.
- No secrets in code, logs or tests. Tokens come from the environment only.
- Messages and log sentences are plain English sentences in the user's nouns. No emoji.
