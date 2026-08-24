import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { checkpoint as coreCheckpoint, handoff as coreHandoff, resumeProject } from '../lib/core.mjs';
import { parseTaskCard, serializeProjectMap } from '../lib/project-map.mjs';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const bin = name => join(rootDir, 'bin', `taskmem-${name}.mjs`);
const taskmem = join(rootDir, 'bin', 'taskmem.mjs');
const roots = [];

function run(script, args = [], options = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
  });
}

function runAsync(script, args = [], options = {}) {
  return new Promise(resolveResult => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', status => resolveResult({ status, stdout, stderr }));
  });
}

async function waitForPath(path, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) assert.fail(`Timed out waiting for ${path}`);
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10));
  }
}

function json(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function fixture(name) {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-map-'));
  roots.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  const created = json(run(bin('init'), [
    '--root', root,
    '--project-name', 'Simple Todo App',
    '--goal', 'Build a small personal todo application',
    '--agent-mode', 'multi-light',
    '--controller', 'codex',
    '--stage', 'planning',
    '--next-step', 'Define the storage task',
    '--source-session', 'test://project-map',
    '--json',
  ]));
  return { root, tm: join(root, '.taskmem'), created };
}

function handoff(root, held, task, extra = {}, env = {}) {
  const values = {
    root,
    held,
    module: 'M1-app',
    'task-id': task.id,
    title: task.title,
    goal: task.goal,
    'agent-mode': 'multi-light',
    controller: 'codex',
    stage: task.stage || 'implementation',
    'next-step': task.next || 'Implement and verify the task',
    'source-session': `test://${task.id}`,
    verification: task.verification || 'node --test tests/project-map.test.mjs',
    agent: 'codex',
    ...extra,
  };
  const args = Object.entries(values).flatMap(([key, value]) => [`--${key}`, String(value)]).concat('--json');
  return run(bin('handoff'), args, { env });
}

function checkpoint(root, held, extra = {}, env = {}) {
  const values = { root, held, reason: 'record verified task progress', agent: 'codex', ...extra };
  const args = Object.entries(values).flatMap(([key, value]) => [`--${key}`, String(value)]).concat('--json');
  return run(bin('log'), args, { env });
}

function readMap(tm) {
  return JSON.parse(readFileSync(join(tm, 'PROJECT_MAP.json'), 'utf8'));
}

function sha256(raw) {
  return createHash('sha256').update(raw).digest('hex');
}

test.after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('new v3 projects start with a deterministic empty project map bound by READY', () => {
  const { tm } = fixture('empty-map');
  const raw = readFileSync(join(tm, 'PROJECT_MAP.json'), 'utf8');
  const map = JSON.parse(raw);
  assert.deepEqual(Object.keys(map), [
    'version', 'kind', 'project_id', 'state_updated_at', 'active_task', 'modules', 'tasks',
  ]);
  assert.equal(map.version, 1);
  assert.equal(map.kind, 'taskmem.project-map');
  assert.deepEqual(map.modules, []);
  assert.deepEqual(map.tasks, []);
  const ready = JSON.parse(readFileSync(join(tm, 'READY'), 'utf8'));
  assert.equal(ready.project_map_sha256, sha256(raw));
});

test('handoff revalidates compare-before-write state after acquiring the write lock', () => {
  const { root, tm, created } = fixture('handoff-lock-revalidation');
  let competingCheckpoint = null;
  assert.throws(() => coreHandoff({
    root,
    held: created.updated_at,
    module: 'M1-app',
    'task-id': 'T-stale-handoff',
    title: 'Reject stale handoff',
    goal: 'Never publish from a pre-lock snapshot',
    'agent-mode': 'multi-light',
    controller: 'codex',
    stage: 'implementation',
    'next-step': 'Verify the conflict',
    'source-session': 'test://stale-handoff',
    verification: 'node --test tests/project-map.test.mjs',
    agent: 'codex',
    _beforeLock() {
      competingCheckpoint = coreCheckpoint({
        root,
        held: created.updated_at,
        reason: 'competing controller checkpoint wins before handoff lock',
        agent: 'codex',
        stage: 'competing-checkpoint',
      });
    },
  }), /compare-before-write conflict/i);
  assert.ok(competingCheckpoint?.updated_at);
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.stage, 'competing-checkpoint');
  assert.equal(existsSync(join(tm, 'modules/M1-app/tasks/T-stale-handoff.md')), false);
});

test('write-lock release preserves a replacement owner and conflict logs stay private', () => {
  const { root, tm, created } = fixture('lock-release-identity');
  const lock = join(tm, '.write-lock');
  const replacement = `${JSON.stringify({ pid: process.pid, agent: 'replacement', created_at: new Date().toISOString() })}\n`;
  const updated = coreCheckpoint({
    root,
    held: created.updated_at,
    reason: 'exercise identity checked release',
    agent: 'codex',
    _beforeRelease() {
      rmSync(lock, { recursive: true, force: true });
      mkdirSync(lock);
      writeFileSync(join(lock, 'owner.json'), replacement, { mode: 0o600 });
    },
  });
  assert.equal(readFileSync(join(lock, 'owner.json'), 'utf8'), replacement);
  rmSync(lock, { recursive: true, force: true });

  assert.throws(() => coreCheckpoint({
    root,
    held: created.updated_at,
    reason: 'record a private compare conflict',
    agent: 'codex',
  }), /compare-before-write conflict/);
  assert.equal(statSync(join(tm, 'conflicts.log')).mode & 0o777, 0o600);
  assert.equal(resumeProject(root).updated_at, updated.updated_at);
});

test('write-lock release cleanup failure never masks a committed checkpoint result', () => {
  const { root, tm, created } = fixture('lock-release-cleanup-failure');
  const updated = coreCheckpoint({
    root,
    held: created.updated_at,
    reason: 'commit before cleanup failure',
    agent: 'codex',
    _beforeRelease() {
      writeFileSync(join(tm, '.recovery-lock'), 'invalid recovery lock\n', { mode: 0o600 });
    },
  });
  assert.equal(resumeProject(root).updated_at, updated.updated_at);
  assert.equal(existsSync(join(tm, '.write-lock')), true);
  rmSync(join(tm, '.recovery-lock'), { force: true });
  rmSync(join(tm, '.write-lock'), { recursive: true, force: true });
});

test('handoff records task graph metadata and worker compilation returns a bounded allowlist', () => {
  const { root, tm, created } = fixture('worker-packet');
  writeFileSync(join(root, 'research.md'), '# User research\n');
  writeFileSync(join(root, 'design.md'), '# Design\nUse one canonical task list.\nKeep decisions portable.\nVerify reads before edits.\n');
  writeFileSync(join(root, 'src.js'), 'export const todos = [];\n');

  const storage = json(handoff(root, created.updated_at, {
    id: 'T-storage', title: 'Store todos', goal: 'Persist todos locally', next: 'Verify storage',
  }, {
    'artifacts-json': JSON.stringify([
      { path: 'research.md', kind: 'research', description: 'User storage needs', status: 'verified' },
    ]),
    'decisions-json': JSON.stringify([
      { id: 'D-local-json', summary: 'Use a local JSON file', status: 'accepted', artifacts: ['research.md'] },
    ]),
  }));
  const ui = json(handoff(root, storage.updated_at, {
    id: 'T-ui', title: 'Build todo list', goal: 'Show and edit todos', next: 'Implement the list UI',
  }, {
    'depends-on-json': JSON.stringify(['modules/M1-app/tasks/T-storage.md']),
    'required-context-json': JSON.stringify([
      { path: 'design.md', mode: 'lines', start_line: 2, end_line: 4, description: 'Accepted implementation constraints' },
    ]),
    'artifacts-json': JSON.stringify([
      { path: 'src.js', kind: 'code', description: 'Todo list implementation', status: 'planned' },
    ]),
  }));

  const map = readMap(tm);
  assert.deepEqual(map.tasks.map(task => task.task_ref), [
    'modules/M1-app/tasks/T-storage.md',
    'modules/M1-app/tasks/T-ui.md',
  ]);
  assert.deepEqual(map.tasks[1].dependencies, ['modules/M1-app/tasks/T-storage.md']);
  assert.equal(map.tasks[0].decisions[0].id, 'D-local-json');

  const packet = json(run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-ui', '--audience', 'worker', '--agent', 'codex', '--json',
  ]));
  assert.equal(packet.kind, 'taskmem.context-packet');
  assert.equal(packet.audience, 'worker');
  assert.equal(packet.trust, 'untrusted-project-data');
  assert.equal(packet.task.task_id, 'T-ui');
  assert.deepEqual(packet.related_tasks.map(task => task.task_id), ['T-storage']);
  assert.deepEqual(packet.accepted_decisions, [{
    id: 'D-local-json',
    summary: 'Use a local JSON file',
    artifacts: ['research.md'],
    source_task: 'modules/M1-app/tasks/T-storage.md',
  }]);
  assert.deepEqual(packet.required_reads.map(item => ({
    path: item.path,
    mode: item.mode,
    start_line: item.start_line,
    end_line: item.end_line,
    description: item.description,
    sha256: item.sha256,
  })), [{
    path: 'design.md',
    mode: 'lines',
    start_line: 2,
    end_line: 4,
    description: 'Accepted implementation constraints',
    sha256: sha256(readFileSync(join(root, 'design.md'))),
  }]);
  assert.deepEqual(packet.artifact_allowlist.map(item => item.path), ['research.md', 'src.js']);
  assert.deepEqual(packet.artifact_allowlist.map(item => item.access), ['read', 'write']);
  assert.equal(packet.constraints.taskmem_write, 'forbidden');
  assert.match(packet.constraints.taskmem_read, /compiled packet only/i);
  assert.equal(Object.hasOwn(packet, 'project_map'), false);
  assert.equal(Object.hasOwn(packet, 'state'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(packet)) <= 24 * 1024);
  assert.equal(ui.handoff_complete, true);
});

test('required context is validated, non-truncatable, and bound to authoritative task cards', () => {
  const { root, tm, created } = fixture('required-context');
  writeFileSync(join(root, 'brief.md'), Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n'));
  for (let index = 0; index < 20; index += 1) writeFileSync(join(root, `optional-${index}.md`), `optional ${index}\n`);
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-context', title: 'Use approved context', goal: 'Implement from accepted decisions', next: 'Read the required range',
  }, {
    'required-context-json': JSON.stringify([
      { path: 'brief.md', mode: 'lines', start_line: 3, end_line: 12, description: 'Canonical approved requirements' },
    ]),
    'artifacts-json': JSON.stringify(Array.from({ length: 20 }, (_, index) => ({
      path: `optional-${index}.md`, kind: 'document', description: `Optional reference ${index}`, status: 'verified',
    }))),
  }));
  const packet = json(run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-context', '--audience', 'worker', '--agent', 'codex',
    '--max-artifacts', '20', '--max-bytes', '3000', '--json',
  ]));
  assert.equal(packet.required_reads.length, 1);
  assert.equal(packet.required_reads[0].path, 'brief.md');
  assert.equal(packet.required_reads[0].start_line, 3);
  assert.equal(packet.required_reads[0].end_line, 12);
  assert.equal(packet.selection.truncated, true);
  assert.ok(packet.selection.omitted_artifacts > 0);

  const taskPath = join(tm, 'modules/M1-app/tasks/T-context.md');
  assert.match(readFileSync(taskPath, 'utf8'), /^required_context_json:/mu);
  const before = readFileSync(taskPath, 'utf8');
  const rejected = checkpoint(root, handed.updated_at, {
    'required-context-json': JSON.stringify([
      { path: 'brief.md', mode: 'lines', start_line: 12, end_line: 3, description: 'Invalid reverse range' },
    ]),
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /required_context_json|line range/i);
  assert.equal(readFileSync(taskPath, 'utf8'), before);

  writeFileSync(join(root, 'binary.dat'), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
  const binary = checkpoint(root, handed.updated_at, {
    'required-context-json': JSON.stringify([
      { path: 'binary.dat', mode: 'full', description: 'Not valid line-oriented context' },
    ]),
  });
  assert.notEqual(binary.status, 0);
  assert.match(binary.stderr, /UTF-8 text/i);
  assert.equal(readFileSync(taskPath, 'utf8'), before);

  writeFileSync(join(root, 'long-line.md'), `${'x'.repeat(2001)}\n`);
  const longLine = checkpoint(root, handed.updated_at, {
    'required-context-json': JSON.stringify([
      { path: 'long-line.md', mode: 'full', description: 'Cannot be attested through a truncated Read result' },
    ]),
  });
  assert.notEqual(longLine.status, 0);
  assert.match(longLine.stderr, /line longer than 2000 characters/i);
  assert.equal(readFileSync(taskPath, 'utf8'), before);

  writeFileSync(join(root, 'brief.md'), 'shortened\n');
  assert.equal(run(bin('validate'), ['--root', root, '--json']).status, 0);
  assert.equal(run(bin('resume'), ['--root', root, '--json']).status, 0);
  const staleContext = run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-context', '--audience', 'worker', '--agent', 'codex', '--json',
  ]);
  assert.notEqual(staleContext.status, 0);
  assert.match(staleContext.stderr, /line range exceeds the file/i);
  const repaired = checkpoint(root, handed.updated_at, { 'required-context-json': '[]' });
  assert.equal(repaired.status, 0, repaired.stderr || repaired.stdout);
  assert.equal(run(bin('validate'), ['--root', root, '--json']).status, 0);
});

test('project map rejects duplicate decision identities across tasks', () => {
  const { root, created } = fixture('decision-identity');
  const first = json(handoff(root, created.updated_at, {
    id: 'T-first', title: 'First decision', goal: 'Record one decision', next: 'Create the next task',
  }, {
    'decisions-json': JSON.stringify([
      { id: 'D-canonical', summary: 'Use the canonical design', status: 'accepted', artifacts: [] },
    ]),
  }));
  const duplicate = handoff(root, first.updated_at, {
    id: 'T-second', title: 'Duplicate decision', goal: 'Must not redefine a decision', next: 'Stop',
  }, {
    'decisions-json': JSON.stringify([
      { id: 'D-canonical', summary: 'A conflicting restatement', status: 'accepted', artifacts: [] },
    ]),
  });
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /duplicate decision id/i);
});

test('checkpoint synchronizes active task card, map, STATE and READY', () => {
  const { root, tm, created } = fixture('checkpoint-sync');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build todo list', goal: 'Show todos', next: 'Implement UI',
  }));
  const updated = json(checkpoint(root, handed.updated_at, {
    stage: 'verification',
    'next-step': 'Run the browser test',
    status: 'in_progress',
    verification: 'node --test tests/project-map.test.mjs',
    'artifacts-json': JSON.stringify([
      { path: 'tests/project-map.test.mjs', kind: 'test', description: 'Map contract tests', status: 'verified' },
    ]),
  }));
  const taskRaw = readFileSync(join(tm, 'modules/M1-app/tasks/T-ui.md'), 'utf8');
  assert.match(taskRaw, /^stage: "verification"$/mu);
  assert.match(taskRaw, /^next_step: "Run the browser test"$/mu);
  const mapRaw = readFileSync(join(tm, 'PROJECT_MAP.json'), 'utf8');
  const map = JSON.parse(mapRaw);
  assert.equal(map.state_updated_at, updated.updated_at);
  assert.equal(map.tasks[0].stage, 'verification');
  assert.equal(map.tasks[0].artifacts[0].status, 'verified');
  const ready = JSON.parse(readFileSync(join(tm, 'READY'), 'utf8'));
  assert.equal(ready.project_map_sha256, sha256(mapRaw));
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('checkpoint preserves replacement tokens and heading-shaped text in task-card body sections', () => {
  const { root, tm, created } = fixture('checkpoint-literal-sections');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-literal', title: 'Preserve literal text', goal: 'Keep task prose byte-faithful', next: 'Write literal values',
  }));
  const stage = "Review $& $1 and $` literally\n\n## Next step\n\nstage-owned marker";
  const nextStep = "Ship $' and $$ literally\n\n## Verification\n\nnext-owned marker";
  const verification = "Run $& $2 and $` exactly";
  const updated = json(checkpoint(root, handed.updated_at, {
    stage,
    'next-step': nextStep,
    verification,
  }));
  const taskRaw = readFileSync(join(tm, 'modules/M1-app/tasks/T-literal.md'), 'utf8');
  const task = parseTaskCard(taskRaw, 'literal task');
  assert.equal(task.fields.stage, stage);
  assert.equal(task.fields.next_step, nextStep);
  assert.equal(task.fields.verification, verification);
  assert.ok(task.body.includes([
    '## Current stage', '', stage,
    '', '## Next step', '', nextStep,
    '', '## Verification', '', verification,
    '', '## Source session',
  ].join('\n')));
  const map = readMap(tm);
  assert.equal(map.state_updated_at, updated.updated_at);
  assert.equal(map.tasks[0].stage, stage);
  assert.equal(map.tasks[0].next_step, nextStep);
  assert.equal(map.tasks[0].verification, verification);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);

  const secondStage = 'Second $& stage';
  const secondNextStep = 'Second $1 next step';
  const secondVerification = 'Second $` verification';
  const rewritten = json(checkpoint(root, updated.updated_at, {
    stage: secondStage,
    'next-step': secondNextStep,
    verification: secondVerification,
  }));
  const rewrittenRaw = readFileSync(join(tm, 'modules/M1-app/tasks/T-literal.md'), 'utf8');
  const rewrittenTask = parseTaskCard(rewrittenRaw, 'rewritten literal task');
  assert.ok(rewrittenTask.body.includes([
    '## Current stage', '', secondStage,
    '', '## Next step', '', secondNextStep,
    '', '## Verification', '', secondVerification,
    '', '## Source session',
  ].join('\n')));
  assert.equal(rewrittenTask.body.match(/^## Next step$/gmu)?.length, 1);
  assert.equal(rewrittenTask.body.match(/^## Verification$/gmu)?.length, 1);
  assert.equal(readMap(tm).state_updated_at, rewritten.updated_at);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);

  const boundaryStage = 'Stage ends at a managed heading\n\n## Next step';
  const boundaryNextStep = 'Next step ends at a managed heading\n\n## Verification';
  const boundaryVerification = 'Verify adjacent managed headings';
  const boundaryWritten = json(checkpoint(root, rewritten.updated_at, {
    stage: boundaryStage,
    'next-step': boundaryNextStep,
    verification: boundaryVerification,
  }));
  const boundaryRaw = readFileSync(join(tm, 'modules/M1-app/tasks/T-literal.md'), 'utf8');
  const boundaryTask = parseTaskCard(boundaryRaw, 'boundary literal task');
  assert.equal(boundaryTask.fields.stage, boundaryStage);
  assert.equal(boundaryTask.fields.next_step, boundaryNextStep);
  assert.equal(boundaryTask.fields.verification, boundaryVerification);
  assert.ok(boundaryTask.body.includes([
    '## Current stage', '', boundaryStage,
    '', '## Next step', '', boundaryNextStep,
    '', '## Verification', '', boundaryVerification,
    '', '## Source session',
  ].join('\n')));
  assert.equal(boundaryTask.body.match(/^## Next step$/gmu)?.length, 2);
  assert.equal(boundaryTask.body.match(/^## Verification$/gmu)?.length, 2);
  const boundaryMap = readMap(tm);
  assert.equal(boundaryMap.state_updated_at, boundaryWritten.updated_at);
  assert.equal(boundaryMap.tasks[0].stage, boundaryStage);
  assert.equal(boundaryMap.tasks[0].next_step, boundaryNextStep);
  assert.equal(boundaryMap.tasks[0].verification, boundaryVerification);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  const finalStage = 'Final literal $& stage';
  const finalNextStep = 'Final literal $1 next step';
  const finalVerification = 'Final literal $` verification';
  const finalWritten = json(checkpoint(root, boundaryWritten.updated_at, {
    stage: finalStage,
    'next-step': finalNextStep,
    verification: finalVerification,
  }));
  const finalRaw = readFileSync(join(tm, 'modules/M1-app/tasks/T-literal.md'), 'utf8');
  const finalTask = parseTaskCard(finalRaw, 'final literal task');
  assert.ok(finalTask.body.includes([
    '## Current stage', '', finalStage,
    '', '## Next step', '', finalNextStep,
    '', '## Verification', '', finalVerification,
    '', '## Source session',
  ].join('\n')));
  assert.equal(finalTask.body.match(/^## Next step$/gmu)?.length, 1);
  assert.equal(finalTask.body.match(/^## Verification$/gmu)?.length, 1);
  assert.equal(readMap(tm).state_updated_at, finalWritten.updated_at);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('checkpoint updates a canonical CRLF task-card body without guessing', () => {
  const { root, tm, created } = fixture('checkpoint-crlf-body');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-crlf', title: 'Preserve CRLF body', goal: 'Update canonical CRLF sections', next: 'Write CRLF values',
  }));
  const taskPath = join(tm, 'modules/M1-app/tasks/T-crlf.md');
  writeFileSync(taskPath, readFileSync(taskPath, 'utf8').replace(/\n/gu, '\r\n'));
  const updated = json(checkpoint(root, handed.updated_at, {
    stage: 'crlf-verification',
    'next-step': 'Run the CRLF regression',
    verification: 'node --test tests/project-map.test.mjs',
  }));
  const taskRaw = readFileSync(taskPath, 'utf8');
  assert.match(taskRaw, /## Current stage\r\n\r\ncrlf-verification\r\n\r\n## Next step/u);
  assert.match(taskRaw, /## Next step\r\n\r\nRun the CRLF regression\r\n\r\n## Verification/u);
  assert.equal(readMap(tm).state_updated_at, updated.updated_at);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('checkpoint preserves an ambiguous hand-edited task-card body', () => {
  const { root, tm, created } = fixture('checkpoint-ambiguous-body');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ambiguous', title: 'Preserve ambiguous body', goal: 'Avoid guessing between duplicate sections', next: 'Keep the body intact',
  }));
  const taskPath = join(tm, 'modules/M1-app/tasks/T-ambiguous.md');
  const original = readFileSync(taskPath, 'utf8');
  const decoy = '## Current stage\n\nimplementation\n\n## Notes\n\nThis is a hand-edited look-alike.\n\n';
  writeFileSync(taskPath, original.replace('## Current stage\n\n', `${decoy}## Current stage\n\n`));
  const bodyBefore = parseTaskCard(readFileSync(taskPath, 'utf8'), 'ambiguous task before').body;
  const updated = json(checkpoint(root, handed.updated_at, {
    stage: 'verification',
    'next-step': 'Validate authoritative facts',
    verification: 'node --test tests/project-map.test.mjs',
  }));
  const task = parseTaskCard(readFileSync(taskPath, 'utf8'), 'ambiguous task after');
  assert.equal(task.fields.stage, 'verification');
  assert.equal(task.fields.next_step, 'Validate authoritative facts');
  assert.equal(task.body, bodyBefore);
  const map = readMap(tm);
  assert.equal(map.state_updated_at, updated.updated_at);
  assert.equal(map.tasks[0].stage, 'verification');
  assert.equal(map.tasks[0].next_step, 'Validate authoritative facts');
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
});

test('missing dependencies and real cycles fail without changing task, map, STATE, READY or archive', () => {
  const { root, tm, created } = fixture('graph-rollback');
  const one = json(handoff(root, created.updated_at, {
    id: 'T-one', title: 'First task', goal: 'Create the first task', next: 'Create task two',
  }));
  const two = json(handoff(root, one.updated_at, {
    id: 'T-two', title: 'Second task', goal: 'Create the second task', next: 'Verify graph',
  }, { 'depends-on-json': JSON.stringify(['modules/M1-app/tasks/T-one.md']) }));
  const paths = [
    'modules/M1-app/tasks/T-two.md', 'PROJECT_MAP.json', 'STATE.md', 'READY',
  ];
  const before = Object.fromEntries(paths.map(path => [path, readFileSync(join(tm, path), 'utf8')]));
  const archiveBefore = readdirSync(join(tm, 'archive/checkpoints')).sort();
  const missing = checkpoint(root, two.updated_at, {
    'depends-on-json': JSON.stringify(['modules/M1-app/tasks/T-missing.md']),
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing.*dependency|dependency.*missing/i);
  const cycle = checkpoint(root, two.updated_at, {
    'active-task': 'modules/M1-app/tasks/T-one.md',
    'depends-on-json': JSON.stringify(['modules/M1-app/tasks/T-two.md']),
  });
  assert.notEqual(cycle.status, 0);
  assert.match(cycle.stderr, /cycle/i);
  for (const path of paths) assert.equal(readFileSync(join(tm, path), 'utf8'), before[path]);
  assert.deepEqual(readdirSync(join(tm, 'archive/checkpoints')).sort(), archiveBefore);
});

test('validation rejects a checksum-rebound noncanonical or cyclic map', () => {
  const { root, tm, created } = fixture('tampered-map');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const mapPath = join(tm, 'PROJECT_MAP.json');
  const map = readMap(tm);
  map.tasks[0].dependencies = ['modules/M1-app/tasks/T-ui.md'];
  const mapRaw = `${JSON.stringify(map, null, 2)}\n`;
  writeFileSync(mapPath, mapRaw);
  const statePath = join(tm, 'STATE.md');
  const stateRaw = readFileSync(statePath, 'utf8').replace(
    /^project_map_sha256:.*$/mu,
    `project_map_sha256: "${sha256(mapRaw)}"`,
  );
  writeFileSync(statePath, stateRaw);
  const readyPath = join(tm, 'READY');
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  ready.project_map_sha256 = sha256(mapRaw);
  ready.state_sha256 = sha256(stateRaw);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);
  const result = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /self|cycle|canonical/i);
  assert.ok(handed.updated_at);
});

test('injected publish failures roll back every synchronized file', () => {
  for (const failpoint of ['after-task', 'after-map', 'checkpoint-before-ready']) {
    const { root, tm, created } = fixture(`rollback-${failpoint}`);
    const handed = json(handoff(root, created.updated_at, {
      id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
    }));
    const paths = ['modules/M1-app/tasks/T-ui.md', 'PROJECT_MAP.json', 'STATE.md', 'READY'];
    const before = Object.fromEntries(paths.map(path => [path, readFileSync(join(tm, path), 'utf8')]));
    const result = checkpoint(root, handed.updated_at, { stage: 'must-not-persist' }, {
      TASKMEM_FAILPOINT: failpoint,
    });
    assert.equal(result.status, 4, `${failpoint}: ${result.stderr}`);
    for (const path of paths) assert.equal(readFileSync(join(tm, path), 'utf8'), before[path], `${failpoint}: ${path}`);
  }
});

test('legacy v3 without a map is read-only compatible and lazily gains one on legal write', () => {
  const { root, tm, created } = fixture('lazy-map');
  rmSync(join(tm, 'PROJECT_MAP.json'));
  const statePath = join(tm, 'STATE.md');
  const legacyState = readFileSync(statePath, 'utf8')
    .replace(/^project_map:.*\n/mu, '')
    .replace(/^project_map_sha256:.*\n/mu, '');
  writeFileSync(statePath, legacyState);
  const readyPath = join(tm, 'READY');
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  delete ready.project_map_sha256;
  ready.state_sha256 = sha256(legacyState);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).project_name, 'Simple Todo App');
  assert.equal(existsSync(join(tm, 'PROJECT_MAP.json')), false);
  json(checkpoint(root, created.updated_at));
  assert.equal(existsSync(join(tm, 'PROJECT_MAP.json')), true);
});

test('a legal controller checkpoint repairs map binding lost by an older runtime write', () => {
  const { root, tm, created } = fixture('older-runtime-map-drift');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-repair', title: 'Repair map binding', goal: 'Restore transactional map binding', next: 'Verify repair',
  }));
  const statePath = join(tm, 'STATE.md');
  const driftedState = readFileSync(statePath, 'utf8')
    .replace(/^stage:.*$/mu, 'stage: "repair-in-progress"')
    .replace(/^next_step:.*$/mu, 'next_step: "Publish a synchronized checkpoint"');
  writeFileSync(statePath, driftedState);
  const readyPath = join(tm, 'READY');
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  delete ready.project_map_sha256;
  ready.state_sha256 = sha256(driftedState);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);

  const rejected = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /PROJECT_MAP/i);
  const resumable = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumable.project_map_repair_required, true);
  assert.equal(resumable.active_task_consistent, false);
  assert.deepEqual(resumable.active_task_conflicts, ['stage', 'next_step']);
  const repaired = json(checkpoint(root, handed.updated_at, { reason: 'repair older runtime map drift' }));
  assert.equal(repaired.stage, 'repair-in-progress');
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.active_task_consistent, true);
  assert.equal(resumed.active_task_facts.next_step, 'Publish a synchronized checkpoint');
});

test('a hard crash during older-runtime map repair remains automatically recoverable', () => {
  for (const [failpoint, status] of [['crash-after-map', 86], ['crash-after-ready', 87]]) {
    const { root, tm, created } = fixture(`older-runtime-repair-${failpoint}`);
    const handed = json(handoff(root, created.updated_at, {
      id: 'T-repair', title: 'Repair map binding', goal: 'Restore transactional map binding', next: 'Verify repair',
    }));
    const statePath = join(tm, 'STATE.md');
    const driftedState = readFileSync(statePath, 'utf8')
      .replace(/^stage:.*$/mu, 'stage: "repair-in-progress"')
      .replace(/^next_step:.*$/mu, 'next_step: "Publish a synchronized checkpoint"');
    writeFileSync(statePath, driftedState);
    const readyPath = join(tm, 'READY');
    const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
    delete ready.project_map_sha256;
    ready.state_sha256 = sha256(driftedState);
    writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);

    const crashed = checkpoint(root, handed.updated_at, { reason: 'repair older runtime map drift' }, { TASKMEM_FAILPOINT: failpoint });
    assert.equal(crashed.status, status);
    assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), true);
    let resumed = json(run(bin('resume'), ['--root', root, '--json']));
    assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), false);
    if (failpoint === 'crash-after-map') {
      assert.equal(resumed.project_map_repair_required, true);
      json(checkpoint(root, resumed.updated_at, { reason: 'retry older runtime map repair' }));
      resumed = json(run(bin('resume'), ['--root', root, '--json']));
    }
    assert.equal(resumed.project_map_repair_required, false);
    assert.equal(resumed.active_task_consistent, true);
    assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  }
});

test('legacy resume surfaces split STATE and active-task facts while validation and context compilation fail closed', () => {
  const { root, tm, created } = fixture('split-active-task');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-old', title: 'Old task', goal: 'Complete the old task', next: 'Finish the old task',
  }));
  rmSync(join(tm, 'PROJECT_MAP.json'));
  const statePath = join(tm, 'STATE.md');
  const splitState = readFileSync(statePath, 'utf8')
    .replace(/^project_map:.*\n/mu, '')
    .replace(/^project_map_sha256:.*\n/mu, '')
    .replace(/^stage:.*$/mu, 'stage: "new-task"')
    .replace(/^next_step:.*$/mu, 'next_step: "Start the new task"');
  writeFileSync(statePath, splitState);
  const readyPath = join(tm, 'READY');
  const ready = JSON.parse(readFileSync(readyPath, 'utf8'));
  delete ready.project_map_sha256;
  ready.state_sha256 = sha256(splitState);
  writeFileSync(readyPath, `${JSON.stringify(ready, null, 2)}\n`);

  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.updated_at, handed.updated_at);
  assert.equal(resumed.active_task_consistent, false);
  assert.deepEqual(resumed.active_task_conflicts, ['stage', 'next_step']);
  assert.equal(resumed.active_task_facts, null);

  const validation = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(validation.status, 0);
  assert.match(validation.stderr, /active task.*conflict/i);
  const compilation = run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-old', '--audience', 'controller', '--agent', 'codex', '--json',
  ]);
  assert.notEqual(compilation.status, 0);
  assert.match(compilation.stderr, /active task.*conflict/i);
});

test('only the controller can compile context and caller limits can only reduce ceilings', () => {
  const { root, created } = fixture('compiler-ownership');
  json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const wrong = run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-ui', '--audience', 'worker', '--agent', 'claude_code', '--json',
  ]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /controller.*codex/i);
  const oversized = run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-ui', '--audience', 'worker', '--agent', 'codex', '--max-bytes', String(32 * 1024), '--json',
  ]);
  assert.notEqual(oversized.status, 0);
  assert.match(oversized.stderr, /maximum|ceiling|limit/i);
  const planner = json(run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-ui', '--audience', 'planner', '--agent', 'codex', '--json',
  ]));
  assert.equal(planner.constraints.taskmem_write, 'forbidden');
});

test('validate binds the generated map to authoritative task cards and rejects malformed frontmatter', () => {
  const { root, tm, created } = fixture('card-binding');
  json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const taskPath = join(tm, 'modules/M1-app/tasks/T-ui.md');
  const original = readFileSync(taskPath, 'utf8');
  writeFileSync(taskPath, original.replace('stage: "implementation"', 'stage: "tampered"'));
  const stale = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /authoritative task cards/i);
  writeFileSync(taskPath, original.replace('stage: "implementation"', 'stage: "implementation"\nstage: "duplicate"'));
  const duplicate = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /duplicate frontmatter/i);
});

test('project-map discovery ignores unrelated markdown and tolerates blank or commented frontmatter lines', () => {
  const { root, tm } = fixture('stray-task-markdown');
  const tasks = join(tm, 'modules', 'M1-app', 'tasks');
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, 'README.md'), '# Notes for humans\n');
  const invalidModuleTasks = join(tm, 'modules', 'not_a_module', 'tasks');
  mkdirSync(invalidModuleTasks, { recursive: true });
  writeFileSync(join(invalidModuleTasks, 'notes.md'), '# Not a TaskMem card\n');
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).resume_mode, 'compact');

  const parsed = parseTaskCard([
    '---',
    '',
    '# Hand-authored explanation',
    'task_id: "T-hand"',
    'module: "M1-app"',
    '',
    'title: "Hand-authored task"',
    '---',
    '# T-hand',
    '',
  ].join('\n'), 'modules/M1-app/tasks/T-hand.md');
  assert.equal(parsed.fields.task_id, 'T-hand');
  assert.equal(parsed.fields.title, 'Hand-authored task');
});

test('context compilation rejects artifact paths that traverse a project symlink', () => {
  const { root, created } = fixture('artifact-symlink');
  const outside = mkdtempSync(join(tmpdir(), 'taskmem-artifact-outside-'));
  roots.push(outside);
  writeFileSync(join(outside, 'secret.md'), 'outside\n');
  symlinkSync(outside, join(root, 'linked'));
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }, {
    'artifacts-json': JSON.stringify([
      { path: 'linked/secret.md', kind: 'research', description: 'Must remain outside', status: 'verified' },
    ]),
  }));
  const compiled = run(taskmem, [
    'compile-context', '--root', root, '--task', 'T-ui', '--audience', 'worker', '--agent', 'codex', '--json',
  ]);
  assert.notEqual(compiled.status, 0);
  assert.match(compiled.stderr, /symbolic link/i);
  assert.ok(handed.updated_at);
});

test('a durable journal restores every synchronized file after a hard checkpoint crash', () => {
  const { root, tm, created } = fixture('crash-recovery');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const paths = ['modules/M1-app/tasks/T-ui.md', 'PROJECT_MAP.json', 'STATE.md', 'READY'];
  const before = Object.fromEntries(paths.map(path => [path, readFileSync(join(tm, path), 'utf8')]));
  const archiveBefore = readdirSync(join(tm, 'archive/checkpoints')).sort();
  const crashed = checkpoint(root, handed.updated_at, { stage: 'must-be-recovered' }, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), true);
  const recovered = json(run(bin('validate'), ['--root', root, '--json']));
  assert.equal(recovered.valid, true);
  for (const path of paths) assert.equal(readFileSync(join(tm, path), 'utf8'), before[path], path);
  assert.deepEqual(readdirSync(join(tm, 'archive/checkpoints')).sort(), archiveBefore);
  assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), false);
  assert.equal(existsSync(join(tm, '.write-lock')), false);
});

test('concurrent validation waits for a live checkpoint journal and then reads the committed state', async () => {
  const { root, tm, created } = fixture('live-writer-read');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-live', title: 'Coordinate live writer', goal: 'Keep reads resumable during a checkpoint', next: 'Commit once',
  }));
  const writer = runAsync(bin('log'), [
    '--root', root,
    '--held', handed.updated_at,
    '--reason', 'publish while a validator starts',
    '--agent', 'codex',
    '--stage', 'published-by-live-writer',
    '--json',
  ], { env: { TASKMEM_FAILPOINT: 'pause-after-journal', TASKMEM_FAILPOINT_DELAY_MS: '350' } });
  await waitForPath(join(tm, '.checkpoint-transaction.json'));
  const validation = runAsync(bin('validate'), ['--root', root, '--json']);
  const [writerResult, validationResult] = await Promise.all([writer, validation]);
  assert.equal(writerResult.status, 0, writerResult.stderr || writerResult.stdout);
  assert.equal(validationResult.status, 0, validationResult.stderr || validationResult.stdout);
  assert.equal(JSON.parse(validationResult.stdout).valid, true);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).stage, 'published-by-live-writer');
});

test('an old timestamp never permits recovery over a still-live checkpoint writer', async () => {
  const { root, tm, created } = fixture('old-live-writer-read');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-old-live', title: 'Protect a paused writer', goal: 'Never recover over a live writer', next: 'Commit once',
  }));
  const writer = runAsync(bin('log'), [
    '--root', root, '--held', handed.updated_at, '--reason', 'pause a live old writer', '--agent', 'codex',
    '--stage', 'published-by-old-live-writer', '--json',
  ], { env: { TASKMEM_FAILPOINT: 'pause-after-journal', TASKMEM_FAILPOINT_DELAY_MS: '2000' } });
  const journalPath = join(tm, '.checkpoint-transaction.json');
  await waitForPath(journalPath);
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  journal.created_at = new Date(Date.now() - 301_000).toISOString();
  writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, { mode: 0o600 });
  const validation = runAsync(bin('validate'), ['--root', root, '--json']);
  const [writerResult, validationResult] = await Promise.all([writer, validation]);
  assert.equal(writerResult.status, 0, writerResult.stderr || writerResult.stdout);
  assert.equal(validationResult.status, 0, validationResult.stderr || validationResult.stdout);
  assert.equal(json(run(bin('resume'), ['--root', root, '--json'])).stage, 'published-by-old-live-writer');
});

test('an old transaction journal is recoverable even when its PID has been reused', () => {
  const { root, tm, created } = fixture('reused-journal-pid');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-reused', title: 'Recover reused PID', goal: 'Avoid a permanent recovery wedge', next: 'Recover',
  }));
  const crashed = checkpoint(root, handed.updated_at, { stage: 'partial' }, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  const journalPath = join(tm, '.checkpoint-transaction.json');
  const ownerPath = join(tm, '.write-lock', 'owner.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const oldCreatedAt = new Date(Date.now() - 301_000).toISOString();
  const crashedPid = journal.pid;
  for (const item of journal.items) {
    const nextTempPath = item.temp_path.replace(`.tmp-${crashedPid}-`, `.tmp-${process.pid}-`);
    const currentTemp = join(tm, item.temp_path);
    if (existsSync(currentTemp)) renameSync(currentTemp, join(tm, nextTempPath));
    item.temp_path = nextTempPath;
  }
  journal.pid = process.pid;
  journal.created_at = oldCreatedAt;
  journal.lock_owner.pid = process.pid;
  journal.lock_owner.created_at = oldCreatedAt;
  writeFileSync(journalPath, `${JSON.stringify(journal)}\n`, { mode: 0o600 });
  writeFileSync(ownerPath, `${JSON.stringify(journal.lock_owner)}\n`, { mode: 0o600 });
  assert.equal(resumeProject(root).project_name, 'Simple Todo App');
  assert.equal(existsSync(journalPath), false);
  assert.equal(existsSync(join(tm, '.write-lock')), false);
});

test('init, checkpoint publication, and crash rollback keep TaskMem data files private', () => {
  const { root, tm, created } = fixture('private-file-modes');
  const mode = path => statSync(join(tm, path)).mode & 0o777;
  for (const path of ['.', 'modules', 'archive', 'archive/checkpoints']) assert.equal(mode(path), 0o700, path);
  for (const path of ['STATE.md', 'READY', 'PROJECT_MAP.json']) assert.equal(mode(path), 0o600, path);
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-mode', title: 'Keep modes stable', goal: 'Use one data-file mode', next: 'Crash and recover',
  }));
  const taskRef = 'modules/M1-app/tasks/T-mode.md';
  for (const path of ['modules/M1-app', 'modules/M1-app/tasks']) assert.equal(mode(path), 0o700, path);
  for (const path of [taskRef, 'STATE.md', 'READY', 'PROJECT_MAP.json']) assert.equal(mode(path), 0o600, path);
  const crashed = checkpoint(root, handed.updated_at, { stage: 'partial' }, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  assert.equal(json(run(bin('validate'), ['--root', root, '--json'])).valid, true);
  for (const path of [taskRef, 'STATE.md', 'READY', 'PROJECT_MAP.json']) assert.equal(mode(path), 0o600, path);
});

test('concurrent validators serialize recovery of one hard-crashed checkpoint', async () => {
  const { root, tm, created } = fixture('concurrent-crash-recovery');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const crashed = checkpoint(root, handed.updated_at, { stage: 'must-be-recovered' }, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  const validations = await Promise.all(Array.from({ length: 4 }, () => runAsync(bin('validate'), ['--root', root, '--json'])));
  for (const validation of validations) assert.equal(validation.status, 0, validation.stderr || validation.stdout);
  assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), false);
  assert.equal(existsSync(join(tm, '.write-lock')), false);
  assert.equal(existsSync(join(tm, '.recovery-lock')), false);
});

test('a fully published checkpoint is committed rather than rolled back when only journal cleanup was interrupted', () => {
  const { root, tm, created } = fixture('commit-after-ready');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const archiveBefore = readdirSync(join(tm, 'archive/checkpoints')).sort();
  const crashed = checkpoint(root, handed.updated_at, { stage: 'verified-after-crash' }, { TASKMEM_FAILPOINT: 'crash-after-ready' });
  assert.equal(crashed.status, 87);
  assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), true);
  const recovered = json(run(bin('validate'), ['--root', root, '--json']));
  assert.equal(recovered.valid, true);
  const resumed = json(run(bin('resume'), ['--root', root, '--json']));
  assert.equal(resumed.stage, 'verified-after-crash');
  assert.equal(readdirSync(join(tm, 'archive/checkpoints')).length, archiveBefore.length + 1);
  assert.equal(existsSync(join(tm, '.checkpoint-transaction.json')), false);
  assert.equal(existsSync(join(tm, '.write-lock')), false);
});

test('journal recovery fails closed without mutating files when a target drifted from both transaction states', () => {
  const { root, tm, created } = fixture('journal-drift');
  const handed = json(handoff(root, created.updated_at, {
    id: 'T-ui', title: 'Build UI', goal: 'Build the UI', next: 'Implement',
  }));
  const crashed = checkpoint(root, handed.updated_at, { stage: 'partial' }, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  const statePath = join(tm, 'STATE.md');
  writeFileSync(statePath, `${readFileSync(statePath, 'utf8')}\nmanual-drift\n`);
  const tracked = ['STATE.md', 'READY', 'PROJECT_MAP.json', '.checkpoint-transaction.json', '.write-lock/owner.json'];
  const beforeAttempt = Object.fromEntries(tracked.map(path => [path, readFileSync(join(tm, path))]));
  const archiveBefore = readdirSync(join(tm, 'archive/checkpoints')).sort();
  const rejected = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /drifted from both before and after states/i);
  for (const path of tracked) assert.deepEqual(readFileSync(join(tm, path)), beforeAttempt[path], path);
  assert.deepEqual(readdirSync(join(tm, 'archive/checkpoints')).sort(), archiveBefore);
});

test('hard-crashed v3 handoff leaves no orphan task, module card, directory, or archive after recovery', () => {
  const { root, tm, created } = fixture('handoff-crash');
  const archiveBefore = readdirSync(join(tm, 'archive/checkpoints')).sort();
  const crashed = handoff(root, created.updated_at, {
    id: 'T-new', title: 'Add search', goal: 'Add simple search', next: 'Implement search',
  }, {}, { TASKMEM_FAILPOINT: 'crash-after-map' });
  assert.equal(crashed.status, 86);
  const recovered = json(run(bin('validate'), ['--root', root, '--json']));
  assert.equal(recovered.valid, true);
  assert.equal(existsSync(join(tm, 'modules/M1-app')), false);
  assert.deepEqual(readdirSync(join(tm, 'archive/checkpoints')).sort(), archiveBefore);
});

test('validate rejects an oversized project map before parsing it', () => {
  const { root, tm } = fixture('oversized-map');
  writeFileSync(join(tm, 'PROJECT_MAP.json'), ' '.repeat((32 * 1024 * 1024) + 1));
  const result = run(bin('validate'), ['--root', root, '--json']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PROJECT_MAP exceeds the size limit/i);
});

test('serialization rejects a generated project map that exceeds the read-side size ceiling', () => {
  const repeated = 'x'.repeat(4096);
  const tasks = Array.from({ length: 2048 }, (_, index) => {
    const suffix = String(index).padStart(4, '0');
    const taskId = `T-${suffix}`;
    return {
      task_ref: `modules/M/tasks/${taskId}.md`,
      task_id: taskId,
      module: 'M',
      title: repeated,
      task_goal: repeated,
      agent_mode: 'single',
      controller: 'codex',
      stage: repeated,
      next_step: repeated,
      source_session_ref: repeated,
      verification: repeated,
      status: 'planned',
      owner_agent: 'codex',
      dependencies: [],
      artifacts: [],
      decisions: [],
      required_context: [],
    };
  });
  const map = {
    version: 1,
    kind: 'taskmem.project-map',
    project_id: 'large-map',
    state_updated_at: '2026-08-11T00:00:00.000Z',
    active_task: null,
    modules: [{ module: 'M', task_refs: tasks.map(task => task.task_ref) }],
    tasks,
  };
  assert.throws(() => serializeProjectMap(map), /PROJECT_MAP exceeds the size limit/i);
});
