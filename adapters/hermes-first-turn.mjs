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

function containedPath(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function darwinTemporaryAlias() {
  if (process.platform !== 'darwin') return null;
  try {
    const lexical = resolve(tmpdir());
    if (!lexical.startsWith('/var/folders/')) return null;
    const physical = realpathSync(lexical);
    if (physical !== `/private${lexical}` || !physical.startsWith('/private/var/folders/')) return null;
    return { lexical, physical };
  } catch { return null; }
}

function physicalRuntimePath(path, exists) {
  const resolved = resolve(path);
  const inspected = exists ? resolved : dirname(resolved);
  const physicalInspected = realpathSync(inspected);
  if (physicalInspected === inspected) return resolved;
  const alias = darwinTemporaryAlias();
  if (!alias || !containedPath(alias.lexical, inspected)) return null;
  const suffix = relative(alias.lexical, inspected);
  const expected = suffix ? join(alias.physical, suffix) : alias.physical;
  if (physicalInspected !== expected) return null;
  return exists ? physicalInspected : join(physicalInspected, resolved.slice(dirname(resolved).length + 1));
}

function trustedDirectoryChain(path) {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const filesystemRoot = parse(path).root;
  const parts = relative(filesystemRoot, path).split(sep).filter(Boolean);
  let current = filesystemRoot;
  for (let index = -1; index < parts.length; index += 1) {
    if (index >= 0) current = join(current, parts[index]);
    const entry = lstatSync(current);
    if (entry.isSymbolicLink() || !entry.isDirectory()) return false;
    if (entry.uid !== 0 && entry.uid !== uid) return false;
    if ((entry.mode & 0o022) !== 0 && (entry.mode & 0o1000) === 0) return false;
  }
  return realpathSync(path) === path;
}

function inspectPrivateRuntime(path) {
  if (!trustedDirectoryChain(path)) return null;
  const entry = lstatSync(path);
  const uid = process.getuid?.();
  if (uid === undefined || entry.uid !== uid || (entry.mode & 0o777) !== 0o700) return null;
  return { path, dev: entry.dev, ino: entry.ino, uid: entry.uid, mode: entry.mode & 0o777 };
}

function exactPrivateRuntime(path) {
  try {
    if (typeof path !== 'string' || !isAbsolute(path)) return null;
    const resolved = resolve(path);
    if (resolved !== path) return null;
    const exists = existsSync(resolved);
    const physical = physicalRuntimePath(resolved, exists);
    if (!physical) return null;
    if (exists) {
      const suppliedEntry = lstatSync(resolved);
      if (suppliedEntry.isSymbolicLink() || !suppliedEntry.isDirectory()) return null;
    } else {
      const parent = dirname(physical);
      if (!trustedDirectoryChain(parent)) return null;
      mkdirSync(physical, { mode: 0o700 });
    }
    return inspectPrivateRuntime(physical);
  } catch { return null; }
}

let runtime = null;
if (process.env.TASKMEM_RUNTIME_DIR) runtime = exactPrivateRuntime(process.env.TASKMEM_RUNTIME_DIR);
else {
  try {
    const fallback = join(resolve(tmpdir()), `taskmem-hermes-first-turn-${process.getuid?.() ?? 'user'}`);
    runtime = exactPrivateRuntime(fallback);
  } catch { process.exit(0); }
}
if (!runtime) process.exit(0);
let reboundRuntime;
try { reboundRuntime = inspectPrivateRuntime(runtime.path); }
catch { process.exit(0); }
if (!reboundRuntime || reboundRuntime.dev !== runtime.dev || reboundRuntime.ino !== runtime.ino
  || reboundRuntime.uid !== runtime.uid || reboundRuntime.mode !== runtime.mode) process.exit(0);
const marker = join(runtime.path, createHash('sha256').update(sessionId).digest('hex'));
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
