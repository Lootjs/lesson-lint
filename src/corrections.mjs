// Telling a user's correction of how code is written from other prompts, and what it is about. Pure functions: the
// UserPromptSubmit hook (hooks.mjs) reads the hook log and rules and passes them in, and scripts/eval-corrections.mjs
// measures the same detector. Node built-ins only, because hooks.mjs imports this module statically.

// "don't use X", "use X instead of Y", "no X", "X is banned", "не используй X", "X запрещён", "вместо X".
// Tuned on test/fixtures/corrections/tune.json and checked on heldout.json (scripts/eval-corrections.mjs).
// CODE is a token that looks like code: `quoted`, a dotted or called name, a $/@ name, a path or camelCase.
const CODE = String.raw`(?:\x60[^\x60\n]+\x60|[\w$@/-]*[.$@/(][\w$@/().-]*|[a-z]+[A-Z]\w*)`
const CORRECTION = [
  /\b(don'?t|do not|never|stop|avoid|no more|shouldn'?t|should not|must not|mustn'?t|can'?t|cannot)\s+(use|using|call|calling|import|importing|write|writing|add|adding|put|putting|leave|leaving|hardcode|hardcoding)\b/i,
  /\bwe\s+(don'?t|do not|never)\s+(use|call|import|write|put)\b/i,
  /\b(make|turn)\s+(this|that|it)\s+(into\s+)?a\s+(lint\s+)?rule\b|\blint rule\b/i,
  /\b(use|prefer|import)\b[^.?!\n]{1,60}\b(instead of|rather than|not)\b/i,
  /\binstead of\b[^.?!\n]{1,60}\b(use|call|import)\b/i,
  /\bshould be\b[^.?!\n]{1,60}\bnot\b/i,
  /\b(is|are)\s+(banned|forbidden|prohibited|not allowed)\b/i,
  new RegExp(String.raw`(^|[.!\n]\s*)[Nn][Oo]\s+(more\s+)?${CODE}`),
  // LL-31: verbs that are about code only when code follows them ("don't reach for useEffect", "never commit .only"),
  // so "don't push yet" and "don't commit yet" stay ordinary requests.
  new RegExp(String.raw`\b([Dd]on'?t|[Dd]o not|[Nn]ever|[Ss]top|[Aa]void|[Nn]o more)\s+(reach(ing)? for|rel(y|ying) on|commit(ting)?|ship(ping)?|introduc\w+|return(ing)?|throw(ing)?|export(ing)?|mutat\w+)\s+(\w+\s+){0,2}${CODE}`),
  new RegExp(String.raw`\b[Pp]refer\s+${CODE}[^.?!\n]{0,40}\bover\b`),
  new RegExp(String.raw`\b[Aa]lways\s+${CODE}[^.?!\n]{0,40}\bnever\b`),
  new RegExp(String.raw`\b[Aa]gain with\s+${CODE}`),
  /(не\s+(используй|используйте|пиши|пишите|вызывай|импортируй|импортируйте|добавляй|применяй|делай так)|никогда не|перестань|хватит\s+(использовать|писать|оставлять)|(сделай|оформи)\s+(это\s+)?(в\s+)?(lint-?|линт-?)?правил|вместо\s+\S+\s+(используй|пиши|бери)|(^|\s)используй\s[^.?!\n]{1,60}[,\s]а не\s)/i,
  /(^|[\s(])(используй|используйте|пиши|пишите|бери|берите)\s[^?!\n]{1,60}\sвместо\s/i,
  /(^|[\s,])(не|ни в коем случае не)\s+(надо|нужно|стоит|следует)\s+(использовать|импортировать|писать|вызывать|тащить|оставлять|добавлять|применять)/i,
  /(^|\s)мы\s+(не|никогда не)\s+(используем|пишем|импортируем|вызываем|применяем)/i,
  /(^|\s)(запрещ[её]н[аоы]?|запрещено|нельзя(?!\s+ли))(\s|[.!,]|$)/i,
  /больше\s+(\S+\s+)?не\s+(делай|пиши|используй|оставляй|тащи|добавляй|вызывай)/i,
  /долж(ен|на|но|ны)\s+быть\s[^?!\n]{1,60}\sа не\s/i,
  /^\s*без\s+\S+\s*,?\s*(пожалуйста|плиз)\s*[.!]?\s*$/i,
  // LL-31: "никаких any", "никаких `as`": a ban on something code-like, not "никаких проблем".
  /(^|[\s—–:,-])[Нн]икаких\s+[`A-Za-z$@]/,
]

/** Prompt text with fenced code, quoted logs and questions removed: only what the user says, not what they paste or ask. */
function said(prompt) {
  return String(prompt ?? '').slice(0, 4000)
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .split('\n').filter(l => !/^\s*(>|at\s|\w*(Error|Warning):)/.test(l)).join('\n')
    .replace(/[^.!?\n]*\?+/g, '\n')
}

/**
 * Whether a user's prompt reads like a correction of how code is written. Questions, pasted code and
 * long pasted text do not count.
 * @param {string} prompt
 * @returns {boolean}
 */
export function looksLikeCorrection(prompt) {
  const raw = String(prompt ?? '')
  if (!raw.trim() || raw.length > 1500) return false
  const p = said(raw)
  return CORRECTION.some(re => re.test(p))
}

// Words that are never what a correction is about.
const COMMON = new Set('the this that these those here there with without from into for and but not you your our are was use using used import importing call calling write writing code file files always never instead rather please stop dont more all one new'.split(' '))

/**
 * What a correction is about: code-looking tokens (`quoted`, dotted or called names, $/@ names, paths, camelCase),
 * Latin words in a non-Latin sentence, and the word after use/import/call/of. Lower-case, sorted.
 * @param {string} prompt
 * @returns {string[]}
 */
export function correctionKeys(prompt) {
  const p = String(prompt ?? '').replace(/```[\s\S]*?(```|$)/g, ' ').slice(0, 1500)
  const keys = new Set()
  const add = t => {
    const k = t.toLowerCase().replace(/^[`'"(]+|[`'".,;:!?)]+$/g, '').replace(/\(\)$/, '')
    if (k.length >= 2 && !COMMON.has(k) && /[a-z$@]/.test(k)) keys.add(k)
  }
  for (const m of p.matchAll(/`([^`\n]+)`/g)) add(m[1])
  for (const m of p.matchAll(/[\w$@/-]*[.$@/][\w$@/.-]*\w(\(\))?|\b[a-z]+[A-Z]\w*/g)) if (!/^\d|^\.\.?\/?$/.test(m[0])) add(m[0])
  if (/\p{Script=Cyrillic}/u.test(p)) for (const m of p.matchAll(/(?<![\w.$@/-])[A-Za-z][\w-]{2,}(?![\w.$@/-])/g)) add(m[0])
  for (const m of p.matchAll(/\b(?:use|using|import|importing|call|calling|of|from)\s+([A-Za-z_$][\w$.-]*)/gi)) add(m[1])
  return [...keys].sort()
}

/**
 * Detection in one call: whether the prompt reads like a correction, and if so what it is about.
 * @param {string} prompt
 * @returns {{ correction: boolean, keys: string[] }}
 */
export function detectCorrection(prompt) {
  const correction = looksLikeCorrection(prompt)
  return { correction, keys: correction ? correctionKeys(prompt) : [] }
}

/**
 * Corrections noticed in other sessions that share a key with `keys`, newest first. A session is an agent and its
 * session id: two agents can use the same id. An entry from before the log named the agent matches on the id alone, so
 * it is never quoted as another session when it may be this one.
 * @param {object[]} entries hook.log entries, oldest first
 * @param {{ agent: string, session: string, keys: string[] }} current
 * @returns {{ at: string, text: string, shared: string[] }[]}
 */
export function earlierCorrections(entries, { agent, session, keys }) {
  const out = []
  for (const e of entries) {
    if (e?.hook !== 'user-prompt-submit' || !e.correction || !e.text) continue
    if (String(e.session) === String(session) && (!e.agent || e.agent === agent)) continue
    const shared = (e.keys ?? []).filter(k => keys.includes(k))
    if (shared.length) out.push({ at: e.at, text: e.text, shared })
  }
  return out.reverse()
}

/**
 * Keys that no saved rule mentions (its id, message, lesson or pattern).
 * @param {string} rulesText the rule files as one lower-case text
 * @param {string[]} keys
 * @returns {string[]}
 */
export function uncoveredKeys(rulesText, keys) {
  return keys.filter(k => !rulesText.includes(k))
}

const HINT = 'lesson-lint: this message may correct how code is written in this project. Once the correction is applied, if it is a syntactic rule (a banned import, call, API or pattern), the lesson-to-rule skill can turn it into a lint rule that is checked after every edit; offer that to the user. Rules about judgement, process or behaviour stay as text.'

/**
 * The context the hook adds for a correction; with `earlier`, also the quote of the same correction from another session.
 * @param {string} prompt
 * @param {{ at?: string, text: string, shared: string[] }} [earlier] the newest of earlierCorrections
 * @returns {string}
 */
export function correctionHint(prompt, earlier) {
  if (!earlier) return HINT
  const quote = s => JSON.stringify(String(s).replace(/\s+/g, ' ').trim().slice(0, 200))
  return `${HINT} The user corrected this in an earlier session too (${String(earlier.at ?? '').slice(0, 10)}): ${quote(earlier.text)}; now: ${quote(prompt)}. No saved rule mentions ${earlier.shared.map(k => `\`${k}\``).join(', ')}. Offer the lesson-to-rule skill with both quotes as evidence.`
}
