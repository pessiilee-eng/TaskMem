import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
const init = join(candidate, 'bin', 'taskmem-init.mjs');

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

test('canonical multi mode initializes for all supported controllers', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-mode-'));
  try {
    for (const controller of ['codex', 'claude_code', 'hermes']) {
      const root = join(parent, controller);
      mkdirSync(root);
      const result = initialize(root, controller, 'multi');
      assert.equal(result.status, 0, result.stderr || result.stdout);
      const facts = JSON.parse(result.stdout);
      assert.equal(facts.agent_mode, 'multi');
      assert.equal(facts.controller, controller);
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('legacy granular modes are read-compatible but rejected for new projects', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-legacy-mode-'));
  try {
    for (const agentMode of ['multi-light', 'multi-heavy', 'ultracode']) {
      const root = join(parent, agentMode);
      mkdirSync(root);
      const result = initialize(root, 'codex', agentMode);
      assert.equal(result.status, 1);
      assert.match(`${result.stdout}\n${result.stderr}`, /Invalid agent_mode/);
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
