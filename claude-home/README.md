# claude-home: my Claude Code setup, backed up

A copy of the parts of `~/.claude` that I wrote myself, so a new laptop can be set up without remembering anything.
Everything here is plain files; nothing is secret.

| What | Where in this repo | Where it lives on the machine |
|---|---|---|
| Global rules (Task Dispatcher, Pre-Flight, usage card) | `.claude/CLAUDE.md` | `~/.claude/CLAUDE.md` |
| Progress script | `claude-home/bin/progress.sh` | `~/.claude/bin/progress.sh` |
| Progress plugin | `claude-home/local-mods/progress/` | `~/.claude/local-mods/progress/` |
| Pre-flight plugin | `claude-home/local-mods/preflight/` | `~/.claude/local-mods/preflight/` |
| Plugin index | `claude-home/local-mods/.claude-plugin/marketplace.json` | `~/.claude/local-mods/.claude-plugin/` |
| Skills `graphify`, `karpathy-guidelines` | already installed from their own sources | `~/.claude/skills/` |

## 1. Global rules (`.claude/CLAUDE.md`)

Instructions Claude Code reads at the start of every session. In short:

- **Task Dispatcher:** before any new task, Claude picks a task tier (1 to 4), a model and an effort level, and shows them.
- **Pre-Flight:** Claude prints a short "Pre-Flight Recommendation" and stops. Nothing is read, run or changed until I reply `go`, `proceed`, `run` or `adjusted`. The rules let quick read-only questions (Tier 1) skip this, but the pre-flight plugin below does not.
- **Usage card:** after the Pre-Flight block, a card estimates how much of the 5-hour session and the weekly allowance the task will use. The phase rows add up to the session figure. On the desktop app it is a graphic; on VS Code or a terminal it is a text block.
- **Long tasks:** Claude announces them and logs progress with `progress.sh`.
- **Guardrails:** ask before anything destructive, external or irreversible; verify before saying "done".

## 2. Progress script (`claude-home/bin/progress.sh`)

A tiny shell script that prints one progress line. A long task calls it after each step.

```
progress.sh <current> <total> "<label>"
```

Example output: `⏳ [▓▓▓▓░░░░░░] 40% · step 2/5 · encoding 1080p · 2m 10s elapsed · ~3m 15s left`

What each part of the script does, in order:

1. **Reads the three arguments:** the current step, the total steps and an optional label. It stops with an error if the total is not a positive number, and caps the current step at the total.
2. **`fmt_dur`:** turns seconds into text: `45s`, `3m 05s` or `1h 12m`.
3. **Percent and bar:** percent is `current × 100 ÷ total`. The bar has 10 cells; filled cells are `current × 10 ÷ total`, the rest are empty.
4. **Timing (optional):** if the task set `export PROGRESS_START=$(date +%s)` once at its start, the script works out elapsed time. Time left is `elapsed × (total − current) ÷ current`. At step 0 it shows only elapsed. On the last step it shows `took <elapsed>` instead. With no start time set, it prints the line without any timing.
5. **Prints one line:** `⏳ ...` while running, `✅ DONE ...` when current equals total.

The progress plugin reads these lines from `/tmp/claude-progress/*.log`.

## 3. Progress plugin (`claude-home/local-mods/progress/`)

Adds the `/progress` command, which opens a live pane listing everything still running: workflows, background commands, background agents and progress logs. For each one it shows percent done, elapsed time and an estimate of time left, refreshed every second.

- `/progress` is marked `immediate`, so it works while a task is running, like `/usage`.
- Time left comes from, in order: what the task itself reports, its percent done, then how long the same kind of task took before. A first run with nothing to go on shows "no estimate yet (first run)". A task past its usual time shows how far over it is.
- `hooks/register.tsx` is the whole plugin; `tests/` has its tests; `types/` describes the data it keeps.

## 4. Pre-flight plugin (`claude-home/local-mods/preflight/`)

Makes the Pre-Flight step compulsory instead of just requested.

- Every session starts blocked. A new task (a message of 7 or more words that is not an approval) blocks all of Claude's tools and tells it to print the Pre-Flight block and stop.
- Replying exactly `go`, `proceed`, `run` or `adjusted` unblocks it. Slash commands such as `/graphify` unblock it too.
- Short replies (like "yes") do not change the state. Subagents and the tools needed to draw the usage card are never blocked.

## 5. Plugin index (`local-mods/.claude-plugin/marketplace.json`)

A small list that names the two plugins above. Claude Code needs it to install them by name from the `local-mods` folder.

## Restore on a new laptop

1. Clone this repo, then copy files into place:
   ```bash
   cp .claude/CLAUDE.md ~/.claude/CLAUDE.md
   mkdir -p ~/.claude/bin ~/.claude/local-mods
   cp claude-home/bin/progress.sh ~/.claude/bin/ && chmod +x ~/.claude/bin/progress.sh
   cp -R claude-home/local-mods/. ~/.claude/local-mods/
   ```
2. Register and install the plugins:
   ```bash
   claude plugin marketplace add ~/.claude/local-mods
   claude plugin install progress@local-mods
   claude plugin install preflight@local-mods
   ```
3. Restart Claude Code. Check that `/progress` opens and that a new task stops at the Pre-Flight block.
4. Install the skills `graphify` and `karpathy-guidelines` from their own sources.
