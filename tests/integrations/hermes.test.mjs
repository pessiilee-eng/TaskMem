import test from 'node:test';
import assert from 'node:assert/strict';
import { hermesIntegration } from '../../lib/integrations/hermes.mjs';

const runtime = { launcher: '/home/dev/.local/bin/taskmem', taskmemHome: '/home/dev/.taskmem', projectParent: '/home/dev/projects', hermesHome: '/home/dev/.hermes' };

test('Hermes plans policy and one resolved pre_llm_call hook without consent mutation', () => {
  const plan = hermesIntegration.planSetup({ ...runtime, files: { 'SOUL.md': 'Personal soul\n', 'config.yaml': 'model: local\n' } });
  assert.equal(plan.writes, false);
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
