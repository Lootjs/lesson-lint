import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Where a turn started: the commit HEAD was at and the time. The stop hook reads it to find files the agent changed
// and committed before it stopped, which the working tree no longer shows. Kept per session in the temp directory.
//
// Only node built-ins here: the hooks import this module statically.

const sha = text => createHash('sha1').update(String(text)).digest('hex').slice(0, 16)
const turnDir = root => join(tmpdir(), 'lesson-lint', sha(root).slice(0, 12), 'turns')
const turnPath = (root, session) => join(turnDir(root), `${sha(session ?? '')}.json`)

function git(root, args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }) } catch { return null }
}

/** The recorded start: { head: sha | null, at: ISO time, clean: boolean }, or null. */
export function readTurn(root, session) {
  try { return JSON.parse(readFileSync(turnPath(root, session), 'utf8')) } catch { return null }
}

/** Record the current commit as the start of a turn. `clean`: everything before it was checked, so the next prompt may move it. */
export function markTurn(root, session, clean) {
  const turn = { head: git(root, ['rev-parse', '--verify', '-q', 'HEAD'])?.trim() || null, at: new Date().toISOString(), clean }
  try {
    const dir = turnDir(root)
    mkdirSync(dir, { recursive: true })
    for (const f of readdirSync(dir)) {
      try { if (Date.now() - statSync(join(dir, f)).mtimeMs > 30 * 864e5) unlinkSync(join(dir, f)) } catch { /* gone */ }
    }
    writeFileSync(turnPath(root, session), JSON.stringify(turn))
  } catch { /* no temp directory: the stop hook checks the working tree only */ }
}

/**
 * A prompt starts a turn. When the last stop left violations, or never came, the earlier start stays, so a
 * committed violation is reported again at the next stop, as an uncommitted one is.
 */
export function startTurn(root, session) {
  const turn = readTurn(root, session)
  if (!turn || turn.clean) markTurn(root, session, false)
}

/**
 * Files in commits made since the turn started, as POSIX paths relative to `root`. Commits that only arrived since
 * (pull, checkout) are older than the turn and do not count. Merge commits are skipped: they carry others' changes.
 */
export function committedFiles(root, turn) {
  if (!turn) return []
  const out = git(root, ['log', '--format=', '--name-only', '--no-merges', '--relative', '--diff-filter=ACMR', '-z', `--since=${turn.at}`, 'HEAD', ...(turn.head ? [`^${turn.head}`] : [])])
  return [...new Set((out ?? '').split('\0').map(f => f.replace(/^\n+/, '')).filter(Boolean))]
}
