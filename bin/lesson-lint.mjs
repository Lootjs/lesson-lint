#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const HELP = `lesson-lint: lessons from agent corrections, enforced as ast-grep lint rules.

Usage: lesson-lint <command> [options]

  init [--force] [--no-hooks] [--plugin]
                                  set up .lessons/, the lesson-to-rule skill and Claude Code hooks;
                                  --plugin: only .lessons/ (the Claude Code plugin brings the skill and hooks)
  try <draft.yml>                 check a draft rule: schema, its examples, matches in the project (JSON)
  add <draft.yml> [--baseline] [--source FILE:LINE] [--update]
                                  save a checked draft; --baseline freezes existing matches,
                                  --source removes the text rule it replaces from CLAUDE.md/AGENTS.md
  test [id...]                    run the rules' own examples
  scan [files...] [--changed] [--all] [--json]
                                  lint the project (or files); exits 1 on violations over the baseline
  baseline --prune                lower baseline counts to what the code has now (never raises them)
  list [--json]                   rules with their lessons and frozen counts
  stats [--json]                  what the hooks caught (.lessons/hook.log): per rule, caught and then fixed
  candidates [files...] [--all] [--json]
                                  directives in CLAUDE.md/AGENTS.md that look checkable by a syntax rule
  hook <post-tool-use|pre-tool-use|stop|user-prompt-submit>
                                  Claude Code hook entry points (read the hook JSON on stdin)

Options: --root <dir> (default: current directory)`

const [cmd, ...rest] = process.argv.slice(2)
let values, positionals
try {
  ({ values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      root: { type: 'string' }, json: { type: 'boolean' }, force: { type: 'boolean' }, 'no-hooks': { type: 'boolean' }, plugin: { type: 'boolean' },
      baseline: { type: 'boolean' }, source: { type: 'string' }, update: { type: 'boolean' },
      changed: { type: 'boolean' }, all: { type: 'boolean' }, prune: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  }))
} catch (e) {
  fail(e.message)
}
const root = resolve(values.root ?? process.cwd())
const out = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n')

function fail(msg, code = 2) {
  process.stderr.write(`lesson-lint: ${msg}\n`)
  process.exit(code)
}

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h' || values.help) return console.log(HELP)

  if (cmd === 'hook') {
    const { HOOKS } = await import('../src/hooks.mjs')
    const fn = HOOKS[positionals[0]]
    if (!fn) fail(`unknown hook ${positionals[0]}; one of ${Object.keys(HOOKS).join(', ')}`)
    let input = {}
    try { input = JSON.parse(await stdin() || '{}') } catch { /* no input: treat as empty */ }
    try {
      const t0 = performance.now()
      const r = await fn(input)
      if (r.log) {
        const { logHook } = await import('../src/stats.mjs')
        logHook(r.log.root, { hook: positionals[0], ...r.log, root: undefined, ms: Math.round(performance.now() - t0) })
      }
      if (r.stdout) process.stdout.write(r.stdout)
      process.exit(r.code)
    } catch (e) {
      // A broken hook must not break the session: report it on stderr (shown to the user), exit non-blocking.
      process.stderr.write(`lesson-lint hook ${positionals[0]} failed: ${e.message}\n`)
      process.exit(1)
    }
  }

  if (cmd === 'init') {
    const { init } = await import('../src/init.mjs')
    const done = init(root, { force: values.force, hooks: !values['no-hooks'] && !values.plugin, skill: !values.plugin })
    console.log(done.length ? done.join('\n') : 'already set up')
    console.log('Next: ask the agent to run the lesson-to-rule skill on a correction, or `npx lesson-lint candidates` to audit CLAUDE.md.')
    return
  }

  if (cmd === 'try') {
    if (!positionals[0]) fail('try needs a draft file')
    const { tryDraft } = await import('../src/draft.mjs')
    const r = tryDraft(root, resolve(positionals[0]))
    out(r)
    process.exit(r.verdict === 'fix-rule' ? 1 : 0)
  }

  if (cmd === 'add') {
    if (!positionals[0]) fail('add needs a draft file')
    const { addDraft } = await import('../src/draft.mjs')
    const r = addDraft(root, resolve(positionals[0]), { baseline: values.baseline, source: values.source, update: values.update })
    out(r)
    process.exit(r.ok ? 0 : 1)
  }

  if (cmd === 'test') {
    const { loadRules, testRule } = await import('../src/rules.mjs')
    const rules = loadRules(root).filter(r => !positionals.length || positionals.includes(r.id))
    let bad = 0
    for (const r of rules) {
      if (r.errors?.length) { bad++; console.log(`FAIL ${r.id} (${r.file}): ${r.errors.join('; ')}`); continue }
      const t = testRule(r, r.tests)
      if (t.ok) console.log(`ok   ${r.id} (${r.tests.invalid.length} invalid, ${r.tests.valid.length} valid)`)
      else { bad++; console.log(`FAIL ${r.id}`); for (const f of t.failures) console.log(`     ${f.kind}: ${f.note}${f.code ? `\n       ${String(f.code).split('\n').join('\n       ')}` : ''}`) }
    }
    if (!rules.length) console.log('no rules in .lessons/rules')
    process.exit(bad ? 1 : 0)
  }

  if (cmd === 'scan') {
    const { changedFiles, compareBaseline, readBaseline, scan } = await import('../src/scan.mjs')
    let files = values.changed ? changedFiles(root) : undefined
    if (positionals.length) {
      const { relPath } = await import('../src/hooks.mjs')
      files = []
      for (const p of positionals) {
        const rel = relPath(root, resolve(p))
        if (!rel || !existsSync(join(root, rel))) console.error(`skipped ${p}: not a file in ${root}`)
        else files.push(rel)
      }
    }
    const { violations, files: scanned, rules, active } = scan(root, { files })
    const broken = rules.filter(r => r.errors?.length)
    const { fresh, frozen, stale } = values.all ? { fresh: violations, frozen: [], stale: [] } : compareBaseline(violations, readBaseline(root), files ? scanned : undefined, active)
    if (values.json) out({ files: scanned.length, rules: rules.length, violations: fresh, frozen: frozen.length, stale, broken: broken.map(r => ({ id: r.id, errors: r.errors })) })
    else {
      for (const r of broken) console.log(`rule ${r.id} is broken and skipped: ${r.errors.join('; ')}`)
      for (const v of fresh) console.log(`${v.file}:${v.line}:${v.column} ${v.severity} [${v.rule}] ${v.message}\n    ${v.text.split('\n')[0].slice(0, 160)}`)
      console.log(`${fresh.length} violation(s), ${frozen.length} frozen by the baseline, ${scanned.length} files, ${rules.length} rules`)
      if (stale.length) console.log(`${stale.length} baseline entr(ies) can be lowered: npx lesson-lint baseline --prune`)
    }
    process.exit(fresh.some(v => v.severity === 'error') ? 1 : 0)
  }

  if (cmd === 'baseline') {
    if (!values.prune) fail('baseline only supports --prune: it lowers counts to what the code has now. New violations are frozen only through `add --baseline`.')
    const { compareBaseline, readBaseline, scan, writeBaseline } = await import('../src/scan.mjs')
    const b = readBaseline(root)
    const { violations, active } = scan(root)
    const { stale } = compareBaseline(violations, b, undefined, active)
    for (const s of stale) b[s.rule][s.file] = s.now
    writeBaseline(root, b)
    console.log(stale.length ? stale.map(s => `${s.rule} ${s.file}: ${s.allowed} -> ${s.now}`).join('\n') : 'baseline is already tight')
    return
  }

  if (cmd === 'list') {
    const { loadRules } = await import('../src/rules.mjs')
    const { readBaseline } = await import('../src/scan.mjs')
    const b = readBaseline(root)
    const rules = loadRules(root).map(r => ({
      id: r.id, language: r.language, severity: r.severity, message: r.message, lesson: r.metadata?.lesson ?? null,
      source: r.metadata?.source ?? null, frozen: Object.values(b[r.id] ?? {}).reduce((a, n) => a + n, 0), errors: r.errors,
    }))
    if (values.json) return out(rules)
    for (const r of rules) console.log(`${r.id}  ${r.severity}  ${r.message}${r.frozen ? `  (${r.frozen} frozen)` : ''}${r.errors.length ? `  BROKEN: ${r.errors.join('; ')}` : ''}${r.lesson ? `\n    lesson: ${r.lesson}` : ''}`)
    if (!rules.length) console.log('no rules yet')
    return
  }

  if (cmd === 'stats') {
    const { readLog, summarize } = await import('../src/stats.mjs')
    const s = summarize(readLog(root))
    if (values.json) return out(s)
    console.log(`${s.edits} checked edits, ${s.stops} stop checks, ${s.denied} refused edits of .lessons/, ${s.corrections} corrections noticed` + (s.hookMs ? `; hook time median ${s.hookMs.median} ms, p95 ${s.hookMs.p95} ms` : ''))
    for (const r of s.rules) console.log(`${r.rule}: caught ${r.caught}, fixed after feedback ${r.fixed}, still open ${r.open}, at stop ${r.atStop} (${r.files} files)`)
    if (!s.rules.length) console.log('no rule has caught anything yet')
    return
  }

  if (cmd === 'candidates') {
    const { candidates } = await import('../src/candidates.mjs')
    const list = candidates(root, positionals).filter(c => values.all || c.verdict !== 'text')
    if (values.json) return out(list)
    for (const c of list) console.log(`${c.verdict.padEnd(5)} ${String(c.score).padStart(4)}  ${c.file}:${c.line}  ${c.text.slice(0, 140)}${c.text.length > 140 ? '...' : ''}\n            ${c.why.join(', ')}`)
    if (!list.length) console.log('no candidates found (use --all to see every directive)')
    return
  }

  fail(`unknown command ${cmd}\n\n${HELP}`)
}

function stdin() {
  return new Promise(res => {
    if (process.stdin.isTTY) return res('')
    let s = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', d => (s += d))
    process.stdin.on('end', () => res(s))
  })
}

main().catch(e => fail(e.stack || e.message, 2))
