import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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
export function compareBaseline(violations, baseline, scannedFiles) {
  const counts = countViolations(violations)
  const fresh = [], frozen = [], stale = []
  for (const v of violations) {
    const allowed = baseline[v.rule]?.[v.file] ?? 0
    if (counts[v.rule][v.file] > allowed) fresh.push({ ...v, allowed })
    else frozen.push(v)
  }
  const scanned = scannedFiles && new Set(scannedFiles)
  for (const [rule, files] of Object.entries(baseline)) {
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
  if (!existsSync(full)) return []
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
  return { files: list, rules, violations }
}

/** Matches of a single (possibly unsaved) rule across the project, respecting its files/ignores. */
export function scanRule(root, rule, files = listFiles(root)) {
  const out = []
  for (const file of files) {
    if (file.startsWith(DIR + '/') || !inScope(file, rule)) continue
    if (!langsOf(file).some(l => ruleLangs(rule).includes(l))) continue
    const text = readFileSync(join(root, file), 'utf8')
    for (const m of matchText(rule, file, text)) out.push({ ...m, file })
  }
  return out
}

/** Files changed in the working tree compared to HEAD, plus untracked ones. */
export function changedFiles(root) {
  const run = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    const tracked = run(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD', '-z']).split('\0')
    const untracked = run(['ls-files', '-o', '--exclude-standard', '-z']).split('\0')
    const all = new Set(Object.values(LANG_EXT).flat())
    return [...new Set([...tracked, ...untracked])].filter(f => f && all.has(extOf(f)))
  } catch {
    return []
  }
}
