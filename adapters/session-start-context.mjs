#!/usr/bin/env node
// Shared SessionStart context emitter for Claude Code and Codex hooks.
// stdin: hook JSON payload (cwd, session_id). argv[2]: adapter name.
// Prints hookSpecificOutput.additionalContext JSON (accepted by both
// Claude Code and Codex SessionStart hooks), or nothing.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { recoveryEnvelope, resumeProject } from '../lib/core.mjs';

const adapter = process.argv[2] || 'claude_code';

function findUp(start, marker) {
  let current = resolve(start || process.cwd());
  while (true) {
    if (existsSync(join(current, marker))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

let payload = {};
try {
  const input = readFileSync(0, 'utf8').trim();
  if (input) payload = JSON.parse(input);
} catch { payload = {}; }

const start = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();

function emit(context) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  })}\n`);
}

const root = findUp(start, '.taskmem');
if (root) {
  let envelope;
  try {
    envelope = recoveryEnvelope(resumeProject(root, adapter));
  } catch {
    process.exit(0);
  }
  emit(`[taskmem] ${JSON.stringify(envelope)}`);
  process.exit(0);
}

const gitRoot = findUp(start, '.git');
if (gitRoot && gitRoot !== process.env.HOME) {
  emit('[taskmem] This project has no .taskmem/. Before the first substantive change, proactively propose TaskMem initialization to the user (confirm project fields once, then run taskmem init, taskmem validate, and the resume adapter). If the user declines, do not ask again this session.');
}
