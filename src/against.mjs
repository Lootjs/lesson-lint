import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { DIR, parseRules } from './rules.mjs'
import { checksFile, eligibleFiles, frozenCount, readBaseline } from './scan.mjs'
import { inSkippedDir, listFiles } from './files.mjs'

// `scan --against <ref>`: the rules on the target branch are the required ones. A pull request that breaks a rule can
// also loosen it, and then a plain scan passes; this compares the rules and the baseline with the ones at the ref.

const RULE_FILE = new RegExp(`^\\${DIR}/rules/[^/]+\\.ya?ml$`)
// Not part of the rule's text, or (severity) reported on its own.
const NOT_TEXT = new Set(['severity', 'file', 'errors', 'tests'])

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  } catch (e) { throw new Error(String(e.stderr || e.message).trim()) }
}

/** The command that makes `ref` readable in a shallow clone, where only the checked-out commit exists. */
function fetchHint(ref) {
  const branch = /^(?:refs\/remotes\/)?origin\/(.+)$/.exec(ref)?.[1]
  return branch ? `git fetch --depth=1 origin +refs/heads/${branch}:refs/remotes/origin/${branch}` : `git fetch --depth=1 origin ${ref || '<ref>'}`
}

/**
 * The rules, the baseline and the file list of the project at a commit. Throws when any of it cannot be read: an
 * unreadable ref must not look like a project without rules.
 * @param {string} root
 * @param {string} ref
 * @returns {{ commit: string, files: string[], rules: object[], baseline: object }}
 */
export function projectAt(root, ref) {
  let commit
  try {
    if (!ref || ref.startsWith('-')) throw new Error('not a git ref')
    commit = git(root, ['rev-parse', '--verify', `${ref}^{commit}`]).trim()
  } catch (e) {
    throw new Error(`cannot read "${ref}" to compare with (${e.message}). A CI clone usually has only the checked-out commit; fetch the ref first: ${fetchHint(ref)}`)
  }
  // Both commands take paths relative to the working directory, so a root below the repository's works too.
  const files = git(root, ['ls-tree', '-r', '-z', '--name-only', commit]).split('\0').filter(Boolean)
  const read = file => git(root, ['show', `${commit}:./${file}`])
  const rules = files.filter(f => RULE_FILE.test(f)).flatMap(f => parseRules(f, read(f)))
  let baseline = {}
  if (files.includes(`${DIR}/baseline.json`)) {
    try { baseline = JSON.parse(read(`${DIR}/baseline.json`)) } catch (e) { throw new Error(`cannot read ${DIR}/baseline.json at ${ref}: ${e.message}`) }
  }
  return { commit, files: files.filter(f => !inSkippedDir(f)), rules, baseline }
}

/** Top-level keys in which two versions of a rule differ. Comments, key order and formatting do not count. */
export function changedKeys(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(k => !NOT_TEXT.has(k) && !isDeepStrictEqual(before[k], after[k]))
}

/**
 * How many matches a baseline entry freezes that it did not freeze before. Fingerprints are compared one by one, so
 * freezing a new violation in place of a fixed one counts; a count from an older baseline only tells the size.
 */
export function grownBy(before, after) {
  if (!Array.isArray(before ?? []) || !Array.isArray(after)) return Math.max(0, frozenCount(after) - frozenCount(before))
  const left = [...(before ?? [])]
  return after.filter(fp => {
    const i = left.indexOf(fp)
    if (i >= 0) left.splice(i, 1)
    return i < 0
  }).length
}

/**
 * What the working tree enforces less than `ref` did.
 * @param {string} root
 * @param {string} ref a commit, for example origin/main
 * @param {object[]} rules the rules of the working tree (loadRules)
 * @returns {{ ref: string, commit: string, rules: number, weakened: { rule: string, kind: 'missing'|'broken'|'severity'|'changed'|'no-files'|'baseline', file: string, detail: string }[] }}
 *   `rules` is how many error-level rules of the ref were compared
 */
export function compareAgainst(root, ref, rules) {
  const then = projectAt(root, ref)
  const files = listFiles(root)
  // A rule that could not run at the ref was not enforced there.
  const required = then.rules.filter(r => !r.errors.length && r.severity === 'error')
  const weakened = []
  for (const old of required) {
    const add = (kind, detail, file = old.file) => weakened.push({ rule: old.id, kind, file, detail })
    const same = rules.filter(r => r.id === old.id)
    const now = same.find(r => !r.errors.length && r.severity === 'error' && !changedKeys(old, r).length) ?? same[0]
    if (!now) {
      // A file that is not YAML any more has lost its id.
      const broken = rules.find(r => r.file === old.file && r.errors.length)
      if (broken) add('broken', `cannot run: ${broken.errors.join('; ')}`)
      else add('missing', 'the rule was removed')
      continue
    }
    if (now.errors.length) { add('broken', `cannot run: ${now.errors.join('; ')}`, now.file); continue }
    if (now.severity !== 'error') add('severity', `severity: error -> ${now.severity}`, now.file)
    const keys = changedKeys(old, now)
    if (keys.length) add('changed', `the rule changed: ${keys.join(', ')}`, now.file)
    const before = then.files.filter(f => checksFile(old, f)).length
    if (before && !eligibleFiles(root, now, files).length) add('no-files', `matches no file now, ${before} at ${ref}`, now.file)
  }
  // A rule that is new here may freeze its own matches.
  const known = new Set(then.rules.map(r => r.id))
  for (const [rule, entries] of Object.entries(readBaseline(root))) {
    if (!known.has(rule)) continue
    for (const [file, entry] of Object.entries(entries)) {
      const n = grownBy(then.baseline[rule]?.[file], entry)
      if (n) weakened.push({ rule, kind: 'baseline', file, detail: `the baseline freezes ${n} more match(es) in this file` })
    }
  }
  return { ref, commit: then.commit, rules: required.length, weakened }
}
