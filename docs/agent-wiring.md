# Agent wiring

`taskmem install` copies the runtime into `TASKMEM_HOME` (default `~/.taskmem`) but does not edit agent configuration. Each agent needs its hooks wired once, per the sections below. Without wiring, TaskMem still works through the instruction text and manual adapter calls; wiring adds automatic session-start recovery injection and a stop-time checkpoint guard.

All three agents end up with the same three behaviors:

| Behavior | Claude Code | Codex | Hermes |
|---|---|---|---|
| Session-start recovery injection | `SessionStart` hook | `SessionStart` hook | `pre_llm_call` hook (once per session) |
| Stop-time checkpoint guard | `Stop` hook | `Stop` hook | `pre_verify` hook |
| Bare-git-project init proposal | via session-start | via session-start | via `pre_llm_call` |

## Claude Code

Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash \"$HOME/.taskmem/adapters/claude-session-start.sh\"" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "bash \"$HOME/.taskmem/adapters/claude-stop-check.sh\"" }] }]
  }
}
```

## Codex

Codex CLI (0.144+) reads Claude-style hook definitions from `~/.codex/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash /ABSOLUTE/HOME/.taskmem/adapters/codex-session-start.sh" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "bash /ABSOLUTE/HOME/.taskmem/adapters/codex-stop-check.sh" }] }]
  }
}
```

Codex tracks per-hook trust hashes in `config.toml` under `[hooks.state]`. Newly added hooks require one interactive approval the next time Codex starts; headless automation can pass `--dangerously-bypass-hook-trust` only when the hook source is already vetted.

## Hermes

Add to `~/.hermes/config.yaml`:

```yaml
hooks:
  pre_llm_call:
    - command: /usr/bin/env node /ABSOLUTE/HOME/.taskmem/adapters/hermes-first-turn.mjs
      timeout: 10
  pre_verify:
    - command: /usr/bin/env node /ABSOLUTE/HOME/.taskmem/adapters/hermes-pre-verify.mjs
      timeout: 10
```

**The command string must byte-match the entry in `~/.hermes/shell-hooks-allowlist.json`** — Hermes matches `(event, command)` as literal strings and silently skips unmatched hooks at registration. Do not use `$HOME` or `~` in the config if the allowlist stores the expanded path. Approve hooks once at a TTY prompt (or `--accept-hooks`), then verify with:

```bash
hermes hooks list
hermes hooks doctor
```

Hermes gateway sessions (chat platforms) usually run with a cwd outside any project, so session-start injection intentionally does not trigger there; use the manual adapter or handoff flow for cross-project work from chat.

## Verifying

- Claude Code / Codex: `echo '{"cwd":"/path/to/project"}' | bash ~/.taskmem/adapters/claude-session-start.sh` should print a `hookSpecificOutput` JSON with `[taskmem]` context.
- Hermes: `hermes hooks test pre_llm_call` from inside a project directory.
- Stop guard: touch a file in a TaskMem project, then pipe `{"cwd":"/path/to/project"}` into `adapters/claude-stop-check.sh`; it should emit a block decision naming the file and the exact `--held` value.
