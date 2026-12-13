import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import YAML from 'yaml'
import { DIR, loadRules, rulesDir, testRule, testsDir, validateRule } from './rules.mjs'
import { readBaseline, scanRule, writeBaseline } from './scan.mjs'
import { toPosix } from './files.mjs'

// A draft is one YAML file: an ast-grep rule plus `tests: { valid: [...], invalid: [...] }`.
// `try` checks it without saving; `add` saves it as .lessons/rules/<id>.yml + .lessons/rule-tests/<id>-test.yml.

const MAX_SHOWN = 15

export function readDraft(path) {
  const raw = YAML.parse(readFileSync(path, 'utf8'))
  if (!raw || typeof raw !== 'object') throw new Error(`${path}: not a YAML object`)
  const { tests, ...rule } = raw
  return { rule, tests: tests ?? null }
}

/**
 * Check a draft: schema, its own examples, and what it would flag in the project today.
 * verdict: 'fix-rule' (broken or examples fail), 'review-matches' (passes, but the project already has matches:
 * true violations to freeze with --baseline, or false positives to fix in the rule), 'ready'.
 */
export function tryDraft(root, path) {
  const { rule, tests } = readDraft(path)
  const errors = validateRule(rule)
  if (errors.length) return { id: rule.id ?? null, verdict: 'fix-rule', errors, tests: null, project: null }
  const t = testRule(rule, tests)
  const matches = scanRule(root, rule)
  const files = [...new Set(matches.map(m => m.file))]
  const existing = loadRules(root).find(r => r.id === rule.id)
  return {
    id: rule.id,
    verdict: !t.ok ? 'fix-rule' : matches.length ? 'review-matches' : 'ready',
    errors: [],
    exists: Boolean(existing),
    tests: { ok: t.ok, invalid: tests?.invalid?.length ?? 0, valid: tests?.valid?.length ?? 0, failures: t.failures },
    project: {
      matches: matches.length,
      files: files.length,
      shown: matches.slice(0, MAX_SHOWN).map(m => ({ file: m.file, line: m.line, text: oneLine(m.text) })),
    },
  }
}

const oneLine = s => (s.length > 160 ? s.slice(0, 157) + '...' : s).replace(/\s*\n\s*/g, ' ')

/**
 * Save a draft that passed `try`. Existing matches in the project are refused unless `baseline` is set,
 * in which case they are frozen in .lessons/baseline.json. `source` ("CLAUDE.md:42") removes the text rule
 * the lint rule replaces and lists the rule in the file's lint section.
 */
export function addDraft(root, path, { baseline = false, source = null, update = false } = {}) {
  const res = tryDraft(root, path)
  if (res.verdict === 'fix-rule') return { ok: false, reason: 'the draft does not pass try; fix it first', ...res }
  if (res.exists && !update) return { ok: false, reason: `rule ${res.id} already exists; pass --update to replace it`, ...res }
  if (res.verdict === 'review-matches' && !baseline) {
    return { ok: false, reason: `${res.project.matches} existing matches in ${res.project.files} files. If they are real violations, re-run with --baseline to freeze them; if not, narrow the rule`, ...res }
  }
  const { rule, tests } = readDraft(path)
  if (source) {
    const lesson = removeTextRule(root, source, rule.id)
    rule.metadata = { ...rule.metadata, source: lesson.source, ...(rule.metadata?.lesson ? {} : { lesson: lesson.text }) }
  }
  mkdirSync(rulesDir(root), { recursive: true })
  mkdirSync(testsDir(root), { recursive: true })
  writeFileSync(join(rulesDir(root), `${rule.id}.yml`), YAML.stringify(rule, { lineWidth: 0 }))
  writeFileSync(join(testsDir(root), `${rule.id}-test.yml`), YAML.stringify({ id: rule.id, valid: tests.valid ?? [], invalid: tests.invalid ?? [] }, { lineWidth: 0 }))
  const b = readBaseline(root)
  delete b[rule.id]
  if (baseline && res.project.matches) {
    b[rule.id] = {}
    for (const m of scanRule(root, rule)) b[rule.id][m.file] = (b[rule.id][m.file] ?? 0) + 1
  }
  writeBaseline(root, b)
  if (resolve(path).startsWith(resolve(root, DIR, 'drafts'))) rmSync(path)
  return { ok: true, id: rule.id, saved: `${DIR}/rules/${rule.id}.yml`, frozen: baseline ? res.project.matches : 0, source: source ?? null, tests: res.tests }
}

export const SECTION = '## Lint-enforced lessons'
const SECTION_TEXT = ids => `${SECTION}\n\nThese lessons are lint rules now, checked after every edit (\`.lessons/rules/\`, run \`npx lesson-lint scan\`): ${ids.map(i => `\`${i}\``).join(', ')}.\n`

/**
 * Remove the bullet at FILE:LINE (with its wrapped continuation lines) and list `id` in the file's lint section.
 * Returns { source, text } with the removed text.
 */
export function removeTextRule(root, source, id) {
  const m = /^(.+):(\d+)$/.exec(source)
  if (!m) throw new Error(`--source must be FILE:LINE, got ${source}`)
  const file = resolve(root, m[1])
  const lines = readFileSync(file, 'utf8').split('\n')
  const i = Number(m[2]) - 1
  if (!lines[i]?.trim()) throw new Error(`${m[1]}:${m[2]} is empty or past the end of the file`)
  const indent = /^\s*/.exec(lines[i])[0].length
  let end = i + 1
  while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])[0].length > indent && !/^\s*([-*+]|\d+\.)\s/.test(lines[end])) end++
  const removed = lines.splice(i, end - i)
  let text = lines.join('\n')
  const at = text.indexOf(SECTION)
  if (at < 0) text = text.replace(/\n*$/, '\n\n') + SECTION_TEXT([id])
  else {
    const next = text.indexOf('\n## ', at + SECTION.length)
    const body = text.slice(at, next < 0 ? undefined : next)
    const ids = [...body.matchAll(/`([a-z0-9-]+)`/g)].map(x => x[1]).filter(x => x !== '.lessons/rules/')
    const merged = [...new Set([...ids, id])]
    text = text.slice(0, at) + SECTION_TEXT(merged) + (next < 0 ? '' : '\n' + text.slice(next + 1))
  }
  writeFileSync(file, text)
  const rel = toPosix(relative(root, file))
  return { source: `${rel}:${m[2]}`, text: removed.map(l => l.trim()).join(' ').replace(/^([-*+]|\d+\.)\s+/, '') }
}

export function draftPathFor(root, id) {
  return join(root, DIR, 'drafts', `${id}.yml`)
}

export function ensureDir(p) { mkdirSync(dirname(p), { recursive: true }) }
export { existsSync }
