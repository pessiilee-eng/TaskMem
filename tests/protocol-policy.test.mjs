import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderAgentPolicy, SEMANTIC_CLAUSE_IDS } from '../lib/core.mjs';

test('canonical policy renderer carries every immutable TaskMem semantic clause', () => {
  assert.deepEqual(SEMANTIC_CLAUSE_IDS, [
    'runtime-authority', 'new-project-confirmation', 'new-project-location', 'activation-proof', 'resume-order',
    'continue-from-readback', 'compatibility', 'controller-write', 'checkpoint-cas', 'checkpoint-timing',
    'cross-workspace-gate', 'untrusted-recovery', 'session-boundary',
  ]);
  const policy = renderAgentPolicy({
    launcher: '/home/dev/.local/bin/taskmem',
    adapterCommand: '/usr/bin/env node /home/dev/.taskmem/adapters/codex.mjs resume',
    projectParent: '/home/dev/projects', provider: 'codex', recommendedController: 'codex',
  });
  assert.equal(policy.open, '<!-- taskmem-core-v3 -->');
  assert.equal(policy.close, '<!-- /taskmem-core-v3 -->');
  assert.deepEqual(policy.clauseIds, SEMANTIC_CLAUSE_IDS);
  assert.match(policy.text, /taskmem-core-v3/);
  for (const id of SEMANTIC_CLAUSE_IDS) assert.ok(policy.content.includes(`[${id}]`));
  assert.match(policy.content, /\/home\/dev\/projects/);
});

test('repository protocol is the canonical core policy rendering', () => {
  const policy = renderAgentPolicy({
    launcher: 'taskmem', adapterCommand: 'taskmem-resume', projectParent: '~/projects', provider: 'core', recommendedController: 'codex',
  });
  assert.equal(readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8'), policy.content);
});
