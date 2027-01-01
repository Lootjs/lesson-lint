---
name: lesson-to-rule
description: Turn a correction about how code is written ("don't import X", "use Y instead of Z", a rule in CLAUDE.md/AGENTS.md) into an ast-grep lint rule, optionally exported to ESLint and oxlint, that lesson-lint checks after every edit. Use when the user corrects the same kind of code twice, asks to "make it a rule", or asks which CLAUDE.md rules could be lint rules.
---

# lesson-to-rule

A text rule in CLAUDE.md is advice the agent forgets. A lint rule is checked after every edit: the `lesson-lint`
hooks lint each edited file and send violations back to you. This skill moves a lesson from text to a rule,
and only when a syntax pattern can really check it.

Commands (run from the project root): `npx lesson-lint try <draft>`, `npx lesson-lint add <draft>`,
`npx lesson-lint recipe`, `npx lesson-lint candidates`, `npx lesson-lint scan`, `npx lesson-lint list`, `npx lesson-lint audit`, `npx lesson-lint examples <commit>`.
`npx lesson-lint scan --against <ref>` compares the rules and the baseline with a branch. When it says `WEAKENED`, fix the
code or restore the rule; if the rule change is intended, tell the user that a rule owner has to approve it.

## 1. Decide whether it can be a rule

A rule fits when the lesson bans or requires a concrete code shape:
- an import (`from '@acme/ui'` barrel, `vue` imports a framework auto-imports, a legacy alias like `@/`);
- a call or API (`console.log`, bare `$fetch` in a component, `axios` outside `src/api/`, `new Buffer()`);
- a form (Options API, `export default`, `any`, `v-html`, an empty `catch`);
- a place: the same pattern, but only in some files (`files:` / `ignores:` globs).

It stays text when it is judgement, process or agent behaviour: "don't guess APIs", "minimum code",
"rule of three", "ask before migrations", "read the docs first", anything that needs types or data flow.
Say so to the user in one line and stop. A rule that cannot be precise produces false positives,
and false positives teach agents to work around rules.

To find candidates in existing instruction files (root and nested `CLAUDE.md`/`AGENTS.md`, `.claude/rules/`), project
skills (`.claude/skills/**/SKILL.md`, `.agents/skills/**/SKILL.md`; this skill is skipped) and the local files they
import or link to: `npx lesson-lint candidates` (a heuristic; read each one).

The lesson can also come from a review comment, a failing test or a bug fix. When there is a commit that fixes it,
`npx lesson-lint examples <commit>` lists the lines it removed (candidates for `tests.invalid`) and added (for
`tests.valid`), and the commit to put in `metadata.reference`; for a review comment, put its link there. Keep only
the examples that show the lesson: a fix also changes lines that have nothing to do with it.

## 2. Write a draft

`npx lesson-lint recipe` lists ready-made rules. When one covers the lesson, `npx lesson-lint recipe <name>` copies it to
`.lessons/drafts/` and says what to fill in. Find each `EDIT_ME` value in the project (the comment above it says what it
is), ask the user when you are not sure, and go on with step 3. `try` refuses the draft while a placeholder is left.

Otherwise write `.lessons/drafts/<id>.yml`: an ast-grep rule (https://ast-grep.github.io/reference/yaml.html) plus tests.

```yaml
id: no-ds-barrel-import            # kebab-case, says what is banned
language: TypeScript               # TypeScript | Tsx | JavaScript | Html | Css
message: Import kit components by sub-path, e.g. '@acme/ui/components/Button'.   # what to do instead
note: The root barrel pulls the whole kit into the bundle.                      # why (optional)
severity: error
files: ['src/**']                  # optional, globs from the project root
ignores: ['**/*.test.ts']          # optional
rule:
  kind: import_statement
  has:
    field: source
    regex: "^['\"]@acme/ui['\"]$"
metadata:
  lesson: "Never import from '@acme/ui', use the component sub-path."   # the user's words
  languages: [JavaScript, Tsx]     # optional: run the same rule in more languages
  replacement: "import Button from '@acme/ui/components/Button'"   # optional: what to write instead
  reference: docs/adr/012-ui-kit.md # optional: where the lesson is written down (doc line, ADR, link)
  skill: ui-kit                    # optional: a project skill that covers the lesson
  reason: The barrel pulled 400 kB into the checkout bundle (PR 812).   # why the rule exists; `add` also sets `added`
tests:
  invalid:                         # must match (at least one)
    - import { Button } from '@acme/ui'
  valid:                           # must not match (at least one): include the near misses
    - import Button from '@acme/ui/components/Button'
    - import { theme } from '@acme/ui-theme'
```

- `.vue` files: rules in TypeScript/JavaScript run on each `<script>` block; Html rules run on the whole file.
- Prefer `kind` + `has`/`regex` for imports and `pattern` for calls (`console.$M($$$)` with a `constraints` regex on `M`).
  Use `stopBy: end` with `inside`/`has` when you mean "anywhere inside".
- One match should be one violation: the baseline freezes matches one by one. To ban names imported from a module,
  match each `import_specifier` inside the `import_statement`, not the statement, or `ref` added to a frozen
  `import { computed } from 'vue'` turns the whole statement, `computed` included, into a new violation. Exclude type-only names with `not: {regex: '^type\s'}`.
- Valid examples matter more than invalid ones: add the shapes that look close but are fine.
- ESLint/oxlint export: when `.lessons/config.json` lists `eslint` or `oxlint` (or `try` warns that the rule has no
  selector), add `metadata.selector`: an ESLint selector (ESQuery, https://eslint.org/docs/latest/extend/selectors) on the
  ESTree AST that matches the same nodes, e.g. `"ImportDeclaration[source.value='vue'] > ImportSpecifier[importKind!='type']"`
  or `"CallExpression[callee.object.name='console'][callee.property.name=/^(log|debug)$/]"`. It must report as many times
  as the ast-grep rule on each example: `try` runs both through the project's ESLint and shows any mismatch under `selector`.
  Html and Css rules have no selector; they stay ast-grep only.
- Quote any YAML value that contains ` #` (`note: "imports from vue, #app"`): unquoted, the rest is a comment.
  `try` warns about it in `warnings`.

## 3. Check it

`npx lesson-lint try .lessons/drafts/<id>.yml` prints JSON with a `verdict`:
- `fix-rule`: schema errors, a missing or failing example (both `invalid` and `valid` need at least one), or a
  selector that disagrees with the rule. Fix the draft and try again.
- `no-files`: no file in the project is in the rule's `language`, `files` and `ignores` (`project.eligible: 0`), so
  it checks nothing. Usually `files` or the language is wrong: fix it. `add --source` refuses such a rule.
- `review-matches`: the examples pass and the project already has matches. `project.shown` lists every one.
  Read each and mark it in the draft's `review:` section, by `file:line` or, when every match in a file is the
  same case, by `file`:
  ```yaml
  review:
    src/legacy/api.ts: violation                     # every match in the file
    src/log/logger.ts:12: false positive, our own logger's log method
  ```
  False positives: narrow the rule (`not`, `inside`, `files`, `ignores`), add the case to `valid`, and try again.
  Real old violations: they will be frozen in the baseline, so only new code is held to the rule.
  `project.unreviewed` and `project.falsePositives` must both be 0 before `add --baseline`; it refuses otherwise.
- `ready`: no matches in the `project.eligible` files it checked.

When the output has `eslint`, the project runs ESLint, and the lesson fits one `no-restricted-syntax` entry in its
config (`eslint.entry`, already checked against the draft's examples with the project's ESLint). Its editor and CI
already run that config, so offer the user the choice: the entry in `eslint.config` instead of a lesson-lint rule,
or `add` as usual. If they pick ESLint, add the object to an existing `no-restricted-syntax` list for the same
files (a second entry replaces the first one's options), run the project's ESLint on a file with the invalid code,
and do not run `add`. lesson-lint's hooks, `stats` and `audit` do not see rules in the ESLint config.

## 4. Save it

Ask the user before saving when there are existing matches, and show the count. Then:

```
npx lesson-lint add .lessons/drafts/<id>.yml [--baseline] [--source CLAUDE.md]
```

- `--baseline` freezes the existing matches (`.lessons/baseline.json`), once `review:` marks each as a violation;
  without it `add` refuses a rule with matches.
- `--source FILE` removes the text rule it replaces from that instruction file and lists the rule in the file's
  "Lint-enforced lessons" section. The bullet must hold every word of `metadata.lesson`, so copy the bullet's words
  there; a bullet that says the lesson exactly wins. When two bullets match, nothing changes and `add` lists them:
  pass `FILE:LINE` with the right one. When the bullet says more than the lesson, only the matching sentence goes
  (`source.partial: true`); check `source.removed` in the output. Lines shift after every removal, so a line that
  does not match the lesson is refused. The file changes only after the rule and its tests are saved.
  Once the bullet is gone the diagnostic is all a later session sees: the message plus `replacement`, `reference`
  and `skill` from `metadata`. If it does not say what is wrong, what to write instead and where the lesson came
  from (`try` warns), the bullet stays, the rule is listed next to it, and the output has `source.kept: true` and
  `source.why`. Improve the message and run `add --update --source` again. A rule whose `files` cover one folder
  is listed in that folder's `CLAUDE.md`/`AGENTS.md` if it has one (`source.listedIn`).
- `--update` replaces a rule with the same id.

`add --baseline` and `add --update` ask the user for approval. In Codex a hook refuses them instead: show the user the
matches or the rule change, and give them the command to run in their own terminal. Run each lesson-lint command on its own, not
chained with other commands in one Bash call.

Do not edit `.lessons/rules/`, `.lessons/rule-tests/` or `.lessons/baseline.json` by hand or through the shell: a hook
refuses or restores it, so every change goes through `add` and its tests. The same goes for the files `add` regenerates for ESLint/oxlint
(`.lessons/plugin.mjs`, `.lessons/eslint.config.mjs`, `.lessons/oxlint.json`, `eslint-suppressions.json`).

## 5. Report

One or two lines: the rule id, what it bans, how many old matches were frozen, and which text rule it replaced.
When the hook reports a violation later, fix the code. If the rule is wrong, tell the user; do not work around it.

`npx lesson-lint audit [--days N]` lists rules worth a second look: no catch for N days (default 90), catches
the agent mostly left unfixed, frozen matches that stopped going down, and rules with no `reason`. It changes
nothing; show the list to the user, who decides whether to remove or relax a rule.
