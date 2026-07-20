import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hermesIntegration } from '../../lib/integrations/hermes.mjs';
import { durableManagedPlan, sha256Text } from '../../lib/managed-files.mjs';

const runtime = { launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem', projectParent: '/home/dev/projects', hermesHome: '/home/dev/.hermes' };

test('Hermes plans policy and one resolved pre_llm_call hook without consent mutation', () => {
  const plan = hermesIntegration.planSetup({ ...runtime, files: { 'SOUL.md': 'Personal soul\n', 'config.yaml': 'model: local\n' } });
  assert.equal(plan.writes, false);
  assert.match(plan.provider_consent_notice, /Hermes.*first-use approval.*TaskMem confirmation/i);
  assert.deepEqual(plan.targets.map(target => target.target), ['/home/dev/.hermes/SOUL.md', '/home/dev/.hermes/config.yaml']);
  assert.match(plan.targets[1].plan.after, /pre_llm_call:/);
  assert.match(plan.targets[1].plan.after, /command: "\/usr\/bin\/env node \/home\/dev\/.taskmem\/adapters\/hermes-first-turn\.mjs"/);
  assert.equal(JSON.stringify(plan).includes('shell-hooks-allowlist.json'), false);
  assert.equal(JSON.stringify(plan).includes('.lock'), false);
  const spaced = hermesIntegration.planSetup({ ...runtime, taskmemHome: '/home/dev/taskmem home', files: { 'config.yaml': '' } });
  assert.match(spaced.targets[1].plan.after, /node '\/home\/dev\/taskmem home\/adapters\/hermes-first-turn\.mjs'/);
  const existingHooks = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks:\n  post_llm_call:\n    - command: "keep"\nmodel: local\n' } });
  assert.match(existingHooks.targets[1].plan.after, /post_llm_call:[\s\S]*pre_llm_call:[\s\S]*model: local/);
});

test('Hermes refuses unsafe YAML and reports provider consent only by reading it', () => {
  for (const yaml of ['hooks: {}\n', 'hooks:\n\tpre_llm_call: []\n', '---\nhooks: {}\n', 'hooks:\n  pre_llm_call: &x []\n']) {
    assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': yaml } }), /YAML/);
  }
  const healthy = hermesIntegration.verify({ ...runtime, consentText: JSON.stringify({ event: 'pre_llm_call', command: '/usr/bin/env node /home/dev/.taskmem/adapters/hermes-first-turn.mjs' }) });
  assert.equal(healthy.consent_state, 'healthy');
  assert.equal(hermesIntegration.verify({ ...runtime }).consent_state, 'configured_pending_consent');
  assert.equal(hermesIntegration.verify({ ...runtime, consentText: '{bad' }).consent_state, 'consent_state_unverified');
});

test('Hermes verify and uninstall restore exact policy and YAML provenance without consent writes', () => {
  const before = { 'SOUL.md': 'Personal soul\n', 'config.yaml': 'model: local\n' };
  const setup = hermesIntegration.planSetup({ ...runtime, files: before });
  const files = { 'SOUL.md': setup.targets[0].plan.after, 'config.yaml': setup.targets[1].plan.after };
  const verified = hermesIntegration.verify({ ...runtime, files, installedPlan: setup });
  assert.equal(verified.status, 'configured_pending_consent');
  assert.equal(verified.operation, 'verify');
  assert.equal(Object.hasOwn(verified, 'plan'), false);
  const uninstall = hermesIntegration.planUninstall({ ...runtime, files, installedPlan: setup });
  assert.deepEqual(uninstall.targets.map(target => target.plan.after), [before['SOUL.md'], before['config.yaml']]);
  assert.match(uninstall.provider_native_revocation_guidance, /Hermes.*TaskMem does not edit/i);
  assert.equal(JSON.stringify(uninstall).includes('shell-hooks-allowlist.json'), false);
});

test('Hermes durable provenance reverses managed YAML without retaining user scalars', () => {
  const before = { 'SOUL.md': '', 'config.yaml': 'model: private-local\n' };
  const setup = hermesIntegration.planSetup({ ...runtime, files: before });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.equal(JSON.stringify(installedPlan).includes('private-local'), false);
  const files = { 'SOUL.md': setup.targets[0].plan.after, 'config.yaml': setup.targets[1].plan.after };
  assert.equal(hermesIntegration.verify({ ...runtime, files, installedPlan }).status, 'configured_pending_consent');
  assert.deepEqual(hermesIntegration.planUninstall({ ...runtime, files, installedPlan }).targets.map(target => target.plan.after), [before['SOUL.md'], before['config.yaml']]);
});

function adoptedHermesLifecycle() {
  const initial = hermesIntegration.planSetup({ ...runtime, files: { 'SOUL.md': '', 'config.yaml': '' } });
  const files = { 'SOUL.md': initial.targets[0].plan.after, 'config.yaml': initial.targets[1].plan.after };
  const adopted = hermesIntegration.planSetup({ ...runtime, files });
  return {
    files,
    installedPlan: { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) },
  };
}

test('Hermes honest adopted lifecycle binds its distinct structural uninstall outcome', () => {
  const lifecycle = adoptedHermesLifecycle();
  const plan = lifecycle.installedPlan.targets[1].plan;
  assert.match(plan.uninstall_sha256, /^[a-f0-9]{64}$/);
  assert.notEqual(plan.uninstall_sha256, plan.before_sha256);
  assert.equal(hermesIntegration.verify({ ...runtime, ...lifecycle }).status, 'configured_pending_consent');
  const uninstall = hermesIntegration.planUninstall({ ...runtime, ...lifecycle });
  assert.equal(uninstall.targets[1].plan.after_sha256, plan.uninstall_sha256);
});

test('Hermes adopted lifecycle rejects a valid-looking non-equivalent undo', () => {
  const lifecycle = adoptedHermesLifecycle();
  lifecycle.installedPlan.targets[1].plan.locator.undo = {
    kind: 'remove-inserted-fragment', offset: 0, fragment: 'h',
  };
  assert.equal(hermesIntegration.verify({ ...runtime, ...lifecycle }).status, 'drifted');
  assert.throws(() => hermesIntegration.planUninstall({ ...runtime, ...lifecycle }), /provenance|canonical|action/i);
});

test('Hermes adopted lifecycle rejects coordinated undo and uninstall outcome tampering', () => {
  const initial = hermesIntegration.planSetup({ ...runtime, files: { 'SOUL.md': '', 'config.yaml': 'model: local\n' } });
  const files = { 'SOUL.md': initial.targets[0].plan.after, 'config.yaml': initial.targets[1].plan.after };
  const adopted = hermesIntegration.planSetup({ ...runtime, files });
  const installedPlan = { provider: adopted.provider, targets: adopted.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const yamlPlan = installedPlan.targets[1].plan;
  yamlPlan.locator.undo = { kind: 'remove-inserted-fragment', offset: 0, fragment: 'model: local\n' };
  yamlPlan.uninstall_sha256 = sha256Text(files['config.yaml'].slice('model: local\n'.length));

  const lifecycle = { ...runtime, files, installedPlan };
  assert.equal(hermesIntegration.verify(lifecycle).status, 'drifted');
  assert.throws(() => hermesIntegration.planUninstall(lifecycle), /provenance|locator|action/i);
});

const hermesProvenanceTampering = [
  ['locator kind', target => { target.plan.locator.kind = 'markdown-block'; }],
  ['locator event', target => { target.plan.locator.event = 'post_llm_call'; }],
  ['locator managed digest', target => { target.plan.locator.managed_sha256 = '0'.repeat(64); }],
  ['top-level managed digest', target => { target.plan.managed_sha256 = '0'.repeat(64); }],
];

function tamperedHermesLifecycle(tamper) {
  const setup = hermesIntegration.planSetup({ ...runtime, files: { 'SOUL.md': '', 'config.yaml': '' } });
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const yamlTarget = installedPlan.targets.find(target => target.kind === 'yaml-hook');
  tamper(yamlTarget);
  return {
    files: { 'SOUL.md': setup.targets[0].plan.after, 'config.yaml': setup.targets[1].plan.after },
    installedPlan,
  };
}

for (const [name, tamper] of hermesProvenanceTampering) {
  test(`Hermes verify rejects ${name} tampering`, () => {
    const lifecycle = tamperedHermesLifecycle(tamper);
    assert.equal(hermesIntegration.verify({ ...runtime, ...lifecycle }).status, 'drifted');
  });

  test(`Hermes uninstall rejects ${name} tampering`, () => {
    const lifecycle = tamperedHermesLifecycle(tamper);
    assert.throws(() => hermesIntegration.planUninstall({ ...runtime, ...lifecycle }), /provenance/i);
  });
}

test('Hermes legacy YAML restores from an allowlist ID without a command snapshot', () => {
  const legacyCommandLine = '    - command: "/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs"';
  const managedCommandLine = '    - command: "/usr/bin/env node /home/dev/.taskmem/adapters/hermes-first-turn.mjs"';
  const legacy = `# keep comment\r\nmodel: local\r\nhooks:\r\n  pre_llm_call:\r\n${legacyCommandLine}\r\n      timeout: 10\r\nother: untouched\r\n`;
  const setup = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': legacy } });
  assert.equal(setup.targets[1].plan.after, legacy.replace(legacyCommandLine, managedCommandLine));
  const installedPlan = { provider: setup.provider, targets: setup.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  assert.equal(installedPlan.targets[1].plan.locator.undo.legacy_id, 'hermes-home-hook-v1');
  assert.equal(JSON.stringify(installedPlan).includes('$HOME'), false);
  const files = { 'SOUL.md': setup.targets[0].plan.after, 'config.yaml': setup.targets[1].plan.after };
  assert.equal(hermesIntegration.planUninstall({ ...runtime, files, installedPlan }).targets[1].plan.after, legacy);
});

test('Hermes rejects semantically equivalent legacy commands without canonical command-line bytes', () => {
  const nonCanonical = 'hooks:\n  pre_llm_call:\n    - command:  "/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs"\n      timeout: 10\n';
  assert.throws(
    () => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': nonCanonical } }),
    /canonical legacy command line/i,
  );
});

test('Hermes YAML ownership is parent-aware and migrates only the exact HOME legacy hook', () => {
  const nested = 'profile:\n  hooks:\n    pre_llm_call:\n      - command: "keep nested"\nmodel: local\n';
  const nestedPlan = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': nested } });
  assert.match(nestedPlan.targets[1].plan.after, /^hooks:/m);
  assert.match(nestedPlan.targets[1].plan.after, /profile:\n  hooks:\n    pre_llm_call:\n      - command: "keep nested"/);

  const scopedDuplicates = 'one:\n  value: 1\ntwo:\n  value: 2\n';
  assert.doesNotThrow(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': scopedDuplicates } }));
  const currentCommand = '/usr/bin/env node /home/dev/.taskmem/adapters/hermes-first-turn.mjs';
  const sibling = `hooks:\n  pre_llm_call:\n    - command: "echo keep"\n      timeout: 3\n    - command: "${currentCommand}"\n      timeout: 10\n`;
  assert.equal(hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': sibling } }).targets[1].plan.action, 'adopt-managed-yaml-hook');
  for (const command of [currentCommand, '/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs']) {
    const extraField = `hooks:\n  pre_llm_call:\n    - command: "${command}"\n      timeout: 10\n      user_flag: true\n`;
    assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': extraField } }), /only command and timeout/i);
  }
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks:\n  pre_llm_call:\n    - command: "one"\n      command: "two"\n' } }), /duplicate key command/);
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks:\n   pre_llm_call:\n' } }), /indentation/);
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks:\n    pre_llm_call:\n' } }), /indentation/);

  const legacy = 'hooks:\n  pre_llm_call:\n    - command: "/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs"\n      timeout: 10\n';
  const migrated = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': legacy } }).targets[1].plan;
  assert.equal(migrated.action, 'replace-legacy-managed-yaml-hook');
  assert.match(migrated.after, /command: "\/usr\/bin\/env node \/home\/dev\/.taskmem\/adapters\/hermes-first-turn\.mjs"/);
  assert.doesNotMatch(migrated.after, /\$HOME/);
  const wrongLegacy = legacy.replace('hermes-first-turn.mjs', 'other-taskmem.mjs');
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': wrongLegacy } }), /conflicting TaskMem hook/);
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks: disabled\n' } }), /hooks.*mapping/i);
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': 'hooks:\n  pre_llm_call: disabled\n' } }), /pre_llm_call.*mapping/i);
});

test('Hermes on-disk fixture matrix covers lifecycle, parser, consent, and mutation boundaries', () => {
  const matrix = JSON.parse(readFileSync(new URL('../fixtures/integrations/hermes/matrix.json', import.meta.url), 'utf8'));
  assert.deepEqual(matrix.cases.map(entry => entry.name), [
    'absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall', 'scalar-hooks', 'scalar-pre-llm', 'drift',
  ]);
  const absent = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': '' } });
  const installedPlan = { provider: absent.provider, targets: absent.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
  const applied = { 'SOUL.md': absent.targets[0].plan.after, 'config.yaml': absent.targets[1].plan.after };
  let executed = 0;
  for (const fixture of matrix.cases) {
    executed += 1;
    if (['absent', 'preserve', 'legacy'].includes(fixture.name)) {
      const plan = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': fixture.yaml } });
      if (fixture.action) assert.equal(plan.targets[1].plan.action, fixture.action);
      if (fixture.preserves) assert.match(plan.targets[1].plan.after, new RegExp(fixture.preserves));
    } else if (['refuse', 'scalar-hooks', 'scalar-pre-llm'].includes(fixture.name)) {
      assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': fixture.yaml } }), new RegExp(fixture.error));
    } else if (fixture.name === 'adopt' || fixture.name === 'idempotence') {
      const repeated = hermesIntegration.planSetup({ ...runtime, files: applied });
      assert.equal(repeated.targets[1].plan.action, 'adopt-managed-yaml-hook');
      assert.equal(repeated.targets[1].plan.after, applied['config.yaml']);
      if (fixture.name === 'adopt') {
        const adoptedPlan = { provider: repeated.provider, targets: repeated.targets.map(target => ({ ...target, plan: durableManagedPlan(target.plan) })) };
        assert.doesNotMatch(hermesIntegration.planUninstall({ ...runtime, files: applied, installedPlan: adoptedPlan }).targets[1].plan.after, /taskmem/i);
      }
    } else if (fixture.name === 'verify') {
      assert.equal(hermesIntegration.verify({ ...runtime, files: applied, installedPlan }).status, fixture.status);
    } else if (fixture.name === 'uninstall') {
      assert.equal(hermesIntegration.planUninstall({ ...runtime, files: applied, installedPlan }).targets[1].plan.after, fixture.restores);
    } else if (fixture.name === 'drift') {
      const files = { ...applied, 'config.yaml': `${applied['config.yaml']}# drift\n` };
      assert.equal(hermesIntegration.verify({ ...runtime, files, installedPlan }).status, fixture.status);
      assert.throws(() => hermesIntegration.planUninstall({ ...runtime, files, installedPlan }), /drift/);
    } else assert.fail(`unhandled Hermes fixture row: ${fixture.name}`);
  }
  assert.equal(executed, matrix.cases.length);
  let consentExecuted = 0;
  for (const fixture of matrix.consent) {
    consentExecuted += 1;
    const result = hermesIntegration.verify({ ...runtime, files: applied, installedPlan, consentText: fixture.text, consentSnapshots: fixture.snapshots });
    assert.equal(result.status, fixture.status, fixture.name);
  }
  assert.equal(consentExecuted, matrix.consent.length);
  let mutations = 0;
  hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': '' }, write: () => mutations++, rename: () => mutations++, remove: () => mutations++ });
  hermesIntegration.planUninstall({ ...runtime, files: applied, installedPlan, write: () => mutations++, rename: () => mutations++, remove: () => mutations++ });
  assert.equal(mutations, 0);
});
