import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extOf, LANG_EXT, toPosix } from './files.mjs'
import { GUARDED, needsApproval, restoreAfterBash, saveSnapshot, untrustedChanges } from './guard.mjs'
import { committedFiles, markTurn, readTurn, startTurn } from './turn.mjs'

// Claude Code hooks. Each reads the hook JSON from stdin and returns { stdout, code }. Other agents reach them through
// agents.mjs, which translates both ways.
// napi is loaded lazily so a hook on a file we cannot lint costs only Node's startup.
//
//   post-tool-use       after Edit/Write: lint the edited file, feed violations over the baseline back to the agent;
//                       after Bash: restore guarded files the command changed (guard.mjs)
//   pre-tool-use        before Edit/Write: refuse direct edits of guarded files (rules, tests, baseline, exports);
//                       before Bash: snapshot them, and ask the user before `add --baseline` / `add --update`
//   stop                before the agent finishes: refuse guarded files changed outside lesson-lint, then lint every
//                       file changed in the working tree or committed this turn (catches edits made through Bash), once
//   user-prompt-submit  record where the turn starts (turn.mjs); when the user's message reads like a code correction, remind the agent of the skill; when it
//                       repeats a correction from an earlier session that no rule covers, quote both

const LINTABLE = new Set(Object.values(LANG_EXT).flat())

/**
 * The lint engine (rules.mjs / scan.mjs need @ast-grep/napi). Installed as a Claude Code plugin, lesson-lint has no
 * node_modules of its own, so it falls back to the copy installed in the project (`npm i -D lesson-lint`).
 */
async function engine(root, name) {
  try {
    return await import(`./${name}.mjs`)
  } catch (e) {
    if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e
    const local = join(root, 'node_modules', 'lesson-lint', 'src', `${name}.mjs`)
    if (existsSync(local)) return import(pathToFileURL(local).href)
    throw new Error('the lint engine is not installed: run `npm i -D lesson-lint` in the project')
  }
}

// Projects that never ran `lesson-lint init` are left alone: no napi load, no output.
const hasRules = root => existsSync(join(root, '.lessons', 'rules'))

/** `input.root` comes from an adapter (agents.mjs): other agents do not set CLAUDE_PROJECT_DIR. */
export function projectRoot(input) {
  return input.root || process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
}

export function relPath(root, file) {
  if (!file) return null
  let abs = isAbsolute(file) ? file : resolve(root, file)
  // On Windows the agent may spell a path in another case; baseline keys and globs use the real one.
  if (process.platform === 'win32') {
    try { abs = realpathSync.native(abs); root = realpathSync.native(root) } catch { /* not there: keep as given */ }
  }
  const rel = toPosix(relative(root, abs))
  return rel.startsWith('../') || isAbsolute(rel) ? null : rel
}

const editedFile = input => {
  const p = input.tool_input?.file_path ?? input.tool_input?.notebook_path
  return typeof p === 'string' ? p : null
}

// Pairs the snapshot taken before a Bash call with the check after it.
const bashId = input => input.tool_use_id ?? `${input.session_id}\0${input.tool_input?.command}`

const WORKFLOW = 'Rules change only through a draft in .lessons/drafts/ and `npx lesson-lint add <draft> --update`, which re-runs the rule\'s tests; the baseline changes only through `npx lesson-lint add --baseline` or `npx lesson-lint baseline --prune`; the ESLint/oxlint files are regenerated from them by `npx lesson-lint export`. Change a rule only when the user asked for it.'

export async function postToolUse(input) {
  const root = projectRoot(input)
  if (input.tool_name === 'Bash') return postBash(root, input)
  const file = relPath(root, editedFile(input))
  if (!file || !LINTABLE.has(extOf(file)) || file.startsWith('.lessons/') || !hasRules(root)) return ok()
  const { loadRules } = await engine(root, 'rules')
  const rules = loadRules(root)
  if (!rules.length) return ok()
  const { compareBaseline, lintFile, markOld, readBaseline } = await engine(root, 'scan')
  const { fresh, frozen } = compareBaseline(lintFile(root, rules, file), readBaseline(root), [file])
  markOld(root, rules, fresh)
  const log = { root, session: input.session_id, file, flagged: ruleCounts(fresh.filter(v => !v.old)) }
  if (!fresh.length) return { ...ok(), log }
  return { ...json({ decision: 'block', reason: report(fresh, rules, frozen) }), log }
}

export async function stop(input) {
  if (input.stop_hook_active) return ok()
  const root = projectRoot(input)
  if (!hasRules(root)) return ok()
  // Checked before the ratchet below writes the baseline, which would otherwise build on an untrusted one.
  const untrusted = untrustedChanges(root)
  if (untrusted.length) {
    return { log: { root, session: input.session_id, untrusted }, ...json({
      decision: 'block',
      reason: `lesson-lint: ${untrusted.join(', ')} changed outside lesson-lint commands. If you changed ${untrusted.length > 1 ? 'them' : 'it'}, restore ${untrusted.length > 1 ? 'them' : 'it'} (\`git checkout -- <file>\`; delete a new file) and go through the draft workflow instead: ${WORKFLOW} If the user made the change, tell the user that lesson-lint flagged it.`,
    }) }
  }
  const { loadRules } = await engine(root, 'rules')
  const rules = loadRules(root)
  if (!rules.length) return ok()
  // A rule that cannot run checks nothing. The agent may not fix it (rules are guarded), so the user hears about it,
  // once per session and without a block; its baseline stays, since scan() leaves it out of `active`.
  const broken = brokenNote(root, input.session_id, rules)
  const { changedFiles, compareBaseline, markOld, readBaseline, scan, writeBaseline } = await engine(root, 'scan')
  const turn = readTurn(root, input.session_id)
  const committed = new Set(committedFiles(root, turn).filter(f => LINTABLE.has(extOf(f))))
  const files = [...new Set([...changedFiles(root), ...committed])]
  if (!files.length) markTurn(root, input.session_id, true)
  if (!files.length) return broken ? { ...json({ systemMessage: broken }), log: { root, session: input.session_id, broken: true } } : ok()
  const { violations, files: scanned, active } = scan(root, { files, rules })
  const baseline = readBaseline(root)
  const { fresh, frozen, stale } = compareBaseline(violations, baseline, scanned, active)
  // In a file committed this turn, HEAD already has the new match: the turn's first commit tells what is old.
  markOld(root, rules, fresh, file => committed.has(file) && turn.head || 'HEAD')
  if (!fresh.length) markTurn(root, input.session_id, true)
  // Ratchet: an old violation fixed in a changed file leaves the baseline, so it cannot come back unnoticed.
  for (const s of stale) baseline[s.rule][s.file] = s.keep
  if (stale.length) {
    writeBaseline(root, baseline)
    // ESLint fails on suppressions that no longer occur, so the exported baseline follows the ratchet.
    const { formats, writeExports } = await engine(root, 'export')
    if (formats(root).length) writeExports(root)
  }
  const log = { root, session: input.session_id, files: scanned.length, flagged: ruleCounts(fresh.filter(v => !v.old)), lowered: stale.length, ...(broken ? { broken: true } : {}) }
  if (!fresh.length) return { ...(broken ? json({ systemMessage: broken }) : ok()), log }
  return { ...json({ decision: 'block', reason: report(fresh, rules, frozen) + '\n(Checked at stop: these files changed in the working tree or in a commit made this turn, possibly through Bash.)' + (broken ? `\n${broken} Tell the user.` : '') }), log }
}

/**
 * The broken rules not yet reported in this session, as one message; '' when there are none. Reported rules are kept
 * in the temp directory per session, keyed by id and error, so a rule that breaks differently is reported again.
 */
function brokenNote(root, session, rules) {
  const broken = rules.filter(r => r.errors?.length)
  if (!broken.length) return ''
  const sha = t => createHash('sha1').update(String(t)).digest('hex').slice(0, 16)
  const file = join(tmpdir(), 'lesson-lint', sha(root).slice(0, 12), `broken-${sha(session ?? '')}.json`)
  let seen = []
  try { seen = JSON.parse(readFileSync(file, 'utf8')) } catch { /* first report in this session */ }
  const key = r => `${r.id}\0${r.errors.join('; ')}`
  const todo = broken.filter(r => !seen.includes(key(r)))
  if (!todo.length) return ''
  try { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify([...seen, ...todo.map(key)])) } catch { /* reported again next time */ }
  return `lesson-lint: ${todo.length} rule(s) cannot run and check nothing: ${todo.map(r => `${r.id} (${r.file ? `${r.file}: ` : ''}${r.errors.join('; ')})`).join(', ')}. Fix ${todo.length > 1 ? 'them' : 'it'} through a draft and \`npx lesson-lint add <draft> --update\`; \`npx lesson-lint test\` shows the errors.`
}

function postBash(root, input) {
  if (!hasRules(root)) return ok()
  const restored = restoreAfterBash(root, bashId(input))
  if (!restored.length) return ok()
  return { log: { root, session: input.session_id, restored }, ...json({
    decision: 'block',
    reason: `lesson-lint restored ${restored.join(', ')}: the command changed ${restored.length > 1 ? 'these files' : 'this file'}, and only lesson-lint commands may. ${WORKFLOW} Run a lesson-lint command on its own, not chained with other commands.`,
  }) }
}

export function preToolUse(input) {
  const root = projectRoot(input)
  if (input.tool_name === 'Bash') return preBash(root, input)
  const file = relPath(root, editedFile(input))
  if (!file || !GUARDED.test(file)) return ok()
  return { log: { root, session: input.session_id, file, denied: true }, ...json({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `${file} is managed by lesson-lint. ${WORKFLOW}`,
    },
  }) }
}

function preBash(root, input) {
  if (!hasRules(root)) return ok()
  saveSnapshot(root, bashId(input))
  if (!needsApproval(input.tool_input?.command)) return ok()
  return { log: { root, session: input.session_id, asked: true }, ...json({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'lesson-lint: `add --baseline` freezes every current match of the rule, new ones included, and `add --update` replaces a rule. Approve only if you reviewed the matches or the rule change.',
    },
  }) }
}

// "don't use X", "use X instead of Y", "no X", "X is banned", "не используй X", "X запрещён", "вместо X".
// Tuned on test/fixtures/corrections/tune.json and checked on heldout.json (scripts/eval-corrections.mjs).
// CODE is a token that looks like code: `quoted`, a dotted or called name, a $/@ name, a path or camelCase.
const CODE = String.raw`(?:\x60[^\x60\n]+\x60|[\w$@/-]*[.$@/(][\w$@/().-]*|[a-z]+[A-Z]\w*)`
const CORRECTION = [
  /\b(don'?t|do not|never|stop|avoid|no more|shouldn'?t|should not|must not|mustn'?t|can'?t|cannot)\s+(use|using|call|calling|import|importing|write|writing|add|adding|put|putting|leave|leaving|hardcode|hardcoding)\b/i,
  /\bwe\s+(don'?t|do not|never)\s+(use|call|import|write|put)\b/i,
  /\b(make|turn)\s+(this|that|it)\s+(into\s+)?a\s+(lint\s+)?rule\b|\blint rule\b/i,
  /\b(use|prefer|import)\b[^.?!\n]{1,60}\b(instead of|rather than|not)\b/i,
  /\binstead of\b[^.?!\n]{1,60}\b(use|call|import)\b/i,
  /\bshould be\b[^.?!\n]{1,60}\bnot\b/i,
  /\b(is|are)\s+(banned|forbidden|prohibited|not allowed)\b/i,
  new RegExp(String.raw`(^|[.!\n]\s*)[Nn][Oo]\s+(more\s+)?${CODE}`),
  /(не\s+(используй|используйте|пиши|пишите|вызывай|импортируй|импортируйте|добавляй|применяй|делай так)|никогда не|перестань|хватит\s+(использовать|писать|оставлять)|(сделай|оформи)\s+(это\s+)?(в\s+)?(lint-?|линт-?)?правил|вместо\s+\S+\s+(используй|пиши|бери)|(^|\s)используй\s[^.?!\n]{1,60}[,\s]а не\s)/i,
  /(^|[\s(])(используй|используйте|пиши|пишите|бери|берите)\s[^?!\n]{1,60}\sвместо\s/i,
  /(^|[\s,])(не|ни в коем случае не)\s+(надо|нужно|стоит|следует)\s+(использовать|импортировать|писать|вызывать|тащить|оставлять|добавлять|применять)/i,
  /(^|\s)мы\s+(не|никогда не)\s+(используем|пишем|импортируем|вызываем|применяем)/i,
  /(^|\s)(запрещ[её]н[аоы]?|запрещено|нельзя(?!\s+ли))(\s|[.!,]|$)/i,
  /больше\s+(\S+\s+)?не\s+(делай|пиши|используй|оставляй|тащи|добавляй|вызывай)/i,
  /долж(ен|на|но|ны)\s+быть\s[^?!\n]{1,60}\sа не\s/i,
  /^\s*без\s+\S+\s*,?\s*(пожалуйста|плиз)\s*[.!]?\s*$/i,
]

/** Prompt text with fenced code, quoted logs and questions removed: only what the user says, not what they paste or ask. */
function said(prompt) {
  return String(prompt ?? '').slice(0, 4000)
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .split('\n').filter(l => !/^\s*(>|at\s|\w*(Error|Warning):)/.test(l)).join('\n')
    .replace(/[^.!?\n]*\?+/g, '\n')
}

/**
 * Whether a user's prompt reads like a correction of how code is written. Questions, pasted code and
 * long pasted text do not count.
 * @param {string} prompt
 * @returns {boolean}
 */
export function looksLikeCorrection(prompt) {
  const raw = String(prompt ?? '')
  if (!raw.trim() || raw.length > 1500) return false
  const p = said(raw)
  return CORRECTION.some(re => re.test(p))
}

// Words that are never what a correction is about.
const COMMON = new Set('the this that these those here there with without from into for and but not you your our are was use using used import importing call calling write writing code file files always never instead rather please stop dont more all one new'.split(' '))

/**
 * What a correction is about: code-looking tokens (`quoted`, dotted or called names, $/@ names, paths, camelCase),
 * Latin words in a non-Latin sentence, and the word after use/import/call/of. Lower-case, sorted.
 * @param {string} prompt
 * @returns {string[]}
 */
export function correctionKeys(prompt) {
  const p = String(prompt ?? '').replace(/```[\s\S]*?(```|$)/g, ' ').slice(0, 1500)
  const keys = new Set()
  const add = t => {
    const k = t.toLowerCase().replace(/^[`'"(]+|[`'".,;:!?)]+$/g, '').replace(/\(\)$/, '')
    if (k.length >= 2 && !COMMON.has(k) && /[a-z$@]/.test(k)) keys.add(k)
  }
  for (const m of p.matchAll(/`([^`\n]+)`/g)) add(m[1])
  for (const m of p.matchAll(/[\w$@/-]*[.$@/][\w$@/.-]*\w(\(\))?|\b[a-z]+[A-Z]\w*/g)) if (!/^\d|^\.\.?\/?$/.test(m[0])) add(m[0])
  if (/\p{Script=Cyrillic}/u.test(p)) for (const m of p.matchAll(/(?<![\w.$@/-])[A-Za-z][\w-]{2,}(?![\w.$@/-])/g)) add(m[0])
  for (const m of p.matchAll(/\b(?:use|using|import|importing|call|calling|of|from)\s+([A-Za-z_$][\w$.-]*)/gi)) add(m[1])
  return [...keys].sort()
}

/** Corrections noticed in other sessions (from .lessons/hook.log) that share a key with `keys`, newest first. */
function earlierCorrections(root, session, keys) {
  let text = ''
  try { text = readFileSync(join(root, '.lessons', 'hook.log'), 'utf8') } catch { return [] }
  const out = []
  for (const line of text.split('\n')) {
    let e
    try { e = JSON.parse(line) } catch { continue }
    if (e.hook !== 'user-prompt-submit' || !e.correction || !e.text || String(e.session) === String(session)) continue
    const shared = (e.keys ?? []).filter(k => keys.includes(k))
    if (shared.length) out.push({ at: e.at, text: e.text, shared })
  }
  return out.reverse()
}

/** Keys that no saved rule mentions (its id, message, lesson or pattern), read as plain text: no YAML parser here. */
function uncovered(root, keys) {
  const dir = join(root, '.lessons', 'rules')
  let rules = ''
  try { rules = readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).map(f => readFileSync(join(dir, f), 'utf8')).join('\n').toLowerCase() } catch { /* no rules yet */ }
  return keys.filter(k => !rules.includes(k))
}

const HINT = 'lesson-lint: this message may correct how code is written in this project. Once the correction is applied, if it is a syntactic rule (a banned import, call, API or pattern), the lesson-to-rule skill can turn it into a lint rule that is checked after every edit; offer that to the user. Rules about judgement, process or behaviour stay as text.'

export function userPromptSubmit(input) {
  const root = projectRoot(input)
  if (hasRules(root)) startTurn(root, input.session_id)
  if (!looksLikeCorrection(input.prompt) || !existsSync(join(root, '.lessons'))) return ok()
  const keys = correctionKeys(input.prompt)
  const quote = s => JSON.stringify(String(s).replace(/\s+/g, ' ').trim().slice(0, 200))
  // The same mistake corrected in an earlier session, and no rule covers it yet: the strongest case for a rule.
  const fresh = uncovered(root, keys)
  const before = fresh.length ? earlierCorrections(root, input.session_id, fresh) : []
  const repeat = before.length
    ? ` The user corrected this in an earlier session too (${String(before[0].at ?? '').slice(0, 10)}): ${quote(before[0].text)}; now: ${quote(input.prompt)}. No saved rule mentions ${before[0].shared.map(k => `\`${k}\``).join(', ')}. Offer the lesson-to-rule skill with both quotes as evidence.`
    : ''
  return { log: { root, session: input.session_id, correction: true, text: String(input.prompt).slice(0, 300), keys, ...(before.length ? { repeat: true } : {}) }, ...json({
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: HINT + repeat },
  }) }
}

/** `frozen`: matches the baseline covers; those in a file with a new violation of the same rule are listed as old. */
function report(all, rules, frozen = []) {
  const byRule = new Map(rules.map(r => [r.id, r]))
  const fresh = all.filter(v => !v.old)
  const flagged = new Set(fresh.map(v => `${v.rule}\0${v.file}`))
  const old = [...all.filter(v => v.old), ...frozen.filter(v => flagged.has(`${v.rule}\0${v.file}`))]
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  const lines = [`lesson-lint: ${fresh.length} new violation(s) of rules this project learned from earlier corrections.`]
  for (const v of fresh.slice(0, 20)) {
    const r = byRule.get(v.rule)
    lines.push(`- ${v.file}:${v.line} [${v.rule}] ${v.message}`)
    lines.push(`  code: ${v.text.split('\n')[0].slice(0, 160)}`)
    if (r?.note) lines.push(`  note: ${String(r.note).trim().split('\n').join(' ').slice(0, 300)}`)
    if (v.allowed && !old.some(o => o.rule === v.rule && o.file === v.file)) lines.push(`  (this file had ${v.allowed} old violation(s) frozen in the baseline; it now has more)`)
  }
  if (fresh.length > 20) lines.push(`... and ${fresh.length - 20} more (npx lesson-lint scan)`)
  if (old.length) lines.push(`Not new (frozen in the baseline): ${old.slice(0, 10).map(v => `${v.file}:${v.line} \`${v.text.split('\n')[0].slice(0, 60)}\``).join(', ')}${old.length > 10 ? ` and ${old.length - 10} more` : ''}. They may stay.`)
  lines.push('Fix the code to follow the rule. The rules are in .lessons/rules/; if one is wrong, tell the user instead of working around it.')
  return lines.join('\n')
}

function ruleCounts(vs) {
  const c = {}
  for (const v of vs) c[v.rule] = (c[v.rule] ?? 0) + 1
  return c
}

const ok = () => ({ stdout: '', code: 0 })
const json = o => ({ stdout: JSON.stringify(o), code: 0 })

export const HOOKS = { 'post-tool-use': postToolUse, 'pre-tool-use': preToolUse, 'stop': stop, 'user-prompt-submit': userPromptSubmit }
