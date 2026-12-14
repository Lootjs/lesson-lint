// Missed corrections and unwanted prompts of the UserPromptSubmit detector on a labelled set:
// [{ text, correction: boolean }]. Usage: node scripts/eval-corrections.mjs <set.json> [--misses]
import { readFileSync } from 'node:fs'
import { looksLikeCorrection } from '../src/hooks.mjs'

const file = process.argv.find(a => a.endsWith('.json')) ?? new URL('../test/fixtures/corrections/heldout.json', import.meta.url)
const set = JSON.parse(readFileSync(file, 'utf8'))
const pos = set.filter(d => d.correction), neg = set.filter(d => !d.correction)
const missed = pos.filter(d => !looksLikeCorrection(d.text))
const unwanted = neg.filter(d => looksLikeCorrection(d.text))
console.log(`n=${set.length} missed=${missed.length}/${pos.length} unwanted=${unwanted.length}/${neg.length}`)
if (process.argv.includes('--misses')) {
  for (const d of missed) console.log('MISSED   ' + JSON.stringify(d.text))
  for (const d of unwanted) console.log('UNWANTED ' + JSON.stringify(d.text))
}
