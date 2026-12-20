// Missed corrections and unwanted prompts of the UserPromptSubmit detector on a labelled set:
// [{ text, correction: boolean, lang?: 'en' | 'ru' }]. With `lang` labels it also reports each language.
// Usage: node scripts/eval-corrections.mjs <set.json> [--misses] [--detector <module.mjs>]
// --detector runs another copy of src/corrections.mjs (for example the LL-29 baseline) on the same set.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const at = args.indexOf('--detector')
const module = at >= 0 ? pathToFileURL(resolve(args[at + 1])).href : '../src/corrections.mjs'
const { looksLikeCorrection } = await import(module)

const file = args.find((a, i) => a.endsWith('.json') && (at < 0 || i !== at + 1)) ?? new URL('../test/fixtures/corrections/heldout.json', import.meta.url)
const set = JSON.parse(readFileSync(file, 'utf8'))

function report(label, rows) {
  const pos = rows.filter(d => d.correction), neg = rows.filter(d => !d.correction)
  const missed = pos.filter(d => !looksLikeCorrection(d.text))
  const unwanted = neg.filter(d => looksLikeCorrection(d.text))
  const recall = pos.length ? ((pos.length - missed.length) / pos.length).toFixed(2) : '-'
  console.log(`${label}n=${rows.length} missed=${missed.length}/${pos.length} recall=${recall} unwanted=${unwanted.length}/${neg.length}`)
  return { missed, unwanted }
}

const { missed, unwanted } = report('', set)
for (const lang of [...new Set(set.map(d => d.lang).filter(Boolean))].sort()) report(`  ${lang}: `, set.filter(d => d.lang === lang))
if (args.includes('--misses')) {
  for (const d of missed) console.log('MISSED   ' + JSON.stringify(d.text))
  for (const d of unwanted) console.log('UNWANTED ' + JSON.stringify(d.text))
}
