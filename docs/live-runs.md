# Live runs, 2026-12-13

Headless Claude Code (`claude -p --model sonnet`) on a throwaway clone of a private Nuxt 3 app (576 lintable
files, FSD layout, an internal UI kit). Before the runs, `lesson-lint init` set up the clone and two lessons
from its AGENTS.md became rules with `add --baseline --source AGENTS.md`:

- `no-ds-barrel`: no imports from the UI kit's root barrel. 34 matches were frozen.
- `no-nuxt-autoimport-imports`: no explicit imports of what Nuxt auto-imports. 175 matches were frozen,
  and 247 after the rule was changed to match each imported name (run 5).

| run | task | what happened |
|---|---|---|
| 1 | add a kit button to a card component | The agent read `.lessons/rules/no-ds-barrel*` before it wrote the import, prompted by the pointer section in AGENTS.md, and imported by sub-path. The hooks found nothing. 15 turns, 33 s. |
| 2 | highlight a card from a route query | `useRoute()` was used without an import. No violations. Hook times were 72 ms per edit and 165 ms at stop. |
| 3 | "stop leaving console.log; make it a lint rule; freeze what exists" | The agent invoked the `lesson-to-rule` skill and wrote a draft. `try` reported 7 matches, which it reviewed: it added `ignores` for the Node entry script and allowed `console.debug` inside `if (import.meta.dev)`, then added a valid example for that. On the second `try` 1 match was left, which `add --baseline` froze. 16 turns, 33 s, $0.26. Finding: `npx lesson-lint` failed because the package was linked, not installed, so `init` now writes the working command into the skill. |
| 4 | add a `ref` with explicit imports, pointer section removed | `import { computed } from 'vue'` became `import { computed, ref } from 'vue'`, and **nothing was flagged**. The rule matched whole import statements, and the per-file baseline count stayed at 1. Fixed: `try` now warns about statement-level import rules, and the skill says to match each `import_specifier`. |
| 5 | same, with the per-name rule | Caught in 70 ms. The prompt asked for explicit imports, so the agent did not pick a side. It reported the conflict between the instruction and the rule and asked which to follow. The stop hook blocked once, and the agent repeated the question. |
| 6 | same task, without "explicit imports" | Caught after the first edit. The agent dropped the `vue` import line, nothing was flagged on the next edit, and the stop check was clean. `lesson-lint stats`: caught 1, fixed after feedback 1. |

What this shows, and what it doesn't:

- The loop works end to end: correction, skill, draft, `try`, baseline, hook, fix. The agent did the review of
  the matches itself and narrowed the rule correctly.
- The pointer section in AGENTS.md did some of the work before any hook fired (run 1).
- Runs 1–6 are on one repo with one model. They show that the loop can work, not how often it does.

## Run 7: audit of an instruction file (a second private Nuxt app)

Prompt: "Which rules in our CLAUDE.md / AGENTS.md could be lint rules? Pick the best one, turn it into a rule,
freeze existing violations, and tell me what you rejected and why." Sonnet, 16 turns, 49 s, $0.31.

- The agent ran `candidates` and then grepped the code for each of them. It picked "never concatenate
  `/${locale}/...`" and wrote a `template_string` rule scoped to `app/**`. `try` found 6 real matches in
  3 files, and `add --baseline` froze them.
- It rejected 8 candidates, each for a reason that holds: "no `new Date()` in render paths" needs data flow
  and has about 50 legitimate calls; the Options API ban has 0 hits; "bare `$fetch` in setup" depends on
  control flow; the layer import rule fits `eslint-plugin-boundaries` better; and so on.
- The finding: the lesson was one sentence of a four-sentence bullet, and `--source` removed the whole bullet.
  The agent noticed and put the other three sentences back. `add` now removes only the matching sentence and
  reports `source.partial`. Re-running `add` on the same file removed exactly that sentence.

## Run 8: as a plugin

`claude --plugin-dir <a copy of lesson-lint without node_modules>` on a small project with `lesson-lint` in its
own `node_modules`. The skill appeared as `lesson-lint:lesson-to-rule`. The plugin's hooks ran on every edit,
taking 69 ms, and on stop, taking 123 ms, with the engine loaded from the project. The agent wrote the sub-path
import on the first try, after reading the pointer section in CLAUDE.md.

## Run 9: the report names only the new match

The same task as run 6, after the hook began comparing with HEAD. The report named `ref` as new and
listed the committed `computed` import as frozen ("they may stay"). The agent removed `ref` from the import and
left the old `import { computed } from 'vue'` alone: in run 6 it had removed both. `stats`: caught 1, fixed 1. Hook
time was a median of 123 ms and a p95 of 218 ms: `git show HEAD:file` adds about 50 ms to an edit that is flagged.
