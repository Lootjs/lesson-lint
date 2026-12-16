# AGENTS.md

lesson-lint turns agent corrections into ast-grep rules that hooks in Claude Code, Antigravity and Codex check after every edit.
[README.md](README.md) covers the user-facing behaviour, and `node bin/lesson-lint.mjs --help` lists the CLI.

## Working on the code

- Plain ESM `.mjs` on Node 20+. Write JSDoc on exported functions. The style is 2-space indentation,
  single quotes and no semicolons.
- `npm test` is the gate: all tests pass before a commit. A behaviour change gets a test: `test/unit.test.mjs`
  for pure functions, and `test/e2e.test.mjs` for CLI and hook flows. Use its `project()` helper, which builds a
  temporary git repo, and its `cli()` helper, which runs the bin with `CLAUDE_PROJECT_DIR` set. Exporter
  changes go in `test/export.test.mjs`.
- CI runs on Windows, macOS and Linux. Paths that leave a function are POSIX and relative to the project root
  (`toPosix` in `src/files.mjs`). Baseline keys, globs and hook paths depend on that. Windows paths can also
  differ in case (see `relPath` in `src/hooks.mjs`). Text files are LF (`.gitattributes`), and code that
  rewrites a user's file keeps that file's CRLF.

## Couplings that are easy to break

- **Hooks load the engine lazily.** `src/hooks.mjs` imports only `files.mjs`, `guard.mjs` and `turn.mjs` statically and reaches
  `rules.mjs` / `scan.mjs` through `engine()`. As a Claude Code plugin, lesson-lint has no `node_modules`, so
  the engine comes from the project's copy. A hook in a project without `.lessons/rules` prints nothing.
  Keep `@ast-grep/napi` and `yaml` out of the static import graph of `hooks.mjs`.
- **The hook list exists twice:** `hooks/hooks.json` (plugin) and `SETUP` in `src/init.mjs`, which has one event list per
  agent (`init` writes `.claude/settings.json`, `.agents/hooks.json` and `.codex/hooks.json`). Change them together.
- **Other agents go through `src/agents.mjs`.** An adapter turns the agent's payload into the input `hooks.mjs` reads and
  the result into the agent's format. A new output field in `hooks.mjs` needs a place in `merge()` and in every adapter.
  Fixtures in `test/fixtures/agents/` are recorded payloads, so re-record them when an agent changes its format.
  `agents.mjs` follows the same static import rule as `hooks.mjs`.
- **The skill text is a template.** `init` copies `skills/lesson-to-rule/SKILL.md` into projects and replaces
  every literal `npx lesson-lint` with the command that works there. Write CLI calls in the skill as
  `npx lesson-lint …`.
- **The command list exists three times:** the help text in `bin/lesson-lint.mjs`, the Commands section of
  README and the skill. Update all of them when a command or flag changes.
- **The guarded paths in `src/guard.mjs`** (`GUARDED`, and `DIRS`/`FILES` for the snapshots) cover every file
  that holds rules or is generated from them. Add any new generated file to both, so an agent can't loosen a rule
  by editing it. `guard.mjs` and `turn.mjs` use only Node built-ins, because `hooks.mjs` imports them statically. A command that
  writes guarded files is listed in `main()` of `bin/lesson-lint.mjs`, which records what it wrote as trusted.
- **The exported ESLint/oxlint plugin has no dependencies,** so users can drop lesson-lint and keep the plugin.
  The code that `src/export.mjs` generates imports nothing.
- **The `candidates` scoring is tuned on a private labelled set** (`test/fixtures/private/`, gitignored).
  After a change to `src/candidates.mjs`, run `node scripts/eval-candidates.mjs <set.json>` and give precision and
  recall before and after. If the private set is missing, say so and rely on the public `test/fixtures/sample`
  test.

## Docs and commits

- `docs/backlog.md` holds work items `LL-NN`, each with a reproduction and acceptance criteria. Tick an item
  when its tests land. Number new items after the highest existing one.
- `docs/live-runs.md` records real agent runs with turns, time and findings. Add a run only from an actual run.
- README numbers (hook timings, precision/recall, match counts) come from measured runs. Measure again before
  you change one.
- Commit subjects are one plain sentence saying what changed. Doc-only commits start with `docs:`.
