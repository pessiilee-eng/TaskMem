#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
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
const start = payload.cwd || process.cwd();

function findUp(from, marker) {
  let current = resolve(from);
  while (true) {
    if (existsSync(join(current, marker))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function onceMarker(key) {
  const runtime = process.env.TASKMEM_RUNTIME_DIR || join(tmpdir(), `taskmem-hermes-first-turn-${process.getuid?.() ?? 'user'}`);
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const marker = join(runtime, createHash('sha256').update(`${sessionId}\0${key}`).digest('hex'));
  try {
    const fd = openSync(marker, 'wx');
    closeSync(fd);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

const root = findProject(start);
if (root) {
  let summary;
  try {
    summary = resumeProject(root, 'hermes');
  } catch {
    process.exit(0);
  }
  if (!onceMarker(root)) process.exit(0);
  let envelope;
  try {
    envelope = recoveryEnvelope(summary);
  } catch {
    process.exit(0);
  }
  const context = `[taskmem] ${JSON.stringify(envelope)}`;
  process.stdout.write(`${JSON.stringify({ context })}\n`);
  process.exit(0);
}

const gitRoot = findUp(start, '.git');
if (gitRoot && gitRoot !== process.env.HOME) {
  if (!onceMarker(`bare:${gitRoot}`)) process.exit(0);
  const context = '[taskmem] This project has no .taskmem/. Before the first substantive change, proactively propose TaskMem initialization to the user (confirm project fields once, then run taskmem init, taskmem validate, and the resume adapter). If the user declines, do not ask again this session.';
  process.stdout.write(`${JSON.stringify({ context })}\n`);
}
