import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { initializeProject, resumeProject } from '../lib/core.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const adapter = name => join(packageRoot, 'adapters', `${name}.mjs`);

function project(controller = 'codex') {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-adapter-identity-'));
  const root = join(parent, 'project');
  mkdirSync(root);
  initializeProject({
    root, 'project-name': 'Adapter Identity', goal: 'Bind every write to its adapter identity',
    'agent-mode': 'single', controller, stage: 'verification', 'next-step': 'Run the adapter',
  });
  return { root, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

function run(name, args) {
  return spawnSync(process.execPath, [adapter(name), ...args], { encoding: 'utf8' });
}

function json(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('all adapters resume a project without transferring controller ownership', () => {
  const fx = project('codex');
  try {
    for (const name of ['codex', 'claude-code', 'hermes', 'qoder', 'qoder-work', 'workbuddy']) {
      const result = json(run(name, ['resume', '--root', fx.root, '--json']));
      assert.equal(result.controller, 'codex');
      assert.equal(result.adapter, name.replaceAll('-', '_'));
    }
    assert.equal(resumeProject(fx.root).controller, 'codex');
  } finally { fx.cleanup(); }
});

for (const [name, controller] of [
  ['codex', 'codex'], ['claude-code', 'claude_code'], ['hermes', 'hermes'],
  ['qoder', 'qoder'], ['qoder-work', 'qoder_work'], ['workbuddy', 'workbuddy'],
]) {
  test(`${name} adapter cannot be spoofed to write as another Agent`, () => {
    const fx = project(controller);
    try {
      const held = resumeProject(fx.root).updated_at;
      json(run(name, [
        'log', '--root', fx.root, '--held', held, '--reason', 'fixed adapter writer',
        '--agent', 'spoofed-agent', '--adapter', 'spoofed-adapter', '--json',
      ]));
      const state = readFileSync(join(fx.root, '.taskmem', 'STATE.md'), 'utf8');
      assert.match(state, new RegExp(`last_write_agent: "${controller}"`));
      assert.doesNotMatch(state, /spoofed-agent|spoofed-adapter/);
    } finally { fx.cleanup(); }
  });
}

test('transfer-controller uses the fixed source adapter identity despite caller spoofing', () => {
  const fx = project('codex');
  try {
    const result = json(run('codex', [
      'transfer-controller', '--root', fx.root, '--held', resumeProject(fx.root).updated_at,
      '--from', 'hermes', '--to', 'claude_code', '--reason', 'explicit transfer', '--json',
    ]));
    assert.equal(result.controller, 'claude_code');
    const state = readFileSync(join(fx.root, '.taskmem', 'STATE.md'), 'utf8');
    assert.match(state, /last_write_agent: "codex"/);
  } finally { fx.cleanup(); }
});
