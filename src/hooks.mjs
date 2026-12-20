import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { extOf, LANG_EXT, toPosix } from './files.mjs'
import { GUARDED, needsApproval, restoreAfterBash, saveSnapshot, untrustedChanges } from './guard.mjs'
import { committedFiles, markTurn, readTurn, startTurn } from './turn.mjs'
import { correctionHint, detectCorrection, earlierCorrections, uncoveredKeys } from './corrections.mjs'

// Detection lives in corrections.mjs; these stay importable from here.
export { correctionKeys, looksLikeCorrection } from './corrections.mjs'

// The four hooks, in no agent's format. agents.mjs turns each agent's payload into HookInput events and the merged
// HookResults into what that agent reads, Claude Code included; the CLI writes the logs.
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

/**
 * One hook event, as an adapter in agents.mjs gives it.
 * @typedef {object} HookInput
 * @property {string} root the project root
 * @property {string} agent one of AGENTS (agents.mjs)
 * @property {string} [session] the agent's session id
 * @property {string} [toolCallId] pairs the snapshot before a shell call with the check after it
 * @property {'edit'|'shell'} [tool] pre-/post-tool-use: a file edit or a shell command
 * @property {string} [path] the edited file, absolute or relative to `root`
 * @property {string} [command] the shell command
 * @property {string} [prompt] user-prompt-submit: what the user wrote
 * @property {boolean} [retry] stop: the agent is already continuing because of an earlier stop
 * @property {Map<string, any>} [loads] shared by the events of one payload (one patch): rules and baseline are read
 *   once per root. A new payload gets a new map, so it sees changed rules.
 */

/** `load()` once per `input.loads` and key; every time without it. */
function once(input, key, load) {
  if (!input.loads) return load()
  const k = `${input.root}\0${key}`
  if (!input.loads.has(k)) input.loads.set(k, load())
  return input.loads.get(k)
}

/**
 * What a hook says. An empty object says nothing.
 * @typedef {object} HookResult
 * @property {'deny'|'ask'} [permission] pre-tool-use: refuse the call, or ask the user
 * @property {boolean} [block] the agent must act on `reason` before going on
 * @property {string} [reason] why, for `permission` or `block`
 * @property {string} [context] user-prompt-submit: text added for the agent
 * @property {string} [note] a message for the user that does not stop the agent
 * @property {object} [log] a hook.log entry, with `root`
 */

/** Claude Code's project root: it sets CLAUDE_PROJECT_DIR for its hooks. */
export function projectRoot(payload) {
  return process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd()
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

const editedFile = input => (typeof input.path === 'string' ? input.path : null)

// Pairs the snapshot taken before a Bash call with the check after it.
const bashId = input => input.toolCallId ?? `${input.session}\0${input.command}`

const WORKFLOW = 'Rules change only through a draft in .lessons/drafts/ and `npx lesson-lint add <draft> --update`, which re-runs the rule\'s tests; the baseline changes only through `npx lesson-lint add --baseline` or `npx lesson-lint baseline --prune`; the ESLint/oxlint files are regenerated from them by `npx lesson-lint export`. Change a rule only when the user asked for it.'

/** @param {HookInput} input @returns {Promise<HookResult>} */
export async function postToolUse(input) {
  const root = input.root
  if (input.tool === 'shell') return postBash(root, input)
  const file = relPath(root, editedFile(input))
  if (!file || !LINTABLE.has(extOf(file)) || file.startsWith('.lessons/') || !hasRules(root)) return ok()
  const { loadRules } = await engine(root, 'rules')
  const rules = once(input, 'rules', () => loadRules(root))
  if (!rules.length) return ok()
  const { compareBaseline, lintFile, markOld, readBaseline } = await engine(root, 'scan')
  const { fresh, frozen } = compareBaseline(lintFile(root, rules, file), once(input, 'baseline', () => readBaseline(root)), [file])
  markOld(root, rules, fresh)
  const log = { root, session: input.session, file, flagged: ruleCounts(fresh.filter(v => !v.old)) }
  if (!fresh.length) return { log }
  return { block: true, reason: report(fresh, rules, frozen), log }
}

/** @param {HookInput} input @returns {Promise<HookResult>} */
export async function stop(input) {
  if (input.retry) return ok()
  const root = input.root
  if (!hasRules(root)) return ok()
  // Checked before the ratchet below writes the baseline, which would otherwise build on an untrusted one.
  const untrusted = untrustedChanges(root)
  if (untrusted.length) {
    return { log: { root, session: input.session, untrusted }, block: true,
      reason: `lesson-lint: ${untrusted.join(', ')} changed outside lesson-lint commands. If you changed ${untrusted.length > 1 ? 'them' : 'it'}, restore ${untrusted.length > 1 ? 'them' : 'it'} (\`git checkout -- <file>\`; delete a new file) and go through the draft workflow instead: ${WORKFLOW} If the user made the change, tell the user that lesson-lint flagged it.`,
    }
  }
  const { loadRules } = await engine(root, 'rules')
  const rules = loadRules(root)
  if (!rules.length) return ok()
  // A rule that cannot run checks nothing. The agent may not fix it (rules are guarded), so the user hears about it,
  // once per session and without a block; its baseline stays, since scan() leaves it out of `active`.
  const broken = brokenNote(root, input.session, rules)
  const { changedFiles, compareBaseline, markOld, readBaseline, scan, writeBaseline } = await engine(root, 'scan')
  const turn = readTurn(root, input.session)
  const committed = new Set(committedFiles(root, turn).filter(f => LINTABLE.has(extOf(f))))
  const files = [...new Set([...changedFiles(root), ...committed])]
  if (!files.length) markTurn(root, input.session, true)
  if (!files.length) return broken ? { note: broken, log: { root, session: input.session, broken: true } } : ok()
  const { violations, files: scanned, active } = scan(root, { files, rules })
  const baseline = readBaseline(root)
  const { fresh, frozen, stale } = compareBaseline(violations, baseline, scanned, active)
  // In a file committed this turn, HEAD already has the new match: the turn's first commit tells what is old.
  markOld(root, rules, fresh, file => committed.has(file) && turn.head || 'HEAD')
  if (!fresh.length) markTurn(root, input.session, true)
  // Ratchet: an old violation fixed in a changed file leaves the baseline, so it cannot come back unnoticed.
  for (const s of stale) baseline[s.rule][s.file] = s.keep
  if (stale.length) {
    writeBaseline(root, baseline)
    // ESLint fails on suppressions that no longer occur, so the exported baseline follows the ratchet.
    const { formats, writeExports } = await engine(root, 'export')
    if (formats(root).length) writeExports(root)
  }
  const log = { root, session: input.session, files: scanned.length, flagged: ruleCounts(fresh.filter(v => !v.old)), lowered: stale.length, ...(broken ? { broken: true } : {}) }
  if (!fresh.length) return { ...(broken ? { note: broken } : {}), log }
  return { block: true, reason: report(fresh, rules, frozen) + '\n(Checked at stop: these files changed in the working tree or in a commit made this turn, possibly through Bash.)' + (broken ? `\n${broken} Tell the user.` : ''), log }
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
  return { log: { root, session: input.session, restored }, block: true,
    reason: `lesson-lint restored ${restored.join(', ')}: the command changed ${restored.length > 1 ? 'these files' : 'this file'}, and only lesson-lint commands may. ${WORKFLOW} Run a lesson-lint command on its own, not chained with other commands.`,
  }
}

/** @param {HookInput} input @returns {HookResult} */
export function preToolUse(input) {
  const root = input.root
  if (input.tool === 'shell') return preBash(root, input)
  const file = relPath(root, editedFile(input))
  if (!file || !GUARDED.test(file)) return ok()
  return { log: { root, session: input.session, file, denied: true }, permission: 'deny', reason: `${file} is managed by lesson-lint. ${WORKFLOW}` }
}

function preBash(root, input) {
  if (!hasRules(root)) return ok()
  saveSnapshot(root, bashId(input))
  if (!needsApproval(input.command)) return ok()
  return { log: { root, session: input.session, asked: true }, permission: 'ask',
    reason: 'lesson-lint: `add --baseline` freezes every current match of the rule, new ones included, and `add --update` replaces a rule. Approve only if you reviewed the matches or the rule change.',
  }
}


/** hook.log entries, skipping lines that are not JSON. */
function logEntries(root) {
  let text = ''
  try { text = readFileSync(join(root, '.lessons', 'hook.log'), 'utf8') } catch { return [] }
  return text.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
}

/** The saved rules as one lower-case text: no YAML parser here. */
function rulesText(root) {
  const dir = join(root, '.lessons', 'rules')
  try { return readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).map(f => readFileSync(join(dir, f), 'utf8')).join('\n').toLowerCase() } catch { return '' }
}

/** @param {HookInput} input @returns {HookResult} */
export function userPromptSubmit(input) {
  const root = input.root
  if (hasRules(root)) startTurn(root, input.session)
  if (!existsSync(join(root, '.lessons'))) return ok()
  const { correction, keys } = detectCorrection(input.prompt)
  if (!correction) return ok()
  // The same mistake corrected in an earlier session, and no rule covers it yet: the strongest case for a rule.
  const fresh = uncoveredKeys(rulesText(root), keys)
  const before = fresh.length ? earlierCorrections(logEntries(root), { agent: input.agent, session: input.session, keys: fresh }) : []
  return { log: { root, session: input.session, correction: true, text: String(input.prompt).slice(0, 300), keys, ...(before.length ? { repeat: true } : {}) }, context: correctionHint(input.prompt, before[0]) }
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

const ok = () => ({})

export const HOOKS = { 'post-tool-use': postToolUse, 'pre-tool-use': preToolUse, 'stop': stop, 'user-prompt-submit': userPromptSubmit }
