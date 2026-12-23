# Fresh Branch

Mermaid moved to v13 and left its v12 pull requests behind. Overnight, Fresh Branch takes each stranded pull request, gives it one of Mermaid's own four verdicts on a public copy of the repository, and ports the ones that should move. Nothing merges until SonarQube's gate passes the port and the owner has ticked its box.

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=AkashKumar7902_fresh-branch-mermaid-copy&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=AkashKumar7902_fresh-branch-mermaid-copy) [![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=AkashKumar7902_fresh-branch&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=AkashKumar7902_fresh-branch)

- The copy: [AkashKumar7902/fresh-branch-mermaid-copy](https://github.com/AkashKumar7902/fresh-branch-mermaid-copy), pinned at Mermaid `develop` 08e038d.
- The morning report, with the boxes the owner ticks: [issue #2](https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/issues/2).
- Every night's log, ledger, report and Omega evidence: [`runs/`](runs/).
- The demo video, 2 min 27 s: [`demo/fresh-branch-demo.mp4`](demo/fresh-branch-demo.mp4).

## The nights

Times are IST. Each night's log, ledger, report and Omega evidence is in [`runs/<date>`](runs/).

| Night | Ran | Legs | What it did | Plug pulled |
| --- | --- | --- | --- | --- |
| [19 Dec](runs/2026-12-19/report.md) | 18:28 to 20:16 (1 h 48 m) | 41 | 40 verdicts and one port attempt (6100). No box was ticked yet, so nothing else was ported. | SIGKILL at 18:28:56 during `propose`; resumed at `propose`, attempt 2 |
| [22 Dec](runs/2026-12-22/report.md) | 18:09 to 00:02 (5 h 53 m) | 28 | 5 ports opened as draft pull requests on the copy, 5 passed SonarQube, 1 merged (7035, [#6](https://github.com/AkashKumar7902/fresh-branch-mermaid-copy/pull/6)); 13 parked with a reason; 17 not reached | SIGKILL at 18:56:41 during `push` on 6970; worker restarted 18:56:44, push resumed at 18:56:47 (attempt 2), nothing redone |
| [23 Dec](runs/2026-12-23/report.md) | 00:06 to 07:13 (7 h 07 m) | 7 | 7 parked, none ported, 25 not reached. The package tests of the touched packages ran past the 10-minute limit on a machine that was busy with other work, so the Examiner would not pass them. | none: no push started before the 03:00 cut-off |

The 23 Dec night is the six-hour unattended run. Nobody touched the program from the moment it started until it wrote its report.

Two earlier starts do not count and are not in `runs/`. On 20 Dec nothing was ticked. On 22 Dec, 17:56, the queue was empty: on 21 Dec at 14:05 UTC Mermaid's maintainers removed the "Ready for agent" label from the issues linked to these pull requests, and the queue rule needs it. Both ended within a minute. The program now keeps the pull requests an earlier report offered ([#7](https://github.com/AkashKumar7902/fresh-branch/pull/7)), so a night is not lost when a label changes.

The boxes on the morning report are the owner's. On 22 Dec at 18:09 and on 23 Dec at 00:05, Claude Code ticked them through the owner's GitHub account on the owner's instruction; the three "Merge" boxes were left unticked.

## How a verdict is reached

The verdicts are Mermaid's, from its `migrate-pr-v13` skill: ALREADY_FIXED, OBSOLETE_IN_V13, NEEDS_DECISION and VALID_TO_PORT. Mermaid's AGENTS.md adds the rule that decides most of them: what v12 accepts, v13 accepts with the same result, and a change to v12's syntax, results or defaults waits for a maintainer, whose answer becomes a decision file. In the copy, 614 of the 654 recorded divergences from v12 cite such a decision.

1. Tirion reads the pull request against the v13 tree and proposes a verdict with its reason.
2. Tirion moves the contributor's own test onto v13, every input and expected value kept. The program runs it on the untouched tree: a failure shows the bug is still there; a pass shows it is already fixed.
3. A question for a maintainer goes into the morning report as a box. The owner's tick is the answer.

## What a port goes through

1. Tirion ports the change onto `port/<pr>`. When the owner answered a question, the port records the answer as `v13/docs/decisions/D<n>.md`, signed with the owner's login, the date and the issue.
2. The Examiner checks, in code: the proof is byte for byte the one written, and passes; the touched packages' tests fail nowhere the pin did not; generated files match their sources; types; lint; fixtures stay inside the diagram type; the decision file.
3. A reviewer reads the diff against Mermaid's rules: pass, a fix to make, or a question for the owner. Each checker can send the port back once.
4. The port is pushed and opened as a draft pull request on the copy. SonarQube Cloud analyses it; the gate is read for the exact pushed head.
5. It merges only when the gate passed and the owner ticked its box, or ticked the box that lets a night merge its own passed ports, up to a cap.

## Kill it

Every leg is an Omega workflow with checkpoints. Kill the worker at any step and it resumes at that step; a Tirion call left running by the killed worker is waited for and its result taken as it stands.

```sh
git clone https://github.com/AkashKumar7902/fresh-branch && cd fresh-branch && npm ci
npm run judge-replay -- runs/<date>      # checks what a report names against GitHub and SonarQube
npm run verify -- <pr>                   # runs the contributor's test on the pin and on the port
npm run pull-the-plug -- --kill-at push --target <an empty repo of yours>
```

## Built with

- **Tirion** wrote this program's code: every commit that changes it names the Tirion sessions behind it, 69 sessions in 61 commits. At night Tirion proposes the verdicts, writes the proofs and ports the changes.
- **Omega** runs every leg (`<pr>@<sha>/verdict`, `port`, `gate-<n>`, `merge`) as a checkpointed workflow; each night's evidence is in `runs/<date>/omega/`.
- **SonarQube Cloud** gates every port and every pull request to this repository.
- Other AI tools: Claude Code wrote the task specifications Tirion built from, ran the reviews of the code, set up the repositories and SonarQube Cloud, started each night, ticked the boxes on the owner's instruction (above) and merged the run-folder pull requests. At night `claude -p` (Opus) is the reviewer of each port.

MIT licence.
