import test from 'node:test';
import assert from 'node:assert/strict';
import { qoderWorkIntegration } from '../../lib/integrations/qoder-work.mjs';
import { durableManagedPlan } from '../../lib/managed-files.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem',
  projectParent: '/home/dev/projects', qoderWorkHome: '/home/dev/.qoderwork',
};

test('QoderWork plans a TaskMem Skill and documented Stop hook without claiming context injection', () => {
  const setup = qoderWorkIntegration.planSetup({ ...runtime, files: { 'settings.json': '{"theme":"dark"}' } });
  assert.equal(setup.provider, 'qoder_work');
  assert.deepEqual(setup.targets.map(target => target.target), [
    '/home/dev/.qoderwork/skills/taskmem',
    '/home/dev/.qoderwork/settings.json',
  ]);
  assert.equal(setup.targets[0].kind, 'managed-directory');
  assert.deepEqual(setup.targets[0].plan.locator.entries.map(entry => entry.path), ['SKILL.md']);
  const settings = JSON.parse(setup.targets[1].plan.after);
  assert.equal(settings.theme, 'dark');
  assert.equal(Object.hasOwn(settings.hooks, 'SessionStart'), false);
  assert.deepEqual(settings.hooks.Stop[0].hooks[0], {
    type: 'command', command: '/usr/bin/env node "$HOME/.taskmem/adapters/qoder-work-stop-check.mjs"', timeout: 10,
  });
});

test('QoderWork lifecycle verifies and removes only TaskMem-owned content', () => {
  const setup = qoderWorkIntegration.planSetup({ ...runtime, files: { 'settings.json': '{}' } });
  const files = { 'settings.json': setup.targets[1].plan.after };
  const directories = { taskmem: {
    exists: true,
    type: 'directory',
    mode: setup.targets[0].plan.locator.root_mode,
    sha256: setup.targets[0].plan.after_sha256,
  } };
  const installedPlan = {
    provider: setup.provider,
    targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  assert.equal(qoderWorkIntegration.verify({ ...runtime, files, directories, installedPlan }).status, 'healthy');
  const uninstall = qoderWorkIntegration.planUninstall({ ...runtime, files, directories, installedPlan });
  assert.equal(uninstall.targets[0].plan.action, 'remove-managed-directory');
  assert.equal(uninstall.targets[1].plan.after, '{}');
});

test('QoderWork refuses to replace an unrelated taskmem Skill directory', () => {
  assert.throws(() => qoderWorkIntegration.planSetup({
    ...runtime,
    files: { 'settings.json': '{}' },
    directories: { taskmem: { exists: true, type: 'directory', mode: 0o755, sha256: '0'.repeat(64) } },
  }), /unmanaged QoderWork Skill directory|refus/i);
});
