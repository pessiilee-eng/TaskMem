#!/bin/bash
# Claude Code SessionStart thin adapter over the shared context emitter.
taskmem_home="${TASKMEM_HOME:-$HOME/.taskmem}"
exec /usr/bin/env node "$taskmem_home/adapters/session-start-context.mjs" claude_code
