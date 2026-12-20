// LL-30 study: move one rule from project A to project B as a draft, with only `try` and `add`.
// Usage: node scripts/study-sharing-rules.mjs   (temporary git repos; prints what each step returned)
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const BIN = fileURLToPath(new URL('../bin/lesson-lint.mjs', import.meta.url))
const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'll30-')))
const write = (root, f, t) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t) }
const read = (root, f) => readFileSync(join(root, f), 'utf8')
const git = (root, ...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' })
const cli = (root, ...a) => { const r = spawnSync(process.execPath, [BIN, ...a, '--root', root], { cwd: root, encoding: 'utf8' }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() } }
function repo(name, files) {
  const root = join(tmp, name)
  for (const [f, t] of Object.entries(files)) write(root, f, t)
  git(root, 'init', '-q'); git(root, 'config', 'core.autocrlf', 'false')
  cli(root, 'init', '--no-hooks')
  git(root, 'add', '-A'); git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
  return root
}
const commit = (root, m) => { git(root, 'add', '-A'); git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', m) }

// Project A owns the rule: added through the normal workflow, with --source, a selector and a review mark.
const A = repo('a', {
  'CLAUDE.md': '# Notes\n\n- Never call console.log in src; use info() from src/log.ts.\n',
  'src/log.ts': 'export function info(x: unknown) {}\n',
  'src/app.ts': 'import { info } from "./log"\ninfo(1)\n',
})
write(A, '.lessons/drafts/no-console-log.yml', YAML.stringify({
  id: 'no-console-log', language: 'TypeScript', severity: 'error', files: ['src/**'], ignores: ['src/log.ts'],
  message: 'Do not call console.log in src; use info() from src/log.ts.',
  rule: { pattern: 'console.log($$$)' },
  metadata: { lesson: 'Never call console.log in src; use info() from src/log.ts.', reason: 'Logs go through info(), which the log shipper reads.',
    reference: 'https://example.com/adr/12', selector: "CallExpression[callee.object.name='console'][callee.property.name='log']", added: '2026-01-05' },
  tests: { invalid: ['console.log(1)'], valid: ['info(1)', 'console.error(1)'] },
}))
const addA = cli(A, 'add', '.lessons/drafts/no-console-log.yml', '--source', 'CLAUDE.md:3')
commit(A, 'rule')

/** The recipe: rule file + its test file in A -> one draft for B. */
function draftFrom(src, id) {
  const rule = YAML.parse(read(src, `.lessons/rules/${id}.yml`))
  const tests = YAML.parse(read(src, `.lessons/rule-tests/${id}-test.yml`))
  const { added, source, ...metadata } = rule.metadata ?? {}
  return { ...rule, metadata: { ...metadata, origin: `a/.lessons/rules/${id}.yml${source ? ` (text rule was ${source})` : ''}` }, tests: { valid: tests.valid, invalid: tests.invalid } }
}
const draft = draftFrom(A, 'no-console-log')
const put = (root, d = draft) => write(root, '.lessons/drafts/no-console-log.yml', YAML.stringify(d))
const state = root => ({ rules: cli(root, 'list', '--json').out, baseline: read(root, '.lessons/baseline.json') })
const out = { addA: addA.code, draft }
const verdict = r => { try { const j = JSON.parse(r.out); return { code: r.code, verdict: j.verdict, ok: j.ok, reason: j.reason, exists: j.exists, eligible: j.project?.eligible, matches: j.project?.matches, warnings: j.warnings } } catch { return r } }

// 1. Clean: B has TypeScript in src and no console.log.
const B1 = repo('b-clean', { 'CLAUDE.md': '# B\n\n- Keep components small.\n', 'src/index.ts': 'export const one = 1\n' })
put(B1)
out.clean = { try: verdict(cli(B1, 'try', '.lessons/drafts/no-console-log.yml')), add: verdict(cli(B1, 'add', '.lessons/drafts/no-console-log.yml')) }
const savedB1 = YAML.parse(read(B1, '.lessons/rules/no-console-log.yml'))
out.clean.saved = { metadata: savedB1.metadata, files: savedB1.files, ignores: savedB1.ignores, tests: YAML.parse(read(B1, '.lessons/rule-tests/no-console-log-test.yml')), claudeMd: read(B1, 'CLAUDE.md') }
out.clean.scan = cli(B1, 'scan').code

// 2. Id collision: B already has its own no-console-log (warning, different message).
const B2 = repo('b-collision', { 'src/index.ts': 'export const one = 1\n' })
write(B2, '.lessons/rules/no-console-log.yml', 'id: no-console-log\nlanguage: TypeScript\nseverity: error\nmessage: B bans console.log; use pino.\nrule:\n  pattern: console.log($$$)\nmetadata:\n  added: "2026-03-01"\n')
write(B2, '.lessons/rule-tests/no-console-log-test.yml', 'id: no-console-log\nvalid: ["pino.info(1)"]\ninvalid: ["console.log(1)"]\n')
commit(B2, 'own rule')
const before2 = state(B2)
put(B2)
out.collision = { try: verdict(cli(B2, 'try', '.lessons/drafts/no-console-log.yml')), add: verdict(cli(B2, 'add', '.lessons/drafts/no-console-log.yml')) }
out.collision.unchanged = JSON.stringify(state(B2)) === JSON.stringify(before2)
const ref = git(B2, 'rev-parse', 'HEAD').trim()
out.collision.update = verdict(cli(B2, 'add', '.lessons/drafts/no-console-log.yml', '--update'))
out.collision.addedKept = YAML.parse(read(B2, '.lessons/rules/no-console-log.yml')).metadata.added
const against = cli(B2, 'scan', '--against', ref)
out.collision.against = { code: against.code, out: against.out + against.err }

// 3. Zero eligible files: B has no TypeScript.
const B3 = repo('b-python', { 'app/main.py': 'print(1)\n' })
const before3 = state(B3)
put(B3)
out.noFiles = { try: verdict(cli(B3, 'try', '.lessons/drafts/no-console-log.yml')) }
out.noFiles.unchangedAfterStop = JSON.stringify(state(B3)) === JSON.stringify(before3)
out.noFiles.plainAdd = verdict(cli(B3, 'add', '.lessons/drafts/no-console-log.yml'))

// 4. False positive: B's src/cli.ts prints to the terminal on purpose.
const B4 = repo('b-cli', { 'src/cli.ts': 'export function main() {\n  console.log("usage: b <file>")\n}\n', 'src/index.ts': 'export const one = 1\n' })
const before4 = state(B4)
put(B4)
out.falsePositive = { try: verdict(cli(B4, 'try', '.lessons/drafts/no-console-log.yml')) }
put(B4, { ...draft, review: { 'src/cli.ts:2': 'false positive: the CLI prints usage to the terminal' } })
out.falsePositive.addBaseline = verdict(cli(B4, 'add', '.lessons/drafts/no-console-log.yml', '--baseline'))
out.falsePositive.add = verdict(cli(B4, 'add', '.lessons/drafts/no-console-log.yml'))
out.falsePositive.unchanged = JSON.stringify(state(B4)) === JSON.stringify(before4)
// The fix the recipe asks for: narrow the rule in B's copy, record the case as valid, try again.
put(B4, { ...draft, ignores: [...draft.ignores, 'src/cli.ts'], tests: { ...draft.tests } })
out.falsePositive.narrowed = { try: verdict(cli(B4, 'try', '.lessons/drafts/no-console-log.yml')), add: verdict(cli(B4, 'add', '.lessons/drafts/no-console-log.yml')) }

console.log(JSON.stringify(out, null, 2))
rmSync(tmp, { recursive: true, force: true })
