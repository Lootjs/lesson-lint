import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSelector, globEscape, loadEslint, makePlugin } from '../src/export.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(REPO, 'bin', 'lesson-lint.mjs')
const ESLINT_BIN = join(REPO, 'node_modules', 'eslint', 'bin', 'eslint.js')
const OXLINT_BIN = join(REPO, 'node_modules', 'oxlint', 'bin', 'oxlint')

const SPECIFIER_RULE = {
  id: 'no-vue-imports',
  language: 'TypeScript',
  message: 'Nuxt auto-imports Vue APIs.',
  rule: { kind: 'import_specifier', inside: { kind: 'import_statement', stopBy: 'end', has: { field: 'source', regex: "^['\"]vue['\"]$" } } },
  metadata: { selector: "ImportDeclaration[source.value='vue'] > ImportSpecifier" },
}
const TESTS = { invalid: ["import { ref, computed } from 'vue'"], valid: ["import { ref } from '#imports'"] }

test('export: the plugin reports only inside the rule scope and for script files', () => {
  const lessons = { x: { selector: 'Identifier', message: 'm', lesson: null, exts: ['.ts', '.vue'], files: ['^(?:.*/)?components$'], ignores: ['^(?:.*/)?legacy$'] } }
  const plugin = makePlugin(lessons, 'C:\\proj\\')
  const runs = filename => Object.keys(plugin.rules.x.create({ filename, report() {} })).length > 0
  assert.equal(runs('C:\\proj\\src\\components\\A.ts'), true)
  assert.equal(runs('c:/PROJ/src/components/A.vue'), true, 'paths compare without case, like the file systems')
  assert.equal(runs('C:\\proj\\src\\pages\\A.ts'), false, 'outside files')
  assert.equal(runs('C:\\proj\\components\\legacy\\A.ts'), false, 'ignored')
  assert.equal(runs('C:\\proj\\components\\A.js'), false, 'not a language of the rule')
  assert.equal(runs('C:\\other\\components\\A.ts'), false, 'outside the project')
  assert.equal(Object.keys(makePlugin(lessons, null).rules.x.create({ filename: 'snippet.ts', report() {} })).length, 1, 'no root: examples run everywhere')
})

test('export: file paths in oxlint overrides are escaped globs', () => {
  assert.equal(globEscape('app/pages/[id]/[...slug].vue'), 'app/pages/[[]id]/[[]...slug].vue')
  assert.equal(globEscape('a/b.ts'), 'a/b.ts')
})

test('export: the selector must agree with the ast-grep rule on its examples, match for match', () => {
  const eslint = loadEslint(REPO)
  assert.ok(eslint?.ts, 'eslint and @typescript-eslint/parser are dev dependencies')
  assert.deepEqual(checkSelector(eslint, SPECIFIER_RULE, TESTS), { ok: true, failures: [] })
  // One report per import statement while ast-grep matches each name: the baseline counts would disagree.
  const whole = checkSelector(eslint, { ...SPECIFIER_RULE, metadata: { selector: "ImportDeclaration[source.value='vue']" } }, TESTS)
  assert.equal(whole.ok, false)
  assert.match(whole.failures[0].note, /reports 1, the ast-grep rule 2/)
  const broken = checkSelector(eslint, { ...SPECIFIER_RULE, metadata: { selector: 'ImportDeclaration[' } }, TESTS)
  assert.equal(broken.ok, false)
  assert.match(broken.failures[0].note, /^ESLint: /)
  assert.ok(checkSelector(null, SPECIFIER_RULE, TESTS).skipped)
})

// The project lives under node_modules/.cache so that it resolves eslint, the TS parser and oxlint from this repo.
function project(files) {
  const base = join(REPO, 'node_modules', '.cache')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'lesson-lint-export-'))
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

const run = (dir, bin, args, input) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', input, env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })

const DRAFT = `id: no-vue-imports
language: TypeScript
message: Nuxt auto-imports Vue APIs; drop the import.
rule:
  kind: import_specifier
  inside: { kind: import_statement, stopBy: end, has: { field: source, regex: "^['\\"]vue['\\"]$" } }
metadata:
  selector: "ImportDeclaration[source.value='vue'] > ImportSpecifier"
tests:
  invalid: ["import { ref, computed } from 'vue'"]
  valid: ["import { ref } from '#imports'"]
review:
  pages/[id].ts: violation
`

test('export: ESLint and oxlint pass on frozen violations, fail on new ones, and follow the ratchet', () => {
  const dir = project({
    'pages/[id].ts': "import { ref, computed } from 'vue'\nexport const a = ref(1)\n",
    'src/ok.ts': 'export const b = 1\n',
    'src/legacy.ts': 'console.log(1)\n',
    'eslint.config.mjs': "import parser from '@typescript-eslint/parser'\nimport lessons from './.lessons/eslint.config.mjs'\n"
      + "export default [{ files: ['**/*.ts'], languageOptions: { parser }, rules: { 'no-console': 'error' } }, ...lessons]\n",
    '.oxlintrc.json': '{ "extends": [".lessons/oxlint.json"], "categories": { "correctness": "off" } }\n',
    // A suppression the team already had: lesson-lint must keep it.
    'eslint-suppressions.json': JSON.stringify({ 'src/legacy.ts': { 'no-console': { count: 1 } } }),
  })
  try {
    assert.equal(run(dir, BIN, ['init', '--no-hooks', '--export', 'eslint,oxlint']).status, 0)
    writeFileSync(join(dir, '.lessons/drafts/no-vue-imports.yml'), DRAFT)
    const add = JSON.parse(run(dir, BIN, ['add', '.lessons/drafts/no-vue-imports.yml', '--baseline']).stdout)
    assert.equal(add.ok, true)
    assert.equal(add.frozen, 2)
    assert.ok(add.exported.includes('eslint-suppressions.json'))
    const sup = JSON.parse(readFileSync(join(dir, 'eslint-suppressions.json'), 'utf8'))
    assert.deepEqual(sup, { 'pages/[id].ts': { 'lessons/no-vue-imports': { count: 2 } }, 'src/legacy.ts': { 'no-console': { count: 1 } } })
    assert.match(readFileSync(join(dir, '.lessons/oxlint.json'), 'utf8'), /"pages\/\[\[\]id\]\.ts"/)

    const check = run(dir, BIN, ['export', '--check'])
    assert.equal(check.status, 0, check.stdout + check.stderr)
    assert.match(check.stdout, /eslint: same matches as the ast-grep rules on every file/)
    assert.match(check.stdout, /oxlint: same matches as the ast-grep rules on every file/)

    const eslint = () => run(dir, ESLINT_BIN, ['pages', 'src'])
    const oxlint = () => run(dir, OXLINT_BIN, ['pages', 'src'])
    const e0 = eslint()
    assert.equal(e0.status, 0, 'frozen violations pass ESLint: ' + e0.stdout + e0.stderr)
    assert.equal(oxlint().status, 0, 'frozen violations pass oxlint')

    writeFileSync(join(dir, 'src/ok.ts'), "import { watch } from 'vue'\nexport const b = 1\n")
    const e = eslint()
    assert.equal(e.status, 1)
    assert.match(e.stdout, /lessons\/no-vue-imports/)
    const o = oxlint()
    assert.equal(o.status, 1)
    assert.match(o.stdout, /lessons\(no-vue-imports\)/)
    writeFileSync(join(dir, 'src/ok.ts'), 'export const b = 1\n')

    // Fixing a frozen violation lowers the baseline at stop; ESLint fails on suppressions that no longer occur,
    // so the exported file must follow.
    writeFileSync(join(dir, 'pages/[id].ts'), "import { ref } from 'vue'\nexport const a = ref(1)\n")
    assert.equal(run(dir, ESLINT_BIN, ['pages', 'src']).status, 2, 'ESLint fails on an unused suppression')
    run(dir, BIN, ['hook', 'stop'], JSON.stringify({ cwd: dir, session_id: 's' }))
    assert.equal(JSON.parse(readFileSync(join(dir, 'eslint-suppressions.json'), 'utf8'))['pages/[id].ts']['lessons/no-vue-imports'].count, 1)
    assert.equal(run(dir, ESLINT_BIN, ['pages', 'src']).status, 0)

    // Agents cannot edit the generated files directly.
    for (const f of ['eslint-suppressions.json', '.lessons/plugin.mjs', '.lessons/oxlint.json']) {
      const r = run(dir, BIN, ['hook', 'pre-tool-use'], JSON.stringify({ cwd: dir, tool_name: 'Edit', tool_input: { file_path: join(dir, f) } }))
      assert.match(r.stdout, /"permissionDecision": ?"deny"/, f)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-10: try proposes a no-restricted-syntax entry when the project runs ESLint, and that entry works there', () => {
  const draft = `id: no-local-storage
language: TypeScript
message: Use the storage service instead of localStorage.
files: ["src/**"]
rule:
  pattern: localStorage.$M($$$)
metadata:
  selector: "CallExpression > MemberExpression.callee[object.name='localStorage']"
  reason: Private mode throws on localStorage
tests:
  invalid: ["localStorage.setItem('a', '1')"]
  valid: ["storage.set('a', '1')", "sessionStorage.setItem('a', '1')"]
`
  const files = { 'src/a.js': "export const x = 1\n", '.lessons/drafts/no-local-storage.yml': draft.replace('language: TypeScript', 'language: JavaScript') }
  const none = project(files)
  const dir = project({ ...files, 'eslint.config.mjs': 'export default []\n' })
  try {
    assert.equal(JSON.parse(run(none, BIN, ['try', '.lessons/drafts/no-local-storage.yml']).stdout).eslint, undefined, 'no ESLint config: nothing to propose')
    const t = JSON.parse(run(dir, BIN, ['try', '.lessons/drafts/no-local-storage.yml']).stdout)
    assert.equal(t.verdict, 'ready')
    assert.equal(t.eslint.config, 'eslint.config.mjs')
    assert.deepEqual(t.eslint.entry, {
      files: ['src/**'],
      rules: { 'no-restricted-syntax': ['error', { selector: "CallExpression > MemberExpression.callee[object.name='localStorage']", message: 'Use the storage service instead of localStorage.' }] },
    })
    // The proposal, put into the project's config, is reported by the project's own ESLint run.
    writeFileSync(join(dir, 'eslint.config.mjs'), `export default [${JSON.stringify(t.eslint.entry)}]\n`)
    writeFileSync(join(dir, 'src/a.js'), "localStorage.setItem('a', '1')\nsessionStorage.setItem('a', '1')\n")
    const e = run(dir, ESLINT_BIN, ['--format', 'json', 'src/a.js'])
    const msgs = JSON.parse(e.stdout)[0].messages
    assert.deepEqual(msgs.map(m => [m.ruleId, m.line, m.message]), [['no-restricted-syntax', 1, 'Use the storage service instead of localStorage.']])
  } finally {
    rmSync(none, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})
