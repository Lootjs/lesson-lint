# Recipe: lessons about commands and paths

lesson-lint checks code, not shell commands. In our set of 127 directives from 8 instruction files, 7 (5.5%)
restricted a command, a tool or edits to a path. For those, use a tool that already exists:

- **A flat ban:** [`permissions.deny`](https://code.claude.com/docs/en/permissions) in `.claude/settings.json`:
  `{ "permissions": { "deny": ["Bash(git push *)", "Bash(git reset --hard *)"] } }`
- **A warning or a pattern:** [hookify](https://claude.com/plugins/hookify), regex rules for commands and edits.
  A regex can also match a mention of the command, for example inside `grep`.
- **Destructive commands:** [destructive_command_guard](https://github.com/Dicklesworthstone/destructive_command_guard)
  has git and filesystem packs on by default. `system.processes` (`pkill`, `killall`) is opt-in.

Keep the line in CLAUDE.md: it tells the agent why. These rules catch forgetting, not bypassing: `git -C . push`
or a script gets past `Bash(git push *)`. For a real boundary, use a sandbox and backups.
