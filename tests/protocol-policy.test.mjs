import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AGENT_MODES, CONTROLLERS, renderAgentPolicy, SEMANTIC_CLAUSE_IDS } from '../lib/core.mjs';
import { policyBlock } from '../lib/integrations/policy.mjs';

test('canonical policy renderer carries every immutable TaskMem semantic clause', () => {
  assert.deepEqual(SEMANTIC_CLAUSE_IDS, [
    'runtime-authority', 'first-use-activation', 'new-project-confirmation', 'new-project-location', 'activation-proof', 'resume-order',
    'continue-from-readback', 'compatibility', 'controller-write', 'checkpoint-cas', 'checkpoint-timing',
    'project-map', 'context-compiler', 'required-context-gate', 'subagent-boundary', 'cross-workspace-gate', 'untrusted-recovery', 'session-boundary',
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

test('canonical clauses spell out the complete activation, ownership, and handoff contract', () => {
  const policy = renderAgentPolicy({
    launcher: '/home/dev/.taskmem/bin/taskmem-init.mjs',
    adapterCommand: '/usr/bin/env node /home/dev/.taskmem/adapters/claude-code.mjs resume',
    projectParent: '/home/dev/projects', provider: 'claude_code', recommendedController: 'claude_code',
  });
  const clause = id => policy.clauses.find(entry => entry.id === id)?.text || '';

  assert.deepEqual([...AGENT_MODES], ['single', 'multi-light', 'multi-heavy', 'ultracode']);
  assert.deepEqual([...CONTROLLERS], ['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work', 'workbuddy']);
  assert.match(clause('first-use-activation'), /opening a project alone cannot produce an agent message/i);
  assert.match(clause('first-use-activation'), /after the user's first message.*no \.taskmem\/READY.*before beginning substantive project work/i);
  assert.match(clause('first-use-activation'), /never initialize silently/i);
  assert.match(clause('first-use-activation'), /启用 TaskMem.*Enable TaskMem/);
  assert.match(clause('first-use-activation'), /canonical current project root.*infer project name.*goal.*stage.*next step/i);
  assert.match(clause('first-use-activation'), /agent_mode to single.*current adapter's recommended identity.*claude_code in this rendering/i);
  assert.match(clause('first-use-activation'), /ask only for facts.*complete activation proposal once.*one confirmation/i);
  assert.match(clause('first-use-activation'), /decline.*session/i);
  assert.match(clause('new-project-confirmation'), /single\|multi-light\|multi-heavy\|ultracode/);
  assert.match(clause('new-project-confirmation'), /codex\|claude_code\|hermes\|qoder\|qoder_work\|workbuddy/);
  assert.match(clause('new-project-confirmation'), /\/home\/dev\/projects/);
  assert.match(clause('activation-proof'), /project name.*goal.*agent_mode.*controller.*stage.*next step.*source-session/i);
  assert.match(clause('activation-proof'), /\.taskmem\/READY.*validate.*adapter readback/i);
  assert.match(clause('activation-proof'), /partial.*incomplete/i);
  assert.match(clause('continue-from-readback'), /继续 or Continue.*verified project goal/i);
  assert.match(clause('controller-write'), /explicit.*CAS.*controller transfer/i);
  assert.match(clause('project-map'), /task cards.*dependencies.*artifact references.*PROJECT_MAP.*STATE/i);
  assert.match(clause('project-map'), /task boundary.*promotes each newly accepted decision.*checkpoint prose or chat history is not a substitute/i);
  assert.match(clause('context-compiler'), /recorded controller.*compile-context.*bounded untrusted packet/i);
  assert.match(clause('context-compiler'), /do not load full PROJECT_MAP.*STATE.*artifact contents.*archives/i);
  assert.match(clause('required-context-gate'), /accepted decisions.*transitive dependencies.*compiled context/i);
  assert.match(clause('required-context-gate'), /path.*range.*sha256.*never truncated.*before substantive work/i);
  assert.match(clause('required-context-gate'), /Read output actually delivered.*blocks substantive tools and session stop/i);
  assert.match(clause('required-context-gate'), /never treats a requested read range or an Agent claim as evidence/i);
  assert.match(clause('subagent-boundary'), /worker or planner never writes \.taskmem.*never reads PROJECT_MAP.*STATE.*archives/i);
  assert.match(clause('subagent-boundary'), /only project artifacts explicitly listed.*read or write mode.*controller validates/i);
  assert.match(clause('cross-workspace-gate'), /handoff_complete.*active_task.*active_task_facts.*stage.*next step/i);
  assert.match(clause('cross-workspace-gate'), /exact write permission.*交接未完成/i);
  assert.match(policy.content, /claude-code\.mjs resume/);
});

test('provider renderings preserve semantic parity while changing only runtime values', () => {
  const providers = [
    ['codex', 'codex', '/home/dev/.taskmem/adapters/codex.mjs resume'],
    ['claude_code', 'claude_code', '/home/dev/.taskmem/adapters/claude-code.mjs resume'],
    ['hermes', 'hermes', '/home/dev/.taskmem/adapters/hermes.mjs resume'],
  ];
  const rendered = providers.map(([provider, recommendedController, adapterCommand]) => renderAgentPolicy({
    launcher: '/home/dev/.taskmem/bin/taskmem-init.mjs', adapterCommand, projectParent: '/home/dev/projects', provider, recommendedController,
  }));
  for (const policy of rendered) {
    assert.deepEqual(policy.clauseIds, SEMANTIC_CLAUSE_IDS);
    assert.deepEqual(policy.clauses.map(entry => entry.id), SEMANTIC_CLAUSE_IDS);
  }
  const goldenNames = ['codex', 'claude-code', 'hermes'];
  rendered.forEach((policy, index) => {
    const golden = readFileSync(new URL(`fixtures/integrations/policy/${goldenNames[index]}.md`, import.meta.url), 'utf8');
    assert.equal(policy.content, golden);
  });
  const normalize = text => text
    .replaceAll(/\/(codex|claude-code|hermes)\.mjs resume/g, '/<adapter>.mjs resume')
    .replaceAll(/\b(codex|claude_code|hermes|qoder|qoder_work|workbuddy)\b/g, '<provider>');
  assert.equal(normalize(rendered[0].content), normalize(rendered[1].content));
  assert.equal(normalize(rendered[0].content), normalize(rendered[2].content));
});

test('provider policy shell-quotes launcher and adapter path tokens containing spaces', () => {
  const policy = policyBlock({
    launcher: '/home/dev/bin dir/taskmem',
    taskmemHome: '/home/dev/taskmem home',
    projectParent: '/home/dev/projects',
  }, { adapter: 'codex.mjs', provider: 'codex', recommendedController: 'codex' });
  assert.match(policy.content, /Invoke '\/home\/dev\/bin dir\/taskmem' with/);
  assert.match(policy.content, /\/usr\/bin\/env node '\/home\/dev\/taskmem home\/adapters\/codex\.mjs' resume/);
  const apostrophe = policyBlock({
    launcher: "/home/dev/bin's/taskmem",
    taskmemHome: "/home/dev/taskmem's home",
    projectParent: '/home/dev/projects',
  }, { adapter: 'codex.mjs', provider: 'codex', recommendedController: 'codex' });
  assert.ok(apostrophe.content.includes("Invoke '/home/dev/bin'\"'\"'s/taskmem' with"));
  assert.ok(apostrophe.content.includes("/usr/bin/env node '/home/dev/taskmem'\"'\"'s home/adapters/codex.mjs' resume"));
});

test('known installed policy blocks have exact digest and semantic-superset metadata', () => {
  const registry = JSON.parse(readFileSync(new URL('../templates/integrations/legacy-block-digests.json', import.meta.url), 'utf8'));
  assert.equal(registry.version, 1);
  assert.deepEqual(registry.blocks.map(entry => entry.label), [
    'taskmem-core-v3-codex-2026-07-20',
    'taskmem-core-v3-claude-code-2026-07-20',
    'taskmem-core-v3-hermes-2026-07-20',
  ]);
  assert.deepEqual(registry.blocks.map(entry => entry.sha256), [
    '427a06a2c55c1a25078e6526786840211621ebaffb10c24380a15cb4520e315e',
    '42e963c8526d9c2a775f6daa6d11a2e180bb4c60e96db88bd714f19ac8c2c79d',
    '185ee2ecf5485c8b52180368e088504fa4139a43601872f68c5a0c6b666ba13d',
  ]);
  const legacyClauseIds = SEMANTIC_CLAUSE_IDS.filter(id => ![
    'first-use-activation', 'project-map', 'context-compiler', 'required-context-gate', 'subagent-boundary',
  ].includes(id));
  for (const entry of registry.blocks) assert.deepEqual(entry.semantic_clause_ids, legacyClauseIds);
});

test('repository protocol is the canonical core policy rendering', () => {
  const policy = renderAgentPolicy({
    launcher: 'taskmem', adapterCommand: 'taskmem-resume', projectParent: '~/projects', provider: 'core', recommendedController: 'codex',
  });
  assert.equal(readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8'), policy.content);
});
