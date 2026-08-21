import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { claudeCodeIntegration } from '../../lib/integrations/claude-code.mjs';
import { durableManagedPlan, planJsonNestedArrayEntry, sha256Text, verifyManagedRegion } from '../../lib/managed-files.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem', projectParent: '/home/dev/projects', claudeHome: '/home/dev/.claude',
};

function legacyTwoHookLifecycle() {
  const specifications = [
    ['SessionStart', 'claude-session-start.sh'],
    ['Stop', 'claude-stop-check.sh'],
  ];
  let current = '{}';
  const entries = specifications.map(([event, adapter]) => {
    const entry = planJsonNestedArrayEntry(current, {
      path: ['hooks', event], match: { matcher: '' }, nestedPath: ['hooks'],
    }, { type: 'command', command: `bash "$HOME/.taskmem/adapters/${adapter}"`, timeout: 60 });
    current = entry.after;
    return entry;
  });
  const managedSha = sha256Text(entries.map(entry => entry.managed_sha256).join(':'));
  const settingsPlan = {
    action: 'update-managed-json-entries',
    before_sha256: entries[0].before_sha256,
    after_sha256: entries.at(-1).after_sha256,
    uninstall_sha256: sha256Text('{}'),
    managed_sha256: managedSha,
    locator: { kind: 'json-composite', entries: entries.map(durableManagedPlan), managed_sha256: managedSha },
  };
  const currentSetup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{}' } });
  return {
    files: { 'CLAUDE.md': currentSetup.targets[0].plan.after, 'settings.json': current },
    installedPlan: {
      provider: 'claude_code',
      targets: [
        { ...currentSetup.targets[0], plan: durableManagedPlan(currentSetup.targets[0].plan) },
        { kind: 'json-nested-array-entries', target: '/home/dev/.claude/settings.json', owner: 'taskmem-claude-hooks', plan: settingsPlan },
      ],
    },
  };
}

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
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"', timeout: 60,
  });
  assert.deepEqual(next.hooks.UserPromptSubmit[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-user-prompt.sh"', timeout: 60,
  });
  assert.deepEqual(next.hooks.PreToolUse[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-pre-tool-use.sh"', timeout: 60,
  });
  assert.deepEqual(next.hooks.PostToolBatch[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-post-tool-batch.sh"', timeout: 60,
  });
  assert.deepEqual(next.hooks.Stop[0].hooks[0], { type: 'command', command: 'echo preserve' });
  assert.deepEqual(next.hooks.Stop[0].hooks.at(-1), {
    type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"', timeout: 60,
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

test('Claude accepts and uninstalls the released two-hook composite provenance during upgrade', () => {
  const lifecycle = legacyTwoHookLifecycle();
  assert.equal(claudeCodeIntegration.verify({ ...runtime, ...lifecycle }).status, 'healthy');
  const uninstall = claudeCodeIntegration.planUninstall({ ...runtime, ...lifecycle });
  assert.equal(uninstall.targets[1].plan.after, '{}');
});

test('Claude durable structural provenance restores unrelated bytes without snapshots', () => {
  const beforeSettings = '{\n  "unrelated":  true\n}\n';
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': beforeSettings } });
  assert.equal(setup.targets.some(target => Object.hasOwn(target, 'previous')), false);
  const installedPlan = {
    provider: setup.provider,
    targets: setup.targets.map(target => ({ kind: target.kind, target: target.target, owner: target.owner, plan: durableManagedPlan(target.plan) })),
  };
  assert.equal(JSON.stringify(installedPlan).includes('unrelated'), false);
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  assert.equal(claudeCodeIntegration.verify({ ...runtime, files, installedPlan }).status, 'healthy');
  assert.equal(claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[1].plan.after, beforeSettings);

  const locatorDrift = structuredClone(installedPlan);
  locatorDrift.targets[1].plan.locator.entries[0].locator.undo.offset += 1;
  assert.equal(claudeCodeIntegration.verify({ ...runtime, files, installedPlan: locatorDrift }).status, 'drifted');
  assert.throws(() => claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan: locatorDrift }), /insertion provenance/);
});

function adoptedClaudeLifecycle() {
  const initial = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{}' } });
  const files = { 'CLAUDE.md': initial.targets[0].plan.after, 'settings.json': initial.targets[1].plan.after };
  const adopted = claudeCodeIntegration.planSetup({ ...runtime, files });
  return {
    files,
    installedPlan: { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) },
  };
}

test('Claude honest adopted lifecycle binds its distinct structural uninstall outcome', () => {
  const lifecycle = adoptedClaudeLifecycle();
  const plan = lifecycle.installedPlan.targets[1].plan;
  assert.match(plan.uninstall_sha256, /^[a-f0-9]{64}$/);
  assert.notEqual(plan.uninstall_sha256, plan.before_sha256);
  assert.equal(claudeCodeIntegration.verify({ ...runtime, ...lifecycle }).status, 'healthy');
  const uninstall = claudeCodeIntegration.planUninstall({ ...runtime, ...lifecycle });
  assert.equal(uninstall.targets[1].plan.after_sha256, plan.uninstall_sha256);
});

test('Claude adopted lifecycle rejects a valid-looking non-equivalent undo', () => {
  const lifecycle = adoptedClaudeLifecycle();
  lifecycle.installedPlan.targets[1].plan.locator.entries[0].locator.undo = {
    kind: 'remove-inserted-fragment', offset: 0, fragment: '{',
  };
  assert.equal(claudeCodeIntegration.verify({ ...runtime, ...lifecycle }).status, 'drifted');
  assert.throws(() => claudeCodeIntegration.planUninstall({ ...runtime, ...lifecycle }), /provenance|canonical|action/i);
});

test('Claude adopted lifecycle rejects coordinated child undo and uninstall outcome tampering', () => {
  const initial = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{"unrelated":true}' } });
  const files = { 'CLAUDE.md': initial.targets[0].plan.after, 'settings.json': initial.targets[1].plan.after };
  const adopted = claudeCodeIntegration.planSetup({ ...runtime, files });
  const installedPlan = { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const settingsPlan = installedPlan.targets[1].plan;
  const startEntry = settingsPlan.locator.entries[0];
  const startLocator = startEntry.locator || startEntry;
  const fragment = '"unrelated":true,';
  startLocator.undo = { kind: 'remove-inserted-fragment', offset: files['settings.json'].indexOf(fragment), fragment };
  const forged = JSON.parse(files['settings.json']);
  delete forged.unrelated;
  forged.hooks.Stop[0].hooks = [];
  settingsPlan.uninstall_sha256 = sha256Text(JSON.stringify(forged));

  const lifecycle = { ...runtime, files, installedPlan };
  assert.equal(claudeCodeIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => claudeCodeIntegration.planUninstall(lifecycle), /provenance|locator|action/i);
});

test('Claude mixed adopted and appended child lifecycle remains healthy and uninstallable', () => {
  const seed = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{}' } });
  const mixed = JSON.parse(seed.targets[1].plan.after);
  delete mixed.hooks.Stop;
  mixed.unrelated = true;
  const before = JSON.stringify(mixed);
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': before } });
  const settingsPlan = setup.targets[1].plan;
  assert.equal(settingsPlan.action, 'update-managed-json-entries');
  assert.deepEqual(settingsPlan.locator.entries.map(entry => entry.action), [
    'adopt-managed-json-entry', 'adopt-managed-json-entry', 'adopt-managed-json-entry',
    'adopt-managed-json-entry', 'append-managed-json-entry',
  ]);

  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': settingsPlan.after };
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.equal(claudeCodeIntegration.verify({ ...runtime, files, installedPlan }).status, 'healthy');
  const after = claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[1].plan.after;
  assert.equal(JSON.parse(after).unrelated, true);
  assert.doesNotMatch(after, /taskmem/i);
});

test('Claude appended child undo cannot target unrelated bytes and leave its managed region', () => {
  const seed = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{}' } });
  const mixed = JSON.parse(seed.targets[1].plan.after);
  delete mixed.hooks.Stop;
  mixed.unrelated = true;
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': JSON.stringify(mixed) } });
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const settingsPlan = installedPlan.targets[1].plan;
  const stop = settingsPlan.locator.entries[1];
  const fragment = ',"unrelated":true';
  stop.locator.undo = { kind: 'remove-inserted-fragment', offset: files['settings.json'].indexOf(fragment), fragment };
  const forged = JSON.parse(files['settings.json']);
  delete forged.unrelated;
  forged.hooks.SessionStart[0].hooks = [];
  settingsPlan.uninstall_sha256 = sha256Text(JSON.stringify(forged));

  const lifecycle = { ...runtime, files, installedPlan };
  assert.equal(claudeCodeIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => claudeCodeIntegration.planUninstall(lifecycle), /canonical|provenance|managed|undo/i);
});

test('Claude appended child undo cannot consume adjacent user hooks with its managed region', () => {
  const seed = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': '{}' } });
  const mixed = JSON.parse(seed.targets[1].plan.after);
  delete mixed.hooks.Stop;
  mixed.hooks.Other = { keep: true };
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'CLAUDE.md': '', 'settings.json': JSON.stringify(mixed) } });
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const settingsPlan = installedPlan.targets[1].plan;
  const stop = settingsPlan.locator.entries[1];
  const offset = files['settings.json'].indexOf(',"Other"');
  const fragment = files['settings.json'].slice(offset, -2);
  stop.locator.undo = { kind: 'remove-inserted-fragment', offset, fragment };
  const forged = JSON.parse(files['settings.json']);
  delete forged.hooks.Other;
  delete forged.hooks.Stop;
  forged.hooks.SessionStart[0].hooks = [];
  settingsPlan.uninstall_sha256 = sha256Text(JSON.stringify(forged));

  const lifecycle = { ...runtime, files, installedPlan };
  assert.equal(claudeCodeIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => claudeCodeIntegration.planUninstall(lifecycle), /canonical|provenance|replay|undo/i);
});

test('Claude legacy handlers restore from allowlist IDs without handler snapshots', () => {
  const legacy = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"bash \\"$HOME/.taskmem/adapters/claude-session-start.sh\\""}]}],"Stop":[{"hooks":[{"type":"command","command":"bash \\"$HOME/.taskmem/adapters/claude-stop-check.sh\\""}]}]}}';
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': legacy } });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.deepEqual(installedPlan.targets[1].plan.locator.entries
    .filter(entry => entry.action === 'replace-legacy-managed-json-entry')
    .map(entry => entry.locator.undo.legacy_id), [
      'claude-session-start-no-timeout-v1', 'claude-stop-no-timeout-v1',
    ]);
  assert.equal(JSON.stringify(installedPlan).includes('claude-session-start.sh'), false);
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  assert.equal(claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[1].plan.after, legacy);
});

test('Claude upgrades exact prior 10-second handlers and preserves them for uninstall', () => {
  const legacy = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"bash \\"$HOME/.taskmem/adapters/claude-session-start.sh\\"","timeout":10}]}],"Stop":[{"hooks":[{"type":"command","command":"bash \\"$HOME/.taskmem/adapters/claude-stop-check.sh\\"","timeout":10}]}]}}';
  const setup = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': legacy } });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.deepEqual(installedPlan.targets[1].plan.locator.entries
    .filter(entry => entry.action === 'replace-legacy-managed-json-entry')
    .map(entry => entry.locator.undo.legacy_id), [
      'claude-session-start-timeout-10-v1', 'claude-stop-timeout-10-v1',
    ]);
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  assert.equal(JSON.parse(files['settings.json']).hooks.SessionStart[0].hooks[0].timeout, 60);
  assert.equal(claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[1].plan.after, legacy);
});

test('Claude upgrades prior 10-second handlers from a non-default TaskMem home', () => {
  const customRuntime = { ...runtime, taskmemHome: '/home/dev/taskmem old' };
  const legacyObject = { hooks: {
    SessionStart: [{ hooks: [{
      type: 'command', command: "bash '/home/dev/taskmem old/adapters/claude-session-start.sh'", timeout: 10,
    }] }],
    Stop: [{ hooks: [{
      type: 'command', command: "bash '/home/dev/taskmem old/adapters/claude-stop-check.sh'", timeout: 10,
    }] }],
  } };
  const legacy = JSON.stringify(legacyObject);
  const setup = claudeCodeIntegration.planSetup({ ...customRuntime, files: { 'settings.json': legacy } });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.deepEqual(installedPlan.targets[1].plan.locator.entries
    .filter(entry => entry.action === 'replace-legacy-managed-json-entry')
    .map(entry => entry.locator.undo.legacy_id), [
      'claude-session-start-custom-timeout-10-v1', 'claude-stop-custom-timeout-10-v1',
    ]);
  const files = { 'CLAUDE.md': setup.targets[0].plan.after, 'settings.json': setup.targets[1].plan.after };
  assert.equal(claudeCodeIntegration.verify({ ...customRuntime, files, installedPlan }).status, 'healthy');
  assert.equal(claudeCodeIntegration.planUninstall({ ...customRuntime, files, installedPlan }).targets[1].plan.after, legacy);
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
  assert.equal(settingsTarget.plan.locator.entries.length, 5);
  assert.equal(verifyManagedRegion(settingsTarget.plan.after, settingsTarget.plan, {
    exists: true, type: 'file', mode: 0o600, owner: 1000, sha256: sha256Text(settingsTarget.plan.after),
  }).verified, true);
  const next = JSON.parse(settingsTarget.plan.after);
  assert.equal(Object.hasOwn(next.hooks.SessionStart[0], 'matcher'), false);
  assert.equal(next.hooks.SessionStart[0].hooks[0].timeout, 60);
  assert.equal(next.hooks.Stop[0].hooks[0].timeout, 60);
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
  assert.deepEqual(matrix.cases.map(entry => entry.name), ['absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall', 'drift']);
  const absent = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': '{}' } });
  const installedPlan = { provider: absent.provider, targets: absent.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const applied = { 'CLAUDE.md': absent.targets[0].plan.after, 'settings.json': absent.targets[1].plan.after };
  let executed = 0;
  for (const fixture of matrix.cases) {
    executed += 1;
    if (['absent', 'preserve', 'legacy'].includes(fixture.name)) {
      const plan = claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': fixture.settings } });
      if (fixture.action) assert.equal(plan.targets[1].plan.action, fixture.action);
      if (fixture.preserves) assert.equal(JSON.parse(plan.targets[1].plan.after)[fixture.preserves], true);
    } else if (fixture.name === 'refuse') {
      assert.throws(() => claudeCodeIntegration.planSetup({ ...runtime, files: { 'settings.json': fixture.settings } }), new RegExp(fixture.error));
    } else if (fixture.name === 'adopt' || fixture.name === 'idempotence') {
      const repeated = claudeCodeIntegration.planSetup({ ...runtime, files: applied });
      assert.equal(repeated.targets[1].plan.action, 'adopt-managed-json-entries');
      assert.equal(repeated.targets[1].plan.after, applied['settings.json']);
      if (fixture.name === 'adopt') {
        const adoptedPlan = { provider: repeated.provider, targets: repeated.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
        assert.doesNotMatch(claudeCodeIntegration.planUninstall({ ...runtime, files: applied, installedPlan: adoptedPlan }).targets[1].plan.after, /taskmem/i);
      }
    } else if (fixture.name === 'verify') {
      assert.equal(claudeCodeIntegration.verify({ ...runtime, files: applied, installedPlan }).status, fixture.status);
    } else if (fixture.name === 'uninstall') {
      assert.equal(claudeCodeIntegration.planUninstall({ ...runtime, files: applied, installedPlan }).targets[1].plan.after, fixture.restores);
    } else if (fixture.name === 'drift') {
      const files = { ...applied, 'settings.json': `${applied['settings.json']} ` };
      assert.equal(claudeCodeIntegration.verify({ ...runtime, files, installedPlan }).status, fixture.status);
      assert.throws(() => claudeCodeIntegration.planUninstall({ ...runtime, files, installedPlan }), /drift/);
    } else assert.fail(`unhandled Claude fixture row: ${fixture.name}`);
  }
  assert.equal(executed, matrix.cases.length);
});
