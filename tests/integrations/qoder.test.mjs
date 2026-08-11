import test from 'node:test';
import assert from 'node:assert/strict';
import { qoderIntegration } from '../../lib/integrations/qoder.mjs';
import { durableManagedPlan } from '../../lib/managed-files.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem',
  projectParent: '/home/dev/projects', qoderHome: '/home/dev/.qoder',
};

test('Qoder plans exact SessionStart and Stop hooks while preserving unrelated settings', () => {
  const before = '{\n  "theme": "dark"\n}\n';
  const setup = qoderIntegration.planSetup({ ...runtime, files: { 'settings.json': before } });
  assert.equal(setup.provider, 'qoder');
  assert.equal(setup.targets.length, 1);
  assert.equal(setup.targets[0].target, '/home/dev/.qoder/settings.json');
  const next = JSON.parse(setup.targets[0].plan.after);
  assert.equal(next.theme, 'dark');
  assert.deepEqual(next.hooks.SessionStart[0].hooks[0], {
    type: 'command', command: '/usr/bin/env node "$HOME/.taskmem/adapters/qoder-session-start.mjs"', timeout: 10,
  });
  assert.deepEqual(next.hooks.Stop[0].hooks[0], {
    type: 'command', command: '/usr/bin/env node "$HOME/.taskmem/adapters/qoder-stop-check.mjs"', timeout: 10,
  });
});

test('Qoder lifecycle is idempotent, verifies structural provenance, and restores exact bytes', () => {
  const before = '{"unrelated":true}';
  const setup = qoderIntegration.planSetup({ ...runtime, files: { 'settings.json': before } });
  const files = { 'settings.json': setup.targets[0].plan.after };
  const installedPlan = {
    provider: setup.provider,
    targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  assert.equal(qoderIntegration.planSetup({ ...runtime, files }).targets[0].plan.action, 'adopt-managed-json-entries');
  assert.equal(qoderIntegration.verify({ ...runtime, files, installedPlan }).status, 'healthy');
  assert.equal(qoderIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[0].plan.after, before);
  assert.throws(() => qoderIntegration.planSetup({
    ...runtime,
    files: { 'settings.json': '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"node other-taskmem.mjs"}]}]}}' },
  }), /TaskMem/);
});

test('Qoder detection uses its documented home or executable', () => {
  const none = { home: '/home/test', env: {}, exists: () => false, executableExists: () => false };
  assert.equal(qoderIntegration.detect(none).detected, false);
  assert.equal(qoderIntegration.detect({ ...none, exists: path => path === '/home/test/.qoder' }).detected, true);
  assert.equal(qoderIntegration.detect({ ...none, executableExists: name => name === 'qoder' }).detected, true);
});
