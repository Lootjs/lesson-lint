import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
    assert.deepEqual(JSON.parse(readFileSync(join(dir, '.lessons/baseline.json'), 'utf8')), { 'no-ui-barrel': { 'src/old.ts': 1 } })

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
