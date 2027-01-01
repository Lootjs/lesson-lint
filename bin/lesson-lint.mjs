#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const HELP = `lesson-lint: lessons from agent corrections, enforced as ast-grep lint rules.

Usage: lesson-lint <command> [options]

  init [--agent claude,antigravity,codex] [--force] [--no-hooks] [--plugin] [--export eslint,oxlint]
                                  set up .lessons/, the lesson-to-rule skill and the hooks;
                                  --agent: for which agents (default: claude);
                                  --plugin: only .lessons/ (the Claude Code plugin brings the skill and hooks);
                                  --export: also keep ESLint and/or oxlint versions of the rules (see export)
  recipe [name] [--force] [--json]
                                  list the ready-made rules, or copy one to .lessons/drafts/ and say what to fill in;
                                  then try and add it like any draft; --force replaces the draft
  try <draft.yml>                 check a draft rule: schema, its examples, every match in the project
                                  and its review mark (JSON)
  add <draft.yml> [--baseline] [--source FILE:LINE] [--update]
                                  save a checked draft; --baseline freezes existing matches,
                                  --source removes the text rule it replaces from CLAUDE.md/AGENTS.md
                                  (kept while the rule's message does not stand on its own)
  test [id...]                    run the rules' own examples
  scan [files...] [--changed] [--all] [--against REF] [--json]
                                  lint the project (or files); exits 1 on violations over the baseline
                                  or on a rule that cannot run; --against origin/main: also when an
                                  error-level rule of that ref is gone, changed, lowered or checks no file
                                  any more, or the baseline grew
  export [--format eslint,oxlint] [--check]
                                  write the rules that have metadata.selector as an ESLint/oxlint plugin and config,
                                  and the baseline as eslint-suppressions.json; --format also saves the choice, after
                                  which add and the hooks keep the files current; --check compares the selectors with
                                  the ast-grep rules on every project file
  baseline --prune                drop frozen violations the code no longer has (never adds any), and convert
                                  counts from an older baseline to fingerprints
  list [--json]                   rules with their lessons and frozen counts
  stats [--json]                  what the hooks caught (.lessons/hook.log): per rule, caught and then fixed
  examples <commit> [--json]      test examples from a fix: removed lines for tests.invalid, added lines
                                  for tests.valid, and the commit for metadata.reference
  audit [--days N] [--json]       rules worth a second look: quiet for N days (default 90), often left unfixed,
                                  frozen matches that stopped going down, no reason given; changes nothing
  candidates [files...] [--all] [--json]
                                  directives that look checkable by a syntax rule, in CLAUDE.md/AGENTS.md
                                  (root and nested), .claude/rules, .claude/.agents skills and the local
                                  files they import or link to
  hook <post-tool-use|pre-tool-use|stop|user-prompt-submit> [--agent antigravity|codex]
                                  hook entry points (read the hook JSON on stdin; default: Claude Code's format)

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
      agent: { type: 'string' }, export: { type: 'string' }, format: { type: 'string' }, check: { type: 'boolean' }, days: { type: 'string' }, against: { type: 'string' },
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

  // Commands that write rules, the baseline or their exports: what they write is trusted by the Bash guard (guard.mjs).
  const trustWrites = async root => {
    const { readGuarded, recordTrusted } = await import('../src/guard.mjs')
    const before = readGuarded(root)
    process.on('exit', () => { try { recordTrusted(root, before) } catch { /* the command's own result stands */ } })
  }
  if (['add', 'baseline', 'export', 'init'].includes(cmd)) await trustWrites(root)

  if (cmd === 'hook') {
    const { HOOKS } = await import('../src/hooks.mjs')
    const { AGENTS, agentDef, hookRoot, runHook } = await import('../src/agents.mjs')
    const agent = values.agent ?? AGENTS.find(a => agentDef(a).default)
    // Exit 1, not 2: Claude Code and Codex read 2 as a block.
    if (!AGENTS.includes(agent)) fail(`unknown agent ${agent}; one of ${AGENTS.join(', ')}`, 1)
    if (!HOOKS[positionals[0]]) fail(`unknown hook ${positionals[0]}; one of ${Object.keys(HOOKS).join(', ')}`)
    let input = {}
    const text = await stdin()
    try {
      try { input = JSON.parse(text || '{}') } catch (e) {
        // Claude Code: treat as empty. An adapter cannot: an agent that changed its format would look like a clean check.
        if (!agentDef(agent).default) throw new Error(`the hook input is not JSON: ${e.message}`)
      }
      // The stop hook may lower the baseline.
      if (positionals[0] === 'stop') await trustWrites(hookRoot(agent, input))
      const r = await runHook(agent, positionals[0], input)
      if (r.logs.length) {
        const { logHook } = await import('../src/stats.mjs')
        for (const log of r.logs) logHook(log.root, { hook: positionals[0], agent, ...log, root: undefined })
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
    let done
    try {
      done = init(root, { force: values.force, hooks: !values['no-hooks'], plugin: values.plugin, agents: values.agent === undefined ? undefined : splitList(values.agent) })
    } catch (e) { fail(e.message) }
    if (values.export != null) {
      const { setFormats, writeExports } = await import('../src/export.mjs')
      try { setFormats(root, splitList(values.export)) } catch (e) { fail(e.message) }
      done.push(...writeExports(root).written.map(f => `wrote ${f}`), ...wiring(splitList(values.export)))
    }
    console.log(done.length ? done.join('\n') : 'already set up')
    console.log('Next: ask the agent to run the lesson-to-rule skill on a correction, or `npx lesson-lint candidates` to audit CLAUDE.md.')
    return
  }

  if (cmd === 'recipe') {
    const { listRecipes, writeRecipe } = await import('../src/recipes.mjs')
    if (!positionals[0]) {
      const recipes = listRecipes()
      if (values.json) return out(recipes)
      for (const r of recipes) console.log(`${r.name}\n    ${r.lesson}`)
      console.log('Take one with: lesson-lint recipe <name>')
      return
    }
    let r
    try { r = writeRecipe(root, positionals[0], { force: values.force }) } catch (e) { fail(e.message) }
    if (values.json) return out(r)
    console.log(`wrote ${r.draft}`)
    for (const f of r.fill) console.log(`  line ${f.line}: replace ${f.placeholder}`)
    for (const hint of new Set(r.fill.map(f => f.hint).filter(Boolean))) console.log(`  ${hint}`)
    console.log(`Next: lesson-lint try ${r.draft}, then lesson-lint add${r.exists ? ' --update, since the project already has this rule' : ''}`)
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
    const { checkSelector, loadEslint } = await import('../src/export.mjs')
    const rules = loadRules(root).filter(r => !positionals.length || positionals.includes(r.id))
    let bad = 0
    for (const r of rules) {
      if (r.errors?.length) { bad++; console.log(`FAIL ${r.id} (${r.file}): ${r.errors.join('; ')}`); continue }
      const t = testRule(r, r.tests)
      // metadata.selector (the ESLint/oxlint export) must agree with the rule on the same examples.
      if (r.metadata?.selector && t.ok) {
        const c = checkSelector(loadEslint(root), r, r.tests)
        if (c.skipped) console.log(`     ${r.id}: selector not checked (${c.skipped})`)
        else if (!c.ok) { t.ok = false; t.failures.push(...c.failures.map(f => ({ ...f, note: `selector: ${f.note}` }))) }
      }
      if (t.ok) console.log(`ok   ${r.id} (${r.tests.invalid.length} invalid, ${r.tests.valid.length} valid)`)
      else { bad++; console.log(`FAIL ${r.id}`); for (const f of t.failures) console.log(`     ${f.kind}: ${f.note}${f.code ? `\n       ${String(f.code).split('\n').join('\n       ')}` : ''}`) }
    }
    if (!rules.length) console.log('no rules in .lessons/rules')
    process.exit(bad ? 1 : 0)
  }

  if (cmd === 'scan') {
    const { changedFiles, compareBaseline, countEntries, readBaseline, scan } = await import('../src/scan.mjs')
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
    const counts = countEntries(readBaseline(root))
    let against
    if (values.against != null) { // also when empty: an unset CI variable must not switch the check off
      const { compareAgainst } = await import('../src/against.mjs')
      try { against = compareAgainst(root, values.against, rules) } catch (e) { fail(e.message) }
    }
    if (values.json) out({ files: scanned.length, rules: rules.length, violations: fresh, frozen: frozen.length, stale: stale.map(({ keep, ...s }) => s), countEntries: counts, broken: broken.map(r => ({ id: r.id, errors: r.errors })), against })
    else {
      for (const r of broken) console.log(`rule ${r.id} is broken and skipped: ${r.errors.join('; ')}`)
      for (const v of fresh) console.log(`${v.file}:${v.line}:${v.column} ${v.severity} [${v.rule}] ${v.message}\n    ${v.text.split('\n')[0].slice(0, 160)}`)
      console.log(`${fresh.length} violation(s), ${frozen.length} frozen by the baseline, ${scanned.length} files, ${rules.length} rules`)
      if (stale.length) console.log(`${stale.length} baseline entr(ies) can be lowered: npx lesson-lint baseline --prune`)
      if (counts) console.log(`${counts} baseline entr(ies) are counts from an older lesson-lint, which miss a new violation that replaces a fixed one: npx lesson-lint baseline --prune converts them`)
      if (against) {
        for (const w of against.weakened) console.log(`WEAKENED ${w.rule} (${w.file}): ${w.detail}`)
        console.log(`${against.weakened.length} weakened compared with ${against.ref} (${against.commit.slice(0, 12)}, ${against.rules} error-level rules)`)
      }
    }
    // A rule that cannot run fails the scan too: in CI it would otherwise pass while checking nothing.
    process.exit(broken.length || against?.weakened.length || fresh.some(v => v.severity === 'error') ? 1 : 0)
  }

  if (cmd === 'baseline') {
    if (!values.prune) fail('baseline only supports --prune: it drops frozen violations the code no longer has. New violations are frozen only through `add --baseline`.')
    const { compareBaseline, migrateCounts, readBaseline, scan, writeBaseline } = await import('../src/scan.mjs')
    const b = readBaseline(root)
    const { violations, active, rules } = scan(root)
    const { converted, kept } = migrateCounts(root, rules, b, violations)
    const { stale } = compareBaseline(violations, b, undefined, active)
    for (const s of stale) b[s.rule][s.file] = s.keep
    writeBaseline(root, b)
    const lines = [
      ...converted.map(c => `${c.rule} ${c.file}: count ${c.from} -> ${c.to} fingerprint(s) from HEAD`),
      ...kept.map(k => `${k.rule} ${k.file}: kept as a count (${k.reason})`),
      ...stale.map(s => `${s.rule} ${s.file}: ${s.allowed} -> ${s.now}`),
    ]
    console.log(lines.length ? lines.join('\n') : 'baseline is already tight')
    const { formats, writeExports } = await import('../src/export.mjs')
    if ((stale.length || converted.some(c => c.to < c.from)) && formats(root).length) console.log(writeExports(root).written.map(f => `wrote ${f}`).join('\n'))
    return
  }

  if (cmd === 'export') {
    const ex = await import('../src/export.mjs')
    if (values.format != null) { try { ex.setFormats(root, splitList(values.format)) } catch (e) { fail(e.message) } }
    const fmts = ex.formats(root)
    if (!fmts.length) fail('no export format: pass --format eslint, --format oxlint or --format eslint,oxlint (ast-grep rules need no export)')
    const { exported, skipped, written } = ex.writeExports(root, fmts)
    const { loadRules, testRule } = await import('../src/rules.mjs')
    const rules = loadRules(root).filter(r => exported.includes(r.id))
    const report = { formats: fmts, exported, skipped, written, examples: [], project: null }
    // The selectors must agree with the ast-grep rules: first on the rules' own examples, then (--check) on the project.
    const eslint = ex.loadEslint(root)
    for (const r of rules) {
      const c = ex.checkSelector(eslint, r, r.tests)
      if (c.skipped) { report.examples = c.skipped; break }
      if (!c.ok) report.examples.push({ id: r.id, failures: c.failures })
    }
    if (values.check) {
      report.project = {}
      if (eslint && eslint.ts) report.project.eslint = ex.compareOnProject(root, eslint, rules)
      else report.project.eslint = eslint ? 'skipped: no TypeScript parser in the project' : 'skipped: ESLint is not installed in the project'
      if (fmts.includes('oxlint')) {
        const ox = ex.runOxlint(root)
        if (ox.skipped) report.project.oxlint = `skipped: ${ox.skipped}`
        else {
          const { scan } = await import('../src/scan.mjs')
          const { violations } = scan(root, { rules })
          const ag = {}
          for (const v of violations) ((ag[v.rule] ??= {})[v.file] ??= []).push(v.line)
          const diffs = []
          for (const r of rules) {
            for (const file of new Set([...Object.keys(ag[r.id] ?? {}), ...Object.keys(ox.counts[r.id] ?? {})])) {
              const a = (ag[r.id]?.[file] ?? []).sort((x, y) => x - y), o = (ox.counts[r.id]?.[file] ?? []).sort((x, y) => x - y)
              if (a.join() !== o.join()) diffs.push({ id: r.id, file, astGrep: a, oxlint: o })
            }
          }
          report.project.oxlint = diffs
        }
      }
    }
    if (values.json) out(report)
    else {
      console.log(written.map(f => `wrote ${f}`).join('\n'))
      console.log(`${exported.length} rule(s) exported to ${fmts.join(', ')}${skipped.length ? `; ast-grep only: ${skipped.map(s => `${s.id} (${s.why})`).join(', ')}` : ''}`)
      if (typeof report.examples === 'string') console.log(`examples not checked: ${report.examples}`)
      else for (const e of report.examples) for (const f of e.failures) console.log(`SELECTOR ${e.id} ${f.kind}: ${f.note}\n    ${String(f.code).split('\n').join('\n    ')}`)
      for (const [engine, d] of Object.entries(report.project ?? {})) {
        if (typeof d === 'string') { console.log(`${engine} check ${d}`); continue }
        for (const x of d) console.log(`DIFF ${engine} ${x.id} ${x.file}: ast-grep lines [${x.astGrep}], ${engine} ${x.error ? `error: ${x.error}` : `lines [${x[engine]}]`}`)
        if (!d.length) console.log(`${engine}: same matches as the ast-grep rules on every file`)
      }
      for (const line of wiring(fmts)) console.log(line)
    }
    const bad = (Array.isArray(report.examples) && report.examples.length) || Object.values(report.project ?? {}).some(d => Array.isArray(d) && d.length)
    process.exit(bad ? 1 : 0)
  }

  if (cmd === 'list') {
    const { loadRules } = await import('../src/rules.mjs')
    const { frozenCount, readBaseline } = await import('../src/scan.mjs')
    const b = readBaseline(root)
    const rules = loadRules(root).map(r => ({
      id: r.id, language: r.language, severity: r.severity, message: r.message, lesson: r.metadata?.lesson ?? null,
      source: r.metadata?.source ?? null, frozen: Object.values(b[r.id] ?? {}).reduce((a, e) => a + frozenCount(e), 0), errors: r.errors,
    }))
    if (values.json) return out(rules)
    for (const r of rules) console.log(`${r.id}  ${r.severity}  ${r.message}${r.frozen ? `  (${r.frozen} frozen)` : ''}${r.errors.length ? `  BROKEN: ${r.errors.join('; ')}` : ''}${r.lesson ? `\n    lesson: ${r.lesson}` : ''}`)
    if (!rules.length) console.log('no rules yet')
    return
  }

  if (cmd === 'stats') {
    const { formatStats, readLog, summarize } = await import('../src/stats.mjs')
    const s = summarize(readLog(root))
    if (values.json) return out(s)
    const { loadRules } = await import('../src/rules.mjs')
    console.log(formatStats(s, loadRules(root).map(r => r.id)))
    return
  }

  if (cmd === 'examples') {
    if (!positionals[0]) fail('examples needs a commit (the fix of a bug or of a review comment)')
    const { commitExamples } = await import('../src/examples.mjs')
    let e
    try { e = commitExamples(root, positionals[0]) } catch (err) { fail(err.message) }
    if (values.json) return out(e)
    console.log(`${e.reference}\n(removed lines are candidates for tests.invalid, added lines for tests.valid; set metadata.reference to the line above)`)
    for (const f of e.files) {
      console.log(`\n${f.file} (${f.language})`)
      for (const [k, list] of [['invalid', f.invalid], ['valid', f.valid]]) for (const x of list) console.log(`  ${k}:\n    ${x.split('\n').join('\n    ')}`)
    }
    if (!e.files.length) console.log('\nno change in a file lesson-lint checks')
    return
  }

  if (cmd === 'audit') {
    const days = values.days == null ? 90 : Number(values.days)
    if (!(days > 0)) fail('--days needs a positive number')
    const { audit } = await import('../src/audit.mjs')
    const a = audit(root, { days })
    if (values.json) return out(a)
    if (!a.logSince) console.log('no hook log (.lessons/hook.log) yet: quiet and worked-around rules cannot be told')
    const flagged = a.rules.filter(r => r.findings.length)
    for (const r of flagged) console.log(`${r.id}${r.added ? `  added ${r.added}` : ''}  caught ${r.caught}, fixed ${r.fixed}${r.frozen ? `, ${r.frozen} frozen` : ''}\n${r.findings.map(f => `    ${f}`).join('\n')}`)
    console.log(`${flagged.length} of ${a.rules.length} rule(s) worth a look over ${days} days. Removing or relaxing a rule is your call: audit changes nothing.`)
    return
  }

  if (cmd === 'candidates') {
    const { candidates } = await import('../src/candidates.mjs')
    const list = candidates(root, positionals).filter(c => values.all || c.verdict !== 'text')
    if (values.json) return out(list)
    for (const c of list) console.log(`${c.verdict.padEnd(5)} ${String(c.score).padStart(4)}  ${c.file}:${c.line}${c.via ? ` (from ${c.via})` : ''}  ${c.text.slice(0, 140)}${c.text.length > 140 ? '...' : ''}\n            ${c.why.join(', ')}`)
    if (!list.length) console.log('no candidates found (use --all to see every directive)')
    return
  }

  fail(`unknown command ${cmd}\n\n${HELP}`)
}

function splitList(s) {
  return String(s).split(',').map(x => x.trim()).filter(Boolean)
}

/** How to plug the generated files into the project's own linter config (lesson-lint does not edit those files). */
function wiring(fmts) {
  const out = []
  if (fmts.includes('eslint')) out.push("eslint: in eslint.config.*, import lessons from './.lessons/eslint.config.mjs' and add ...lessons to the exported array; eslint-suppressions.json holds the frozen violations")
  if (fmts.includes('oxlint')) out.push('oxlint: in .oxlintrc.json, add "extends": [".lessons/oxlint.json"] (oxlint has no bulk suppressions, so files with frozen violations have the rule off)')
  return out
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
