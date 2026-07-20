import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hermesIntegration } from '../../lib/integrations/hermes.mjs';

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

test('Hermes YAML ownership is parent-aware and migrates only the exact HOME legacy hook', () => {
  const nested = 'profile:\n  hooks:\n    pre_llm_call:\n      - command: "keep nested"\nmodel: local\n';
  const nestedPlan = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': nested } });
  assert.match(nestedPlan.targets[1].plan.after, /^hooks:/m);
  assert.match(nestedPlan.targets[1].plan.after, /profile:\n  hooks:\n    pre_llm_call:\n      - command: "keep nested"/);

  const scopedDuplicates = 'one:\n  value: 1\ntwo:\n  value: 2\n';
  assert.doesNotThrow(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': scopedDuplicates } }));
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
});

test('Hermes on-disk fixture matrix covers lifecycle, parser, consent, and mutation boundaries', () => {
  const matrix = JSON.parse(readFileSync(new URL('../fixtures/integrations/hermes/matrix.json', import.meta.url), 'utf8'));
  assert.deepEqual(matrix.cases.map(entry => entry.name), ['absent', 'adopt', 'preserve', 'refuse', 'legacy', 'idempotence', 'verify', 'uninstall']);
  for (const fixture of matrix.cases.filter(entry => Object.hasOwn(entry, 'yaml') && !entry.error)) {
    const plan = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': fixture.yaml } });
    if (fixture.action) assert.equal(plan.targets[1].plan.action, fixture.action);
    if (fixture.preserves) assert.match(plan.targets[1].plan.after, new RegExp(fixture.preserves));
  }
  const refusal = matrix.cases.find(entry => entry.name === 'refuse');
  assert.throws(() => hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': refusal.yaml } }), new RegExp(refusal.error));
  const setup = hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': '' } });
  const files = { 'SOUL.md': setup.targets[0].plan.after, 'config.yaml': setup.targets[1].plan.after };
  for (const fixture of matrix.consent) {
    const result = hermesIntegration.verify({ ...runtime, files, installedPlan: setup, consentText: fixture.text, consentSnapshots: fixture.snapshots });
    assert.equal(result.status, fixture.status, fixture.name);
  }
  let mutations = 0;
  hermesIntegration.planSetup({ ...runtime, files: { 'config.yaml': '' }, write: () => mutations++, rename: () => mutations++, remove: () => mutations++ });
  hermesIntegration.planUninstall({ ...runtime, files, installedPlan: setup, write: () => mutations++, rename: () => mutations++, remove: () => mutations++ });
  assert.equal(mutations, 0);
});
