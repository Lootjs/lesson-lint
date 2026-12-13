# Project notes

Synthetic instruction file for the `candidates` test. `rule: yes` and `rule: no` mark what a syntax rule can check.

## Code

- Never import from `@acme/ui` root; use component sub-paths. <!-- rule: yes -->
- Do not use `console.log` in committed code. <!-- rule: yes -->
- Use `useFetch` instead of bare `$fetch` in components. <!-- rule: yes -->
- No Options API: always `<script setup lang="ts">`. <!-- rule: yes -->
- Do not swallow exceptions in empty catch blocks. <!-- rule: yes -->
- Never call `axios` directly
  from a component; go through `src/api/`. <!-- rule: yes -->
- Prefer composition over inheritance. <!-- rule: no -->
- Components live in `src/components/`. <!-- rule: no -->

```ts
// a fenced example is not a directive
console.log('x')
```

## Process

- Run `pnpm test` before committing. <!-- rule: no -->
- Ask before running database migrations. <!-- rule: no -->
- Keep pull requests small and focused. <!-- rule: no -->
- Read the docs before guessing an API. <!-- rule: no -->
- Write commit messages in English. <!-- rule: no -->
- Do not add features nobody asked for. <!-- rule: no -->

| table | rows are skipped |
|---|---|
| never | `console.log` |
