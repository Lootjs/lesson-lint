import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Find the directives in agent instruction files (CLAUDE.md, AGENTS.md, ...) and guess which ones a syntax rule
// can check. It is a heuristic triage for the agent, not a decision: "rule" = worth drafting, "maybe" = look closer,
// "text" = judgement, process or agent behaviour; leave it as text.

export const INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', '.cursorrules', '.github/copilot-instructions.md', 'GEMINI.md']

const DIRECTIVE = /\b(never|don'?t|do not|avoid|always|must|mustn'?t|should(?:n'?t)?|only|instead of|rather than|prefer|no longer|forbidden|not allowed|banned|legacy)\b|(никогда|не\s+(используй|пиши|вызывай|импортируй|добавляй|делай)|вместо|только|запрещено|нельзя|всегда)/i

// Code-shaped things a pattern can match: calls, member access, import paths, tags, sigils.
const CODE_TOKEN = /`([^`]+)`/g
const LOOKS_LIKE_CODE = /[().<>@$\/=]|^[a-z]+[A-Z]\w*$|^[A-Z][a-z]+[A-Z]\w*$|^(any|eval|var|let|const|default|async|await|this|new)$/

const SYNTAX_WORDS = [
  [/\bimports?\b|\bimporting\b|\bfrom ['"`]|\brequire\(/i, 'import'],
  [/\b(call|calls|calling|invoke)\b/i, 'call'],
  [/\bconsole\.\w+|\bdebugger\b|\beval\b|innerHTML|\bany\b(?= type|`)/i, 'banned API'],
  [/\b(export default|default exports?|named exports?)\b/i, 'export'],
  [/\boptions api\b|<script setup|defineComponent|\bv-html\b/i, 'framework form'],
  [/\b(wrap(ped)? (it )?in|through the|via the|use the) `?\w+/i, 'required wrapper'],
  [/\b(component|composable|hook|function|method|class|decorator|selector|prop)s?\b/i, 'code construct'],
  [/(импорт|вызов|вызыва|оберн|функци|компонент)/i, 'code construct (ru)'],
]

const TEXT_WORDS = [
  [/\b(read|re-read|open|grep|search|look up|walk the tree|browse)\b/i, 'reading / search habit'],
  [/\b(verify|check|guess|invent|assume|confirm|make sure|double-check)\b/i, 'verification habit'],
  [/\b(ask|tell|say|explain|report|mention|reply|answer|show|print)\b/i, 'communication'],
  [/\b(commit|push|merge request|pull request|MR|PR|branch|release|deploy|CI job|pipeline)\b/, 'process'],
  [/\b(run|install|update|upgrade|rebuild|restart)\b/i, 'commands'],
  [/\b(minimum|minimal|abstraction|DRY|rule of three|readab\w+|simple|deliberate\w*|reasonabl\w+|unnecessary|extra|early|short functions|single responsibility|edge cases|style)\b/i, 'judgement'],
  [/\b(docs?|documentation|README|comments?|design|plan|spec)\b/i, 'docs / design'],
  [/(читай|проверь|уточни|спроси|скажи|объясни|коммит|запуска|минимальн)/i, 'habit / process (ru)'],
]

/** Directive lines of one Markdown file: [{ line, text }]. Wrapped bullet lines are joined to their bullet. */
export function directives(markdown) {
  const lines = markdown.split(/\r?\n/)
  const out = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; continue }
    if (inFence || !l.trim() || /^\s*#/.test(l) || /^\s*\|/.test(l)) continue
    const indent = /^\s*/.exec(l)[0].length
    let text = l.trim()
    let j = i + 1
    if (/^([-*+]|\d+\.)\s/.test(text)) {
      while (j < lines.length && lines[j].trim() && /^\s*/.exec(lines[j])[0].length > indent && !/^\s*([-*+]|\d+\.)\s/.test(lines[j])) text += ' ' + lines[j++].trim()
    }
    text = text.replace(/^([-*+]|\d+\.)\s+/, '').replace(/^\*\*[^*]+\*\*:?\s*/, '')
    if (DIRECTIVE.test(text)) out.push({ line: i + 1, text })
    i = j - 1
  }
  return out
}

/** Score one directive. Positive means a syntax rule can likely check it. */
export function classify(text) {
  const why = []
  let score = 0
  const code = [...text.matchAll(CODE_TOKEN)].map(m => m[1]).filter(t => LOOKS_LIKE_CODE.test(t.trim()))
  if (code.length) { score += Math.min(code.length, 3); why.push(`code: ${code.slice(0, 3).join(', ')}`) }
  for (const [re, label] of SYNTAX_WORDS) if (re.test(text)) { score += 1; why.push(`+${label}`) }
  for (const [re, label] of TEXT_WORDS) if (re.test(text)) { score -= 1.5; why.push(`-${label}`) }
  if (!code.length) score -= 1
  // A ban on a concrete code thing is the strongest signal: "never `from 'x'`", "don't use `console.log`".
  if (code.length && /\b(never|don'?t|do not|avoid|no|not)\b|legacy|никогда|не\s/i.test(text)) { score += 1.5; why.push('+ban on code') }
  const verdict = score >= 2.5 ? 'rule' : score >= 1 ? 'maybe' : 'text'
  return { score: Math.round(score * 10) / 10, verdict, why }
}

/** Candidates from instruction files under `root` (or the given files). */
export function candidates(root, files) {
  const list = files?.length ? files : INSTRUCTION_FILES.filter(f => existsSync(join(root, f)))
  const out = []
  for (const f of list) {
    const p = join(root, f)
    if (!existsSync(p)) continue
    for (const d of directives(readFileSync(p, 'utf8'))) out.push({ file: f, ...d, ...classify(d.text) })
  }
  return out.sort((a, b) => b.score - a.score)
}
