import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import YAML from 'yaml'
import { DIR, diagnostic, loadRules, messageGaps, rulesDir, testRule, testsDir, validateRule } from './rules.mjs'
import { eligibleFiles, freeze, readBaseline, scanRule, writeBaseline } from './scan.mjs'
import { listFiles, toPosix } from './files.mjs'
import { checkSelector, formats, loadEslint, notExportable, writeExports } from './export.mjs'

// A draft is one YAML file: an ast-grep rule plus `tests: { valid: [...], invalid: [...] }`.
// `try` checks it without saving; `add` saves it as .lessons/rules/<id>.yml + .lessons/rule-tests/<id>-test.yml.

/** A draft: the rule, its `tests`, and `review` (every existing match marked, see reviewOf). */
export function readDraft(path) {
  const raw = YAML.parse(readFileSync(path, 'utf8'))
  if (!raw || typeof raw !== 'object') throw new Error(`${path}: not a YAML object`)
  const { tests, review, ...rule } = raw
  return { rule, tests: tests ?? null, review: review && typeof review === 'object' ? review : {} }
}

/**
 * How the draft's `review:` marks a match: 'violation', 'false-positive' or null (not reviewed). Keys are
 * `file:line` for one match or `file` for every match in it; values start with "violation" or "false positive".
 */
export function reviewOf(review, m) {
  const v = String(review[`${m.file}:${m.line}`] ?? review[m.file] ?? '')
  return /^\s*violation\b/i.test(v) ? 'violation' : /^\s*false[- ]positive\b/i.test(v) ? 'false-positive' : null
}

/**
 * Check a draft: schema, its own examples, and what it would flag in the project today.
 * verdict: 'fix-rule' (broken, examples missing or failing), 'no-files' (passes, but no file in the project is in the
 * rule's languages, `files` and `ignores`, so it checks nothing), 'review-matches' (the project already has matches:
 * true violations to freeze with --baseline, or false positives to fix in the rule), 'ready'.
 * project.eligible counts the files checked, so zero files and zero violations are told apart.
 */
export function tryDraft(root, path) {
  const { rule, tests, review } = readDraft(path)
  const errors = [...validateRule(rule), ...placeholders(rule)]
  const warnings = [...yamlWarnings(readFileSync(path, 'utf8')), ...shapeWarnings(rule)]
  if (errors.length) return { id: rule.id ?? null, verdict: 'fix-rule', errors, warnings, tests: null, project: null }
  const t = testRule(rule, tests)
  const selector = selectorCheck(root, rule, tests, warnings)
  const eligible = eligibleFiles(root, rule, listFiles(root))
  const matches = scanRule(root, rule, eligible)
  const files = [...new Set(matches.map(m => m.file))]
  const existing = loadRules(root).find(r => r.id === rule.id)
  if (!eligible.length) {
    const scope = [`language ${rule.language}`, rule.files && `files ${JSON.stringify(rule.files)}`, rule.ignores && `ignores ${JSON.stringify(rule.ignores)}`].filter(Boolean).join(', ')
    warnings.push(`No file in the project is in the rule's scope (${scope}), so it checks nothing yet. Fix the language or files, unless the rule is for files that do not exist yet.`)
  }
  if (!rule.metadata?.reason && !rule.note) warnings.push('No metadata.reason (or note): say why the rule exists, so a later maintainer can tell whether it still applies.')
  const gaps = messageGaps(rule)
  if (gaps.length) warnings.push(`The message does not stand on its own; it does not say ${gaps.join('; ')}. add --source keeps the text rule until it does.`)
  return {
    id: rule.id,
    verdict: !t.ok || selector?.ok === false ? 'fix-rule' : !eligible.length ? 'no-files' : matches.length ? 'review-matches' : 'ready',
    errors: [],
    warnings,
    ...(selector ? { selector } : {}),
    ...(selector?.ok ? eslintEntry(root, rule) : {}),
    exists: Boolean(existing),
    tests: { ok: t.ok, invalid: tests?.invalid?.length ?? 0, valid: tests?.valid?.length ?? 0, failures: t.failures },
    project: {
      eligible: eligible.length,
      matches: matches.length,
      files: files.length,
      // Every match: each needs a mark in the draft's `review:` before `add --baseline` freezes it.
      shown: matches.map(m => ({ file: m.file, line: m.line, text: oneLine(m.text), review: reviewOf(review, m) })),
      unreviewed: matches.filter(m => !reviewOf(review, m)).length,
      falsePositives: matches.filter(m => reviewOf(review, m) === 'false-positive').length,
    },
  }
}

/**
 * The ESLint/oxlint selector (metadata.selector), checked on the rule's own examples with the project's ESLint.
 * Null when there is nothing to check; a missing selector is only a warning when the project exports to ESLint/oxlint.
 */
function selectorCheck(root, rule, tests, warnings) {
  const why = notExportable({ ...rule, severity: rule.severity ?? 'error', errors: [] })
  const fmts = formats(root)
  if (why === 'no metadata.selector') {
    if (fmts.length) warnings.push(`This project exports lessons to ${fmts.join(' and ')}, and the rule has no metadata.selector, so only the hooks will check it. Add an ESLint selector that matches the same nodes.`)
    return null
  }
  if (why) {
    if (rule.metadata?.selector) warnings.push(`metadata.selector is ignored: ${why}`)
    return null
  }
  const r = checkSelector(loadEslint(root), rule, tests)
  if (r.skipped) warnings.push(r.skipped)
  return r.skipped ? null : r
}

const ESLINT_CONFIGS = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts',
  '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml', '.eslintrc']

/**
 * When the project runs ESLint (a config at the root and eslint installed) and the draft's selector passed its
 * examples there, the same lesson fits one `no-restricted-syntax` entry in the project's config, which its editor and
 * CI already run. Returns { eslint: { config, entry, note } } to propose to the user, or {}.
 * @param {string} root
 * @param {object} rule a draft rule with a checked metadata.selector
 */
export function eslintEntry(root, rule) {
  const config = ESLINT_CONFIGS.find(f => existsSync(join(root, f)))
  if (!config || !loadEslint(root)) return {}
  const level = rule.severity === 'warning' ? 'warn' : rule.severity === 'off' ? 'off' : 'error'
  const entry = {
    ...(rule.files ? { files: rule.files } : {}),
    ...(rule.ignores ? { ignores: rule.ignores } : {}),
    rules: { 'no-restricted-syntax': [level, { selector: rule.metadata.selector, message: diagnostic(rule) }] },
  }
  return { eslint: { config, entry, note: `The project runs ESLint (${config}), and this selector passed the draft's examples with its ESLint. Propose this entry for ${config} to the user instead of add: its editor and CI already run it. Add the object to an existing no-restricted-syntax list for the same files, since a second entry replaces the earlier one's options. Then run the project's ESLint on the files and check that the invalid code is reported. lesson-lint's hooks, stats and audit do not see rules in the ESLint config.` } }
}

/**
 * Values of a recipe the project has not filled in yet, as errors: with them the rule runs but matches nothing, and
 * `ready` would read as "the project is clean".
 */
export function placeholders(rule) {
  const found = new Set(JSON.stringify(rule).match(/EDIT_ME\w*/g))
  return [...found].map(p => `${p} is a placeholder: replace it with this project's value (the comment above it says which), or remove it`)
}

/** YAML traps that parse fine but change the value: ` #` in a plain scalar starts a comment. */
export function yamlWarnings(text) {
  const out = []
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*#/.test(l)) return
    // The plain value after an optional "- " and "key: ". Quoted, block and flow values are not cut by " #".
    const value = l.replace(/^\s*(?:-\s+)?/, '').replace(/^[\w-]+:(\s+|$)/, '')
    const m = /^([^'"\s|>&*!%@`#{\[][^#]*?\S) #(?=\S)/.exec(value)
    if (m) out.push(`line ${i + 1}: " #" starts a YAML comment, so the value is cut at "${m[1].trim()}"; quote the value`)
  })
  return out
}

const oneLine = s => (s.length > 160 ? s.slice(0, 157) + '...' : s).replace(/\s*\n\s*/g, ' ')

// Real paths: either side can go through a link (macOS's /var) or, on Windows, another case.
function inDrafts(root, path) {
  const drafts = join(root, DIR, 'drafts')
  if (!existsSync(drafts)) return false
  const rel = toPosix(relative(realpathSync.native(drafts), realpathSync.native(dirname(resolve(path)))))
  return rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)
}

/**
 * Save a draft that passed `try`. Existing matches in the project are refused unless `baseline` is set,
 * in which case they are frozen in .lessons/baseline.json. `source` ("CLAUDE.md:42" or "CLAUDE.md") removes the text rule
 * the lint rule replaces and lists the rule in the file's lint section.
 */
export function addDraft(root, path, { baseline = false, source = null, update = false } = {}) {
  const res = tryDraft(root, path)
  if (res.verdict === 'fix-rule') return { ok: false, reason: 'the draft does not pass try; fix it first', ...res }
  if (res.exists && !update) return { ok: false, reason: `rule ${res.id} already exists; pass --update to replace it`, ...res }
  // A rule that checks no file would replace the text rule with nothing.
  if (res.verdict === 'no-files' && source) return { ok: false, reason: `the rule checks no file in the project, so it cannot replace the text rule in ${source}; fix its language or files, or add it without --source`, ...res }
  if (res.verdict === 'review-matches' && baseline) {
    // --baseline freezes what is there, false positives included: each match is accounted for first.
    const where = kind => res.project.shown.filter(m => m.review === kind).slice(0, 10).map(m => `${m.file}:${m.line}`).join(', ')
    if (res.project.falsePositives) return { ok: false, reason: `${res.project.falsePositives} match(es) are marked as false positives (${where('false-positive')}): narrow the rule and add each to tests.valid, then try again`, ...res }
    if (res.project.unreviewed) return { ok: false, reason: `${res.project.unreviewed} of ${res.project.matches} match(es) are not reviewed (${where(null)}). Mark each in the draft's review: section, by file:line or by file, as "violation" or "false positive: <why>"`, ...res }
  }
  if (res.verdict === 'review-matches' && !baseline) {
    return { ok: false, reason: `${res.project.matches} existing matches in ${res.project.files} files. If they are real violations, re-run with --baseline to freeze them; if not, narrow the rule`, ...res }
  }
  const { rule, tests } = readDraft(path)
  // The instruction file changes last: first find the bullet (nothing written when it is missing or ambiguous), then
  // save the rule and its tests and read them back, and only then remove the text rule they replace.
  // A message that does not carry the bullet's meaning cannot replace it: the bullet stays and the rule is listed.
  let lesson = null
  const gaps = messageGaps({ ...rule, metadata: { lesson: true, ...rule.metadata } })
  if (source) {
    const sectionIn = folderDoc(root, rule, resolve(root, /^(.+?)(?::\d+)?$/.exec(source)[1]))
    try { lesson = planTextRule(root, source, rule.id, rule.metadata?.lesson, diagnostic(rule), { keep: gaps.length > 0, sectionIn }) } catch (e) { return { ok: false, reason: e.message, ...res } }
    rule.metadata = { ...rule.metadata, source: lesson.source, ...(rule.metadata?.lesson ? {} : { lesson: lesson.text }) }
  }
  // When the rule was added, for `audit`; --update keeps the first date.
  const added = rule.metadata?.added ?? loadRules(root).find(r => r.id === rule.id)?.metadata?.added ?? new Date().toISOString().slice(0, 10)
  rule.metadata = { ...rule.metadata, added: String(added) }
  const testsFile = { id: rule.id, valid: tests.valid ?? [], invalid: tests.invalid ?? [] }
  const saved = [[join(rulesDir(root), `${rule.id}.yml`), rule], [join(testsDir(root), `${rule.id}-test.yml`), testsFile]]
  // What was there before, so a failed save leaves no half-added rule behind.
  const prior = saved.map(([file]) => { try { return readFileSync(file, 'utf8') } catch { return null } })
  try {
    for (const [file, value] of saved) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, YAML.stringify(value, { lineWidth: 0 }))
      if (YAML.parse(readFileSync(file, 'utf8'))?.id !== rule.id) throw new Error(`${toPosix(relative(root, file))} did not save`)
    }
  } catch (e) {
    saved.forEach(([file], i) => {
      try { if (prior[i] == null) { if (statSync(file).isFile()) rmSync(file) } else writeFileSync(file, prior[i]) } catch { /* left as it is */ }
    })
    return { ok: false, reason: `${e.message}${lesson ? `; ${lesson.source} is unchanged` : ''}`, ...res }
  }
  if (lesson) {
    writeFileSync(lesson.file, lesson.content)
    if (lesson.section) writeFileSync(lesson.section.file, lesson.section.content)
  }
  const b = readBaseline(root)
  delete b[rule.id]
  if (baseline && res.project.matches) b[rule.id] = freeze(scanRule(root, rule).map(m => ({ ...m, rule: rule.id })))[rule.id] ?? {}
  writeBaseline(root, b)
  if (inDrafts(root, path)) rmSync(path)
  const exported = formats(root).length ? writeExports(root).written : []
  return { ok: true, id: rule.id, saved: `${DIR}/rules/${rule.id}.yml`, frozen: baseline ? res.project.matches : 0, tests: res.tests,
    ...(exported.length ? { exported } : {}),
    source: !lesson ? null
      : lesson.kept ? { line: lesson.source, kept: true, why: `the message does not say ${gaps.join('; ')}. Improve it and run add --update --source to remove the text rule`, listedIn: lesson.listedIn }
        : { line: lesson.source, removed: lesson.text, partial: lesson.partial, listedIn: lesson.listedIn } }
}

 /**
 * One match should be one violation. A rule on a whole import statement reports the frozen
 * `import { computed } from 'vue'` as new once `ref` is added to it, and the fix then takes the old name too.
 */
export function shapeWarnings(rule) {
  const kinds = [rule?.rule?.kind, ...(rule?.rule?.any ?? []).map(r => r?.kind)]
  if (!kinds.includes('import_statement') || JSON.stringify(rule.rule).includes('import_specifier')) return []
  return ['The rule matches whole import statements: a name added to a frozen import makes the whole statement a new violation, old names included, and ESLint reports it differently. If each imported name is a violation, match `kind: import_specifier` with `inside: {kind: import_statement, stopBy: end, has: {field: source, regex: ...}}`.']
}

export const SECTION = '## Lint-enforced lessons'
const SECTION_INTRO = 'These lessons are lint rules now (`.lessons/rules/`), checked after every edit; `npx lesson-lint scan` runs them all.'
// One line per rule, `id`: message. Agents read this file before they write code, so a short line here prevents
// the violation instead of catching it after the edit.

const BULLET = /^\s*([-*+]|\d+\.)\s/
const joinLines = ls => ls.map(l => l.trim()).join(' ').replace(/^([-*+]|\d+\.)\s+/, '')

/**
 * Bullet blocks of a Markdown file: [{ start, end, text, own }] with 0-based [start, end) line ranges. `text` includes
 * nested bullets, `own` stops at the first one: a list of instructions under a heading bullet is not the heading's text.
 */
export function bullets(lines) {
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (!BULLET.test(lines[i])) continue
    const indent = /^\s*/.exec(lines[i])[0].length
    let end = i + 1
    // Continuation lines and nested bullets: anything indented deeper, up to a blank line.
    while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])[0].length > indent) end++
    let ownEnd = i + 1
    while (ownEnd < end && !BULLET.test(lines[ownEnd])) ownEnd++
    out.push({ start: i, end, text: joinLines(lines.slice(i, end)), own: joinLines(lines.slice(i, ownEnd)) })
  }
  return out
}

// Words that say how strongly, not what: "Never use any" and "Never use Date.now" share only these, so they are
// left out of the comparison. Identifiers of any length count (`any`, `fs`, `$t`).
const FILLER = new Set(`a an the and or but nor of in on at to for from by with into as is are be been it its this that these those
  do does don't dont not no never always avoid prefer use using used instead please must should shall can may only also all
  we our you your they them when where if then than so such each every`.split(/\s+/)
  .concat('не ни никогда всегда используй используйте использовать пользуйся нельзя надо нужно вместо и или а но в во на с со к по из для от до это этот эта эти мы наш наши у'.split(' ')))

const words = s => new Set((String(s).toLowerCase().match(/[\p{L}\p{N}_$@./#'-]+/gu) ?? [])
  .map(w => w.replace(/^[.'/#-]+|[.'/#:-]+$/g, ''))
  .filter(w => /[\p{L}\p{N}]/u.test(w) && !FILLER.has(w)))

/** Share of the lesson's words found in `text`, filler words left out: 1 when the lesson has none. */
export function overlap(lesson, text) {
  const w = [...words(lesson)]
  if (!w.length) return 1
  const t = words(text)
  return w.filter(x => t.has(x)).length / w.length
}

// Same words in the same order, ignoring case, Markdown emphasis and punctuation.
const norm = s => String(s).toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}$@/#]+/gu, ' ').trim()

/** The bullet says exactly the lesson, as a whole or as one of its sentences. */
function exact(lesson, block) {
  const l = norm(lesson)
  return norm(block.own) === l || sentences(block.own).some(x => norm(x) === l)
}

const sentences = text => text.split(/(?<=[.!?;])\s+(?=[\p{Lu}`*"'(])/u).filter(Boolean)

// A bullet is the lesson's when it holds every word of it (filler left out): the skill copies the bullet's words into
// metadata.lesson. Anything looser deletes the neighbour: "Never import path" would take "Never import fs".
const ALL = 1
// A sentence of a longer bullet belongs to the lesson when it holds half of the lesson's words (a lesson may span two).
const HALF = 0.5

/**
 * Find the text rule a lint rule replaces and work out the file without it, with `id` listed in the lint section.
 * Writes nothing. `source` is FILE:LINE or FILE.
 * - FILE: the bullet that says exactly the lesson wins when it is the only one. Otherwise exactly one bullet may hold
 *   all of the lesson's words; two or more are refused with the candidates.
 * - FILE:LINE: the bullet on that line must hold all of the lesson's words, so a stale line number (lines shift after
 *   every removal) cannot delete a different rule.
 * Returns { file, content, source, text, partial } with the removed text.
 */
export function planTextRule(root, source, id, lesson = null, message = '', { keep = false, sectionIn = null } = {}) {
  const m = /^(.+?)(?::(\d+))?$/.exec(source)
  const file = resolve(root, m[1])
  if (!existsSync(file)) throw new Error(`${m[1]} does not exist`)
  const raw = readFileSync(file, 'utf8')
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  // Our own section's bullets are never the text rule to remove.
  const [secStart, secEnd] = sectionRange(lines)
  const blocks = bullets(lines).filter(b => b.start < secStart || b.start >= secEnd)
  const scored = lesson ? blocks.map(b => ({ ...b, score: overlap(lesson, b.own), exact: exact(lesson, b) })).filter(b => b.exact || b.score >= ALL) : []
  const show = list => list.slice(0, 5).map(b => `\n  ${m[1]}:${b.start + 1}: ${b.own.slice(0, 90)}`).join('')
  let block
  if (m[2]) {
    const i = Number(m[2]) - 1
    block = blocks.filter(b => i >= b.start && i < b.end).at(-1) // the innermost bullet on that line
    if (!block) throw new Error(`${m[1]}:${m[2]} is not a list item`)
    if (lesson && !exact(lesson, block) && overlap(lesson, block.own) < ALL) {
      const hint = scored.length ? ` Bullets that match the lesson:${show(scored)}` : ''
      throw new Error(`${m[1]}:${m[2]} does not look like the lesson (it says "${block.own.slice(0, 90)}"). Lines shift after every removal.${hint}`)
    }
  } else {
    if (!lesson) throw new Error('--source without :LINE needs metadata.lesson in the draft to find the bullet')
    const exacts = scored.filter(b => b.exact)
    const best = exacts.length ? exacts : scored
    if (!best.length) throw new Error(`no bullet in ${m[1]} matches the lesson: metadata.lesson must use the bullet's own words`)
    if (best.length > 1) throw new Error(`${best.length} bullets in ${m[1]} match the lesson equally; pass --source ${m[1]}:LINE with one of them:${show(best)}`)
    block = best[0]
  }
  const rel = toPosix(relative(root, file))
  const at = `${rel}:${block.start + 1}`
  let removedText = block.text
  const kept = keep ? null : lesson ? keepOtherSentences(block.text, lesson) : null
  if (keep) removedText = null
  else if (kept) {
    // The bullet holds more guidance than this lesson: drop only the lesson's sentence(s).
    const prefix = /^\s*(?:[-*+]|\d+\.)\s+/.exec(lines[block.start])[0]
    lines.splice(block.start, block.end - block.start, prefix + kept.keep)
    removedText = kept.removed
  } else lines.splice(block.start, block.end - block.start)
  // The rule is listed in the folder's own doc when it covers one folder, so it loads only when an agent works there.
  let section = null
  if (sectionIn && resolve(sectionIn) !== file) {
    const sraw = readFileSync(sectionIn, 'utf8')
    const slines = sraw.split(/\r?\n/)
    writeSection(slines, id, message)
    section = { file: sectionIn, content: slines.join(sraw.includes('\r\n') ? '\r\n' : '\n') }
  } else writeSection(lines, id, message)
  return { file, content: lines.join(eol), source: at, text: removedText ?? block.own, partial: Boolean(kept), kept: keep,
    section, listedIn: section ? toPosix(relative(root, section.file)) : rel }
}

/** planTextRule, then write the file(s). Returns { source, text, partial, kept, listedIn }. */
export function removeTextRule(root, source, id, lesson = null, message = '', opts = {}) {
  const { file, content, section, ...plan } = planTextRule(root, source, id, lesson, message, opts)
  writeFileSync(file, content)
  if (section) writeFileSync(section.file, section.content)
  return plan
}

const DOCS = ['CLAUDE.md', 'AGENTS.md']

/**
 * The CLAUDE.md or AGENTS.md of the one folder all of the rule's `files` globs are in (or of its nearest parent below
 * the root), when that is not `sourceFile`; null when the rule covers more than one folder or no such doc exists.
 * @param {string} root
 * @param {{files?: string[]}} rule
 * @param {string} sourceFile absolute path
 * @returns {string|null} absolute path
 */
export function folderDoc(root, rule, sourceFile) {
  const globs = rule.files ?? []
  if (!globs.length) return null
  const fixed = globs.map(g => {
    const parts = g.replace(/^\.\//, '').split('/').slice(0, -1)
    const i = parts.findIndex(p => /[*?[{!]/.test(p))
    return i < 0 ? parts : parts.slice(0, i)
  })
  let common = fixed[0]
  for (const f of fixed) { let n = 0; while (n < common.length && common[n] === f[n]) n++; common = common.slice(0, n) }
  const names = [...new Set([sourceFile.split(/[\\/]/).pop(), ...DOCS])].filter(n => DOCS.includes(n))
  for (let n = common.length; n > 0; n--) {
    for (const name of names) {
      const doc = resolve(root, ...common.slice(0, n), name)
      if (existsSync(doc)) return doc === resolve(sourceFile) ? null : doc
    }
  }
  return null
}

/**
 * Split a bullet into sentences; when the lesson matches some of them and not the others,
 * return { keep, removed }. Null when the whole bullet is the lesson (or it has one sentence).
 */
export function keepOtherSentences(text, lesson) {
  if (/(^|\s)[-*+]\s/.test(text)) return null // nested bullets: too structured to cut by sentence
  const parts = text.split(/(?<=[.!?])\s+(?=[\p{Lu}`*"'(])/u).filter(Boolean)
  if (parts.length < 2) return null
  const hit = parts.map(x => norm(x) === norm(lesson) || overlap(lesson, x) >= HALF)
  if (hit.every(Boolean) || !hit.some(Boolean)) return null
  return { keep: parts.filter((_, i) => !hit[i]).join(' '), removed: parts.filter((_, i) => hit[i]).join(' ') }
}

/** [heading line, end) of the `## Lint-enforced lessons` section; [n, n] when there is none. */
function sectionRange(lines) {
  const head = lines.findIndex(l => l.trimEnd() === SECTION)
  if (head < 0) return [lines.length, lines.length]
  const end = lines.findIndex((l, i) => i > head && /^#{1,2}\s/.test(l))
  return [head, end < 0 ? lines.length : end]
}

const OUR_BULLET = /^- `([a-z0-9-]+)`: (.*)$/

/** Add or update `id` in the section, creating it at the end of the file. Other lines in the section stay. */
function writeSection(lines, id, message) {
  const entry = `- \`${id}\`: ${oneLine(String(message ?? '').trim())}`
  const [head, end] = sectionRange(lines)
  if (head === lines.length) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    lines.push('', SECTION, '', SECTION_INTRO, '', entry, '')
    return
  }
  const ours = []
  for (let i = head + 1; i < end; i++) if (OUR_BULLET.test(lines[i])) ours.push(i)
  const same = ours.find(i => OUR_BULLET.exec(lines[i])[1] === id)
  if (same !== undefined) lines[same] = entry
  else if (ours.length) lines.splice(ours.at(-1) + 1, 0, entry)
  else {
    const intro = lines.findIndex((l, i) => i > head && i < end && l.startsWith('These lessons are lint rules now'))
    if (intro >= 0) lines.splice(intro, 1, SECTION_INTRO, '', entry)
    else lines.splice(head + 1, 0, '', SECTION_INTRO, '', entry)
  }
}

export function draftPathFor(root, id) {
  return join(root, DIR, 'drafts', `${id}.yml`)
}

export function ensureDir(p) { mkdirSync(dirname(p), { recursive: true }) }
export { existsSync }
