# Recipe: stop the agent inventing API responses in MSW tests

The test is green and the real API call fails, because the agent wrote both the code and the mocked response from the
same guess. This rule reports a response typed straight into `HttpResponse.json(...)` and tells the agent to use a
recorded one or ask you for access.

It runs in [lesson-lint](../../README.md), which checks each file a coding agent (Claude Code, Codex, Antigravity) edits:

```sh
npm i -D lesson-lint
npx lesson-lint init          # for other agents: --agent codex or --agent antigravity
```

Then take the recipe as a draft and replace the `EDIT_ME` placeholders with your APIs. `try` and `add` refuse the draft
until they are gone:

```sh
npx lesson-lint recipe msw-inline-response
```

The command needs lesson-lint 0.2.0. With an older version, save this as `.lessons/drafts/msw-inline-response.yml` yourself:

```yaml
id: msw-inline-response
language: TypeScript
message: Do not write an external API's response by hand in an MSW handler. Import a recorded response instead. If there is no recording, record one with a test account, or ask the user for access.
# warning: the hooks still report it to the agent, but `lesson-lint scan` in CI does not fail on it.
severity: warning
# Where tests and mocks usually live; change it if yours are elsewhere.
files: ['**/*.test.ts', '**/*.spec.ts', '**/*.e2e.ts', '**/test/**/*.ts', '**/tests/**/*.ts', '**/mocks/**/*.ts']
# Not caught: a response in a variable (HttpResponse.json(user)), invented JSON in a fixture file, bodies with
# calls or parameters, single-field bodies.
rule:
  all:
    # The response body: an object or array literal with at least one literal value.
    - any: [{ kind: object }, { kind: array }]
    - nthChild: 1
    - has:
        stopBy: end
        any: [{ kind: string }, { kind: number }, { kind: 'true' }, { kind: 'false' }]
    # Two fields or more: skips acknowledgements such as { success: true }.
    - has: { stopBy: end, kind: pair, nthChild: 2 }
    # No calls, parameters or variables. UPPER_CASE constants are allowed.
    - not:
        has:
          stopBy: end
          any:
            - { kind: call_expression }
            - { kind: shorthand_property_identifier }
            - { kind: identifier, regex: '[a-z]' }
    - inside:
        kind: arguments
        inside:
          kind: call_expression
          has: { field: function, regex: '^HttpResponse\.json$' }
    # Error replies are usually written by hand on purpose: skip any status that is not a literal 2xx.
    - not:
        precedes:
          stopBy: end
          kind: object
          has:
            any:
              - { kind: pair, regex: '^status:', not: { regex: '^status:\s*2\d\d$' } }
              - { kind: shorthand_property_identifier, regex: '^status$' }
    - inside:
        stopBy: end
        kind: call_expression
        all:
          - has: { field: function, regex: '^http\.(get|post|put|patch|delete|all)$' }
          - has:
              field: arguments
              has:
                nthChild: 1
                # Your external APIs: the hosts, such as api\.stripe\.com, and the constants that hold their URLs, such
                # as STRIPE_API_URL, separated by |. Remove a placeholder you don't need, with its |. Keep the example
                # entries: the tests below use them.
                regex: 'https://(api\.example\.com|EDIT_ME_HOST)|\b(EXAMPLE_API_URL|EDIT_ME_CONSTANT)\b'
metadata:
  origin: lesson-lint recipe msw-inline-response
  languages: [Tsx, JavaScript]
  lesson: Do not invent the response of an external API in a test; take it from a recorded one.
  reason: The same model writes the code and the mock from one assumption, so the test passes while the real API call fails.
tests:
  invalid:
    - "http.get('https://api.example.com/users/:id', () => HttpResponse.json({ id: 1, name: 'A' }))"
    - "http.get(`${EXAMPLE_API_URL}/users`, async () => { return HttpResponse.json([{ id: 1, name: 'A' }]) })"
    - "http.post('https://api.example.com/users', () => HttpResponse.json({ id: 1, name: 'A' }, { status: 201 }))"
  valid:
    - "http.get('https://api.example.com/users/:id', () => HttpResponse.json(recordedUser))"
    - "http.get('https://api.example.com/users/:id', ({ params }) => HttpResponse.json({ id: params.id, name: 'A' }))"
    - "http.get('https://api.example.com/users', () => HttpResponse.json({ ok: true, result: getUsers() }))"
    - "http.post('https://api.example.com/refresh', () => HttpResponse.json({ success: true }))"
    - "http.get('https://api.example.com/users/:id', () => HttpResponse.json({ code: 'x', message: 'y' }, { status: 404 }))"
    - "http.get('https://api.example.com/users/:id', () => HttpResponse.json({ code: 'x', message: 'y' }, { status }))"
    - "http.get('https://api.example.com/users/:id', () => HttpResponse.error())"
    - "http.get('/api/users', () => HttpResponse.json({ id: 1, name: 'A' }))"
```

Then check it on your project and save it:

```sh
npx lesson-lint try .lessons/drafts/msw-inline-response.yml   # lists every match in the project
npx lesson-lint add .lessons/drafts/msw-inline-response.yml
```

If your tests already have such responses, mark each match in the draft's `review:` section and run `add --baseline`.
The old ones are frozen and only new ones are reported. Your agent can do this with the `lesson-to-rule` skill.

## What it does not catch

It sees how the code is written, not where the data came from.

- **A response in a variable.** `HttpResponse.json(user)` passes, even when `user` is typed by hand a few lines above.
  In one of the projects below that was the more common form: 29 responses, against 17 matches.
- **Invented JSON in a fixture file,** and a recording that is out of date.
- **Bodies with calls or parameters,** such as `{ id: params.id, status: 'active' }`. Most of these are stateful mocks
  that one recording can't replace.
- **SDK mocks** (`vi.mock`, `jest.mock`) and `new HttpResponse(...)`.

Expect some false positives: errors sent with status 200 (`{ ok: false, error: '...' }`, as Slack does) and tests that
change a response on purpose, for example to check a cache. If an API has an emulator, such as
[vercel-labs/emulate](https://github.com/vercel-labs/emulate), use that instead: it also checks sequences of calls.

## How it did on open projects

Matches on 2027-01-01, with the hosts set for each project. One reader labelled them from the code, without calling
the real APIs, so "typed by hand" does not mean "wrong".

| project | matches | clear false positives |
|---|---|---|
| [moneymatter](https://github.com/letehaha/moneymatter) (the rule was tuned on it) | 22 | 5 |
| [Comfy-PR](https://github.com/Comfy-Org/Comfy-PR) | 17 | 4, or 8 if label lists that are the test's own scenario count too |
| [mcp-server-cloudflare](https://github.com/cloudflare/mcp-server-cloudflare) | 13 | 0 |
