import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Guarded files: the rules, their tests, the baseline and everything generated from them. An agent must not loosen
// them to get past a rule. Edit/Write of them is refused before it happens (hooks.mjs). A shell command cannot be
// refused by path, so the Bash hooks take a snapshot before it and restore any guarded file it changed afterwards,
// unless the new content is trusted.
//
// Trusted content: what HEAD has, or what a lesson-lint command wrote (`add`, `baseline`, `export`, `init` and the
// stop hook record it in trusted.json). A command records a file only when the file was trusted before it ran, so
// `sed -i ... && npx lesson-lint baseline --prune` does not launder the sed. This guards against an agent's shortcuts,
// not against one that forges trusted.json.
//
// Only node built-ins here: the hooks import this module statically.

const DIRS = ['.lessons/rules', '.lessons/rule-tests']
const FILES = ['.lessons/baseline.json', '.lessons/config.json', '.lessons/plugin.mjs', '.lessons/eslint.config.mjs', '.lessons/oxlint.json', 'eslint-suppressions.json']

// Case-insensitive: Windows and macOS file systems ignore case.
export const GUARDED = /^\.lessons\/(rules|rule-tests)\/|^\.lessons\/(baseline\.json|config\.json|plugin\.mjs|eslint\.config\.mjs|oxlint\.json)$|^eslint-suppressions\.json$/i

const sha = text => text == null ? null : createHash('sha1').update(text).digest('hex')

/** Guarded files that exist now: { path: content }. */
export function readGuarded(root) {
  const out = {}
  for (const d of DIRS) {
    const full = join(root, d)
    if (!existsSync(full)) continue
    for (const name of readdirSync(full)) {
      const p = join(full, name)
      if (statSync(p).isFile()) out[`${d}/${name}`] = readFileSync(p, 'utf8')
    }
  }
  for (const f of FILES) if (existsSync(join(root, f))) out[f] = readFileSync(join(root, f), 'utf8')
  return out
}

/** Paths whose content differs between two readGuarded() results (added, changed or deleted). */
export function changedPaths(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(p => a[p] !== b[p]).sort()
}

function git(root, args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }) } catch { return null }
}

const headContent = (root, path) => git(root, ['show', `HEAD:./${path}`])

// trusted.json lives in the git directory: per clone, never committed, and out of the working tree's way.
// Without git it goes to the temp directory.
function stateDir(root) {
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir'])?.trim()
  return gitDir ? join(gitDir, 'lesson-lint') : join(tmpdir(), 'lesson-lint', sha(root).slice(0, 12))
}

const trustedPath = root => join(stateDir(root), 'trusted.json')

/**
 * { path: sha1 | null } of content written by lesson-lint commands. When there is none yet (a project set up
 * before this guard), `start` (readGuarded) is trusted as it is.
 */
function loadTrusted(root, start) {
  const p = trustedPath(root)
  if (existsSync(p)) {
    try { return JSON.parse(readFileSync(p, 'utf8')) } catch { /* unreadable: start over */ }
  }
  const t = Object.fromEntries(Object.entries(start).map(([k, v]) => [k, sha(v)]))
  saveTrusted(root, t)
  return t
}

function saveTrusted(root, t) {
  const p = trustedPath(root)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, JSON.stringify(t, null, 2) + '\n')
}

/**
 * Content (null: no file) is trusted when lesson-lint wrote it or HEAD has it. Against HEAD, line endings do not count:
 * with core.autocrlf, `git checkout` writes CRLF while the committed blob has LF.
 */
function isTrusted(root, trusted, path, content) {
  if (path in trusted && trusted[path] === sha(content)) return true
  const lf = t => t?.replace(/\r\n/g, '\n') ?? null
  return lf(headContent(root, path)) === lf(content)
}

/**
 * After a lesson-lint command: trust the guarded files it changed, when each was trusted before it ran.
 * `before` is readGuarded() from the start of the command.
 */
export function recordTrusted(root, before) {
  const after = readGuarded(root)
  const changed = changedPaths(before, after)
  if (!changed.length) return []
  const trusted = loadTrusted(root, before)
  const recorded = changed.filter(p => isTrusted(root, trusted, p, before[p] ?? null))
  for (const p of recorded) trusted[p] = sha(after[p] ?? null)
  if (recorded.length) saveTrusted(root, trusted)
  return recorded
}

// Snapshots of one Bash call, keyed by its tool_use_id, in the temp directory.
const snapDir = root => join(tmpdir(), 'lesson-lint', sha(root).slice(0, 12), 'snapshots')
const snapPath = (root, id) => join(snapDir(root), `${sha(String(id)).slice(0, 16)}.json`)

export function saveSnapshot(root, id) {
  const dir = snapDir(root)
  mkdirSync(dir, { recursive: true })
  // A call the user declined leaves its snapshot behind: clear the ones older than a day.
  for (const f of readdirSync(dir)) {
    try { if (Date.now() - statSync(join(dir, f)).mtimeMs > 864e5) unlinkSync(join(dir, f)) } catch { /* gone */ }
  }
  writeFileSync(snapPath(root, id), JSON.stringify(readGuarded(root)))
}

/**
 * After a Bash call: restore every guarded file it changed to untrusted content. Returns the restored paths.
 */
export function restoreAfterBash(root, id) {
  const p = snapPath(root, id)
  if (!existsSync(p)) return []
  let before
  try { before = JSON.parse(readFileSync(p, 'utf8')) } catch { return [] } finally { rmSync(p, { force: true }) }
  const now = readGuarded(root)
  const changed = changedPaths(before, now)
  if (!changed.length) return []
  const trusted = loadTrusted(root, before)
  const restored = changed.filter(path => !isTrusted(root, trusted, path, now[path] ?? null))
  for (const path of restored) {
    const full = join(root, path)
    if (path in before) {
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, before[path])
    } else rmSync(full, { force: true })
  }
  // `git checkout <rev> -- <rule>` stages the old rule too; left in the index, a later `git checkout -- <rule>` or
  // commit would bring it back. Unstage the restored paths (the index goes back to HEAD for them).
  if (restored.length) git(root, ['reset', '-q', '--', ...restored])
  return restored
}

/** Guarded files whose content is neither in HEAD nor written by a lesson-lint command. */
export function untrustedChanges(root) {
  const scope = ['--', '.lessons', 'eslint-suppressions.json']
  // Paths relative to root, also when root is a subdirectory of the repository. No HEAD yet: every file counts.
  const untracked = git(root, ['ls-files', '-o', '--exclude-standard', '-z', ...scope])
  if (untracked == null) return []
  const now = readGuarded(root)
  const diff = git(root, ['diff', '--name-only', '--relative', 'HEAD', '-z', ...scope])
  const paths = [...new Set([...(diff == null ? Object.keys(now) : diff.split('\0')), ...untracked.split('\0')])].filter(p => p && GUARDED.test(p))
  if (!paths.length) return []
  const trusted = loadTrusted(root, now)
  return paths.filter(p => !isTrusted(root, trusted, p, now[p] ?? null)).sort()
}

// `add --baseline` freezes whatever the project has, the agent's own new violations included, and `add --update`
// replaces a rule, so both need the user's approval. Quotes and backslashes are dropped first, so `--base"line"`
// still reads as --baseline.
export function needsApproval(command) {
  const c = String(command ?? '').replace(/["'\\]/g, '')
  return /lesson-lint/.test(c) && /\badd\b/.test(c) && /(^|\s)--(baseline|update)\b/.test(c)
}
