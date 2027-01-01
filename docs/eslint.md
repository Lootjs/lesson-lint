# lesson-lint with ESLint, oxlint and Prettier

## Next to ESLint and Prettier

lesson-lint replaces neither. Prettier formats code, ESLint catches general mistakes, and lesson-lint holds the
rules of one project, made from corrections you gave the agent.

- Prettier prints the whole file again: indentation, line width, quotes, commas. ast-grep matches syntax trees,
  where whitespace and line breaks don't exist, and its `fix` replaces a match with text without laying the code
  out again. Formatting stays with Prettier, Biome, oxfmt or dprint. For an agent, run the formatter in a
  PostToolUse hook, so the agent never spends a turn on style.
- ESLint rules can use types and scopes, and they come in plugins with autofixes. ast-grep rules see syntax only,
  so rules such as `no-floating-promises` or `react-hooks/exhaustive-deps` can't be written as lessons.
- `export` doesn't change that. An exported rule is the lesson's `metadata.selector` and a message: it reports
  the nodes the selector finds, with no types, scope analysis or fix. It brings the project's own rules into the
  editor and the lint step; ESLint stays the main linter.

lesson-lint is worth adding when an agent writes much of the code and the project has conventions no plugin
covers, such as "import `api/client`, not `axios`" or "no `fetch` in `components/**`":

- the agent repeats a mistake you already corrected in an earlier session;
- a custom ESLint rule or a `no-restricted-syntax` selector for each such convention costs more than it saves,
  while the skill drafts the rule from the correction and tests it on examples;
- the agent should hear about a violation right after the edit, while it is still on the task, not from CI;
- the agent must not loosen a rule: the rule files are guarded, while an `eslint-disable` comment is one line;
- the code already breaks the rule in many places: the baseline freezes them and only new violations are reported.

It is not worth it when agents write little of the code, or when every convention you have is already an ESLint rule.

## Export to ESLint and oxlint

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
