import { parse } from '@ast-grep/napi'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'
import { inScope } from './glob.mjs'
import { DIR, LANGS, normLang, sourcesFor } from './files.mjs'

// Rules are ast-grep YAML rules (https://ast-grep.github.io/reference/yaml.html), so `ast-grep scan -c .lessons/sgconfig.yml`
// runs them too. Our additions live under `metadata`, which ast-grep ignores:
//   metadata.lesson     the correction the rule came from, in the user's words
//   metadata.source     where the text rule lived (CLAUDE.md:12), if it was moved
//   metadata.languages  more languages to run the same rule in (an import rule for TypeScript also fits JavaScript)
//   metadata.replacement what to write instead; added to the diagnostic when the message does not say it
//   metadata.reference  where the lesson is written down (a doc line, an ADR, a link); added as "See ..."
//   metadata.skill      a project skill that covers the lesson; added as "Load skill: ..."
//   metadata.reason     why the rule exists, for a later maintainer (`note` works too)
//   metadata.added      YYYY-MM-DD, set by `add`; `audit` uses it to tell a quiet rule from a new one

export { DIR } from './files.mjs'
export const SEVERITIES = ['error', 'warning', 'info', 'hint', 'off']
const RULE_KEYS = new Set(['id', 'language', 'rule', 'constraints', 'utils', 'message', 'note', 'severity', 'files', 'ignores', 'metadata', 'url', 'fix', 'transform', 'labels', 'rewriters'])

export function rulesDir(root) { return join(root, DIR, 'rules') }
export function testsDir(root) { return join(root, DIR, 'rule-tests') }

// Words that tell the agent what to do: "Forbidden" or "Bad import" does not, "Use the logger" and "Remove debugger" do.
const INSTEAD = /\b(use|prefer|instead|replace|rather|remove|delete|drop|import|call|write|wrap|move|pass|go through|via|e\.g\.)\b|использу|вместо|замени|убери|удали|импортируй|вызывай|пиши|бери|через/i
const sentence = s => `${String(s).trim().replace(/[.\s]+$/, '')}.`

/**
 * The text an agent sees for a match: the rule's message, then metadata.replacement, reference and skill when the
 * message does not already contain them. After `add --source` removes the prose, this is all a later session reads.
 * @param {object} r rule
 * @returns {string}
 */
export function diagnostic(r) {
  const msg = String(r.message ?? '').trim()
  const md = r.metadata ?? {}
  const add = []
  if (md.replacement && !msg.includes(String(md.replacement).trim())) add.push(`Instead: ${sentence(md.replacement)}`)
  if (md.reference && !msg.includes(String(md.reference).trim())) add.push(`See ${sentence(md.reference)}`)
  if (md.skill && !msg.includes(String(md.skill).trim())) add.push(`Load skill: ${sentence(md.skill)}`)
  return [msg, ...add].join(' ')
}

/**
 * What the diagnostic does not say on its own, as strings; empty when it can replace the prose: what is wrong,
 * what to write instead, and where the lesson came from.
 * @param {object} r rule
 * @returns {string[]}
 */
export function messageGaps(r) {
  const msg = String(r.message ?? '')
  const md = r.metadata ?? {}
  const gaps = []
  if (msg.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length < 3) gaps.push('what is wrong: the message is too short to name the code it bans')
  if (!md.replacement && !INSTEAD.test(msg)) gaps.push('what to write instead: say it in the message or set metadata.replacement')
  if (!md.lesson && !md.reference && !md.skill) gaps.push('where the lesson came from: set metadata.lesson, metadata.reference (a doc line, an ADR, a link) or metadata.skill')
  return gaps
}

/** Problems with a rule object, as strings. Empty when it can run. Compiles it in every language to catch bad patterns. */
export function validateRule(r) {
  const errs = []
  if (!r || typeof r !== 'object') return ['rule is not a YAML object']
  if (!r.id || !/^[a-z0-9][a-z0-9-]*$/.test(r.id)) errs.push('id: required, lower-case kebab-case (a-z, 0-9, -)')
  if (!normLang(r.language)) errs.push(`language: one of ${LANGS.join(', ')}`)
  if (!r.rule || typeof r.rule !== 'object') errs.push('rule: required object (pattern, kind, regex, has, inside, not, all, any...)')
  if (!r.message) errs.push('message: required, one line telling the agent what to do instead')
  if (r.severity && !SEVERITIES.includes(r.severity)) errs.push(`severity: one of ${SEVERITIES.join(', ')}`)
  for (const k of ['files', 'ignores']) if (r[k] != null && !(Array.isArray(r[k]) && r[k].every(g => typeof g === 'string'))) errs.push(`${k}: list of globs relative to the project root`)
  for (const k of Object.keys(r)) if (!RULE_KEYS.has(k)) errs.push(`${k}: unknown key (ast-grep would reject it); put extra data under metadata`)
  const extra = r.metadata?.languages
  if (extra != null && !(Array.isArray(extra) && extra.every(normLang))) errs.push(`metadata.languages: list of ${LANGS.join(', ')}`)
  if (errs.length) return errs
  for (const lang of ruleLangs(r)) {
    try { parse(lang, '').root().findAll(matcher(r)) } catch (e) { errs.push(`${lang}: ${firstLine(e.message)}`) }
  }
  return errs
}

export function ruleLangs(r) {
  return [...new Set([normLang(r.language), ...(r.metadata?.languages ?? []).map(normLang)])]
}

function matcher(r) {
  const m = { rule: r.rule }
  if (r.constraints) m.constraints = r.constraints
  if (r.utils) m.utils = r.utils
  return m
}

const firstLine = s => String(s).split('\n')[0]

/** All rules in `.lessons/rules`, with their tests. Broken files come back with `errors`. */
export function loadRules(root) {
  const dir = rulesDir(root)
  if (!existsSync(dir)) return []
  const tests = loadTests(root)
  const out = []
  for (const f of readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).sort()) {
    for (const r of parseRules(`${DIR}/rules/${f}`, readFileSync(join(dir, f), 'utf8'))) out.push({ ...r, tests: tests.get(r.id) ?? null })
  }
  return out
}

/**
 * The rules in the text of one rule file, without their tests. A broken one comes back with `errors`.
 * @param {string} file its path, POSIX and relative to the project root
 * @param {string} text
 * @returns {object[]}
 */
export function parseRules(file, text) {
  let docs
  try { docs = YAML.parseAllDocuments(text).map(d => d.toJS()) }
  catch (e) { return [{ id: file.split('/').pop(), file, errors: [firstLine(e.message)] }] }
  return docs.filter(Boolean).map(r => ({ ...r, severity: r.severity ?? 'error', file, errors: validateRule(r) }))
}

function loadTests(root) {
  const dir = testsDir(root)
  const map = new Map()
  if (!existsSync(dir)) return map
  for (const f of readdirSync(dir).filter(f => /\.ya?ml$/.test(f))) {
    try {
      for (const d of YAML.parseAllDocuments(readFileSync(join(dir, f), 'utf8'))) {
        const t = d.toJS()
        if (t?.id) map.set(t.id, { valid: t.valid ?? [], invalid: t.invalid ?? [] })
      }
    } catch { /* a broken test file shows up as a rule without tests */ }
  }
  return map
}

/** Matches of one rule in one file: [{ rule, line, column, endLine, text }], 1-based lines. Ignores `files`/`ignores`. */
export function matchText(r, path, text) {
  const out = []
  for (const lang of ruleLangs(r)) {
    for (const part of sourcesFor(path, text, lang)) {
      let nodes
      try { nodes = parse(lang, part.src).root().findAll(matcher(r)) } catch { continue }
      for (const n of nodes) {
        const { start, end } = n.range()
        out.push({
          rule: r.id,
          line: part.line + start.line + 1,
          column: (start.line === 0 ? part.column : 0) + start.column + 1,
          endLine: part.line + end.line + 1,
          text: n.text(),
        })
      }
    }
  }
  return dedupe(out)
}

function dedupe(ms) {
  const seen = new Set()
  return ms.filter(m => {
    const k = `${m.line}:${m.column}:${m.text}`
    return !seen.has(k) && seen.add(k)
  })
}

/** Matches of every active rule in a file whose path is in the rule's scope. */
export function lintText(rules, path, text) {
  const out = []
  for (const r of rules) {
    if (r.errors?.length || r.severity === 'off' || !inScope(path, r)) continue
    for (const m of matchText(r, path, text)) out.push({ ...m, severity: r.severity, message: diagnostic(r) })
  }
  return out.sort((a, b) => a.line - b.line || a.column - b.column)
}

/**
 * Run a rule's own examples: every `invalid` snippet must match, no `valid` snippet may.
 * Returns { ok, failures: [{ kind: 'valid'|'invalid', code, matches }] }.
 */
export function testRule(r, tests) {
  const failures = []
  // Both kinds: an invalid example shows the rule fires, a valid one (a near miss) that it is not wider than the lesson.
  if (!tests?.invalid?.length) failures.push({ kind: 'missing', code: '', note: 'needs at least one invalid example: code the rule must match' })
  if (!tests?.valid?.length) failures.push({ kind: 'missing', code: '', note: 'needs at least one valid example: a near miss the rule must not match' })
  const lang = normLang(r.language)
  const fake = 'snippet' + ({ TypeScript: '.ts', Tsx: '.tsx', JavaScript: '.js', Html: '.html', Css: '.css' })[lang]
  for (const code of tests?.invalid ?? []) {
    if (!matchText({ ...r, metadata: undefined }, fake, String(code)).length) failures.push({ kind: 'invalid', code, note: 'should match but does not' })
  }
  for (const code of tests?.valid ?? []) {
    const ms = matchText({ ...r, metadata: undefined }, fake, String(code))
    if (ms.length) failures.push({ kind: 'valid', code, note: `should not match but matches: ${ms.map(m => m.text).join(' | ')}` })
  }
  return { ok: failures.length === 0, failures }
}
