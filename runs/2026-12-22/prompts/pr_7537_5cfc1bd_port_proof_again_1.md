Write the contributor's test from pull request 7537 in this tree's layout. Their diff is in <root>/runs/2026-12-22/prompts/pr-7537.diff.
Write only spec files, or files under packages/conformance/src/gantt/ or e2e/diagrams/gantt/nightly-check/.
A porter found this proof wrong: the proof selects the task label by `text[id$="-text"]`, an element id v13's gantt renderer deliberately never emits (R-PARSE-8), although the bar height, row height and label font size it asserts all hold.
Keep every string and number the contributor added. Do not change the product code.
Do not run the spec you write. It is meant to fail on this tree, and the program runs it for you on the untouched tree.

Shell rules: Every shell command you run must finish within 60 seconds. Run only `./node_modules/.bin/vitest run <file>` on the proof spec and on spec files next to the code you change, one or two files at a time, and `./node_modules/.bin/eslint <files you changed>`. Never run a whole package's tests, `tsc`, `pnpm` scripts, lint over other files or the generated-files check: the program runs all of them after you and tells you what failed. Never use run_in_background, and never use sleep. No network commands, and never commit.
