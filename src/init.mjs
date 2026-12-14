import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DIR } from './rules.mjs'
import { toPosix } from './files.mjs'

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(PKG_ROOT, 'bin', 'lesson-lint.mjs')

const EVENTS = [
  ['PostToolUse', 'Edit|Write|MultiEdit|Bash', 'post-tool-use'],
  ['PreToolUse', 'Edit|Write|MultiEdit|Bash', 'pre-tool-use'],
  ['Stop', null, 'stop'],
  ['UserPromptSubmit', null, 'user-prompt-submit'],
]

const installedIn = root => toPosix(relative(root, BIN)).startsWith('node_modules/')

/** The hook command: through $CLAUDE_PROJECT_DIR when lesson-lint is installed in the project, else an absolute path. */
export function hookCommand(root, event) {
  const bin = installedIn(root) ? `"$CLAUDE_PROJECT_DIR"/${toPosix(relative(root, BIN))}` : `"${toPosix(BIN)}"`
  return `node ${bin} hook ${event}`
}

/** How the agent should run the CLI here: `npx lesson-lint` only works when the package is installed in the project. */
export function cliCommand(root) {
  return installedIn(root) ? 'npx lesson-lint' : `node "${toPosix(BIN)}"`
}

export function skillText(root) {
  return readFileSync(join(PKG_ROOT, 'skills', 'lesson-to-rule', 'SKILL.md'), 'utf8').replaceAll('npx lesson-lint', cliCommand(root))
}

/**
 * Set up a project: .lessons/ (rules, tests, drafts, baseline, sgconfig.yml for the ast-grep CLI),
 * the lesson-to-rule skill in .claude/skills, and the hooks in .claude/settings.json.
 * Keeps an edited skill unless `force`, and never duplicates a hook.
 */
export function init(root, { force = false, hooks = true, skill: withSkill = true } = {}) {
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

  const skill = join(root, '.claude/skills/lesson-to-rule/SKILL.md')
  if (!withSkill) { /* the Claude Code plugin brings the skill */ } else if (!existsSync(skill) || force) {
    mkdirSync(dirname(skill), { recursive: true })
    writeFileSync(skill, skillText(root))
    done.push('wrote .claude/skills/lesson-to-rule/SKILL.md')
  } else if (readFileSync(skill, 'utf8') !== skillText(root)) {
    done.push('kept your edited .claude/skills/lesson-to-rule/SKILL.md (use --force to replace it)')
  }

  if (hooks) {
    const p = join(root, '.claude/settings.json')
    let settings = {}
    if (existsSync(p)) {
      const text = readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
      if (text.trim()) {
        try { settings = JSON.parse(text) } catch (e) { throw new Error(`.claude/settings.json is not valid JSON: ${e.message}`) }
      }
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) settings = {}
    }
    if (!settings.hooks || typeof settings.hooks !== 'object') settings.hooks = {}
    let added = 0
    for (const [event, matcher, name] of EVENTS) {
      if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = settings.hooks[event] ? [settings.hooks[event]] : []
      const list = settings.hooks[event]
      const ours = list.find(g => g.hooks?.some(h => /lesson-lint(\.mjs)?["']?\s+hook\s/.test(h.command ?? '')))
      // A hook from an older lesson-lint gets the current matcher (Bash was added for the guard).
      if (ours && matcher && ours.matcher !== matcher) { ours.matcher = matcher; added++ }
      if (ours) continue
      list.push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: hookCommand(root, name), timeout: 30 }] })
      added++
    }
    if (added) {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, JSON.stringify(settings, null, 2) + '\n')
      done.push(`added or updated ${added} hook(s) in .claude/settings.json`)
    }
  }
  return done
}
