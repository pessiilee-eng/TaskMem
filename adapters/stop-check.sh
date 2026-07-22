#!/bin/bash
# Shared Stop-hook checkpoint guard for Claude Code and Codex.
# Blocks the stop when project files are newer than .taskmem/STATE.md.
input=$(cat 2>/dev/null)
case "$input" in
  *'"stop_hook_active":true'*|*'"stop_hook_active": true'*) exit 0;;
esac

# Prefer the cwd from the hook payload, then the harness env, then PWD.
cwd=$(printf '%s' "$input" | /usr/bin/env node -e '
try {
  const data = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (data && typeof data.cwd === "string") process.stdout.write(data.cwd);
} catch {}' 2>/dev/null)
d="${cwd:-${CLAUDE_PROJECT_DIR:-$PWD}}"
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
held=$(sed -n 's/^updated_at:[[:space:]]*//p' "$s" | head -1 | tr -d '"' | tr -d "'" | tr -d '\\')
taskmem_home="${TASKMEM_HOME:-$HOME/.taskmem}"
printf '%s' "$newer" | TM_ROOT="$d" TM_HELD="$held" /usr/bin/env node "$taskmem_home/adapters/claude-stop-response.mjs"
