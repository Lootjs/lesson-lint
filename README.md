# lesson-lint

[![npm](https://img.shields.io/npm/v/lesson-lint)](https://www.npmjs.com/package/lesson-lint)

When you correct a coding agent ("don't import from the UI kit root", "no `console.log`"), the correction goes
into CLAUDE.md or AGENTS.md as text, and a few sessions later the agent does it again. lesson-lint turns a
correction that is really about code shape into an [ast-grep](https://ast-grep.github.io) rule with tests. It
checks the rule on your repo, freezes the existing violations, and lints every file the agent edits from then on.

It is a CLI, a skill (`lesson-to-rule`) and four hooks, for Claude Code, Antigravity and Codex. ast-grep runs in process through
`@ast-grep/napi`: you don't need the ast-grep CLI, jq or Python. The package is
[lesson-lint on npm](https://www.npmjs.com/package/lesson-lint) and needs Node 20 or later.

![lesson-lint workflow: a forgotten CLAUDE.md rule turned into an ast-grep rule, legacy matches frozen in baseline.json, and a new edit blocked in 112 ms then fixed automatically](docs/demo.gif)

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
2. write a draft: an ast-grep rule plus `valid` / `invalid` examples;
3. run `lesson-lint try`, which checks the examples and lists the rule's matches in the project, so a too-wide rule
   shows up before it is saved;
4. run `lesson-lint add`, which saves the rule, freezes the existing matches and can remove the text rule it replaces.

[Saving a rule](docs/how-it-works.md#saving-a-rule) has the checks behind each step.

## What happens after every edit

- **After an edit,** the hook lints the file, and a new violation goes back to the agent with the rule's message.
- **When the agent stops,** the files it changed are linted again, which catches edits made through Bash.
- **The rules are guarded.** The agent can't edit them or the baseline directly, and a shell command that changes them
  is undone. It is a guard against shortcuts, not a security boundary.
- **When you correct the agent's code,** a one-line hint reminds it that the skill exists.

Most lessons describe code the repo already has, so `add --baseline` freezes the existing matches and only new code is
held to the rule. The baseline only shrinks.

On a 576-file Nuxt repo the hooks took 70–210 ms per edit and 170–440 ms at stop. [How it works](docs/how-it-works.md)
covers each hook, the baseline, the limits of the guard and the files in `.lessons/`.

## Commands

```
init [--agent claude,antigravity,codex] [--force] [--no-hooks] [--plugin] [--export eslint,oxlint]
recipe [name] [--force] [--json]
                                list the ready-made rules, or copy one to .lessons/drafts/ and say what to fill in
try <draft.yml>                 check a draft: schema, its examples, every match in the project and its review mark (JSON)
add <draft.yml> [--baseline] [--source FILE[:LINE]] [--update]
test [id...]                    run the rules' own examples
scan [files...] [--changed] [--all] [--against REF] [--json]
                                exits 1 on error-level violations over the baseline, or on a rule that cannot run;
                                --against: also when a rule or the baseline is weaker than at REF (see docs/ci-and-teams.md)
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

The checks are the same, apart from a few [differences between agents](docs/how-it-works.md#agents).

## CI, ESLint and recipes

Edits from people and other agents skip the hooks, so run the same rules in CI:

```yaml
- run: npx lesson-lint scan                 # the whole project; fails on violations over the baseline
```

- [CI and teams](docs/ci-and-teams.md): pre-commit, and a check that a pull request does not weaken the rules.
- [ESLint, oxlint and Prettier](docs/eslint.md): when lesson-lint is worth adding next to them, and how to export rules to
  your editor and lint step.
- [Recipe: invented API responses in MSW tests](docs/recipes/msw-inline-response.md): a ready-made rule,
  `npx lesson-lint recipe msw-inline-response`.
- [Recipe: a raw `<button>` instead of your `Button`](docs/recipes/no-raw-button.md): for React, and
  [for Vue](docs/recipes/no-raw-button-vue.md).
- [Recipe: a skipped test](docs/recipes/no-skipped-test.md): `it.skip` instead of a fix.
- [Recipe: lessons about commands and paths](docs/recipes/commands-and-paths.md): what to use for "never `git push`".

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
