#!/usr/bin/env node
// Hermes pre_verify hook: mirror of the Claude Code / Codex Stop checkpoint
// guard. When a coding turn changed files after the last STATE.md write,
// ask the model to write a TaskMem checkpoint before finishing.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

let payload = {};
try {
  const input = readFileSync(0, 'utf8').trim();
  if (input) payload = JSON.parse(input);
} catch {
  process.exit(0);
}

const extra = payload.extra || {};
// Only nag once per turn: attempt > 0 means the model already got a follow-up.
if (Number(extra.attempt || 0) > 0) process.exit(0);
const changed = Array.isArray(extra.changed_paths) ? extra.changed_paths : [];
if (!changed.length) process.exit(0);

const start = payload.cwd || process.cwd();
let root = resolve(String(start));
while (root !== '/' && !existsSync(join(root, '.taskmem', 'STATE.md'))) root = dirname(root);
const statePath = join(root, '.taskmem', 'STATE.md');
if (!existsSync(statePath)) process.exit(0);

const stateMtime = statSync(statePath).mtimeMs;
const offenders = [];
for (const rel of changed) {
  const path = isAbsolute(rel) ? rel : join(start, rel);
  if (path.includes('/.taskmem/') || path.includes('/.claude/')) continue;
  try {
    if (statSync(path).mtimeMs > stateMtime) offenders.push(rel);
  } catch { /* deleted or unreadable — skip */ }
  if (offenders.length >= 5) break;
}
if (!offenders.length) process.exit(0);

let held = '<updated_at>';
try {
  const match = readFileSync(statePath, 'utf8').match(/^updated_at:\s*(.+)$/m);
  if (match) held = match[1].trim().replace(/^["']|["']$/g, '');
} catch { /* keep placeholder */ }

const message = `[taskmem] Checkpoint required before finishing (changed: ${offenders.join(', ')}). Run: taskmem checkpoint --root ${root} --held ${held} --reason "<what changed and next>" --agent hermes --json`;
process.stdout.write(`${JSON.stringify({ action: 'continue', message })}\n`);
