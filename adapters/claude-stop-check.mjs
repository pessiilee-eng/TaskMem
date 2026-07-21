#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const EXCLUDED_DIRECTORIES = new Set(['.git', '.taskmem', '.claude', 'node_modules']);
const MAX_CANDIDATES = 10_000;
const MAX_NEWER = 5;

function findProject(start) {
  const supplied = resolve(start || process.cwd());
  const entry = lstatSync(supplied);
  if (entry.isSymbolicLink() || !entry.isDirectory()) return null;
  let current = realpathSync(supplied);
  while (true) {
    if (existsSync(join(current, '.taskmem', 'STATE.md'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function safeFile(root, name) {
  if (!name || name.endsWith('.bak')) return null;
  const path = resolve(root, name);
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  try {
    const entry = lstatSync(path);
    return !entry.isSymbolicLink() && entry.isFile() ? { path, name: rel } : null;
  } catch { return null; }
}

function gitCandidates(root) {
  const child = spawnSync('git', ['-C', root, 'ls-files', '-mo', '--exclude-standard', '-z'], {
    encoding: 'utf8', timeout: 1_000, maxBuffer: 1024 * 1024,
  });
  if (child.status !== 0 || typeof child.stdout !== 'string') return null;
  return child.stdout.split('\0').filter(Boolean).slice(0, MAX_CANDIDATES);
}

function walkCandidates(root) {
  const names = [];
  const pending = [{ path: root, prefix: '' }];
  let inspected = 0;
  while (pending.length && names.length < MAX_CANDIDATES && inspected < MAX_CANDIDATES) {
    const current = pending.pop();
    let entries;
    try { entries = readdirSync(current.path, { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      inspected += 1;
      if (inspected > MAX_CANDIDATES) break;
      const name = current.prefix ? join(current.prefix, entry.name) : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!EXCLUDED_DIRECTORIES.has(entry.name)) pending.push({ path: join(current.path, entry.name), prefix: name });
      } else if (entry.isFile() && !entry.name.endsWith('.bak')) names.push(name);
    }
  }
  return names;
}

function newerFiles(root, statePath) {
  const stateTime = statSync(statePath).mtimeMs;
  const candidates = gitCandidates(root) ?? walkCandidates(root);
  const newer = [];
  for (const name of candidates) {
    const file = safeFile(root, name);
    if (!file || file.name.split(sep).some(part => EXCLUDED_DIRECTORIES.has(part))) continue;
    if (statSync(file.path).mtimeMs > stateTime) newer.push(file.name);
    if (newer.length >= MAX_NEWER) break;
  }
  return newer;
}

try {
  const input = readFileSync(0, 'utf8').trim();
  const payload = input ? JSON.parse(input) : {};
  if (!payload.stop_hook_active) {
    const root = findProject(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    if (root) {
      const newer = newerFiles(root, join(root, '.taskmem', 'STATE.md'));
      if (newer.length) {
        const response = {
          decision: 'block',
          reason: `[taskmem] Checkpoint required for newer files (${newer.join(', ')} …). Run: taskmem checkpoint --held <updated_at> --reason <checkpoint>.`,
        };
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }
  }
} catch {
  // Stop checks are soft guards and silently decline when their bounded inspection cannot complete.
}
