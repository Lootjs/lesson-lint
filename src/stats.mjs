import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIR } from './files.mjs'

// .lessons/hook.log: one JSON line per hook call that did something (it is gitignored). It answers the question a
// rule has to justify itself with: how often did it catch the agent, and did the agent then fix the file?

const MAX_BYTES = 1024 * 1024

export const logPath = root => join(root, DIR, 'hook.log')

/**
 * Appends one entry to .lessons/hook.log with the time, keeping the newer half once the log passes 1 MB. Does nothing
 * outside an initialized project and never throws.
 * @param {string} root project root
 * @param {object} entry `hook`, `agent`, `session` and what the hook found; entries without `agent` predate LL-28
 */
export function logHook(root, entry) {
  if (!root || !existsSync(join(root, DIR))) return
  const p = logPath(root)
  try {
    if (existsSync(p) && statSync(p).size > MAX_BYTES) {
      // Keep the newer half.
      const lines = readFileSync(p, 'utf8').trim().split('\n')
      writeFileSync(p, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n')
    }
    appendFileSync(p, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  } catch { /* logging must never break a hook */ }
}

/**
 * Every entry of .lessons/hook.log, oldest first; lines that are not JSON are skipped.
 * @param {string} root project root
 * @returns {object[]}
 */
export function readLog(root) {
  const p = logPath(root)
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap(l => {
    try { return [JSON.parse(l)] } catch { return [] }
  })
}

/**
 * Per rule: catches (post-tool-use calls that reported it), fixed (a later edit of the same file in the same session
 * no longer reported it), still open, and stop-hook catches. Plus totals and hook latency.
 * A session is the agent and its session id, since two agents can use the same id. Entries written before the log
 * named the agent belong to an `unknown` agent, so they match each other only. Each rule's `agents` splits its
 * caught, fixed, open and atStop counts by agent; they add up to the rule's own counts.
 * @param {object[]} entries hook.log lines (readLog)
 */
export function summarize(entries) {
  const rules = {}
  const r = id => (rules[id] ??= { rule: id, caught: 0, fixed: 0, open: 0, atStop: 0, files: new Set(), agents: {} })
  // Counts a rule's catch, fix, open finding or stop catch, in total and for the agent.
  const count = (id, agent, field) => {
    r(id)[field]++
    const a = (r(id).agents[agent] ??= { caught: 0, fixed: 0, open: 0, atStop: 0 })
    a[field]++
  }
  const agentOf = e => String(e.agent ?? 'unknown')
  const at = e => [agentOf(e), e.session, e.file].map(String).join('\0')
  const open = new Map() // `${at(e)}\0${rule}` -> { place: at(e), rule, agent }
  const ms = []
  let edits = 0, stops = 0, denied = 0, restored = 0, corrections = 0
  for (const e of entries) {
    if (typeof e.ms === 'number') ms.push(e.ms)
    if (e.hook === 'user-prompt-submit' && e.correction) corrections++
    if (e.hook === 'pre-tool-use' && e.denied) denied++
    if (Array.isArray(e.restored)) restored += e.restored.length
    if (e.hook === 'stop') {
      stops++
      for (const id of Object.keys(e.flagged ?? {})) count(id, agentOf(e), 'atStop')
    }
    if (e.hook !== 'post-tool-use' || !e.file) continue // a Bash call has no file
    edits++
    const flagged = e.flagged ?? {}
    const place = at(e)
    for (const [key, o] of open) {
      if (o.place === place && !flagged[o.rule]) { count(o.rule, o.agent, 'fixed'); open.delete(key) }
    }
    for (const id of Object.keys(flagged)) {
      const key = `${place}\0${id}`
      if (!open.has(key)) { count(id, agentOf(e), 'caught'); open.set(key, { place, rule: id, agent: agentOf(e) }) }
      r(id).files.add(e.file)
    }
  }
  for (const o of open.values()) count(o.rule, o.agent, 'open')
  ms.sort((a, b) => a - b)
  return {
    edits, stops, denied, restored, corrections,
    hookMs: ms.length ? { median: ms[Math.floor(ms.length / 2)], p95: ms[Math.floor(ms.length * 0.95)] } : null,
    rules: Object.values(rules).map(x => ({ ...x, files: x.files.size })).sort((a, b) => b.caught - a.caught),
  }
}
