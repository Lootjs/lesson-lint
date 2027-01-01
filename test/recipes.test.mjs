import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { placeholders, readDraft } from '../src/draft.mjs'
import { listRecipes } from '../src/recipes.mjs'
import { messageGaps, testRule, validateRule } from '../src/rules.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BIN = join(ROOT, 'bin', 'lesson-lint.mjs')
const lf = text => text.replaceAll('\r\n', '\n') // a checkout with core.autocrlf
const cli = (dir, ...args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8' })
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) }
}

test('LL-33: every recipe passes its examples, stands on its own and is the YAML on its page', () => {
  const files = readdirSync(join(ROOT, 'recipes'))
  assert.deepEqual(listRecipes().map(r => `${r.name}.yml`), files.sort())
  for (const f of files) {
    const path = join(ROOT, 'recipes', f)
    const { rule, tests } = readDraft(path)
    assert.equal(`${rule.id}.yml`, f)
    assert.deepEqual(validateRule(rule), [], f)
    assert.deepEqual(testRule(rule, tests).failures, [], f)
    assert.deepEqual(messageGaps(rule), [], f)
    assert.ok(rule.metadata.reason, f)
    const page = lf(readFileSync(join(ROOT, 'docs', 'recipes', f.replace(/\.yml$/, '.md')), 'utf8'))
    assert.ok(page.includes(`\`\`\`yaml\n${lf(readFileSync(path, 'utf8'))}\`\`\``), `${f} differs from the YAML on its page`)
  }
})

test('LL-33: recipe writes a draft that try and add refuse until the placeholders are filled in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lesson-lint-'))
  const draft = join(dir, '.lessons/drafts/msw-inline-response.yml')
  try {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/pay.test.ts'), "http.get('https://api.stripe.com/v1/prices', () => HttpResponse.json({ id: 'p_1', amount: 5 }))\n")

    const early = cli(dir, 'recipe', 'msw-inline-response')
    assert.equal(early.code, 2)
    assert.match(early.err, /run lesson-lint init first/)
    assert.ok(!existsSync(join(dir, '.lessons')))

    assert.equal(cli(dir, 'init', '--plugin').code, 0)
    assert.match(cli(dir, 'recipe').out, /^msw-inline-response\n/)
    assert.match(cli(dir, 'recipe', '../package').err, /no recipe \.\.\/package; one of msw-inline-response/)

    const made = cli(dir, 'recipe', 'msw-inline-response', '--json')
    assert.equal(made.code, 0, made.err)
    assert.deepEqual(made.json().fill.map(f => f.placeholder), ['EDIT_ME_HOST', 'EDIT_ME_CONSTANT'])
    assert.match(made.json().fill[0].hint, /^Your external APIs/)
    assert.deepEqual(readdirSync(join(dir, '.lessons/rules')), [])

    const unfilled = cli(dir, 'try', draft)
    assert.equal(unfilled.code, 1)
    assert.equal(unfilled.json().verdict, 'fix-rule')
    assert.match(unfilled.json().errors.join('\n'), /EDIT_ME_HOST is a placeholder[^]*EDIT_ME_CONSTANT is a placeholder/)
    assert.equal(cli(dir, 'add', draft).code, 1)

    writeFileSync(draft, readFileSync(draft, 'utf8').replace('EDIT_ME_HOST', 'api\\.stripe\\.com').replace('|EDIT_ME_CONSTANT', ''))
    const kept = cli(dir, 'recipe', 'msw-inline-response')
    assert.equal(kept.code, 2)
    assert.match(kept.err, /already exists; pass --force/)
    assert.deepEqual(placeholders(readDraft(draft).rule), [])

    const filled = cli(dir, 'try', draft).json()
    assert.deepEqual([filled.verdict, filled.project.matches], ['review-matches', 1])
    writeFileSync(draft, `${readFileSync(draft, 'utf8')}review:\n  src/pay.test.ts: violation\n`)
    const added = cli(dir, 'add', draft, '--baseline')
    assert.equal(added.code, 0, added.out)
    assert.equal(added.json().frozen, 1)
    assert.match(cli(dir, 'recipe', 'msw-inline-response').out, /add --update, since the project already has this rule/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
