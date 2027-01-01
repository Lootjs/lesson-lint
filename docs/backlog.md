# lesson-lint backlog

The goal is to catch a repeated coding mistake in a later session, even when the agent has forgotten the
original correction. Keep the path from a live correction to a tested, project-owned rule short. Leave
judgement, process and data-flow instructions in prose.

The [live Claude Code runs](live-runs.md) cover the wider workflow.
The [competitor review](competitor-research.md) covers upstream decisions and a proposed cross-session test for LL-07.

## Implementation order

`[ ]` means open, `[x]` done and `[-]` declined. Each item inherits its section's priority unless
marked individually. The initial Cursor compatibility check informs P1 design decisions. Full agent
integrations remain P2.

The [hook contract](#hook-architecture-and-follow-up-work) is stable: LL-25 (input and result), LL-26
(registry), LL-27 (one load per patch), LL-28 (per-agent reports), LL-29 (detector module) and LL-30
(sharing study) are done. No real Cursor session was available, so LL-19 did not inform them; the three
supported agents are covered by recorded payloads.

1. **[LL-31](#correction-detection) failed on the fresh set** (recall 0.19 for both detectors). Keyword patterns
   do not generalize; choose another approach before tuning again, and keep a new unseen set for it.
2. **Try one integration before the rest** when a real session is available. Check Cursor's Claude
   compatibility (LL-19) first; implement Cursor if it needs its own adapter, otherwise try Gemini CLI
   (LL-20). Verify installation, approval and final feedback in a real run before generalizing to the
   remaining integrations. Keep the shared [acceptance checks](#more-agents).
3. **LL-32** only when a team copies rules between projects often.

### Evidence still missing from completed items

| Item | What would close the evidence gap |
|---|---|
| LL-14 | With real fixes and review comments, report how many first drafts passed LL-03 and LL-09 without edits, including the sample size. |
| LL-18 | The bridge was removed only in a scratch copy. If steppe-fox migrates, rerun its harness tests there and record any differences. |
| LL-24 | In a GitHub test repository, verify that rule owners can bypass only the weakening check and that the ordinary scan still blocks violations. |

## P0 — Make saved rules trustworthy

These cases were reproduced locally with the CLI and simulated hook calls at `04eeb91`.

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
- [-] **LL-07 — Compare repeat mistakes across sessions.** *Declined on 2026-12-14; kept for reference.* Run the same tasks with prose alone,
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

- [-] **LL-08 — Evaluate additional languages and agent integrations.** *Declined on 2026-12-14; kept for reference. The agent half was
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

See the [implementation order](#implementation-order) and [shared adapter contract](#hook-architecture-and-follow-up-work).

LL-19 to LL-23 share these acceptance criteria. The starting points come from a search on 2026-12-17, not from reading
the pages in full, so read the current documentation first.

- Record payloads from a real session before writing the adapter: an edit, a shell edit, a guarded file, a correction,
  a stop with a violation and a second stop. Tests use them.
- `init --agent <name>` and `hook <event> --agent <name>` work as for Antigravity and Codex, other hooks in the file stay,
  and what the agent cannot do is listed in `src/agents.mjs` and README.
- Check that the approval before `add --baseline` holds when the user has an "always allow" rule (LL-18 found that it did
  not in Antigravity), and that a failing adapter is visible.
- A live run in `docs/live-runs.md`.

- [ ] **LL-19 — Cursor.** Check [third-party hooks](https://cursor.com/docs/reference/third-party-hooks)
  and [native hooks](https://cursor.com/docs/hooks). In a scratch repo try the `.claude/settings.json`
  from `init` alone, `.cursor/hooks.json` alone and both together. Record the version, payloads and
  invocation counts. Verify one check per event and whether the agent receives the stop feedback on
  [Windows](https://forum.cursor.com/t/stop-hook-followup-message-not-captured-on-windows-execution-log-shows-despite-valid-json-on-stdout/155078).
  Report which events and approvals work through Claude compatibility. Reuse it wherever verified.
  If it covers all shared checks, document that setup and test the CLI alias without installing a second
  hook set. Otherwise list the gaps a native adapter must cover. Research alone leaves LL-19 open.

  *Docs read 2026-12-20, nothing tried in a session.* `cursor.com/docs/hooks` and the third-party page now redirect
  (308) to `docs.grok.com/build/agents-window/…`, titled "Grok Build Agents Window" but still describing
  `.cursor/hooks.json`; confirm which product this is before building on it. Claude compatibility is on by default and
  reads `.claude/settings.json`; it maps PreToolUse, PostToolUse, UserPromptSubmit and Stop, renames `Bash`→`Shell` and
  `Edit`→`Write`, and maps `permissionDecision` and Stop `block`+`reason` (sent as the next user message). Undocumented:
  `ask`, `additionalContext`. "All matching hooks from every source run", so `.cursor/hooks.json` next to the Claude
  file checks twice. Natively, `ask` works for `beforeShellExecution`/`beforeMCPExecution` only (`preToolUse` ask is
  "not enforced"), `beforeSubmitPrompt` has no context field, and `stop` returns `followup_message` with a default
  `loop_limit` of 5. The Windows thread (2.7.0-pre.78) is confirmed as a Cursor bug with no fix shown. Likely gaps: the
  approval before `add --baseline` (an edit-tool or shell `ask` through the Claude mapping is unverified), and the
  correction hint.
- [ ] **LL-20 — Gemini CLI.** Hooks are in `settings.json`: `BeforeTool`, `AfterTool`, `AfterAgent`
  ([reference](https://geminicli.com/docs/hooks/reference/)). Find out whether a hook can ask for approval; if not, refuse as
  for Codex.

  *Docs read 2026-12-20 (reference updated 2026-12-09), nothing tried.* Every geminicli.com page says Gemini CLI "was
  replaced by Antigravity CLI on June 18th, 2026" for unpaid and Google One users, and Antigravity is already supported
  (LL-18). Hooks: `.gemini/settings.json` under `hooks`. `BeforeTool` returns allow, deny or block, with no `ask`, so
  approvals would be refused as for Codex. `AfterTool` takes `additionalContext` or `decision: deny` + `reason`;
  `AfterAgent` `deny` makes `reason` the next prompt (`stop_hook_active`, no documented loop limit); `BeforeAgent` gives
  `additionalContext`. Edit and shell fields live in the raw `tool_input`, undocumented. Ask whether anyone still runs
  it before recording payloads.
- [ ] **LL-21 — GitHub Copilot CLI.** Hooks are in `.github/hooks/*.json`: `preToolUse` takes allow, deny or ask, and
  `agentStop` can continue the agent ([reference](https://docs.github.com/en/copilot/reference/hooks-reference)). The cloud
  agent runs only some of the events; say which checks are missing there.

  *Docs read 2026-12-20, nothing tried.* `preToolUse` takes `permissionDecision` allow, deny or ask, but `ask` is deny
  under the cloud agent and autopilot, and whether it beats `--allow-all-tools` is undocumented. `postToolUse` can add
  `additionalContext` (10 KB cap) or `modifiedResult`, with no block. `agentStop` `block` + `reason` forces another turn,
  at most 8 in a row. `userPromptSubmitted` output is dropped for config hooks, so no correction hint. The cloud agent
  loads only `.github/hooks/*.json` and runs only `bash` entries. Copilot also reads `.claude/settings.json`, so a
  project initialized for Claude Code may already get checks, and adding `.github/hooks` would double them; test that
  first, as for Cursor.
- [ ] **LL-22 — opencode.** It has no hook commands, only JavaScript plugins in `.opencode/plugins/`
  ([docs](https://opencode.ai/docs/plugins/)). `init` would write a small plugin that runs `lesson-lint hook`, with
  `tool.execute.before` and `tool.execute.after`. Find out whether a plugin can continue the agent after `session.idle`;
  without that there is no final check.

  *Docs read 2026-12-20 (they mention 1.18.29), nothing tried.* The docs now describe a V2 plugin API
  (`Plugin.define({ id, setup(ctx) })`) and say the V1 names such as `tool.execute.before` do not carry over. Approval:
  `ctx.permission.hook("evaluate")` sets `allow|ask|deny`. After a tool: `ctx.tool.hook("execute.after")` can set
  `event.result`, but the docs do not say the model sees it. Prompt context: the `prompt` and `context` hooks. No stop or
  `session.idle` hook is listed; `ctx.session.prompt` and `ctx.session.wait` exist, so a final check would have to drive
  the session itself. Pin the API version.
- [ ] **LL-23 — pi.** Extensions are TypeScript files in `.pi/extensions/` ([docs](https://pi.dev/docs/latest/extensions)):
  `tool_call` can block and `tool_result` can change the result. `agent_end` is not the final stop, and event names
  differ between versions, so pin the supported version. Could share the generated wrapper with LL-22.

  *Docs read 2026-12-20, nothing tried.* Pi 1.10.0 (2026-12-11), package now `@earendil-works/pi-coding-agent`.
  Extensions in `.pi/extensions/` load after the project is trusted. `tool_call` returns `{ block, reason }`; asking is
  `ctx.ui.confirm()`, unavailable in print (`-p`) and JSON modes, where approvals must be refused. `tool_result` patches
  `content`/`isError`. The final check goes on `agent_settled` or `agent_before_settle` with `{ continue: true }`, with no
  built-in loop limit (guard it with the retry state). `before_agent_start` injects a message for the hint. Built-in
  tools: `edit` (`path`), `write`, `bash`/`powershell`. The changelog shows no renamed events since 1.1.0.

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

## Hook architecture and follow-up work

At `e3e3794`, LL-18 has three working integrations and [five more proposed](#more-agents). The next adapter
should be able to change how an agent installs hooks, sends edits and receives a decision without changing
what counts as a violation. This applies the idea of replaceable components from
[What every Agent Harness is missing](https://glass.ramp.com/news/what-every-agent-harness-is-missing).
Use ordinary ESM modules registered in this package and keep the existing CLI, YAML rules and project-owned
baseline. LL-22/23 may generate thin wrappers that invoke `lesson-lint hook`. Loading arbitrary project
JavaScript into lesson-lint, a plugin framework and new runtime dependencies are outside this plan.
Revisit [export](../src/export.mjs) if a third linter needs it.

### Shared checks

Read [AGENTS.md](../AGENTS.md), the [README](../README.md) and the relevant tests first.
Run `node --test test/agents.test.mjs` for the adapter contract, then `npm test` before committing.
Use [unit tests](../test/unit.test.mjs) for pure logic, [CLI tests](../test/e2e.test.mjs) with
`project()` and `cli()` for hook flows, and [export tests](../test/export.test.mjs) for generated files.
Keep items open until their tests and acceptance checks land. Report measured results and untested cases.

Keep Node 20+ compatibility and test on Windows, macOS and Linux. Preserve project-relative POSIX paths,
Windows path casing and user files' line endings. Keep [CLI help](../bin/lesson-lint.mjs), README and
[the skill template](../skills/lesson-to-rule/SKILL.md) in sync for any command or flag change.
Update the coupling notes in AGENTS.md when code moves. Only actual agent sessions go in
[live-runs.md](live-runs.md). Replaying fixtures is a local test.

### Hook contracts

- [x] **LL-25 — Give hooks an agent-independent input and result.** *P1.*
  Replay Codex `post-edit` in [the adapter tests](../test/agents.test.mjs).
  [runHook](../src/agents.mjs) converts the patch to Claude edits, [hooks](../src/hooks.mjs) serialize
  Claude responses and `merge()` parses them back. Claude alone skips that merge. Today `stop` puts a
  broken-rule warning directly in the blocking reason, so it reaches every agent. A future separate
  field could be dropped by the merge or by a renderer that returns early on a block.

  Land each part separately. Close LL-25 when all three pass.

  **LL-25a — Characterization tests only.** Leave production code unchanged.
  - Pin stdout, stderr, exit status and log contents (excluding timestamps and timings) for the four events and
    three agents. Use [recorded payloads](../test/fixtures/agents/) for Antigravity and Codex and the
    existing Claude CLI cases. Keep empty stdout distinct from `{}` and explicit allow responses.
  - Cover the table below and the [approval failure in runs 10–11](live-runs.md#runs-1013-antigravity-and-codex-2026-12-17).
    Malformed JSON falls back to empty input for Claude. Adapter errors stay visible on stderr with
    exit 1 and no blocking response. Keep Claude as the default.
  - *Done 2026-12-20: `LL-25a` in [the adapter tests](../test/agents.test.mjs) runs one session per agent (prompt,
    guarded edit, approval, Bash restore, clean and violating edits, stop and retry, a broken rule twice, malformed
    JSON; for Codex also a move into a guarded file and a deleted file) and compares code, stdout, stderr and new log
    lines with `test/fixtures/agents/contract.json`. `UPDATE_CONTRACT=1` records it again. Changing `force_ask` to
    `ask` fails the test. Recorded on Windows only; CI checks the other platforms.*

  **LL-25b — Normalize inputs and merge plain results.** Keep the wire formats pinned in LL-25a.
  - Let each adapter resolve the project root and turn a payload into zero or more events. Document
    the common fields in JSDoc, including session, tool call id, edit path or shell command, prompt and
    stop retry state where applicable. Preserve the original payload for rendering, e.g. Antigravity's
    tool result. Keep agent field names and JSON serialization out of the four core handlers.
  - Merge plain results once before rendering. Cover permission (deny wins over ask), block, ordered
    reasons, prompt context, user note and per-file logs. Test two flagged files and a mixed patch
    with one protected file.
  - Keep [the CLI](../bin/lesson-lint.mjs) responsible for logging and tracking trusted writes. Resolve
    the same root for both `trustWrites` and the stop check. Preserve the guard before baseline changes,
    Bash snapshot pairing and restoration (LL-12), committed-file checks (LL-16), baseline shrinking,
    export refresh and the second-stop escape. Reuse existing regression tests.
  - *Done 2026-12-20. The hooks take a `HookInput` and return a `HookResult` (typedefs in [hooks.mjs](../src/hooks.mjs))
    and contain no agent field names or JSON. Claude Code has an adapter like the others, so every agent goes through
    one `merge()` (exported, unit-tested) and its own `output`. `hookRoot` uses the same adapter root for `trustWrites`
    and the hook. The LL-25a contract passed unchanged; only a Codex step with a mixed patch was added.*

  **LL-25c — Verify combined stop feedback on all three agents.**
  - Break one rule and violate another. On the first stop, assert that the same `reason` contains
    the violation, broken-rule warning and instruction to tell the user. Claude and Codex return
    `block`, Antigravity returns `continue`. A retry must allow completion. A later turn in the same
    session still reports an outstanding violation without repeating the unchanged warning.
  - *Done 2026-12-20: `LL-25c` in [the adapter tests](../test/agents.test.mjs) passes on the current code for all three
    agents, before and after LL-25b.*

| Case | Claude Code | Antigravity | Codex |
|---|---|---|---|
| `add --baseline` or `add --update` | Ask | `force_ask` even with an allow rule | Deny and show the command for the user |
| Edit violation | Block with reason | Append feedback to the original result | Block once for the whole patch |
| Broken rule alone at stop | User message once per session | Continue once and ask the agent to tell the user | User message once per session |
| Special input | Honor `CLAUDE_PROJECT_DIR` | Skip failed file edits, repeated invocations and cancelled stops | Resolve patch paths from session cwd, guard both sides of moves, skip deleted paths after editing |

- [x] **LL-26 — Keep installation and translation together for each built-in agent.** *P1.*
  Trace adding one event through `ADAPTERS` in [agents.mjs](../src/agents.mjs), `SETUP`, `hookCommand` and
  install messages in [init.mjs](../src/init.mjs), and Claude's [plugin manifest](../hooks/hooks.json).
  Today the runtime and installer can disagree about supported agents or events. Importing the installer
  in the registry would pull in `rules.mjs` via `DIR`, loading `@ast-grep/napi` and `yaml` at hook startup.

  Acceptance criteria:
  - Keep the registry independent of `init.mjs`. Move `DIR` to [files.mjs](../src/files.mjs), which uses
    only built-ins. Have the installer and [stats.mjs](../src/stats.mjs) import it from there and
    re-export it from `rules.mjs` for existing callers. This also removes the duplicate in `stats.mjs`.
  - Register one definition per agent with its id, paths, event mapping, command construction, installation
    notes, limitations and LL-25 adapter. Derive accepted agent names for both CLI paths from that registry.
    Keep shared JSON merging in the installer. Allow a future installer for LL-22/23 without writing it now.
  - Test that Claude's installed events, matchers and hook subcommands agree with the checked-in plugin
    manifest despite different executable paths. Keep `--plugin`, `--no-hooks`, `--force`, shared skill
    directories, edited skills, wrapper warnings, matcher upgrades, unrelated hooks and repeatable init.
    Test local installs, linked checkouts, subdirectories and an inherited `CLAUDE_PROJECT_DIR` for other agents.
    Use a synthetic unknown agent in the init test. Its current `cursor` case would break under LL-19.
  - Exercise a plugin copy without `node_modules` as in [run 8](live-runs.md#run-8-as-a-plugin). A normal
    source edit outside an initialized project stays quiet. In an initialized project the engine can load
    from the project's package. No static path from hooks or adapters through init to `yaml` or `@ast-grep/napi`.

  *Done 2026-12-20. `ADAPTERS` in [agents.mjs](../src/agents.mjs) holds one definition per agent: `install` (hook file,
  skill directory, events, notes, local command path), `limits` and the adapter. `init.mjs` reads it through `agentDef`
  and only merges JSON; both `init --agent` and `hook --agent` accept `AGENTS`. `DIR` lives in `files.mjs`, and
  `rules.mjs` re-exports it. Tests (`LL-26` in [the adapter tests](../test/agents.test.mjs)): the plugin manifest against
  the registry, a plugin copy without `node_modules`, a linked checkout, and `--plugin`, `--no-hooks`, `--force`, an
  edited skill and the shared `.agents/skills`. Every adapter test runs with `CLAUDE_PROJECT_DIR` pointing elsewhere.
  The init test uses `no-such-agent`. Not tried as an installed plugin in a real Claude Code session after this change.
  From an `npm pack` install in a scratch git repo (Windows, 2026-12-20): `init --agent claude,antigravity,codex`, then each
  written command run through `sh` with the recorded payloads (Codex from `src/`) gave a block on the edit and the stop and
  the approval (`ask`, `force_ask`, Codex `deny`) before `add --update`. Changing Claude's matcher in the registry fails the
  manifest test. Another LL-26 test checks that the help text lists the registry's agents for `init` and `hook`. The default agent of `init`, `hook` and `hookCommand` is
  the registry's `default` flag, not a literal `claude`. Antigravity's `limits` now also name the skipped hooks after
  another hook refuses or continues first, as README does.*

### Performance and reporting

- [x] **LL-27 — Measure the cost of reloading rules within a patch.** *P2, conditional optimization.*
  Replay the Codex `post-edit` fixture in a temporary project with one `no-console-log.yml` rule,
  clean `src/a.ts` and a violation in `src/b.ts`. Counting reads during one `runHook` at `e3e3794` gave
  two reads of the rule and two of `baseline.json`. Each source was read once. See
  [postToolUse](../src/hooks.mjs), [loadRules](../src/rules.mjs) and [readBaseline](../src/scan.mjs).

  Acceptance criteria:
  - First benchmark 1-, 2- and 20-file patches with the same rules, baseline and number of findings.
    Time the whole CLI invocation including Node startup. Separately time repeated rule and baseline
    loads. Report read counts, sample size, environment, median and p95 across repeated batches.
  - Proceed only if the 20-file p95 consistently exceeds the single-file p95 beyond run-to-run variation
    and repeated loads account for a measurable part of the difference. Compare the same 20-file patch
    before and after. If the gain falls within measurement noise, record the result and keep the simple
    implementation. Keep timing thresholds out of CI.
  - If justified, share lazy loaders only within one invocation for one root. Test one rules load and one baseline
    load for two eligible paths, none for a patch containing only unsupported files. Change a rule or
    baseline and invoke the hook again in the same process to prove it sees fresh state.
  - Keep one log per checked file, stable order, per-file `markOld`, frozen matches and one combined
    response. Keep the stop hook's reads and writes independent. Verify the LL-26 plugin case.

  *Done 2026-12-20 with [scripts/bench-patch-hook.mjs](../scripts/bench-patch-hook.mjs): one rule, one violation in
  every patch, Codex `post-tool-use` through the whole CLI, 60 runs per size after 3 warm-up, sizes interleaved. Node
  24.11, Windows 11, i9-14900KF; Linux and macOS not measured. Reads per patch before: 1, 2 and 20 of the rule and of
  `baseline.json`; after: 1 and 1. One `loadRules` + `readBaseline` in process: median 0.41–0.45 ms, p95 0.68–0.73 ms.*

  | Run | 1 file median / p95 | 2 files | 20 files | 20 − 1 file, median / p95 |
  |---|---|---|---|---|
  | before, run 1 | 121.5 / 131.4 ms | 123.1 / 136.9 | 150.5 / 158.6 | 29.0 / 27.2 |
  | before, run 2 | 118.4 / 123.9 | 120.5 / 124.5 | 147.9 / 152.9 | 29.5 / 29.0 |
  | after, run 1 | 124.7 / 131.2 | 126.0 / 131.8 | 139.4 / 146.6 | 14.7 / 15.4 |
  | after, run 2 | 119.6 / 128.9 | 120.1 / 129.7 | 133.3 / 142.1 | 13.7 / 13.2 |

  *Run 1 of “before” used 40 runs per size. The 1-file p95 varies by about 8 ms between runs, and the 20-file gap halved,
  so the change stays. `runHook` gives the events of one payload a `loads` map (`HookInput.loads`), and `postToolUse`
  reads the rules and the baseline through it once per root. A new payload gets a new map. The stop hook does not use
  it. `LL-27` in [the adapter tests](../test/agents.test.mjs): one read each for a two-file patch, none for a patch of
  only `notes.md`, and a changed rule and baseline seen by the next payload in the same process. The LL-25a contract and
  the LL-26 plugin test pass unchanged.*

- [x] **LL-28 — Break down catches and fixes by agent in a shared project.** *P2, on demand.*
  Run edits from two agents in one project as in LL-18. The CLI omits the agent from `hook.log`,
  so `stats` and `audit` cannot tell which agent fixed a finding. A synthetic edge case also exposes
  the matching problem. Give [summarize](../src/stats.mjs) two `post-tool-use` entries for the same
  file and session id. A Codex finding followed by a clean Antigravity edit counts as one fix.

  Acceptance criteria:
  - Write the resolved agent on every new log entry. Add per-agent catch and fix counts per rule to
    `stats --json` and [audit](../src/audit.mjs) `--json`. Preserve aggregate fields, default text output
    and project-wide audit findings. Test that grouped counts sum to the totals and document the fields.
  - Match open findings by agent, session, file and rule. Use structured keys or a NUL separator.
    Test the valid POSIX path `src/a|b.ts` with in-memory entries on all platforms. Today `split('|')`
    invents an open rule named `b.ts`. Expect just the original rule, open until a clean edit by
    Codex in that session, then fixed once.
  - For stats, group old entries without an agent as unknown. They can match each other only. Test
    mixed logs, rotation and malformed lines. Preserve the existing log location, text limits and gitignore.
  - For correction history, exclude the current agent/session pair. Two known agents sharing an id
    can still suggest a repeat within the same project. For a legacy entry keep the session-only
    comparison so a matching id cannot be quoted as evidence of another session. Test all three cases.
    Leave broken-rule reminders, turn files, Bash snapshots and trusted state unchanged in this item.

  *Done 2026-12-20. The CLI writes `agent` on every `hook.log` entry, and `runHook` passes it to the hooks as
  `input.agent`. [summarize](../src/stats.mjs) keys open findings by agent, session, file and rule with NUL separators,
  and each rule gets `agents` in `stats --json` and `audit --json` (fields in README, `.lessons/` layout). Text output is
  unchanged. Tests: `test/unit.test.mjs` (matching, `src/a|b.ts`, sums, rotation, audit) and `test/e2e.test.mjs`
  (log field, the three correction-history cases). Not tried in a real two-agent project.*

### Correction detection

- [x] **LL-29 — Separate correction detection from hook delivery for LL-31.** *P1.*
  [userPromptSubmit](../src/hooks.mjs) starts a turn, detects a correction, extracts keys, reads history,
  checks rule text and builds a hint. To compare detectors today, the evaluation script imports the hook.

  Acceptance criteria:
  - Extract pure detection and key extraction behind a small function interface. Keep history, coverage
    and hint formatting separately testable. Keep turn tracking even for ordinary prompts, preserve
    LL-13 quotes and existing session matching, and keep the hook usable without engine dependencies.
  - Run `node scripts/eval-corrections.mjs test/fixtures/corrections/heldout-2.json --misses` before
    and after. At `e3e3794` it missed 6/15 corrections and produced 0/15 unwanted hints. The evaluator
    measures detection only. Before extraction capture `[looksLikeCorrection(text), correctionKeys(text)]`
    for every example in `tune.json`, `heldout.json` and `heldout-2.json`. Require identical pairs before
    and after this refactor. Keep the evaluator and tests on the same implementation. Change detection
    expectations only in LL-31.

  *Done 2026-12-20 in [src/corrections.mjs](../src/corrections.mjs): `detectCorrection`, `earlierCorrections`,
  `uncoveredKeys` and `correctionHint` are pure, and the hook only reads `hook.log` and the rules. The evaluator imports the
  module. Before and after: `heldout-2.json` 6/15 missed, 0/15 unwanted; `tune.json` 0/23, 0/16; `heldout.json` 0/20,
  0/20. The 109 recorded pairs are in `test/fixtures/corrections/detector-snapshot.json`; LL-31 updates that file on
  purpose. A unit test walks the static imports of `hooks.mjs` and `agents.mjs`.*

- [ ] **LL-31 — Catch more English and Russian corrections without adding unwanted hints.** *P1.*
  Run the LL-29 command at `e3e3794`. Misses include “Prefer `cn()` over template strings for class names”
  and “сколько раз говорить — никаких any”. LL-06 used both `tune.json` and `heldout.json` to shape
  the patterns. Once these six misses guide changes, `heldout-2.json` is a regression set too.

  Acceptance criteria:
  - After LL-29, cut misses on `heldout-2.json` from 6 to at most 3 of 15 with zero unwanted hints
    on its 15 negatives. Keep both earlier sets passing. Add positive and near-miss tests in both
    languages, including questions, pasted code and ordinary requests that mention the same APIs.
    Keep hints optional and never save a rule from a prompt.
  - Freeze the candidate detector before collecting a fresh, independently labelled EN/RU set
    (`test/fixtures/corrections/heldout-3.json`). Include both corrections and negatives per language
    and label each example with its language so the evaluator can also run on each subset.
    Run [the evaluator](../scripts/eval-corrections.mjs) against the LL-29 baseline and candidate on
    that same set. Report counts, recall and unwanted hints overall and by language.
  - Require fewer misses overall without more unwanted hints on the fresh set. If that fails, report
    it and leave the item open. Reserve a new unseen set for the next evaluation after tuning.
    Update the README's measured limits only from the independent run.

  *First half done 2026-12-20; open until the fresh set is run.* Six patterns in [corrections.mjs](../src/corrections.mjs),
  each needing a code-looking token: “don't reach for / rely on / commit / ship / return / throw / export … X”,
  “prefer X over”, “always X … never”, “again with X” and “никаких X”. Without the `i` flag, so CODE's camelCase test
  stays case-sensitive (with it, “don't commit yet” matched). `heldout-2.json` went from 6/15 missed to 0/15, unwanted
  0/15 before and after; by language (labelled for the run) en 5/8 → 0/8, ru 1/7 → 0/7. `tune.json` 0/23 and 0/16,
  `heldout.json` 0/20 and 0/20, unchanged. `heldout-2.json` shaped the patterns, so these numbers are not a measurement.
  The detector snapshot changed in exactly those six rows. `LL-31` in [the unit tests](../test/unit.test.mjs) has 8
  corrections and 15 ordinary prompts in both languages: the same verbs about process, questions, pasted code and
  requests naming the same APIs. Still missed on purpose: words that do not look like code (“never return null”,
  “stop throwing Error”).

  The evaluator takes `lang` labels and reports each language, and `--detector <module>` runs another copy of the
  detector on the same set; the LL-29 detector is kept as `scripts/detector-ll29.mjs`. For the second
  half, have someone other than the tuner write and label `heldout-3.json` without seeing the patterns, then run
  both detectors on it.

  *Fresh set run 2026-12-20: not passed, open.* `heldout-3.json` (32 prompts, 8 corrections and 8 others per
  language, labelled `lang`) was written by a separate agent that was told not to open the repository; its labels were
  not edited. Both detectors give the same answers on it: 13/16 missed (recall 0.19), 2/16 unwanted; en 7/8 missed,
  0/8 unwanted; ru 6/8 missed, 2/8 unwanted. The LL-31 patterns caught nothing new, so they fit `heldout-2.json` and not
  the way corrections are phrased in general. Misses are mostly indirect: “we moved off X”, “X is legacy here”, “why is
  there X again?? we agreed on Y”, “тут везде Y”, “под запретом”, “больше не используем”. Unwanted: “никогда не пушь в
  main…” (process) and a design question with “нельзя”. `heldout-3.json` is now spent; the next tuning needs another
  unseen set. The README states no detector numbers, so it stays as it is.

### Sharing rules

- [x] **LL-30 — Evaluate sharing a team's rules as local YAML drafts.** *P2.*
  Take a rule and its separate test file from one temporary project. In a second project, use
  [the draft workflow](../src/draft.mjs) to reconstruct a draft, check its scope and review matches.
  Record which steps need manual work before proposing a new command.

  Acceptance criteria:
  - Compare a documented recipe using existing `try` and `add` with a small local bundle of drafts.
    Record a reproducible two-project example, expected results, trade-offs and a recommendation
    in `docs/YYYY-MM-DD-sharing-rules.md` using the study date. Include a clean rule, an id collision,
    zero eligible files and a false positive.
  - Preserve examples, scope, reason, source reference and selector when present. Keep provenance in
    metadata. Omit `--source` so local instructions stay intact. Drop the source project's `metadata.added`
    so `audit` uses the destination's date. Start with fresh review marks and the destination's own baseline.
  - Stop the recipe at a `no-files` verdict from `try`. Plain `add` permits that case without `--source`.
    Keep existing update approvals, match review and guard checks. Verify rejected cases leave saved
    rules and baseline unchanged. For an approved replacement of an error rule, record how
    `scan --against <destination-ref-before-update>` reports the change under LL-24.
  - Keep this a feasibility study. No remote registry, executable bundles, silent updates, new CLI
    or automatic adoption. If implementation is warranted, specify its tests in a separate backlog item.

  *Done 2026-12-20 in [docs/2026-12-20-sharing-rules.md](2026-12-20-sharing-rules.md), reproducible with
  [scripts/study-sharing-rules.mjs](../scripts/study-sharing-rules.mjs). The recipe works with `try` and `add` alone for
  the clean rule, the id collision (refused, then `--update`, which `scan --against` reports as `WEAKENED`), zero
  eligible files (`no-files`; plain `add` would save it, so the recipe stops) and a false positive (refused until the
  rule is narrowed); rejected cases leave the rules and the baseline unchanged. Not caught by any tool: a message that
  names the source project's paths and helpers. Recommendation: document the recipe (README, Teams) and add no command
  yet; LL-32 specifies one if copying becomes frequent. Hooks were not installed in the study projects.*

- [x] **LL-33 — Take a ready-made rule with one command.** *P2.*
  A recipe page (`docs/recipes/`) asks the reader to copy YAML into a draft by hand. Most recipes also need values from the
  project: with its example hosts left in, the MSW recipe matches nothing and `try` says `ready`, which reads as "clean".

  Acceptance criteria:
  - `recipe` lists the rules in `recipes/`, which ship with the package: no network and no registry. `recipe <name>` writes
    `.lessons/drafts/<name>.yml` and lists what to fill in. It writes only the draft, so the guard, the match review and the
    approvals stay as they are. An existing draft is kept without `--force`; an unknown name, and a project without
    `.lessons/`, are errors.
  - While an `EDIT_ME` placeholder is left, `try` says `fix-rule` and `add` refuses. Filled in, the draft goes through
    `try` and `add`.
  - A test runs every recipe's examples and compares its YAML with its page.
  - Help text, README, the skill and AGENTS.md list the command.

  *Done 2027-01-01 with `msw-inline-response`, `no-raw-button` and `no-raw-button-vue`; tests in [test/recipes.test.mjs](../test/recipes.test.mjs).
  `no-skipped-test` followed on 2027-01-02.
  Not done: a saved rule does not follow later changes of its recipe, and no live agent run has used the command.*

- [ ] **LL-32 — Build a draft from another project's rule.** *P2, only on demand from LL-30.*
  LL-30's recipe merges `.lessons/rules/<id>.yml` and `.lessons/rule-tests/<id>-test.yml` by hand and drops
  `metadata.added` and `metadata.source`. Keeping `added` makes `audit` call a new rule quiet; keeping `source` names a
  line in the other project's instruction file. Take this item only when a team reports copying rules regularly.

  Acceptance criteria:
  - `draft --from <path to rule.yml> [--origin <text>]` writes `.lessons/drafts/<id>.yml` with the rule, `tests:` from
    the sibling `rule-tests` file, no `added`, `source` or `review`, and `metadata.origin`. It writes only to drafts, so
    the guard needs no change. Help text, README and the skill list it.
  - Tests in `test/e2e.test.mjs` with two `project()` repos: the draft passes `try` as `ready` in a clean project;
    a missing test file is an error that names the path; an existing draft is not overwritten without `--force`; the
    four LL-30 cases give the same verdicts as the study script.
  - `try` warns when the message, `metadata.replacement` or `ignores` name a path that does not exist in the project
    (the gap LL-30 found), with a unit test for the path check. No warning for globs that match nothing new.
