import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { claudeCodeIntegration } from '../../lib/integrations/claude-code.mjs';
import { sha256Text, verifyManagedRegion } from '../../lib/managed-files.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem', projectParent: '/home/dev/projects', claudeHome: '/home/dev/.claude',
};

test('Claude Code plans a global policy and exact handlers inside matcher groups', () => {
  const settings = JSON.stringify({ hooks: {
    SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'echo unrelated group' }] }, { matcher: '', hooks: [{ type: 'command', command: 'echo unrelated' }] }],
    Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo preserve' }] }],
  } });
  const plan = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': 'User guide\n', 'settings.json': settings } });
  assert.equal(plan.writes, false);
  assert.equal(plan.targets[0].target, '/home/dev/.claude/CLAUDE.md');
  const jsonTargets = plan.targets.slice(1);
  assert.deepEqual(jsonTargets.map(target => target.target), ['/home/dev/.claude/settings.json']);
  const next = JSON.parse(jsonTargets[0].plan.after);
  assert.deepEqual(next.hooks.SessionStart[0].hooks[0], { type: 'command', command: 'echo unrelated group' });
  assert.deepEqual(next.hooks.SessionStart[1].hooks[0], { type: 'command', command: 'echo unrelated' });
  assert.deepEqual(next.hooks.SessionStart[1].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"', timeout: 10,
  });
  assert.deepEqual(next.hooks.Stop[0].hooks[0], { type: 'command', command: 'echo preserve' });
  assert.deepEqual(next.hooks.Stop[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"', timeout: 10,
  });
});

test('Claude Code rejects conflicting TaskMem handlers and shell-quotes a non-default home', () => {
  const conflicting = JSON.stringify({ hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'bash "$HOME/.taskmem/adapters/other-taskmem.sh"' }] }] } });
  assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': conflicting } }), /TaskMem/);
  const plan = claudeCodeIntegration.planSetup({ ...runtime, taskmemHome: "/home/dev/taskmem home", files: { 'settings.json': '{}' } });
  assert.match(plan.targets[1].plan.after, /'\/home\/dev\/taskmem home\/adapters\/claude-session-start\.sh'/);
});

test('Claude verify and uninstall restore the exact original settings and created containers', () => {
  const beforeSettings = '{\n  "unrelated": true\n}\n';
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': beforeSettings } });
  const settingsTargets = setup.targets.filter(target => target.target.endsWith('/settings.json'));
  assert.equal(settingsTargets.length, 1);
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': settingsTargets[0].plan.after };
  const verified = claudeCodeIntegration.verify({ ...runtime, files, installedPlan: setup });
  assert.equal(verified.status, 'healthy');
  assert.equal(verified.operation, 'verify');
  const uninstall = claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan: setup });
  assert.deepEqual(uninstall.targets.map(target => target.target), ['/home/dev/.claude/CLAUDE.md', '/home/dev/.claude/settings.json']);
  assert.equal(uninstall.targets[1].plan.after, beforeSettings);
  assert.deepEqual(JSON.parse(uninstall.targets[1].plan.after), { unrelated: true });
});

test('Claude composes one verifiable settings transition and migrates omitted-matcher legacy handlers', () => {
  const legacy = JSON.stringify({ hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"' }] }],
  } });
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': legacy } });
  const settingsTarget = setup.targets.find(target => target.target.endsWith('/settings.json'));
  assert.equal(setup.targets.filter(target => target.target.endsWith('/settings.json')).length, 1);
  assert.equal(settingsTarget.plan.locator.kind, 'json-composite');
  assert.equal(settingsTarget.plan.locator.entries.length, 2);
  assert.equal(verifyManagedRegion(settingsTarget.plan.after, settingsTarget.plan, {
    exists: true, type: 'file', mode: 0o600, owner: 1000, sha256: sha256Text(settingsTarget.plan.after),
  }).verified, true);
  const next = JSON.parse(settingsTarget.plan.after);
  assert.equal(Object.hasOwn(next.hooks.SessionStart[0], 'matcher'), false);
  assert.equal(next.hooks.SessionStart[0].hooks[0].timeout, 10);
  assert.equal(next.hooks.Stop[0].hooks[0].timeout, 10);
  const repeated = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': settingsTarget.plan.after } });
  assert.equal(repeated.targets[1].plan.action, 'adopt-managed-json-entries');
  assert.equal(repeated.targets[1].plan.after, settingsTarget.plan.after);

  const ambiguous = '{"hooks":{"SessionStart":[{"hooks":[]},{"matcher":"","hooks":[]}]}}';
  assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': ambiguous } }), /ambiguous/);
  const alteredLegacy = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"bash \\"$HOME\/.taskmem\/adapters\/claude-session-start.sh\\"","timeout":9}]}]}}';
  assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': alteredLegacy } }), /TaskMem/);
});

test('Claude on-disk fixture matrix covers setup, migration, and lifecycle boundaries', () => {
  const matrix = JSON.parse(readFileSync(new URL('../fixtures/integrations/claude-code/matrix.json', import.meta.url), 'utf8'));
  assert.deepEqual(matrix.cases.map(entry => entry.name), ['absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall']);
  for (const fixture of matrix.cases.filter(entry => entry.settings && !entry.error)) {
    const plan = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': fixture.settings } });
    const target = plan.targets[1];
    if (fixture.action) assert.equal(target.plan.action, fixture.action);
    if (fixture.preserves) assert.equal(JSON.parse(target.plan.after)[fixture.preserves], true);
  }
  const refusal = matrix.cases.find(entry => entry.name === 'refuse');
  assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': refusal.settings } }), new RegExp(refusal.error));
});
