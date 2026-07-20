import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexIntegration } from '../../lib/integrations/codex.mjs';
import { detectIntegrations, integrationDrivers } from '../../lib/integrations/index.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem',
  taskmemHome: '/home/dev/.taskmem',
  projectParent: '/home/dev/projects',
};

test('registry exposes deterministic pure integration drivers', () => {
  assert.deepEqual(integrationDrivers.map(driver => driver.id), ['codex', 'claude_code', 'hermes']);
  for (const method of ['detect', 'planSetup', 'verify', 'planUninstall']) assert.equal(typeof codexIntegration[method], 'function');
  assert.deepEqual(detectIntegrations({ agents: 'codex,hermes' }).map(driver => driver.id), ['codex', 'hermes']);
  assert.throws(() => detectIntegrations({}), /No supported Agent integrations/);
});

test('Codex plans one managed policy block without writing provider state', () => {
  const fixture = readFileSync(new URL('../fixtures/integrations/codex/AGENTS.md', import.meta.url), 'utf8');
  const plan = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': fixture } });
  assert.deepEqual(plan.targets.map(target => ({ kind: target.kind, target: target.target, owner: target.owner })), [{
    kind: 'markdown-block', target: '/home/dev/.codex/AGENTS.md', owner: 'taskmem-core-v3',
  }]);
  assert.match(plan.targets[0].plan.after, /User rules/);
  assert.equal(plan.writes, false);
  const override = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': '', 'AGENTS.override.md': 'Keep this\n' } });
  assert.equal(override.targets[0].target, '/home/dev/.codex/AGENTS.override.md');
});
