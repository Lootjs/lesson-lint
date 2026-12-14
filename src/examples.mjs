import { execFileSync } from 'node:child_process'
import { extOf, LANG_EXT } from './files.mjs'

// `lesson-lint examples <rev>`: test examples for a draft from a fix. The lines a bug-fix commit (or a commit that
// answers a review comment) removed are candidates for `tests.invalid`, the lines it added for `tests.valid`.
// The agent still writes the rule and picks the examples that show the lesson; this saves copying them by hand.

const LANG_OF = Object.fromEntries(Object.entries(LANG_EXT).flatMap(([lang, exts]) => exts.map(e => [e, lang])))
const COMMENT = /^\s*(\/\/|\/\*|\*|#|<!--)/

/**
 * Hunks of a unified diff (`git show -U0`) as examples per file: each hunk's removed lines become one `invalid`
 * candidate and its added lines one `valid` candidate, with blank and comment-only lines dropped.
 * Only files in a language lesson-lint checks are kept.
 * @param {string} diff
 * @returns {{file: string, language: string, invalid: string[], valid: string[]}[]}
 */
export function diffExamples(diff) {
  const files = []
  let cur = null, hunk = null
  const flush = () => {
    const h = hunk
    hunk = null // a hunk of a skipped file must not leak into the next one
    if (!cur || !h) return
    for (const [key, lines] of [['invalid', h.removed], ['valid', h.added]]) {
      const kept = lines.filter(l => l.trim() && !COMMENT.test(l))
      if (!kept.length) continue
      // Common indentation off, so the snippet parses on its own.
      const pad = Math.min(...kept.map(l => /^\s*/.exec(l)[0].length))
      const text = kept.map(l => l.slice(pad)).join('\n')
      if (!cur[key].includes(text)) cur[key].push(text)
    }
  }
  for (const line of String(diff).split(/\r?\n/)) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line)
    if (file) {
      flush()
      const language = LANG_OF[extOf(file[1])]
      cur = language ? { file: file[1], language, invalid: [], valid: [] } : null
      if (cur) files.push(cur)
      continue
    }
    if (line.startsWith('diff --git') || line.startsWith('--- ')) { flush(); continue }
    if (line.startsWith('@@')) { flush(); hunk = { removed: [], added: [] }; continue }
    if (!hunk) continue
    if (line.startsWith('-')) hunk.removed.push(line.slice(1))
    else if (line.startsWith('+')) hunk.added.push(line.slice(1))
  }
  flush()
  return files.filter(f => f.invalid.length || f.valid.length)
}

/**
 * diffExamples for a commit, with what the draft's metadata should cite.
 * @param {string} root
 * @param {string} rev a commit (sha, branch, HEAD~1...)
 * @returns {{commit: string, subject: string, reference: string, files: ReturnType<typeof diffExamples>}}
 */
export function commitExamples(root, rev) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  let head
  try { head = git(['show', '-s', '--format=%H%n%s', rev]).split('\n') } catch { throw new Error(`${rev} is not a commit in this repository`) }
  const [commit, subject] = head
  const diff = git(['show', '--format=', '-U0', '--no-color', '--no-ext-diff', '--find-renames', commit])
  return { commit, subject, reference: `commit ${commit.slice(0, 12)}: ${subject}`, files: diffExamples(diff) }
}
