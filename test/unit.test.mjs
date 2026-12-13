import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inScope, matchGlob } from '../src/glob.mjs'
import { sourcesFor, vueScripts } from '../src/files.mjs'
import { matchText, testRule, validateRule } from '../src/rules.mjs'
import { compareBaseline } from '../src/scan.mjs'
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

test('baseline: over the count is fresh, at or under is frozen, lower is stale', () => {
  const v = (file, line) => ({ rule: 'r', file, line })
  const { fresh, frozen, stale } = compareBaseline([v('a.ts', 1), v('a.ts', 2), v('b.ts', 1)], { r: { 'a.ts': 1, 'b.ts': 1, 'c.ts': 2 } })
  assert.deepEqual(fresh.map(x => [x.file, x.line, x.allowed]), [['a.ts', 1, 1], ['a.ts', 2, 1]])
  assert.deepEqual(frozen.map(x => x.file), ['b.ts'])
  assert.deepEqual(stale, [{ rule: 'r', file: 'c.ts', allowed: 2, now: 0 }])
  // A partial scan does not call unscanned files stale.
  assert.deepEqual(compareBaseline([], { r: { 'c.ts': 2 } }, ['a.ts']).stale, [])
})

test('correction detector', () => {
  const yes = [
    "don't use console.log here, use the logger",
    'Never import from the barrel',
    'use $fetch instead of axios',
    'Stop using any in these types',
    'не используй axios напрямую, бери сервис',
    'вместо moment используй dayjs',
    'используй NuxtLinkLocale, а не NuxtLink',
  ]
  const no = [
    'add a button to the header',
    'how do I use the logger?',
    'почему тест падает?',
    'fix the failing test in cart.spec.ts',
    'сделай страницу профиля',
  ]
  for (const p of yes) assert.ok(looksLikeCorrection(p), p)
  for (const p of no) assert.ok(!looksLikeCorrection(p), p)
})

test('relPath keeps files inside the project only', () => {
  assert.equal(relPath('/p', '/p/src/a.ts'), 'src/a.ts')
  assert.equal(relPath('/p', 'src/a.ts'), 'src/a.ts')
  assert.equal(relPath('/p', '/other/a.ts'), null)
})
