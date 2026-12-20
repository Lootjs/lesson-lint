# lesson-lint

[![npm](https://img.shields.io/npm/v/lesson-lint)](https://www.npmjs.com/package/lesson-lint)

When you correct a coding agent ("don't import from the UI kit root", "no `console.log`"), the correction goes
into CLAUDE.md or AGENTS.md as text, and a few sessions later the agent does it again. lesson-lint turns a
correction that is really about code shape into an [ast-grep](https://ast-grep.github.io) rule with tests. It
checks the rule on your repo, freezes the existing violations, and lints every file the agent edits from then on.

It is a CLI, a skill (`lesson-to-rule`) and four hooks, for Claude Code, Antigravity and Codex. ast-grep runs in process through
`@ast-grep/napi`: you don't need the ast-grep CLI, jq or Python. The package is
[lesson-lint on npm](https://www.npmjs.com/package/lesson-lint) and needs Node 20 or later.

## Quick start

```sh
npm i -D lesson-lint
npx lesson-lint init          # .lessons/, the skill, hooks in .claude/settings.json
npx lesson-lint candidates    # which lines of CLAUDE.md / AGENTS.md, .claude/rules and skills look checkable by syntax
```

For Antigravity or Codex, pass `--agent` to `init`: see [Other agents](#other-agents).

Or as a Claude Code plugin, which brings the skill (`lesson-lint:lesson-to-rule`) and the hooks, so nothing is
written to `.claude/`. Install it from this repository's directory with `/plugin`, or try it for one session with
`claude --plugin-dir <path>`. The project still needs the lint engine and its `.lessons/`:

```sh
npm i -D lesson-lint
npx lesson-lint init --plugin   # only .lessons/
```

The plugin's hooks stay silent in projects without `.lessons/`.

Then, in Claude Code, correct the agent the way you normally would and ask it to make the correction a rule,
or name a line of CLAUDE.md. The skill has the agent:

1. decide whether the lesson can be a syntax rule at all (judgement, process and data-flow rules stay text);
2. write `.lessons/drafts/<id>.yml`: an ast-grep rule plus `valid` / `invalid` examples;
3. run `lesson-lint try` on the draft. This validates the schema, runs the examples and lists the rule's matches
   in the project, so a too-wide rule shows up before it is saved. A draft needs at least one `invalid` and one
   `valid` example, and `try` reports how many files the rule checks, so a rule whose `files` or language match
   nothing shows up too;
4. run `lesson-lint add`. This saves the rule and its tests, freezes existing matches with `--baseline` once the
   draft's `review:` marks each one as a violation (a match marked as a false positive is refused), and
   with `--source CLAUDE.md` removes the text rule it replaces and adds a pointer line under
   `## Lint-enforced lessons`. It removes a bullet only when that bullet holds every word of the rule's
   `metadata.lesson` and no other bullet does (one that says the lesson exactly wins), and only after the rule is
   saved; otherwise the file stays as it was and `add` lists the candidates. After the bullet is gone, the rule's
   diagnostic is all a later session reads, so the bullet stays (`source.kept`) until the diagnostic says what is
   wrong, what to write instead (in the message or `metadata.replacement`) and where the lesson came from
   (`metadata.lesson`, `reference` or `skill`, the last two added to the diagnostic). A rule whose `files` cover
   one folder is listed in that folder's own `CLAUDE.md`/`AGENTS.md` when it has one.

## What happens after every edit

| hook | does |
|---|---|
| PostToolUse (Edit/Write/MultiEdit) | lints the edited file; new violations go back to the agent as `decision: block` with the rule's message |
| Stop | lints files changed in the working tree or in a commit made this turn, which catches edits made through Bash (`sed -i`, scripts); it runs once per stop. First it blocks once if a guarded file (below) changed outside lesson-lint commands. A rule that cannot run is reported to you once per session, without a block, and its baseline is kept |
| PreToolUse | refuses agent edits of `.lessons/rules/`, `.lessons/rule-tests/`, `baseline.json` and the ESLint/oxlint files generated from them. Rules change through a draft and `add --update`. Before a Bash call it snapshots those files, and it asks the user before `lesson-lint add --update` or `add --baseline` |
| PostToolUse (Bash) | restores a guarded file that the command changed, unless the new content is in HEAD or was written by a lesson-lint command, and tells the agent |
| UserPromptSubmit | records the commit the turn starts from, for the Stop hook; when a prompt looks like a code correction (EN/RU), it adds a one-line hint that the skill exists. When the correction shares a code token (`console.log`, `axios`) with one from an earlier session and no saved rule mentions that token, the hint quotes both and asks the agent to offer the skill |

The tests cover `sed -i` on a rule, `git checkout` of an older rule, a deleted rule, a rewritten baseline and
`sed … ; lesson-lint baseline --prune` in one call: each is restored. Limits: the approval check reads the
command text, so a script that runs `add --baseline` gets past it; trust is kept in
`.git/lesson-lint/trusted.json`, which an agent set on bypassing the guard can forge; a change you make by hand
to a rule is reported at Stop until you commit it.

Hook time on a 576-file Nuxt repo was 70–210 ms per edit and 170–440 ms at stop. Six live agent runs on that
repo, including a correction turned into a rule by the agent and a violation it fixed after the hook's report, are in
[docs/live-runs.md](docs/live-runs.md). The hooks only report
matches the baseline did not freeze. A new `console.log` is flagged even when the same edit removes a frozen
one, and the file's frozen matches are listed as ones that may stay.

## The baseline

Most lessons describe code that already exists in the repo: "legacy, don't add new ones". On four real
repos, the first draft rules matched 34 to 209 places each. Rewriting all of that before a rule can be
enforced isn't realistic, so `add --baseline` freezes them in `.lessons/baseline.json`: per rule and file, one
fingerprint per match, a hash of its code with whitespace collapsed. A match is frozen while its code is unchanged,
wherever it moves in the file. Any other match is new, including one that replaces a fixed violation. New code is
held to the rule. The baseline only shrinks. The stop hook drops fixed matches for files changed in the session, so
an old violation the agent fixed can't come back unnoticed, and `lesson-lint baseline --prune` does the same for the
whole project.

Baselines written by lesson-lint 0.1 hold a count per file. They still work, but a count misses a new violation that
replaces a fixed one, and `scan` says so. `baseline --prune` converts them: an entry becomes the fingerprints of the
matches in the committed file (HEAD) that the working tree still has. If HEAD has more matches than the count, the
entry stays a count. A swap committed before the conversion is frozen with the rest.

## Commands

```
init [--agent claude,antigravity,codex] [--force] [--no-hooks] [--plugin] [--export eslint,oxlint]
try <draft.yml>                 check a draft: schema, its examples, every match in the project and its review mark (JSON)
add <draft.yml> [--baseline] [--source FILE[:LINE]] [--update]
test [id...]                    run the rules' own examples
scan [files...] [--changed] [--all] [--against REF] [--json]
                                exits 1 on error-level violations over the baseline, or on a rule that cannot run;
                                --against: also when a rule or the baseline is weaker than at REF (see Teams)
export [--format eslint,oxlint] [--check]
baseline --prune                drop fixed matches from the baseline; convert old counts to fingerprints
list [--json]
stats [--json]                  per rule: how often the hooks caught it, and how often the agent then fixed it
examples <commit> [--json]      removed lines of a fix as invalid examples, added lines as valid, and the commit to cite
audit [--days N] [--json]       quiet, worked-around and stuck rules, and rules with no reason; changes nothing
candidates [files...] [--all] [--json]
hook <post-tool-use|pre-tool-use|stop|user-prompt-submit> [--agent antigravity|codex]
```

## Other agents

```sh
npx lesson-lint init --agent antigravity          # or codex, or claude,antigravity,codex
```

| agent | hooks | skill | before they run |
|---|---|---|---|
| Claude Code (default) | `.claude/settings.json` | `.claude/skills/` | |
| Antigravity | `.agents/hooks.json` | `.agents/skills/` | trust the workspace |
| Codex | `.codex/hooks.json` | `.agents/skills/` | trust the project, then approve the hooks in `/hooks`, again after each change |

`init` keeps the other hooks in the file. If the file already runs lesson-lint through a script of your own, `init`
names that command so you can remove it. The checks are the ones in the table above; these parts differ:

- **Antigravity:** the approval before `add --baseline` and `add --update` is always asked, even when an "always allow"
  rule matches the command. There is no message that only the user sees, so for a rule that cannot run the agent is
  continued once per session and asked to tell you. When another hook refuses a call or continues the agent first, Antigravity
  skips the hooks after it. If that happens at stop, our check waits for the next turn's stop, which still sees
  uncommitted changes.
- **Codex:** hooks cannot ask for approval, so `add --baseline` and `add --update` are refused, and the agent asks you to
  run the command in your own terminal.

Tested with Antigravity CLI 1.5.32 and codex-cli 0.178.0 on Windows; the runs are in [docs/live-runs.md](docs/live-runs.md).
An adapter that cannot read its input exits with an error on stderr and does not block the agent.

## Without hooks

Edits from other agents, or from people, skip the hooks, so run the same rules in CI or pre-commit:

```yaml
# CI: the whole project, 1.3 s on 576 files; violations over the baseline and rules that cannot run fail
- run: npx lesson-lint scan
```

```sh
# pre-commit: files changed in the working tree
npx lesson-lint scan --changed
```

### Teams: rules weakened in the same pull request

A pull request that breaks a rule can also lower it to `warning`, delete it, rename the directory it checks or add the
violation to the baseline, and `scan` passes. `scan --against <ref>` takes the rules of the target branch as the required
ones. It also exits 1 when an error-level rule of that branch is missing, broken, lowered, changed or no longer matches
any file, and when the baseline freezes more matches of a rule that branch has. New rules may freeze their own matches.
A ref that cannot be read is an error (exit 2) that prints the `git fetch` to run.

```yaml
on: pull_request
jobs:
  lessons:                # violations
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: npx lesson-lint scan
  lessons-not-weakened:   # rules and baseline, compared with the target branch
    runs-on: ubuntu-latest
    env:
      BASE: ${{ github.base_ref }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: git fetch --depth=1 origin "+refs/heads/$BASE:refs/remotes/origin/$BASE"
      - run: npx lesson-lint scan --against "origin/$BASE"
```

- Make both checks required. Any change to a rule fails the second one, also an intended one such as a better message or a
  wider scope. So put `lessons-not-weakened` in a [ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
  of its own and add the team that owns the rules to its bypass list, "For pull requests only". That team can then merge
  an intended change while `lessons` still has to pass.
- Give `.lessons/`, `.github/` (the workflow and `CODEOWNERS`) and `package.json` code owners, and require their review.
  A pull request runs its own copy of the workflow and of `npx lesson-lint`, so it can otherwise switch the check off.
- The comparison is with the tip of the branch. GitHub checks out the pull request merged into it; locally, merge the
  target branch first, or a rule added there since is reported as missing.
- A rule counts as still checking something while it matches one file, so moving only some of the files is not reported.

To use another project's rule, rebuild it as a draft (the rule plus `tests:` from its test file, without
`metadata.added` and `metadata.source`), read its message and `files` against this project, then `try` and `add`
without `--source`. Stop when `try` says `no-files`. The [study](docs/2026-12-20-sharing-rules.md) has the recipe and
what it misses.

## Next to ESLint and Prettier

lesson-lint replaces neither. Prettier formats code, ESLint catches general mistakes, and lesson-lint holds the
rules of one project, made from corrections you gave the agent.

- Prettier prints the whole file again: indentation, line width, quotes, commas. ast-grep matches syntax trees,
  where whitespace and line breaks don't exist, and its `fix` replaces a match with text without laying the code
  out again. Formatting stays with Prettier, Biome, oxfmt or dprint. For an agent, run the formatter in a
  PostToolUse hook, so the agent never spends a turn on style.
- ESLint rules can use types and scopes, and they come in plugins with autofixes. ast-grep rules see syntax only,
  so rules such as `no-floating-promises` or `react-hooks/exhaustive-deps` can't be written as lessons.
- `export` doesn't change that. An exported rule is the lesson's `metadata.selector` and a message: it reports
  the nodes the selector finds, with no types, scope analysis or fix. It brings the project's own rules into the
  editor and the lint step; ESLint stays the main linter.

lesson-lint is worth adding when an agent writes much of the code and the project has conventions no plugin
covers, such as "import `api/client`, not `axios`" or "no `fetch` in `components/**`":

- the agent repeats a mistake you already corrected in an earlier session;
- a custom ESLint rule or a `no-restricted-syntax` selector for each such convention costs more than it saves,
  while the skill drafts the rule from the correction and tests it on examples;
- the agent should hear about a violation right after the edit, while it is still on the task, not from CI;
- the agent must not loosen a rule: the rule files are guarded, while an `eslint-disable` comment is one line;
- the code already breaks the rule in many places: the baseline freezes them and only new violations are reported.

It is not worth it when agents write little of the code, or when every convention you have is already an ESLint rule.

## ESLint and oxlint

When the project already runs ESLint (a config at its root, eslint installed) and a draft's `metadata.selector`
passes the draft's examples, `try` also prints `eslint.entry`: one `no-restricted-syntax` entry for the project's own
config, scoped by the rule's `files` and carrying its message. The skill offers it instead of a lesson-lint rule.
lesson-lint does not edit the ESLint config, and its hooks, `stats` and `audit` do not track rules kept there.

The hooks use ast-grep, but the team's editor and lint step usually run ESLint or oxlint. `export` writes the same
lessons for them, so a lesson shows up in the IDE and in the project's own `eslint` / `oxlint` run:

```sh
npx lesson-lint export --format eslint          # or oxlint, or eslint,oxlint; the choice is saved
```

```js
// eslint.config.mjs (ESLint 10)
import lessons from './.lessons/eslint.config.mjs'
export default [...yourConfig, ...lessons]
```

```jsonc
// .oxlintrc.json
{ "extends": [".lessons/oxlint.json"] }
```

A rule is exported when its draft has `metadata.selector`: an [ESLint selector](https://eslint.org/docs/latest/extend/selectors)
for the same nodes as the ast-grep rule. The skill asks the agent to write one. Both engines take the same
generated plugin, `.lessons/plugin.mjs`, with one `lessons/<id>` rule per lesson that keeps the lesson's `files` / `ignores`.
The selector has to agree with the rule:

- `try`, `add` and `test` run the rule's examples through the project's ESLint. Each invalid example must give as many
  reports as ast-grep gives matches, because the ESLint baseline counts them.
- `export --check` compares ESLint, and oxlint when it is installed, with ast-grep on every file of the project.
  On a 576-file Nuxt repo with 4 rules and 288 frozen violations, both engines matched ast-grep on every file. The check took 9 s.

The baseline goes along with the rules:

- **ESLint:** it becomes `eslint-suppressions.json`, with a count per file, so ESLint alone does not catch a swap
  of an old violation for a new one; the hooks and `scan` do. Only the `lessons/*` entries are written; the other rules' entries stay.
  ESLint fails when a suppression no longer occurs, so the stop hook and `baseline --prune` rewrite the file whenever
  they shrink the baseline.
- **oxlint:** it has no bulk suppressions (1.97), so a file with frozen violations has that rule off in `.lessons/oxlint.json`.
  A new violation of that rule in that file is caught by the hooks and `lesson-lint scan`, but not by oxlint.

After `add`, the generated files are rewritten. Rules with no selector, and Html/Css rules, stay ast-grep only;
`export` lists them.

## Layout

```
.lessons/
  rules/<id>.yml          ast-grep rules; lesson-lint extras live under metadata (lesson, source, languages)
  rule-tests/<id>-test.yml
  baseline.json
  sgconfig.yml            points the ast-grep CLI at rules/ and rule-tests/ (not yet tested with the CLI)
  drafts/                 gitignored
  hook.log                gitignored; what `stats` and `audit` read, and the text of noticed corrections (first 300 chars)
  config.json             export formats
  plugin.mjs              generated: ESLint/oxlint plugin, one rule per lesson with a selector
  eslint.config.mjs       generated: entries to spread into eslint.config.*
  oxlint.json             generated: config to extend from .oxlintrc.json
eslint-suppressions.json  generated entries lessons/*: the baseline for ESLint
```

Each `hook.log` line names the agent that ran the hook (`agent`). A finding counts as fixed only after a clean edit of
the same file by the same agent in the same session. In `stats --json`, each rule has `agents`: its `caught`, `fixed`,
`open` and `atStop` counts per agent, which add up to the rule's totals. `audit --json` gives `caught` and `fixed` per
agent the same way. Lines written before the log named the agent count as `unknown`.

The rules are plain ast-grep YAML, and the exported plugin has no dependencies, so you can drop lesson-lint and keep either.

## Languages

TypeScript, TSX, JavaScript, HTML, CSS, and `.vue`: TS/JS rules run on each `<script>` block, with line
numbers mapped back to the file, and HTML rules run on the whole file. SCSS, Python and other languages are
not supported yet (the napi build ships only these five grammars).

## Limits

- It checks syntax only. "Don't call the API from components" works when it means "no `$fetch` in
  `components/**`". It does not work when it needs types or data flow.
- The draft is written by the agent. `try` and the examples catch a wrong or too-wide rule, but read the
  matches it shows before you add it.
- `candidates` is a heuristic: it scores each directive by code tokens, ban/require words and words about agent
  behaviour. On 127 directives from 8 real instruction files it reached precision 0.84 and recall 0.96, but it was
  tuned on the same set.
- By default `candidates` reads `CLAUDE.md`, `AGENTS.md` and similar files at the root and in directories,
  `.claude/rules`, project skills, and the local Markdown files these import (`@path`) or link to. `(from FILE)` in the
  output names the file that led there. A rule in a file that nothing points to needs an explicit path.
- The Stop hook tells the agent's commits from pulled ones by date: a commit older than the turn is skipped, and so are
  merge commits. `scan` in CI covers both.
- The UserPromptSubmit hint is a set of EN/RU patterns. It ignores questions, fenced code and pasted logs.
  On 30 prompts written after the patterns were tuned it missed 6 of 15 corrections and gave no hint on the
  other 15. It only mentions the skill; nothing is saved without the user.
- The hooks support Claude Code, Antigravity and Codex. The CLI, the rules and `scan` work anywhere.

## Lessons about commands and paths

lesson-lint checks code, not shell commands. In our set of 127 directives from 8 instruction files, 7 (5.5%)
restricted a command, a tool or edits to a path. For those, use a tool that already exists:

- **A flat ban:** [`permissions.deny`](https://code.claude.com/docs/en/permissions) in `.claude/settings.json`:
  `{ "permissions": { "deny": ["Bash(git push *)", "Bash(git reset --hard *)"] } }`
- **A warning or a pattern:** [hookify](https://claude.com/plugins/hookify), regex rules for commands and edits.
  A regex can also match a mention of the command, for example inside `grep`.
- **Destructive commands:** [destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard)
  has git and filesystem packs on by default. `system.processes` (`pkill`, `killall`) is opt-in.

Keep the line in CLAUDE.md: it tells the agent why. These rules catch forgetting, not bypassing: `git -C . push`
or a script gets past `Bash(git push *)`. For a real boundary, use a sandbox and backups.

## Development

Plain ESM JavaScript on Node 20+, with no build step. The runtime dependencies are `@ast-grep/napi` and `yaml`.

```sh
npm ci
npm test                                   # node --test: unit, e2e (temporary git repos), export
node bin/lesson-lint.mjs --help            # run the CLI from the checkout
node scripts/eval-candidates.mjs set.json  # precision/recall of `candidates` on a labelled set
node scripts/eval-corrections.mjs test/fixtures/corrections/heldout-2.json  # missed corrections / unwanted hints
node scripts/eval-corrections.mjs --detector old/corrections.mjs set.json   # the same set with another detector
node scripts/bench-patch-hook.mjs          # hook time for 1-, 2- and 20-file Codex patches
node scripts/study-sharing-rules.mjs       # the LL-30 study: one rule copied into four projects
```

CI runs the tests on Linux, Windows and macOS with Node 20 and 22. Contributor and agent notes are in
[AGENTS.md](AGENTS.md).

## Project backlog

The [backlog](docs/backlog.md) tracks known issues, reproduction cases and acceptance criteria.
[docs/live-runs.md](docs/live-runs.md) records live agent runs.

## License

MIT
