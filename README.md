# lesson-lint

[![npm](https://img.shields.io/npm/v/lesson-lint)](https://www.npmjs.com/package/lesson-lint)

When you correct a coding agent ("don't import from the UI kit root", "no `console.log`"), the correction goes
into CLAUDE.md or AGENTS.md as text, and a few sessions later the agent does it again. lesson-lint turns a
correction that is really about code shape into an [ast-grep](https://ast-grep.github.io) rule with tests. It
checks the rule on your repo, freezes the existing violations, and lints every file the agent edits from then on.

It is a CLI, a Claude Code skill (`lesson-to-rule`) and four Claude Code hooks. ast-grep runs in process through
`@ast-grep/napi`: you don't need the ast-grep CLI, jq or Python. The package is
[lesson-lint on npm](https://www.npmjs.com/package/lesson-lint) and needs Node 20 or later.

## Quick start

```sh
npm i -D lesson-lint
npx lesson-lint init          # .lessons/, the skill, hooks in .claude/settings.json
npx lesson-lint candidates    # which lines of CLAUDE.md / AGENTS.md / skills look checkable by syntax
```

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
| Stop | lints files changed in the working tree, which catches edits made through Bash (`sed -i`, scripts); it runs once per stop. First it blocks once if a guarded file (below) changed outside lesson-lint commands. A rule that cannot run is reported to you once per session, without a block, and its baseline is kept |
| PreToolUse | refuses agent edits of `.lessons/rules/`, `.lessons/rule-tests/`, `baseline.json` and the ESLint/oxlint files generated from them. Rules change through a draft and `add --update`. Before a Bash call it snapshots those files, and it asks the user before `lesson-lint add --update` or `add --baseline` |
| PostToolUse (Bash) | restores a guarded file that the command changed, unless the new content is in HEAD or was written by a lesson-lint command, and tells the agent |
| UserPromptSubmit | when a prompt looks like a code correction (EN/RU), it adds a one-line hint that the skill exists. When the correction shares a code token (`console.log`, `axios`) with one from an earlier session and no saved rule mentions that token, the hint quotes both and asks the agent to offer the skill |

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
init [--force] [--no-hooks] [--plugin] [--export eslint,oxlint]
try <draft.yml>                 check a draft: schema, its examples, every match in the project and its review mark (JSON)
add <draft.yml> [--baseline] [--source FILE[:LINE]] [--update]
test [id...]                    run the rules' own examples
scan [files...] [--changed] [--all] [--json]   exits 1 on error-level violations over the baseline, or on a rule that cannot run
export [--format eslint,oxlint] [--check]
baseline --prune                drop fixed matches from the baseline; convert old counts to fingerprints
list [--json]
stats [--json]                  per rule: how often the hooks caught it, and how often the agent then fixed it
examples <commit> [--json]      removed lines of a fix as invalid examples, added lines as valid, and the commit to cite
audit [--days N] [--json]       quiet, worked-around and stuck rules, and rules with no reason; changes nothing
candidates [files...] [--all] [--json]
hook <post-tool-use|pre-tool-use|stop|user-prompt-submit>
```

## Outside Claude Code

Edits from other agents, or from people, skip the hooks, so run the same rules in CI or pre-commit:

```yaml
# CI: the whole project, 1.3 s on 576 files; violations over the baseline and rules that cannot run fail
- run: npx lesson-lint scan
```

```sh
# pre-commit: files changed in the working tree
npx lesson-lint scan --changed
```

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
- The UserPromptSubmit hint is a set of EN/RU patterns. It ignores questions, fenced code and pasted logs.
  On 30 prompts written after the patterns were tuned it missed 6 of 15 corrections and gave no hint on the
  other 15. It only mentions the skill; nothing is saved without the user.
- Claude Code only for the hooks. The CLI, the rules and `scan` work anywhere.

## Development

Plain ESM JavaScript on Node 20+, with no build step. The runtime dependencies are `@ast-grep/napi` and `yaml`.

```sh
npm ci
npm test                                   # node --test: unit, e2e (temporary git repos), export
node bin/lesson-lint.mjs --help            # run the CLI from the checkout
node scripts/eval-candidates.mjs set.json  # precision/recall of `candidates` on a labelled set
node scripts/eval-corrections.mjs test/fixtures/corrections/heldout-2.json  # missed corrections / unwanted hints
```

CI runs the tests on Linux, Windows and macOS with Node 20 and 22. Contributor and agent notes are in
[AGENTS.md](AGENTS.md).

## Project backlog

The [backlog](docs/backlog.md) tracks known issues, reproduction cases and acceptance criteria.
[docs/live-runs.md](docs/live-runs.md) records live agent runs, and
[docs/competitor-research.md](docs/competitor-research.md) compares lesson-lint with similar tools.

## Related tools

- [codemyrules](https://www.npmjs.com/package/codemyrules) compiles CLAUDE.md rules into ESLint/ast-grep rules,
  with verification, a baseline and hooks. It is the closest tool. lesson-lint differs in starting from a
  live correction, running in process (napi), locking its rules against agent edits, sweeping Bash edits at
  stop, handling `.vue` scripts, and checking each exported ESLint/oxlint rule against its ast-grep rule.
- [ast-grep](https://ast-grep.github.io) itself, and its MCP server, for writing rules by hand.
- Factory's "lint against agent slop" approach and similar ESLint plugin sets: fixed rule sets rather than rules
  learned from your corrections.

## License

MIT
