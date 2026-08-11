import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexIntegration } from '../../lib/integrations/codex.mjs';
import { detectIntegrations, integrationDrivers } from '../../lib/integrations/index.mjs';
import { durableManagedPlan, sha256Text } from '../../lib/managed-files.mjs';
import { legacyPolicyBlock } from '../../lib/integrations/policy.mjs';

const runtime = {
  launcher: '/home/dev/.local/bin/taskmem',
  taskmemHome: '/home/dev/.taskmem',
  projectParent: '/home/dev/projects',
};

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

test('registry exposes deterministic pure integration drivers', () => {
  assert.deepEqual(integrationDrivers.map(driver => driver.id), ['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work']);
  for (const method of ['detect', 'planSetup', 'verify', 'planUninstall']) assert.equal(typeof codexIntegration[method], 'function');
  assert.deepEqual(detectIntegrations({ agents: 'codex,hermes' }).map(driver => driver.id), ['codex', 'hermes']);
  assert.throws(() => detectIntegrations({ home: '/missing', env: {}, exists: () => false, executableExists: () => false }), /No supported Agent integrations/);
});

test('provider defaults resolve real homes and detection accepts home or executable evidence', () => {
  const [codex, claude, hermes] = integrationDrivers;
  const none = { home: '/home/test', env: {}, exists: () => false, executableExists: () => false };
  assert.deepEqual(integrationDrivers.map(driver => driver.detect(none).detected), [false, false, false, false, false]);
  assert.equal(codex.detect({ ...none, exists: path => path === '/home/test/.codex' }).detected, true);
  assert.equal(claude.detect({ ...none, executableExists: name => name === 'claude' }).detected, true);
  const pathOnly = { home: '/missing', env: {}, path: '/bin', exists: () => false };
  assert.equal(codex.detect({ ...pathOnly, executableInfo: () => ({ isFile: true, executable: false }) }).executable_detected, false);
  assert.equal(codex.detect({ ...pathOnly, executableInfo: () => ({ isFile: true, executable: true }) }).executable_detected, true);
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

test('Codex plans policy and transactional hook ownership without writing provider state', () => {
  const fixture = readFileSync(new URL('../fixtures/integrations/codex/AGENTS.md', import.meta.url), 'utf8');
  const unrelated = { matcher: 'user', hooks: [{ type: 'command', command: 'echo keep' }] };
  const beforeHooks = `${JSON.stringify({ hooks: { SessionStart: [unrelated] }, user_setting: true }, null, 2)}\n`;
  const plan = codexIntegration.planSetup({
    ...runtime, codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': fixture, 'hooks.json': beforeHooks },
  });
  assert.deepEqual(plan.targets.map(target => ({ kind: target.kind, target: target.target, owner: target.owner })), [
    { kind: 'markdown-block', target: '/home/dev/.codex/AGENTS.md', owner: 'taskmem-core-v3' },
    { kind: 'json-nested-array-entries', target: '/home/dev/.codex/hooks.json', owner: 'taskmem-codex-hooks' },
  ]);
  assert.match(plan.targets[0].plan.after, /User rules/);
  const hooks = JSON.parse(plan.targets[1].plan.after);
  assert.deepEqual(hooks.hooks.SessionStart[0], unrelated);
  assert.equal(hooks.user_setting, true);
  assert.deepEqual(hooks.hooks.SessionStart[1], {
    matcher: '',
    hooks: [{
      type: 'command',
      command: 'bash "$HOME/.taskmem/adapters/codex-session-start.sh"',
      timeout: 10,
    }],
  });
  assert.deepEqual(hooks.hooks.Stop, [{
    matcher: '',
    hooks: [{
      type: 'command',
      command: 'bash "$HOME/.taskmem/adapters/codex-stop-check.sh"',
      timeout: 10,
    }],
  }]);
  assert.match(plan.provider_trust_notice, /provider/i);
  assert.equal(plan.writes, false);
  const override = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': '', 'AGENTS.override.md': 'Keep this\n' } });
  assert.equal(override.targets[0].target, '/home/dev/.codex/AGENTS.override.md');
});

test('Codex hooks adopt idempotently, reject malformed ownership, verify, and uninstall only owned entries', () => {
  const before = `${JSON.stringify({
    hooks: {
      SessionStart: [{ matcher: 'user', hooks: [{ type: 'command', command: 'echo start' }] }],
      Stop: [{ matcher: 'user', hooks: [{ type: 'command', command: 'echo stop' }] }],
    },
  }, null, 2)}\n`;
  const created = codexIntegration.planSetup({
    ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': '', 'hooks.json': before },
  });
  const after = created.targets[1].plan.after;
  const adopted = codexIntegration.planSetup({
    ...runtime, codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': created.targets[0].plan.after, 'hooks.json': after },
  });
  assert.equal(adopted.targets[1].plan.action, 'adopt-managed-json-entries');
  assert.equal(adopted.targets[1].plan.after, after);

  const installedPlan = {
    provider: created.provider,
    targets: created.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  const files = { 'AGENTS.md': adopted.targets[0].plan.after, 'hooks.json': after };
  const lifecycle = { ...runtime, codexHome: '/home/dev/.codex', files, installedPlan };
  assert.equal(codexIntegration.verify(lifecycle).status, 'healthy');
  const uninstall = codexIntegration.planUninstall(lifecycle);
  assert.equal(uninstall.targets[1].plan.after, before);

  assert.throws(
    () => codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': '', 'hooks.json': '{"hooks":' } }),
    /Invalid JSON/i,
  );
  const ambiguous = JSON.stringify({
    hooks: {
      SessionStart: [
        { matcher: '', hooks: [] },
        { matcher: '', hooks: [] },
      ],
    },
  });
  assert.throws(
    () => codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': '', 'hooks.json': ambiguous } }),
    /ambiguous/i,
  );
});

test('Codex hook lifecycle rejects target, owner, locator, hash-chain, action-phase, and uninstall tampering', () => {
  const setup = codexIntegration.planSetup({
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': 'User rule\n', 'hooks.json': '{"user":true}' },
  });
  const installedPlan = {
    provider: setup.provider,
    targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  const lifecycle = {
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: {
      'AGENTS.md': setup.targets[0].plan.after,
      'hooks.json': setup.targets[1].plan.after,
    },
  };

  const target = structuredClone(installedPlan);
  target.targets[1].target = '/tmp/hooks.json';
  assert.throws(() => codexIntegration.verify({ ...lifecycle, installedPlan: target }), /target provenance drifted/i);
  assert.throws(() => codexIntegration.planUninstall({ ...lifecycle, installedPlan: target }), /target provenance drifted/i);

  const mutations = [
    plan => { plan.targets[1].owner = 'other-owner'; },
    plan => { plan.targets[1].plan.locator.entries[0].locator.path = ['hooks', 'Other']; },
    plan => { plan.targets[1].plan.locator.entries[0].after_sha256 = '0'.repeat(64); },
    plan => { plan.targets[1].plan.locator.entries[0].action = 'adopt-managed-json-entry'; },
    plan => { plan.targets[1].plan.uninstall_sha256 = '0'.repeat(64); },
  ];
  for (const mutate of mutations) {
    const tampered = structuredClone(installedPlan);
    mutate(tampered);
    assert.equal(codexIntegration.verify({ ...lifecycle, installedPlan: tampered }).status, 'drifted');
    assert.throws(
      () => codexIntegration.planUninstall({ ...lifecycle, installedPlan: tampered }),
      /provenance|locator|hash chain|action phase|uninstall outcome/i,
    );
  }
});

test('Codex hook lifecycle rejects coordinated provenance for a user-controlled command', () => {
  const setup = codexIntegration.planSetup({
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': '', 'hooks.json': '{}' },
  });
  const installedPlan = {
    provider: setup.provider,
    targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  const hooksTarget = installedPlan.targets[1];
  const session = hooksTarget.plan.locator.entries[0];
  const stop = hooksTarget.plan.locator.entries[1];
  const expectedCommand = 'bash "$HOME/.taskmem/adapters/codex-session-start.sh"';
  const userCommand = 'echo user-controlled-command';
  const handler = { type: 'command', command: userCommand, timeout: 10 };
  const currentHooks = JSON.parse(setup.targets[1].plan.after);
  currentHooks.hooks.SessionStart[0].hooks[0] = handler;
  const current = JSON.stringify(currentHooks);
  const intermediate = JSON.stringify({
    hooks: { SessionStart: [{ matcher: '', hooks: [handler] }] },
  });
  const delta = current.length - setup.targets[1].plan.after.length;
  const encodedExpected = JSON.stringify(expectedCommand).slice(1, -1);
  const encodedUser = JSON.stringify(userCommand).slice(1, -1);
  session.locator.undo.fragment = session.locator.undo.fragment.replace(encodedExpected, encodedUser);
  stop.locator.undo.offset += delta;
  session.after_sha256 = sha256Text(intermediate);
  stop.before_sha256 = session.after_sha256;
  stop.uninstall_sha256 = stop.before_sha256;
  const managed = sha256Text(stableJson(handler));
  session.managed_sha256 = managed;
  session.locator.managed_sha256 = managed;
  const composite = sha256Text(`${managed}:${stop.managed_sha256}`);
  hooksTarget.plan.managed_sha256 = composite;
  hooksTarget.plan.locator.managed_sha256 = composite;
  hooksTarget.plan.after_sha256 = sha256Text(current);
  stop.after_sha256 = hooksTarget.plan.after_sha256;

  const lifecycle = {
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': setup.targets[0].plan.after, 'hooks.json': current },
    installedPlan,
  };
  assert.equal(codexIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => codexIntegration.planUninstall(lifecycle), /handler.*provenance|managed.*provenance/i);
});

test('Codex verify and uninstall are provenance-bound lifecycle transitions', () => {
  const before = 'User rules\n';
  const setup = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': before } });
  const after = setup.targets[0].plan.after;
  const hooks = setup.targets[1].plan.after;
  const verified = codexIntegration.verify({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': after, 'hooks.json': hooks }, installedPlan: setup });
  assert.equal(verified.status, 'healthy');
  assert.equal(verified.operation, 'verify');
  assert.equal(Object.hasOwn(verified, 'plan'), false);

  const uninstall = codexIntegration.planUninstall({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': after, 'hooks.json': hooks }, installedPlan: setup });
  assert.equal(uninstall.operation, 'uninstall');
  assert.equal(uninstall.targets[0].plan.action, 'remove-managed-block');
  assert.equal(uninstall.targets[0].plan.after, before);
  assert.throws(() => codexIntegration.planUninstall({ ...runtime, files: { 'AGENTS.md': after } }), /provenance/);
  assert.throws(() => codexIntegration.planUninstall({ ...runtime, files: { 'AGENTS.md': `${after}drift`, 'hooks.json': hooks }, installedPlan: setup }), /drift/);
});

test('Codex durable provenance redacts user text and uninstalls adopted content', () => {
  const created = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': '' } });
  const adopted = codexIntegration.planSetup({
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': created.targets[0].plan.after, 'hooks.json': created.targets[1].plan.after },
  });
  assert.equal(adopted.targets[0].plan.action, 'adopt-managed-block');
  assert.equal(Object.hasOwn(adopted.targets[0], 'previous'), false);
  const installedPlan = {
    provider: adopted.provider,
    targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })),
  };
  assert.equal(JSON.stringify(installedPlan).includes(adopted.targets[0].plan.after), false);
  const files = { 'AGENTS.md': adopted.targets[0].plan.after, 'hooks.json': adopted.targets[1].plan.after };
  const lifecycle = { ...runtime, codexHome: '/home/dev/.codex', files, installedPlan };
  assert.equal(codexIntegration.verify(lifecycle).status, 'healthy');
  assert.equal(codexIntegration.planUninstall(lifecycle).targets[0].plan.after, '');

  const targetDrift = structuredClone(installedPlan);
  targetDrift.targets[0].target = '/tmp/AGENTS.md';
  assert.throws(() => codexIntegration.verify({ ...lifecycle, installedPlan: targetDrift }), /target provenance drifted/);
  assert.throws(() => codexIntegration.planUninstall({ ...lifecycle, installedPlan: targetDrift }), /target provenance drifted/);

  const locatorDrift = structuredClone(installedPlan);
  locatorDrift.targets[0].plan.locator.managed_sha256 = '0'.repeat(64);
  assert.equal(codexIntegration.verify({ ...lifecycle, installedPlan: locatorDrift }).status, 'drifted');
  assert.throws(() => codexIntegration.planUninstall({ ...lifecycle, installedPlan: locatorDrift }), /managed hash|locator provenance/);
});

test('Codex legacy uninstall reconstructs the allowlisted shape from its ID only', () => {
  const label = 'taskmem-core-v3-codex-2026-07-20';
  const legacy = legacyPolicyBlock(label);
  const setup = codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': `${legacy}\n` } });
  assert.equal(setup.targets[0].plan.action, 'replace-legacy-managed-block');
  const installedPlan = { provider: 'codex', targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.equal(installedPlan.targets[0].plan.locator.legacy_label, label);
  assert.equal(JSON.stringify(installedPlan).includes('新项目初始化'), false);
  const files = { 'AGENTS.md': setup.targets[0].plan.after, 'hooks.json': setup.targets[1].plan.after };
  assert.equal(codexIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[0].plan.after, `${legacy}\n`);
});

test('Codex lifecycle rejects missing or tampered uninstall outcome provenance', () => {
  const setup = codexIntegration.planSetup({ ...runtime, codexHome: '/home/dev/.codex', files: { 'AGENTS.md': '' } });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const lifecycle = {
    ...runtime,
    codexHome: '/home/dev/.codex',
    files: { 'AGENTS.md': setup.targets[0].plan.after, 'hooks.json': setup.targets[1].plan.after },
  };
  const missing = structuredClone(installedPlan);
  delete missing.targets[0].plan.uninstall_sha256;
  assert.throws(() => codexIntegration.verify({ ...lifecycle, installedPlan: missing }), /uninstall.*provenance/i);
  assert.throws(() => codexIntegration.planUninstall({ ...lifecycle, installedPlan: missing }), /uninstall.*provenance/i);

  const tampered = structuredClone(installedPlan);
  tampered.targets[0].plan.uninstall_sha256 = '0'.repeat(64);
  assert.equal(codexIntegration.verify({ ...lifecycle, installedPlan: tampered }).status, 'drifted');
  assert.throws(() => codexIntegration.planUninstall({ ...lifecycle, installedPlan: tampered }), /uninstall.*outcome|action phase/i);
});

test('Codex adopted lifecycle rejects coordinated locator and uninstall outcome tampering', () => {
  const initial = codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': 'User rule\n' } });
  const files = { 'AGENTS.md': initial.targets[0].plan.after, 'hooks.json': initial.targets[1].plan.after };
  const adopted = codexIntegration.planSetup({ ...runtime, files });
  const installedPlan = { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  installedPlan.targets[0].plan.locator.insertion = { prefix: 'User rule\n\n', suffix: '\n' };
  installedPlan.targets[0].plan.uninstall_sha256 = sha256Text('');

  const lifecycle = { ...runtime, files, installedPlan };
  assert.equal(codexIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => codexIntegration.planUninstall(lifecycle), /provenance|locator|action/i);
});

test('Codex lifecycle binds canonical target ownership and Markdown markers', () => {
  const initial = codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': 'User rule\n' } });
  const files = { 'AGENTS.md': initial.targets[0].plan.after, 'hooks.json': initial.targets[1].plan.after };
  const adopted = codexIntegration.planSetup({ ...runtime, files });
  const installedPlan = { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const target = installedPlan.targets[0];
  const current = files['AGENTS.md']
    .replace('<!-- taskmem-core-v3 -->', '<!-- alternate-taskmem -->')
    .replace('<!-- /taskmem-core-v3 -->', '<!-- /alternate-taskmem -->');
  const start = current.indexOf('<!-- alternate-taskmem -->');
  const end = current.indexOf('<!-- /alternate-taskmem -->') + '<!-- /alternate-taskmem -->'.length;
  target.owner = 'alternate-owner';
  target.plan.locator.owner = 'alternate-owner';
  target.plan.locator.open = '<!-- alternate-taskmem -->';
  target.plan.locator.close = '<!-- /alternate-taskmem -->';
  target.plan.locator.managed_sha256 = sha256Text(current.slice(start, end));
  target.plan.managed_sha256 = target.plan.locator.managed_sha256;
  target.plan.before_sha256 = sha256Text(current);
  target.plan.after_sha256 = sha256Text(current);

  const lifecycle = { ...runtime, files: { 'AGENTS.md': current, 'hooks.json': files['hooks.json'] }, installedPlan };
  assert.equal(codexIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => codexIntegration.planUninstall(lifecycle), /owner|marker|provenance/i);
});

test('Codex on-disk fixture matrix covers every setup and lifecycle boundary', () => {
  const matrix = JSON.parse(readFileSync(new URL('../fixtures/integrations/codex/matrix.json', import.meta.url), 'utf8'));
  assert.deepEqual(matrix.cases.map(entry => entry.name), ['absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall', 'drift']);
  const absent = codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': '' } });
  const installedPlan = { provider: absent.provider, targets: absent.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  let executed = 0;
  for (const fixture of matrix.cases) {
    executed += 1;
    if (fixture.name === 'absent' || fixture.name === 'preserve') {
      const plan = codexIntegration.planSetup({ ...runtime, files: fixture.files });
      if (fixture.action) assert.equal(plan.targets[0].plan.action, fixture.action);
      if (fixture.contains) assert.match(plan.targets[0].plan.after, new RegExp(fixture.contains));
    } else if (fixture.name === 'refuse') {
      assert.throws(() => codexIntegration.planSetup({ ...runtime, files: fixture.files }), new RegExp(fixture.error));
    } else if (fixture.name === 'legacy') {
      const legacy = legacyPolicyBlock(fixture.registry_label);
      assert.equal(codexIntegration.planSetup({ ...runtime, files: { 'AGENTS.md': legacy } }).targets[0].plan.action, 'replace-legacy-managed-block');
    } else if (fixture.name === 'adopt' || fixture.name === 'idempotence') {
      const repeated = codexIntegration.planSetup({
        ...runtime,
        files: { 'AGENTS.md': absent.targets[0].plan.after, 'hooks.json': absent.targets[1].plan.after },
      });
      assert.equal(repeated.targets[0].plan.action, 'adopt-managed-block');
      assert.equal(repeated.targets[0].plan.after, absent.targets[0].plan.after);
    } else if (fixture.name === 'verify') {
      assert.equal(codexIntegration.verify({
        ...runtime,
        files: { 'AGENTS.md': absent.targets[0].plan.after, 'hooks.json': absent.targets[1].plan.after },
        installedPlan,
      }).status, fixture.status);
    } else if (fixture.name === 'uninstall') {
      assert.equal(codexIntegration.planUninstall({
        ...runtime,
        files: { 'AGENTS.md': absent.targets[0].plan.after, 'hooks.json': absent.targets[1].plan.after },
        installedPlan,
      }).targets[0].plan.after, fixture.restores);
    } else if (fixture.name === 'drift') {
      const files = { 'AGENTS.md': `${absent.targets[0].plan.after}drift`, 'hooks.json': absent.targets[1].plan.after };
      assert.equal(codexIntegration.verify({ ...runtime, files, installedPlan }).status, fixture.status);
      assert.throws(() => codexIntegration.planUninstall({ ...runtime, files, installedPlan }), /drift/);
    } else assert.fail(`unhandled Codex fixture row: ${fixture.name}`);
  }
  assert.equal(executed, matrix.cases.length);
});
