# lesson-lint backlog

The goal is to catch a repeated coding mistake in a later session, even when the agent has forgotten the
original correction. Keep the path from a live correction to a tested, project-owned rule short. Leave
judgement, process and data-flow instructions in prose.

The P0 cases below were reproduced locally with the CLI and simulated hook calls at `04eeb91`.
The [live Claude Code runs](live-runs.md) cover the wider workflow.
The [competitor review](competitor-research.md) covers upstream decisions and a proposed cross-session test for LL-07.

## P0 — Make saved rules trustworthy

- [x] **LL-01 — Detect new violations when the count stays the same.**
  Freeze `console.log('old')` in a committed file. Add `console.log('new')`, then replace only the old
  call with `logger.info('old')`. Both hooks go silent, `scan` exits 0 and `stats` counts the new call as fixed.
  [Baseline comparison](../src/scan.mjs) currently checks counts before comparing matches with HEAD.
  - Add a regression test in which `PostToolUse`, `Stop` and `scan` still report the new call after the
    old one disappears. Keep the finding open in `stats` until the new call is gone.
  - Check a one-edit replacement, a line shift, identical duplicate calls and a clean CI checkout.
    Preserve enough information about frozen matches to distinguish them after a commit. Document how
    existing count-only baselines migrate.

- [x] **LL-02 — Prevent `add --source` from deleting unrelated guidance.**
  Put `- Never use Date.now` above `- Never use any` in `AGENTS.md`. Adding a rule with
  `metadata.lesson: Never use any` removes the first bullet because the [word overlap](../src/draft.mjs)
  ignores short tokens.
  - Test that a unique exact match wins, including short identifiers. If the match is ambiguous or a
    supplied line is stale, leave the file unchanged and show the candidate lines.
  - Preserve unrelated sentences, nested instructions and line endings. Verify the rule and test files
    were saved successfully before removing the original guidance.

- [x] **LL-03 — Reject untested or ineffective drafts.**
  A TypeScript rule with one `invalid` example, no `valid` examples and `files: ['wrong-dir/**']`
  gets a `ready` verdict even when the only source file is `app.ts`.
  - Test each defect separately. Require at least one passing example of each kind in
    [rule tests](../src/rules.mjs). Reject missing examples in both `try` and `add`.
  - Report how many eligible files the [draft scan](../src/draft.mjs) checked after filtering by
    language, `files` and `ignores`. Distinguish zero eligible files from zero violations.
    A draft with no eligible files must not silently replace a text instruction.

- [x] **LL-04 — Fail CI when a saved rule cannot run.**
  Change a saved TypeScript rule to `kind: nonexistent_kind`. The [CLI](../bin/lesson-lint.mjs)
  reports a broken rule but exits 0 on `scan` when there are no other violations. `test` exits 1.
  - Cover `scan` and `scan --json` with a broken rule and a healthy rule. Both commands must exit
    nonzero, identify the broken rule and still report findings from the healthy rule.
  - Surface the failure in hooks without repeated stop attempts. Keep the broken rule's baseline intact.

- [x] **LL-09 — Account for every existing match before freezing it.**
  [`try`](../src/draft.mjs) scans the project but shows only the first matches, and `add --baseline`
  freezes all of them at once. A rule that also hits valid code gets saved with its false positives frozen.
  [eslint-pattern-rules](https://github.com/clirimajeti/eslint-pattern-rules/blob/HEAD/skills/eslint-pattern-rules/SKILL.md)
  requires an explanation for every hit on real code before the rule is kept. Each false positive becomes a `valid` test and a narrower rule.
  - List every match, or every file, in `try --json`, and have the skill mark each one as a violation
    or a false positive before `add --baseline`.
  - Refuse `--baseline` while a match is marked as a false positive. Test a rule that matches one real
    violation and one valid call in the same project.

- [x] **LL-12 — Protect rules and the baseline from shell commands.**
  The `PreToolUse` guard is registered only for `Edit|Write|MultiEdit` ([init](../src/init.mjs)).
  `sed -i` on `.lessons/rules/*.yml` or a rewritten `baseline.json` through Bash is not refused, and
  the Stop hook scans source files, not `.lessons/`. The [README](../README.md) says an agent can't
  loosen a rule to get past it.
  - Snapshot the protected files before each Bash call and report or restore changes after it, as
    [codemyrules](https://github.com/clirimajeti/codemyrules) does for shell edits. At Stop, compare
    them with HEAD and block on unexplained changes.
  - Check whether the agent can run `add --update` or `add --baseline` itself to weaken a rule or
    freeze its own new violation. If so, require the user's approval for those commands in hooks.
  - Test a `sed` edit, a `git checkout` of an older rule, a deleted rule file and an agent-run
    `--baseline`. Keep the README claim only for what the tests cover.

- [x] **LL-16 — Check files the agent committed before it stopped.**
  Add `console.log('x')` through Bash and commit it in the same turn. The Stop hook stays silent because the
  working tree is clean, while `scan` reports the call and exits 1. Without `scan` in CI nobody notices.
  - Record the commit a turn starts from, and at Stop also lint the files in commits made since then.
  - Test a commit before Stop, an amended commit, the first commit of a repository, a violation left unfixed
    until the next turn, and a fast-forward to someone else's older commit, which must not be reported.

## P1 — Capture lessons and measure the result

- [x] **LL-05 — Discover lessons in project skills.** Extend [candidate discovery](../src/candidates.mjs)
  to include `.claude/skills/**/SKILL.md` and `.agents/skills/**/SKILL.md` by default. Today these files
  require explicit paths. Test both trees, skip lesson-lint's own skill and fenced examples, and preserve
  file and line references. Verify that process instructions stay in prose.
- [x] **LL-06 — Recognize more live corrections in Russian and English.** The [prompt hook](../src/hooks.mjs)
  misses “Используй logger.info вместо console.log”, “У нас console.log запрещён” and “no console.log”.
  Add positive and negative fixtures, including questions and pasted code. Measure missed corrections
  and unwanted prompts on held-out examples. A hint should offer the skill without silently saving a rule.
- [x] **LL-17 — Discover lessons outside the root instruction file.** With one ban in each of `CLAUDE.md`, a file it
  imports with `@docs/imported.md`, a file it links to, `.claude/rules/code.md` and `packages/ui/CLAUDE.md`,
  `candidates` finds only the first. LL-05 covered skills, not linked indexes or nested files.
  - Read all five by default, and show which file led to a linked one. Follow only local links inside the project,
    read each file once, stop at cycles, and skip links in code and in `node_modules`. Keep line references.
- [ ] **LL-07 — Compare repeat mistakes across sessions.** *Declined on 2026-12-14; kept for reference.* Run the same tasks with prose alone,
  lesson-lint and [codemyrules](https://github.com/clirimajeti/codemyrules). Include a live correction,
  a buried skill instruction, a legacy violation and a lesson that should stay text. Start a fresh
  session for each follow-up task. Publish fixtures, versions, prompts, run counts and results.
  - Measure conversion success, false positives, violations left in the final diff, unintended doc edits
    and hook latency. Check final diffs independently of `stats`.
  - Compare the single ast-grep YAML workflow with [ESLint rules and RuleTester](https://github.com/clirimajeti/eslint-pattern-rules)
    and [native lint or ast-grep rules](https://github.com/clirimajeti/backend-pattern-rules).
    Revisit README claims about rule protection and shell edits, which both tools address.
    [agent-rules-bench](https://github.com/clirimajeti/agent-rules-bench) provides a reference design.
  - Test whether a skill pointer in a diagnostic fixes more than the flagged line. Build a task around
    an API migration with a project skill covering it and rules for only a few of the changed APIs, as in the
    [Effect v4 example](https://dev.to/romanonthego/the-best-agent-prompt-is-a-lint-error-3kim).
    Compare the same rules with and without `Load skill: <name>` in the message. Record whether the
    agent loads the skill after the diagnostic, and count stale-API mistakes that no rule covers in the
    final diff. Fixing the flagged line alone does not count as evidence.
- [x] **LL-10 — Prefer the project's existing linter when it can express the lesson.**
  “Never use localStorage directly” is one `no-restricted-globals` entry in an ESLint config, and
  “don't import db from UI” is one `no-restricted-imports` entry. A parallel ast-grep rule duplicates
  what the team's CI already runs and misses ESLint's path resolution. When the project runs ESLint
  and a built-in `no-restricted-*` rule or an installed plugin covers the lesson, have the skill propose
  that config entry, scoped by `files` and with a `message`. Verify it with the project's own ESLint
  run. Keep ast-grep for lessons the linter cannot express and for projects without one. Decide how
  hooks, `stats` and the `Lint-enforced lessons` section track a rule that lives in the ESLint config.
- [x] **LL-11 — Make the rule message stand on its own before removing the prose.**
  After `add --source` removes the bullet, the diagnostic is all a later session sees. Today any
  `message` is accepted. Require the message to say what is wrong, what to write instead and where the
  lesson came from (the doc line, an ADR or the correction). Consider `replacement`, `reference` and
  `skill` fields in `metadata`, as in the [Effect v4 example](https://dev.to/romanonthego/the-best-agent-prompt-is-a-lint-error-3kim).
  If the message does not carry the bullet's meaning, offer a one-line pointer instead of deleting it.
  When the rule's `files` cover one folder, put the pointer in that folder's `CLAUDE.md` or `AGENTS.md`
  rather than the root doc, so it loads only when an agent works there.
  Test that a draft with a bare message such as “Forbidden” keeps the source bullet.
- [x] **LL-13 — Notice a correction that repeats across sessions.** “If the agent makes the same
  mistake twice, write a rule” is the [Effect v4 author's](https://dev.to/romanonthego/the-best-agent-prompt-is-a-lint-error-3kim)
  trigger. LL-06 looks at one prompt at a time. When a correction resembles one from an earlier session
  and no saved rule covers it, offer the skill with both quotes as evidence. Record corrections locally
  and gitignored, like `hook.log`. Test the same correction in two wordings and two languages, and an
  unrelated prompt that shares an identifier.
- [x] **LL-14 — Draft lessons from review comments and fixed bugs.** [Factory](https://factory.com/news/using-linters-to-direct-agents)
  turns mistakes found in review, tests and incidents into lint checks. Let the skill take a review
  comment, a failing test or a bug-fix commit as the source. Use the fix's diff to derive `invalid` and
  `valid` examples. Keep the source link in `metadata`. Measure how many drafts pass LL-03 and LL-09
  without manual edits.
  - Done: `examples <commit>` gives the removed and added lines of a fix and the commit to cite; the skill uses it.
    Closed on 2026-12-14 without the measurement: it needs a set of real fix commits and review comments.
- [x] **LL-15 — Audit saved rules and keep their reasons.** `stats` shows catches per rule but does not
  say which rules to revisit. Report rules that have not fired for a configurable period, rules whose
  catches are often worked around or reported as wrong, and frozen counts that stopped falling.
  Store `metadata.reason` and the date the rule was added, so a later maintainer can tell whether it
  still applies, as suggested in the [codemyrules launch discussion](https://dev.to/clirimajeti/your-claudemd-is-full-of-lint-rules-in-disguise-6hb#comments).
  Removing or relaxing a rule stays a user decision.

## P2 — Extend coverage based on observed gaps

- [ ] **LL-08 — Evaluate additional languages and agent integrations.** *Declined on 2026-12-14; kept for reference. The agent half was
  reopened on 2026-12-17 as LL-18; languages stay declined.* Prioritize missed use cases
  from LL-07. For each proposed language, demonstrate draft tests, scanning and diagnostics on a real
  project. For each new agent, demonstrate feedback after an edit and a final check after a shell edit.
  Document dependencies and installation steps.

- [x] **LL-18 — Support agents other than Claude Code without a hand-written bridge.**
  A game project (steppe-fox, lesson-lint 0.1.0) runs Antigravity next to Claude Code. `init` set up only `.claude/`, so
  the project's agent wrote a 230-line `lesson-lint-bridge.mjs`, `.agents/hooks.json`, a copy of the skill in
  `.agents/skills/` and its own tests for all of it. What the bridge had to work around:
  - **Input.** Hooks accept only Claude Code's JSON. The bridge maps `toolCall.name` (`edit_file`, `write_file`,
    `run_command`) to `Edit`, `Write` and `Bash`, `args.Path` and `args.CommandLine` to `file_path` and `command`,
    `conversationId` to `session_id` and `lastUserInput` to `prompt`.
  - **Output.** `block` becomes `overwriteResult` after a tool and `decision: continue` at stop; a prompt hint becomes
    `injectSteps`. The bridge has no place for `systemMessage`, so a rule that cannot run (LL-04) is never reported there.
  - **Project root.** It sets `CLAUDE_PROJECT_DIR` itself, because Antigravity runs hooks from `.agents/`.
  - **Internals.** It imports `src/hooks.mjs`, `src/stats.mjs` and `src/guard.mjs` from `node_modules` and repeats the
    logging and `recordTrusted` steps of `bin/lesson-lint.mjs`. Any refactoring here can break it. Every error
    turns into `allow`, so a broken bridge looks like a clean check.

  Acceptance criteria:
  - `init --agent antigravity` writes the hooks and the skill where that agent reads them and keeps the other hooks in the
    file. The same `hook` command serves it, with input and output translated by an adapter in lesson-lint. Claude Code
    stays the default and its output does not change.
  - steppe-fox works with `lesson-lint-bridge.mjs` deleted, and its bridge tests pass against the new command.
  - Tests use payloads recorded from a real Antigravity session: an edit, a shell edit, a guarded file, a correction,
    a stop with a violation and a second stop. A failing adapter says so on stderr.
  - An adapter lists what its agent cannot do. codemyrules' [Codex adapter](https://github.com/clirimajeti/codemyrules/pull/21)
    leaves out the approval guard because that hook cannot ask, and here `add --baseline` needs an approval.
  - README names the supported agents, and the hook list in AGENTS.md ("exists twice") covers the new file.
  - Antigravity and Codex, each with a live run in `docs/live-runs.md`. The other agents are LL-19 to LL-23.

  *Done 2026-12-17 in [src/agents.mjs](../src/agents.mjs). steppe-fox was checked in a scratch copy; the project itself
  still has its bridge. Two of its assertions change: the approval is `force_ask`, because `ask` gives way to
  "always allow" rules, and the hook command has more than one argument.*

### More agents

LL-19 to LL-23 share these acceptance criteria. The starting points come from a search on 2026-12-17, not from reading
the pages in full, so read the current documentation first.

- Record payloads from a real session before writing the adapter: an edit, a shell edit, a guarded file, a correction,
  a stop with a violation and a second stop. Tests use them.
- `init --agent <name>` and `hook <event> --agent <name>` work as for Antigravity and Codex, other hooks in the file stay,
  and what the agent cannot do is listed in `src/agents.mjs` and README.
- Check that the approval before `add --baseline` holds when the user has an "always allow" rule (LL-18 found that it did
  not in Antigravity), and that a failing adapter is visible.
- A live run in `docs/live-runs.md`.

- [ ] **LL-19 — Cursor.** Project hooks are in `.cursor/hooks.json` ([docs](https://cursor.com/docs/hooks)). Cursor can also
  load Claude Code hooks ([third-party hooks](https://cursor.com/docs/reference/third-party-hooks)): first check whether the
  hooks `init` already writes work there, and that a project with both files does not run each check twice. A forum report says the
  `stop` hook's `followup_message` is [lost on Windows](https://forum.cursor.com/t/stop-hook-followup-message-not-captured-on-windows-execution-log-shows-despite-valid-json-on-stdout/155078).
- [ ] **LL-20 — Gemini CLI.** Hooks are in `settings.json`: `BeforeTool`, `AfterTool`, `AfterAgent`
  ([reference](https://geminicli.com/docs/hooks/reference/)). Find out whether a hook can ask for approval; if not, refuse as
  for Codex.
- [ ] **LL-21 — GitHub Copilot CLI.** Hooks are in `.github/hooks/*.json`: `preToolUse` takes allow, deny or ask, and
  `agentStop` can continue the agent ([reference](https://docs.github.com/en/copilot/reference/hooks-reference)). The cloud
  agent runs only some of the events; say which checks are missing there.
- [ ] **LL-22 — opencode.** It has no hook commands, only JavaScript plugins in `.opencode/plugins/`
  ([docs](https://opencode.ai/docs/plugins/)). `init` would write a small plugin that runs `lesson-lint hook`, with
  `tool.execute.before` and `tool.execute.after`. Find out whether a plugin can continue the agent after `session.idle`;
  without that there is no final check.
- [ ] **LL-23 — pi.** Extensions are TypeScript files in `.pi/extensions/` ([docs](https://pi.dev/docs/latest/extensions)):
  `tool_call` can block and `tool_result` can change the result. `agent_end` is not the final stop, and event names
  differ between versions, so pin the supported version. Could share the generated wrapper with LL-22.

### Team standards in CI

- [x] **LL-24 — Report rules weakened in the same pull request.** Hooks stop an agent from
  loosening a rule, but a person, or an agent without the hooks, can do it in the pull request that breaks the rule, and
  CI stays green. Reproduced with one `severity: error` rule that bans importing `pg` in `src/http/**` and one file that
  does it. `scan` exits 1; after any one of these changes it exits 0:
  - the rule's severity becomes `warning` (the match is still printed) or `off`;
  - the rule file is deleted;
  - `src/http` is renamed, so the rule's `files` match nothing;
  - the match is added to `baseline.json`.

  Proposal: `scan --against <ref>` (for example `origin/main`) compares the rules and the baseline with that ref. The
  rules on the target branch are the list of required ones, so no separate list is needed. The idea comes from the
  [team standards research](2026-12-16-agent-team-standards-enforcement.md), which proposes such a list.

  Acceptance criteria:
  - It reports each error-level rule of the ref that is now missing, broken, lowered or `off`, whose text changed, or that
    matches no file although it did at the ref, and each baseline entry that grew. Each case above has a test.
  - A new rule with its own frozen matches, a baseline that shrank and an unchanged project pass. `scan` without
    `--against` behaves as before.
  - A ref that cannot be read (a shallow CI clone) is an error that says how to fetch it, not a pass.
  - An intended rule change can be merged: decide how, for example a separate CI check that a code owner may override.
  - `--json` lists the findings. The help text, README and the skill cover the flag.
  - README gets a short section for teams: make the check required, and give `.lessons/` and the CI workflow file code
    owners, since a pull request can otherwise switch the check off.

  Out of scope: imports through an intermediate module (dependency-cruiser covers the import graph) and managing
  exceptions across repositories.

  *Done 2026-12-17 in [src/against.mjs](../src/against.mjs). An intended change goes through a separate required check in a
  ruleset of its own, which the rule owners may bypass (README, Teams). That setup comes from GitHub's documentation and was
  not tried on a real repository.*
