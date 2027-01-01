# AGENTS.md

lesson-lint turns agent corrections into ast-grep rules that hooks in Claude Code, Antigravity and Codex check after every edit.
[README.md](README.md) is the short user-facing overview, with details in [docs/how-it-works.md](docs/how-it-works.md),
[docs/ci-and-teams.md](docs/ci-and-teams.md), [docs/eslint.md](docs/eslint.md) and `docs/recipes/`, and `node bin/lesson-lint.mjs --help` lists the CLI.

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

- **Hooks load the engine lazily.** `src/hooks.mjs` imports only `files.mjs`, `guard.mjs`, `turn.mjs` and `corrections.mjs` statically and reaches
  `rules.mjs` / `scan.mjs` through `engine()`. As a Claude Code plugin, lesson-lint has no `node_modules`, so
  the engine comes from the project's copy. A hook in a project without `.lessons/rules` prints nothing.
  Keep `@ast-grep/napi` and `yaml` out of the static import graph of `hooks.mjs` (a unit test walks it).
- **The hook list exists twice:** `hooks/hooks.json` (plugin) and each agent's `install.events` in the registry in
  `src/agents.mjs` (`init` writes `.claude/settings.json`, `.agents/hooks.json` and `.codex/hooks.json` from it). Change
  them together; an `LL-26` test in `test/agents.test.mjs` compares Claude's events with the manifest.
- **Every agent goes through `src/agents.mjs`,** Claude Code included. An adapter turns the agent's payload into
  `HookInput` events and renders the merged `HookResult` in the agent's format (both typedefs are in `hooks.mjs`). The
  four hooks never see an agent's field names or JSON. A new `HookResult` field needs a place in `merge()` and in every
  adapter's `output`, and `test/fixtures/agents/contract.json` pins what each agent gets
  (`UPDATE_CONTRACT=1 node --test test/agents.test.mjs` records it again when that output is meant to change).
  Fixtures in `test/fixtures/agents/` are recorded payloads, so re-record them when an agent changes its format.
  `agents.mjs` follows the same static import rule as `hooks.mjs`.
- **The skill text is a template.** `init` copies `skills/lesson-to-rule/SKILL.md` into projects and replaces
  every literal `npx lesson-lint` with the command that works there. Write CLI calls in the skill as
  `npx lesson-lint …`.
- **The command list exists three times:** the help text in `bin/lesson-lint.mjs`, the Commands section of
  README and the skill. Update all of them when a command or flag changes.
- **A recipe exists twice:** `recipes/<name>.yml`, which `lesson-lint recipe` copies to a draft, and the same YAML in
  `docs/recipes/<name>.md`. `test/recipes.test.mjs` compares them and runs each recipe's examples. The rule id is the
  file name, and a value only the project knows is an `EDIT_ME…` placeholder with a comment above it. Add a recipe only
  after a trial on open projects, and put the false positives on its page.
- **The guarded paths in `src/guard.mjs`** (`GUARDED`, and `DIRS`/`FILES` for the snapshots) cover every file
  that holds rules or is generated from them. Add any new generated file to both, so an agent can't loosen a rule
  by editing it. `guard.mjs`, `turn.mjs` and `corrections.mjs` use only Node built-ins, because `hooks.mjs` imports them statically. A command that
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
- Numbers in README and those pages (hook timings, precision/recall, match counts) come from measured runs. Measure again before
  you change one.
- Commit subjects are one plain sentence saying what changed. Doc-only commits start with `docs:`.
