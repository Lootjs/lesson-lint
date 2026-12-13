import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIR, lintText, loadRules, matchText, ruleLangs } from './rules.mjs'
import { inScope } from './glob.mjs'
import { extOf, LANG_EXT, langsOf, listFiles } from './files.mjs'

// Baseline: violations that already existed when a rule was added, counted per rule and file,
// like ESLint bulk suppressions. A file passes while its count for a rule stays at or below the baseline.

export const baselinePath = root => join(root, DIR, 'baseline.json')

export function readBaseline(root) {
  const p = baselinePath(root)
  if (!existsSync(p)) return {}
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return {} }
}

export function writeBaseline(root, b) {
  const sorted = {}
  for (const id of Object.keys(b).sort()) {
    const files = Object.keys(b[id]).filter(f => b[id][f] > 0).sort()
    if (files.length) sorted[id] = Object.fromEntries(files.map(f => [f, b[id][f]]))
  }
  writeFileSync(baselinePath(root), JSON.stringify(sorted, null, 2) + '\n')
}

/** Count matches per rule and file. */
export function countViolations(violations) {
  const c = {}
  for (const v of violations) ((c[v.rule] ??= {})[v.file] = (c[v.rule][v.file] ?? 0) + 1)
  return c
}

/**
 * Split violations into the ones over the baseline (`fresh`: every match of that rule in that file,
 * since a count cannot tell which one is new) and the frozen ones. `stale` lists baseline entries
 * that are now lower than allowed, so the baseline can be tightened.
 */
export function compareBaseline(violations, baseline, scannedFiles, activeRules) {
  const counts = countViolations(violations)
  const fresh = [], frozen = [], stale = []
  for (const v of violations) {
    const allowed = baseline[v.rule]?.[v.file] ?? 0
    if (counts[v.rule][v.file] > allowed) fresh.push({ ...v, allowed })
    else frozen.push(v)
  }
  const scanned = scannedFiles && new Set(scannedFiles)
  const ran = activeRules && new Set(activeRules)
  for (const [rule, files] of Object.entries(baseline)) {
    // A broken or disabled rule found nothing because it did not run: its frozen counts stay.
    if (ran && !ran.has(rule)) continue
    for (const [file, allowed] of Object.entries(files)) {
      if (scanned && !scanned.has(file)) continue
      const now = counts[rule]?.[file] ?? 0
      if (now < allowed) stale.push({ rule, file, allowed, now })
    }
  }
  return { fresh, frozen, stale }
}

export function lintFile(root, rules, file) {
  const full = join(root, file)
  if (!existsSync(full) || !statSync(full).isFile()) return []
  const text = readFileSync(full, 'utf8')
  return lintText(rules, file, text).map(v => ({ ...v, file }))
}

/** Lint `files` (default: the whole project) with all rules. */
export function scan(root, { files, rules = loadRules(root) } = {}) {
  const list = (files ?? listFiles(root)).filter(f => !f.startsWith(DIR + '/'))
  const active = rules.filter(r => !r.errors?.length && r.severity !== 'off')
  const violations = []
  for (const file of list) {
    const langs = langsOf(file)
    const rs = active.filter(r => inScope(file, r) && langs.some(l => ruleLangs(r).includes(l)))
    if (rs.length) violations.push(...lintFile(root, rs, file))
  }
  return { files: list, rules, active: active.map(r => r.id), violations }
}

/** Matches of a single (possibly unsaved) rule across the project, respecting its files/ignores. */
export function scanRule(root, rule, files = listFiles(root)) {
  const out = []
  for (const file of files) {
    if (file.startsWith(DIR + '/') || !inScope(file, rule)) continue
    if (!langsOf(file).some(l => ruleLangs(rule).includes(l))) continue
    if (!existsSync(join(root, file))) continue // tracked but deleted in the working tree
    const text = readFileSync(join(root, file), 'utf8')
    for (const m of matchText(rule, file, text)) out.push({ ...m, file })
  }
  return out
}

/**
 * A count cannot tell which match in a file is new, but HEAD can: a fresh match whose rule and code also match in
 * the file's committed version is marked `old`. Groups where nothing would stay new are left as they are.
 */
export function markOld(root, rules, fresh) {
  const groups = new Map()
  for (const v of fresh) {
    const k = `${v.rule}\0${v.file}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(v)
  }
  const heads = new Map()
  const headText = file => {
    if (!heads.has(file)) {
      try {
        heads.set(file, execFileSync('git', ['show', `HEAD:./${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }))
      } catch { heads.set(file, null) }
    }
    return heads.get(file)
  }
  for (const vs of groups.values()) {
    const { rule, file } = vs[0]
    const text = headText(file)
    const r = rules.find(x => x.id === rule)
    if (text == null || !r) continue
    const before = new Map()
    for (const m of matchText(r, file, text)) before.set(m.text, (before.get(m.text) ?? 0) + 1)
    const old = vs.filter(v => { const n = before.get(v.text) ?? 0; if (n > 0) { before.set(v.text, n - 1); return true } return false })
    if (old.length < vs.length) for (const v of old) v.old = true
  }
  return fresh
}

/** Files changed in the working tree compared to HEAD, plus untracked ones. */
export function changedFiles(root) {
  const run = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const list = args => { try { return run(args).split('\0') } catch { return [] } }
  // --relative: paths relative to root, also when root is a subdirectory of the repository.
  // No HEAD yet (a fresh repository): every file is untracked or staged, so ls-files covers it.
  const tracked = list(['diff', '--name-only', '--relative', '--diff-filter=ACMR', 'HEAD', '-z'])
  const untracked = list(['ls-files', '-o', '--exclude-standard', '-z'])
  const staged = list(['diff', '--name-only', '--relative', '--diff-filter=ACMR', '--cached', '-z'])
  const all = new Set(Object.values(LANG_EXT).flat())
  return [...new Set([...tracked, ...staged, ...untracked])].filter(f => f && all.has(extOf(f)))
}
