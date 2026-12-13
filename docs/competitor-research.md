# From a correction to an enforced rule

Research snapshot, 13 December 2026 · lesson-lint `8b16d4f` · [backlog](backlog.md)

**The best test for lesson-lint is a second session.** Give an agent one correction during real work.
Start a new session with a related task and no reminder. Does the final patch repeat the mistake?
[Codemyrules](https://github.com/clirimajeti/codemyrules) already converts documented conventions, checks edits and protects lint configuration.
[ast-grep-mcp](https://github.com/ast-grep/ast-grep-mcp) covers interactive rule development. The opportunity worth testing is how little
effort it takes to turn a correction into a reliable check that survives the handoff.

## What was checked

| GitHub snapshot | Issues, open / closed | Pull requests, open / merged / closed without merge |
| --- | ---: | ---: |
| [ast-grep-mcp at 51d5a23](https://github.com/ast-grep/ast-grep-mcp/tree/51d5a23f025c73c02032a98748dc06942548c5e1) · [tracker](https://api.github.com/repos/ast-grep/ast-grep-mcp/issues?state=all&per_page=100) | 4 / 5 | 11 / 26 / 12 |
| [codemyrules at b626e21](https://github.com/clirimajeti/codemyrules/tree/b626e21df917af891c28d42d612cfe3eb5996c2e) · [tracker](https://api.github.com/repos/clirimajeti/codemyrules/issues?state=all&per_page=100) | 0 / 2 | 0 / 19 / 0 |

The GitHub REST lists contained 58 and 21 records respectively. Counts include bots. I separated PRs
by the `pull_request` field and checked `merged_at`, issue reasons, discussion and review comments.
The tables below cover every issue in both repositories. PR examples focus on product decisions.
Only explicit maintainer statements count as rejections. The tracker links show live data.
This is a source and discussion review. The two tools were not benchmarked against lesson-lint here.

## ast-grep-mcp

### Architecture and capabilities

A Python [MCP server](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L39-L100) accepts stdio or SSE. It launches a separate ast-grep CLI process.
`--config` takes precedence over `AST_GREP_CONFIG`. `AST_GREP_PATH` can specify a wrapper command.
It advertises [built-in and configured languages](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L314-L358).

| [Registered tool](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L109-L266) | What the agent gets |
| --- | --- |
| `dump_syntax_tree` | The concrete tree, AST or parsed query, useful when a pattern matches nothing. |
| `test_match_code_rule` | Matches for one inline YAML rule on one snippet. Zero matches raises an error, so the caller must interpret a valid negative example. |
| `find_code` | Project search by pattern, with an optional language. |
| `find_code_by_rule` | Project search by inline YAML with the same result controls. |

Both searches default to text and an unlimited result count. [PR #31](https://github.com/ast-grep/ast-grep-mcp/pull/31) switched to JSON
lines internally. [The parser](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L268-L285) only deserializes retained hits when a limit is set,
although [the subprocess](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L360-L388) still captures stdout in memory. The four tools expose no
operation to save a rule, register tests, edit instructions or enforce the rule on future edits.

### What people asked for

| Issue | Request and disposition |
| --- | --- |
| [#3](https://github.com/ast-grep/ast-grep-mcp/issues/3) | **Open, maintainer proposal.** Help models learn the syntax, inspect examples, compose and verify rules, create reusable utilities and list workspace diagnostics. The four tools cover inspection, testing and search. The remaining ideas are proposals. |
| [#28](https://github.com/ast-grep/ast-grep-mcp/issues/28) | **Open.** Publish a Python package to simplify the `uvx` invocation. |
| [#32](https://github.com/ast-grep/ast-grep-mcp/issues/32) | **Open.** YAML and metavariables fail under Windows shell handling. Another user reproduced it in [PR #47](https://github.com/ast-grep/ast-grep-mcp/pull/47). |
| [#2](https://github.com/ast-grep/ast-grep-mcp/issues/2) | **Open, bot.** Renovate dependency dashboard. Exclude from user demand. |
| [#21](https://github.com/ast-grep/ast-grep-mcp/issues/21) | **Completed.** A prospective workplace user needed an explicit [license](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/LICENSE). |
| [#25](https://github.com/ast-grep/ast-grep-mcp/issues/25) | **Completed.** Support a command outside PATH such as `uv run ast-grep`. [Current code](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L360-L374) supports it even though [PR #27](https://github.com/ast-grep/ast-grep-mcp/pull/27) closed without merging. |
| [#29](https://github.com/ast-grep/ast-grep-mcp/issues/29) | **Closed as completed.** An LLM failed to express a Rust query. The [reporter's follow-up](https://github.com/ast-grep/ast-grep-mcp/issues/29#issuecomment-3819078224) suggests the generated pattern was wrong. No verified fix for model accuracy. |
| [#38](https://github.com/ast-grep/ast-grep-mcp/issues/38) | **Completed.** A dependency update broke startup. The [maintainer confirmed a fix](https://github.com/ast-grep/ast-grep-mcp/issues/38#issuecomment-5402932790). The snapshot [pins MCP](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/pyproject.toml#L6-L12) and imports [MCPServer](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L10-L12). |
| [#50](https://github.com/ast-grep/ast-grep-mcp/issues/50) | **Completed.** Parsing non-ASCII output failed under some system locales. [The runner now explicitly uses UTF-8](https://github.com/ast-grep/ast-grep-mcp/blob/51d5a23f025c73c02032a98748dc06942548c5e1/main.py#L380-L388). |

### Which proposals lost support

- **Pagination declined.** A large response exceeded a client's token budget. The [maintainer](https://github.com/ast-grep/ast-grep-mcp/pull/13#issuecomment-3172113432)
  wanted less maintenance and fewer concepts for the model. [PR #14](https://github.com/ast-grep/ast-grep-mcp/pull/14) shipped
  `max_results` and compact text output instead. [PR #10](https://github.com/ast-grep/ast-grep-mcp/pull/10#issuecomment-3168138734)
  also shows a user finding the underlying CLI examples helpful when writing YAML.
- **Custom input validators declined in the proposed form.** In [PR #19](https://github.com/ast-grep/ast-grep-mcp/pull/19#issuecomment-3458414109)
  the maintainer questioned the use case, preferred Pydantic and objected to unrelated changes.
- **Windows workaround challenged, still open.** On [PR #47](https://github.com/ast-grep/ast-grep-mcp/pull/47#issuecomment-6477951889)
  the maintainer considered the implementation too complex and suggested the skill with the CLI.
  Windows support itself was not formally rejected.
- **Other closures.** The authors redirected [#36](https://github.com/ast-grep/ast-grep-mcp/pull/36#issuecomment-4997053023)
  and [#40](https://github.com/ast-grep/ast-grep-mcp/pull/40#issuecomment-5402742298) to a fork. [#4](https://github.com/ast-grep/ast-grep-mcp/pull/4),
  [#23](https://github.com/ast-grep/ast-grep-mcp/pull/23) and [#30](https://github.com/ast-grep/ast-grep-mcp/pull/30) lack a clear maintainer rejection rationale.
  Four further unmerged closures were [automated dependency updates](https://github.com/ast-grep/ast-grep-mcp/pulls?q=is%3Apr+is%3Aclosed+author%3Aapp%2Frenovate).

## codemyrules

### Architecture and capabilities

1. **Choose what to enforce.** The [0.11.0 skill](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L30-L151) inspects source roots,
   existing checks, decisions and instruction files. It merges candidates across stacks, prioritizes
   documented gaps and asks for a selection or applies agreed defaults. Even in automatic mode,
   [documentation edits require approval](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L156-L173).
2. **Build native artifacts.** [JS, TS, Vue and Svelte](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L56-L70) route to ESLint
   or oxlint. Biome is explicitly unsupported in this snapshot. The [ESLint skill](https://github.com/clirimajeti/eslint-pattern-rules)
   emits `eslint-rules/gen-<name>.js`, a RuleTester file and config registration. The
   [backend skill](https://github.com/clirimajeti/backend-pattern-rules) prefers an existing check or
   local rule framework before using an ast-grep YAML rule, YAML tests and `sgconfig.yml`.
   [Architecture support](https://github.com/clirimajeti/codemyrules/pull/15) delegates to [archmyrules](https://github.com/clirimajeti/archmyrules)
   for boundaries and cycles. [PR #17](https://github.com/clirimajeti/codemyrules/pull/17) added detekt SARIF and module-specific exclusions.
3. **Install per project.** The [installer](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/install.mjs#L195-L274) plans changes, copies the
   runtime into `.claude/codemyrules/pkg/` and records the version and SHA-256 in `pin.json`.
   [`loop.json`](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L187-L239) configures commands, output formats, scope, working
   directories, file extensions and protected paths. [Adapters](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/references/feedback-loop.md#L169-L250)
   cover Claude Code, pi, opencode, Copilot CLI, Gemini CLI and Codex. The [Codex adapter](https://github.com/clirimajeti/codemyrules/pull/21)
   deliberately omits the approval guard because its hook cannot ask for confirmation.
4. **Check changes.** [Fast checks](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/references/feedback-loop.md#L7-L24) run after edits.
   [Before/after snapshots](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/core/snapshot.mjs#L82-L187) detect shell changes and trigger fast
   lint too. [The guard](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/references/feedback-loop.md#L125-L168) checks suppressions and
   protected files. Limitations include [ignored paths matched only by recursive globs](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/core/snapshot.mjs#L55-L57)
   and [background writes that happen later](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/CHANGELOG.md#L56-L67).
5. **Finish and measure.** [The shared loop](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/core/loop.mjs#L61-L101) runs all applicable checks
   at turn end, allows one retry, then reports remaining errors. The retry marker belongs to that loop.
   [Hook failures and timeouts](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/references/feedback-loop.md#L67-L91) surface as notes and allow
   work to continue. The team's CI remains a separate check. [Weekly reports](https://github.com/clirimajeti/codemyrules/pull/19)
   track findings, guard interventions and retry outcomes.

**Two different meanings of baseline.** The [measurement baseline](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L256-L269)
records document size estimates, rule counts and outstanding hits. For code patterns that already
have hits, the [suggestions configuration](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/SKILL.md#L160-L166) keeps the check at error level.
The [runtime](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/core/loop.mjs#L9-L58) remembers the commit at the first recorded change and filters
file findings to changed lines, even if a later commit moves HEAD. Project-wide checks use separate
attribution logic. By comparison, [lesson-lint](../src/scan.mjs#L35-L59) compares per-file totals
before [consulting HEAD](../src/scan.mjs#L95-L125). A replacement can pass at the old count.

### What people asked for and which options were declined

Both issues came from **one reporter**. The [19 merged PRs](https://github.com/clirimajeti/codemyrules/pulls?q=is%3Apr+is%3Amerged)
were all opened by the project owner. They show what the owner shipped. Neither thread requested live prompt detection.

| Request | Shipped in [0.7.0](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/CHANGELOG.md#L130-L136) | Alternative and reason |
| --- | --- | --- |
| [#1](https://github.com/clirimajeti/codemyrules/issues/1) · Rules behind a Markdown index were missed. | Follow links recursively. The [measurement code](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/measure.mjs#L25-L48) visits tracked, local Markdown files once, including cycles. | [Deferred a configurable docs root](https://github.com/clirimajeti/codemyrules/issues/1#issuecomment-6710972746). Links covered the reported layout. The author invited examples of unlinked files. |
| [#2](https://github.com/clirimajeti/codemyrules/issues/2) · Global updates silently changed hooks in every project. | Pin a project-local runtime and update explicitly through the installer. [Status](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/skills/codemyrules/scripts/install.mjs#L530-L540) checks its hash. | [Declined self-verification in the global runtime](https://github.com/clirimajeti/codemyrules/issues/2#issuecomment-6711001372). An updated runtime could simply omit its own check. |

Neither request was rejected outright. A separate [Windows installer decision](https://github.com/clirimajeti/codemyrules/blob/b626e21df917af891c28d42d612cfe3eb5996c2e/CHANGELOG.md#L21-L30)
rejects script shims and suggests invoking the JS entry with Node. The release notes document that constraint.

## Practitioner reports

### Factory — turn review findings into project rules

[Alvin Sng](https://factory.com/news/using-linters-to-direct-agents) describes Factory's practice of
turning mistakes found in review, tests and incidents into lint checks that also run in CI. He recommends
linking each rule ID to its rationale in `AGENTS.md`. For migrations he suggests starting with warnings
and promoting the check to an error once false positives are under control.

Factory published a [generalized snapshot](https://github.com/Factory-AI/eslint-plugin/tree/e713ca4f0376c4389a80a8dff23da368a487e8f5#how-to-use-this-repository)
for teams to adapt, with no plans for active maintenance. Its [ESLint entry point](https://github.com/Factory-AI/eslint-plugin/blob/e713ca4f0376c4389a80a8dff23da368a487e8f5/index.js)
exports rules and four presets. For example, [`require-test-files`](https://github.com/Factory-AI/eslint-plugin/blob/e713ca4f0376c4389a80a8dff23da368a487e8f5/rules/require-test-files/index.js#L26-L88)
exempts files such as `types.ts`, then checks the filesystem for a sibling `.test.ts` file.
That check needs information beyond [lesson-lint's single-file syntax matching](../README.md#limits).

The plugin's [full GitHub history of issues and PRs](https://api.github.com/repos/Factory-AI/eslint-plugin/issues?state=all&per_page=100)
contained no issues. Factory [merged the initial implementation](https://github.com/Factory-AI/eslint-plugin/pull/1).
The other [30 PRs](https://github.com/Factory-AI/eslint-plugin/pulls) were open Snyk dependency updates.
There was no documented feature rejection.

### Emergent — check the description against the original project

[Emergent](https://emergent.sh/news/claude-md-files-function-disguised-lint-rules) describes CodeMyRules
as a collection of community instructions to paste into `CLAUDE.md` so teams can skip lint configuration.
That reverses the workflow in [Çlirim Ajeti's launch post](https://dev.to/clirimajeti/your-claudemd-is-full-of-lint-rules-in-disguise-6hb)
and the [project's example](https://github.com/clirimajeti/codemyrules#example).
The skill converts selected conventions into executable checks and offers to shorten the original prose.

In the [launch discussion](https://dev.to/clirimajeti/your-claudemd-is-full-of-lint-rules-in-disguise-6hb#comments),
Adam Lewis suggested keeping a one-line explanation so a future maintainer can revisit an outdated
rule. Ajeti agreed. He also offered to try another reader's suggestion of dating the remaining prose
to help prioritize review. That exchange records interest in dates, with no delivery commitment.

The author's benchmark counts runs with violations **after the task, before review fixes**.
Results vary by project. In [Plan 6](https://github.com/clirimajeti/agent-rules-bench/blob/5f1381b6022f60ef365d0bf02b03b650cf3ad57f/studies/plan-6-results.md),
Claude left violations in 28/128 runs with prose and 17/128 with lint feedback across two projects.
The difference missed the study's significance threshold after adjustment. On [n8n](https://github.com/clirimajeti/agent-rules-bench/blob/5f1381b6022f60ef365d0bf02b03b650cf3ad57f/studies/plan-7-results.md),
the counts were 31/64 and 0/64, or 29/64 and 0/64 after excluding linter errors.
The [cross-session experiment](https://github.com/clirimajeti/agent-rules-bench/blob/5f1381b6022f60ef365d0bf02b03b650cf3ad57f/README.md#plan-2-missed-rules-across-sessions-not-tested)
hit an account limit. Whether an agent repeats a corrected mistake in a later session remains an open
question for [LL-07](backlog.md#p1--capture-lessons-and-measure-the-result).

### Roman Dubinin — give the agent a concrete edit

[Dubinin](https://dev.to/romanonthego/the-best-agent-prompt-is-a-lint-error-3kim) reports writing four
custom Biome rules after seeing each mistake twice. He uses TypeScript and language service diagnostics
for type errors, then GritQL patterns for recurring migration mistakes. One diagnostic tells the agent
to replace `Effect.catchAll` with `Effect.catch`, links to the [upstream migration guide](https://github.com/Effect-TS/effect-smol/blob/main/migration/error-handling.md)
and suggests loading a project skill. [Biome](https://biomejs.dev/guides/plugins/) supports a source
span, message and severity. The skill suggestion is text for the agent to interpret.

For LL-07, compare a generic ban with a message that names the replacement and gives one example.
Count correct first edits and repeat violations separately. The article provides examples but no
controlled comparison of message wording.

## Implications for lesson-lint

These are recommendations for the [existing backlog](backlog.md). They do not change task status.

| Priority | Evidence and proposed check |
| --- | --- |
| LL-01 | [File counts](../src/scan.mjs#L40-L59) miss substitutions. Compare against the first recorded commit during a turn and keep a persistent identity for frozen hits in CI. Test moves, duplicates, a same-count replacement and committing before Stop. Changed lines alone cannot recover a baseline in a clean checkout. |
| LL-02 | [Source removal](../src/draft.mjs#L145-L181) can discard a different directive. Preview the exact change and preserve the reason, scope and exceptions. If an instruction is ambiguous, keep it. |
| LL-03 | [Draft review](../src/draft.mjs#L25-L47) already caps output at 15. Keep compact output, show the eligible-file count, and allow inspection of all hits before freezing. Test a valid near miss, an invalid example, a wrong glob and a pattern that matches nothing. |
| LL-04 | Keep an interactive session recoverable but make a [broken scan](../bin/lesson-lint.mjs#L128-L138) fail in CI. Distinguish “could not check” from “checked and clean” in both output and [stats](../src/stats.mjs#L34-L65). |
| LL-05 | Test both linked indexes and unlinked project skills. [Current discovery](../src/candidates.mjs#L8) starts from a fixed list. Follow only local links within the repository, deduplicate files, retain line numbers and stop cycles. |
| LL-06 | [The prompt hook](../src/hooks.mjs#L105-L129) offers a skill. Measure how often a real correction produces an accepted, tested rule without a second request, and how often ordinary prompts trigger unwanted offers. |
| LL-07 | Include shell edits, a commit during the turn, and a second Stop after a failed retry. [The current hook](../src/hooks.mjs#L70-L90) inspects the working tree and skips an active retry. Compare actual patches independently of the hook logs. |
| LL-08 | Keep [in-process matching](../src/rules.mjs#L89-L107) while testing the benefit of another runtime. Include a Windows path with spaces, non-ASCII source, YAML metavariables and a clean install. Test update behavior in [project and plugin mode](../src/hooks.mjs#L17-L30) separately. |

### A falsifiable test for LL-07

1. Use the same project revision, tasks and model in three setups with comparable installation
   instructions. Compare prose alone, codemyrules and lesson-lint. Include a repeated import mistake,
   a rule behind an index, an unlinked skill, legacy code and a judgement-only instruction.
2. In session A, give the same natural correction without asking for a lint rule. Record whether
   the agent offers, creates and verifies an appropriate check, any extra user turns and doc changes.
   Use the same approval policy across runs. Count an appropriate refusal separately.
3. In session B, use a fresh conversation and the resulting project state. Request adjacent work
   without reminding the agent. Save the first edit and the final diff. A separate run with equivalent
   preinstalled rules isolates enforcement from rule discovery.
4. Report the share of applicable tasks with a repeated mistake in the final diff, by setup and project.
   Include raw counts, first-edit mistakes, repairs after feedback, false positives, tests passed,
   edits to unrelated instructions and latency. A clean log cannot establish a clean diff.

**Decision criterion.** Prioritize correction capture if it reduces repeat mistakes or user effort
without damaging valid code or instructions. If comparable rules already work equally well in both
tools, focus on discovery and safe conversion before expanding integrations. Neither GitHub tracker
establishes willingness to pay for a separate product.
