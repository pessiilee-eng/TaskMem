#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { recoveryEnvelope, resumeProject } from '../lib/core.mjs';

const SESSION_ID_LIMIT = 256;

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

const sessionId = payload.session_id;
if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > SESSION_ID_LIMIT
  || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/u.test(sessionId)) process.exit(0);
const root = findProject(payload.cwd || process.cwd());
if (!root) process.exit(0);

let envelope;
try {
  const summary = resumeProject(root, 'hermes');
  envelope = recoveryEnvelope(summary);
} catch {
  process.exit(0);
}

function safeDirectoryChain(path) {
  const filesystemRoot = parse(path).root;
  const parts = relative(filesystemRoot, path).split(sep).filter(Boolean);
  let current = filesystemRoot;
  for (const part of parts) {
    current = join(current, part);
    const entry = lstatSync(current);
    if (entry.isSymbolicLink() || !entry.isDirectory()) return false;
  }
  return realpathSync(path) === path;
}

function physicalRuntimePath(path) {
  const resolved = resolve(path);
  const temporary = resolve(tmpdir());
  const rel = relative(temporary, resolved);
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    return rel ? join(realpathSync(temporary), rel) : realpathSync(temporary);
  }
  return resolved;
}

function exactPrivateRuntime(path) {
  try {
    if (typeof path !== 'string' || !isAbsolute(path)) return null;
    const resolved = resolve(path);
    if (resolved !== path) return null;
    const physical = physicalRuntimePath(resolved);
    if (existsSync(resolved)) {
      const suppliedEntry = lstatSync(resolved);
      if (suppliedEntry.isSymbolicLink() || !suppliedEntry.isDirectory()) return null;
    } else {
      const parent = dirname(physical);
      if (!safeDirectoryChain(parent)) return null;
      mkdirSync(physical, { mode: 0o700 });
    }
    if (!safeDirectoryChain(physical)) return null;
    const entry = lstatSync(physical);
    const uid = process.getuid?.();
    if (uid === undefined || entry.uid !== uid || (entry.mode & 0o777) !== 0o700) return null;
    return physical;
  } catch { return null; }
}

let runtime = null;
if (process.env.TASKMEM_RUNTIME_DIR) runtime = exactPrivateRuntime(process.env.TASKMEM_RUNTIME_DIR);
else {
  try {
    const fallback = join(realpathSync(tmpdir()), `taskmem-hermes-first-turn-${process.getuid?.() ?? 'user'}`);
    runtime = exactPrivateRuntime(fallback);
  } catch { process.exit(0); }
}
if (!runtime) process.exit(0);
const marker = join(runtime, createHash('sha256').update(sessionId).digest('hex'));
try {
  const fd = openSync(marker, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW || 0), 0o600);
  try {
    const entry = fstatSync(fd);
    if (!entry.isFile() || entry.uid !== process.getuid() || (entry.mode & 0o777) !== 0o600 || entry.size !== 0) process.exit(0);
  } finally { closeSync(fd); }
} catch (error) {
  if (error.code === 'EEXIST') {
    try {
      const entry = lstatSync(marker);
      if (!entry.isSymbolicLink() && entry.isFile() && entry.uid === process.getuid()
        && (entry.mode & 0o777) === 0o600 && entry.size === 0) process.exit(0);
    } catch {}
  }
  process.exit(0);
}
const context = `[taskmem] ${JSON.stringify(envelope)}`;
process.stdout.write(`${JSON.stringify({ context })}\n`);
