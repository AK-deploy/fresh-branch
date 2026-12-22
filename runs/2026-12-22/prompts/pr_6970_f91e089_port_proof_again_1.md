Write the contributor's test from pull request 6970 in this tree's layout. Their diff is in <root>/runs/2026-12-22/prompts/pr-6970.diff.
Write only spec files, or files under packages/conformance/src/sankey/ or e2e/diagrams/sankey/nightly-check/.
A porter found this proof wrong: the proof test "pads the nodes by a fixed 10 under showValues" asserts the PR's obsolete hardcoded padding of 10, which contradicts v12's honoured `nodePadding` default of 12, rather than the thickness bug.
Keep every string and number the contributor added. Do not change the product code.
Do not run the spec you write. It is meant to fail on this tree, and the program runs it for you on the untouched tree.

Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed. Never use run_in_background, and never use sleep. No network commands, and never commit.
