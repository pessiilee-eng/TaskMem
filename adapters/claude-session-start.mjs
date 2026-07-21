#!/usr/bin/env node
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { recoveryEnvelope, resumeProject } from '../lib/core.mjs';

function findProject(start) {
  const supplied = resolve(start || process.cwd());
  const entry = lstatSync(supplied);
  if (entry.isSymbolicLink() || !entry.isDirectory()) return null;
  let current = realpathSync(supplied);
  while (true) {
    if (existsSync(join(current, '.taskmem'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

try {
  const root = findProject(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  if (root) {
    const envelope = recoveryEnvelope(resumeProject(root, 'claude_code'));
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
  }
} catch {
  // Automatic context injection is optional and must silently decline unsafe or invalid project data.
}
