#!/bin/bash
# Claude Code Stop thin adapter over the shared checkpoint guard.
taskmem_home="${TASKMEM_HOME:-$HOME/.taskmem}"
exec bash "$taskmem_home/adapters/stop-check.sh"
