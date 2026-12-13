// Precision / recall of `candidates` on a labelled set: [{ id, rule: boolean, text }].
// "Flagged" = verdict rule or maybe. Usage: node scripts/eval-candidates.mjs [fixture.json] [--misses]
import { readFileSync } from 'node:fs'
import { classify } from '../src/candidates.mjs'

const file = process.argv.find(a => a.endsWith('.json')) ?? new URL('../test/fixtures/private/directives.json', import.meta.url)
const set = JSON.parse(readFileSync(file, 'utf8'))
let tp = 0, fp = 0, fn = 0, strict = 0
const misses = []
for (const d of set) {
  const c = classify(d.text)
  const flagged = c.verdict !== 'text'
  if (flagged && d.rule) { tp++; if (c.verdict === 'rule') strict++ }
  else if (flagged) { fp++; misses.push(['FP', c.verdict, c.score, d.id, d.text.slice(0, 110), c.why.join(', ')]) }
  else if (d.rule) { fn++; misses.push(['FN', c.verdict, c.score, d.id, d.text.slice(0, 110), c.why.join(', ')]) }
}
const p = tp / (tp + fp || 1), r = tp / (tp + fn || 1)
console.log(`n=${set.length} positives=${tp + fn} flagged=${tp + fp} precision=${p.toFixed(2)} recall=${r.toFixed(2)} f1=${(2 * p * r / (p + r || 1)).toFixed(2)} (positives as "rule": ${strict})`)
if (process.argv.includes('--misses')) for (const m of misses) console.log(m.slice(0, 5).join(' | ') + '\n      ' + m[5])
