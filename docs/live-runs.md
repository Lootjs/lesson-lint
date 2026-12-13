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
- These are six runs on one repo with one model. They show the loop can work, not how often it does.
