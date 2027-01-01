# How lesson-lint works

The details behind the [README](../README.md): the hooks, the baseline, the differences between agents, and the files in `.lessons/`.

## Saving a rule

The skill has the agent:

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
[docs/live-runs.md](live-runs.md). The hooks only report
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

## Agents

Claude Code is the default. [The README](../README.md#other-agents) has the `init` command and the files for each agent.

`init` keeps the other hooks in the file. If the file already runs lesson-lint through a script of your own, `init`
names that command so you can remove it. The checks are the ones in the [hook table](#what-happens-after-every-edit); these parts differ:

- **Antigravity:** the approval before `add --baseline` and `add --update` is always asked, even when an "always allow"
  rule matches the command. There is no message that only the user sees, so for a rule that cannot run the agent is
  continued once per session and asked to tell you. When another hook refuses a call or continues the agent first, Antigravity
  skips the hooks after it. If that happens at stop, our check waits for the next turn's stop, which still sees
  uncommitted changes.
- **Codex:** hooks cannot ask for approval, so `add --baseline` and `add --update` are refused, and the agent asks you to
  run the command in your own terminal.

Tested with Antigravity CLI 1.5.32 and codex-cli 0.178.0 on Windows; the runs are in [docs/live-runs.md](live-runs.md).
An adapter that cannot read its input exits with an error on stderr and does not block the agent.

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
agent the same way. Lines written before the log named the agent count as `unknown`. `stats --json` also gives the
logged period (`since`, `until`), `sessions` and `agents` (sessions per agent), hook time per hook (`hookMsBy`, since a
stop check takes longer than an edit check) and the newest noticed corrections with their text (`noticed`).
