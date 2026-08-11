import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const core = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const cli = join(core, 'bin', 'taskmem.mjs');
const adapter = name => join(core, 'adapters', `${name}.mjs`);
const roots = [];

function run(script, args = [], options = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
  });
  return { ...result, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function json(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function project(name, controller = 'codex') {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-controller-transfer-'));
  roots.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  json(run(cli, [
    'init', '--root', root, '--project-name', 'Controller Transfer Fixture',
    '--goal', 'Protect one cooperative metadata writer', '--agent-mode', 'multi-light',
    '--controller', controller, '--stage', 'implementation', '--next-step', 'Write tests', '--json',
  ]));
  return root;
}

function snapshot(root) {
  const tm = join(root, '.taskmem');
  return {
    state: readFileSync(join(tm, 'STATE.md'), 'utf8'),
    ready: readFileSync(join(tm, 'READY'), 'utf8'),
  };
}

function held(root) {
  return json(run(cli, ['log', '--root', root, '--check', '--json'])).updated_at;
}

function taskArgs(root, stamp, overrides = {}) {
  const values = {
    root,
    held: stamp,
    module: 'M1-controller',
    'task-id': 'T-transfer',
    title: 'Transfer controller ownership',
    goal: 'Make TaskMem writer ownership explicit',
    'agent-mode': 'multi-light',
    controller: 'codex',
    stage: 'implementation',
    'next-step': 'Verify transfer',
    'source-session': 'codex://source-session',
    verification: 'node --test tests/controller-transfer.test.mjs',
    agent: 'codex',
    ...overrides,
  };
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`--${key}`, value]).concat('--json');
}

function transferArgs(root, stamp, overrides = {}) {
  const values = { root, held: stamp, from: 'codex', to: 'hermes', reason: 'Cooperative controller transfer', ...overrides };
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`--${key}`, value]).concat('--json');
}

test.after(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

test('v3 checkpoint requires its current controller and cannot change controller ownership', () => {
  const root = project('checkpoint');
  const before = snapshot(root);
  for (const args of [
    ['log', '--root', root, '--held', held(root), '--reason', 'missing writer', '--json'],
    ['log', '--root', root, '--held', held(root), '--reason', 'wrong writer', '--agent', 'hermes', '--json'],
  ]) {
    const result = run(cli, args);
    assert.equal(result.status, 1);
    assert.match(`${result.stdout}\n${result.stderr}`, /current controller: codex/i);
    assert.deepEqual(snapshot(root), before);
  }

  const result = json(run(cli, [
    'log', '--root', root, '--held', held(root), '--reason', 'schedule another agent', '--agent', 'codex',
    '--next-agent', 'hermes', '--controller', 'hermes', '--owner-agent', 'hermes', '--json',
  ]));
  assert.equal(result.controller, 'codex');
  const state = json(run(cli, ['resume', '--root', root, '--json']));
  assert.equal(state.controller, 'codex');
  const raw = readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8');
  assert.match(raw, /next_agent: "hermes"/);
  assert.match(raw, /owner_agent: "codex"/);

  const afterSchedule = snapshot(root);
  const scheduledWriter = run(cli, ['log', '--root', root, '--held', held(root), '--reason', 'scheduled writer is not owner', '--agent', 'hermes', '--json']);
  assert.equal(scheduledWriter.status, 1);
  assert.match(`${scheduledWriter.stdout}\n${scheduledWriter.stderr}`, /current controller: codex/i);
  assert.deepEqual(snapshot(root), afterSchedule);
  assert.equal(existsSync(join(root, '.taskmem', 'conflicts.log')), false);
  assert.equal(existsSync(join(root, '.taskmem', '.write-lock')), false);
});

test('v3 stale checkpoints reject a wrong writer before CAS without any project mutation', () => {
  const root = project('stale-wrong-writer');
  const before = snapshot(root);
  const result = run(cli, ['log', '--root', root, '--held', 'stale-held', '--reason', 'spoof stale writer', '--agent', 'hermes', '--json']);
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}\n${result.stderr}`, /current controller: codex/i);
  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(join(root, '.taskmem', 'conflicts.log')), false);
  assert.equal(existsSync(join(root, '.taskmem', '.write-lock')), false);
});

test('transferController is exported and transfer atomically moves v3 writing authority', async () => {
  const { transferController } = await import('../lib/core.mjs');
  assert.equal(typeof transferController, 'function');
  const root = project('transfer');
  const result = transferController({ root, held: held(root), from: 'codex', to: 'hermes', reason: 'Controller handoff' });
  assert.equal(result.controller, 'hermes');
  const state = json(run(cli, ['resume', '--root', root, '--json']));
  assert.equal(state.controller, 'hermes');
  assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), /owner_agent: "hermes"/);
  assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), /next_agent: "hermes"/);
  assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), /last_write_agent: "codex"/);
  assert.equal(existsSync(join(root, '.taskmem', '.write-lock')), false);

  const oldWriter = run(cli, ['log', '--root', root, '--held', state.updated_at, '--reason', 'old writer', '--agent', 'codex', '--json']);
  assert.equal(oldWriter.status, 1);
  assert.match(`${oldWriter.stdout}\n${oldWriter.stderr}`, /current controller: hermes/i);
  assert.equal(json(run(cli, ['log', '--root', root, '--held', state.updated_at, '--reason', 'new writer', '--agent', 'hermes', '--json'])).controller, 'hermes');
});

test('transfer rejects invalid input, stale CAS, injected failure, and legacy v2 without mutation or a lock', () => {
  const root = project('transfer-failures');
  const before = snapshot(root);
  for (const args of [
    transferArgs(root, undefined),
    transferArgs(root, held(root), { from: undefined }),
    transferArgs(root, held(root), { to: undefined }),
    transferArgs(root, held(root), { to: 'unknown' }),
    transferArgs(root, held(root), { reason: '' }),
    transferArgs(root, held(root), { from: 'hermes' }),
    transferArgs(root, 'stale-held'),
  ]) {
    const result = run(cli, ['transfer-controller', ...args]);
    assert.notEqual(result.status, 0);
    assert.deepEqual(snapshot(root), before);
    assert.equal(existsSync(join(root, '.taskmem', '.write-lock')), false);
  }
  const injected = run(cli, ['transfer-controller', ...transferArgs(root, held(root))], { env: { TASKMEM_TRANSFER_FAILPOINT: 'after-checkpoint' } });
  assert.equal(injected.status, 4);
  assert.deepEqual(snapshot(root), before);
  assert.equal(existsSync(join(root, '.taskmem', '.write-lock')), false);

  const parent = mkdtempSync(join(tmpdir(), 'taskmem-controller-transfer-v2-'));
  roots.push(parent);
  const v2 = join(parent, 'v2');
  mkdirSync(join(v2, '.taskmem', 'modules'), { recursive: true });
  writeFileSync(join(v2, '.taskmem', 'ROADMAP.md'), '# ROADMAP\n');
  writeFileSync(join(v2, '.taskmem', 'PROTOCOL.md'), '# v2\n');
  writeFileSync(join(v2, '.taskmem', 'STATE.md'), `---\nTASKMEM_VERSION: "2.1"\nproject_id: v2\nrepo_root: ${v2}\nupdated_at: "2026-07-01T00:00:00.000Z"\nactive_module: ""\nactive_task: ""\nstatus: idle\nowner_agent: codex\nnext_agent: codex\nlast_write_agent: codex\nlast_write_reason: old\npaused: false\npause_reason: ""\n---\n# STATE\n`);
  const v2State = readFileSync(join(v2, '.taskmem', 'STATE.md'), 'utf8');
  const v2Checkpoint = run(cli, ['log', '--root', v2, '--held', 'stale-held', '--reason', 'v2 stale checkpoint', '--json']);
  assert.equal(v2Checkpoint.status, 3);
  assert.match(`${v2Checkpoint.stdout}\n${v2Checkpoint.stderr}`, /compare-before-write conflict; STATE was not changed/);
  assert.doesNotMatch(`${v2Checkpoint.stdout}\n${v2Checkpoint.stderr}`, /current controller|undefined/);
  assert.equal(readFileSync(join(v2, '.taskmem', 'STATE.md'), 'utf8'), v2State);
  const v2Result = run(cli, ['transfer-controller', ...transferArgs(v2, '2026-07-01T00:00:00.000Z')]);
  assert.equal(v2Result.status, 1);
  assert.equal(readFileSync(join(v2, '.taskmem', 'STATE.md'), 'utf8'), v2State);
});

test('v3 handoff requires its source writer and preserves destination ownership without implicit transfer', () => {
  const root = project('handoff');
  const before = snapshot(root);
  const wrongWriter = run(cli, ['handoff', ...taskArgs(root, held(root), { agent: 'hermes' })]);
  assert.equal(wrongWriter.status, 1);
  assert.match(`${wrongWriter.stdout}\n${wrongWriter.stderr}`, /current controller: codex/i);
  assert.deepEqual(snapshot(root), before);
  assert.equal(statSync(join(root, '.taskmem', 'modules', 'M1-controller'), { throwIfNoEntry: false }), undefined);

  const wrongOwner = run(cli, ['handoff', ...taskArgs(root, held(root), { controller: 'hermes' })]);
  assert.equal(wrongOwner.status, 1);
  assert.match(`${wrongOwner.stdout}\n${wrongOwner.stderr}`, /already equal current controller: codex/i);
  assert.deepEqual(snapshot(root), before);

  const handed = json(run(cli, ['handoff', ...taskArgs(root, held(root))]));
  assert.equal(handed.handoff_complete, true);
  const raw = readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8');
  assert.match(raw, /owner_agent: "codex"/);
  assert.match(raw, /last_write_agent: "codex"/);
});

test('adapters append their own writer identity for writes but preserve read-only resume', () => {
  const root = project('adapters');
  for (const name of ['codex', 'claude-code', 'hermes', 'qoder', 'qoder-work', 'workbuddy']) {
    const resumed = json(run(adapter(name), ['resume', '--root', root, '--json']));
    assert.equal(resumed.controller, 'codex');
  }
  const logged = json(run(adapter('codex'), ['log', '--root', root, '--held', held(root), '--reason', 'adapter writer', '--agent', 'hermes', '--json']));
  assert.equal(logged.controller, 'codex');
  assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), /last_write_agent: "codex"/);
  const transferred = json(run(adapter('codex'), ['transfer-controller', ...transferArgs(root, held(root), { from: 'hermes' }), '--json']));
  assert.equal(transferred.controller, 'hermes');
});

test('each controller adapter overrides a spoofed writer identity with its canonical controller name', () => {
  for (const [script, controller] of [
    ['codex', 'codex'], ['claude-code', 'claude_code'], ['hermes', 'hermes'],
    ['qoder', 'qoder'], ['qoder-work', 'qoder_work'], ['workbuddy', 'workbuddy'],
  ]) {
    const root = project(`adapter-${controller}`, controller);
    const logged = json(run(adapter(script), [
      'log', '--root', root, '--held', held(root), '--reason', 'adapter canonical identity', '--agent', 'spoofed-writer', '--json',
    ]));
    assert.equal(logged.controller, controller);
    assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), new RegExp(`last_write_agent: "${controller}"`));
  }
});
