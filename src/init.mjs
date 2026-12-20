import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DIR, toPosix } from './files.mjs'
import { AGENTS, agentDef } from './agents.mjs'

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(PKG_ROOT, 'bin', 'lesson-lint.mjs')

// Where each agent reads its hooks and skills, and the events lesson-lint uses there, come from the registry in
// agents.mjs; this module only merges them into the agent's files.

const installedIn = root => toPosix(relative(root, BIN)).startsWith('node_modules/')

/**
 * The hook command. When lesson-lint is installed in the project, the path is relative to it, so the file can be
 * committed: Claude Code has $CLAUDE_PROJECT_DIR, Antigravity runs hooks in .agents/, and Codex runs them where the
 * session started. Otherwise the path is absolute.
 */
export function hookCommand(root, event, agent = AGENTS.find(a => agentDef(a).default)) {
  const def = agentDef(agent)
  const local = installedIn(root) ? def.install.local(toPosix(relative(root, BIN)), root) : null
  return `node ${local ?? `"${toPosix(BIN)}"`} hook ${event}${def.default ? '' : ` --agent ${agent}`}`
}

/** How the agent should run the CLI here: `npx lesson-lint` only works when the package is installed in the project. */
export function cliCommand(root) {
  return installedIn(root) ? 'npx lesson-lint' : `node "${toPosix(BIN)}"`
}

export function skillText(root) {
  return readFileSync(join(PKG_ROOT, 'skills', 'lesson-to-rule', 'SKILL.md'), 'utf8').replaceAll('npx lesson-lint', cliCommand(root))
}

const OURS = /lesson-lint(\.mjs)?["']?\s+hook\s/
const isObject = x => Boolean(x) && typeof x === 'object' && !Array.isArray(x)

/** Add lesson-lint's hooks to the agent's hook file, keeping every other hook. Returns lines for the user. */
function writeHooks(root, agent) {
  const { file, events, group, flat, notes } = agentDef(agent).install
  const p = join(root, file)
  const text = existsSync(p) ? readFileSync(p, 'utf8').replace(/^\uFEFF/, '') : ''
  let settings = {}
  if (text.trim()) {
    try { settings = JSON.parse(text) } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`) }
  }
  if (!isObject(settings)) settings = {}
  const key = group ?? 'hooks'
  if (!isObject(settings[key])) settings[key] = {}
  const hooks = settings[key]
  const done = []
  // A hand-written wrapper around lesson-lint would run next to these hooks and report everything twice.
  const wrappers = Object.values(group ? settings : { hooks }).filter(isObject)
    .flatMap(g => Object.values(g)).flat().flatMap(h => h?.hooks ?? h)
    .map(h => h?.command).filter(c => typeof c === 'string' && /lesson-lint/.test(c) && !OURS.test(c))
  let added = 0
  for (const [event, matcher, name] of events) {
    if (!Array.isArray(hooks[event])) hooks[event] = hooks[event] ? [hooks[event]] : []
    const ours = hooks[event].find(g => [g, ...(g?.hooks ?? [])].some(h => OURS.test(h?.command ?? '')))
    // A hook from an older lesson-lint gets the current matcher (Bash was added for the guard).
    if (ours && matcher && ours.matcher !== matcher) { ours.matcher = matcher; added++ }
    if (ours) continue
    const handler = { type: 'command', command: hookCommand(root, name, agent), timeout: 30 }
    hooks[event].push(flat && !matcher ? handler : { ...(matcher ? { matcher } : {}), hooks: [handler] })
    added++
  }
  if (added) {
    mkdirSync(dirname(p), { recursive: true })
    const json = JSON.stringify(settings, null, 2) + '\n'
    writeFileSync(p, text.includes('\r\n') ? json.replaceAll('\n', '\r\n') : json)
    done.push(`added or updated ${added} hook(s) in ${file}`, ...notes)
  }
  if (wrappers.length) done.push(`${file} also runs lesson-lint through your own command, so each check runs twice; remove it: ${[...new Set(wrappers)].join(', ')}`)
  return done
}

/**
 * Set up a project: .lessons/ (rules, tests, drafts, baseline, sgconfig.yml for the ast-grep CLI), and for each agent
 * the lesson-to-rule skill and the hooks where that agent reads them (Claude Code: .claude/).
 * Keeps an edited skill unless `force`, and never duplicates a hook.
 * @param {string} root
 * @param {{ force?: boolean, hooks?: boolean, plugin?: boolean, agents?: string[] }} [options] `plugin`: the Claude Code
 *   plugin brings the skill and hooks, so nothing is written for Claude Code
 * @returns {string[]} what was done, one line each
 */
export function init(root, { force = false, hooks = true, plugin = false, agents = AGENTS.filter(a => agentDef(a).default) } = {}) {
  const unknown = agents.filter(a => !AGENTS.includes(a))
  if (unknown.length || !agents.length) throw new Error(`unknown agent ${unknown.join(', ') || '(none)'}; --agent takes ${AGENTS.join(', ')}`)
  const done = []
  for (const d of ['rules', 'rule-tests', 'drafts']) mkdirSync(join(root, DIR, d), { recursive: true })
  const writeOnce = (rel, text) => {
    const p = join(root, rel)
    if (existsSync(p)) return
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, text)
    done.push(`created ${rel}`)
  }
  writeOnce(`${DIR}/sgconfig.yml`, '# lesson-lint rules; also runnable with the ast-grep CLI: ast-grep scan -c .lessons/sgconfig.yml\nruleDirs: [rules]\ntestConfigs:\n  - testDir: rule-tests\n')
  writeOnce(`${DIR}/baseline.json`, '{}\n')
  writeOnce(`${DIR}/.gitignore`, 'drafts/\nhook.log\n')

  const written = agents.filter(a => !(plugin && a === 'claude'))
  for (const dir of new Set(written.map(a => agentDef(a).install.skills))) {
    const rel = `${dir}/lesson-to-rule/SKILL.md`
    const skill = join(root, rel)
    if (!existsSync(skill) || force) {
      mkdirSync(dirname(skill), { recursive: true })
      writeFileSync(skill, skillText(root))
      done.push(`wrote ${rel}`)
    } else if (readFileSync(skill, 'utf8') !== skillText(root)) {
      done.push(`kept your edited ${rel} (use --force to replace it)`)
    }
  }
  if (hooks) for (const a of new Set(written)) done.push(...writeHooks(root, a))
  return done
}
