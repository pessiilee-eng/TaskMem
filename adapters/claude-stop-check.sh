#!/bin/bash
# Claude Code Stop thin adapter: retain the soft checkpoint guard while pointing writes at the shared core.
input=$(cat 2>/dev/null)
case "$input" in
  *'"stop_hook_active":true'*|*'"stop_hook_active": true'*) exit 0;;
esac

d="${CLAUDE_PROJECT_DIR:-$PWD}"
[ -d "$d" ] || exit 0
d=$(cd "$d" 2>/dev/null && pwd -P) || exit 0
while [ "$d" != "/" ] && [ ! -f "$d/.taskmem/STATE.md" ]; do d=$(dirname "$d"); done
s="$d/.taskmem/STATE.md"
[ -f "$s" ] || exit 0

sm=$(stat -f %m "$s" 2>/dev/null || stat -c %Y "$s" 2>/dev/null) || exit 0
newer=""; n=0
if git -C "$d" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in .taskmem/*|.claude/*|*.bak*) continue;; esac
    [ -f "$d/$f" ] || continue
    fm=$(stat -f %m "$d/$f" 2>/dev/null || stat -c %Y "$d/$f" 2>/dev/null) || continue
    if [ "$fm" -gt "$sm" ]; then newer="$newer$f "; n=$((n+1)); [ "$n" -ge 5 ] && break; fi
  done <<EOF
$(git -C "$d" ls-files -mo --exclude-standard 2>/dev/null)
EOF
else
  newer=$(find "$d" -type f -newer "$s" -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/.taskmem/*' -not -path '*/.claude/*' 2>/dev/null | head -5 | tr '\n' ' ')
fi

[ -z "$newer" ] && exit 0
taskmem_home="${TASKMEM_HOME:-$HOME/.taskmem}"
printf '%s' "$newer" | /usr/bin/env node "$taskmem_home/adapters/claude-stop-response.mjs"
