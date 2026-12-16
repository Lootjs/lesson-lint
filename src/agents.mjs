import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { HOOKS, projectRoot } from './hooks.mjs'

// Adapters for agents whose hooks do not speak Claude Code's JSON. `hook <event> --agent <name>` turns the agent's
// payload into the input hooks.mjs reads (one per edited file), runs the same hook, and turns the result into what
// the agent understands. Payload shapes were recorded from real sessions: test/fixtures/agents/.
//
// Like hooks.mjs, this module must not import the lint engine statically.
//
// What an agent cannot do:
//   antigravity  has no message shown only to the user, so a rule that cannot run is reported by continuing the agent
//                once per session and asking it to tell the user.
//   codex        hooks cannot ask for approval (`permissionDecision: ask` lets the call through), so `add --baseline`
//                and `add --update` are refused and the user is asked to run them.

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

const ANTIGRAVITY_TOOLS = { edit_file: 'Edit', write_file: 'Write', run_command: 'Bash' }

const antigravity = {
  // Hooks run in <project>/.agents, and `cwd` can be empty.
  root: p => findRoot([p.cwd, ...(Array.isArray(p.workspacePaths) ? p.workspacePaths : []), process.cwd()]),
  inputs(event, p) {
    const base = { session_id: p.conversationId }
    if (event === 'stop') {
      // Cancelled, failed and out-of-budget runs are not the agent saying it is done.
      return p.terminationReason === 'NO_TOOL_CALL' ? [{ ...base, stop_hook_active: p.continuationActive === true }] : []
    }
    if (event === 'user-prompt-submit') {
      // PreInvocation fires before every model call of a turn, with the same lastUserInput.
      return p.invocationNum === 0 ? [{ ...base, prompt: p.lastUserInput }] : []
    }
    const { id, name, args } = p.toolCall ?? {}
    if (!name) throw new Error('the payload has no toolCall.name')
    const tool = ANTIGRAVITY_TOOLS[name]
    if (!tool) return []
    const arg = tool === 'Bash' ? args?.CommandLine : args?.Path
    if (typeof arg !== 'string') throw new Error(`${name} has no ${tool === 'Bash' ? 'CommandLine' : 'Path'}`)
    if (event === 'post-tool-use' && tool !== 'Bash' && p.error) return [] // the edit failed: nothing changed
    return [{ ...base, tool_use_id: id, tool_name: tool, tool_input: tool === 'Bash' ? { command: arg } : { file_path: arg } }]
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
  // The session may have started in a subdirectory.
  root: p => findRoot([p.cwd, process.cwd()]),
  inputs(event, p) {
    if (p.tool_name !== 'apply_patch' || !event.endsWith('tool-use')) return [p]
    const files = patchFiles(p.tool_input?.command)
    if (!files.length) throw new Error('no file found in the apply_patch input')
    return files.filter(f => event === 'pre-tool-use' || !f.gone)
      .map(f => ({ ...p, tool_name: 'Edit', tool_input: { file_path: resolve(p.cwd || '.', f.path) } }))
  },
  output(event, r, p) {
    if (r.permission) {
      const reason = r.permission === 'ask'
        ? `${r.reason} Codex hooks cannot ask for approval, so this command is refused here. Show the user what it would freeze or replace, and ask them to run it in their own terminal: ${p.tool_input?.command}`
        : r.reason
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
    }
    if (r.block) return { decision: 'block', reason: r.reason }
    if (r.context) return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: r.context } }
    return r.note ? { systemMessage: r.note } : null
  },
}

const ADAPTERS = { antigravity, codex }

export const AGENTS = ['claude', ...Object.keys(ADAPTERS)]

/** What the hook results say, in no agent's format. Several results come from one patch that edits several files. */
function merge(results) {
  const said = results.filter(r => r.stdout).map(r => JSON.parse(r.stdout))
  const permissions = said.map(o => o.hookSpecificOutput).filter(h => h?.permissionDecision)
  const blocks = said.filter(o => o.decision === 'block')
  return {
    permission: permissions.find(h => h.permissionDecision === 'deny')?.permissionDecision ?? permissions[0]?.permissionDecision,
    block: blocks.length > 0,
    reason: [...permissions.map(h => h.permissionDecisionReason), ...blocks.map(o => o.reason)].join('\n\n'),
    context: said.map(o => o.hookSpecificOutput?.additionalContext).find(Boolean),
    note: said.map(o => o.systemMessage).find(Boolean),
  }
}

/** The project root a hook payload belongs to. */
export function hookRoot(agent, payload) {
  return agent === 'claude' ? projectRoot(payload) : ADAPTERS[agent].root(payload)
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
  const run = async input => {
    const t0 = performance.now()
    const r = await HOOKS[event](input)
    results.push(r)
    if (r.log) logs.push({ ...r.log, ms: Math.round(performance.now() - t0) })
  }
  if (agent === 'claude') {
    await run(payload)
    return { stdout: results[0].stdout, code: results[0].code, logs }
  }
  const adapter = ADAPTERS[agent]
  const root = adapter.root(payload)
  for (const input of adapter.inputs(event, payload)) await run({ ...input, root })
  const out = adapter.output(event, merge(results), payload)
  return { stdout: out ? JSON.stringify(out) : '', code: 0, logs }
}
