import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DIR = '.lessons' // not imported from rules.mjs: that loads napi

// .lessons/hook.log: one JSON line per hook call that did something (it is gitignored). It answers the question a
// rule has to justify itself with: how often did it catch the agent, and did the agent then fix the file?

const MAX_BYTES = 1024 * 1024

export const logPath = root => join(root, DIR, 'hook.log')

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
 */
export function summarize(entries) {
  const rules = {}
  const r = id => (rules[id] ??= { rule: id, caught: 0, fixed: 0, open: 0, atStop: 0, files: new Set() })
  const open = new Map() // `${session}|${file}|${rule}` -> true
  const ms = []
  let edits = 0, stops = 0, denied = 0, restored = 0, corrections = 0
  for (const e of entries) {
    if (typeof e.ms === 'number') ms.push(e.ms)
    if (e.hook === 'user-prompt-submit' && e.correction) corrections++
    if (e.hook === 'pre-tool-use' && e.denied) denied++
    if (Array.isArray(e.restored)) restored += e.restored.length
    if (e.hook === 'stop') {
      stops++
      for (const id of Object.keys(e.flagged ?? {})) r(id).atStop++
    }
    if (e.hook !== 'post-tool-use' || !e.file) continue // a Bash call has no file
    edits++
    const flagged = e.flagged ?? {}
    for (const [key] of open) {
      const [session, file, id] = key.split('|')
      if (session === String(e.session) && file === e.file && !flagged[id]) { r(id).fixed++; open.delete(key) }
    }
    for (const id of Object.keys(flagged)) {
      const key = `${e.session}|${e.file}|${id}`
      if (!open.has(key)) { r(id).caught++; open.set(key, true) }
      r(id).files.add(e.file)
    }
  }
  for (const key of open.keys()) r(key.split('|')[2]).open++
  ms.sort((a, b) => a - b)
  return {
    edits, stops, denied, restored, corrections,
    hookMs: ms.length ? { median: ms[Math.floor(ms.length / 2)], p95: ms[Math.floor(ms.length * 0.95)] } : null,
    rules: Object.values(rules).map(x => ({ ...x, files: x.files.size })).sort((a, b) => b.caught - a.caught),
  }
}
