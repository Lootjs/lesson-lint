# Sharing a rule between projects as a draft (LL-30)

Study date: 2026-12-20. Question: can a team move a rule from one project to another with the commands that exist
today, and which steps stay manual? This is a feasibility study. It adds no command.

Reproduce: `node scripts/study-sharing-rules.mjs`. It builds temporary git repositories and prints what each step
returned. Everything below comes from that run, at the working copy after LL-31's first half, on Windows with Node 24.

## Setup

Project A owns `no-console-log`. It was added the normal way: `add --source CLAUDE.md:3` with `files: [src/**]`,
`ignores: [src/log.ts]`, a message that names `info()` from `src/log.ts`, `metadata.lesson`, `reason`, `reference`,
`selector`, and tests (`invalid: console.log(1)`, `valid: info(1)` and `console.error(1)`).

## The recipe

1. Build one draft from A's `.lessons/rules/<id>.yml` and `.lessons/rule-tests/<id>-test.yml`: the rule, plus
   `tests: { valid, invalid }` from the test file.
2. In the draft's `metadata`, drop `added` (so `add` stamps the destination's date for `audit`) and `source` (it names a
   line in A's instruction file). Put the provenance in `metadata.origin`: where the rule came from and, if A had moved
   a text rule, which line it was.
3. Do not copy a `review:` section or A's baseline. B starts with fresh review marks and its own baseline.
4. Read the message, `metadata.replacement`, `files` and `ignores` against B: paths and helpers are A's.
5. Put the draft in B's `.lessons/drafts/` and run `try`. Stop at `fix-rule` and `no-files`. At `review-matches`, mark
   each match. Run `add` without `--source`, so B's instruction files are not touched.

Steps 1 and 2 are mechanical: 10 lines in the study script. Step 4 is judgement.

## Results

| Case in B | `try` | `add` | What B ends with |
|---|---|---|---|
| Clean: TypeScript in `src/`, no `console.log` | `ready`, 1 eligible file, 0 matches | exit 0 | Rule and tests saved. `lesson`, `reason`, `reference`, `selector`, `files`, `ignores` and both test lists kept, `origin` kept, `added` is 2026-12-20 (B's date). `CLAUDE.md` unchanged. `scan` exits 0. |
| Id collision: B has its own `no-console-log` ("use pino") | `ready`, `exists: true` | exit 1, "rule no-console-log already exists; pass --update to replace it" | Unchanged (`list --json` and baseline compared). With `--update`: A's rule replaces B's; `added` stays B's 2026-03-01. |
| Zero eligible files: Python only | `no-files`, 0 eligible, warning names the scope | not run by the recipe | Unchanged. Plain `add` (no `--source`) exits 0 and saves a rule that checks nothing, so the recipe has to stop at `try`. |
| False positive: `src/cli.ts` prints usage | `review-matches`, 1 match | marked `false positive`: `--baseline` exits 1, "narrow the rule and add each to tests.valid"; without `--baseline` exits 1, "1 existing matches" | Unchanged. After adding `src/cli.ts` to B's `ignores`: `ready`, `add` exits 0. |

`scan --against <ref before the update>` in the collision case exits 1:
`WEAKENED no-console-log (.lessons/rules/no-console-log.yml): the rule changed: message, metadata, files, ignores`.
So a replaced error rule needs the rule owners' bypass from LL-24, which is what a team wants: B's lesson ("use pino")
is gone, and only the pull request shows it.

ESLint was not installed in B, so `try` warned that the selector was not checked. The hooks were not installed either
(`init --no-hooks`); with them, an agent's `add --update` still needs the user's approval (LL-18 and LL-25a cover
that path), so this study did not repeat it.

## What stays manual, and what the tools miss

- **Project-specific text.** The clean case saved a rule telling B's agent to "use info() from src/log.ts", and B has
  no such file. Nothing flags it: `try` checks the pattern and the examples, not whether the message fits the project.
  This is the biggest risk of sharing, and step 4 is the only guard.
- **Scope paths.** `files` and `ignores` are A's layout. In the Python case `try` caught it (`no-files`). A partial
  mismatch, say `src/**` when B keeps code in `app/` and `src/`, would pass and check less than expected.
- **Collisions.** `add` refuses, which is right, but the choice between renaming the id, keeping B's rule and replacing
  it is the team's. Replacing loses B's message without a warning beyond `--against`.
- **Provenance.** `metadata.origin` is free text. A stable value needs A's repository URL and commit, which only the
  person copying knows.
- **Reconstruction.** Merging two files and dropping two fields by hand is easy to get wrong (keeping `added` makes
  `audit` call a new rule quiet; keeping `source` points at a line B does not have).

## Two ways to share

| | Recipe: copy from A when needed | Bundle: A keeps a directory of ready drafts |
|---|---|---|
| Who reconstructs | Whoever copies, every time | A's rule owner, once per rule change |
| Freshness | Always A's current rule | Goes stale when A updates the rule and forgets the bundle |
| New code | None | None; a convention such as `shared-lessons/<id>.yml` |
| Project-specific text | Reviewed at copy time against B | Must be written project-neutral up front, or still reviewed per project |
| Fits | Two or three projects, occasional copies | A team with many repositories that copy the same rules |

Neither needs a registry, an executable bundle or silent updates, and both go through `try` and `add`, so the review
marks, the guard and the update approval stay as they are.

## Recommendation

Document the recipe; do not add a command yet. The only mechanical step is building the draft from two files, and the
risky step (does the message fit B?) is judgement a command cannot take over. If a team starts copying rules often, a
small `draft --from <rule.yml>` would remove steps 1 and 2; its tests are specified in LL-32. A bundle is worth it only
for a team with many repositories, and then as a convention, not a feature.
