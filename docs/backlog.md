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

## P1 — Capture lessons and measure the result

- [x] **LL-05 — Discover lessons in project skills.** Extend [candidate discovery](../src/candidates.mjs)
  to include `.claude/skills/**/SKILL.md` and `.agents/skills/**/SKILL.md` by default. Today these files
  require explicit paths. Test both trees, skip lesson-lint's own skill and fenced examples, and preserve
  file and line references. Verify that process instructions stay in prose.
- [x] **LL-06 — Recognize more live corrections in Russian and English.** The [prompt hook](../src/hooks.mjs)
  misses “Используй logger.info вместо console.log”, “У нас console.log запрещён” and “no console.log”.
  Add positive and negative fixtures, including questions and pasted code. Measure missed corrections
  and unwanted prompts on held-out examples. A hint should offer the skill without silently saving a rule.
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

- [ ] **LL-08 — Evaluate additional languages and agent integrations.** *Declined on 2026-12-14; kept for reference.* Prioritize missed use cases
  from LL-07. For each proposed language, demonstrate draft tests, scanning and diagnostics on a real
  project. For each new agent, demonstrate feedback after an edit and a final check after a shell edit.
  Document dependencies and installation steps.
