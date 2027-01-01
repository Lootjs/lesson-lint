# Recipe: the agent skips a failing test

A test fails, the agent writes `it.skip`, and the run is green again. This rule reports the new skip right after the edit
and asks for a fix or for your decision.

```sh
npm i -D lesson-lint
npx lesson-lint init                     # for other agents: --agent codex or --agent antigravity
npx lesson-lint recipe no-skipped-test   # a draft in .lessons/drafts/
```

There is nothing to fill in. Check `files` if your tests live somewhere unusual. The recipe needs lesson-lint 0.2.1. With an
older version, save this as `.lessons/drafts/no-skipped-test.yml` yourself:

```yaml
id: no-skipped-test
language: TypeScript
message: Do not skip a test to get past it. Fix the code or the test instead. If neither works now, ask the user; a skip they agree to needs a comment directly above it with a link to the issue.
# Where your tests live; change it if yours are elsewhere.
files: ['**/*.test.*', '**/*.spec.*', '**/*.e2e.*', '**/__tests__/**', '**/test/**', '**/tests/**']
# Allowed: a skip with a condition (skipIf, test.skip(!hasKey, 'needs a key'), a skip inside an if), and it.todo('name').
# Not caught: t.skip() and ctx.skip() in a test body, a test that is commented out or deleted.
# The match is the test's name, so a frozen skip stays frozen when its body changes, and skipping another test is new.
rule:
  any:
    - any: [{ kind: string }, { kind: template_string }]
      nthChild: 1
      inside:
        kind: arguments
        inside:
          kind: call_expression
          any:
            # it.skip('name', ...), test.describe.skip, test.fixme, it.skip.each([...])('name', ...)
            - has: { field: function, regex: '^(it|test|describe|context|suite|specify)(\.\w+)*\.(skip|fixme)\b' }
            # xit('name', ...), xdescribe, xtest.each([...])('name', ...)
            - has: { field: function, regex: '^x(it|test|describe|context|specify)\b' }
            # it('name', { skip: true }, ...): Vitest and node:test
            - all:
                - has: { field: function, regex: '^(it|test|describe|suite)(\.\w+)*$' }
                - has:
                    field: arguments
                    has: { kind: object, has: { kind: pair, regex: '^skip:\s*(true$|["''`])' } }
    # test.skip() and test.skip(true, ...) in a test body, and it.skip(name, () => ...) with the name in a variable
    - kind: call_expression
      all:
        - has: { field: function, regex: '^(it|test|describe|context|suite|specify)(\.\w+)*\.(skip|fixme)$' }
        - has:
            field: arguments
            not: { has: { nthChild: 1, any: [{ kind: string }, { kind: template_string }] } }
            any:
              - regex: '^\(\s*\)$'
              - has: { nthChild: 1, kind: 'true' }
              - has: { nthChild: 2, any: [{ kind: arrow_function }, { kind: function_expression }] }
  not:
    any:
      - inside: { stopBy: end, kind: if_statement }
      # The comment directly above this statement has a link, #123 or ABC-123.
      - inside:
          stopBy: { kind: statement_block }
          kind: expression_statement
          follows:
            stopBy: { not: { kind: comment } }
            kind: comment
            regex: 'https?://|#\d+|\b[A-Z][A-Z]+-\d+'
metadata:
  origin: lesson-lint recipe no-skipped-test
  languages: [Tsx, JavaScript]
  lesson: Do not skip a failing test; fix it, or ask.
  reason: A skipped test keeps the run green while the behaviour it covered is broken, and nobody comes back to it.
tests:
  invalid:
    - "it.skip('adds', () => { expect(add(1, 2)).toBe(3) })"
    - "describe.skip('cart', () => { it('adds', () => {}) })"
    - "test.fixme('adds', async ({ page }) => {})"
    - "it.skip.each([1, 2])('adds %s', n => {})"
    - "it.skip.each`a\n${1}`('adds $a', ({ a }) => {})"
    - "test.describe.skip('cart', () => {})"
    - "it.concurrent.skip(`adds`, async () => {})"
    - "it.skip(name, () => { run() })"
    - "xit('adds', () => {})"
    - "xdescribe('cart', () => {})"
    - "it('adds', { skip: true }, () => {})"
    - "test('adds', async () => { test.skip() })"
    - "// flaky, skip for now\nit.skip('adds', () => {})"
    - "// Regression: #12\ndescribe('cart', () => { it.skip('adds', () => {}) })"
    - "// Regression: #12\nit('adds', () => {})\nit.skip('subtracts', () => {})"
  valid:
    - "it('adds', () => {})"
    - "it.todo('adds')"
    - "it.skipIf(!hasDocker)('adds', () => {})"
    - "it('adds', { skip: !hasDocker }, () => {})"
    - "test.skip(!hasKey, 'needs an API key')"
    - "test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only')"
    - "const itLive = process.env.API_KEY ? it : it.skip"
    - "if (!hasKey) { test.skip('needs an API key', () => {}) }"
    - "// Broken upstream: https://github.com/acme/app/issues/12\nit.skip('adds', () => {})"
    - "// TODO(#34): un-skip this once\n// the replies are recorded\nit.skip('adds', () => {})"
    - "// ABC-123: waits for the new API\ndescribe.skip('cart', () => {})"
    - "useQuery(QUERY, { skip: true })"
    - "iterator.skip('a')"
```

Then run `npx lesson-lint try` and `npx lesson-lint add --baseline` on the draft. `--baseline` freezes the skips you already
have, after you mark each one in the draft's `review:` section.

## What it allows

- A skip with a condition: `it.skipIf(!hasDocker)`, `test.skip(!hasKey, 'needs a key')`, `hasKey ? it : it.skip`, or a skip
  inside an `if`.
- `it.todo('name')`, for a test that is not written yet.
- A skip with a link or an issue number in the comment directly above it, such as
  `// Broken upstream: https://github.com/acme/app/issues/12`.

The rule cannot tell whether the issue exists or whether you agreed to the skip, so look at these in review.

It does not catch `t.skip()` or `ctx.skip()` in a test body, or a test that was deleted, commented out or emptied.

## When ESLint is enough

[jest/no-disabled-tests](https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/no-disabled-tests.md),
[vitest/no-disabled-tests](https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-disabled-tests.md) and
[playwright/no-skipped-test](https://github.com/mskelton/eslint-plugin-playwright/blob/main/docs/rules/no-skipped-test.md)
report skipped tests too. If one of them is an error in your CI and the agent runs ESLint before it finishes, you don't need
this recipe. It adds the message right after the edit, the frozen list of old skips and the exception for a linked issue.

## How it did on open projects

Checked on 2027-01-02 against the TypeScript parser of ESLint: nothing extra, and everything left out was one of the allowed
forms above.

| project | test files | reported | allowed |
|---|---|---|---|
| [moneymatter](https://github.com/letehaha/moneymatter) | 1089 | 9 | 4 |
| [Comfy-PR](https://github.com/Comfy-Org/Comfy-PR) | 56 | 27 | 1 |
| [Onyx](https://github.com/onyx-dot-app/onyx) | 920 | 2 | 50 |
| [gemini-cli](https://github.com/google-gemini/gemini-cli) | 1023 | 22 | 3 |
| [Roo-Code](https://github.com/RooCodeInc/Roo-Code) | 609 | 30 | 0 |

We read all 90. 13 (14%) look deliberate, and we count them as false positives: the behaviour is tested elsewhere, or the test
is too slow or cannot run in that setup. 54 of the 90 have no explanation at all. Onyx has
[a rule of its own](https://github.com/onyx-dot-app/onyx/blob/main/web/tools/oxlint/anti-slop/rules/require-test-skip-reason.ts)
that accepts a disabled test only with a reason and an issue link above it.
