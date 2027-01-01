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
 * caught, fixed, open and atStop counts by agent; they add up to the rule's own counts. Also the logged period
 * (`since`, `until`), sessions per agent, hook time overall and per hook (`hookMsBy`), and the newest noticed
 * corrections (`noticed`, up to 5).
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
  const ms = [], msBy = {}, sessions = new Map(), noticed = []
  let edits = 0, stops = 0, denied = 0, restored = 0, corrections = 0
  for (const e of entries) {
    if (typeof e.ms === 'number') { ms.push(e.ms); (msBy[e.hook] ??= []).push(e.ms) }
    if (e.session != null) sessions.set(`${agentOf(e)}\0${e.session}`, agentOf(e))
    if (e.hook === 'user-prompt-submit' && e.correction) {
      corrections++
      noticed.push({ at: e.at ?? null, text: String(e.text ?? ''), repeat: e.repeat === true })
    }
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
  const quantiles = list => {
    const v = [...list].sort((a, b) => a - b)
    return v.length ? { median: v[Math.floor(v.length / 2)], p95: v[Math.floor(v.length * 0.95)] } : null
  }
  const dates = entries.map(e => e.at).filter(a => typeof a === 'string').sort()
  const agents = {}
  for (const a of sessions.values()) agents[a] = (agents[a] ?? 0) + 1
  return {
    edits, stops, denied, restored, corrections,
    since: dates[0] ?? null, until: dates.at(-1) ?? null, sessions: sessions.size, agents,
    hookMs: quantiles(ms),
    hookMsBy: Object.fromEntries(Object.entries(msBy).map(([hook, list]) => [hook, { count: list.length, ...quantiles(list) }])),
    noticed: noticed.reverse().slice(0, 5),
    rules: Object.values(rules).map(x => ({ ...x, files: x.files.size })).sort((a, b) => b.caught - a.caught),
  }
}

const HOOK_NAMES = { 'post-tool-use': 'after an edit', 'stop': 'at stop', 'user-prompt-submit': 'on a prompt', 'pre-tool-use': 'before a tool' }
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const oneLine = (text, max) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t }

/**
 * `stats` as text: the logged period, what the rules caught (a table, or one line when nothing), the guard, the
 * noticed corrections with their text, and hook time per hook, since a stop check is much slower than an edit check.
 * @param {ReturnType<typeof summarize>} s
 * @param {string[]} ruleIds the project's rules, so the rules that caught nothing can be counted
 * @returns {string}
 */
export function formatStats(s, ruleIds = []) {
  if (!s.since && !s.edits && !s.stops && !s.corrections) {
    return 'No hook run is logged yet (.lessons/hook.log). The hooks write it when they check an edit, a stop or a prompt; if an agent has worked here since init, check that its hooks are installed and enabled.'
  }
  const out = []
  const day = a => String(a).slice(0, 10)
  const period = s.since ? (day(s.since) === day(s.until) ? day(s.since) : `${day(s.since)} – ${day(s.until)}`) : 'hook.log'
  const known = Object.entries(s.agents ?? {}).filter(([a]) => a !== 'unknown')
  const by = known.length ? ` (${Object.entries(s.agents).map(([a, n]) => `${a} ${n}`).join(', ')})` : ''
  out.push(`${period}: ${plural(s.sessions ?? 0, 'session')}${by}, ${plural(s.edits, 'checked edit')}, ${plural(s.stops, 'stop check')}`)
  out.push('')

  const caught = s.rules.filter(r => r.caught || r.atStop)
  const total = new Set([...ruleIds, ...s.rules.map(r => r.rule)]).size
  if (!caught.length) {
    out.push(total ? `Rules: none of ${total} caught a new violation.` : 'Rules: none yet.')
  } else {
    out.push(`Rules: ${caught.length} of ${total} caught the agent`)
    const w = Math.max(4, ...caught.map(r => r.rule.length))
    out.push(`  ${'rule'.padEnd(w)}  caught  fixed  open  at stop  files`)
    for (const r of caught) out.push(`  ${r.rule.padEnd(w)}  ${String(r.caught).padStart(6)}  ${String(r.fixed).padStart(5)}  ${String(r.open).padStart(4)}  ${String(r.atStop).padStart(7)}  ${String(r.files).padStart(5)}`)
    const quiet = total - caught.length
    if (quiet) out.push(`  ${plural(quiet, 'other rule')} caught nothing (lesson-lint audit lists rules quiet for 90 days)`)
    if (caught.some(r => r.open)) out.push('  open: caught, and the file was not edited clean again in that session')
  }
  out.push('')

  out.push(s.denied || s.restored
    ? `Guard: ${s.denied ? `refused ${plural(s.denied, 'edit')} of .lessons/` : ''}${s.denied && s.restored ? ', ' : ''}${s.restored ? `restored ${plural(s.restored, 'file')} after a shell command` : ''}`
    : 'Guard: no edit of .lessons/ refused, no file restored after a shell command')
  if (s.corrections) {
    out.push(`Corrections noticed: ${s.corrections}${s.corrections > (s.noticed ?? []).length ? ` (newest ${s.noticed.length})` : ''}`)
    for (const c of s.noticed ?? []) out.push(`  ${c.at ? day(c.at) : '          '}  "${oneLine(c.text, 90)}"${c.repeat ? '  (repeated from another session)' : ''}`)
  } else {
    out.push('Corrections noticed: none')
  }
  const times = Object.entries(s.hookMsBy ?? {}).filter(([h]) => HOOK_NAMES[h])
    .sort(([a], [b]) => Object.keys(HOOK_NAMES).indexOf(a) - Object.keys(HOOK_NAMES).indexOf(b))
    .map(([h, t]) => `${HOOK_NAMES[h]} ${t.median} ms${t.count > 1 ? ` (p95 ${t.p95})` : ''}`)
  if (times.length) out.push(`Hook time, median: ${times.join(', ')}`)
  return out.join('\n')
}
