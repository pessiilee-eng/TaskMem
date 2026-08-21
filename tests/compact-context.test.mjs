import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  parseState,
  recoveryEnvelope,
  renderAgentPolicy,
} from '../lib/core.mjs';

const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
const bin = name => join(candidate, 'bin', `taskmem-${name}.mjs`);
const roots = [];

function run(script, args = [], options = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env ?? {}) },
  });
}

function json(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function fixture(name = 'compact-context') {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-public-compact-'));
  roots.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  const created = json(run(bin('init'), [
    '--root', root,
    '--project-name', 'Compact Context',
    '--goal', 'Keep recovery small without weakening trust boundaries',
    '--agent-mode', 'single',
    '--controller', 'codex',
    '--stage', 'test',
    '--next-step', 'Run bounded checkpoints',
    '--source-session', 'test://compact',
    '--json',
  ]));
  return { root, tm: join(root, '.taskmem'), created };
}

function checkpoint(root, held, reason, options = {}) {
  return run(bin('log'), [
    '--root', root,
    '--held', held,
    '--reason', reason,
    '--agent', 'codex',
    '--json',
  ], options);
}

function handoff(root, held, options = {}) {
  return run(bin('handoff'), [
    '--root', root,
    '--held', held,
    '--module', 'M1-compact',
    '--task-id', 'T-compact-handoff',
    '--title', 'Compact handoff',
    '--goal', 'Expose bounded active task facts',
    '--agent-mode', 'single',
    '--controller', 'codex',
    '--stage', 'implementation',
    '--next-step', 'Verify compact readback',
    '--source-session', 'test://handoff',
    '--verification', 'node --test tests/compact-context.test.mjs',
    '--agent', 'codex',
    '--json',
  ], options);
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function stateFields(tm) {
  return parseState(readFileSync(join(tm, 'STATE.md'), 'utf8')).fields;
}

function archiveEntries(tm) {
  return readdirSync(join(tm, 'archive', 'checkpoints')).sort();
}

function archiveRecordReference(record) {
  const raw = `${JSON.stringify(record, null, 2)}\n`;
  const timestamp = String(record.updated_at ?? record.state_updated_at ?? 'unknown')
    .replace(/[^0-9A-Za-z]+/g, '-')
    .replace(/^-|-$/g, '');
  return {
    raw,
    reference: `archive/checkpoints/${record.kind}-${timestamp}-${sha256(raw)}.json`,
  };
}

function replaceLastCheckpointReference(tm, reference) {
  const statePath = join(tm, 'STATE.md');
  const readyPath = join(tm, 'READY');
  const state = readFileSync(statePath, 'utf8').replace(
    /^last_checkpoint_ref:.*$/mu,
    `last_checkpoint_ref: "${reference}"`,
  );
  writeFileSync(statePath, state);
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  ready.state_sha256 = sha256(state);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);
}

test.after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('resume and automatic recovery expose bounded compact facts without a normal full-state instruction', () => {
  const { root, created } = fixture('resume');
  const handed = json(handoff(root, created.updated_at));
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.resume_mode, 'compact');
  assert.equal(resumed.read_policy.normal, 'resume_facts_and_active_task_facts');
  assert.match(resumed.read_policy.missing_fact_fallback, /frontmatter|active task/i);
  assert.match(resumed.read_policy.defer_full_state_until, /audit|diagnosis/i);
  assert.doesNotMatch(resumed.read_policy.defer_full_state_until, /facts_missing/i);
  assert.equal(resumed.active_task_facts.task_goal, 'Expose bounded active task facts');
  assert.equal(resumed.active_task_consistent, true);
  assert.deepEqual(resumed.active_task_conflicts, []);
  assert.equal(resumed.project_map_repair_required, false);

  const envelope = json(run(bin('resume'), ['--root', root, '--envelope', '--json']));
  assert.equal(envelope.kind, 'taskmem.recovery');
  assert.equal(envelope.version, 2);
  assert.equal(envelope.facts.active_task_facts.task_goal, 'Expose bounded active task facts');
  assert.equal(envelope.facts.active_task_consistent, true);
  assert.deepEqual(envelope.facts.active_task_conflicts, []);
  assert.equal(envelope.facts.project_map_repair_required, false);
  assert.equal(envelope.facts.resume_mode, 'compact');
  assert.deepEqual(envelope.facts.read_policy, resumed.read_policy);

  const policy = renderAgentPolicy({
    launcher: 'taskmem',
    adapterCommand: 'taskmem-resume',
    projectParent: '~/projects',
    provider: 'core',
    recommendedController: 'codex',
  });
  const resumeClause = policy.clauses.find(clause => clause.id === 'resume-order').text;
  assert.match(resumeClause, /compact.*active.task facts/i);
  assert.doesNotMatch(resumeClause, /then read \.taskmem\/STATE\.md/i);
  assert.equal(handed.handoff_complete, true);
});

test('automatic recovery validates nested fields and the complete envelope', () => {
  const base = {
    compatibility: 'read-write',
    project_name: 'Fixture',
    project_goal: 'Resume safely',
    agent_mode: 'single',
    controller: 'codex',
    stage: 'test',
    next_step: 'Verify bounds',
    active_task: 'modules/M1/tasks/T-one.md',
    status: 'in_progress',
    updated_at: '2026-07-27T00:00:00.000Z',
    active_task_facts: {
      task_id: 'T-one',
      title: 'One task',
      task_goal: 'Stay bounded',
      agent_mode: 'single',
      controller: 'codex',
      stage: 'test',
      next_step: 'Finish',
      source_session_ref: 'test://one',
      verification: 'npm test',
      status: 'in_progress',
      owner_agent: 'codex',
    },
    resume_mode: 'compact',
    read_policy: {
      normal: 'resume_facts_and_active_task_facts',
      missing_fact_fallback: 'rerun adapter, then read only the relevant frontmatter or active task',
      defer_full_state_until: 'explicit audit, or diagnosis that compact re-resume and targeted frontmatter cannot resolve',
    },
  };
  assert.equal(recoveryEnvelope(base).facts.active_task_facts.title, 'One task');
  assert.throws(
    () => recoveryEnvelope({
      ...base,
      active_task_facts: { ...base.active_task_facts, title: 'bad\u0000title' },
    }),
    /control character/i,
  );
  assert.throws(
    () => recoveryEnvelope({
      ...base,
      active_task_facts: { ...base.active_task_facts, verification: 'x'.repeat(4097) },
    }),
    /length limit/i,
  );
  assert.throws(
    () => recoveryEnvelope({
      ...base,
      project_goal: 'a'.repeat(4000),
      next_step: 'b'.repeat(4000),
      active_task_facts: {
        ...base.active_task_facts,
        task_goal: 'c'.repeat(4000),
      },
    }),
    /total length limit/i,
  );
});

test('v3 STATE keeps five recent checkpoints and committed history in contained archive records', () => {
  const { root, tm, created } = fixture('bounded-history');
  let held = created.updated_at;
  for (let index = 0; index < 12; index += 1) {
    held = json(checkpoint(root, held, `checkpoint-${index}-${'x'.repeat(120)}`)).updated_at;
  }

  const state = readFileSync(join(tm, 'STATE.md'), 'utf8');
  assert.match(state, /## Recent checkpoints \(bounded\)/);
  assert.equal((state.match(/^- `/gmu) ?? []).length, 5);
  assert.equal(archiveEntries(tm).length, 13);
  const fields = stateFields(tm);
  assert.equal(fields.checkpoint_archive, 'archive/checkpoints');
  assert.match(fields.last_checkpoint_ref, /^archive\/checkpoints\/checkpoint-.*\.json$/);
});

test('v3 accepts exact legacy 16-hex checkpoint names and writes new records with full digests', () => {
  const { root, tm, created } = fixture('legacy-short-checkpoint-name');
  const fullReference = stateFields(tm).last_checkpoint_ref;
  const fullRecord = JSON.parse(readFileSync(join(tm, fullReference), 'utf8'));
  const timestamp = fullRecord.updated_at.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-|-$/g, '');
  const legacyReference = `archive/checkpoints/checkpoint-${timestamp}-${sha256(JSON.stringify(fullRecord)).slice(0, 16)}.json`;
  assert.notEqual(legacyReference, fullReference);
  renameSync(join(tm, fullReference), join(tm, legacyReference));
  replaceLastCheckpointReference(tm, legacyReference);

  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.updated_at, created.updated_at);
  const updated = json(checkpoint(root, resumed.updated_at, 'continue from legacy short archive name'));
  assert.match(updated.checkpoint_archive_file, /-[a-f0-9]{64}\.json$/u);
  const record = JSON.parse(readFileSync(join(tm, updated.checkpoint_archive_file), 'utf8'));
  assert.equal(record.previous_checkpoint_ref, legacyReference);
});

test('the first checkpoint lazily archives an existing embedded v3 ledger', () => {
  const { root, tm, created } = fixture('legacy-ledger');
  const statePath = join(tm, 'STATE.md');
  const readyPath = join(tm, 'READY');
  const legacyLines = Array.from(
    { length: 10 },
    (_, index) => `- \`2026-07-01T00:00:${String(index).padStart(2, '0')}.000Z\` | codex | legacy-${index}`,
  );
  const state = readFileSync(statePath, 'utf8').replace(
    /## Recent checkpoints \(bounded\)\n[\s\S]*$/u,
    `## Ledger (append-only)\n${legacyLines.join('\n')}\n`,
  );
  writeFileSync(statePath, state);
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  ready.state_sha256 = sha256(state);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);

  const updated = json(checkpoint(root, created.updated_at, 'compact the old ledger'));
  assert.match(updated.legacy_ledger_archive_file, /^archive\/checkpoints\/legacy-ledger-import-/);
  assert.doesNotMatch(readFileSync(statePath, 'utf8'), /legacy-0\b/);
  const imported = JSON.parse(readFileSync(join(tm, updated.legacy_ledger_archive_file), 'utf8'));
  assert.deepEqual(imported.entries, legacyLines);
});

test('archive leaf symlinks, hard links, and content collisions fail closed', () => {
  for (const kind of ['symlink', 'hardlink', 'collision']) {
    const { root, tm } = fixture(`unsafe-${kind}`);
    const reference = stateFields(tm).last_checkpoint_ref;
    assert.match(reference, /^archive\/checkpoints\//);
    const leaf = join(tm, reference);
    const outside = join(dirname(root), `${kind}.json`);
    const original = readFileSync(leaf, 'utf8');
    writeFileSync(outside, kind === 'collision' ? '{"tampered":true}\n' : original);
    unlinkSync(leaf);
    if (kind === 'symlink') symlinkSync(outside, leaf);
    else if (kind === 'hardlink') linkSync(outside, leaf);
    else writeFileSync(leaf, readFileSync(outside));

    const resumed = run(bin('resume'), ['--root', root, '--json']);
    assert.notEqual(resumed.status, 0, `${kind} archive leaf was accepted`);
    assert.match(`${resumed.stdout}\n${resumed.stderr}`, /archive|checkpoint/i);
  }
});

test('archive references reject traversal, unsupported record kinds, and symlinked ancestors', () => {
  for (const kind of ['../escaped', 'unsupported']) {
    const { root, tm } = fixture(`unsafe-record-${kind.replaceAll('/', '-')}`);
    const fields = stateFields(tm);
    const record = {
      version: 1,
      kind,
      updated_at: fields.updated_at,
      agent: 'codex',
      reason: 'attacker-controlled record kind',
      previous_checkpoint_ref: null,
      legacy_ledger_archive_ref: null,
    };
    const forged = archiveRecordReference(record);
    writeFileSync(join(tm, forged.reference), forged.raw);
    replaceLastCheckpointReference(tm, forged.reference);

    const resumed = run(bin('resume'), ['--root', root, '--json']);
    assert.notEqual(resumed.status, 0, `${kind} archive record was accepted`);
    assert.match(`${resumed.stdout}\n${resumed.stderr}`, /archive|checkpoint|record kind/i);
  }

  {
    const { root, tm } = fixture('unsafe-embedded-reference');
    const fields = stateFields(tm);
    const record = {
      version: 1,
      kind: 'checkpoint',
      updated_at: fields.updated_at,
      agent: 'codex',
      reason: 'attacker-controlled embedded reference',
      previous_checkpoint_ref: `archive/checkpoints/../${archiveEntries(tm)[0]}`,
      legacy_ledger_archive_ref: null,
    };
    const forged = archiveRecordReference(record);
    writeFileSync(join(tm, forged.reference), forged.raw);
    replaceLastCheckpointReference(tm, forged.reference);

    const resumed = run(bin('resume'), ['--root', root, '--json']);
    assert.notEqual(resumed.status, 0, 'embedded traversal reference was accepted');
    assert.match(`${resumed.stdout}\n${resumed.stderr}`, /archive|checkpoint|reference/i);
  }

  for (const ancestor of ['archive', 'checkpoints']) {
    const { root, tm } = fixture(`unsafe-${ancestor}-ancestor`);
    if (ancestor === 'archive') {
      renameSync(join(tm, 'archive'), join(tm, 'real-archive'));
      symlinkSync('real-archive', join(tm, 'archive'));
    } else {
      renameSync(
        join(tm, 'archive', 'checkpoints'),
        join(tm, 'archive', 'real-checkpoints'),
      );
      symlinkSync('real-checkpoints', join(tm, 'archive', 'checkpoints'));
    }

    const resumed = run(bin('resume'), ['--root', root, '--json']);
    assert.notEqual(resumed.status, 0, `${ancestor} archive symlink was accepted`);
    assert.match(`${resumed.stdout}\n${resumed.stderr}`, /archive|checkpoint|real directory/i);
  }
});

test('unreferenced crash leftovers are ignored by normal compact recovery', () => {
  const { root, tm } = fixture('orphan');
  writeFileSync(
    join(tm, 'archive', 'checkpoints', 'unreferenced-crash-leftover.json'),
    '{"kind":"checkpoint","reason":"not committed"}\n',
  );
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.resume_mode, 'compact');
  assert.doesNotMatch(JSON.stringify(resumed), /not committed/);
});

test('failed checkpoint and handoff publication remove only newly created archive records', () => {
  {
    const { root, tm, created } = fixture('checkpoint-rollback');
    const stateBefore = readFileSync(join(tm, 'STATE.md'), 'utf8');
    const readyBefore = readFileSync(join(tm, 'READY'), 'utf8');
    const archiveBefore = archiveEntries(tm);
    const failed = checkpoint(root, created.updated_at, 'must roll back archive', {
      env: { TASKMEM_FAILPOINT: 'checkpoint-before-ready' },
    });
    assert.equal(failed.status, 4);
    assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), stateBefore);
    assert.equal(readFileSync(join(tm, 'READY'), 'utf8'), readyBefore);
    assert.deepEqual(archiveEntries(tm), archiveBefore);
  }

  {
    const { root, tm, created } = fixture('handoff-rollback');
    const stateBefore = readFileSync(join(tm, 'STATE.md'), 'utf8');
    const readyBefore = readFileSync(join(tm, 'READY'), 'utf8');
    const archiveBefore = archiveEntries(tm);
    const failed = handoff(root, created.updated_at, {
      env: { TASKMEM_HANDOFF_FAILPOINT: 'after-checkpoint' },
    });
    assert.equal(failed.status, 4);
    assert.equal(readFileSync(join(tm, 'STATE.md'), 'utf8'), stateBefore);
    assert.equal(readFileSync(join(tm, 'READY'), 'utf8'), readyBefore);
    assert.deepEqual(archiveEntries(tm), archiveBefore);
    assert.equal(
      readdirSync(join(tm, 'modules')).some(name => name === 'M1-compact'),
      false,
    );
  }
});
