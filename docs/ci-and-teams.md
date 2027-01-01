# CI and teams

Edits from other agents, or from people, skip the hooks, so run the same rules in CI or pre-commit:

```yaml
# CI: the whole project, 1.3 s on 576 files; violations over the baseline and rules that cannot run fail
- run: npx lesson-lint scan
```

```sh
# pre-commit: files changed in the working tree
npx lesson-lint scan --changed
```

## Rules weakened in the same pull request

A pull request that breaks a rule can also lower it to `warning`, delete it, rename the directory it checks or add the
violation to the baseline, and `scan` passes. `scan --against <ref>` takes the rules of the target branch as the required
ones. It also exits 1 when an error-level rule of that branch is missing, broken, lowered, changed or no longer matches
any file, and when the baseline freezes more matches of a rule that branch has. New rules may freeze their own matches.
A ref that cannot be read is an error (exit 2) that prints the `git fetch` to run.

```yaml
on: pull_request
jobs:
  lessons:                # violations
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: npx lesson-lint scan
  lessons-not-weakened:   # rules and baseline, compared with the target branch
    runs-on: ubuntu-latest
    env:
      BASE: ${{ github.base_ref }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: git fetch --depth=1 origin "+refs/heads/$BASE:refs/remotes/origin/$BASE"
      - run: npx lesson-lint scan --against "origin/$BASE"
```

- Make both checks required. Any change to a rule fails the second one, also an intended one such as a better message or a
  wider scope. So put `lessons-not-weakened` in a [ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
  of its own and add the team that owns the rules to its bypass list, "For pull requests only". That team can then merge
  an intended change while `lessons` still has to pass.
- Give `.lessons/`, `.github/` (the workflow and `CODEOWNERS`) and `package.json` code owners, and require their review.
  A pull request runs its own copy of the workflow and of `npx lesson-lint`, so it can otherwise switch the check off.
- The comparison is with the tip of the branch. GitHub checks out the pull request merged into it; locally, merge the
  target branch first, or a rule added there since is reported as missing.
- A rule counts as still checking something while it matches one file, so moving only some of the files is not reported.

## Rules from another project

To use another project's rule, rebuild it as a draft (the rule plus `tests:` from its test file, without
`metadata.added` and `metadata.source`), read its message and `files` against this project, then `try` and `add`
without `--source`. Stop when `try` says `no-files`. The [study](2026-12-20-sharing-rules.md) has the recipe and
what it misses.
