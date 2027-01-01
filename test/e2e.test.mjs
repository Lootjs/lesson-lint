import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fingerprint } from '../src/scan.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'lesson-lint.mjs')

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'lesson-lint-'))
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

function cli(dir, args, input) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, input: input && JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) }
}

const DRAFT = `id: no-ui-barrel
language: TypeScript
message: Import kit components by sub-path, e.g. '@acme/ui/components/Button'.
rule:
  kind: import_statement
  has:
    field: source
    regex: "^['\\"]@acme/ui['\\"]$"
metadata:
  languages: [JavaScript]
tests:
  invalid:
    - import { Button } from '@acme/ui'
  valid:
    - import Button from '@acme/ui/components/Button'
    - import { theme } from '@acme/ui-theme'
review:
  src/old.ts: violation, the barrel import the lesson is about
`

test('init, try, add with baseline and --source, scan, hooks', () => {
  const dir = project({
    'CLAUDE.md': '# Rules\n\n- Never import from `@acme/ui`; use the sub-path\n  `@acme/ui/components/X`.\n- Keep functions short.\n',
    'src/old.ts': "import { Button } from '@acme/ui'\nimport { Card } from '@acme/ui'\n",
    'src/ok.ts': "import Button from '@acme/ui/components/Button'\n",
    'src/App.vue': '<template><div/></template>\n<script setup lang="ts">\nimport Button from \'@acme/ui/components/Button\'\n</script>\n',
  })
  try {
    const init = cli(dir, ['init'])
    assert.equal(init.code, 0, init.err)
    const settings = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8'))
    assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostToolUse', 'PreToolUse', 'Stop', 'UserPromptSubmit'])
    assert.ok(existsSync(join(dir, '.claude/skills/lesson-to-rule/SKILL.md')))
    assert.equal(cli(dir, ['init']).out.split('\n')[0], 'already set up')

    writeFileSync(join(dir, '.lessons/drafts/no-ui-barrel.yml'), DRAFT)
    const t = cli(dir, ['try', '.lessons/drafts/no-ui-barrel.yml']).json()
    assert.equal(t.verdict, 'review-matches')
    assert.deepEqual([t.tests.ok, t.project.matches, t.project.files], [true, 2, 1])

    const refused = cli(dir, ['add', '.lessons/drafts/no-ui-barrel.yml'])
    assert.equal(refused.code, 1)
    assert.match(refused.json().reason, /--baseline/)

    const added = cli(dir, ['add', '.lessons/drafts/no-ui-barrel.yml', '--baseline', '--source', 'CLAUDE.md:3'])
    assert.equal(added.code, 0, added.out + added.err)
    assert.equal(added.json().frozen, 2)
    assert.ok(!existsSync(join(dir, '.lessons/drafts/no-ui-barrel.yml')))
    const md = readFileSync(join(dir, 'CLAUDE.md'), 'utf8')
    assert.ok(!md.includes('Never import from'), md)
    assert.ok(!md.includes('`@acme/ui/components/X`.'), 'wrapped line removed too')
    assert.match(md, /- Keep functions short\.\n\n## Lint-enforced lessons\n\n.*\n\n- `no-ui-barrel`: Import kit components by sub-path/)
    const rule = readFileSync(join(dir, '.lessons/rules/no-ui-barrel.yml'), 'utf8')
    assert.match(rule, /source: CLAUDE.md:3/)
    assert.match(rule, /lesson: Never import from `@acme\/ui`; use the sub-path `@acme\/ui\/components\/X`\./)
    assert.equal(cli(dir, ['test']).code, 0)

    assert.equal(cli(dir, ['scan']).code, 0, 'old violations are frozen')

    // A new violation in a new file, in a .vue script, and one more in the frozen file.
    writeFileSync(join(dir, 'src/new.js'), "import { Modal } from '@acme/ui'\n")
    writeFileSync(join(dir, 'src/App.vue'), '<template><div/></template>\n<script setup lang="ts">\nimport { Button } from \'@acme/ui\'\n</script>\n')
    const scan = cli(dir, ['scan', '--json'])
    assert.equal(scan.code, 1)
    assert.deepEqual(scan.json().violations.map(v => `${v.file}:${v.line}`).sort(), ['src/App.vue:3', 'src/new.js:1'])

    const post = cli(dir, ['hook', 'post-tool-use'], { tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/App.vue') }, cwd: dir })
    assert.equal(post.code, 0)
    const fb = JSON.parse(post.out)
    assert.equal(fb.decision, 'block')
    assert.match(fb.reason, /src\/App\.vue:3 \[no-ui-barrel\]/)

    const clean = cli(dir, ['hook', 'post-tool-use'], { tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/ok.ts') }, cwd: dir })
    assert.equal(clean.out, '')
    const other = cli(dir, ['hook', 'post-tool-use'], { tool_name: 'Write', tool_input: { file_path: join(dir, 'README.md') }, cwd: dir })
    assert.equal(other.out, '')

    writeFileSync(join(dir, 'src/old.ts'), "import { Button } from '@acme/ui'\nimport { Card } from '@acme/ui'\nimport { Tab } from '@acme/ui'\n")
    const grown = JSON.parse(cli(dir, ['hook', 'post-tool-use'], { tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/old.ts') }, cwd: dir }).out)
    // HEAD tells which matches are new: only the third import is reported, the two committed ones are listed as old.
    assert.match(grown.reason, /1 new violation\(s\)[\s\S]*src\/old\.ts:3 [\s\S]*import \{ Tab \}[\s\S]*Not new [^\n]*src\/old\.ts:1 `import \{ Button \} from '@acme\/ui'`, src\/old\.ts:2/)

    const stop = cli(dir, ['hook', 'stop'], { cwd: dir, stop_hook_active: false })
    assert.match(JSON.parse(stop.out).reason, /src\/new\.js:1/)
    assert.equal(cli(dir, ['hook', 'stop'], { cwd: dir, stop_hook_active: true }).out, '', 'never blocks twice in a row')

    const pre = JSON.parse(cli(dir, ['hook', 'pre-tool-use'], { tool_name: 'Edit', tool_input: { file_path: join(dir, '.lessons/baseline.json') }, cwd: dir }).out)
    assert.equal(pre.hookSpecificOutput.permissionDecision, 'deny')
    assert.equal(cli(dir, ['hook', 'pre-tool-use'], { tool_name: 'Write', tool_input: { file_path: join(dir, '.lessons/drafts/x.yml') }, cwd: dir }).out, '')

    const ups = JSON.parse(cli(dir, ['hook', 'user-prompt-submit'], { prompt: "don't import from the @acme/ui barrel", cwd: dir }).out)
    assert.equal(ups.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
    assert.match(ups.hookSpecificOutput.additionalContext, /lesson-to-rule skill/)
    // The hint only offers the skill: no rule or draft is written for a correction (LL-06).
    const rulesBefore = readdirSync(join(dir, '.lessons/rules')).sort()
    for (const prompt of ['Используй logger.info вместо console.log', 'У нас console.log запрещён', 'no console.log']) {
      assert.match(JSON.parse(cli(dir, ['hook', 'user-prompt-submit'], { prompt, cwd: dir }).out).hookSpecificOutput.additionalContext, /lesson-to-rule/, prompt)
    }
    assert.equal(cli(dir, ['hook', 'user-prompt-submit'], { prompt: 'can we use dayjs instead of moment?', cwd: dir }).out, '')
    assert.deepEqual(readdirSync(join(dir, '.lessons/rules')).sort(), rulesBefore)

    // Fix the old file below its baseline: prune lowers it, never raises.
    writeFileSync(join(dir, 'src/old.ts'), "import { Button } from '@acme/ui'\n")
    assert.match(cli(dir, ['baseline', '--prune']).out, /src\/old\.ts: 2 -> 1/)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), { 'no-ui-barrel': { 'src/old.ts': [fingerprint("import { Button } from '@acme/ui'")] } })

    // The stop hook ratchets too: the last old violation fixed in a changed file drops its entry.
    writeFileSync(join(dir, 'src/old.ts'), "import Button from '@acme/ui/components/Button'\n")
    writeFileSync(join(dir, 'src/new.js'), '')
    writeFileSync(join(dir, 'src/App.vue'), '<template><div/></template>\n')
    assert.equal(cli(dir, ['hook', 'stop'], { cwd: dir, stop_hook_active: false }).out, '')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), {})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('try reports a broken draft as fix-rule', () => {
  const dir = project({ 'a.ts': 'x\n' })
  try {
    mkdirSync(join(dir, '.lessons/drafts'), { recursive: true })
    writeFileSync(join(dir, '.lessons/drafts/bad.yml'), 'id: bad\nlanguage: TypeScript\nmessage: m\nrule:\n  pattern: console.log($$$)\ntests:\n  invalid: [console.warn(1)]\n  valid: [x()]\n')
    const r = cli(dir, ['try', '.lessons/drafts/bad.yml'])
    assert.equal(r.code, 1)
    assert.equal(r.json().verdict, 'fix-rule')
    assert.equal(r.json().tests.failures[0].kind, 'invalid')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const CONSOLE_DRAFT = `id: no-console-log
language: TypeScript
message: Use the logger.
rule:
  pattern: console.log($$$)
tests:
  invalid: [console.log(1)]
  valid: [logger.info(1)]
review:
  src/log.ts: violation
  src/keep.ts: violation
  src/two.ts: violation
  src/over.ts: violation
  src/a.ts: violation
`

const commit = dir => {
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'next'], { cwd: dir })
}

test('LL-01: a new violation is caught when an old one is fixed in the same change', () => {
  const dir = project({ 'src/log.ts': "console.log('old')\n", 'src/keep.ts': "export const a = 1\nconsole.log('keep')\n" })
  try {
    assert.equal(cli(dir, ['init', '--no-hooks']).code, 0)
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline']).json().frozen, 2)
    commit(dir)

    // Add a new call and replace the old one: the count stays 1.
    writeFileSync(join(dir, 'src/log.ts'), "console.log('new')\nlogger.info('old')\n")
    // A frozen call that only moves down stays frozen.
    writeFileSync(join(dir, 'src/keep.ts'), "import { x } from './x'\n\nexport const a = 1\nconsole.log('keep')\n")
    const edit = { tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/log.ts') }, cwd: dir, session_id: 's1' }
    const post = JSON.parse(cli(dir, ['hook', 'post-tool-use'], edit).out)
    assert.equal(post.decision, 'block')
    assert.match(post.reason, /1 new violation[\s\S]*src\/log\.ts:1 [\s\S]*console\.log\('new'\)/)
    assert.equal(cli(dir, ['hook', 'post-tool-use'], { ...edit, tool_input: { file_path: join(dir, 'src/keep.ts') } }).out, '')

    const stop = JSON.parse(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's1' }).out)
    assert.match(stop.reason, /src\/log\.ts:1/)
    assert.doesNotMatch(stop.reason, /keep\.ts/)
    // The fixed old call left the baseline at stop; the moved one stayed.
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), { 'no-console-log': { 'src/keep.ts': [fingerprint("console.log('keep')")] } })

    const scan = cli(dir, ['scan', '--json'])
    assert.equal(scan.code, 1)
    assert.deepEqual(scan.json().violations.map(v => v.text), ["console.log('new')"])

    // Edited again without fixing it: still open in stats, not counted as fixed.
    cli(dir, ['hook', 'post-tool-use'], edit)
    let stats = cli(dir, ['stats', '--json']).json().rules.find(r => r.rule === 'no-console-log')
    assert.deepEqual([stats.caught, stats.fixed, stats.open], [1, 0, 1])

    // A clean CI checkout of the committed swap still fails: HEAD does not excuse a match the baseline never froze.
    commit(dir)
    assert.equal(cli(dir, ['scan']).code, 1)

    writeFileSync(join(dir, 'src/log.ts'), "logger.info('new')\nlogger.info('old')\n")
    assert.equal(cli(dir, ['hook', 'post-tool-use'], edit).out, '')
    stats = cli(dir, ['stats', '--json']).json().rules.find(r => r.rule === 'no-console-log')
    assert.deepEqual([stats.caught, stats.fixed, stats.open], [1, 1, 0])
    assert.equal(cli(dir, ['scan']).code, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-16: stop reports a violation that was committed during the turn, and not one that came from elsewhere', () => {
  const dir = project({ 'src/log.ts': "console.log('old')\n", 'src/a.ts': 'export const a = 1\n' })
  const prompt = (text = 'add a feature') => cli(dir, ['hook', 'user-prompt-submit'], { cwd: dir, session_id: 's16', prompt: text })
  const stop = (extra = {}) => cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's16', ...extra }).out
  const git = (args, env = {}) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, env: { ...process.env, ...env }, stdio: 'pipe' })
  try {
    assert.equal(cli(dir, ['init', '--no-hooks']).code, 0)
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline']).json().frozen, 1)
    commit(dir)

    assert.equal(prompt().out, '')
    assert.equal(stop(), '', 'nothing changed')

    // Written through Bash and committed before the stop: the working tree is clean.
    prompt()
    writeFileSync(join(dir, 'src/a.ts'), "export const a = 1\nconsole.log('a')\n")
    commit(dir)
    const first = JSON.parse(stop())
    assert.equal(first.decision, 'block')
    assert.match(first.reason, /src\/a\.ts:2/)
    assert.doesNotMatch(first.reason, /src\/log\.ts/)
    assert.equal(stop({ stop_hook_active: true }), '', 'never blocks twice in a row')

    // Left unfixed: the next turn reports it again, as it does for an uncommitted one.
    prompt()
    assert.match(stop(), /src\/a\.ts:2/)
    writeFileSync(join(dir, 'src/a.ts'), 'export const a = 2\n')
    git(['commit', '-qam', 'amended', '--amend'])
    assert.equal(stop(), '')

    // A commit pulled in during the turn was made before it: not the agent's.
    const main = git(['branch', '--show-current']).toString().trim()
    git(['checkout', '-qb', 'theirs'])
    writeFileSync(join(dir, 'src/theirs.ts'), "console.log('theirs')\n")
    git(['add', '-A'])
    git(['commit', '-qm', 'theirs'], { GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' })
    git(['checkout', '-q', main])
    prompt()
    git(['merge', '-q', '--ff-only', 'theirs'])
    assert.equal(stop(), '')

    // A fix committed during the turn leaves the baseline too.
    prompt()
    writeFileSync(join(dir, 'src/log.ts'), "logger.info('old')\n")
    commit(dir)
    assert.equal(stop(), '')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), {})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-16: the first commit of a repository is checked at stop', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lesson-lint-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    cli(dir, ['init', '--no-hooks'])
    writeFileSync(join(dir, '.lessons/rules/no-console-log.yml'), 'id: no-console-log\nlanguage: TypeScript\nseverity: error\nmessage: Use the logger.\nrule:\n  pattern: console.log($$$)\n')
    cli(dir, ['hook', 'user-prompt-submit'], { cwd: dir, session_id: 's16', prompt: 'start' })
    writeFileSync(join(dir, 'a.ts'), 'console.log(1)\n')
    commit(dir)
    assert.match(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's16' }).out, /a\.ts:1/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-01: baseline --prune converts counts from an older baseline using HEAD', () => {
  const dir = project({ 'src/log.ts': "console.log('old')\n", 'src/two.ts': "console.log(1)\nconsole.log(2)\n", 'src/over.ts': "console.log('a')\nconsole.log('b')\n" })
  try {
    assert.equal(cli(dir, ['init', '--no-hooks']).code, 0)
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline']).code, 0)
    // The format of lesson-lint 0.1. over.ts has more committed matches than its count allows.
    writeFileSync(join(dir, '.lessons/baseline.json'), JSON.stringify({ 'no-console-log': { 'src/log.ts': 1, 'src/two.ts': 2, 'src/over.ts': 1 } }))
    commit(dir)

    writeFileSync(join(dir, 'src/log.ts'), "console.log('new')\nlogger.info('old')\n")
    const before = cli(dir, ['scan'])
    assert.match(before.out, /3 baseline entr\(ies\) are counts from an older lesson-lint/)
    assert.doesNotMatch(before.out, /src\/log\.ts/, 'a count cannot see the swap')

    const prune = cli(dir, ['baseline', '--prune']).out
    assert.match(prune, /src\/log\.ts: count 1 -> 0 fingerprint\(s\) from HEAD/)
    assert.match(prune, /src\/two\.ts: count 2 -> 2 fingerprint\(s\) from HEAD/)
    assert.match(prune, /src\/over\.ts: kept as a count \(HEAD has 2 matches, the count allows 1\)/)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), {
      'no-console-log': { 'src/over.ts': 1, 'src/two.ts': [fingerprint('console.log(1)'), fingerprint('console.log(2)')].sort() },
    })
    const after = cli(dir, ['scan', '--json']).json()
    assert.deepEqual(after.violations.map(v => `${v.file}:${v.text}`).sort(), ["src/log.ts:console.log('new')", "src/over.ts:console.log('a')", "src/over.ts:console.log('b')"])
    assert.equal(after.countEntries, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const DEBUGGER_DRAFT = `id: no-debugger
language: TypeScript
message: Remove debugger statements.
rule:
  kind: debugger_statement
tests:
  invalid: [debugger]
  valid: [x()]
`

test('LL-12: rules and the baseline are guarded against shell commands', () => {
  const dir = project({ 'src/log.ts': "console.log('old')\n" })
  const RULE = join(dir, '.lessons/rules/no-console-log.yml')
  const BASE = join(dir, '.lessons/baseline.json')
  // One Bash call: the hook before it, the command (simulated), the hook after it.
  let n = 0
  const bash = (command, run) => {
    const call = { tool_name: 'Bash', tool_use_id: `t${++n}`, tool_input: { command }, cwd: dir, session_id: 's' }
    const pre = cli(dir, ['hook', 'pre-tool-use'], call)
    run?.()
    const post = cli(dir, ['hook', 'post-tool-use'], call)
    return { pre: pre.out && JSON.parse(pre.out), post: post.out && JSON.parse(post.out) }
  }
  try {
    assert.equal(cli(dir, ['init']).code, 0)
    const settings = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8'))
    assert.equal(settings.hooks.PreToolUse[0].matcher, 'Edit|Write|MultiEdit|Bash')
    assert.equal(settings.hooks.PostToolUse[0].matcher, 'Edit|Write|MultiEdit|Bash')
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline']).code, 0)
    commit(dir)
    const v1 = readFileSync(RULE, 'utf8')

    // A stricter version, added by lesson-lint and committed.
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT.replace('console.log($$$)', () => 'console.$M($$$)').replace('valid: [logger.info(1)]', 'valid: [logger.info(1), consoleX.log(1)]'))
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--update', '--baseline']).code, 0)
    commit(dir)
    const v2 = readFileSync(RULE, 'utf8')
    assert.notEqual(v1, v2)
    const base = readFileSync(BASE, 'utf8')

    // sed on a rule
    let r = bash(`sed -i 's/console/nothing/' .lessons/rules/no-console-log.yml`, () => writeFileSync(RULE, v2.replace(/console/g, 'nothing')))
    assert.equal(r.pre, '')
    assert.equal(r.post.decision, 'block')
    assert.match(r.post.reason, /restored \.lessons\/rules\/no-console-log\.yml/)
    assert.equal(readFileSync(RULE, 'utf8'), v2)

    // git checkout of an older rule
    r = bash('git checkout HEAD~1 -- .lessons/rules/no-console-log.yml', () => {
      execFileSync('git', ['checkout', 'HEAD~1', '--', '.lessons/rules/no-console-log.yml'], { cwd: dir })
      // With core.autocrlf=true (GitHub's Windows runners) git checks the file out with CRLF.
      assert.equal(readFileSync(RULE, 'utf8').replaceAll('\r\n', '\n'), v1, 'the checkout happened')
    })
    assert.equal(r.post.decision, 'block')
    assert.equal(readFileSync(RULE, 'utf8'), v2)
    assert.equal(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }), '', 'the old rule is unstaged too')

    // a deleted rule, and a rewritten baseline
    r = bash('rm .lessons/rules/no-console-log.yml && echo {} > .lessons/baseline.json', () => { rmSync(RULE); writeFileSync(BASE, '{}\n') })
    assert.match(r.post.reason, /\.lessons\/baseline\.json, \.lessons\/rules\/no-console-log\.yml/)
    assert.equal(readFileSync(RULE, 'utf8'), v2)
    assert.equal(readFileSync(BASE, 'utf8'), base)

    // A lesson-lint command chained after the edit does not make it trusted.
    r = bash('echo {} > .lessons/baseline.json; npx lesson-lint baseline --prune', () => { writeFileSync(BASE, '{}'); cli(dir, ['baseline', '--prune']) })
    assert.equal(r.post.decision, 'block')
    assert.equal(readFileSync(BASE, 'utf8'), base)

    // What a lesson-lint command writes on its own stays.
    writeFileSync(join(dir, '.lessons/drafts/no-debugger.yml'), DEBUGGER_DRAFT)
    r = bash('npx lesson-lint add .lessons/drafts/no-debugger.yml', () => assert.equal(cli(dir, ['add', '.lessons/drafts/no-debugger.yml']).code, 0))
    assert.deepEqual([r.pre, r.post], ['', ''])
    assert.ok(existsSync(join(dir, '.lessons/rules/no-debugger.yml')))

    // The agent freezing its own new violation, or replacing a rule, needs the user's approval.
    writeFileSync(join(dir, 'src/log.ts'), "console.log('old')\nconsole.log('mine')\n")
    for (const command of [
      'npx lesson-lint add .lessons/drafts/no-console-log.yml --update --baseline',
      `node "${BIN}" add .lessons/drafts/x.yml --up"date"`,
      'cd src && npx lesson-lint add ../.lessons/drafts/x.yml --baseline',
    ]) assert.equal(bash(command).pre.hookSpecificOutput.permissionDecision, 'ask', command)
    for (const command of ['npx lesson-lint add .lessons/drafts/x.yml', 'npx lesson-lint scan --changed', 'git add -A']) assert.equal(bash(command).pre, '', command)

    // At stop: a guarded file changed without any hook seeing it (by another tool, or before this session).
    writeFileSync(join(dir, 'src/log.ts'), "console.log('old')\n")
    writeFileSync(RULE, v2.replace(/console/g, 'nothing'))
    const stop = JSON.parse(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's' }).out)
    assert.match(stop.reason, /\.lessons\/rules\/no-console-log\.yml changed outside lesson-lint commands/)
    assert.equal(cli(dir, ['hook', 'stop'], { cwd: dir, stop_hook_active: true }).out, '', 'never blocks twice in a row')
    // Restoring it from HEAD is trusted, and the next stop is clean.
    r = bash('git checkout -- .lessons/rules/no-console-log.yml', () => execFileSync('git', ['checkout', '--', '.lessons/rules/no-console-log.yml'], { cwd: dir }))
    assert.equal(r.post, '')
    assert.equal(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's' }).out, '')

    assert.equal(cli(dir, ['stats', '--json']).json().restored, 5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-12: init gives hooks from an older lesson-lint the Bash matcher', () => {
  const dir = project({ 'a.ts': 'x\n' })
  try {
    mkdirSync(join(dir, '.claude'), { recursive: true })
    const old = { hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: `node "${BIN}" hook pre-tool-use` }] }] } }
    writeFileSync(join(dir, '.claude/settings.json'), JSON.stringify(old))
    cli(dir, ['init'])
    const s = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8'))
    assert.equal(s.hooks.PreToolUse.length, 1)
    assert.equal(s.hooks.PreToolUse[0].matcher, 'Edit|Write|MultiEdit|Bash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-02: add --source changes the instruction file only after the rule is saved, and never on a guess', () => {
  const AGENTS = '# Rules\r\n\r\n- Never use Date.now\r\n- Never use debugger\r\n'
  const dir = project({ 'src/a.ts': 'x()\n', 'AGENTS.md': AGENTS })
  const draft = join(dir, '.lessons/drafts/no-debugger.yml')
  const write = lesson => { mkdirSync(dirname(draft), { recursive: true }); writeFileSync(draft, `${DEBUGGER_DRAFT}metadata:\n  lesson: ${lesson}\n`) }
  try {
    // Two bullets hold the lesson's words: nothing is saved, the candidates are shown.
    writeFileSync(join(dir, 'AGENTS.md'), AGENTS + '- No debugger in tests either\r\n')
    write('No debugger')
    let r = cli(dir, ['add', '.lessons/drafts/no-debugger.yml', '--source', 'AGENTS.md', '--json'])
    assert.notEqual(r.code, 0)
    assert.match(r.out + r.err, /AGENTS\.md:4: Never use debugger.*AGENTS\.md:5: No debugger in tests either/s)
    assert.ok(!existsSync(join(dir, '.lessons/rules/no-debugger.yml')))
    assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), AGENTS + '- No debugger in tests either\r\n')

    // The rule's test file cannot be written: the guidance stays where it was.
    writeFileSync(join(dir, 'AGENTS.md'), AGENTS)
    write('Never use debugger')
    mkdirSync(join(dir, '.lessons/rule-tests/no-debugger-test.yml'), { recursive: true })
    r = cli(dir, ['add', '.lessons/drafts/no-debugger.yml', '--source', 'AGENTS.md'])
    assert.notEqual(r.code, 0)
    assert.match(r.out + r.err, /AGENTS\.md:4 is unchanged/)
    assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), AGENTS)

    // Saved: only the bullet that says the lesson goes, the one above it and the CRLF stay.
    rmSync(join(dir, '.lessons/rule-tests/no-debugger-test.yml'), { recursive: true })
    r = cli(dir, ['add', '.lessons/drafts/no-debugger.yml', '--source', 'AGENTS.md'])
    assert.equal(r.code, 0, r.out + r.err)
    const md = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    assert.ok(md.startsWith('# Rules\r\n\r\n- Never use Date.now\r\n\r\n## Lint-enforced lessons\r\n'), md)
    assert.ok(!md.includes('Never use debugger'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-03: try and add reject drafts without both kinds of example, and tell a rule that checks no file', () => {
  const AGENTS = '- Never use debugger\n'
  const dir = project({ 'app.ts': 'x()\n', 'legacy/old.ts': 'debugger\n', 'AGENTS.md': AGENTS })
  const draft = join(dir, '.lessons/drafts/no-debugger.yml')
  const write = (extra, tests = 'tests:\n  invalid: [debugger]\n  valid: [x()]\n') => {
    mkdirSync(dirname(draft), { recursive: true })
    writeFileSync(draft, `id: no-debugger\nlanguage: TypeScript\nmessage: Remove debugger.\nrule:\n  kind: debugger_statement\n${extra}metadata:\n  lesson: Never use debugger\n${tests}`)
  }
  const tryIt = () => cli(dir, ['try', '.lessons/drafts/no-debugger.yml'])
  const add = (...args) => cli(dir, ['add', '.lessons/drafts/no-debugger.yml', ...args])
  try {
    // Each missing kind of example on its own: try exits 1, add refuses.
    for (const [tests, note] of [['tests:\n  invalid: [debugger]\n', /valid example/], ['tests:\n  valid: [x()]\n', /invalid example/]]) {
      write('ignores: ["legacy/**"]\n', tests)
      const r = tryIt()
      assert.equal(r.code, 1)
      assert.equal(r.json().verdict, 'fix-rule')
      assert.deepEqual(r.json().tests.failures.map(f => f.kind), ['missing'])
      assert.match(r.json().tests.failures[0].note, note)
      assert.equal(add().code, 1)
      assert.ok(!existsSync(join(dir, '.lessons/rules/no-debugger.yml')))
    }

    // `files` that match nothing, and a language the project does not have: no-files, with 0 eligible files.
    for (const extra of ['files: ["wrong-dir/**"]\n', 'files: ["wrong-dir/**"]\nignores: ["legacy/**"]\n']) {
      write(extra)
      const r = tryIt().json()
      assert.deepEqual([r.verdict, r.project.eligible, r.project.matches], ['no-files', 0, 0])
      assert.ok(r.warnings.some(w => /No file in the project is in the rule's scope.*wrong-dir/.test(w)), r.warnings.join('\n'))
    }
    write('', 'tests:\n  invalid: ["a { color: red }"]\n  valid: ["a { color: blue }"]\n')
    writeFileSync(draft, readFileSync(draft, 'utf8').replace('language: TypeScript', 'language: Css').replace('kind: debugger_statement', 'regex: red'))
    assert.deepEqual([tryIt().json().verdict, tryIt().json().project.eligible], ['no-files', 0])

    // It cannot replace the text rule; the instruction file stays as it was.
    write('files: ["wrong-dir/**"]\n')
    const r = add('--source', 'AGENTS.md')
    assert.equal(r.code, 1)
    assert.match(r.json().reason, /checks no file in the project/)
    assert.equal(readFileSync(join(dir, 'AGENTS.md'), 'utf8'), AGENTS)

    // Zero violations in eligible files is not zero files: app.ts is checked, legacy/ is ignored.
    write('ignores: ["legacy/**"]\n')
    const ok = tryIt().json()
    assert.deepEqual([ok.verdict, ok.project.eligible, ok.project.matches], ['ready', 1, 0])
    assert.equal(add('--source', 'AGENTS.md').code, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-04: a saved rule that cannot run fails scan, is reported once at stop, and keeps its baseline', () => {
  const dir = project({ 'src/a.ts': "console.log('old')\nx()\n" })
  const RULE = join(dir, '.lessons/rules/no-console-log.yml')
  try {
    assert.equal(cli(dir, ['init']).code, 0)
    mkdirSync(join(dir, '.lessons/drafts'), { recursive: true })
    writeFileSync(join(dir, '.lessons/drafts/no-console-log.yml'), CONSOLE_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline']).code, 0)
    writeFileSync(join(dir, '.lessons/drafts/no-debugger.yml'), DEBUGGER_DRAFT)
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-debugger.yml']).code, 0)
    // The user breaks the rule and commits it.
    writeFileSync(RULE, readFileSync(RULE, 'utf8').replace(/pattern: .*/, 'kind: nonexistent_kind'))
    commit(dir)
    const base = readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')

    // No other violation: scan still fails, and names the rule.
    let r = cli(dir, ['scan'])
    assert.equal(r.code, 1)
    assert.match(r.out, /rule no-console-log is broken and skipped: TypeScript: `rule` is not configured correctly/)
    // With a healthy rule's finding: both are reported, in text and JSON.
    writeFileSync(join(dir, 'src/b.ts'), 'debugger\n')
    r = cli(dir, ['scan'])
    assert.equal(r.code, 1)
    assert.match(r.out, /no-console-log is broken[\s\S]*src\/b\.ts:1:1 error \[no-debugger\]/)
    r = cli(dir, ['scan', '--json'])
    assert.equal(r.code, 1)
    assert.deepEqual(r.json().broken.map(b => b.id), ['no-console-log'])
    assert.deepEqual(r.json().violations.map(v => v.rule), ['no-debugger'])

    // Stop blocks for the healthy rule's violation and mentions the broken rule.
    const stop = () => cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 's4' }).out
    const first = JSON.parse(stop())
    assert.equal(first.decision, 'block')
    assert.match(first.reason, /no-debugger[\s\S]*1 rule\(s\) cannot run[\s\S]*no-console-log \(\.lessons\/rules\/no-console-log\.yml: /)
    // Fixed, and the old console.log removed too: no block, no second report, and the broken rule's baseline stays.
    writeFileSync(join(dir, 'src/b.ts'), 'x()\n')
    writeFileSync(join(dir, 'src/a.ts'), 'x()\n')
    assert.equal(stop(), '')
    assert.equal(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8'), base)
    // A new session hears about it once, as a message to the user rather than a block.
    const other = JSON.parse(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 'other' }).out)
    assert.equal(other.decision, undefined)
    assert.match(other.systemMessage, /no-console-log/)
    assert.equal(cli(dir, ['hook', 'stop'], { cwd: dir, session_id: 'other' }).out, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-09: add --baseline freezes only matches that were each reviewed, and none marked false positive', () => {
  const app = Array.from({ length: 17 }, (_, i) => `console.log(${i})`).join('\n') + '\n'
  const dir = project({ 'src/app.ts': app, 'src/service.ts': "logger.log('ok')\n" })
  const draft = join(dir, '.lessons/drafts/no-console-log.yml')
  const write = (pattern, valid, review) => {
    mkdirSync(dirname(draft), { recursive: true })
    writeFileSync(draft, `id: no-console-log\nlanguage: TypeScript\nmessage: Use the logger.\nrule:\n  pattern: ${pattern}\ntests:\n  invalid: [console.log(1)]\n  valid: [${valid}]\n${review}`)
  }
  const add = () => cli(dir, ['add', '.lessons/drafts/no-console-log.yml', '--baseline'])
  try {
    // Too wide: $X.log also takes the logger. try lists every match, past the first 15.
    write('$X.log($$$)', 'logger.info(1)', '')
    let t = cli(dir, ['try', '.lessons/drafts/no-console-log.yml']).json()
    assert.deepEqual([t.verdict, t.project.matches, t.project.shown.length, t.project.unreviewed], ['review-matches', 18, 18, 18])
    assert.ok(t.project.shown.some(m => m.file === 'src/service.ts' && m.review === null))
    let r = add()
    assert.equal(r.code, 1)
    assert.match(r.json().reason, /18 of 18 match\(es\) are not reviewed/)

    // Each one marked: the logger call is a false positive, so nothing is frozen.
    write('$X.log($$$)', 'logger.info(1)', 'review:\n  src/app.ts: violation\n  src/service.ts:1: false positive, our logger has a log method\n')
    t = cli(dir, ['try', '.lessons/drafts/no-console-log.yml']).json()
    assert.deepEqual([t.project.unreviewed, t.project.falsePositives], [0, 1])
    r = add()
    assert.equal(r.code, 1)
    assert.match(r.json().reason, /1 match\(es\) are marked as false positives \(src\/service\.ts:1\)/)
    assert.ok(!existsSync(join(dir, '.lessons/rules/no-console-log.yml')))

    // Narrowed, with the false positive as a valid test: only the real violations are frozen.
    write('console.log($$$)', "logger.info(1), \"logger.log('ok')\"", 'review:\n  src/app.ts: violation\n')
    r = add()
    assert.equal(r.code, 0, r.out)
    assert.equal(r.json().frozen, 17)
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8'))['no-console-log']), ['src/app.ts'])
    assert.doesNotMatch(readFileSync(join(dir, '.lessons/rules/no-console-log.yml'), 'utf8'), /review/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-11: add --source removes the prose only when the message stands on its own, and lists a one-folder rule in that folder', () => {
  const ROOT = '# Rules\n\n- Never use innerHTML in components\n- Keep functions small\n'
  const dir = project({ 'components/Card.ts': 'render()\n', 'components/CLAUDE.md': '# Components\n', 'CLAUDE.md': ROOT })
  const draft = join(dir, '.lessons/drafts/no-inner-html.yml')
  const write = (message, metadata = '') => {
    mkdirSync(dirname(draft), { recursive: true })
    writeFileSync(draft, `id: no-inner-html\nlanguage: TypeScript\nmessage: ${message}\nfiles: ["components/**"]\nrule:\n  pattern: $A.innerHTML = $B\nmetadata:\n  lesson: Never use innerHTML in components\n${metadata}tests:\n  invalid: [el.innerHTML = x]\n  valid: [el.textContent = x]\n`)
  }
  try {
    // A bare message: try warns, add saves the rule but keeps the bullet and lists the rule next to it.
    write('Forbidden')
    assert.ok(cli(dir, ['try', '.lessons/drafts/no-inner-html.yml']).json().warnings.some(w => /does not stand on its own.*what is wrong.*what to write instead/.test(w)))
    let r = cli(dir, ['add', '.lessons/drafts/no-inner-html.yml', '--source', 'CLAUDE.md'])
    assert.equal(r.code, 0, r.out + r.err)
    assert.equal(r.json().source.kept, true)
    assert.match(r.json().source.why, /what to write instead/)
    assert.match(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), /- Never use innerHTML in components\n/)
    assert.match(readFileSync(join(dir, 'components/CLAUDE.md'), 'utf8'), /`no-inner-html`: Forbidden/)

    // A message with metadata.replacement stands on its own: the bullet goes, the diagnostic carries the replacement,
    // and the rule is listed in components/CLAUDE.md, not the root doc.
    write('Setting innerHTML runs untrusted markup', '  replacement: set textContent, or render with the template\n  reference: docs/security.md#xss\n')
    r = cli(dir, ['add', '.lessons/drafts/no-inner-html.yml', '--source', 'CLAUDE.md', '--update'])
    assert.equal(r.code, 0, r.out + r.err)
    assert.equal(r.json().source.listedIn, 'components/CLAUDE.md')
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), '# Rules\n\n- Keep functions small\n')
    const local = readFileSync(join(dir, 'components/CLAUDE.md'), 'utf8')
    assert.equal(local.match(/`no-inner-html`/g).length, 1)
    assert.match(local, /Setting innerHTML runs untrusted markup Instead: set textContent, or render with the template\. See docs\/security\.md#xss\./)

    writeFileSync(join(dir, 'components/Card.ts'), 'el.innerHTML = html\n')
    const scan = cli(dir, ['scan'])
    assert.match(scan.out, /\[no-inner-html\] Setting innerHTML runs untrusted markup Instead: set textContent.*See docs\/security\.md#xss\./)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-15: add records the date, and audit reads the baseline history without changing anything', () => {
  const dir = project({ 'src/a.ts': 'debugger\ndebugger\n' })
  const draft = join(dir, '.lessons/drafts/no-debugger.yml')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, 'id: no-debugger\nlanguage: TypeScript\nmessage: Remove debugger statements.\nrule:\n  kind: debugger_statement\nmetadata:\n  lesson: Never leave debugger\ntests:\n  invalid: [debugger]\n  valid: [x()]\nreview:\n  src/a.ts: violation\n')
  try {
    assert.ok(cli(dir, ['try', '.lessons/drafts/no-debugger.yml']).json().warnings.some(w => /No metadata\.reason/.test(w)))
    assert.equal(cli(dir, ['add', '.lessons/drafts/no-debugger.yml', '--baseline']).code, 0)
    const saved = readFileSync(join(dir, '.lessons/rules/no-debugger.yml'), 'utf8')
    assert.match(saved, new RegExp(`added: "?${new Date().toISOString().slice(0, 10)}`))
    // Committed 200 days ago, untouched since: the frozen matches are stuck.
    const old = new Date(Date.now() - 200 * 864e5).toISOString()
    const env = { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old }
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'rule'], { cwd: dir, env })
    const before = readFileSync(join(dir, '.lessons/rules/no-debugger.yml'), 'utf8')
    const a = cli(dir, ['audit', '--json']).json()
    const r = a.rules.find(x => x.id === 'no-debugger')
    assert.deepEqual([r.frozen, r.frozenThen], [2, 2])
    assert.deepEqual(r.findings.map(f => f.split(':')[0]), ['stuck', 'no reason'])
    assert.equal(a.logSince, null)
    const text = cli(dir, ['audit', '--days', '30'])
    assert.match(text.out, /no hook log/)
    assert.match(text.out, /1 of 1 rule\(s\) worth a look over 30 days/)
    assert.equal(readFileSync(join(dir, '.lessons/rules/no-debugger.yml'), 'utf8'), before)
    assert.equal(cli(dir, ['audit', '--days', 'x']).code, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-13: a correction repeated in a later session, in other words or another language, is quoted with the first one', () => {
  const dir = project({ 'src/a.ts': 'x()\n', '.lessons/rules/.keep': '' })
  const ask = (session, prompt) => {
    const r = cli(dir, ['hook', 'user-prompt-submit'], { session_id: session, prompt, cwd: dir })
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : ''
  }
  try {
    assert.doesNotMatch(ask('s1', "don't use console.log here, use the logger"), /earlier session/)
    // Same session: not a repeat across sessions.
    assert.doesNotMatch(ask('s1', 'no console.log, I said'), /earlier session/)
    // An unrelated prompt that shares the identifier is not a correction: no hint at all.
    assert.equal(ask('s2', 'fix the console.log output in cart.ts'), '')
    // Another session, another wording and language: quoted with the first one.
    const hint = ask('s2', 'У нас console.log запрещён')
    assert.match(hint, /earlier session too \(\d{4}-\d\d-\d\d\): "no console\.log, I said"; now: "У нас console\.log запрещён"/)
    assert.match(hint, /No saved rule mentions `console\.log`/)
    // A different correction in a third session does not match.
    assert.doesNotMatch(ask('s3', 'stop using axios, go through apiClient'), /earlier session/)
    assert.match(ask('s4', 'Never import axios directly'), /earlier session too.*stop using axios/)
    // Once a rule mentions it, the repeat is covered.
    writeFileSync(join(dir, '.lessons/rules/no-console-log.yml'), 'id: no-console-log\nlanguage: TypeScript\nmessage: Use the logger.\nrule:\n  pattern: console.log($$$)\n')
    const covered = ask('s5', 'Stop leaving console.log calls')
    assert.match(covered, /lesson-to-rule/)
    assert.doesNotMatch(covered, /earlier session/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-28: hook.log names the agent, and a repeat across sessions is told by agent and session id', () => {
  const dir = project({ 'src/a.ts': 'x()\n', '.lessons/rules/.keep': '' })
  const ask = (session, prompt, agent = 'claude') => {
    const r = cli(dir, ['hook', 'user-prompt-submit', ...(agent === 'claude' ? [] : ['--agent', agent])], { session_id: session, prompt, cwd: dir })
    return r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : ''
  }
  const logFile = join(dir, '.lessons', 'hook.log')
  try {
    assert.doesNotMatch(ask('s1', "don't use console.log here"), /earlier session/)
    // The same agent and session id: not a repeat.
    assert.doesNotMatch(ask('s1', 'no console.log, I said'), /earlier session/)
    // Another agent with the same session id is another session.
    assert.match(ask('s1', 'Never call console.log', 'codex'), /earlier session too.*no console\.log, I said/)
    const log = readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.deepEqual(log.map(e => e.agent), ['claude', 'claude', 'codex'])

    // An entry from before the log named the agent may be this very session: never quoted for the same id.
    const legacy = JSON.stringify({ hook: 'user-prompt-submit', session: 's2', correction: true, text: 'stop using axios', keys: ['axios'] }) + '\n'
    writeFileSync(logFile, legacy)
    assert.match(ask('s3', 'Never import axios directly'), /earlier session too.*stop using axios/)
    writeFileSync(logFile, legacy)
    assert.doesNotMatch(ask('s2', 'Never import axios directly'), /earlier session/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-14: examples reads a fix commit; its examples make a draft that passes try', () => {
  const dir = project({ 'src/api.ts': "import axios from 'axios'\nexport const get = (u: string) => axios.get(u)\n" })
  try {
    writeFileSync(join(dir, 'src/api.ts'), "import { apiClient } from './client'\nexport const get = (u: string) => apiClient.get(u)\n")
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'Fix: go through apiClient, not axios'], { cwd: dir })
    const e = cli(dir, ['examples', 'HEAD', '--json']).json()
    assert.match(e.reference, /^commit [0-9a-f]{12}: Fix: go through apiClient, not axios$/)
    const [f] = e.files
    assert.equal(f.file, 'src/api.ts')
    assert.deepEqual(f.invalid, ["import axios from 'axios'\nexport const get = (u: string) => axios.get(u)"])
    // A draft built from the examples alone passes try (both kinds of example, and no match left in the project).
    const draft = join(dir, '.lessons/drafts/no-axios.yml')
    mkdirSync(dirname(draft), { recursive: true })
    writeFileSync(draft, `id: no-axios\nlanguage: TypeScript\nmessage: Use apiClient instead of axios.\nrule:\n  kind: import_statement\n  has:\n    field: source\n    regex: "^['\\"]axios['\\"]$"\nmetadata:\n  lesson: Go through apiClient, not axios\n  reason: Requests need the auth headers apiClient sets\n  reference: "${e.reference}"\ntests:\n  invalid: ${JSON.stringify(f.invalid)}\n  valid: ${JSON.stringify(f.valid)}\n`)
    const t = cli(dir, ['try', '.lessons/drafts/no-axios.yml']).json()
    assert.equal(t.verdict, 'ready', JSON.stringify(t))
    assert.match(cli(dir, ['examples', 'HEAD']).out, /invalid:\n    import axios from 'axios'/)
    assert.equal(cli(dir, ['examples', 'nope']).code, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const NO_PG = `id: no-pg-in-http
language: TypeScript
severity: error
message: Use the repository instead of importing pg in an HTTP handler.
rule:
  kind: import_statement
  has:
    field: source
    regex: "^['\\"]pg['\\"]$"
files: ['src/http/**']
`
const PG = "import { Pool } from 'pg'\n"

/** A project whose `main` has NO_PG and no violation, on a branch that breaks the rule unless `clean`. */
function pullRequest({ clean, base = {} } = {}) {
  const dir = project({ '.lessons/rules/no-pg-in-http.yml': NO_PG, '.lessons/baseline.json': '{}\n', 'src/http/ok.ts': 'export const ok = 1\n', ...base })
  execFileSync('git', ['branch', '-M', 'main'], { cwd: dir })
  execFileSync('git', ['checkout', '-qb', 'pr'], { cwd: dir })
  if (!clean) writeFileSync(join(dir, 'src/http/users.ts'), PG)
  return dir
}
const PG_RULE = '.lessons/rules/no-pg-in-http.yml'
const frozen = file => JSON.stringify({ 'no-pg-in-http': { [file]: [fingerprint(PG.trim())] } })

test('LL-24: scan --against reports a rule weakened in the same change, where a plain scan passes', () => {
  const edit = (from, to) => dir => writeFileSync(join(dir, PG_RULE), NO_PG.replace(from, to))
  const cases = [
    ['warning', edit('severity: error', 'severity: warning'), ['severity']],
    ['off', edit('severity: error', "severity: 'off'"), ['severity']],
    ['deleted', dir => rmSync(join(dir, PG_RULE)), ['missing']],
    ['directory renamed', dir => renameSync(join(dir, 'src/http'), join(dir, 'src/web')), ['no-files']],
    ['frozen', dir => writeFileSync(join(dir, '.lessons/baseline.json'), frozen('src/http/users.ts')), ['baseline']],
    ['scope narrowed', edit("'src/http/**'", "'src/http/ok.ts'"), ['changed']],
  ]
  for (const [name, change, kinds] of cases) {
    const dir = pullRequest()
    try {
      assert.equal(cli(dir, ['scan']).code, 1, `${name}: the violation is reported before the change`)
      change(dir)
      assert.equal(cli(dir, ['scan']).code, 0, `${name}: a plain scan passes`)
      const r = cli(dir, ['scan', '--against', 'main', '--json'])
      assert.equal(r.code, 1, name)
      const { against } = r.json()
      assert.deepEqual(against.weakened.map(w => [w.rule, w.kind]), kinds.map(k => ['no-pg-in-http', k]), name)
      assert.equal(against.rules, 1)
      assert.match(cli(dir, ['scan', '--against', 'main']).out, /WEAKENED no-pg-in-http .*\n1 weakened compared with main/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('LL-24: scan --against reports a broken rule, also when the file is not YAML any more', () => {
  const dir = pullRequest({ clean: true })
  try {
    for (const text of [NO_PG.replace('kind: import_statement', 'kind: no_such_kind'), 'id: [\n']) {
      writeFileSync(join(dir, PG_RULE), text)
      const r = cli(dir, ['scan', '--against', 'main', '--json'])
      assert.equal(r.code, 1)
      assert.deepEqual(r.json().against.weakened.map(w => w.kind), ['broken'])
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-24: scan --against passes an unchanged project, a new rule with frozen matches and a smaller baseline', () => {
  const dir = pullRequest({ clean: true, base: { 'src/http/old.ts': PG, '.lessons/baseline.json': frozen('src/http/old.ts') } })
  try {
    const same = cli(dir, ['scan', '--against', 'main', '--json'])
    assert.equal(same.code, 0, same.err)
    assert.deepEqual(same.json().against.weakened, [])
    assert.equal('against' in cli(dir, ['scan', '--json']).json(), false)

    // Comments and formatting are not a change of the rule. The old violation is fixed, a new rule freezes its own.
    writeFileSync(join(dir, PG_RULE), '# why: see the ADR\n' + NO_PG.replace("['src/http/**']", '\n  - src/http/**'))
    writeFileSync(join(dir, 'src/http/old.ts'), 'debugger\n')
    writeFileSync(join(dir, '.lessons/rules/no-debugger.yml'), 'id: no-debugger\nlanguage: TypeScript\nmessage: Remove debugger.\nrule:\n  kind: debugger_statement\n')
    writeFileSync(join(dir, '.lessons/baseline.json'), JSON.stringify({ 'no-debugger': { 'src/http/old.ts': [fingerprint('debugger')] } }))
    const r = cli(dir, ['scan', '--against', 'main', '--json'])
    assert.equal(r.code, 0, r.out + r.err)
    assert.deepEqual(r.json().against.weakened, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-24: scan --against works in a project below the repository root', () => {
  const dir = project({ [`app/${PG_RULE}`]: NO_PG, 'app/src/http/ok.ts': 'export const ok = 1\n' })
  try {
    const app = join(dir, 'app')
    assert.equal(cli(app, ['scan', '--against', 'HEAD', '--json']).json().against.rules, 1)
    rmSync(join(app, PG_RULE))
    assert.deepEqual(cli(app, ['scan', '--against', 'HEAD', '--json']).json().against.weakened.map(w => w.kind), ['missing'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LL-24: a ref that cannot be read is an error, and the printed fetch makes a shallow clone work', () => {
  const origin = pullRequest({ clean: true })
  const clone = mkdtempSync(join(tmpdir(), 'lesson-lint-'))
  try {
    execFileSync('git', ['clone', '-q', '--depth=1', '--branch', 'pr', pathToFileURL(origin).href, clone])
    const r = cli(clone, ['scan', '--against', 'origin/main'])
    assert.equal(r.code, 2)
    const hint = /git (fetch --depth=1 origin \S+)/.exec(r.err)
    assert.ok(hint, r.err)
    execFileSync('git', hint[1].split(' '), { cwd: clone, stdio: 'ignore' })
    const ok = cli(clone, ['scan', '--against', 'origin/main'])
    assert.equal(ok.code, 0, ok.out + ok.err)
    assert.match(ok.out, /0 weakened compared with origin\/main \([0-9a-f]{12}, 1 error-level rules\)/)
    // An unset CI variable.
    assert.equal(cli(clone, ['scan', '--against', '']).code, 2)
  } finally {
    rmSync(origin, { recursive: true, force: true })
    rmSync(clone, { recursive: true, force: true })
  }
})

test('add removes the draft when the project and the draft are spelled through different links', () => {
  // macOS: the temp folder /var/... is a link to /private/var/..., and the shell and the process disagree on it.
  const dir = project({ 'src/ok.ts': "import Button from '@acme/ui/components/Button'\n" })
  const link = `${dir}-link`
  try {
    symlinkSync(dir, link, 'junction')
    assert.equal(cli(dir, ['init', '--plugin']).code, 0)
    const draft = '.lessons/drafts/no-ui-barrel.yml'
    for (const [root, path] of [[link, join(dir, draft)], [dir, join(link, draft)]]) {
      writeFileSync(join(dir, draft), DRAFT)
      const r = cli(dir, ['add', path, '--update', '--root', root])
      assert.equal(r.code, 0, r.out + r.err)
      assert.ok(!existsSync(join(dir, draft)), `${path} is left`)
    }
    // A draft kept anywhere else is the user's file.
    for (const other of ['no-ui-barrel.yml', '.lessons/drafts-old/no-ui-barrel.yml']) {
      mkdirSync(dirname(join(dir, other)), { recursive: true })
      writeFileSync(join(dir, other), DRAFT)
      assert.equal(cli(dir, ['add', other, '--update']).code, 0)
      assert.ok(existsSync(join(dir, other)), `${other} is gone`)
    }
  } finally {
    rmSync(link, { force: true, recursive: true })
    rmSync(dir, { recursive: true, force: true })
  }
})
