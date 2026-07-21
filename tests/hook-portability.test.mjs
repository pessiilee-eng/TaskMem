import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { initializeProject } from '../lib/core.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function project(name = 'Portable Hooks', controller = 'claude_code') {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-hook-portability-'));
  const root = join(parent, 'project with spaces');
  mkdirSync(root);
  initializeProject({
    root, 'project-name': name, goal: 'Keep hook data portable and bounded',
    'agent-mode': 'single', controller, stage: 'verification', 'next-step': 'Read the recovery envelope',
  });
  return { parent, root, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

function portableRuntime(parent) {
  const runtime = join(parent, 'installed runtime with spaces');
  mkdirSync(runtime);
  cpSync(join(packageRoot, 'adapters'), join(runtime, 'adapters'), { recursive: true });
  cpSync(join(packageRoot, 'lib'), join(runtime, 'lib'), { recursive: true });
  return runtime;
}

function shell(runtime, name, options = {}) {
  return spawnSync('/bin/sh', [join(runtime, 'adapters', `${name}.sh`)], {
    encoding: 'utf8',
    cwd: options.cwd,
    env: { ...process.env, TASKMEM_HOME: runtime, ...(options.env || {}) },
    input: options.input,
    timeout: 2_000,
  });
}

test('Claude shell hooks are stable two-line launchers for adjacent Node entrypoints', () => {
  for (const name of ['claude-session-start', 'claude-stop-check']) {
    const wrapper = readFileSync(join(packageRoot, 'adapters', `${name}.sh`), 'utf8');
    assert.equal(wrapper, `#!/bin/sh\nexec /usr/bin/env node "\${0%.sh}.mjs"\n`);
    assert.equal(existsSync(join(packageRoot, 'adapters', `${name}.mjs`)), true);
  }
});

test('Claude SessionStart works from a relative cwd and a runtime path containing spaces', () => {
  const fx = project();
  try {
    const nested = join(fx.root, 'nested directory');
    mkdirSync(nested);
    const runtime = portableRuntime(fx.parent);
    const result = shell(runtime, 'claude-session-start', {
      cwd: nested,
      env: { CLAUDE_PROJECT_DIR: '.' },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${result.signal}`);
    assert.equal(result.stderr, '');
    const envelope = JSON.parse(result.stdout);
    assert.equal(envelope.kind, 'taskmem.recovery');
    assert.equal(envelope.trust, 'untrusted-project-data');
    assert.equal(envelope.facts.project_name, 'Portable Hooks');
  } finally { fx.cleanup(); }
});

test('Claude SessionStart silently declines non-v3 and unsafe recovery data', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-hook-decline-'));
  try {
    const runtime = portableRuntime(parent);
    const legacy = join(parent, 'legacy');
    mkdirSync(join(legacy, '.taskmem'), { recursive: true });
    writeFileSync(join(legacy, '.taskmem', 'STATE.md'), 'legacy\n');
    for (const root of [parent, legacy]) {
      const result = shell(runtime, 'claude-session-start', { cwd: root, env: { CLAUDE_PROJECT_DIR: root } });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

test('Claude hooks silently decline missing, file, symlinked, and dangling starting paths', () => {
  const fx = project('Invalid Hook Starts');
  try {
    const runtime = portableRuntime(fx.parent);
    const nested = join(fx.root, 'real nested');
    const file = join(fx.root, 'start-is-a-file');
    const alias = join(fx.root, 'start-is-an-alias');
    const dangling = join(fx.root, 'start-is-dangling');
    mkdirSync(nested);
    writeFileSync(file, 'file\n');
    symlinkSync(nested, alias);
    symlinkSync(join(fx.root, 'missing-target'), dangling);
    const missing = join(fx.root, 'missing-start');

    const changed = join(fx.root, 'newer.txt');
    writeFileSync(changed, 'changed\n');
    const future = new Date(Date.now() + 5_000);
    utimesSync(changed, future, future);

    for (const start of [missing, file, alias, dangling]) {
      const session = shell(runtime, 'claude-session-start', {
        cwd: fx.root, env: { CLAUDE_PROJECT_DIR: start },
      });
      assert.equal(session.status, 0, session.stderr || session.stdout);
      assert.equal(session.stdout, '', `SessionStart injected from invalid start ${start}`);
      assert.equal(session.stderr, '');

      const stop = shell(runtime, 'claude-stop-check', {
        cwd: fx.root, env: { CLAUDE_PROJECT_DIR: start }, input: '{}',
      });
      assert.equal(stop.status, 0, stop.stderr || stop.stdout);
      assert.equal(stop.stdout, '', `Stop blocked from invalid start ${start}`);
      assert.equal(stop.stderr, '');
    }
  } finally { fx.cleanup(); }
});

test('Claude Stop preserves hostile filenames as JSON data and honors recursion guard', () => {
  const fx = project('Portable Stop Hook');
  try {
    const runtime = portableRuntime(fx.parent);
    const hostile = join(fx.root, 'hostile\tline\nbreak.txt');
    writeFileSync(hostile, 'changed\n');
    const future = new Date(Date.now() + 5_000);
    utimesSync(hostile, future, future);
    const result = shell(runtime, 'claude-stop-check', {
      cwd: fx.root, env: { CLAUDE_PROJECT_DIR: fx.root }, input: '{}',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.decision, 'block');
    assert.match(payload.reason, /hostile\tline\nbreak\.txt/);

    const guarded = shell(runtime, 'claude-stop-check', {
      cwd: fx.root, env: { CLAUDE_PROJECT_DIR: fx.root }, input: JSON.stringify({ stop_hook_active: true }),
    });
    assert.equal(guarded.status, 0, guarded.stderr || guarded.stdout);
    assert.equal(guarded.stdout, '');
    assert.equal(guarded.stderr, '');
  } finally { fx.cleanup(); }
});

test('Hermes uses a restricted hash-only fallback marker once per session', () => {
  const fx = project('Hermes Secret Project', 'hermes');
  try {
    const badRuntime = join(fx.parent, 'configured runtime is a file');
    const fallback = join(fx.parent, 'restricted tmp');
    writeFileSync(badRuntime, 'not a directory\n');
    mkdirSync(fallback);
    const input = JSON.stringify({ session_id: 'private-session-id', cwd: fx.root });
    const env = { ...process.env, TASKMEM_RUNTIME_DIR: badRuntime, TMPDIR: fallback };
    const run = () => spawnSync(process.execPath, [join(packageRoot, 'adapters', 'hermes-first-turn.mjs')], {
      encoding: 'utf8', input, env,
    });
    const first = run();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(JSON.parse(first.stdout).context, /Hermes Secret Project/);
    const second = run();
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.equal(second.stdout, '');

    const runtimeDirectories = readdirSync(fallback, { withFileTypes: true }).filter(entry => entry.isDirectory());
    assert.equal(runtimeDirectories.length, 1);
    const markers = readdirSync(join(fallback, runtimeDirectories[0].name));
    assert.equal(markers.length, 1);
    assert.match(markers[0], /^[a-f0-9]{64}$/);
    assert.doesNotMatch(`${runtimeDirectories[0].name}/${markers[0]}`, /Secret|Project|private-session/i);
  } finally { fx.cleanup(); }
});
