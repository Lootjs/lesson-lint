import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, posix, relative } from 'node:path'
import { inSkippedDir, listFiles, toPosix } from './files.mjs'

// Find the directives in agent instruction files (CLAUDE.md, AGENTS.md, ...) and guess which ones a syntax rule
// can check. It is a heuristic triage for the agent, not a decision: "rule" = worth drafting, "maybe" = look closer,
// "text" = judgement, process or agent behaviour; leave it as text.

export const INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', '.cursorrules', '.github/copilot-instructions.md', 'GEMINI.md']

// Project skills hold lessons too ("in this repo, import X by sub-path"). lesson-lint's own skill is left out: its
// bullets are about writing rules, not about the project's code.
export const SKILL_DIRS = ['.claude/skills', '.agents/skills']
const OWN_SKILL = 'lesson-to-rule'

// Claude Code also loads every Markdown file under .claude/rules, and a directory's own instruction file when the agent
// works there.
const RULES_DIR = '.claude/rules'
const NESTED = /\/(CLAUDE|AGENTS|GEMINI|CLAUDE\.local)\.md$|\/\.claude\/rules\/.*\.md$/

/** Files under `dirs` whose name `wanted` accepts, as POSIX paths relative to `root`. Reads the disk: these directories may be gitignored. */
function filesUnder(root, dirs, wanted) {
  const out = []
  const walk = (dir, depth) => {
    let entries
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }) } catch { return }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory() && e.name !== 'node_modules' && depth < 6) walk(rel, depth + 1)
      else if (e.isFile() && wanted(e.name)) out.push(rel)
    }
  }
  for (const d of dirs) walk(d, 0)
  return out
}

/** Every SKILL.md under the project's skill directories, as POSIX paths relative to `root`, except lesson-lint's own. */
export function skillFiles(root) {
  return filesUnder(root, SKILL_DIRS, name => name === 'SKILL.md').filter(f => !isOwnSkill(root, f))
}

/**
 * Local text files a Markdown file points to, as POSIX paths relative to the project root: `@path` imports and [links](path).
 * Code spans and fences are left out, and so are paths outside the project and in dependency directories.
 */
export function linkedFiles(file, markdown) {
  const text = markdown.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1.*$/gm, '').replace(/(`+)[^`][\s\S]*?\1/g, '')
  const found = [
    ...[...text.matchAll(/(?:^|[\s(])@([^\s`)]+)/g)].map(m => m[1].replace(/[.,;:!?]+$/, '')),
    ...[...text.matchAll(/(?<!!)\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))/g)].map(m => {
      const target = (m[1] ?? m[2]).replace(/[#?].*$/, '')
      try { return decodeURIComponent(target) } catch { return target }
    }),
  ]
  const out = new Set()
  for (const target of found) {
    if (!/\.(md|mdc|markdown|txt)$/i.test(target) || /^([a-z][\w+.-]*:|~|\/\/)/i.test(target)) continue
    const rel = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(file), target))
    if (!rel.startsWith('../') && !inSkippedDir(rel)) out.add(rel)
  }
  return [...out]
}

/**
 * The files `candidates` reads by default, as [{ file, via }]: instruction files at the root and in directories,
 * .claude/rules, project skills, and the local files these point to (`via` is the file that does). Each file comes once,
 * also when it is linked twice, in a cycle, or through a symlink.
 */
export function instructionSources(root) {
  const queue = [
    ...INSTRUCTION_FILES.filter(f => existsSync(join(root, f))),
    ...filesUnder(root, [RULES_DIR], name => name.endsWith('.md')),
    ...listFiles(root, f => NESTED.test('/' + f)).sort(),
    ...skillFiles(root),
  ].map(file => ({ file }))
  const top = realpathSync.native(root)
  const seen = new Set()
  const out = []
  for (const s of queue) {
    let real
    try { real = realpathSync.native(join(root, s.file)); if (!statSync(real).isFile()) continue } catch { continue } // a dead link
    if (seen.has(real)) continue
    seen.add(real)
    if (s.via) {
      const rel = toPosix(relative(top, real))
      if (rel.startsWith('../') || isAbsolute(rel) || isOwnSkill(root, s.file)) continue // a symlink out of the project
    }
    out.push(s)
    for (const file of linkedFiles(s.file, readFileSync(real, 'utf8'))) queue.push({ file, via: s.file })
  }
  return out
}

function isOwnSkill(root, rel) {
  if (rel.split('/').at(-2) === OWN_SKILL) return true
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(root, rel), 'utf8'))
  return Boolean(head && new RegExp(`^name:\\s*['"]?${OWN_SKILL}['"]?\\s*$`, 'm').test(head[1]))
}

const DIRECTIVE = /\b(never|don'?t|do not|avoid|always|must|mustn'?t|should(?:n'?t)?|only|instead of|rather than|prefer|no longer|forbidden|not allowed|banned|legacy)\b|(никогда|не\s+(используй|пиши|вызывай|импортируй|добавляй|делай)|вместо|только|запрещено|нельзя|всегда)/i

// Each directive is scored clause by clause and keeps its best clause: "Handle errors explicitly; don't swallow
// exceptions" is judgement in its first clause and a checkable ban in its second.

// Code-shaped things a pattern can match: calls, member access, import paths, tags, sigils.
const CODE_TOKEN = /`([^`]+)`/g
const LOOKS_LIKE_CODE = /[().<>@$\/=]|^[a-z]+[A-Z]\w*$|^[A-Z][a-z]+[A-Z]\w*$|^(any|eval|var|let|const|default|async|await|this|new|debugger)$/
// Backticked things that are not code in a source file: file names, globs, directories, commands, env vars, URLs.
const NOT_CODE = [
  /^[\w@~#.*{}\[\],/-]+\.(json|md|ya?ml|toml|lock|txt|html|config\.\w+|[cm]?[jt]sx?|vue|s?css)$/i,
  /^[\w.*~#-]+\/$/,
  /^(pnpm|npm|npx|yarn|bun|git|node|eslint|nuxt|vite|vitest|sh|make|docker)\b/,
  /^[A-Z][A-Z0-9_]+(=.*)?$/,
  /^https?:|^[\w-]+\.(com|online|io|dev|net|org)\b/,
  /\s/,
]
const isCode = t => LOOKS_LIKE_CODE.test(t) && !NOT_CODE.some(re => re.test(t.trim())) || /^[\w$.]+\(.*\)$|^<\w|^@[\w-]+\/[\w-]|^import\s/.test(t.trim())

// Checkable code ideas named without backticks.
const CODE_WORDS = /\bconsole\.\w+|\bdebugger\b|\beval\b|innerHTML|\bv-html\b|options api|\bmutat\w* props\b|\bswallow\w* (exceptions|errors)\b|\bempty catch\b|\bexport default\b|\bdefault exports?\b|@[\w-]+\/[\w-]+|\baxios\b|\$fetch\b|\bnew Date\(\)|\bsetTimeout\b|\blocalStorage\b|\bwindow\b|\bprocess\.env\b|\bimports? (from|across|of)\b|\bimport\b[^.]{0,40}\b(only|through|via)\b|импорт/i

const BAN = /(^|[,:(]\s*|\b(and|or|but)\s+)(never|don'?t|do not|avoid|no|zero|stop|mustn'?t|must not|not)\b|\b(never|not allowed|forbidden|banned|legacy)\b|(никогда|нельзя|запрещено|не\s+(используй|импортируй|вызывай|пиши|импортируем|используем|вызываем))/i
const REQUIRE = /^(always|use|prefer|only|import|wrap|pass|write|put|keep)\b|\b(only|must|always|instead of|rather than|sub-path|everywhere)\b|(только|всегда|вместо)/i
// After a ban: a verb about code ("don't import X") or about the agent's own work ("don't guess X").
const CODE_VERB = /\b(never|don'?t|do not|avoid|no|stop)\s+(\w+\s+){0,2}(use|using|import|importing|call|calling|leave|mutate|swallow|poke|stub|spawn|hardcode|concatenate|nest|instantiate|access|throw|catch|export|wrap)\b/i
const AGENT_VERB = /\b(never|don'?t|do not|stop)\s+(\w+\s+){0,2}(guess|read|re-read|open|invent|assume|reference|refer|push|ask|print|show|rely|confuse|restate|retell|duplicate|create|introduce|change|reinvent|keep|walk|write extra|add what|add co|run|commit|copy)\b/i

const TEXT_WORDS = [
  [/\b(read|re-read|open|grep|search|look up|walk the tree|browse|ls|glob)\b/i, 'reading / search habit'],
  [/\b(verify|check|guess|invent|assume|confirm|make sure|double-check)\b/i, 'verification habit'],
  [/\b(ask|tell|say|explain|report|mention|reply|answer)\b/i, 'communication'],
  [/\b(commits?|push|merge request|pull request|MRs?|PRs?|branch|release|deploy|CI|pipeline|ticket)\b/, 'process'],
  [/\b(minimum|minimal|abstraction|DRY|rule of three|readab\w+|deliberate\w*|reasonabl\w+|unnecessary|extra|early return|short functions|single responsibility|edge cases|style)\b/i, 'judgement'],
  [/\b(docs?|documentation|README|design|plan|spec|architecture)\b/i, 'docs / design'],
  [/(читай|проверь|уточни|спроси|скажи|объясни|коммит|запуска|минимальн|пушить)/i, 'habit / process (ru)'],
]

const clausesOf = text => text.split(/(?<=[.;!?:])\s+(?=[A-ZА-Я`*(])|;\s+|\s+[—–]\s+/).map(s => s.trim()).filter(Boolean)

function scoreClause(c) {
  const why = []
  const code = [...c.matchAll(CODE_TOKEN)].map(m => m[1]).filter(isCode)
  const words = c.match(CODE_WORDS)
  const ban = BAN.test(c), req = REQUIRE.test(c)
  let s = 0
  if (code.length) { s += Math.min(code.length, 2); why.push(`code: ${code.slice(0, 3).join(', ')}`) }
  if (words) { s += 1.5; why.push(`+${words[0]}`) }
  if (!code.length && !words) s -= 1
  if (ban) { s += 1; why.push('+ban') } else if (req) { s += 0.5; why.push('+requirement') }
  if (!ban && !req) { s -= 2.5; why.push('-describes, does not direct') }
  if (CODE_VERB.test(c)) { s += 1.5; why.push('+code verb') }
  if (AGENT_VERB.test(c)) { s -= 3; why.push('-agent behaviour') }
  for (const [re, label] of TEXT_WORDS) if (re.test(c)) { s -= 1.5; why.push(`-${label}`) }
  return { score: s, why }
}

/** Directive lines of one Markdown file: [{ line, text }]. Wrapped bullet lines are joined to their bullet. */
export function directives(markdown) {
  const lines = markdown.split(/\r?\n/)
  const out = []
  let inFence = false
  // YAML front matter (a skill's name and description) is metadata, not guidance. Line numbers stay the file's.
  let start = 0
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l))
    if (end > 0) start = end + 1
  }
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]
    if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; continue }
    if (inFence || !l.trim() || /^\s*#/.test(l) || /^\s*\|/.test(l)) continue
    const indent = /^\s*/.exec(l)[0].length
    let text = l.trim()
    let j = i + 1
    if (/^([-*+]|\d+\.)\s/.test(text)) {
      while (j < lines.length && lines[j].trim() && /^\s*/.exec(lines[j])[0].length > indent && !/^\s*([-*+]|\d+\.)\s/.test(lines[j])) text += ' ' + lines[j++].trim()
    }
    text = text.replace(/<!--.*?-->/g, '').trim().replace(/^([-*+]|\d+\.)\s+/, '').replace(/^\*\*[^*]+\*\*:?\s*/, '')
    if (DIRECTIVE.test(text)) out.push({ line: i + 1, text })
    i = j - 1
  }
  return out
}

/** Score one directive. Positive means a syntax rule can likely check it. */
export function classify(text) {
  let best = null
  for (const c of clausesOf(text)) {
    const r = scoreClause(c)
    if (!best || r.score > best.score) best = { ...r, clause: c }
  }
  const score = Math.round((best?.score ?? -5) * 10) / 10
  const verdict = score >= 3 ? 'rule' : score >= 1.5 ? 'maybe' : 'text'
  return { score, verdict, why: best?.why ?? [], clause: best?.clause ?? '' }
}

/** Candidates from the instruction files under `root` (see instructionSources), or from the given files alone. */
export function candidates(root, files) {
  const list = files?.length ? files.map(file => ({ file })) : instructionSources(root)
  const out = []
  for (const { file: f, via } of list) {
    const p = join(root, f)
    if (!existsSync(p)) continue
    for (const d of directives(readFileSync(p, 'utf8'))) out.push({ file: f, ...(via ? { via } : {}), ...d, ...classify(d.text) })
  }
  return out.sort((a, b) => b.score - a.score)
}
