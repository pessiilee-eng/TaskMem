#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { recoveryEnvelope, resumeProject } from '../lib/core.mjs';

function findProject(start) {
  let current = resolve(start || process.cwd());
  while (true) {
    if (existsSync(join(current, '.taskmem'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

let payload = {};
try {
  const input = readFileSync(0, 'utf8').trim();
  if (input) payload = JSON.parse(input);
} catch {
  process.exit(0);
}

const sessionId = String(payload.session_id || 'unknown-session');
const root = findProject(payload.cwd || process.cwd());
if (!root) process.exit(0);

let summary;
try {
  summary = resumeProject(root, 'hermes');
} catch {
  process.exit(0);
}

function usableRuntime(path) {
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const entry = lstatSync(path);
    return !entry.isSymbolicLink() && entry.isDirectory() ? path : null;
  } catch { return null; }
}

const fallback = join(tmpdir(), `taskmem-hermes-first-turn-${process.getuid?.() ?? 'user'}`);
const runtime = (process.env.TASKMEM_RUNTIME_DIR ? usableRuntime(process.env.TASKMEM_RUNTIME_DIR) : null) || usableRuntime(fallback);
if (!runtime) process.exit(0);
const marker = join(runtime, createHash('sha256').update(sessionId).digest('hex'));
try {
  const fd = openSync(marker, 'wx', 0o600);
  closeSync(fd);
} catch (error) {
  if (error.code === 'EEXIST') process.exit(0);
  throw error;
}

let envelope;
try {
  envelope = recoveryEnvelope(summary);
} catch {
  process.exit(0);
}
const context = `[taskmem] ${JSON.stringify(envelope)}`;
process.stdout.write(`${JSON.stringify({ context })}\n`);
