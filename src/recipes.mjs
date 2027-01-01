import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { DIR } from './files.mjs'

// A recipe is a draft that ships with the package: recipes/<name>.yml, with the rule id equal to the name. Values only
// the project knows are EDIT_ME placeholders, which `try` and `add` refuse (placeholders in draft.mjs). Its page is
// docs/recipes/<name>.md.
const RECIPES = join(dirname(fileURLToPath(import.meta.url)), '..', 'recipes')

/** The recipes in the package: [{ name, lesson }]. */
export function listRecipes() {
  return readdirSync(RECIPES).filter(f => f.endsWith('.yml')).sort().map(f => {
    const { id, metadata } = YAML.parse(readFileSync(join(RECIPES, f), 'utf8'))
    return { name: id, lesson: metadata.lesson }
  })
}

/**
 * Copy a recipe to .lessons/drafts/<name>.yml. Writes only the draft: `try` and `add` check it like any other.
 * @param {string} root project root
 * @param {string} name recipe name
 * @param {{ force?: boolean }} [options] force: replace an existing draft
 * @returns {{ draft: string, exists: boolean, fill: { placeholder: string, line: number, hint: string }[] }}
 *   exists: the project already has the rule; fill: what to replace, with the comment above it
 */
export function writeRecipe(root, name, { force = false } = {}) {
  const names = listRecipes().map(r => r.name)
  if (!names.includes(name)) throw new Error(`no recipe ${name}; one of ${names.join(', ')}`)
  if (!existsSync(join(root, DIR))) throw new Error(`no ${DIR}/ in ${root}; run lesson-lint init first`)
  const draft = `${DIR}/drafts/${name}.yml`
  const file = join(root, draft)
  if (existsSync(file) && !force) throw new Error(`${draft} already exists; pass --force to replace it`)
  const text = readFileSync(join(RECIPES, `${name}.yml`), 'utf8')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return { draft, exists: existsSync(join(root, DIR, 'rules', `${name}.yml`)), fill: toFill(text) }
}

function toFill(text) {
  const lines = text.split(/\r?\n/)
  const out = []
  lines.forEach((line, i) => {
    if (/^\s*#/.test(line)) return
    const hint = []
    for (let j = i - 1; j >= 0 && /^\s*#/.test(lines[j]); j--) hint.unshift(lines[j].replace(/^\s*#\s?/, ''))
    for (const [placeholder] of line.matchAll(/EDIT_ME\w*/g)) out.push({ placeholder, line: i + 1, hint: hint.join(' ') })
  })
  return out
}
