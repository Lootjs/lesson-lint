import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
    writeFileSync(join(dir, '.lessons/drafts/bad.yml'), 'id: bad\nlanguage: TypeScript\nmessage: m\nrule:\n  pattern: console.log($$$)\ntests:\n  invalid: [console.warn(1)]\n')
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
