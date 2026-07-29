import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resumeProject } from '../lib/core.mjs';

const EXCLUDED_DIRECTORIES = new Set(['.git', '.taskmem', '.claude', '.codex', 'node_modules']);
const MAX_CANDIDATES = 10_000;
const MAX_NEWER = 5;
const runtimeRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export function readStopPayload() {
  const input = readFileSync(0, 'utf8').trim();
  if (!input) return {};
  const payload = JSON.parse(input);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Hook payload must be an object');
  return payload;
}

function startingDirectory(payload, environmentKey) {
  if (typeof payload?.cwd === 'string' && payload.cwd.length > 0) return payload.cwd;
  const fallback = process.env[environmentKey];
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : process.cwd();
}

function findProject(start) {
  const supplied = resolve(start);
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

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

export function stopDecision(payload, { environmentKey, controller, agent }) {
  if (payload.stop_hook_active === true) return null;
  const root = findProject(startingDirectory(payload, environmentKey));
  if (!root) return null;
  const summary = resumeProject(root, controller);
  if (summary.controller !== controller || typeof summary.updated_at !== 'string' || !summary.updated_at) return null;
  const newer = newerFiles(root, join(root, '.taskmem', 'STATE.md'));
  if (!newer.length) return null;
  const command = [
    'node',
    shellQuote(join(runtimeRoot, 'bin', 'taskmem-log.mjs')),
    '--root', shellQuote(root),
    '--held', shellQuote(summary.updated_at),
    '--reason', shellQuote('<checkpoint reason>'),
    '--agent', agent,
    '--json',
  ].join(' ');
  return {
    decision: 'block',
    reason: `[taskmem] Checkpoint required for newer files (${newer.join(', ')}). Run: ${command}`,
  };
}
