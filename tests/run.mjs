#!/usr/bin/env node
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
const core = process.env.TASKMEM_TEST_CORE ? resolve(process.env.TASKMEM_TEST_CORE) : candidate;
const bin = name => join(core, 'bin', `taskmem-${name}.mjs`);
const adapter = name => join(core, 'adapters', `${name}.mjs`);
const tempRoots = [];

function tempProject(name) {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-v3-test-'));
  tempRoots.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  return root;
}

function run(script, args = [], options = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    cwd: options.cwd,
    env: { ...process.env, ...(options.env || {}) },
    input: options.input,
  });
  return { ...result, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function json(result) {
  assert.equal(result.status, 0, `command failed (${result.status}): ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout);
}

function assertCoreRan(result) {
  assert.doesNotMatch(result.stderr, /Cannot find module|MODULE_NOT_FOUND/);
}

function initArgs(root, overrides = {}) {
  const values = {
    root,
    'project-name': 'Fixture Project',
    goal: 'Prove the shared TaskMem contract',
    'agent-mode': 'single',
    controller: 'codex',
    stage: 'initialized',
    'next-step': 'Run the first verified task',
    'source-session': 'fixture://source-session',
    'harness-ref': '.agent-harness/state.yaml',
    ...overrides,
  };
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`--${key}`, value]).concat('--json');
}

function handoffArgs(root, held, overrides = {}) {
  const values = {
    root,
    held,
    module: 'M1-pricing',
    'task-id': 'T-gpt-5-6-pricing',
    title: 'Add GPT-5.6 pricing',
    goal: 'Convert GPT-5.6 token usage into USD cost',
    'agent-mode': 'single',
    controller: 'codex',
    stage: 'implementation',
    'next-step': 'Add the failing pricing test',
    'source-session': 'codex://fixture-source-session',
    verification: 'Run swift test and verify the installed app',
    agent: 'codex',
    ...overrides,
  };
  return Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`--${key}`, value]).concat('--json');
}

function createV2Project(name = 'legacy-v2-handoff') {
  const root = tempProject(name);
  const tm = join(root, '.taskmem');
  mkdirSync(join(tm, 'modules'), { recursive: true });
  writeFileSync(join(tm, 'ROADMAP.md'), '# ROADMAP\n');
  writeFileSync(join(tm, 'PROTOCOL.md'), '# protocol v2.1\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nTASKMEM_VERSION: "2.1"\nproject_id: ${name}\nrepo_root: ${root}\nupdated_at: "2026-07-01T00:00:00+08:00"\nactive_module: ""\nactive_task: ""\nstatus: idle\nowner_agent: ""\nnext_agent: ""\nlast_write_agent: taskmem-hub\nlast_write_reason: old\npaused: false\npause_reason: ""\n---\n# STATE\n\n## 路由表（current，唯一权威）\n| 字段 | 值 |\n|---|---|\n| active_module |  |\n| active_task |  |\n| status | idle |\n| owner_agent |  |\n\n## 账本（ledger，append-only，禁止改写历史行）\n- \`2026-07-01T00:00:00+08:00\` | taskmem-hub | old\n`);
  return { root, tm };
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('core exposes all stable entrypoints', () => {
  for (const file of ['init', 'validate', 'resume', 'log', 'handoff'].map(bin)) statSync(file);
  for (const file of ['codex', 'claude-code', 'hermes'].map(adapter)) statSync(file);
  for (const file of ['claude-session-start.sh', 'claude-stop-check.sh', 'codex-session-start.sh', 'codex-stop-check.sh', 'stop-check.sh'].map(name => join(core, 'adapters', name))) statSync(file);
  for (const file of ['session-start-context', 'hermes-pre-verify'].map(adapter)) statSync(file);
});

test('transactional init publishes a valid v3 project with required facts', () => {
  const root = tempProject('fixture-project');
  const created = json(run(bin('init'), initArgs(root)));
  assert.equal(created.created, true);
  assert.equal(created.schema, '3.0');
  assert.equal(statSync(join(root, '.taskmem', 'READY')).isFile(), true);
  assert.match(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), /harness_ref: "\.agent-harness\/state\.yaml"/);
  const protocol = readFileSync(join(root, '.taskmem', 'PROTOCOL.md'), 'utf8');
  assert.match(protocol, /cross-workspace handoff/i);
  assert.match(protocol, /v2 modular.*checkpoint.*without migration/i);

  const validated = json(run(bin('validate'), ['--root', root, '--json']));
  assert.equal(validated.valid, true);
  assert.equal(validated.compatibility, 'read-write');

  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.deepEqual(
    Object.fromEntries(['project_name', 'project_goal', 'agent_mode', 'controller', 'stage', 'next_step'].map(k => [k, resumed[k]])),
    {
      project_name: 'Fixture Project',
      project_goal: 'Prove the shared TaskMem contract',
      agent_mode: 'single',
      controller: 'codex',
      stage: 'initialized',
      next_step: 'Run the first verified task',
    },
  );
});

test('new projects accept canonical multi mode for every supported controller', () => {
  for (const controller of ['codex', 'claude_code', 'hermes']) {
    const root = tempProject(`canonical-multi-${controller}`);
    const created = json(run(bin('init'), initArgs(root, {
      'agent-mode': 'multi',
      controller,
    })));
    assert.equal(created.agent_mode, 'multi');
    assert.equal(created.controller, controller);
    const resumed = json(run(bin('resume'), ['--root', root, '--json']));
    assert.equal(resumed.agent_mode, 'multi');
    assert.equal(resumed.controller, controller);
  }
});

test('missing required input fails without publishing partial TaskMem', () => {
  const root = tempProject('missing-goal');
  const result = run(bin('init'), initArgs(root, { goal: undefined }));
  assertCoreRan(result);
  assert.equal(result.status, 1);
  assert.throws(() => statSync(join(root, '.taskmem')));
});

test('injected transaction failure leaves neither final nor staging TaskMem', () => {
  const root = tempProject('failpoint');
  const result = run(bin('init'), initArgs(root), { env: { TASKMEM_FAILPOINT: 'after-stage' } });
  assertCoreRan(result);
  assert.equal(result.status, 4);
  assert.throws(() => statSync(join(root, '.taskmem')));
  const leftovers = readdirSync(join(root, '..')).filter(name => name.includes('.taskmem.staging-'));
  assert.deepEqual(leftovers, []);
});

test('repeated identical init is idempotent and conflicting init is rejected', () => {
  const root = tempProject('idempotent');
  const first = json(run(bin('init'), initArgs(root)));
  const stateBefore = readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8');
  const second = json(run(bin('init'), initArgs(root)));
  const stateAfter = readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8');
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.idempotent, true);
  assert.equal(stateAfter, stateBefore);
  const conflict = run(bin('init'), initArgs(root, { goal: 'A conflicting goal' }));
  assert.equal(conflict.status, 2);
  assert.equal(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8'), stateBefore);
});

test('checkpoint enforces compare-before-write and records conflicts', () => {
  const root = tempProject('checkpoint');
  json(run(bin('init'), initArgs(root)));
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const updated = json(run(bin('log'), [
    '--root', root, '--held', held, '--reason', 'advance fixture', '--agent', 'codex',
    '--stage', 'implementation', '--next-step', 'Verify the adapter', '--json',
  ]));
  assert.notEqual(updated.updated_at, held);
  const stale = run(bin('log'), ['--root', root, '--held', held, '--reason', 'stale write', '--json']);
  assert.equal(stale.status, 3);
  assert.match(readFileSync(join(root, '.taskmem', 'conflicts.log'), 'utf8'), /stale write/);
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.stage, 'implementation');
  assert.equal(resumed.next_step, 'Verify the adapter');
});

test('v3 checkpoint failure between STATE and READY rolls back both files', () => {
  const root = tempProject('checkpoint-ready-rollback');
  json(run(bin('init'), initArgs(root)));
  const statePath = join(root, '.taskmem', 'STATE.md');
  const readyPath = join(root, '.taskmem', 'READY');
  const stateBefore = readFileSync(statePath, 'utf8');
  const readyBefore = readFileSync(readyPath, 'utf8');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const result = run(bin('log'), [
    '--root', root, '--held', held, '--reason', 'injected checkpoint failure', '--agent', 'codex',
    '--stage', 'must-not-persist', '--json',
  ], { env: { TASKMEM_FAILPOINT: 'checkpoint-before-ready' } });
  assertCoreRan(result);
  assert.equal(result.status, 4);
  assert.equal(readFileSync(statePath, 'utf8'), stateBefore);
  assert.equal(readFileSync(readyPath, 'utf8'), readyBefore);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('active TaskMem write lock rejects checkpoint and handoff without mutation', () => {
  const { root, tm } = createV2Project('active-write-lock');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const lock = join(tm, '.write-lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), `${JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() })}\n`);
  try {
    const checkpointResult = run(bin('log'), [
      '--root', root, '--held', held, '--reason', 'must be blocked', '--agent', 'codex', '--json',
    ]);
    assert.equal(checkpointResult.status, 3);
    const handoffResult = run(bin('handoff'), handoffArgs(root, held));
    assert.equal(handoffResult.status, 3);
    assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
    assert.equal(statSync(join(tm, 'modules', 'M1-pricing'), { throwIfNoEntry: false }), undefined);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
});

test('stale TaskMem write lock is recovered only when owner is gone', () => {
  const { root, tm } = createV2Project('stale-write-lock');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const lock = join(tm, '.write-lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), `${JSON.stringify({ pid: 999999, created_at: '2000-01-01T00:00:00.000Z' })}\n`);
  const result = json(run(bin('log'), [
    '--root', root, '--held', held, '--reason', 'recover stale lock', '--agent', 'codex', '--json',
  ]));
  assert.notEqual(result.updated_at, held);
  assert.equal(statSync(lock, { throwIfNoEntry: false }), undefined);
});

test('v2 modular projects remain readable and unmodified', () => {
  const root = tempProject('legacy-v2');
  const tm = join(root, '.taskmem');
  mkdirSync(join(tm, 'modules'), { recursive: true });
  writeFileSync(join(tm, 'ROADMAP.md'), '# ROADMAP\n');
  writeFileSync(join(tm, 'PROTOCOL.md'), '# protocol v2.1\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nTASKMEM_VERSION: "2.1"\nproject_id: legacy-v2\nrepo_root: ${root}\nupdated_at: "2026-07-01T00:00:00+08:00"\nactive_task: modules/M1/tasks/T-one.md\nstatus: in_progress\n---\n# STATE\n`);
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(result.schema, '2.1');
  assert.equal(result.compatibility, 'read-compatible');
  assert.equal(result.project_name, 'legacy-v2');
  assert.equal(result.project_goal, null);
  assert.ok(result.missing_fields.includes('project_goal'));
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
});

test('v2 modular projects keep compare-before-write through the core without migration', () => {
  const root = tempProject('legacy-v2-write');
  const tm = join(root, '.taskmem');
  mkdirSync(join(tm, 'modules'), { recursive: true });
  writeFileSync(join(tm, 'ROADMAP.md'), '# ROADMAP\n');
  writeFileSync(join(tm, 'PROTOCOL.md'), '# protocol v2.1\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nTASKMEM_VERSION: "2.1"\nproject_id: legacy-v2-write\nrepo_root: ${root}\nupdated_at: "2026-07-01T00:00:00+08:00"\nactive_module: M1-old\nactive_task: modules/M1-old/tasks/T-one.md\nstatus: in_progress\nowner_agent: codex\nnext_agent: codex\nlast_write_agent: codex\nlast_write_reason: old\npaused: false\npause_reason: ""\n---\n# STATE\n\n## 路由表（current，唯一权威）\n| 字段 | 值 |\n|---|---|\n| active_module | M1-old |\n| active_task | modules/M1-old/tasks/T-one.md |\n| status | in_progress |\n| owner_agent | codex |\n\n## 账本（ledger，append-only，禁止改写历史行）\n- \`2026-07-01T00:00:00+08:00\` | codex | old\n`);
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const updated = json(run(bin('log'), [
    '--root', root, '--held', held, '--reason', 'legacy checkpoint', '--agent', 'codex',
    '--active-module', 'M2-next', '--active-task', 'modules/M2-next/tasks/T-two.md', '--status', 'in_progress', '--json',
  ]));
  assert.notEqual(updated.updated_at, held);
  assert.equal(statSync(join(tm, 'READY'), { throwIfNoEntry: false }), undefined);
  const raw = readFileSync(join(tm, 'STATE.md'), 'utf8');
  assert.match(raw, /active_module: "M2-next"/);
  assert.match(raw, /\| active_task \| modules\/M2-next\/tasks\/T-two\.md \|/);
  assert.match(raw, /legacy checkpoint/);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).schema, '2.1');
});

test('foreign-cwd handoff makes a v2 project resumable through all three adapters', () => {
  const { root, tm } = createV2Project('foreign-cwd-v2');
  const foreign = tempProject('foreign-workspace');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'], { cwd: foreign })).updated_at;
  const result = json(run(bin('handoff'), handoffArgs(root, held), { cwd: foreign }));
  assert.equal(result.handoff_complete, true);
  assert.equal(result.active_task, 'modules/M1-pricing/tasks/T-gpt-5-6-pricing.md');
  assert.equal(statSync(join(tm, result.active_task)).isFile(), true);
  assert.match(readFileSync(join(tm, result.active_task), 'utf8'), /source_session_ref: "codex:\/\/fixture-source-session"/);
  assert.equal(statSync(join(tm, 'READY'), { throwIfNoEntry: false }), undefined);

  const summaries = ['codex', 'claude-code', 'hermes'].map(name => json(run(adapter(name), ['resume', '--root', root, '--json'], { cwd: foreign })));
  const taskFacts = value => value.active_task_facts;
  assert.deepEqual(taskFacts(summaries[0]), taskFacts(summaries[1]));
  assert.deepEqual(taskFacts(summaries[1]), taskFacts(summaries[2]));
  assert.equal(summaries[0].active_task_facts.task_goal, 'Convert GPT-5.6 token usage into USD cost');
  assert.equal(summaries[0].active_task_facts.stage, 'implementation');
  assert.equal(summaries[0].active_task_facts.next_step, 'Add the failing pricing test');
});

test('successful handoff is idempotent when the source retries with its original held timestamp', () => {
  const { root } = createV2Project('idempotent-v2-handoff');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const first = json(run(bin('handoff'), handoffArgs(root, held)));
  const second = json(run(bin('handoff'), handoffArgs(root, held)));
  assert.equal(first.handoff_complete, true);
  assert.equal(second.handoff_complete, true);
  assert.equal(second.created, false);
  assert.equal(second.idempotent, true);
  assert.equal(second.active_task, first.active_task);
  assert.equal(second.updated_at, first.updated_at);
});

test('handoff round-trips quotes and newlines without frontmatter injection', () => {
  const { root, tm } = createV2Project('quoted-v2-handoff');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const hostileGoal = 'Fix the "flash" bug\nowner_agent: attacker\n---';
  const hostileNext = 'Write test\nstage: compromised';
  const result = json(run(bin('handoff'), handoffArgs(root, held, { goal: hostileGoal, 'next-step': hostileNext })));
  assert.equal(result.handoff_complete, true);
  assert.equal(result.active_task_facts.task_goal, hostileGoal);
  assert.equal(result.active_task_facts.next_step, hostileNext);
  const state = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(state.active_task_facts.owner_agent, 'codex');
  assert.equal(state.next_step, hostileNext);
  assert.match(readFileSync(join(tm, 'STATE.md'), 'utf8'), /owner_agent: "codex"/);
});

test('v3 handoff persists source session, owner, and active-task facts', () => {
  const root = tempProject('v3-handoff');
  json(run(bin('init'), initArgs(root)));
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const result = json(run(bin('handoff'), handoffArgs(root, held)));
  assert.equal(result.schema, '3.0');
  assert.equal(result.handoff_complete, true);
  assert.equal(result.active_task_facts.source_session_ref, 'codex://fixture-source-session');
  const state = readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8');
  assert.match(state, /source_session_ref: "codex:\/\/fixture-source-session"/);
  assert.match(state, /owner_agent: "codex"/);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('stale handoff records conflict and leaves no task artifacts or STATE mutation', () => {
  const { root, tm } = createV2Project('stale-v2-handoff');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  json(run(bin('log'), ['--root', root, '--held', held, '--reason', 'concurrent writer', '--agent', 'codex', '--json']));
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = run(bin('handoff'), handoffArgs(root, held));
  assert.equal(result.status, 3);
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
  assert.equal(statSync(join(tm, 'modules', 'M1-pricing', 'tasks', 'T-gpt-5-6-pricing.md'), { throwIfNoEntry: false }), undefined);
  assert.match(readFileSync(join(tm, 'conflicts.log'), 'utf8'), /cross-workspace handoff/);
});

test('injected handoff failure cleans new artifacts and leaves target not resumable', () => {
  const { root, tm } = createV2Project('failed-v2-handoff');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = run(bin('handoff'), handoffArgs(root, held), { env: { TASKMEM_HANDOFF_FAILPOINT: 'before-checkpoint' } });
  assert.equal(result.status, 4);
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
  assert.equal(statSync(join(tm, 'modules', 'M1-pricing'), { throwIfNoEntry: false }), undefined);
});

test('handoff readback failure restores the previous v3 STATE and READY pair', () => {
  const root = tempProject('failed-v3-handoff-readback');
  json(run(bin('init'), initArgs(root)));
  const tm = join(root, '.taskmem');
  const statePath = join(tm, 'STATE.md');
  const readyPath = join(tm, 'READY');
  const stateBefore = readFileSync(statePath, 'utf8');
  const readyBefore = readFileSync(readyPath, 'utf8');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const result = run(bin('handoff'), handoffArgs(root, held), {
    env: { TASKMEM_HANDOFF_FAILPOINT: 'after-checkpoint' },
  });
  assertCoreRan(result);
  assert.equal(result.status, 4);
  assert.equal(readFileSync(statePath, 'utf8'), stateBefore);
  assert.equal(readFileSync(readyPath, 'utf8'), readyBefore);
  assert.equal(statSync(join(tm, 'modules', 'M1-pricing'), { throwIfNoEntry: false }), undefined);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).active_task, '');
});

test('legacy four-file handoff is rejected without mutation', () => {
  const root = tempProject('legacy-four-handoff');
  const tm = join(root, '.taskmem');
  mkdirSync(tm);
  writeFileSync(join(tm, 'PROTOCOL.md'), '# legacy protocol\n');
  writeFileSync(join(tm, 'TASKS.md'), '# tasks\n');
  writeFileSync(join(tm, 'LOG.md'), '# log\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nproject_name: Legacy Four\nupdated_at: "2026-07-02T00:00:00+08:00"\nstatus: idle\n---\n# STATE\n`);
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = run(bin('handoff'), handoffArgs(root, '2026-07-02T00:00:00+08:00'));
  assertCoreRan(result);
  assert.equal(result.status, 1);
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
  assert.equal(statSync(join(tm, 'modules'), { throwIfNoEntry: false }), undefined);
});

test('hybrid layout with four-file markers remains read-only even when v2 markers also exist', () => {
  const root = tempProject('hybrid-four-file-handoff');
  const tm = join(root, '.taskmem');
  mkdirSync(join(tm, 'modules'), { recursive: true });
  writeFileSync(join(tm, 'PROTOCOL.md'), '# ambiguous protocol\n');
  writeFileSync(join(tm, 'ROADMAP.md'), '# roadmap\n');
  writeFileSync(join(tm, 'TASKS.md'), '# legacy tasks\n');
  writeFileSync(join(tm, 'LOG.md'), '# legacy log\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nTASKMEM_VERSION: "2.1"\nproject_id: hybrid\nrepo_root: ${root}\nupdated_at: "2026-07-02T00:00:00+08:00"\nactive_task: ""\nstatus: idle\n---\n# STATE\n`);
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = run(bin('handoff'), handoffArgs(root, '2026-07-02T00:00:00+08:00'));
  assertCoreRan(result);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
  assert.equal(statSync(join(tm, 'modules', 'M1-pricing'), { throwIfNoEntry: false }), undefined);
});

test('read-only target makes handoff fail without a false active task', () => {
  const { root, tm } = createV2Project('readonly-v2-handoff');
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  chmodSync(join(tm, 'STATE.md'), 0o444);
  chmodSync(join(tm, 'modules'), 0o555);
  chmodSync(tm, 0o555);
  try {
    const result = run(bin('handoff'), handoffArgs(root, held));
    assertCoreRan(result);
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
  } finally {
    chmodSync(tm, 0o755);
    chmodSync(join(tm, 'modules'), 0o755);
    chmodSync(join(tm, 'STATE.md'), 0o644);
  }
});

test('resume refuses an active-task symlink that escapes .taskmem', () => {
  const { root, tm } = createV2Project('symlink-resume-v2');
  const external = join(root, 'outside-task.md');
  writeFileSync(external, `---\ntask_goal: "EXTERNAL SECRET"\nstage: "outside"\n---\n# outside\n`);
  const link = join(tm, 'modules', 'outside-task.md');
  symlinkSync(external, link);
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  json(run(bin('log'), [
    '--root', root, '--held', held, '--reason', 'point at unsafe fixture', '--agent', 'codex',
    '--active-task', 'modules/outside-task.md', '--json',
  ]));
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.active_task, 'modules/outside-task.md');
  assert.equal(resumed.active_task_facts, null);
});

test('handoff refuses a module symlink and never writes outside .taskmem', () => {
  const { root, tm } = createV2Project('symlink-handoff-v2');
  const external = join(root, 'outside-module');
  mkdirSync(external);
  symlinkSync(external, join(tm, 'modules', 'M1-pricing'));
  const held = json(run(bin('log'), ['--root', root, '--check', '--json'])).updated_at;
  const result = run(bin('handoff'), handoffArgs(root, held));
  assertCoreRan(result);
  assert.notEqual(result.status, 0);
  assert.deepEqual(readdirSync(external), []);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).active_task, '');
});

test('resume rejects a symlinked TaskMem root', () => {
  const { tm } = createV2Project('external-resume-target');
  const root = tempProject('symlinked-resume-host');
  symlinkSync(tm, join(root, '.taskmem'));
  const result = run(bin('resume'), ['--root', root, '--json']);
  assertCoreRan(result);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic link/i);
});

test('checkpoint rejects a symlinked TaskMem root without changing the target', () => {
  const { tm } = createV2Project('external-checkpoint-target');
  const root = tempProject('symlinked-checkpoint-host');
  symlinkSync(tm, join(root, '.taskmem'));
  const statePath = join(tm, 'STATE.md');
  const before = readFileSync(statePath, 'utf8');
  const result = run(bin('log'), [
    '--root', root,
    '--held', '2026-07-01T00:00:00+08:00',
    '--reason', 'must not escape the project',
    '--agent', 'codex',
    '--json',
  ]);
  assertCoreRan(result);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(statePath, 'utf8'), before);
  assert.equal(statSync(join(tm, '.write-lock'), { throwIfNoEntry: false }), undefined);
});

test('handoff rejects a symlinked TaskMem root without creating external task files', () => {
  const { tm } = createV2Project('external-handoff-target');
  const root = tempProject('symlinked-handoff-host');
  symlinkSync(tm, join(root, '.taskmem'));
  const statePath = join(tm, 'STATE.md');
  const before = readFileSync(statePath, 'utf8');
  const result = run(bin('handoff'), handoffArgs(root, '2026-07-01T00:00:00+08:00'));
  assertCoreRan(result);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(statePath, 'utf8'), before);
  assert.equal(statSync(join(tm, 'modules', 'M1-pricing'), { throwIfNoEntry: false }), undefined);
});

test('legacy four-file projects remain readable and unmodified', () => {
  const root = tempProject('legacy-four');
  const tm = join(root, '.taskmem');
  mkdirSync(tm);
  writeFileSync(join(tm, 'PROTOCOL.md'), '# legacy protocol\n');
  writeFileSync(join(tm, 'TASKS.md'), '# tasks\n- doing: first task\n');
  writeFileSync(join(tm, 'LOG.md'), 'TaskMem 初始化完成\n');
  writeFileSync(join(tm, 'STATE.md'), `---\nproject_name: Legacy Four\nproject_goal: Preserve compatibility\nagent_mode: multi-light\ncontroller: hermes\nstage: research\nnext_step: Read the first task\nupdated_at: "2026-07-02T00:00:00+08:00"\nstatus: doing\n---\n# STATE\n`);
  const before = readFileSync(join(tm, 'STATE.md'), 'utf8');
  const result = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(result.schema, 'legacy-four-file');
  assert.equal(result.compatibility, 'read-compatible');
  assert.equal(result.project_goal, 'Preserve compatibility');
  assert.equal(result.agent_mode, 'multi-light');
  assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), before);
});

test('empty TaskMem directory is rejected as not resumable', () => {
  const root = tempProject('empty-taskmem');
  mkdirSync(join(root, '.taskmem'));
  const result = run(bin('resume'), ['--root', root, '--json']);
  assertCoreRan(result);
  assert.equal(result.status, 1);
});

test('all three adapters return the same recovery facts', () => {
  const root = tempProject('adapter-equivalence');
  json(run(bin('init'), initArgs(root, { controller: 'hermes', 'agent-mode': 'multi' })));
  const summaries = ['codex', 'claude-code', 'hermes'].map(name => json(run(adapter(name), ['resume', '--root', root, '--json'])));
  const facts = value => Object.fromEntries(['project_name', 'project_goal', 'agent_mode', 'controller', 'stage', 'next_step', 'active_task'].map(k => [k, value[k]]));
  assert.deepEqual(facts(summaries[0]), facts(summaries[1]));
  assert.deepEqual(facts(summaries[1]), facts(summaries[2]));
});

test('Hermes pre-LLM adapter injects recovery context only once per session', () => {
  const root = tempProject('hermes-first-turn');
  json(run(bin('init'), initArgs(root, { controller: 'hermes' })));
  const runtime = mkdtempSync(join(tmpdir(), 'taskmem-hermes-runtime-'));
  tempRoots.push(runtime);
  const payload = JSON.stringify({ session_id: 'fixture-session', cwd: root });
  const first = run(adapter('hermes-first-turn'), [], { input: payload, env: { TASKMEM_RUNTIME_DIR: runtime } });
  assert.equal(first.status, 0, first.stderr);
  const injected = JSON.parse(first.stdout);
  assert.match(injected.context, /Prove the shared TaskMem contract/);
  assert.match(injected.context, /Run the first verified task/);
  const second = run(adapter('hermes-first-turn'), [], { input: payload, env: { TASKMEM_RUNTIME_DIR: runtime } });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, '');
});

test('Hermes pre-LLM adapter default marker directory works in restricted environments', () => {
  const root = tempProject('hermes-default-runtime');
  json(run(bin('init'), initArgs(root, { controller: 'hermes' })));
  const payload = JSON.stringify({ session_id: `fixture-default-${process.pid}-${Date.now()}`, cwd: root });
  const result = run(adapter('hermes-first-turn'), [], { input: payload });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).context, /Run the first verified task/);
});

test('checkpoints refuse controller changes without an explicit override', () => {
  const root = tempProject('controller-guard');
  json(run(bin('init'), initArgs(root)));
  const held = json(run(bin('resume'), ['--root', root, '--json'])).updated_at;
  const denied = run(bin('log'), ['--root', root, '--held', held, '--reason', 'probe flip', '--agent', 'claude_code', '--controller', 'hermes', '--json']);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /allow-controller-change/);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).controller, 'codex');
  const allowed = json(run(bin('log'), ['--root', root, '--held', held, '--reason', 'explicit transfer', '--agent', 'claude_code', '--controller', 'hermes', '--allow-controller-change', 'true', '--json']));
  assert.equal(allowed.controller, 'hermes');
});

test('session-start emitter injects recovery context for projects and an init proposal for bare git repos', () => {
  const root = tempProject('session-start-project');
  json(run(bin('init'), initArgs(root)));
  const withProject = run(adapter('session-start-context'), ['codex'], { input: JSON.stringify({ cwd: root }) });
  assert.equal(withProject.status, 0, withProject.stderr);
  const out = JSON.parse(withProject.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /Run the first verified task/);

  const bare = tempProject('session-start-bare');
  mkdirSync(join(bare, '.git'));
  const hint = run(adapter('session-start-context'), ['claude_code'], { input: JSON.stringify({ cwd: bare }) });
  assert.equal(hint.status, 0, hint.stderr);
  assert.match(JSON.parse(hint.stdout).hookSpecificOutput.additionalContext, /propose TaskMem initialization/);
});

test('Hermes pre-LLM adapter proposes initialization once in bare git repositories', () => {
  const bare = tempProject('hermes-bare');
  mkdirSync(join(bare, '.git'));
  const runtime = mkdtempSync(join(tmpdir(), 'taskmem-hermes-runtime-'));
  tempRoots.push(runtime);
  const payload = JSON.stringify({ session_id: 'bare-session', cwd: bare });
  const first = run(adapter('hermes-first-turn'), [], { input: payload, env: { TASKMEM_RUNTIME_DIR: runtime } });
  assert.equal(first.status, 0, first.stderr);
  assert.match(JSON.parse(first.stdout).context, /propose TaskMem initialization/);
  const second = run(adapter('hermes-first-turn'), [], { input: payload, env: { TASKMEM_RUNTIME_DIR: runtime } });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout, '');
});

test('Hermes pre-verify adapter demands a checkpoint when changed files are newer than STATE', () => {
  const root = tempProject('hermes-pre-verify');
  json(run(bin('init'), initArgs(root, { controller: 'hermes' })));
  const file = join(root, 'changed.txt');
  writeFileSync(file, 'x');
  const future = new Date(Date.now() + 60_000);
  utimesSync(file, future, future);
  const result = run(adapter('hermes-pre-verify'), [], { input: JSON.stringify({ cwd: root, extra: { attempt: 0, changed_paths: ['changed.txt'] } }) });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.action, 'continue');
  assert.match(parsed.message, /Checkpoint required/);
  assert.match(parsed.message, /--held \S+/);
  const repeat = run(adapter('hermes-pre-verify'), [], { input: JSON.stringify({ cwd: root, extra: { attempt: 1, changed_paths: ['changed.txt'] } }) });
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(repeat.stdout, '');
});

let failed = 0;
try {
  for (const { name, fn } of tests) {
    try {
      fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}`);
      console.error(error.stack || error.message);
    }
  }
} finally {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
}

console.log(`\n${tests.length - failed}/${tests.length} tests passed`);
process.exitCode = failed === 0 ? 0 : 1;
