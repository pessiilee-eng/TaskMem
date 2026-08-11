import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { AGENT_MODES, CONTROLLERS, READ_COMPAT_AGENT_MODES } from '../lib/core.mjs';

const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
const init = join(candidate, 'bin', 'taskmem-init.mjs');
const cli = name => join(candidate, 'bin', `taskmem-${name}.mjs`);

function initialize(root, controller, agentMode) {
  return spawnSync(process.execPath, [
    init,
    '--root', root,
    '--project-name', 'Public Fixture',
    '--goal', 'Verify the public controller and agent-mode contract',
    '--agent-mode', agentMode,
    '--controller', controller,
    '--stage', 'fixture',
    '--next-step', 'Read back the initialized state',
    '--json',
  ], { encoding: 'utf8' });
}

function runCli(name, args) {
  return spawnSync(process.execPath, [cli(name), ...args], { encoding: 'utf8' });
}

function createLegacyMultiFixture() {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-legacy-v3-'));
  const root = join(parent, 'legacy-multi');
  mkdirSync(root);
  const initialized = initialize(root, 'codex', 'single');
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);

  const taskmem = join(root, '.taskmem');
  const statePath = join(taskmem, 'STATE.md');
  const readyPath = join(taskmem, 'READY');
  const state = readFileSync(statePath, 'utf8');
  const legacyState = state.replace('agent_mode: "single"', 'agent_mode: "multi"');
  assert.notEqual(legacyState, state, 'fixture must change agent_mode to legacy multi');
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  ready.state_sha256 = createHash('sha256').update(legacyState).digest('hex');
  writeFileSync(statePath, legacyState);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);

  return { parent, root, taskmem, statePath, readyPath };
}

test('public mode exports distinguish v3 writes from legacy reads', () => {
  assert.deepEqual(AGENT_MODES, new Set(['single', 'multi-light', 'multi-heavy', 'ultracode']));
  assert.deepEqual(READ_COMPAT_AGENT_MODES, new Set([...AGENT_MODES, 'multi']));
  assert.deepEqual(CONTROLLERS, new Set(['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work', 'workbuddy']));
});

test('every public mode initializes for every supported controller', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-mode-'));
  try {
    for (const agentMode of AGENT_MODES) {
      for (const controller of CONTROLLERS) {
        const root = join(parent, `${agentMode}-${controller}`);
        mkdirSync(root);
        const result = initialize(root, controller, agentMode);
        assert.equal(result.status, 0, result.stderr || result.stdout);
        const facts = JSON.parse(result.stdout);
        assert.equal(facts.agent_mode, agentMode);
        assert.equal(facts.controller, controller);
      }
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('legacy multi is rejected for v3 initialization without creating TaskMem', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-legacy-mode-'));
  const root = join(parent, 'legacy-multi');
  try {
    mkdirSync(root);
    const result = initialize(root, 'codex', 'multi');
    assert.equal(result.status, 1);
    assert.match(`${result.stdout}\n${result.stderr}`, /Invalid agent_mode: multi/);
    assert.equal(existsSync(join(root, '.taskmem')), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('checksum-valid legacy multi v3 state remains validate and resume compatible', () => {
  const fixture = createLegacyMultiFixture();
  try {
    const validated = runCli('validate', ['--root', fixture.root, '--json']);
    assert.equal(validated.status, 0, validated.stderr || validated.stdout);
    assert.equal(JSON.parse(validated.stdout).valid, true);

    const resumed = runCli('resume', ['--root', fixture.root, '--json']);
    assert.equal(resumed.status, 0, resumed.stderr || resumed.stdout);
    assert.equal(JSON.parse(resumed.stdout).agent_mode, 'multi');
  } finally {
    rmSync(fixture.parent, { recursive: true, force: true });
  }
});

test('legacy multi v3 state rejects a public-mode checkpoint override without mutation', () => {
  const fixture = createLegacyMultiFixture();
  try {
    const resumed = runCli('resume', ['--root', fixture.root, '--json']);
    assert.equal(resumed.status, 0, resumed.stderr || resumed.stdout);
    const held = JSON.parse(resumed.stdout).updated_at;
    const stateBefore = readFileSync(fixture.statePath, 'utf8');
    const readyBefore = readFileSync(fixture.readyPath, 'utf8');

    const checkpoint = runCli('log', [
      '--root', fixture.root,
      '--held', held,
      '--reason', 'must not write legacy multi v3 state',
      '--agent', 'codex',
      '--agent-mode', 'single',
      '--json',
    ]);
    assert.equal(checkpoint.status, 1);
    assert.match(`${checkpoint.stdout}\n${checkpoint.stderr}`, /Invalid agent_mode: multi/);
    assert.equal(readFileSync(fixture.statePath, 'utf8'), stateBefore);
    assert.equal(readFileSync(fixture.readyPath, 'utf8'), readyBefore);
  } finally {
    rmSync(fixture.parent, { recursive: true, force: true });
  }
});

test('legacy multi v3 state rejects a public-mode handoff override without artifacts', () => {
  const fixture = createLegacyMultiFixture();
  try {
    const resumed = runCli('resume', ['--root', fixture.root, '--json']);
    assert.equal(resumed.status, 0, resumed.stderr || resumed.stdout);
    const held = JSON.parse(resumed.stdout).updated_at;
    const stateBefore = readFileSync(fixture.statePath, 'utf8');
    const readyBefore = readFileSync(fixture.readyPath, 'utf8');

    const handoff = runCli('handoff', [
      '--root', fixture.root,
      '--held', held,
      '--module', 'M1-legacy',
      '--task-id', 'T-legacy-multi',
      '--title', 'Reject legacy multi handoff write',
      '--goal', 'Prove legacy multi cannot enter a v3 write',
      '--agent-mode', 'single',
      '--controller', 'codex',
      '--stage', 'verification',
      '--next-step', 'Confirm no write artifacts exist',
      '--source-session', 'fixture://legacy-multi',
      '--agent', 'codex',
      '--json',
    ]);
    assert.equal(handoff.status, 1);
    assert.match(`${handoff.stdout}\n${handoff.stderr}`, /Invalid agent_mode: multi/);
    assert.equal(readFileSync(fixture.statePath, 'utf8'), stateBefore);
    assert.equal(readFileSync(fixture.readyPath, 'utf8'), readyBefore);
    assert.equal(existsSync(join(fixture.taskmem, 'modules', 'M1-legacy')), false);
  } finally {
    rmSync(fixture.parent, { recursive: true, force: true });
  }
});
