// Minimal glob matcher for rule `files` / `ignores`: `**`, `*`, `?`, `{a,b}`, `[abc]`.
// Paths are POSIX and relative to the project root. A pattern without a slash matches the base name
// anywhere (`*.test.ts`), like .gitignore and ast-grep.

const cache = new Map()

export function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/'
        i += slashAfter ? 2 : 1
        re += slashAfter ? '(?:.*/)?' : '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) { re += '\\{'; continue }
      re += '(?:' + glob.slice(i + 1, end).split(',').map(alt => globToRegExp(alt).source.slice(1, -1)).join('|') + ')'
      i = end
    } else if (c === '[') {
      const end = glob.indexOf(']', i)
      if (end < 0) { re += '\\['; continue }
      re += '[' + glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']'
      i = end
    } else re += escape(c)
  }
  return new RegExp('^' + re + '$')
}

function escape(s) {
  return s.replace(/[.+^$()|\\\]]/g, '\\$&')
}

export function matchGlob(path, glob) {
  let g = glob.replace(/^\.\//, '')
  if (!g.includes('/')) g = '**/' + g
  // Like .gitignore, a pattern that names a directory covers everything in it: `src`, `src/`, `legacy/**`.
  g = g.replace(/\/$/, '')
  let re = cache.get(g)
  if (!re) cache.set(g, (re = globToRegExp(g)))
  if (re.test(path)) return true
  for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) if (re.test(path.slice(0, i))) return true
  return false
}

/** True when the rule applies to `path`: no `files` means every file of its language. */
export function inScope(path, { files, ignores } = {}) {
  if (ignores?.some(g => matchGlob(path, g))) return false
  return !files?.length || files.some(g => matchGlob(path, g))
}
