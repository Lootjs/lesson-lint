import { execFileSync } from 'node:child_process'
import { DIR, loadRules } from './rules.mjs'
import { frozenCount, readBaseline } from './scan.mjs'
import { readLog, summarize } from './stats.mjs'

// `audit` lists the rules worth a second look. It never changes a rule: removing or relaxing one is the user's call.
// - quiet: no catch in the hook log for `days`, and the rule is older than that (metadata.added, else its first commit)
// - worked around: caught at least MIN_CAUGHT times, and the agent left most catches unfixed
// - stuck: frozen matches in the baseline that did not go down since `days` ago (from git history)
// - no reason: neither metadata.reason nor note says why the rule exists

const DAY = 864e5
const MIN_CAUGHT = 3

function git(root, args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }) } catch { return null }
}

const frozenOf = (b, id) => Object.values(b?.[id] ?? {}).reduce((a, e) => a + frozenCount(e), 0)

/** The baseline as committed at or before `date`; null when git has none that old. */
function baselineAt(root, date) {
  const rev = git(root, ['rev-list', '-1', `--before=${date.toISOString()}`, 'HEAD', '--', `${DIR}/baseline.json`])?.trim()
  if (!rev) return null
  try { return JSON.parse(git(root, ['show', `${rev}:${DIR}/baseline.json`]) ?? 'null') } catch { return null }
}

/** YYYY-MM-DD of the commit that added `file`; null when it is not committed. */
function firstCommit(root, file) {
  const out = git(root, ['log', '--diff-filter=A', '--format=%cs', '--', file])?.trim().split('\n').filter(Boolean)
  return out?.length ? out.at(-1) : null
}

/**
 * Pure part of `audit`: findings per rule from the rules, the hook log summary and two baselines.
 * @param {{rules: object[], log: object[], baselineNow: object, baselineThen: object|null, now: Date, days: number, addedOf?: (r: object) => string|null}} input
 * `agents` splits a rule's caught and fixed counts by agent (`unknown` for log entries that name none).
 * @returns {{days: number, logSince: string|null, rules: {id: string, added: string|null, reason: string|null, caught: number, fixed: number, agents: Object<string, {caught: number, fixed: number}>, lastCaught: string|null, frozen: number, frozenThen: number|null, findings: string[]}[]}}
 */
export function auditRules({ rules, log, baselineNow, baselineThen, now, days, addedOf = () => null }) {
  const since = new Date(now.getTime() - days * DAY)
  const recent = log.filter(e => e.at && new Date(e.at) >= since)
  const all = new Map(summarize(log).rules.map(r => [r.rule, r]))
  const inWindow = new Map(summarize(recent).rules.map(r => [r.rule, r]))
  const last = {}
  for (const e of log) for (const id of Object.keys(e.flagged ?? {})) if (e.at && (!last[id] || e.at > last[id])) last[id] = e.at
  const logSince = log.find(e => e.at)?.at ?? null
  const out = []
  for (const r of rules) {
    if (r.errors?.length) continue // `scan` and the Stop hook report broken rules
    const added = r.metadata?.added ? String(r.metadata.added) : addedOf(r)
    const reason = r.metadata?.reason ?? r.note ?? null
    const s = all.get(r.id) ?? { caught: 0, fixed: 0, open: 0, atStop: 0 }
    const w = inWindow.get(r.id) ?? { caught: 0, atStop: 0 }
    const frozen = frozenOf(baselineNow, r.id)
    const frozenThen = baselineThen ? frozenOf(baselineThen, r.id) : null
    const findings = []
    const old = added ? new Date(added) <= since : false
    // A log younger than the window cannot show that a rule never fires.
    const logCovers = logSince && new Date(logSince) <= since
    if (old && logCovers && !w.caught && !w.atStop) findings.push(`quiet: no catch in ${days} days; the code may have moved on, or the rule may be too narrow`)
    if (s.caught >= MIN_CAUGHT && s.fixed / s.caught < 0.5) findings.push(`worked around: ${s.caught - s.fixed} of ${s.caught} catches were not fixed after the feedback; the message or the rule may be wrong`)
    if (frozen && frozenThen !== null && frozenThen > 0 && frozen >= frozenThen) findings.push(`stuck: ${frozen} frozen match(es), ${frozenThen} ${days} days ago; the old code is not being fixed`)
    if (!reason) findings.push('no reason: set metadata.reason (or note) so a later maintainer can tell whether the rule still applies')
    const agents = Object.fromEntries(Object.entries(s.agents ?? {}).map(([k, v]) => [k, { caught: v.caught, fixed: v.fixed }]))
    out.push({ id: r.id, added: added ?? null, reason, caught: s.caught, fixed: s.fixed, agents, lastCaught: last[r.id] ?? null, frozen, frozenThen, findings })
  }
  return { days, logSince, rules: out }
}

/** `lesson-lint audit`: auditRules on the project's rules, hook log and baseline history. */
export function audit(root, { days = 90, now = new Date() } = {}) {
  return auditRules({
    rules: loadRules(root), log: readLog(root), baselineNow: readBaseline(root),
    baselineThen: baselineAt(root, new Date(now.getTime() - days * DAY)), now, days,
    addedOf: r => firstCommit(root, r.file),
  })
}
