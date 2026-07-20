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
  assert.throws(() => detectIntegrations({ home: '/missing', env: {}, exists: () => false, executableExists: () => false }), /No supported Agent integrations/);
});

test('provider defaults resolve real homes and detection accepts home or executable evidence', () => {
  const [codex, claude, hermes] = integrationDrivers;
  const none = { home: '/home/test', env: {}, exists: () => false, executableExists: () => false };
  assert.deepEqual(integrationDrivers.map(driver => driver.detect(none).detected), [false, false, false]);
  assert.equal(codex.detect({ ...none, exists: path => path === '/home/test/.codex' }).detected, true);
  assert.equal(claude.detect({ ...none, executableExists: name => name === 'claude' }).detected, true);
  assert.equal(hermes.detect({ ...none, exists: path => path === '/home/test/.hermes' }).detected, true);
  assert.equal(codex.planSetup({ ...runtime, home: '/home/test', files: {} }).targets[0].target, '/home/test/.codex/AGENTS.md');
  assert.equal(claude.planSetup({ ...runtime, home: '/home/test', files: {} }).targets[0].target, '/home/test/.claude/CLAUDE.md');
  assert.equal(hermes.planSetup({ ...runtime, home: '/home/test', files: {} }).targets[0].target, '/home/test/.hermes/SOUL.md');
  assert.equal(codex.planSetup({ ...runtime, home: '/home/test', env: { CODEX_HOME: '/opt/codex' }, files: {} }).targets[0].target, '/opt/codex/AGENTS.md');
  assert.equal(claude.planSetup({ ...runtime, home: '/home/test', env: { CLAUDE_CONFIG_DIR: '/opt/claude' }, files: {} }).targets[0].target, '/opt/claude/CLAUDE.md');
  assert.equal(hermes.planSetup({ ...runtime, home: '/home/test', env: { HERMES_HOME: '/opt/hermes' }, files: {} }).targets[0].target, '/opt/hermes/SOUL.md');
  const hostRuntime = { launcher: runtime.launcher, projectParent: runtime.projectParent, home: '/home/test', env: {}, files: {} };
  assert.match(codex.planSetup(hostRuntime).targets[0].plan.after, /\/home\/test\/.taskmem\/adapters\/codex\.mjs/);
  assert.match(claude.planSetup(hostRuntime).targets[1].plan.after, /bash \\"\$HOME\/.taskmem\/adapters\/claude-session-start\.sh\\"/);
  assert.match(hermes.planSetup(hostRuntime).targets[1].plan.after, /\/home\/test\/.taskmem\/adapters\/hermes-first-turn\.mjs/);
  assert.throws(() => detectIntegrations(none), /No supported Agent integrations/);
  assert.deepEqual(detectIntegrations({ ...none, agents: 'hermes,codex' }).map(driver => driver.id), ['codex', 'hermes']);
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

test('Codex verify and uninstall are provenance-bound lifecycle transitions', () => {
  const before = 'User rules\n';
  const setup = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': before } });
  const after = setup.targets[0].plan.after;
  const verified = codexIntegration.verify({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': after }, installedPlan: setup });
  assert.equal(verified.status, 'healthy');
  assert.equal(verified.operation, 'verify');
  assert.equal(Object.hasOwn(verified, 'plan'), false);

  const uninstall = codexIntegration.planUninstall({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': after }, installedPlan: setup });
  assert.equal(uninstall.operation, 'uninstall');
  assert.equal(uninstall.targets[0].plan.action, 'remove-managed-block');
  assert.equal(uninstall.targets[0].plan.after, before);
  assert.throws(() => codexIntegration.planUninstall({ ...runtime, files: { 'AGENTS.md': after } }), /provenance/);
  assert.throws(() => codexIntegration.planUninstall({ ...runtime, files: { 'AGENTS.md': `${after}drift` }, installedPlan: setup }), /drift/);
});

test('Codex on-disk fixture matrix covers every setup and lifecycle boundary', () => {
  const matrix = JSON.parse(readFileSync(new URL('../fixtures/integrations/codex/matrix.json', import.meta.url), 'utf8'));
  assert.deepEqual(matrix.cases.map(entry => entry.name), ['absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall']);
  for (const fixture of matrix.cases.filter(entry => entry.files && !entry.error)) {
    const plan = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: fixture.files });
    if (fixture.action) assert.equal(plan.targets[0].plan.action, fixture.action);
    if (fixture.contains) assert.match(plan.targets[0].plan.after, new RegExp(fixture.contains));
  }
  const refusal = matrix.cases.find(entry => entry.name === 'refuse');
  assert.throws(() => codexIntegration.planSetup({ ...runtime, files: refusal.files }), new RegExp(refusal.error));
});
