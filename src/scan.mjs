import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIR, lintText, loadRules, matchText, ruleLangs } from './rules.mjs'
import { inScope } from './glob.mjs'
import { extOf, LANG_EXT, langsOf, listFiles } from './files.mjs'

// Baseline: violations that already existed when a rule was added. Per rule and file it holds one fingerprint per
// frozen match (a hash of the match's code with whitespace collapsed), so a new violation is caught even when an old
// one is fixed in the same edit and the count stays the same. Line numbers are not part of it: moving code keeps it
// frozen. A file passes while each of its matches has a frozen fingerprint left to claim.
//
// Baselines from lesson-lint 0.1 hold a count instead of fingerprints. They are still read, compared by count, and
// converted by `baseline --prune` (see migrateCounts).

export const baselinePath = root => join(root, DIR, 'baseline.json')

/** The fingerprint of a match: the same code in another place or with other indentation gives the same one. */
export const fingerprint = text => createHash('sha1').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16)

/** How many matches a baseline entry allows: a list of fingerprints, or a count from an older baseline. */
export const frozenCount = entry => Array.isArray(entry) ? entry.length : Number(entry) || 0

export function readBaseline(root) {
  const p = baselinePath(root)
  if (!existsSync(p)) return {}
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return {} }
}

export function writeBaseline(root, b) {
  const sorted = {}
  for (const id of Object.keys(b).sort()) {
    const files = Object.keys(b[id]).filter(f => frozenCount(b[id][f]) > 0).sort()
    if (files.length) sorted[id] = Object.fromEntries(files.map(f => [f, Array.isArray(b[id][f]) ? [...b[id][f]].sort() : b[id][f]]))
  }
  writeFileSync(baselinePath(root), JSON.stringify(sorted, null, 2) + '\n')
}

/** How many entries of the baseline are counts from an older lesson-lint. */
export const countEntries = b => Object.values(b).reduce((n, files) => n + Object.values(files).filter(e => !Array.isArray(e)).length, 0)

/** Baseline entries of `violations`: { rule: { file: [fingerprint, ...] } }. */
export function freeze(violations) {
  const b = {}
  for (const v of violations) ((b[v.rule] ??= {})[v.file] ??= []).push(fingerprint(v.text))
  return b
}

/** Count matches per rule and file. */
export function countViolations(violations) {
  const c = {}
  for (const v of violations) ((c[v.rule] ??= {})[v.file] = (c[v.rule][v.file] ?? 0) + 1)
  return c
}

/**
 * Split violations into the new ones (`fresh`) and the frozen ones. Each frozen fingerprint covers one match with
 * the same code. An entry from an older baseline is a count: there every match of that rule in that file is fresh
 * once the count is exceeded (each gets `allowed`; markOld then tells them apart with HEAD).
 * `stale` lists entries that froze more than the code still has: `keep` is the tightened entry, `now` its size.
 */
export function compareBaseline(violations, baseline, scannedFiles, activeRules) {
  const groups = new Map()
  for (const v of violations) {
    const k = `${v.rule}\0${v.file}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(v)
  }
  const fresh = [], frozen = [], stale = []
  const kept = new Map()
  for (const vs of groups.values()) {
    const { rule, file } = vs[0]
    const entry = baseline[rule]?.[file]
    if (Array.isArray(entry)) {
      const left = tally(entry)
      const keep = []
      for (const v of vs) {
        const fp = fingerprint(v.text)
        if (left.get(fp) > 0) { left.set(fp, left.get(fp) - 1); keep.push(fp); frozen.push(v) } else fresh.push(v)
      }
      kept.set(`${rule}\0${file}`, keep)
    } else {
      const allowed = frozenCount(entry)
      if (vs.length > allowed) fresh.push(...vs.map(v => ({ ...v, allowed })))
      else frozen.push(...vs)
      kept.set(`${rule}\0${file}`, Math.min(vs.length, allowed))
    }
  }
  const scanned = scannedFiles && new Set(scannedFiles)
  const ran = activeRules && new Set(activeRules)
  for (const [rule, files] of Object.entries(baseline)) {
    // A broken or disabled rule found nothing because it did not run: its frozen entries stay.
    if (ran && !ran.has(rule)) continue
    for (const [file, entry] of Object.entries(files)) {
      if (scanned && !scanned.has(file)) continue
      const allowed = frozenCount(entry)
      const keep = kept.get(`${rule}\0${file}`) ?? (Array.isArray(entry) ? [] : 0)
      const now = frozenCount(keep)
      if (now < allowed) stale.push({ rule, file, allowed, now, keep })
    }
  }
  return { fresh, frozen, stale }
}

function tally(list) {
  const m = new Map()
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1)
  return m
}

/** The file as committed in HEAD (or in `ref`), or null (no repository, no commit, or a new file). */
export function headText(root, file, ref = 'HEAD') {
  try {
    return execFileSync('git', ['show', `${ref}:./${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 })
  } catch { return null }
}

/**
 * Turn the counts of an older baseline into fingerprints. A count cannot say which matches it froze, so the committed
 * file decides: when HEAD has no more matches than the count, the frozen ones are HEAD's matches that the working tree
 * still has. Otherwise the entry stays a count. Returns [{ rule, file, from, to }] for converted entries, and
 * [{ rule, file, reason }] for kept ones; `baseline` is changed in place.
 */
export function migrateCounts(root, rules, baseline, violations) {
  const converted = [], kept = []
  const current = freeze(violations)
  for (const [rule, files] of Object.entries(baseline)) {
    const r = rules.find(x => x.id === rule && !x.errors?.length)
    for (const [file, entry] of Object.entries(files)) {
      if (Array.isArray(entry)) continue
      if (!r) { kept.push({ rule, file, reason: 'the rule is missing or broken' }); continue }
      const head = headText(root, file)
      if (head == null) { kept.push({ rule, file, reason: 'the file is not in HEAD' }); continue }
      const committed = matchText(r, file, head).map(m => fingerprint(m.text))
      if (committed.length > entry) { kept.push({ rule, file, reason: `HEAD has ${committed.length} matches, the count allows ${entry}` }); continue }
      const left = tally(current[rule]?.[file] ?? [])
      const to = committed.filter(fp => { const n = left.get(fp) ?? 0; if (n > 0) { left.set(fp, n - 1); return true } return false })
      files[file] = to
      converted.push({ rule, file, from: entry, to: to.length })
    }
  }
  return { converted, kept }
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
  for (const file of eligibleFiles(root, rule, files)) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const m of matchText(rule, file, text)) out.push({ ...m, file })
  }
  return out
}

/** The files a rule checks: its languages, `files` and `ignores`, outside .lessons/, present in the working tree. */
export function eligibleFiles(root, rule, files = listFiles(root)) {
  return files.filter(file => checksFile(rule, file) && existsSync(join(root, file))) // tracked but deleted in the working tree: skipped
}

/** Whether a rule checks a file, by its path alone. */
export const checksFile = (rule, file) => !file.startsWith(DIR + '/') && inScope(file, rule) &&
  langsOf(file).some(l => ruleLangs(rule).includes(l))

/**
 * For entries of an older baseline (counts), HEAD tells which matches are new: a fresh match whose rule and code also
 * match in the file's committed version is marked `old`. Groups where nothing would stay new are left as they are.
 * Fingerprinted entries need no help: their fresh matches are exactly the new ones.
 * `refOf(file)` names the commit to compare with when it is not HEAD.
 */
export function markOld(root, rules, fresh, refOf = () => 'HEAD') {
  const groups = new Map()
  for (const v of fresh) {
    if (!(v.allowed > 0)) continue
    const k = `${v.rule}\0${v.file}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(v)
  }
  const heads = new Map()
  for (const vs of groups.values()) {
    const { rule, file } = vs[0]
    if (!heads.has(file)) heads.set(file, headText(root, file, refOf(file)))
    const text = heads.get(file)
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
