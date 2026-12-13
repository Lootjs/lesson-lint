# lesson-lint

When you correct a coding agent ("don't import from the UI kit root", "no `console.log`"), the correction goes
into CLAUDE.md or AGENTS.md as text, and a few sessions later the agent does it again. lesson-lint turns a
correction that is really about code shape into an [ast-grep](https://ast-grep.github.io) rule with tests. It
checks the rule on your repo, freezes the existing violations, and lints every file the agent edits from then on.

It is a CLI, a Claude Code skill (`lesson-to-rule`) and four Claude Code hooks. ast-grep runs in process through
`@ast-grep/napi`: you don't need the ast-grep CLI, jq or Python.

## Quick start

```sh
npm i -D lesson-lint
npx lesson-lint init          # .lessons/, the skill, hooks in .claude/settings.json
npx lesson-lint candidates    # which lines of CLAUDE.md / AGENTS.md look checkable by syntax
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
   in the project, so a too-wide rule shows up before it is saved;
4. run `lesson-lint add`. This saves the rule and its tests, freezes existing matches with `--baseline`, and
   with `--source CLAUDE.md` removes the text rule it replaces and adds a pointer line under
   `## Lint-enforced lessons`.

## What happens after every edit

| hook | does |
|---|---|
| PostToolUse (Edit/Write) | lints the edited file; new violations go back to the agent as `decision: block` with the rule's message |
| Stop | lints files changed in the working tree, which catches edits made through Bash (`sed -i`, scripts); it runs once per stop |
| PreToolUse | refuses agent edits of `.lessons/rules/`, `.lessons/rule-tests/` and `baseline.json`. Rules change through a draft and `add --update`, so an agent can't loosen a rule to get past it |
| UserPromptSubmit | when a prompt looks like a code correction (EN/RU), it adds a one-line hint that the skill exists |

Hook time on a 576-file Nuxt repo was 70–210 ms per edit and 170–440 ms at stop. Six live agent runs on that
repo, including a correction turned into a rule by the agent and a violation it fixed after the hook's report, are in
[docs/live-runs.md](docs/live-runs.md). The hooks only report
violations above the baseline: a file that already had 3 frozen matches is flagged when it gets a 4th, and
the report names the new match. Matches also present in the committed file are listed as frozen.

## The baseline

Most lessons describe code that already exists in the repo: "legacy, don't add new ones". On four real
repos, the first draft rules matched 34 to 209 places each. Rewriting all of that before a rule can be
enforced isn't realistic, so `add --baseline` writes per-file counts to `.lessons/baseline.json` (the shape
ESLint uses for bulk suppressions). New code is held to the rule. Counts only go down. The stop hook lowers them for
files changed in the session, so an old violation the agent fixed can't come back unnoticed, and
`lesson-lint baseline --prune` does the same for the whole project.

## Commands

```
init [--force] [--no-hooks]     set up .lessons/, the skill and the hooks
try <draft.yml>                 check a draft: schema, its examples, matches in the project (JSON)
add <draft.yml> [--baseline] [--source FILE[:LINE]] [--update]
test [id...]                    run the rules' own examples
scan [files...] [--changed] [--all] [--json]   exits 1 on error-level violations over the baseline
baseline --prune
list [--json]
stats [--json]                  per rule: how often the hooks caught it, and how often the agent then fixed it
candidates [files...] [--all] [--json]
hook <post-tool-use|pre-tool-use|stop|user-prompt-submit>
```

## Outside Claude Code

Edits from other agents, or from people, skip the hooks, so run the same rules in CI or pre-commit:

```yaml
# CI: the whole project, 1.3 s on 576 files; only violations over the baseline fail
- run: npx lesson-lint scan
```

```sh
# pre-commit: files changed in the working tree
npx lesson-lint scan --changed
```

## Layout

```
.lessons/
  rules/<id>.yml          ast-grep rules; lesson-lint extras live under metadata (lesson, source, languages)
  rule-tests/<id>-test.yml
  baseline.json
  sgconfig.yml            points the ast-grep CLI at rules/ and rule-tests/ (not yet tested with the CLI)
  drafts/                 gitignored
  hook.log                gitignored; what `stats` reads
```

The rules are plain ast-grep YAML, so you can drop lesson-lint and keep them.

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
- Claude Code only for the hooks. The CLI, the rules and `scan` work anywhere.

## Project backlog

The [backlog](docs/backlog.md) tracks known issues, reproduction cases and acceptance criteria.

## Related tools

- [codemyrules](https://www.npmjs.com/package/codemyrules) compiles CLAUDE.md rules into ESLint/ast-grep rules,
  with verification, a baseline and hooks. It is the closest tool. lesson-lint differs in starting from a
  live correction, running in process (napi), locking its rules against agent edits, sweeping Bash edits at
  stop, and handling `.vue` scripts.
- [ast-grep](https://ast-grep.github.io) itself, and its MCP server, for writing rules by hand.
- Factory's "lint against agent slop" approach and similar ESLint plugin sets: fixed rule sets rather than rules
  learned from your corrections.

## License

MIT
