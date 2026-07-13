#!/bin/bash
# Claude Code SessionStart thin adapter: discover the project, then ask the shared core to resume it.
d="${CLAUDE_PROJECT_DIR:-$PWD}"
[ -d "$d" ] || exit 0
d=$(cd "$d" 2>/dev/null && pwd -P) || exit 0
while [ "$d" != "/" ] && [ ! -d "$d/.taskmem" ]; do d=$(dirname "$d"); done
[ -d "$d/.taskmem" ] || exit 0
taskmem_home="${TASKMEM_HOME:-$HOME/.taskmem}"
exec /usr/bin/env node "$taskmem_home/adapters/claude-code.mjs" resume --root "$d" --envelope --optional --json
