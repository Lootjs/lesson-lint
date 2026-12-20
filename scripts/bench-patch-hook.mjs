// LL-27: whole-CLI time of a Codex post-tool-use hook for 1-, 2- and 20-file patches, plus in-process rule/baseline loads.
// Usage: node scripts/bench-patch-hook.mjs [runs]   (the first 3 runs of each size are warm-up)
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, cpus, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const REPO = fileURLToPath(new URL('..', import.meta.url))
const BIN = join(REPO, 'bin/lesson-lint.mjs')
const RUNS = Number(process.argv[2] ?? 63)
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'll27-')))
const w = (f, t) => { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t) }
w('.lessons/rules/no-console-log.yml', 'id: no-console-log\nlanguage: TypeScript\nmessage: Do not call console.log.\nrule:\n  pattern: console.log($$$)\n')
w('.lessons/baseline.json', '{}\n'); w('.lessons/.gitignore', 'drafts/\nhook.log\n')
const files = Array.from({ length: 20 }, (_, i) => i === 1 ? 'src/b.ts' : i === 0 ? 'src/a.ts' : `src/f${i}.ts`)
for (const f of files) w(f, f === 'src/b.ts' ? 'export function show(x: number) {\n  console.log(x)\n}\n' : `export const v${f.length} = 1\n`)
execFileSync('git', ['init', '-q'], { cwd: dir }); execFileSync('git', ['add', '-A'], { cwd: dir })
execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'i'], { cwd: dir })
// The violation is always in b.ts: 1 file = b.ts only, 2 = a+b, 20 = all.
const sets = { 1: ['src/b.ts'], 2: ['src/a.ts', 'src/b.ts'], 20: files }
const payload = n => JSON.stringify({ session_id: 's', cwd: join(dir, 'src'), hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_use_id: 't',
  tool_input: { command: '*** Begin Patch\n' + sets[n].map(f => `*** Update File: ${join(dir, f).replaceAll('\\', '/')}\n@@\n+x\n`).join('') + '*** End Patch' } })
const times = { 1: [], 2: [], 20: [] }
for (let r = 0; r < RUNS; r++) for (const n of [1, 2, 20]) {
  const t0 = process.hrtime.bigint()
  const res = spawnSync(process.execPath, [BIN, 'hook', 'post-tool-use', '--agent', 'codex'], { cwd: join(dir, 'src'), input: payload(n), encoding: 'utf8' })
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  if (!/no-console-log/.test(res.stdout)) throw new Error(`n=${n}: ${res.stdout} ${res.stderr}`)
  if (r >= 3) times[n].push(ms) // warm-up
}
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
console.log(`env: node ${process.version}, ${process.platform} ${release()}, ${cpus()[0].model}; ${RUNS - 3} runs per size after 3 warm-up`)
for (const n of [1, 2, 20]) console.log(`CLI ${n} file(s): median ${q(times[n], 0.5).toFixed(1)} ms, p95 ${q(times[n], 0.95).toFixed(1)} ms`)
const { loadRules } = await import(pathToFileURL(join(REPO, 'src/rules.mjs')).href)
const { readBaseline } = await import(pathToFileURL(join(REPO, 'src/scan.mjs')).href)
loadRules(dir); readBaseline(dir)
const one = []
for (let i = 0; i < 500; i++) { const t0 = process.hrtime.bigint(); loadRules(dir); readBaseline(dir); one.push(Number(process.hrtime.bigint() - t0) / 1e6) }
console.log(`in process, one loadRules + readBaseline: median ${q(one, 0.5).toFixed(3)} ms, p95 ${q(one, 0.95).toFixed(3)} ms (500 runs)`)
rmSync(dir, { recursive: true, force: true })
