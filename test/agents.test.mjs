import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findRoot, patchFiles } from '../src/agents.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', 'bin', 'lesson-lint.mjs')

// Payloads recorded from Antigravity CLI 1.5.32 and codex-cli 0.178.0, with paths and ids replaced.
const recorded = agent => JSON.parse(readFileSync(join(HERE, 'fixtures', 'agents', `${agent}.json`), 'utf8'))

const RULE = `id: no-console-log
language: TypeScript
message: Do not call console.log; use info() from src/log.ts.
rule:
  pattern: console.log($$$)
`
const BAD = 'export function show(x: number) {\n  console.log(x)\n}\n'
const GOOD = 'export const ok = 1\n'

function project(agent) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lesson-lint-')))
  const files = { '.lessons/rules/no-console-log.yml': RULE, '.lessons/baseline.json': '{}\n', '.lessons/.gitignore': 'drafts/\nhook.log\n', '.agents/keep': '', 'src/a.ts': GOOD }
  for (const [f, text] of Object.entries(files)) write(dir, f, text)
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  const payloads = recorded(agent)
  /** Run a hook the way the agent does; `change` edits the recorded payload. */
  const hook = (event, name, change = p => p) => {
    const root = JSON.stringify(dir.replaceAll('\\', '/')).slice(1, -1)
    const p = change(JSON.parse(JSON.stringify(payloads[name]).replaceAll('<ROOT>', root)))
    return run(dir, ['hook', event, '--agent', agent], JSON.stringify(p), agent === 'antigravity' ? join(dir, '.agents') : p.cwd)
  }
  return { dir, hook, read: f => readFileSync(join(dir, f), 'utf8') }
}

function write(dir, f, text) {
  mkdirSync(dirname(join(dir, f)), { recursive: true })
  writeFileSync(join(dir, f), text)
}

// CLAUDE_PROJECT_DIR points elsewhere: an agent started from Claude Code inherits it.
function run(dir, args, input, cwd = dir) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: tmpdir() } })
  return { code: r.status, out: r.stdout, err: r.stderr, json: r.stdout.startsWith('{') ? JSON.parse(r.stdout) : null }
}

const rename = (p, file) => ({ ...p, toolCall: { ...p.toolCall, args: { ...p.toolCall.args, Path: file } } })

test('LL-18 antigravity: edits are linted, guarded files refused, approvals forced', () => {
  const { dir, hook, read } = project('antigravity')
  try {
    assert.deepEqual(hook('pre-tool-use', 'pre-edit').json, { decision: 'allow' })
    assert.deepEqual(hook('post-tool-use', 'post-edit').json, {})
    write(dir, 'src/a.ts', BAD)
    const post = hook('post-tool-use', 'post-edit')
    assert.equal(post.code, 0, post.err)
    assert.match(post.json.overwriteResult, /^Made 1 replacement in [^]*\n\nlesson-lint: 1 new violation[^]*src\/a\.ts:2 \[no-console-log\]/, 'the tool\'s own result stays')
    assert.deepEqual(hook('post-tool-use', 'post-edit', p => ({ ...p, error: 'Target not found' })).json, {}, 'a failed edit changed nothing')
    // `cwd` can be empty; the workspace path is the fallback.
    assert.ok(hook('post-tool-use', 'post-edit', p => ({ ...p, cwd: '' })).json.overwriteResult)

    const denied = hook('pre-tool-use', 'pre-edit', p => rename(p, join(dir, '.lessons/rules/no-console-log.yml')))
    assert.equal(denied.json.decision, 'deny')
    assert.match(denied.json.reason, /managed by lesson-lint/)
    assert.equal(hook('pre-tool-use', 'pre-edit', p => rename(p, '.lessons/drafts/x.yml')).json.decision, 'allow')
    // `ask` would give way to an "always allow" rule.
    assert.equal(hook('pre-tool-use', 'pre-add-update').json.decision, 'force_ask')

    assert.deepEqual(hook('pre-tool-use', 'pre-shell').json, { decision: 'allow' })
    write(dir, '.lessons/baseline.json', '{"tampered":true}\n')
    assert.match(hook('post-tool-use', 'post-shell').json.overwriteResult, /^Command exited with code 0[^]*restored \.lessons\/baseline\.json/)
    assert.equal(read('.lessons/baseline.json'), '{}\n')

    const log = read('.lessons/hook.log').trim().split('\n').map(l => JSON.parse(l))
    assert.ok(log.some(e => e.hook === 'post-tool-use' && e.file === 'src/a.ts' && e.flagged['no-console-log'] === 1 && e.session === 'id-1'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-18 antigravity: a correction is noticed once a turn, stop continues once, a broken rule is reported', () => {
  const { dir, hook } = project('antigravity')
  try {
    const hint = hook('user-prompt-submit', 'prompt').json
    assert.match(hint.injectSteps[0].systemMessage.systemMessage, /lesson-to-rule/)
    assert.equal(hint.terminationBehavior, '')
    assert.deepEqual(hook('user-prompt-submit', 'prompt-again').json, {})

    assert.deepEqual(hook('stop', 'stop').json, { decision: 'allow' })
    write(dir, 'src/gen.ts', BAD)
    const stop = hook('stop', 'stop').json
    assert.equal(stop.decision, 'continue')
    assert.match(stop.reason, /src\/gen\.ts:2 \[no-console-log\]/)
    assert.deepEqual(hook('stop', 'stop-again').json, { decision: 'allow' })
    assert.deepEqual(hook('stop', 'stop', p => ({ ...p, terminationReason: 'USER_CANCELED' })).json, { decision: 'allow' })

    rmSync(join(dir, 'src/gen.ts'))
    write(dir, '.lessons/rules/broken.yml', 'id: broken\nlanguage: TypeScript\nmessage: m\nrule:\n  nope: 1\n')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'broken'], { cwd: dir })
    const note = hook('stop', 'stop').json
    assert.equal(note.decision, 'continue')
    assert.match(note.reason, /1 rule\(s\) cannot run[^]*Tell the user/)
    assert.deepEqual(hook('stop', 'stop').json, { decision: 'allow' }, 'once per session')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-18 codex: every file of a patch is checked from a subdirectory, and approvals become a refusal', () => {
  const { dir, hook, read } = project('codex')
  try {
    assert.equal(hook('pre-tool-use', 'pre-edit').out, '')
    write(dir, 'src/b.ts', BAD)
    const post = hook('post-tool-use', 'post-edit')
    assert.equal(post.json?.decision, 'block', post.err)
    assert.match(post.json.reason, /src\/b\.ts:2 \[no-console-log\]/)
    const files = read('.lessons/hook.log').trim().split('\n').map(l => JSON.parse(l).file)
    assert.deepEqual(files, ['src/a.ts', 'src/b.ts'])
    // Paths in a patch are relative to the session's directory.
    const relative = hook('post-tool-use', 'post-edit', p => ({ ...p, tool_input: { command: '*** Begin Patch\n*** Add File: b.ts\n+x\n*** End Patch' } }))
    assert.equal(relative.json?.decision, 'block', relative.err)

    const denied = hook('pre-tool-use', 'pre-edit-guarded').json.hookSpecificOutput
    assert.equal(denied.permissionDecision, 'deny')
    assert.match(denied.permissionDecisionReason, /no-console-log\.yml is managed by lesson-lint/)
    const add = hook('pre-tool-use', 'pre-add-update').json.hookSpecificOutput
    assert.equal(add.permissionDecision, 'deny', 'Codex ignores `ask` and runs the command')
    assert.match(add.permissionDecisionReason, /in their own terminal: npx lesson-lint add .* --update$/)

    assert.equal(hook('pre-tool-use', 'pre-shell').out, '')
    write(dir, '.lessons/baseline.json', '{"tampered":true}\n')
    assert.match(hook('post-tool-use', 'post-shell').json.reason, /restored \.lessons\/baseline\.json/)

    assert.match(hook('user-prompt-submit', 'prompt').json.hookSpecificOutput.additionalContext, /lesson-to-rule/)
    const stop = hook('stop', 'stop').json
    assert.equal(stop.decision, 'block')
    assert.match(stop.reason, /src\/b\.ts:2/)
    assert.equal(hook('stop', 'stop-again').out, '')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-18: the stop hook trusts the baseline it lowers, wherever the agent runs it', () => {
  for (const [agent, quiet] of [['antigravity', '{"decision":"allow"}'], ['codex', '']]) {
    const { dir, hook, read } = project(agent)
    try {
      write(dir, 'src/a.ts', BAD)
      write(dir, '.lessons/baseline.json', JSON.stringify({ 'no-console-log': { 'src/a.ts': 1 } }) + '\n')
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'frozen'], { cwd: dir })
      write(dir, 'src/a.ts', GOOD)
      assert.equal(hook('stop', 'stop').out, quiet)
      assert.ok(!read('.lessons/baseline.json').includes('src/a.ts'))
      assert.equal(hook('stop', 'stop').out, quiet, 'its own write is not reported as tampering')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})

test('LL-18: an adapter that cannot read its input says so and does not block', () => {
  const { dir, hook } = project('antigravity')
  try {
    const bad = [
      hook('post-tool-use', 'post-edit', ({ toolCall, ...p }) => p),
      hook('post-tool-use', 'post-edit', p => ({ ...p, toolCall: { name: 'edit_file', args: { File: 'src/a.ts' } } })),
      run(dir, ['hook', 'stop', '--agent', 'antigravity'], 'not json'),
      run(dir, ['hook', 'post-tool-use', '--agent', 'codex'], JSON.stringify({ cwd: dir, tool_name: 'apply_patch', tool_input: { command: '?' } })),
      run(dir, ['hook', 'stop', '--agent', 'nope'], '{}'),
    ]
    for (const r of bad) {
      assert.equal(r.code, 1, r.out)
      assert.equal(r.out, '')
      assert.match(r.err, /^lesson-lint/)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-18: init --agent writes each agent\'s files, keeps other hooks and names a wrapper that runs twice', () => {
  const { dir, read } = project('codex')
  try {
    const guard = { PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'node ../guard.mjs' }] }] }
    const bridge = 'node ../scripts/hooks/lesson-lint-bridge.mjs stop'
    write(dir, '.agents/hooks.json', JSON.stringify({ guard, 'lesson-lint': { Stop: [{ type: 'command', command: bridge }] } }).replace('{', '{\r\n'))
    const first = run(dir, ['init', '--agent', 'antigravity,codex'])
    assert.equal(first.code, 0, first.err)
    assert.match(first.out, /runs twice; remove it: node \.\.\/scripts\/hooks\/lesson-lint-bridge\.mjs stop/)
    assert.match(first.out, /open \/hooks in Codex/)
    assert.ok(!existsSync(join(dir, '.claude')))
    assert.ok(existsSync(join(dir, '.agents/skills/lesson-to-rule/SKILL.md')))

    assert.match(read('.agents/hooks.json'), /\r\n/)
    const agy = JSON.parse(read('.agents/hooks.json'))
    assert.deepEqual(agy.guard, guard)
    const ours = agy['lesson-lint']
    assert.deepEqual(Object.keys(ours).sort(), ['PostToolUse', 'PreInvocation', 'PreToolUse', 'Stop'])
    assert.equal(ours.Stop.length, 2)
    assert.match(ours.Stop[1].command, / hook stop --agent antigravity$/)
    assert.match(ours.PreInvocation[0].command, / hook user-prompt-submit --agent antigravity$/)
    assert.equal(ours.PostToolUse[0].matcher, 'edit_file|write_file|run_command')
    const codex = JSON.parse(read('.codex/hooks.json'))
    assert.equal(codex.hooks.PreToolUse[0].matcher, 'apply_patch|Bash')
    assert.match(codex.hooks.Stop[0].hooks[0].command, / hook stop --agent codex$/)

    const before = read('.agents/hooks.json') + read('.codex/hooks.json')
    run(dir, ['init', '--agent', 'antigravity,codex'])
    assert.equal(read('.agents/hooks.json') + read('.codex/hooks.json'), before)
    const unknown = run(dir, ['init', '--agent', 'cursor'])
    assert.equal(unknown.code, 2)
    assert.match(unknown.err, /unknown agent cursor/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-18: hook commands are relative to the project when lesson-lint is installed in it', () => {
  const { dir, read } = project('codex')
  try {
    const app = join(dir, 'apps/web')
    const pkg = join(app, 'node_modules/lesson-lint')
    for (const d of ['bin', 'src', 'skills', 'package.json']) cpSync(join(HERE, '..', d), join(pkg, d), { recursive: true })
    for (const d of ['@ast-grep', 'yaml']) cpSync(join(HERE, '..', 'node_modules', d), join(app, 'node_modules', d), { recursive: true })
    const r = spawnSync(process.execPath, [join(pkg, 'bin/lesson-lint.mjs'), 'init', '--agent', 'claude,antigravity,codex'], { cwd: app, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const bin = 'node_modules/lesson-lint/bin/lesson-lint.mjs'
    assert.ok(read('apps/web/.claude/settings.json').includes(`node \\"$CLAUDE_PROJECT_DIR\\"/${bin} hook stop"`))
    assert.ok(read('apps/web/.agents/hooks.json').includes(`node ../${bin} hook stop --agent antigravity"`))
    assert.ok(read('apps/web/.codex/hooks.json').includes(`node \\"$(git rev-parse --show-toplevel)/apps/web/${bin}\\" hook stop --agent codex"`))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('patchFiles: adds, updates, deletes and moves', () => {
  const patch = '*** Begin Patch\r\n*** Update File: src/a.ts\r\n*** Move to: src/b.ts\r\n@@\r\n-x\r\n+*** Add File: not-a-header.ts\r\n*** Delete File: old.ts\r\n*** Add File: with space.ts\r\n+y\r\n*** End Patch'
  assert.deepEqual(patchFiles(patch), [
    { path: 'src/a.ts', gone: true }, { path: 'src/b.ts', gone: false }, { path: 'old.ts', gone: true }, { path: 'with space.ts', gone: false },
  ])
  assert.deepEqual(patchFiles(undefined), [])
})

test('findRoot: the nearest .lessons above, not past the git root', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lesson-lint-'))
  try {
    for (const d of ['.lessons', 'src/deep', 'other/.git', 'other/src']) mkdirSync(join(dir, d), { recursive: true })
    assert.equal(findRoot(['', join(dir, 'src/deep')]), dir)
    assert.equal(findRoot([join(dir, 'other/src')]), join(dir, 'other/src'))
    assert.equal(findRoot([join(dir, 'other/src'), join(dir, 'src')]), dir)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
