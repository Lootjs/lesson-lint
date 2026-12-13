import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

// Which files a rule of each ast-grep language reads. `.vue` files are split into blocks:
// `<script>` / `<script setup>` go to TypeScript, Tsx or JavaScript by their `lang`; the whole file goes to Html.
export const LANG_EXT = {
  TypeScript: ['.ts', '.mts', '.cts'],
  Tsx: ['.tsx'],
  JavaScript: ['.js', '.mjs', '.cjs', '.jsx'],
  Html: ['.html', '.htm', '.vue'],
  Css: ['.css'],
}
export const LANGS = Object.keys(LANG_EXT)
const ALIASES = { ts: 'TypeScript', typescript: 'TypeScript', tsx: 'Tsx', js: 'JavaScript', javascript: 'JavaScript', jsx: 'JavaScript', html: 'Html', css: 'Css' }

export function normLang(lang) {
  if (LANGS.includes(lang)) return lang
  return ALIASES[String(lang).toLowerCase()] ?? null
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.nuxt', '.output', '.next', '.svelte-kit', '.turbo', '.cache', 'vendor'])
const ALL_EXT = new Set(Object.values(LANG_EXT).flat())

export const toPosix = p => p.split(sep).join('/')

export function extOf(path) {
  const m = /\.[^./]+$/.exec(path)
  return m ? m[0].toLowerCase() : ''
}

/** Source files of the project, POSIX paths relative to `root`. Uses git (tracked + untracked, not ignored) when it can. */
export function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
    return out.split('\0').filter(f => f && ALL_EXT.has(extOf(f)) && !f.split('/').some(d => SKIP_DIRS.has(d)))
  } catch {
    return walk(root, root)
  }
}

function walk(root, dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.') && name !== '.lessons') continue
    const full = join(dir, name)
    const st = lstatSync(full, { throwIfNoEntry: false }) // lstat: symlinked directories are not followed
    if (!st) continue
    if (st.isDirectory()) walk(root, full, out)
    else if (ALL_EXT.has(extOf(name))) out.push(toPosix(relative(root, full)))
  }
  return out
}

/**
 * The parts of a file that a rule in `lang` should parse: [{ src, line, column }], where line/column
 * are the 0-based offset of `src` inside the file.
 */
export function sourcesFor(path, text, lang) {
  const ext = extOf(path)
  if (ext === '.vue') {
    if (lang === 'Html') return [{ src: text, line: 0, column: 0 }]
    return vueScripts(text).filter(s => s.lang === lang)
  }
  return LANG_EXT[lang]?.includes(ext) ? [{ src: text, line: 0, column: 0 }] : []
}

const SCRIPT_RE = /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script\s*>/gi

export function vueScripts(text) {
  const out = []
  for (const m of text.matchAll(SCRIPT_RE)) {
    const attrs = m[1]
    const lang = /\blang\s*=\s*["']?(\w+)/i.exec(attrs)?.[1]?.toLowerCase()
    const start = m.index + '<script'.length + attrs.length + 1
    const before = text.slice(0, start)
    const line = before.split('\n').length - 1
    const column = start - (before.lastIndexOf('\n') + 1)
    out.push({ src: m[2], line, column, lang: lang === 'ts' ? 'TypeScript' : lang === 'tsx' ? 'Tsx' : 'JavaScript' })
  }
  return out
}

/** Languages a file can be read as (a `.vue` file can be both Html and its script language). */
export function langsOf(path) {
  const ext = extOf(path)
  return LANGS.filter(l => LANG_EXT[l].includes(ext) || (ext === '.vue' && l !== 'Css'))
}
