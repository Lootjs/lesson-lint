import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { AGENTS, agentDef, findRoot, merge, patchFiles, runHook } from '../src/agents.mjs'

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
    assert.ok(log.some(e => e.hook === 'post-tool-use' && e.file === 'src/a.ts' && e.flagged['no-console-log'] === 1 && e.session === 'id-1' && e.agent === 'antigravity'))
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
    // A synthetic name: a real agent may join the registry later.
    const unknown = run(dir, ['init', '--agent', 'no-such-agent'])
    assert.equal(unknown.code, 2)
    assert.match(unknown.err, /unknown agent no-such-agent; --agent takes claude, antigravity, codex/)
    const hook = run(dir, ['hook', 'stop', '--agent', 'no-such-agent'], '{}')
    assert.equal(hook.code, 1)
    assert.match(hook.err, /unknown agent no-such-agent; one of claude, antigravity, codex/)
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

test('LL-26: init from a linked checkout (npm link) uses the checkout\'s absolute path for every agent', () => {
  const { dir, read } = project('codex')
  try {
    mkdirSync(join(dir, 'node_modules'))
    symlinkSync(join(HERE, '..'), join(dir, 'node_modules', 'lesson-lint'), 'junction')
    const r = spawnSync(process.execPath, [join(dir, 'node_modules/lesson-lint/bin/lesson-lint.mjs'), 'init', '--agent', 'claude,antigravity,codex'], { cwd: dir, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    // Node resolves the link, so the command names the checkout, not a node_modules path that only exists here.
    const bin = JSON.stringify(`"${realpathSync.native(BIN).replaceAll('\\', '/')}"`).slice(1, -1)
    assert.ok(read('.claude/settings.json').includes(`node ${bin} hook stop"`))
    assert.ok(read('.agents/hooks.json').includes(`node ${bin} hook stop --agent antigravity"`))
    assert.ok(read('.codex/hooks.json').includes(`node ${bin} hook stop --agent codex"`))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-26: init --plugin, --no-hooks, --force and a skill directory two agents share', () => {
  const { dir, read } = project('codex')
  try {
    // --plugin: the Claude Code plugin brings its own skill and hooks; the other agents still get theirs.
    const plugin = run(dir, ['init', '--plugin', '--agent', 'claude,antigravity,codex'])
    assert.equal(plugin.code, 0, plugin.err)
    assert.ok(!existsSync(join(dir, '.claude')))
    // Antigravity and Codex both read .agents/skills: one copy, written once.
    assert.equal(plugin.out.match(/wrote \.agents\/skills\/lesson-to-rule\/SKILL\.md/g)?.length, 1)
    assert.ok(existsSync(join(dir, '.agents/hooks.json')) && existsSync(join(dir, '.codex/hooks.json')))

    // An edited skill is kept and said so, --force replaces it.
    const skill = '.agents/skills/lesson-to-rule/SKILL.md'
    write(dir, skill, 'my own notes\n')
    const kept = run(dir, ['init', '--agent', 'antigravity,codex'])
    assert.match(kept.out, /kept your edited \.agents\/skills\/lesson-to-rule\/SKILL\.md \(use --force to replace it\)/)
    assert.equal(read(skill), 'my own notes\n')
    run(dir, ['init', '--force', '--agent', 'antigravity,codex'])
    assert.match(read(skill), /npx lesson-lint|lesson-lint\.mjs/)

    // --no-hooks: the skill, no hook file.
    const bare = run(dir, ['init', '--no-hooks'])
    assert.equal(bare.code, 0, bare.err)
    assert.ok(existsSync(join(dir, '.claude/skills/lesson-to-rule/SKILL.md')))
    assert.ok(!existsSync(join(dir, '.claude/settings.json')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('LL-27: one patch reads the rules and the baseline once, and the next patch sees them changed', async () => {
  const { dir } = project('codex')
  const fs = createRequire(import.meta.url)('node:fs')
  const original = fs.readFileSync
  let reads = []
  fs.readFileSync = function (p, ...rest) { reads.push(String(p).replaceAll('\\', '/')); return original.call(this, p, ...rest) }
  syncBuiltinESMExports()
  try {
    write(dir, 'src/b.ts', BAD)
    write(dir, 'notes.md', 'hi\n')
    const patch = files => ({ session_id: 's', cwd: dir, tool_name: 'apply_patch', tool_use_id: 't',
      tool_input: { command: `*** Begin Patch\n${files.map(f => `*** Update File: ${f}\n@@\n+x\n`).join('')}*** End Patch` } })
    const count = re => reads.filter(r => re.test(r)).length

    const two = await runHook('codex', 'post-tool-use', patch(['src/a.ts', 'src/b.ts']))
    assert.match(JSON.parse(two.stdout).reason, /src\/b\.ts:2 \[no-console-log\]/)
    assert.deepEqual([count(/\.lessons\/rules\/.*\.yml$/), count(/baseline\.json$/), two.logs.length], [1, 1, 2])

    reads = []
    assert.equal((await runHook('codex', 'post-tool-use', patch(['notes.md']))).stdout, '')
    assert.deepEqual([count(/\.lessons\/rules\//), count(/baseline\.json$/)], [0, 0])

    // Same process, next payload: a changed rule and baseline are read again.
    write(dir, '.lessons/rules/no-console-log.yml', RULE.replace('Do not call console.log', 'Changed message'))
    assert.match(JSON.parse((await runHook('codex', 'post-tool-use', patch(['src/b.ts']))).stdout).reason, /Changed message/)
    write(dir, '.lessons/baseline.json', JSON.stringify({ 'no-console-log': { 'src/b.ts': 1 } }))
    assert.equal((await runHook('codex', 'post-tool-use', patch(['src/b.ts']))).stdout, '')
  } finally {
    fs.readFileSync = original
    syncBuiltinESMExports()
    rmSync(dir, { recursive: true, force: true })
  }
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

// LL-25a: what each agent gets back today, pinned before the hook contract changes (LL-25b). The expected values are in
// fixtures/agents/contract.json, recorded from the code at the time; `UPDATE_CONTRACT=1 node --test test/agents.test.mjs`
// records them again, which only a change meant to alter what an agent sees should do.
const CONTRACT = join(HERE, 'fixtures', 'agents', 'contract.json')
const BROKEN = 'id: broken\nlanguage: TypeScript\nmessage: Broken.\nrule:\n  kind: nonexistent_kind\n'

function claudePayloads(dir) {
  const edit = file => ({ session_id: 's', tool_name: 'Edit', tool_input: { file_path: join(dir, file) }, cwd: dir })
  const bash = command => ({ session_id: 's', tool_use_id: 't1', tool_name: 'Bash', tool_input: { command }, cwd: dir })
  return {
    prompt: { session_id: 's', prompt: 'Never use axios in this project, use fetch instead.', cwd: dir },
    'pre-edit': edit('src/a.ts'), 'post-edit': edit('src/a.ts'),
    'pre-edit-guarded': edit('.lessons/rules/no-console-log.yml'),
    'pre-add-update': bash('npx lesson-lint add .lessons/drafts/no-console-log.yml --update'),
    'pre-shell': bash('node scripts/gen.mjs'), 'post-shell': bash('node scripts/gen.mjs'),
    stop: { session_id: 's', stop_hook_active: false, cwd: dir }, 'stop-again': { session_id: 's', stop_hook_active: true, cwd: dir },
  }
}

const withPatch = command => p => ({ ...p, tool_input: { ...p.tool_input, command } })

/** Every step of one session for `agent`: event, payload name and what changes in the project first. */
function contractSteps(agent) {
  const guarded = agent === 'antigravity' ? ['pre-edit', p => rename(p, p.toolCall.args.Path.replace('src/a.ts', '.lessons/rules/no-console-log.yml'))] : ['pre-edit-guarded']
  return [
    ['prompt', 'user-prompt-submit', 'prompt'],
    ...(agent === 'antigravity' ? [['prompt-again', 'user-prompt-submit', 'prompt-again']] : []),
    ['pre-edit', 'pre-tool-use', 'pre-edit'],
    ['pre-edit-guarded', 'pre-tool-use', ...guarded],
    ['pre-add-update', 'pre-tool-use', 'pre-add-update'],
    ...(agent === 'codex' ? [
      // Both sides of a move are guarded; a deleted file is not linted after the edit. Paths are relative to the session cwd, src/.
      ['pre-patch-move-guarded', 'pre-tool-use', 'pre-edit', withPatch('*** Begin Patch\n*** Update File: a.ts\n*** Move to: ../.lessons/baseline.json\n@@\n-x\n+y\n*** End Patch')],
      ['post-patch-delete', 'post-tool-use', 'post-edit', withPatch('*** Begin Patch\n*** Delete File: gone.ts\n*** End Patch')],
      ['pre-patch-mixed-guarded', 'pre-tool-use', 'pre-edit', withPatch('*** Begin Patch\n*** Update File: a.ts\n@@\n-x\n+y\n*** Update File: ../.lessons/rules/no-console-log.yml\n@@\n-x\n+y\n*** End Patch')],
    ] : []),
    ['pre-shell', 'pre-tool-use', 'pre-shell'],
    ['post-shell-restores', 'post-tool-use', 'post-shell', null, d => write(d, '.lessons/baseline.json', '{"tampered":true}\n')],
    ['post-edit-clean', 'post-tool-use', 'post-edit'],
    ['post-edit-violation', 'post-tool-use', 'post-edit', null, d => { write(d, 'src/a.ts', BAD); write(d, 'src/b.ts', BAD) }],
    ['stop-violation', 'stop', 'stop'],
    ['stop-again', 'stop', 'stop-again'],
    ['stop-broken-rule', 'stop', 'stop', null, d => {
      write(d, 'src/a.ts', GOOD); rmSync(join(d, 'src/b.ts'), { force: true }); write(d, '.lessons/rules/broken.yml', BROKEN)
      execFileSync('git', ['add', '-A'], { cwd: d })
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'broken'], { cwd: d })
    }],
    ['stop-broken-rule-once', 'stop', 'stop'],
    ['malformed-json', 'user-prompt-submit', null],
  ]
}

function contractRun(agent) {
  const { dir, hook, read } = project(agent === 'claude' ? 'codex' : agent)
  const claude = claudePayloads(dir)
  const forms = [JSON.stringify(dir).slice(1, -1), dir, dir.replaceAll('\\', '/')]
  const norm = s => forms.reduce((t, f) => t.replaceAll(f, '<ROOT>'), s).replace(/(is not JSON: ).*/, '$1<parse error>')
  const logLines = () => (existsSync(join(dir, '.lessons/hook.log')) ? read('.lessons/hook.log').trim().split('\n') : [])
  const out = {}
  try {
    for (const [label, event, name, change, before] of contractSteps(agent)) {
      if (before) before(dir)
      const seen = logLines().length
      let r
      if (!name) r = run(dir, ['hook', event, ...(agent === 'claude' ? [] : ['--agent', agent])], 'not json', agent === 'antigravity' ? join(dir, '.agents') : dir)
      else if (agent === 'claude') {
        const s = spawnSync(process.execPath, [BIN, 'hook', event], { cwd: dir, input: JSON.stringify(claude[name]), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })
        r = { code: s.status, out: s.stdout, err: s.stderr }
      } else r = hook(event, name, change ?? undefined)
      const log = logLines().slice(seen).map(l => { const { at, ms, ...e } = JSON.parse(l); return JSON.parse(norm(JSON.stringify(e))) })
      out[label] = { code: r.code, stdout: norm(r.out), stderr: norm(r.err), log }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  return out
}

test('LL-25a: stdout, stderr, exit status and log of every hook event for each agent', () => {
  const got = Object.fromEntries(['claude', 'antigravity', 'codex'].map(a => [a, contractRun(a)]))
  if (process.env.UPDATE_CONTRACT) writeFileSync(CONTRACT, JSON.stringify(got, null, 1) + '\n')
  const want = JSON.parse(readFileSync(CONTRACT, 'utf8'))
  for (const agent of Object.keys(want)) {
    assert.deepEqual(Object.keys(got[agent]), Object.keys(want[agent]), agent)
    for (const step of Object.keys(want[agent])) assert.deepEqual(got[agent][step], want[agent][step], `${agent} ${step}`)
  }
})

// LL-25c: a violation and a broken rule at the same stop reach every agent in one reason.
test('LL-25c: the first stop combines the violation and the broken-rule warning; a retry ends; a later turn repeats only the violation', () => {
  for (const agent of ['claude', 'antigravity', 'codex']) {
    const { dir, hook } = project(agent === 'claude' ? 'codex' : agent)
    const claude = claudePayloads(dir)
    // One session throughout: the recorded Codex prompt and stop come from different sessions.
    const same = agent === 'codex' ? p => ({ ...p, session_id: 'id-15' }) : undefined
    const call = (event, name) => {
      if (agent !== 'claude') return hook(event, name, same)
      const s = spawnSync(process.execPath, [BIN, 'hook', event], { cwd: dir, input: JSON.stringify(claude[name]), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })
      return { code: s.status, out: s.stdout, err: s.stderr, json: s.stdout.startsWith('{') ? JSON.parse(s.stdout) : null }
    }
    const verdict = r => r.json?.decision ?? (r.out ? 'other' : 'allow')
    const blocking = agent === 'antigravity' ? 'continue' : 'block'
    try {
      write(dir, '.lessons/rules/broken.yml', BROKEN)
      execFileSync('git', ['add', '-A'], { cwd: dir })
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'broken'], { cwd: dir })
      call('user-prompt-submit', 'prompt')
      write(dir, 'src/a.ts', BAD)

      const first = call('stop', 'stop')
      assert.equal(first.code, 0, `${agent}: ${first.err}`)
      assert.equal(verdict(first), blocking, agent)
      assert.match(first.json.reason, /1 new violation[^]*src\/a\.ts:2 \[no-console-log\]/, agent)
      assert.match(first.json.reason, /1 rule\(s\) cannot run and check nothing: broken[^]*Tell the user\./, agent)
      assert.equal(first.json.systemMessage, undefined, `${agent}: no separate note to lose`)

      const retry = call('stop', 'stop-again')
      assert.ok(['allow', 'other'].includes(verdict(retry)) && !retry.json?.reason, `${agent}: the retry ends the turn`)

      call('user-prompt-submit', 'prompt')
      const later = call('stop', 'stop')
      assert.equal(verdict(later), blocking, `${agent}: the violation is still there`)
      assert.match(later.json.reason, /src\/a\.ts:2 \[no-console-log\]/, agent)
      assert.doesNotMatch(later.json.reason, /cannot run/, `${agent}: the unchanged warning is not repeated`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
})

test('LL-25b: merge gives one result for the results of one payload', () => {
  assert.deepEqual(merge([]), { permission: undefined, block: false, reason: '', context: undefined, note: undefined })
  const m = merge([
    { log: {} },
    { permission: 'ask', reason: 'ask first' },
    { block: true, reason: 'b1' },
    { permission: 'deny', reason: 'refused' },
    { block: true, reason: 'b2', note: 'n1' },
    { context: 'c1' }, { context: 'c2', note: 'n2' },
  ])
  // A deny wins over an ask; permission reasons come first, then blocks, each in order.
  assert.deepEqual(m, { permission: 'deny', block: true, reason: 'ask first\n\nrefused\n\nb1\n\nb2', context: 'c1', note: 'n1' })
})

test('LL-26: the plugin manifest has the events, matchers and hook commands init installs for Claude Code', () => {
  const manifest = JSON.parse(readFileSync(join(HERE, '..', 'hooks', 'hooks.json'), 'utf8')).hooks
  const { events } = agentDef('claude').install
  assert.deepEqual(Object.keys(manifest).sort(), events.map(e => e[0]).sort())
  for (const [event, matcher, name] of events) {
    assert.equal(manifest[event].length, 1, event)
    assert.equal(manifest[event][0].matcher, matcher ?? undefined, event)
    // Different executable paths; the same subcommand and no --agent, since Claude Code is the default.
    assert.match(manifest[event][0].hooks[0].command, new RegExp(`/bin/lesson-lint\\.mjs" hook ${name}$`), event)
  }
  // Every agent in the registry installs every hook once.
  for (const agent of AGENTS) assert.deepEqual(agentDef(agent).install.events.map(e => e[2]).sort(), ['post-tool-use', 'pre-tool-use', 'stop', 'user-prompt-submit'], agent)
  assert.equal(AGENTS[0], 'claude')
  assert.throws(() => agentDef('no-such-agent'), /unknown agent no-such-agent/)
})

test('LL-26: a plugin copy without node_modules stays quiet outside a project and loads the engine from the project', () => {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'lesson-lint-plugin-')))
  try {
    const plugin = join(tmp, 'plugin')
    for (const d of ['bin', 'src', 'hooks', 'skills']) cpSync(join(HERE, '..', d), join(plugin, d), { recursive: true })
    cpSync(join(HERE, '..', 'package.json'), join(plugin, 'package.json'))
    const hook = (dir, event, input) => spawnSync(process.execPath, [join(plugin, 'bin', 'lesson-lint.mjs'), 'hook', event], { cwd: dir, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir } })
    const edit = dir => ({ session_id: 's', tool_name: 'Edit', tool_input: { file_path: join(dir, 'src/a.ts') } })

    // A project that never ran init: nothing loads the engine, nothing is said.
    const plain = join(tmp, 'plain')
    write(plain, 'src/a.ts', BAD)
    for (const [event, input] of [['post-tool-use', edit(plain)], ['pre-tool-use', edit(plain)], ['stop', { session_id: 's' }], ['user-prompt-submit', { session_id: 's', prompt: 'never use console.log' }]]) {
      const r = hook(plain, event, input)
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], event)
    }

    // An initialized project with lesson-lint installed: the engine comes from its node_modules.
    const app = join(tmp, 'app')
    write(app, '.lessons/rules/no-console-log.yml', RULE)
    write(app, '.lessons/baseline.json', '{}\n')
    write(app, 'src/a.ts', BAD)
    mkdirSync(join(app, 'node_modules'))
    symlinkSync(join(HERE, '..'), join(app, 'node_modules', 'lesson-lint'), 'junction')
    const r = hook(app, 'post-tool-use', edit(app))
    assert.equal(r.status, 0, r.stderr)
    assert.match(JSON.parse(r.stdout).reason, /src\/a\.ts:2 \[no-console-log\]/)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
})

test('LL-26: the help text names the agents in the registry', () => {
  const help = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' }).stdout
  assert.match(help, new RegExp(`init \\[--agent ${AGENTS.join(',')}\\]`))
  // Claude Code is the default, so `hook` lists the others.
  assert.match(help, new RegExp(`\\[--agent ${AGENTS.filter(a => !agentDef(a).default).join('\\|')}\\]`))
})
