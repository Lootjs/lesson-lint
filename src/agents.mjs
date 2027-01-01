import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { HOOKS, projectRoot } from './hooks.mjs'

// The registry of agents, Claude Code included: one definition per agent holds both how `init` installs its hooks and
// skill (`install`) and how `hook <event> [--agent <name>]` talks to it (`root`, `inputs`, `output`). The adapter turns
// the agent's payload into HookInput events for hooks.mjs (one per edited file), merges their HookResults once, and
// renders the merged result in the agent's format. Payload shapes were recorded from real sessions:
// test/fixtures/agents/. `limits` says what the agent cannot do; docs/how-it-works.md repeats it.
//
// Like hooks.mjs, this module must not import the lint engine statically, nor init.mjs.

/** `"$(git rev-parse --show-toplevel)/<root>/..."`: sh and PowerShell both expand it. Null outside git. */
function fromGitRoot(root, rel) {
  try {
    const prefix = execFileSync('git', ['rev-parse', '--show-prefix'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return `"$(git rev-parse --show-toplevel)/${prefix}${rel}"`
  } catch { return null }
}

// [agent's event name, tool matcher or null, lesson-lint hook]
const CLAUDE_EVENTS = matcher => [
  ['PostToolUse', matcher, 'post-tool-use'],
  ['PreToolUse', matcher, 'pre-tool-use'],
  ['Stop', null, 'stop'],
  ['UserPromptSubmit', null, 'user-prompt-submit'],
]

/** The nearest directory with .lessons/ at or above one of `dirs`, not looking past a git root; else the first of `dirs`. */
export function findRoot(dirs) {
  const given = dirs.filter(d => typeof d === 'string' && d)
  for (const start of given) {
    for (let dir = resolve(start); ; dir = dirname(dir)) {
      if (existsSync(join(dir, '.lessons'))) return dir
      if (existsSync(join(dir, '.git')) || dirname(dir) === dir) break
    }
  }
  return resolve(given[0] ?? '.')
}

/**
 * Files an apply_patch text touches, in order, without repeats. `gone` marks a deleted file or the old name of a moved one.
 * @param {string} patch
 * @returns {{ path: string, gone: boolean }[]}
 */
export function patchFiles(patch) {
  const files = new Map()
  let last = null
  for (const line of String(patch ?? '').split(/\r?\n/)) {
    const m = /^\*\*\* (?:(Add|Update|Delete) File|(Move to)): (.+?)\s*$/.exec(line)
    if (!m) continue
    if (m[2] && last) files.set(last, true)
    files.set(m[3], m[1] === 'Delete')
    last = m[3]
  }
  return [...files].map(([path, gone]) => ({ path, gone }))
}

/** Fields of a payload in Claude Code's shape (Codex uses it too), as HookInput fields without root and agent. */
function claudeFields(p) {
  const tool = p.tool_name === 'Bash' ? 'shell' : p.tool_name ? 'edit' : undefined
  const path = p.tool_input?.file_path ?? p.tool_input?.notebook_path
  return {
    session: p.session_id, toolCallId: p.tool_use_id, tool,
    ...(tool === 'edit' && typeof path === 'string' ? { path } : {}),
    ...(tool === 'shell' ? { command: p.tool_input?.command } : {}),
    prompt: p.prompt, retry: p.stop_hook_active === true,
  }
}

/** A merged result in Claude Code's hook JSON; Codex reads the same, except that it cannot ask. Null says nothing. */
function claudeOutput(event, r) {
  if (r.permission) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: r.permission, permissionDecisionReason: r.reason } }
  if (r.block) return { decision: 'block', reason: r.reason }
  if (r.context) return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: r.context } }
  return r.note ? { systemMessage: r.note } : null
}

const claude = {
  default: true,
  install: {
    file: '.claude/settings.json', skills: '.claude/skills', events: CLAUDE_EVENTS('Edit|Write|MultiEdit|Bash'), notes: [],
    // Claude Code sets $CLAUDE_PROJECT_DIR for its hooks.
    local: rel => `"$CLAUDE_PROJECT_DIR"/${rel}`,
  },
  limits: [],
  root: p => projectRoot(p),
  inputs: (event, p) => [claudeFields(p)],
  output: claudeOutput,
}

const ANTIGRAVITY_TOOLS = { edit_file: 'edit', write_file: 'edit', run_command: 'shell' }

const antigravity = {
  install: {
    // Antigravity keeps hooks in named groups and lists the handlers of events without a matcher directly.
    file: '.agents/hooks.json', skills: '.agents/skills', group: 'lesson-lint', flat: true,
    events: [
      ['PostToolUse', 'edit_file|write_file|run_command', 'post-tool-use'],
      ['PreToolUse', 'edit_file|write_file|run_command', 'pre-tool-use'],
      ['Stop', null, 'stop'],
      ['PreInvocation', null, 'user-prompt-submit'],
    ],
    notes: ['antigravity: hooks run only in a trusted workspace; /hooks lists them'],
    // Hooks run in <project>/.agents.
    local: rel => `../${rel}`,
  },
  limits: [
    'no message shown only to the user, so a rule that cannot run is reported by continuing the agent once per session and asking it to tell the user',
    'when another hook refuses a call or continues the agent first, the hooks after it are skipped; a skipped stop check runs at the next turn\'s stop',
  ],
  // Hooks run in <project>/.agents, and `cwd` can be empty.
  root: p => findRoot([p.cwd, ...(Array.isArray(p.workspacePaths) ? p.workspacePaths : []), process.cwd()]),
  inputs(event, p) {
    const base = { session: p.conversationId }
    if (event === 'stop') {
      // Cancelled, failed and out-of-budget runs are not the agent saying it is done.
      return p.terminationReason === 'NO_TOOL_CALL' ? [{ ...base, retry: p.continuationActive === true }] : []
    }
    if (event === 'user-prompt-submit') {
      // PreInvocation fires before every model call of a turn, with the same lastUserInput.
      return p.invocationNum === 0 ? [{ ...base, prompt: p.lastUserInput }] : []
    }
    const { id, name, args } = p.toolCall ?? {}
    if (!name) throw new Error('the payload has no toolCall.name')
    const tool = ANTIGRAVITY_TOOLS[name]
    if (!tool) return []
    const arg = tool === 'shell' ? args?.CommandLine : args?.Path
    if (typeof arg !== 'string') throw new Error(`${name} has no ${tool === 'shell' ? 'CommandLine' : 'Path'}`)
    if (event === 'post-tool-use' && tool !== 'shell' && p.error) return [] // the edit failed: nothing changed
    return [{ ...base, toolCallId: id, tool, ...(tool === 'shell' ? { command: arg } : { path: arg }) }]
  },
  output(event, r, p) {
    if (event === 'pre-tool-use') {
      // Plain `ask` gives way to the user's "always allow" rules; in Claude Code a hook's ask does not.
      return r.permission ? { decision: r.permission === 'ask' ? 'force_ask' : r.permission, reason: r.reason } : { decision: 'allow' }
    }
    // overwriteResult replaces what the tool returned, so the original goes first.
    if (event === 'post-tool-use') return r.block ? { overwriteResult: [p.result, r.reason].filter(t => typeof t === 'string' && t).join('\n\n') } : {}
    if (event === 'user-prompt-submit') return r.context ? { injectSteps: [{ systemMessage: { systemMessage: r.context } }], terminationBehavior: '' } : {}
    if (r.block) return { decision: 'continue', reason: r.reason }
    return r.note ? { decision: 'continue', reason: `${r.note} Tell the user; change nothing.` } : { decision: 'allow' }
  },
}

const codex = {
  install: {
    file: '.codex/hooks.json', skills: '.agents/skills', events: CLAUDE_EVENTS('apply_patch|Bash'),
    notes: ['codex: hooks run only in a trusted project and after you approve them: open /hooks in Codex (again after each change of these hooks)'],
    // Codex runs hooks where the session started, which may be a subdirectory.
    local: (rel, root) => fromGitRoot(root, rel),
  },
  limits: ['hooks cannot ask for approval (`permissionDecision: ask` lets the call through), so `add --baseline` and `add --update` are refused and the user is asked to run them'],
  // The session may have started in a subdirectory.
  root: p => findRoot([p.cwd, process.cwd()]),
  inputs(event, p) {
    if (p.tool_name !== 'apply_patch' || !event.endsWith('tool-use')) return [claudeFields(p)]
    const files = patchFiles(p.tool_input?.command)
    if (!files.length) throw new Error('no file found in the apply_patch input')
    return files.filter(f => event === 'pre-tool-use' || !f.gone)
      .map(f => ({ ...claudeFields(p), tool: 'edit', command: undefined, path: resolve(p.cwd || '.', f.path) }))
  },
  output(event, r, p) {
    if (r.permission === 'ask') {
      return claudeOutput(event, { permission: 'deny', reason: `${r.reason} Codex hooks cannot ask for approval, so this command is refused here. Show the user what it would freeze or replace, and ask them to run it in their own terminal: ${p.tool_input?.command}` })
    }
    return claudeOutput(event, r)
  },
}

const ADAPTERS = { claude, antigravity, codex }

/** Every agent lesson-lint supports, the default first. `init --agent` and `hook --agent` accept these. */
export const AGENTS = Object.keys(ADAPTERS)

/**
 * One agent's definition: `install` (hook file, skill directory, events, notes, `local(rel, root)` for the command path
 * when lesson-lint is installed in the project), `limits`, and the adapter (`root`, `inputs`, `output`).
 * @param {string} agent one of AGENTS
 */
export function agentDef(agent) {
  if (!Object.hasOwn(ADAPTERS, agent)) throw new Error(`unknown agent ${agent}; one of ${AGENTS.join(', ')}`)
  return ADAPTERS[agent]
}

/**
 * The HookResults of one payload as one result. Several come from one patch that edits several files: a deny wins over
 * an ask, reasons keep their order (permissions first), and the first context and note are kept.
 * @param {import('./hooks.mjs').HookResult[]} results
 * @returns {import('./hooks.mjs').HookResult}
 */
export function merge(results) {
  const permissions = results.filter(r => r.permission)
  const blocks = results.filter(r => r.block)
  return {
    permission: permissions.find(r => r.permission === 'deny')?.permission ?? permissions[0]?.permission,
    block: blocks.length > 0,
    reason: [...permissions, ...blocks].map(r => r.reason).join('\n\n'),
    context: results.map(r => r.context).find(Boolean),
    note: results.map(r => r.note).find(Boolean),
  }
}

/** The project root a hook payload belongs to. */
export function hookRoot(agent, payload) {
  return ADAPTERS[agent].root(payload)
}

/**
 * Run one hook for an agent. Throws when the payload is not what the adapter expects: the caller reports it on stderr.
 * @param {string} agent one of AGENTS
 * @param {string} event one of HOOKS
 * @param {object} payload the hook JSON as the agent sent it
 * @returns {Promise<{ stdout: string, code: number, logs: object[] }>}
 */
export async function runHook(agent, event, payload) {
  const results = [], logs = []
  const adapter = ADAPTERS[agent]
  const root = adapter.root(payload)
  const loads = new Map()
  for (const input of adapter.inputs(event, payload)) {
    const t0 = performance.now()
    const r = await HOOKS[event]({ ...input, root, agent, loads })
    results.push(r)
    if (r.log) logs.push({ ...r.log, ms: Math.round(performance.now() - t0) })
  }
  const out = adapter.output(event, merge(results), payload)
  return { stdout: out ? JSON.stringify(out) : '', code: 0, logs }
}
