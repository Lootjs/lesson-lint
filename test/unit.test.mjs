import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inScope, matchGlob } from '../src/glob.mjs'
import { sourcesFor, vueScripts } from '../src/files.mjs'
import { matchText, testRule, validateRule } from '../src/rules.mjs'
import { compareBaseline, fingerprint, freeze } from '../src/scan.mjs'
import { grownBy } from '../src/against.mjs'
import { looksLikeCorrection, relPath } from '../src/hooks.mjs'

test('globs', () => {
  assert.ok(matchGlob('src/a/b.ts', 'src/**'))
  assert.ok(matchGlob('src/b.ts', 'src/**/*.ts'))
  assert.ok(matchGlob('a/b/c.test.ts', '*.test.ts'))
  assert.ok(matchGlob('x.vue', '**/*.{vue,ts}'))
  assert.ok(!matchGlob('lib/a.ts', 'src/**'))
  assert.ok(!matchGlob('src/a.tsx', 'src/**/*.ts'))
  assert.ok(matchGlob('src/components/A.vue', './src/components/**'))
  assert.ok(inScope('src/a.ts', {}))
  assert.ok(!inScope('src/a.test.ts', { files: ['src/**'], ignores: ['**/*.test.ts'] }))
})

test('vue: script blocks keep their line and column in the file', () => {
  const vue = '<template>\n  <div/>\n</template>\n<script setup lang="ts">\nimport { ref } from \'vue\'\n</script>\n<script>export default {}</script>\n'
  const s = vueScripts(vue)
  assert.equal(s.length, 2)
  assert.deepEqual([s[0].lang, s[0].line], ['TypeScript', 3])
  assert.deepEqual([s[1].lang, s[1].line, s[1].column], ['JavaScript', 6, 8])
  const r = { id: 'no-vue-import', language: 'TypeScript', message: 'm', rule: { pattern: "import { $$$ } from 'vue'" } }
  const ms = matchText(r, 'A.vue', vue)
  assert.deepEqual(ms.map(m => [m.line, m.column]), [[5, 1]])
  const js = { id: 'no-default', language: 'JavaScript', message: 'm', rule: { pattern: 'export default $X' } }
  assert.deepEqual(matchText(js, 'A.vue', vue).map(m => [m.line, m.column]), [[7, 9]])
  assert.equal(sourcesFor('a.ts', 'x', 'JavaScript').length, 0)
})

test('validateRule reports schema and pattern errors', () => {
  assert.deepEqual(validateRule({ id: 'ok', language: 'TypeScript', message: 'm', rule: { pattern: 'console.log($$$)' } }), [])
  const e = validateRule({ id: 'Bad Id', language: 'Python', rule: { patern: 'x' }, tests: [] })
  assert.ok(e.some(x => x.startsWith('id:')))
  assert.ok(e.some(x => x.startsWith('language:')))
  assert.ok(e.some(x => x.startsWith('message:')))
  assert.ok(e.some(x => x.startsWith('tests: unknown key')))
  const p = validateRule({ id: 'x', language: 'TypeScript', message: 'm', rule: { patern: 'x' } })
  assert.match(p.join(), /unknown field `patern`/)
})

test('testRule: invalid must match, valid must not, examples required', () => {
  const r = { id: 'x', language: 'TypeScript', message: 'm', rule: { pattern: 'console.log($$$)' } }
  assert.ok(testRule(r, { valid: ['logger.info(1)'], invalid: ['console.log(1)'] }).ok)
  const bad = testRule(r, { valid: ['console.log(2)'], invalid: ['console.warn(1)'] })
  assert.deepEqual(bad.failures.map(f => f.kind).sort(), ['invalid', 'valid'])
  assert.equal(testRule(r, { valid: ['x'] }).failures[0].kind, 'missing')
})

test('baseline from an older version (counts): over the count is fresh, at or under is frozen, lower is stale', () => {
  const v = (file, line) => ({ rule: 'r', file, line, text: `x${line}` })
  const { fresh, frozen, stale } = compareBaseline([v('a.ts', 1), v('a.ts', 2), v('b.ts', 1)], { r: { 'a.ts': 1, 'b.ts': 1, 'c.ts': 2 } })
  assert.deepEqual(fresh.map(x => [x.file, x.line, x.allowed]), [['a.ts', 1, 1], ['a.ts', 2, 1]])
  assert.deepEqual(frozen.map(x => x.file), ['b.ts'])
  assert.deepEqual(stale, [{ rule: 'r', file: 'c.ts', allowed: 2, now: 0, keep: 0 }])
  // A partial scan does not call unscanned files stale.
  assert.deepEqual(compareBaseline([], { r: { 'c.ts': 2 } }, ['a.ts']).stale, [])
})

test('baseline fingerprints: a new match is fresh even when an old one left and the count stayed', () => {
  const v = (line, text) => ({ rule: 'r', file: 'a.ts', line, text })
  const b = freeze([v(1, "console.log('old')")])
  assert.deepEqual(b, { r: { 'a.ts': [fingerprint("console.log('old')")] } })
  // The old call replaced, a new one added: same count, but the new one is reported and the old entry is stale.
  const swapped = compareBaseline([v(2, "console.log('new')")], b)
  assert.deepEqual(swapped.fresh.map(x => x.text), ["console.log('new')"])
  assert.deepEqual(swapped.stale, [{ rule: 'r', file: 'a.ts', allowed: 1, now: 0, keep: [] }])
  // Moved to another line, or re-wrapped: still frozen.
  assert.deepEqual(compareBaseline([v(40, "console.log('old')")], b).fresh, [])
  assert.equal(fingerprint("console.log(\n  'old')"), fingerprint("console.log( 'old')"))
  // Identical calls: each fingerprint covers one of them.
  const two = freeze([v(1, 'f()'), v(2, 'f()')])
  assert.equal(compareBaseline([v(1, 'f()'), v(2, 'f()')], two).fresh.length, 0)
  const three = compareBaseline([v(1, 'f()'), v(2, 'f()'), v(9, 'f()')], two)
  assert.deepEqual([three.fresh.length, three.frozen.length], [1, 2])
  const one = compareBaseline([v(5, 'f()')], two)
  assert.deepEqual(one.stale.map(s => [s.allowed, s.now, s.keep.length]), [[2, 1, 1]])
})

test('correction detector (LL-06)', () => {
  const load = f => JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/corrections', f), 'utf8'))
  const score = set => ({
    missed: set.filter(d => d.correction && !looksLikeCorrection(d.text)).map(d => d.text),
    unwanted: set.filter(d => !d.correction && looksLikeCorrection(d.text)).map(d => d.text),
  })
  // tune.json and heldout.json shaped the patterns, so they must pass in full.
  for (const f of ['tune.json', 'heldout.json']) assert.deepEqual(score(load(f)), { missed: [], unwanted: [] }, f)
  // heldout-2.json was measured once after tuning (6/15 missed, 0/15 unwanted); this guards against regressions.
  const fresh = score(load('heldout-2.json'))
  assert.deepEqual(fresh.unwanted, [])
  assert.ok(fresh.missed.length <= 6, fresh.missed.join('\n'))
  assert.ok(!looksLikeCorrection('x'.repeat(1501) + " don't use console.log"), 'long pasted text')
})

test('relPath keeps files inside the project only', () => {
  assert.equal(relPath('/p', '/p/src/a.ts'), 'src/a.ts')
  assert.equal(relPath('/p', 'src/a.ts'), 'src/a.ts')
  assert.equal(relPath('/p', '/other/a.ts'), null)
})

test('removeTextRule refuses a stale line and finds the bullet by the lesson', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { removeTextRule } = await import('../src/draft.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'lesson-lint-md-'))
  try {
    writeFileSync(join(dir, 'AGENTS.md'), '# A\n\n- Keep functions short.\n- Never import from `@acme/ui`,\n  use sub-paths.\n- Do not use `axios` in components.\n')
    assert.throws(() => removeTextRule(dir, 'AGENTS.md:3', 'no-axios', 'Do not use axios in components'), /does not look like the lesson.*AGENTS\.md:6/s)
    assert.throws(() => removeTextRule(dir, 'AGENTS.md:1', 'x'), /not a list item/)
    const r = removeTextRule(dir, 'AGENTS.md', 'no-axios', 'Do not use axios in components', 'Call the service layer, not axios.')
    assert.equal(r.source, 'AGENTS.md:6')
    const r2 = removeTextRule(dir, 'AGENTS.md:5', 'no-ui-barrel', 'Never import from @acme/ui, use sub-paths', 'Import @acme/ui components by sub-path.')
    assert.deepEqual([r2.source, r2.text], ['AGENTS.md:4', 'Never import from `@acme/ui`, use sub-paths.'])
    const md = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    assert.equal(md, '# A\n\n- Keep functions short.\n\n## Lint-enforced lessons\n\nThese lessons are lint rules now (`.lessons/rules/`), checked after every edit; `npx lesson-lint scan` runs them all.\n\n- `no-axios`: Call the service layer, not axios.\n- `no-ui-barrel`: Import @acme/ui components by sub-path.\n')
    assert.throws(() => removeTextRule(dir, 'AGENTS.md', 'z', 'something unrelated entirely here'), /no bullet/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('yamlWarnings catches " #" that cuts a value, not ordinary comments', async () => {
  const { yamlWarnings } = await import('../src/draft.mjs')
  assert.equal(yamlWarnings('note: imports from vue, #app and pinia\n').length, 1)
  assert.equal(yamlWarnings('id: x            # kebab-case\nmessage: ok # fine\nregex: "^#app"\n# comment\n').length, 0)
  assert.equal(yamlWarnings('note: "from vue, #app and pinia"\n  - \'import { x } from #app\'\n').length, 0)
  assert.equal(yamlWarnings('  - import { x } from vue, #app\n').length, 1)
})

test('stats: a catch is fixed when a later edit of the file in the session no longer reports it', async () => {
  const { summarize } = await import('../src/stats.mjs')
  const e = (session, file, flagged, ms = 200) => ({ hook: 'post-tool-use', session, file, flagged, ms })
  const s = summarize([
    e('s1', 'a.vue', { 'no-barrel': 1 }),
    e('s1', 'a.vue', { 'no-barrel': 1 }), // still there: not a second catch
    e('s1', 'b.ts', {}),
    e('s1', 'a.vue', {}), // fixed
    e('s1', 'c.ts', { 'no-barrel': 2, 'no-log': 1 }),
    e('s2', 'c.ts', {}), // another session: does not count as a fix
    { hook: 'stop', session: 's1', flagged: { 'no-log': 1 }, ms: 400 },
    { hook: 'pre-tool-use', denied: true },
    { hook: 'user-prompt-submit', correction: true },
  ])
  assert.deepEqual([s.edits, s.stops, s.denied, s.corrections], [6, 1, 1, 1])
  const barrel = s.rules.find(r => r.rule === 'no-barrel')
  assert.deepEqual([barrel.caught, barrel.fixed, barrel.open, barrel.files], [2, 1, 1, 2])
  const log = s.rules.find(r => r.rule === 'no-log')
  assert.deepEqual([log.caught, log.fixed, log.open, log.atStop], [1, 0, 1, 1])
  assert.equal(s.hookMs.median, 200)
})

test('stats text: the period, a table of catches, the noticed corrections and hook time per hook', async () => {
  const { formatStats, summarize } = await import('../src/stats.mjs')
  assert.match(formatStats(summarize([]), ['a']), /^No hook run is logged yet/)

  const at = d => `2026-12-${d}T10:00:00.000Z`
  const quiet = formatStats(summarize([
    { at: at(15), hook: 'post-tool-use', session: 's1', file: 'a.ts', flagged: {}, ms: 90 },
    { at: at(17), hook: 'stop', session: 's2', flagged: {}, ms: 700 },
    { at: at(17), hook: 'user-prompt-submit', session: 's2', correction: true, text: 'never   use\nmoment', ms: 12 },
  ]), ['no-a', 'no-b'])
  assert.equal(quiet, [
    '2026-12-15 – 2026-12-17: 2 sessions, 1 checked edit, 1 stop check',
    '',
    'Rules: none of 2 caught a new violation.',
    '',
    'Guard: no edit of .lessons/ refused, no file restored after a shell command',
    'Corrections noticed: 1',
    '  2026-12-17  "never use moment"',
    'Hook time, median: after an edit 90 ms, at stop 700 ms, on a prompt 12 ms',
  ].join('\n'))

  const busy = formatStats(summarize([
    { at: at(20), agent: 'claude', hook: 'post-tool-use', session: 's1', file: 'a.ts', flagged: { 'no-log': 1 }, ms: 100 },
    { at: at(20), agent: 'claude', hook: 'post-tool-use', session: 's1', file: 'a.ts', flagged: {}, ms: 120 },
    { at: at(20), agent: 'codex', hook: 'post-tool-use', session: 's9', file: 'b.ts', flagged: { 'no-log': 1 }, ms: 110 },
    { at: at(20), agent: 'codex', hook: 'pre-tool-use', session: 's9', denied: true },
  ]), ['no-log', 'no-a', 'no-b'])
  assert.match(busy, /^2026-12-20: 2 sessions \(claude 1, codex 1\), 3 checked edits, 0 stop checks/)
  assert.ok(busy.includes([
    'Rules: 1 of 3 caught the agent',
    '  rule    caught  fixed  open  at stop  files',
    '  no-log       2      1     1        0      2',
    '  2 other rules caught nothing (lesson-lint audit lists rules quiet for 90 days)',
  ].join('\n')), busy)
  assert.match(busy, /Guard: refused 1 edit of \.lessons\//)
  assert.match(busy, /Corrections noticed: none/)
  assert.match(busy, /after an edit 110 ms \(p95 120\)/)
})

test('LL-28: stats matches a catch and its fix by agent, session, file and rule; old entries are an unknown agent', async () => {
  const { summarize } = await import('../src/stats.mjs')
  const e = (agent, file, flagged) => ({ hook: 'post-tool-use', ...(agent ? { agent } : {}), session: 's1', file, flagged })
  const open = entries => summarize(entries).rules.find(r => r.rule === 'no-log')
  const caught = e('codex', 'a.ts', { 'no-log': 1 })
  // Another agent with the same session id: not a fix.
  assert.deepEqual([open([caught, e('antigravity', 'a.ts', {})]).fixed, open([caught, e('antigravity', 'a.ts', {})]).open], [0, 1])
  const s = open([caught, e('antigravity', 'a.ts', {}), e('codex', 'a.ts', {})])
  assert.deepEqual([s.caught, s.fixed, s.open], [1, 1, 0])
  // A legacy entry without an agent matches legacy entries only.
  const legacy = e(null, 'a.ts', { 'no-log': 1 })
  assert.deepEqual([open([legacy, e('codex', 'a.ts', {})]).fixed, open([legacy, e(null, 'a.ts', {})]).fixed], [0, 1])
  // `src/a|b.ts` is a valid POSIX path: the key must not split it into an extra rule.
  const piped = summarize([e('codex', 'src/a|b.ts', { 'no-log': 1 }), e('antigravity', 'src/a|b.ts', {}), e('codex', 'src/a|b.ts', {})])
  assert.deepEqual(piped.rules.map(r => [r.rule, r.caught, r.fixed, r.open]), [['no-log', 1, 1, 0]])

  // Per-agent counts add up to the rule's totals.
  const mixed = summarize([
    caught, e('claude', 'b.ts', { 'no-log': 2 }), legacy, e('codex', 'a.ts', {}),
    { hook: 'stop', agent: 'claude', session: 's1', flagged: { 'no-log': 1 } }, { hook: 'stop', session: 's9', flagged: { 'no-log': 1 } },
  ]).rules[0]
  assert.deepEqual(Object.keys(mixed.agents).sort(), ['claude', 'codex', 'unknown'])
  for (const f of ['caught', 'fixed', 'open', 'atStop']) {
    assert.equal(Object.values(mixed.agents).reduce((a, x) => a + x[f], 0), mixed[f], f)
  }
  assert.deepEqual(mixed.agents.codex, { caught: 1, fixed: 1, open: 0, atStop: 0 })
  assert.deepEqual(mixed.agents.unknown, { caught: 1, fixed: 0, open: 1, atStop: 1 })
})

test('LL-28: a rotated log with malformed and legacy lines keeps the agent on new entries', async () => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { logHook, readLog, summarize } = await import('../src/stats.mjs')
  const root = mkdtempSync(join(tmpdir(), 'll28-'))
  try {
    mkdirSync(join(root, '.lessons'))
    const old = JSON.stringify({ hook: 'post-tool-use', session: 's1', file: 'a.ts', flagged: { 'no-log': 1 }, pad: 'x'.repeat(200) })
    writeFileSync(join(root, '.lessons', 'hook.log'), `${old}\n{not json\n`.repeat(5000))
    logHook(root, { hook: 'post-tool-use', agent: 'codex', session: 's1', file: 'a.ts', flagged: {} })
    const log = readLog(root)
    assert.ok(log.length < 5000, 'rotated')
    assert.equal(log.at(-1).agent, 'codex')
    assert.ok(log.slice(0, -1).every(l => !l.agent))
    // The codex edit does not fix the legacy catch.
    const s = summarize(log).rules[0]
    assert.deepEqual([s.caught, s.fixed, s.open], [1, 0, 1])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('candidates: on a synthetic CLAUDE.md, code-shape directives are rules and process ones are not', async () => {
  const { candidates } = await import('../src/candidates.mjs')
  const root = new URL('./fixtures/sample/', import.meta.url)
  const dir = fileURLToPath(root)
  const found = candidates(dir)
  // Labels are HTML comments on the bullet's last line; candidates strips comments from the text.
  const lines = readFileSync(join(dir, 'CLAUDE.md'), 'utf8').split('\n')
  const label = c => { for (let i = c.line - 1; i < lines.length; i++) { const m = /rule: (yes|no)/.exec(lines[i]); if (m) return m[1] } }
  assert.ok(found.every(c => !c.text.includes('<!--')))
  assert.ok(!found.some(c => c.text.startsWith("console.log('x')") || c.text.includes('rows are skipped')), 'fences and tables are skipped')
  for (const c of found) assert.equal(c.verdict === 'rule', label(c) === 'yes', `${c.verdict} ${c.score}: ${c.text}`)
  assert.equal(found.filter(c => c.verdict === 'rule').length, 6)
  assert.ok(found.find(c => c.text.includes('axios')).text.includes('src/api/'), 'wrapped bullet is joined')
})

test('shapeWarnings: whole-statement import rules get a hint, specifier rules do not', async () => {
  const { shapeWarnings } = await import('../src/draft.mjs')
  assert.equal(shapeWarnings({ rule: { kind: 'import_statement', has: { field: 'source', regex: 'x' } } }).length, 1)
  assert.equal(shapeWarnings({ rule: { kind: 'import_specifier', inside: { kind: 'import_statement' } } }).length, 0)
  assert.equal(shapeWarnings({ rule: { pattern: 'console.$M($$$)' } }).length, 0)
})

test('removeTextRule keeps what follows the section, nested bullets go with their parent, CRLF stays CRLF', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { removeTextRule } = await import('../src/draft.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'll-sec-'))
  try {
    const md = [
      '# A', '', 'See ## Lint-enforced lessons below.', '',
      '- Never import axios in components; use the api layer.', '  - e.g. `src/api/users.ts`', '- Keep functions short.', '',
      '## Lint-enforced lessons', '', 'Hand-written note.', '', '- `old-rule`: Old message.', '',
      '# Other top', '', 'Important text', '',
    ].join('\r\n')
    writeFileSync(join(dir, 'CLAUDE.md'), md)
    removeTextRule(dir, 'CLAUDE.md', 'no-axios', 'Never import axios in components', 'Use the api layer.')
    const out = readFileSync(join(dir, 'CLAUDE.md'), 'utf8')
    assert.ok(!out.replace(/\r\n/g, '').includes('\n'), 'no bare LF')
    const lines = out.split('\r\n')
    assert.deepEqual(lines, [
      '# A', '', 'See ## Lint-enforced lessons below.', '',
      '- Keep functions short.', '',
      '## Lint-enforced lessons', '', 'Hand-written note.', '', '- `old-rule`: Old message.', '- `no-axios`: Use the api layer.', '',
      '# Other top', '', 'Important text', '',
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('globs: brace alternatives may hold wildcards', () => {
  assert.ok(matchGlob('src/a.vue', '{*.ts,*.vue}'))
  assert.ok(!matchGlob('src/a.js', '{*.ts,*.vue}'))
  assert.ok(matchGlob('src/x/a.ts', 'src/{**/*.ts,b}'))
})

test('vue: a script tag attribute may contain ">"', () => {
  const text = '<template><div/></template>\n<script setup lang="ts" generic="T extends Record<string, any>">\nconst a: T = 1\n</script>\n'
  const [s] = vueScripts(text)
  assert.equal(s.lang, 'TypeScript')
  assert.equal(s.src, '\nconst a: T = 1\n')
  assert.equal(s.line, 1)
})

test('baseline: entries of rules that did not run are not stale', () => {
  const b = { 'off-rule': { 'a.ts': 2 }, live: { 'a.ts': 1 } }
  const { stale } = compareBaseline([], b, undefined, ['live'])
  assert.deepEqual(stale.map(s => s.rule), ['live'])
})

test('globs: a directory pattern covers the files in it', () => {
  assert.ok(matchGlob('src/legacy/a.ts', 'legacy'))
  assert.ok(matchGlob('src/a.ts', 'src/'))
  assert.ok(matchGlob('test/unit/a.spec.ts', 'test'))
  assert.ok(!matchGlob('src/testing.ts', 'test'))
  assert.ok(!matchGlob('src/a.ts', 'lib'))
})

test('removeTextRule drops only the lesson sentence from a bullet that says more', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { removeTextRule } = await import('../src/draft.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'll-part-'))
  try {
    writeFileSync(join(dir, 'CLAUDE.md'), '- Links: `<NuxtLinkLocale :to="{ name }">`; in code `navigateTo(localeRoute({ name }))`.\n  Query-only changes: `router.replace({ query })`. Never concatenate `/${locale}/...`.\n- Other.\n')
    const r = removeTextRule(dir, 'CLAUDE.md:2', 'no-manual-locale-prefix', 'Never concatenate `/${locale}/...`.', 'Use route names.')
    assert.equal(r.partial, true)
    assert.equal(r.text, 'Never concatenate `/${locale}/...`.')
    const md = readFileSync(join(dir, 'CLAUDE.md'), 'utf8')
    assert.ok(md.startsWith('- Links: `<NuxtLinkLocale :to="{ name }">`; in code `navigateTo(localeRoute({ name }))`. Query-only changes: `router.replace({ query })`.\n- Other.\n'), md)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-02: --source picks the bullet that says the lesson, short identifiers included, and refuses a guess', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { removeTextRule } = await import('../src/draft.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'll-02-'))
  const md = file => readFileSync(join(dir, file), 'utf8')
  try {
    // The backlog case: a unique exact match wins, the bullet above it stays.
    writeFileSync(join(dir, 'AGENTS.md'), '# A\n\n- Never use Date.now\n- Never use any\n- Never import fs in components\n')
    const r = removeTextRule(dir, 'AGENTS.md', 'no-any', 'Never use any', 'Use unknown.')
    assert.equal(r.source, 'AGENTS.md:4')
    assert.match(md('AGENTS.md'), /^# A\n\n- Never use Date\.now\n- Never import fs in components\n/)
    // Short identifiers count; filler words do not. No bullet says `path`, so nothing is removed.
    assert.throws(() => removeTextRule(dir, 'AGENTS.md', 'no-path', 'Never import path in components'), /no bullet/)
    assert.throws(() => removeTextRule(dir, 'AGENTS.md:4', 'no-path', 'Never import path in components'), /does not look like the lesson/)

    // Ambiguous: two bullets hold all of the lesson's words, neither says it exactly. The file stays as it is.
    writeFileSync(join(dir, 'CLAUDE.md'), '- Avoid `any` in services.\n- No `any` in tests either.\n')
    assert.throws(() => removeTextRule(dir, 'CLAUDE.md', 'no-any', 'Never use any'), /2 bullets in CLAUDE\.md match the lesson equally.*CLAUDE\.md:1: Avoid `any` in services\..*CLAUDE\.md:2: No `any` in tests either\./s)
    assert.equal(md('CLAUDE.md'), '- Avoid `any` in services.\n- No `any` in tests either.\n')

    // A stale line: refused with the candidates, the file unchanged.
    writeFileSync(join(dir, 'RULES.md'), '- Never use Date.now\n- Keep it short.\n- Never use any\n')
    assert.throws(() => removeTextRule(dir, 'RULES.md:1', 'no-any', 'Never use any'), /RULES\.md:1 does not look like the lesson.*RULES\.md:3: Never use any/s)
    assert.equal(md('RULES.md'), '- Never use Date.now\n- Keep it short.\n- Never use any\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-02: --source keeps nested instructions, other sentences and CRLF', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { removeTextRule } = await import('../src/draft.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'll-02-'))
  try {
    writeFileSync(join(dir, 'AGENTS.md'), ['- Code rules:', '  - Never use Date.now', '  - Never use any. Prefer `unknown` at boundaries.', '  - Keep files small', '- Run tests.', ''].join('\r\n'))
    const r = removeTextRule(dir, 'AGENTS.md', 'no-any', 'Never use any', 'Use unknown.')
    assert.deepEqual([r.source, r.text, r.partial], ['AGENTS.md:3', 'Never use any.', true])
    const lines = readFileSync(join(dir, 'AGENTS.md'), 'utf8').split('\r\n')
    assert.deepEqual(lines.slice(0, 5), ['- Code rules:', '  - Never use Date.now', '  - Prefer `unknown` at boundaries.', '  - Keep files small', '- Run tests.'])
    assert.ok(!lines.some(l => l.includes('\n')), 'no bare LF')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-05: candidates reads project skills in both trees, skips lesson-lint\'s skill, front matter and fences', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { candidates } = await import('../src/candidates.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'll-05-'))
  const put = (f, text) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text) }
  const own = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills/lesson-to-rule/SKILL.md'), 'utf8')
  try {
    put('CLAUDE.md', '- Never use `eval()` in templates.\n')
    put('.claude/skills/ui-kit/SKILL.md', [
      '---', 'name: ui-kit', 'description: Use when building UI. Never skip it; always read it first.', '---', '',
      '# UI kit', '',
      '- Never import from `@acme/ui`; use the sub-path `@acme/ui/components/X`.',
      '- Always run `pnpm test` before you commit.',
      '', '```ts', "// Never `from '@acme/ui'`", '```', '',
    ].join('\n'))
    put('.agents/skills/api/client/SKILL.md', '# API\r\n\r\n- Do not use `axios`; call `$fetch` instead.\r\n')
    put('.claude/skills/lesson-to-rule/SKILL.md', own)
    put('.agents/skills/renamed/SKILL.md', own)
    put('.claude/skills/ui-kit/reference.md', '- Never use `document.write()`.\n')

    const found = candidates(dir)
    const at = found.map(c => `${c.file}:${c.line}`).sort()
    assert.deepEqual(at, ['.agents/skills/api/client/SKILL.md:3', '.claude/skills/ui-kit/SKILL.md:8', '.claude/skills/ui-kit/SKILL.md:9', 'CLAUDE.md:1'])
    const by = f => found.find(c => `${c.file}:${c.line}` === f)
    assert.equal(by('.claude/skills/ui-kit/SKILL.md:8').verdict, 'rule')
    assert.equal(by('.agents/skills/api/client/SKILL.md:3').verdict, 'rule')
    // Process instructions stay prose.
    assert.equal(by('.claude/skills/ui-kit/SKILL.md:9').verdict, 'text')
    // Explicit paths still win over discovery.
    assert.deepEqual(candidates(dir, ['CLAUDE.md']).map(c => c.file), ['CLAUDE.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-17: candidates follows imports and local links, and reads .claude/rules and nested instruction files', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { candidates } = await import('../src/candidates.mjs')
  const base = mkdtempSync(join(tmpdir(), 'll-17-'))
  const dir = join(base, 'repo')
  const put = (f, text) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text) }
  try {
    put('CLAUDE.md', [
      '@AGENTS.md', 'Details: @docs/imported.md.', '',
      'See [the rules](docs/index.md#rules "Rules"), [outside](../outside.md), [site](https://example.com/x.md) and [gone](docs/gone.md).',
      'Not imports: `@docs/span.md`, me@docs/mail.md', '',
      '```', '@docs/fenced.md', '[x](docs/fenced.md)', '```', '',
      '[dep](node_modules/dep/rules.md)',
    ].join('\n'))
    put('AGENTS.md', '- Never use `agents()`.\n')
    put('docs/imported.md', '# Imported\n\n- Never use `imported()`.\n')
    // An index: links relative to itself, a link with an encoded space, and a cycle.
    put('docs/index.md', '[code](rules/my%20code.md) [back](../CLAUDE.md) [self](index.md)\n')
    put('docs/rules/my code.md', '- Never use `linked()`.\r\n')
    for (const f of ['span', 'mail', 'fenced', 'unlinked']) put(`docs/${f}.md`, '- Never use `wrong()`.\n')
    put('../outside.md', '- Never use `outside()`.\n')
    put('node_modules/dep/rules.md', '- Never use `dep()`.\n')
    put('node_modules/dep/CLAUDE.md', '- Never use `dep()`.\n')
    put('.claude/rules/api/http.md', '---\npaths: ["src/**"]\n---\n- Never use `rules()`.\n')
    put('packages/ui/CLAUDE.md', '- Never use `nested()`.\n')

    const found = candidates(dir)
    assert.deepEqual(found.map(c => `${c.file}:${c.line}`).sort(), [
      '.claude/rules/api/http.md:4', 'AGENTS.md:1', 'docs/imported.md:3', 'docs/rules/my code.md:1', 'packages/ui/CLAUDE.md:1',
    ])
    assert.ok(found.every(c => c.verdict === 'rule'))
    // Which file led there; nothing for a file found by its own name.
    const via = Object.fromEntries(found.map(c => [c.file, c.via]))
    assert.equal(via['docs/rules/my code.md'], 'docs/index.md')
    assert.equal(via['docs/imported.md'], 'CLAUDE.md')
    assert.equal(via['packages/ui/CLAUDE.md'], undefined)
    // Explicit paths are read alone.
    assert.deepEqual(candidates(dir, ['docs/index.md']), [])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('LL-11: messageGaps and diagnostic', async () => {
  const { diagnostic, messageGaps } = await import('../src/rules.mjs')
  assert.equal(messageGaps({ message: 'Forbidden' }).length, 3)
  assert.deepEqual(messageGaps({ message: 'Forbidden', metadata: { lesson: 'x' } }).map(g => g.split(':')[0]), ['what is wrong', 'what to write instead'])
  assert.deepEqual(messageGaps({ message: 'Use the logger, not console.log', metadata: { lesson: 'x' } }), [])
  assert.deepEqual(messageGaps({ message: 'Setting innerHTML runs untrusted markup', metadata: { replacement: 'textContent', skill: 'security' } }), [])
  assert.deepEqual(messageGaps({ message: 'Не импортируй из корня пакета, бери подпути', metadata: { reference: 'ADR-7' } }), [])
  assert.equal(diagnostic({ message: 'No moment.', metadata: { replacement: 'dayjs.', reference: 'ADR-3', skill: 'dates' } }), 'No moment. Instead: dayjs. See ADR-3. Load skill: dates.')
  assert.equal(diagnostic({ message: 'Use dayjs (ADR-3)', metadata: { replacement: 'dayjs', reference: 'ADR-3' } }), 'Use dayjs (ADR-3)')
})

test('LL-15: auditRules finds quiet, worked-around, stuck and unexplained rules', async () => {
  const { auditRules } = await import('../src/audit.mjs')
  const now = new Date('2026-12-01T00:00:00Z')
  const at = d => new Date(`2026-${d}T12:00:00Z`).toISOString()
  const edit = (d, session, file, flagged) => ({ at: at(d), hook: 'post-tool-use', session, file, flagged })
  const log = [
    { at: at('06-01'), hook: 'stop', flagged: {} },
    // old-quiet: caught once in July, not in the last 90 days.
    edit('07-01', 's1', 'a.ts', { 'old-quiet': 1 }), edit('07-01', 's1', 'a.ts', {}),
    // ignored: caught in 4 sessions, fixed in one.
    ...['s2', 's3', 's4'].map(s => edit('11-20', s, 'b.ts', { ignored: 1 })),
    edit('11-21', 's5', 'c.ts', { ignored: 1 }), edit('11-21', 's5', 'c.ts', {}),
    // fine: caught and fixed recently.
    edit('11-25', 's6', 'd.ts', { fine: 1 }), edit('11-25', 's6', 'd.ts', {}),
  ]
  const rule = (id, metadata = {}) => ({ id, metadata: { reason: 'r', ...metadata }, errors: [] })
  const rules = [
    rule('old-quiet', { added: '2026-05-01' }),
    rule('new-quiet', { added: '2026-11-20' }),
    rule('ignored', { added: '2026-05-01' }),
    rule('fine', { added: '2026-05-01' }),
    rule('stuck', { added: '2026-05-01' }),
    { id: 'no-why', metadata: { added: '2026-11-30' }, errors: [] },
    { id: 'note-why', note: 'explained', metadata: { added: '2026-11-30' }, errors: [] },
  ]
  const a = auditRules({
    rules, log, now, days: 90,
    baselineNow: { stuck: { 'x.ts': ['a', 'b'] }, fine: { 'y.ts': ['a'] } },
    baselineThen: { stuck: { 'x.ts': ['a', 'b'] }, fine: { 'y.ts': ['a', 'b', 'c'] } },
  })
  const kinds = Object.fromEntries(a.rules.map(r => [r.id, r.findings.map(f => f.split(':')[0])]))
  // stuck has no catch either, but was added long ago: quiet too.
  assert.deepEqual(kinds, { 'old-quiet': ['quiet'], 'new-quiet': [], ignored: ['worked around'], fine: [], stuck: ['quiet', 'stuck'], 'no-why': ['no reason'], 'note-why': [] })
  assert.equal(a.rules.find(r => r.id === 'old-quiet').lastCaught, at('07-01'))
  // LL-28: entries that name no agent are `unknown`; named agents get their own counts, which add up to the totals.
  assert.deepEqual(a.rules.find(r => r.id === 'ignored').agents, { unknown: { caught: 4, fixed: 1 } })
  const byAgent = auditRules({
    rules, now, days: 90, baselineNow: {}, baselineThen: null,
    log: [{ ...edit('11-20', 's7', 'e.ts', { fine: 1 }), agent: 'codex' }, { ...edit('11-20', 's7', 'e.ts', {}), agent: 'codex' },
      { ...edit('11-21', 's7', 'e.ts', { fine: 1 }), agent: 'antigravity' }],
  }).rules.find(r => r.id === 'fine')
  assert.deepEqual([byAgent.caught, byAgent.fixed, byAgent.agents], [2, 1, { codex: { caught: 1, fixed: 1 }, antigravity: { caught: 1, fixed: 0 } }])

  // A log younger than the window says nothing about quiet rules; no baseline history says nothing about stuck ones.
  const young = auditRules({ rules, log: log.slice(3), now, days: 90, baselineNow: { stuck: { 'x.ts': ['a'] } }, baselineThen: null })
  assert.ok(young.rules.every(r => !r.findings.some(f => /^(quiet|stuck)/.test(f))))
})

test('LL-29: the detector gives the recorded answer and keys for every labelled prompt', async () => {
  const { detectCorrection, looksLikeCorrection, correctionKeys } = await import('../src/corrections.mjs')
  // Recorded before detection moved out of hooks.mjs. Only a change meant to alter detection (LL-31) updates it.
  const snapshot = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'corrections', 'detector-snapshot.json'), 'utf8'))
  for (const [set, rows] of Object.entries(snapshot)) {
    const texts = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'corrections', set), 'utf8')).map(d => d.text)
    assert.deepEqual(rows.map(r => r[0]), texts, `${set} changed: record the snapshot again`)
    for (const [text, correction, keys] of rows) {
      assert.deepEqual([looksLikeCorrection(text), correctionKeys(text)], [correction, keys], text)
      assert.deepEqual(detectCorrection(text), { correction, keys: correction ? keys : [] }, text)
    }
  }
})

test('LL-31: more corrections in both languages, and the near misses that mention the same things stay quiet', async () => {
  const { looksLikeCorrection } = await import('../src/corrections.mjs')
  const corrections = [
    "don't rely on window.location here", 'Prefer `type` over `interface`', 'always `import type`, never a plain import for types',
    'again with console.log...', 'never export useState setters from hooks', 'никаких console.log в проде', 'никаких `as any`',
    'сколько можно — никаких default export',
  ]
  const ordinary = [
    // the same verbs about process, not code
    "don't commit yet", 'never commit on friday', 'never ship on fridays', "don't throw it away, keep the draft",
    'ok, stop relying on me for reviews', 'prefer the staging env over prod for now', 'again with the flaky test',
    // questions, pasted code and requests that mention the same APIs
    'Should I prefer cn() over clsx?', 'do we always use t() and never raw strings?', 'again with useEffect?',
    'посмотри лог:\n```\nnever commit .only\n```', 'fix the bug where we always call fetch() and never cache',
    'никаких проблем, всё работает', 'никаких изменений в API пока', 'никаких any? а где тогда типы взять',
  ]
  for (const t of corrections) assert.equal(looksLikeCorrection(t), true, t)
  for (const t of ordinary) assert.equal(looksLikeCorrection(t), false, t)
})

test('LL-29: history, rule coverage and the hint are separate pure functions', async () => {
  const { correctionHint, earlierCorrections, uncoveredKeys } = await import('../src/corrections.mjs')
  const c = (session, text, keys, agent) => ({ hook: 'user-prompt-submit', correction: true, session, text, keys, at: '2026-12-01T10:00:00Z', ...(agent ? { agent } : {}) })
  const log = [c('s1', 'no console.log', ['console.log'], 'claude'), { hook: 'stop' }, c('s2', 'stop using axios', ['axios']), c('s3', 'never console.log', ['console.log'], 'codex')]
  const now = { agent: 'claude', session: 's1', keys: ['console.log'] }
  assert.deepEqual(earlierCorrections(log, now).map(e => e.text), ['never console.log'])
  assert.deepEqual(earlierCorrections(log, { ...now, agent: 'codex', session: 's1' }).map(e => e.text), ['never console.log', 'no console.log'])
  // A legacy entry with the same id is never another session.
  assert.deepEqual(earlierCorrections(log, { agent: 'codex', session: 's2', keys: ['axios'] }), [])

  assert.deepEqual(uncoveredKeys('id: no-console-log\nrule:\n  pattern: console.log($$$)\n', ['console.log', 'axios']), ['axios'])

  assert.doesNotMatch(correctionHint('no axios'), /earlier session/)
  const hint = correctionHint('no axios\n here', { at: '2026-12-01T10:00:00Z', text: 'stop using axios', shared: ['axios'] })
  assert.match(hint, /^lesson-lint: this message may correct/)
  assert.match(hint, /earlier session too \(2026-12-01\): "stop using axios"; now: "no axios here"\. No saved rule mentions `axios`\./)
})

test('hooks and adapters import nothing outside Node and their own modules statically', () => {
  // As a Claude Code plugin there is no node_modules: napi and yaml are reached only through engine().
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
  const seen = new Set(), todo = ['hooks.mjs', 'agents.mjs']
  while (todo.length) {
    const file = todo.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const text = readFileSync(join(src, file), 'utf8')
    for (const m of text.matchAll(/^(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      if (m[1].startsWith('node:')) continue
      assert.match(m[1], /^\.\/[\w-]+\.mjs$/, `${file} imports ${m[1]} statically`)
      todo.push(m[1].slice(2))
    }
  }
  assert.deepEqual([...seen].sort(), ['agents.mjs', 'corrections.mjs', 'files.mjs', 'guard.mjs', 'hooks.mjs', 'turn.mjs'])
})

test('LL-13: correctionKeys', async () => {
  const { correctionKeys } = await import('../src/hooks.mjs')
  assert.deepEqual(correctionKeys("don't use console.log here, use the logger"), ['console.log'])
  assert.deepEqual(correctionKeys('У нас console.log запрещён'), ['console.log'])
  assert.deepEqual(correctionKeys('не используй axios напрямую'), ['axios'])
  assert.deepEqual(correctionKeys('use $fetch instead of axios'), ['$fetch', 'axios'])
  assert.deepEqual(correctionKeys('no `any` in types'), ['any'])
  assert.deepEqual(correctionKeys('see\n```\nfoo.bar()\n```'), [])
})

test('LL-14: diffExamples turns a fix into invalid and valid examples', async () => {
  const { diffExamples } = await import('../src/examples.mjs')
  const diff = [
    'diff --git a/src/api.ts b/src/api.ts', '--- a/src/api.ts', '+++ b/src/api.ts',
    '@@ -3,2 +3,2 @@',
    '-    const r = await axios.get(url)',
    '-    // old comment',
    '+    const r = await apiClient.get(url)',
    '@@ -9 +9,0 @@', '-console.log(r)',
    'diff --git a/README.md b/README.md', '--- a/README.md', '+++ b/README.md', '@@ -1 +1 @@', '-old', '+new',
    'diff --git a/src/new.vue b/src/new.vue', '--- /dev/null', '+++ b/src/new.vue', '@@ -0,0 +1 @@', '+<template><div/></template>',
  ].join('\n')
  assert.deepEqual(diffExamples(diff), [
    { file: 'src/api.ts', language: 'TypeScript', invalid: ['const r = await axios.get(url)', 'console.log(r)'], valid: ['const r = await apiClient.get(url)'] },
    { file: 'src/new.vue', language: 'Html', invalid: [], valid: ['<template><div/></template>'] },
  ])
})

test('LL-24: grownBy compares fingerprints one by one and counts by size', () => {
  assert.equal(grownBy(['a', 'b'], ['a']), 0)
  assert.equal(grownBy(['a', 'b'], ['a', 'c']), 1) // the size stayed, but a new violation is frozen
  assert.equal(grownBy(['a'], ['a', 'a']), 1)
  assert.equal(grownBy(undefined, ['a']), 1)
  assert.equal(grownBy(2, ['a', 'b']), 0) // converted by baseline --prune
  assert.equal(grownBy(2, 3), 1)
  assert.equal(grownBy(undefined, 2), 2)
})
