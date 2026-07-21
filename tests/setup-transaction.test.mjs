import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { applyTransaction, inspectInterruptedTransactionEvidence, recoverInterruptedTransaction } from '../lib/setup-transaction.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const require = createRequire(import.meta.url);

function treeDigest(root) {
  const records = [];
  function visit(current) {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const stat = lstatSync(path);
      const rel = relative(root, path);
      const mode = stat.mode & 0o777;
      if (stat.isDirectory()) {
        records.push(`${rel}\0directory\0${mode.toString(8)}\0`);
        visit(path);
      } else if (stat.isFile()) records.push(`${rel}\0file\0${mode.toString(8)}\0${digest(readFileSync(path))}`);
      else throw new Error(`unsupported fixture entry: ${rel}`);
    }
  }
  visit(root);
  return digest(records.join('\n'));
}

function descriptor(path) {
  if (!existsSync(path)) return { exists: false, type: 'absent', mode: null, sha256: null };
  const stat = lstatSync(path);
  if (stat.isFile()) return { exists: true, type: 'file', mode: stat.mode & 0o777, sha256: digest(readFileSync(path)) };
  if (stat.isDirectory()) return { exists: true, type: 'directory', mode: stat.mode & 0o777, sha256: treeDigest(path) };
  throw new Error('unsupported fixture entry');
}

function leafEvidence(path) {
  let entry;
  try { entry = lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT') return { path, type: 'absent' };
    throw error;
  }
  const mode = entry.mode & 0o777;
  if (entry.isSymbolicLink()) return { path, type: 'symlink', mode, target: readlinkSync(path) };
  if (entry.isFile()) return { path, type: 'file', mode, bytes: readFileSync(path).toString('base64') };
  if (entry.isDirectory()) return { path, type: 'directory', mode, entries: readdirSync(path).sort() };
  return { path, type: 'special', mode };
}

function writeMode(path, contents, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, { mode });
  chmodSync(path, mode);
}

function fileOperation(id, target, contents, mode = 0o600) {
  return {
    id,
    kind: 'file',
    target,
    content: contents,
    mode,
    precondition: descriptor(target),
    result: { exists: true, type: 'file', mode, sha256: digest(contents) },
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-setup-transaction-'));
  const taskmemHome = join(root, 'runtime');
  mkdirSync(taskmemHome, { mode: 0o755 });
  chmodSync(taskmemHome, 0o755);
  writeMode(join(taskmemHome, 'runtime.mjs'), 'old runtime\n', 0o644);
  writeMode(join(taskmemHome, '.taskmem-install.json'), '{"old":true}\n', 0o644);

  const staged = join(root, 'staged-runtime');
  mkdirSync(staged, { mode: 0o755 });
  chmodSync(staged, 0o755);
  writeMode(join(staged, 'runtime.mjs'), 'new runtime\n', 0o644);
  writeMode(join(staged, '.taskmem-install.json'), '{"new":true}\n', 0o644);

  const launcher = join(root, 'bin', 'taskmem');
  const codex = join(root, 'codex', 'AGENTS.md');
  const claude = join(root, 'claude', 'settings.json');
  const hermes = join(root, 'hermes', 'config.yaml');
  writeMode(launcher, 'old launcher secret\n', 0o700);
  writeMode(codex, 'old codex user configuration\n', 0o600);
  writeMode(claude, '{"old":"claude private hook"}\n', 0o600);
  writeMode(hermes, 'old hermes private hook\n', 0o600);

  const runtimeOperation = {
    id: 'runtime',
    kind: 'directory',
    target: taskmemHome,
    source: staged,
    mode: 0o755,
    precondition: descriptor(taskmemHome),
    result: descriptor(staged),
  };
  const operations = [
    runtimeOperation,
    fileOperation('launcher', launcher, 'new launcher\n', 0o700),
    fileOperation('codex', codex, 'new codex managed block\n'),
    fileOperation('claude_code', claude, '{"new":"claude managed hooks"}\n'),
    fileOperation('hermes', hermes, 'new hermes managed hook\n'),
    fileOperation('manifest', join(taskmemHome, '.taskmem-install.json'), '{"new":true}\n', 0o644),
  ];
  return {
    root,
    taskmemHome,
    staged,
    plan: { kind: 'taskmem.setup-transaction', version: 1, user_root: root, taskmem_home: taskmemHome, operations },
    controlled: [taskmemHome, launcher, codex, claude, hermes],
  };
}

function snapshot(paths) {
  return paths.map(path => {
    const state = descriptor(path);
    if (!state.exists) return { path, state };
    if (state.type === 'file') return { path, state, contents: readFileSync(path, 'utf8') };
    const files = {};
    function visit(root, current = root) {
      for (const name of readdirSync(current).sort()) {
        const child = join(current, name);
        const stat = lstatSync(child);
        if (stat.isDirectory()) visit(root, child);
        else files[relative(root, child)] = { mode: stat.mode & 0o777, contents: readFileSync(child, 'utf8') };
      }
    }
    visit(path);
    return { path, state, files };
  });
}

function controlPaths(taskmemHome) {
  return {
    lock: `${taskmemHome}.setup.lock`,
    journal: `${taskmemHome}.setup-journal.json`,
  };
}

function descriptorOwnsPath(fd, path) {
  if (typeof fd !== 'number') return false;
  try {
    const openEntry = require('node:fs').fstatSync(fd);
    const pathEntry = lstatSync(path);
    return openEntry.isFile() && pathEntry.isFile()
      && openEntry.dev === pathEntry.dev && openEntry.ino === pathEntry.ino;
  } catch {
    return false;
  }
}

function containsPath(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function expectedPublishArtifacts(journal) {
  return journal.operations.map(operation => {
    const enclosing = journal.operations
      .map(candidate => candidate.path)
      .filter(path => containsPath(path, operation.path));
    const outermost = enclosing.find(path => enclosing.every(candidate => containsPath(path, candidate)));
    assert.equal(typeof outermost, 'string');
    return join(dirname(outermost), operation.publish_locator);
  });
}

function persistJournal(path, journal) {
  writeFileSync(path, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function rebindJournal(journal) {
  const bindings = journal.operations.map((operation, index) => digest(JSON.stringify({
    version: journal.version,
    transaction_id: journal.transaction_id,
    user_root: journal.user_root,
    taskmem_home: journal.taskmem_home,
    index,
    id: operation.id,
    path: operation.path,
    type: operation.type,
    mode: operation.mode,
    before: operation.before,
    after: operation.after,
    snapshot_locator: operation.snapshot_locator,
    publish_locator: operation.publish_locator,
  })));
  for (let index = 0; index < journal.operations.length; index += 1) {
    journal.operations[index].operation_binding_sha256 = bindings[index];
  }
  journal.binding_sha256 = digest(JSON.stringify({
    version: journal.version,
    generation: journal.generation,
    transaction_id: journal.transaction_id,
    user_root: journal.user_root,
    taskmem_home: journal.taskmem_home,
    phase: journal.phase,
    backup_root: journal.backup_root,
    operations: journal.operations.map((operation, index) => ({
      binding: bindings[index],
      state: operation.state,
      publish_state: operation.publish_state,
      rollback_state: operation.rollback_state,
      snapshot_state: operation.snapshot_state,
      target_state: operation.target_state,
    })),
    doctor: journal.doctor,
  }));
}

function crashProcess(fx, crash = 'after-hermes') {
  const context = typeof crash === 'string' ? { crashAt: crash } : crash;
  const label = String(context.crashAt || context.rollbackCrashAt || 'context').replaceAll(':', '-');
  const planPath = join(fx.root, `plan-${label}.json`);
  const childPath = join(fx.root, `crash-${label}.mjs`);
  const moduleUrl = pathToFileURL(join(dirname(dirname(fileURLToPath(import.meta.url))), 'lib', 'setup-transaction.mjs')).href;
  writeFileSync(planPath, JSON.stringify(fx.plan));
  writeFileSync(childPath, `import { readFileSync } from 'node:fs';\nimport { applyTransaction } from ${JSON.stringify(moduleUrl)};\nconst plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));\ntry { applyTransaction(plan, ${JSON.stringify(context)}); } catch (error) { if (!/simulated process death/i.test(error.message)) throw error; }\n`);
  const child = spawnSync(process.execPath, [childPath, planPath], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const controls = controlPaths(fx.taskmemHome);
  return { controls };
}

function crashTransaction(fx, crash = 'after-hermes') {
  const { controls } = crashProcess(fx, crash);
  return { controls, journal: JSON.parse(readFileSync(controls.journal, 'utf8')) };
}

test('transaction verifies every precondition before the first target write', () => {
  const fx = fixture();
  try {
    writeFileSync(fx.plan.operations.find(operation => operation.id === 'hermes').target, 'drift\n');
    const before = snapshot(fx.controlled);
    assert.throws(() => applyTransaction(fx.plan), /precondition.*hermes|hermes.*precondition/i);
    assert.deepEqual(snapshot(fx.controlled), before);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('transaction publishes runtime, launcher, providers, manifest, then doctor', () => {
  const fx = fixture();
  const events = [];
  try {
    const result = applyTransaction(fx.plan, { onEvent: event => events.push(event) });
    assert.equal(result.ok, true);
    assert.deepEqual(events.filter(event => event.startsWith('publish:') || event === 'doctor'), [
      'publish:runtime',
      'publish:launcher',
      'publish:codex',
      'publish:claude_code',
      'publish:hermes',
      'publish:manifest',
      'doctor',
    ]);
    for (const operation of fx.plan.operations) assert.deepEqual(descriptor(operation.target), operation.result);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('transaction rolls back when the structural doctor rejects the published state', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    assert.throws(
      () => applyTransaction(fx.plan, { doctor() { throw new Error('structural doctor rejected setup'); } }),
      /structural doctor rejected setup/,
    );
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('transaction supports multiple ordered targets owned by one provider', () => {
  const fx = fixture();
  const secondClaudeTarget = join(fx.root, 'claude', 'CLAUDE.md');
  writeMode(secondClaudeTarget, 'old claude policy\n');
  const manifestIndex = fx.plan.operations.findIndex(operation => operation.id === 'hermes');
  fx.plan.operations.splice(manifestIndex, 0, fileOperation('claude_code:policy', secondClaudeTarget, 'new claude policy\n'));
  fx.controlled.push(secondClaudeTarget);
  const before = snapshot(fx.controlled);
  try {
    const committed = applyTransaction(fx.plan);
    assert.equal(committed.ok, true);
    assert.equal(readFileSync(secondClaudeTarget, 'utf8'), 'new claude policy\n');

    for (const operation of fx.plan.operations) operation.precondition = descriptor(operation.target);
    fx.plan.operations.find(operation => operation.id === 'claude_code:policy').content = 'next claude policy\n';
    fx.plan.operations.find(operation => operation.id === 'claude_code:policy').result.sha256 = digest('next claude policy\n');
    const committedBefore = snapshot(fx.controlled);
    assert.throws(() => applyTransaction(fx.plan, { failpoint: 'after-claude_code:policy' }), /Injected/);
    assert.deepEqual(snapshot(fx.controlled), committedBefore);
    assert.notDeepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('transaction can publish a fresh runtime before creating its nested manifest', () => {
  const fx = fixture();
  try {
    rmSync(fx.taskmemHome, { recursive: true, force: true });
    fx.plan.operations[0].precondition = descriptor(fx.taskmemHome);
    const manifest = fx.plan.operations.find(operation => operation.id === 'manifest');
    manifest.precondition = descriptor(manifest.target);
    const result = applyTransaction(fx.plan);
    assert.equal(result.ok, true);
    for (const operation of fx.plan.operations) assert.deepEqual(descriptor(operation.target), operation.result);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const failpoint of [
  'before-runtime', 'after-runtime',
  'before-launcher', 'after-launcher',
  'before-codex', 'after-codex',
  'before-claude_code', 'after-claude_code',
  'before-hermes', 'after-hermes',
  'before-manifest', 'after-manifest',
  'before-doctor', 'after-doctor',
]) {
  test(`transaction rolls back all completed writes at ${failpoint}`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      assert.throws(() => applyTransaction(fx.plan, { failpoint }), /Injected setup failure/);
      assert.deepEqual(snapshot(fx.controlled), before);
      const controls = controlPaths(fx.taskmemHome);
      assert.equal(existsSync(controls.journal), false);
      assert.equal(existsSync(controls.lock), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('rollback runs completed operations in exact reverse order', () => {
  const fx = fixture();
  const events = [];
  try {
    assert.throws(() => applyTransaction(fx.plan, { failpoint: 'after-manifest', onEvent: event => events.push(event) }), /Injected/);
    assert.deepEqual(events.filter(event => event.startsWith('rollback:')), [
      'rollback:manifest',
      'rollback:hermes',
      'rollback:claude_code',
      'rollback:codex',
      'rollback:launcher',
      'rollback:runtime',
    ]);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('applying recovery after process death restores snapshots without journaling contents', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  const planPath = join(fx.root, 'plan.json');
  const childPath = join(fx.root, 'crash-child.mjs');
  const moduleUrl = pathToFileURL(join(dirname(dirname(fileURLToPath(import.meta.url))), 'lib', 'setup-transaction.mjs')).href;
  writeFileSync(planPath, JSON.stringify(fx.plan));
  writeFileSync(childPath, `import { readFileSync } from 'node:fs';\nimport { applyTransaction } from ${JSON.stringify(moduleUrl)};\nconst plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));\ntry { applyTransaction(plan, { crashAt: 'after-hermes' }); } catch (error) { if (!/simulated process death/i.test(error.message)) throw error; }\n`);
  try {
    const child = spawnSync(process.execPath, [childPath, planPath], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(statSync(controls.journal).mode & 0o777, 0o600);
    const journal = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.equal(journal.phase, 'applying');
    assert.equal(statSync(journal.backup_root).mode & 0o777, 0o700);
    const serialized = JSON.stringify(journal);
    for (const secret of ['old launcher secret', 'old codex user configuration', 'claude private hook', 'hermes private hook']) {
      assert.equal(serialized.includes(secret), false);
    }

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.equal(existsSync(journal.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('committing recovery verifies final hashes before removing journal and snapshots', () => {
  const fx = fixture();
  try {
    assert.throws(() => applyTransaction(fx.plan, { failpoint: 'before-journal-cleanup' }), /Injected setup failure/);
    const controls = controlPaths(fx.taskmemHome);
    const journal = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.equal(journal.phase, 'committing');
    assert.equal(existsSync(journal.backup_root), true);
    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'committed-interrupted-transaction');
    for (const operation of fx.plan.operations) assert.deepEqual(descriptor(operation.target), operation.result);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(journal.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('committing recovery pauses on drift and preserves journal evidence', () => {
  const fx = fixture();
  try {
    assert.throws(() => applyTransaction(fx.plan, { failpoint: 'before-journal-cleanup' }), /Injected/);
    const controls = controlPaths(fx.taskmemHome);
    const journal = JSON.parse(readFileSync(controls.journal, 'utf8'));
    writeFileSync(fx.plan.operations.find(operation => operation.id === 'codex').target, 'post-crash drift\n');
    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /recovery.*drift|drift.*recovery/i);
    assert.equal(existsSync(controls.journal), true);
    assert.equal(existsSync(journal.backup_root), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const rollbackFailpoint of ['before-rollback-hermes', 'after-rollback-hermes', 'before-rollback-cleanup']) {
  test(`rollback failure at ${rollbackFailpoint} preserves evidence and is recoverable`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      assert.throws(
        () => applyTransaction(fx.plan, { failpoint: 'after-manifest', rollbackFailpoint }),
        /rollback.*failed|Injected rollback failure/i,
      );
      const controls = controlPaths(fx.taskmemHome);
      const journal = JSON.parse(readFileSync(controls.journal, 'utf8'));
      assert.equal(journal.phase, 'applying');
      assert.equal(journal.errors.length > 0, true);
      assert.equal(existsSync(journal.backup_root), true);
      const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
      assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
      assert.deepEqual(snapshot(fx.controlled), before);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('failure after journal cleanup leaves a fully committed transaction', () => {
  const fx = fixture();
  try {
    const result = applyTransaction(fx.plan, { failpoint: 'after-journal-cleanup' });
    assert.equal(result.action, 'committed');
    for (const operation of fx.plan.operations) assert.deepEqual(descriptor(operation.target), operation.result);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('failure after rollback cleanup leaves an exactly restored transaction without stale evidence', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    assert.throws(
      () => applyTransaction(fx.plan, { failpoint: 'after-manifest', rollbackFailpoint: 'after-rollback-cleanup' }),
      /Injected setup failure at after-manifest/,
    );
    assert.deepEqual(snapshot(fx.controlled), before);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, damage] of [
  ['missing', path => rmSync(path, { force: true })],
  ['corrupt', path => writeMode(path, 'corrupt snapshot\n', 0o644)],
  ['wrong-type', path => { rmSync(path, { force: true }); mkdirSync(path, { mode: 0o700 }); }],
  ['wrong-mode', path => chmodSync(path, 0o600)],
  ['symlink', (path, fx) => {
    const outside = join(fx.root, 'outside-snapshot');
    writeMode(outside, '{"outside":true}\n', 0o644);
    rmSync(path, { force: true });
    symlinkSync(outside, path);
  }],
]) {
  test(`recovery refuses a ${label} snapshot before changing any target`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx);
      const manifest = journal.operations.find(operation => operation.id === 'manifest');
      const artifact = join(journal.backup_root, manifest.snapshot_locator);
      damage(artifact, fx);
      const beforeRecovery = snapshot(fx.controlled);
      const errorCount = journal.errors.length;

      assert.throws(
        () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
        /snapshot|recovery/i,
      );
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.equal(existsSync(controls.journal), true);
      assert.equal(existsSync(journal.backup_root), true);
      const refused = JSON.parse(readFileSync(controls.journal, 'utf8'));
      assert.equal(refused.errors.length > errorCount, true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, mutate] of [
  ['operation path', (journal, fx) => { journal.operations.find(operation => operation.id === 'codex').path = join(fx.root, 'codex', 'other.md'); }],
  ['operation ID', journal => { journal.operations.find(operation => operation.id === 'codex').id = 'codex:other'; }],
  ['phase', journal => { journal.phase = 'committing'; }],
  ['operation ordering', journal => { [journal.operations[2], journal.operations[3]] = [journal.operations[3], journal.operations[2]]; }],
  ['canonical manifest role', (journal, fx) => { journal.operations.find(operation => operation.id === 'manifest').path = join(fx.taskmemHome, 'other.json'); }],
  ['binding digest', journal => { journal.binding_sha256 = `${journal.binding_sha256.slice(0, -1)}${journal.binding_sha256.endsWith('0') ? '1' : '0'}`; }],
  ['rollback substate', journal => { journal.operations.find(operation => operation.id === 'hermes').rollback_state = 'removing_target'; }],
  ['duplicate target', journal => { journal.operations.find(operation => operation.id === 'claude_code').path = journal.operations.find(operation => operation.id === 'codex').path; }],
  ['duplicate ID', journal => { journal.operations.find(operation => operation.id === 'claude_code').id = 'codex'; }],
]) {
  test(`journal binding rejects a single-field ${label} change before target mutation`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx);
      assert.match(journal.binding_sha256, /^[a-f0-9]{64}$/);
      mutate(journal, fx);
      persistJournal(controls.journal, journal);
      const beforeRecovery = snapshot(fx.controlled);

      assert.throws(
        () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
        /binding|journal.*invalid|operation.*invalid/i,
      );
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.equal(existsSync(controls.journal), true);
      assert.equal(existsSync(journal.backup_root), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery rejects an active rollback operation that violates exact reverse order', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx);
    journal.operations.find(operation => operation.id === 'codex').rollback_state = 'removing_target';
    rebindJournal(journal);
    persistJournal(controls.journal, journal);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([journal.backup_root]);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /rollback.*state.*order|reverse.*rollback/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.equal(existsSync(controls.journal), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, mutate, expected] of [
  ['unknown operation state', journal => { journal.operations[2].state = 'mystery'; }, /operation.*state/i],
  ['impossible operation order', journal => { journal.operations[0].state = 'pending'; }, /state.*order|operation.*order/i],
  ['missing snapshot pairing', journal => { journal.operations.at(-1).snapshot_locator = null; }, /snapshot.*pair/i],
  ['duplicate snapshot locator', journal => { journal.operations.at(-1).snapshot_locator = journal.operations.at(-2).snapshot_locator; }, /snapshot.*pair|snapshot.*unique|duplicate.*snapshot/i],
]) {
  test(`recovery rejects ${label} without deleting evidence`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx);
      mutate(journal);
      persistJournal(controls.journal, journal);
      const beforeRecovery = snapshot(fx.controlled);
      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), expected);
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.equal(existsSync(controls.journal), true);
      assert.equal(existsSync(journal.backup_root), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, mutate, expected] of [
  ['missing backup root', journal => rmSync(journal.backup_root, { recursive: true, force: true }), /snapshot root.*missing|backup root.*missing/i],
  ['wrong-mode backup root', journal => chmodSync(journal.backup_root, 0o755), /snapshot root.*unsafe|backup root.*unsafe/i],
  ['unexpected backup entry', journal => writeMode(join(journal.backup_root, 'unexpected'), 'orphan\n'), /snapshot.*entries|unexpected.*snapshot/i],
]) {
  test(`recovery rejects a ${label} before target mutation`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx);
      mutate(journal);
      const beforeRecovery = snapshot(fx.controlled);
      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), expected);
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.equal(existsSync(controls.journal), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('plan validation rejects duplicate operation targets before creating transaction evidence', () => {
  const fx = fixture();
  try {
    fx.plan.operations.find(operation => operation.id === 'claude_code').target = fx.plan.operations.find(operation => operation.id === 'codex').target;
    const before = snapshot(fx.controlled);
    assert.throws(() => applyTransaction(fx.plan), /duplicate.*target|target.*unique/i);
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controlPaths(fx.taskmemHome).journal), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, createUnrelated] of [
  ['symlink', path => symlinkSync('taskmem', path)],
  ['special entry', path => {
    const created = spawnSync('mkfifo', [path], { encoding: 'utf8' });
    assert.equal(created.status, 0, created.stderr || created.stdout);
  }],
]) {
  test(`plan validates only the direct parent and ignores an unrelated ${label} below user_root`, () => {
    const fx = fixture();
    const unrelated = join(dirname(fx.plan.operations.find(operation => operation.id === 'launcher').target), `unrelated-${label.replace(' ', '-')}`);
    try {
      createUnrelated(unrelated);
      const result = applyTransaction(fx.plan);
      assert.equal(result.ok, true);
      assert.equal(existsSync(unrelated), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, prepareParent] of [
  ['missing', () => {}],
  ['symlinked', (parent, fx) => {
    const realParent = join(fx.root, 'real-parent');
    mkdirSync(realParent);
    symlinkSync(realParent, parent);
  }],
  ['non-directory', parent => writeMode(parent, 'not a directory\n', 0o600)],
]) {
  test(`plan rejects a ${label} direct operation parent before transaction evidence`, () => {
    const fx = fixture();
    const launcher = fx.plan.operations.find(operation => operation.id === 'launcher');
    const parent = join(fx.root, `${label}-parent`);
    launcher.target = join(parent, 'taskmem');
    launcher.precondition = descriptor(launcher.target);
    try {
      prepareParent(parent, fx);
      const before = snapshot(fx.controlled);
      assert.throws(() => applyTransaction(fx.plan), /parent.*unavailable/i);
      assert.deepEqual(snapshot(fx.controlled), before);
      assert.equal(existsSync(controlPaths(fx.taskmemHome).journal), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, replaceRuntime] of [
  ['symlinked', (path, fx) => symlinkSync(fx.staged, path)],
  ['non-directory', path => writeMode(path, 'not a runtime directory\n', 0o600)],
]) {
  test(`plan rejects an existing ${label} runtime-created manifest parent`, () => {
    const fx = fixture();
    const controls = controlPaths(fx.taskmemHome);
    try {
      rmSync(fx.taskmemHome, { recursive: true, force: true });
      replaceRuntime(fx.taskmemHome, fx);
      assert.throws(() => applyTransaction(fx.plan), /parent.*unavailable.*manifest/i);
      assert.equal(existsSync(controls.journal), false);
      assert.equal(existsSync(controls.lock), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('plan rejects an intermediate ancestor alias outside user_root before transaction mutation', () => {
  const fx = fixture();
  const outsideRoot = mkdtempSync(join(tmpdir(), 'taskmem-setup-outside-'));
  const alias = join(fx.root, 'intermediate-alias');
  const outsideParent = join(outsideRoot, 'parent');
  const launcher = fx.plan.operations.find(operation => operation.id === 'launcher');
  try {
    mkdirSync(outsideParent, { recursive: true });
    symlinkSync(outsideRoot, alias);
    launcher.target = join(alias, 'parent', 'taskmem');
    launcher.precondition = descriptor(launcher.target);
    const outsideBefore = snapshot([outsideRoot]);
    const controlledBefore = snapshot(fx.controlled);
    const rootEntriesBefore = readdirSync(fx.root).sort();

    assert.throws(() => applyTransaction(fx.plan), /ancestor.*alias|symbolic link/i);
    assert.deepEqual(snapshot([outsideRoot]), outsideBefore);
    assert.deepEqual(snapshot(fx.controlled), controlledBefore);
    assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
    assert.equal(existsSync(controlPaths(fx.taskmemHome).journal), false);
    assert.equal(existsSync(controlPaths(fx.taskmemHome).lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test('recovery preserves all evidence when an intermediate ancestor becomes an outside alias', () => {
  const fx = fixture();
  const outsideRoot = mkdtempSync(join(tmpdir(), 'taskmem-recovery-outside-'));
  const alias = join(fx.root, 'recover-alias');
  const nestedParent = join(alias, 'parent');
  const launcher = fx.plan.operations.find(operation => operation.id === 'launcher');
  try {
    writeMode(join(nestedParent, 'taskmem'), 'old nested launcher\n', 0o700);
    launcher.target = join(nestedParent, 'taskmem');
    launcher.precondition = descriptor(launcher.target);
    const { controls, journal } = crashTransaction(fx);
    const launcherEntry = journal.operations.find(operation => operation.id === 'launcher');

    rmSync(alias, { recursive: true, force: true });
    writeMode(join(outsideRoot, 'parent', 'taskmem'), 'new launcher\n', launcherEntry.mode);
    symlinkSync(outsideRoot, alias);
    const journalBefore = readFileSync(controls.journal, 'utf8');
    const backupBefore = snapshot([journal.backup_root]);
    const outsideBefore = snapshot([outsideRoot]);
    const controlledBefore = snapshot(fx.controlled);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /ancestor.*alias|symbolic link/i,
    );
    assert.equal(readFileSync(controls.journal, 'utf8'), journalBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(snapshot([outsideRoot]), outsideBefore);
    assert.deepEqual(snapshot(fx.controlled), controlledBefore);
    assert.equal(lstatSync(alias).isSymbolicLink(), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
    rmSync(outsideRoot, { recursive: true, force: true });
  }
});

test('plan rejects a pre-existing user_root directory alias before any transaction mutation', () => {
  const fx = fixture();
  const aliasRoot = `${fx.root}-alias`;
  try {
    symlinkSync(fx.root, aliasRoot, 'dir');
    fx.plan.user_root = aliasRoot;
    fx.plan.taskmem_home = join(aliasRoot, relative(fx.root, fx.taskmemHome));
    for (const operation of fx.plan.operations) {
      operation.target = join(aliasRoot, relative(fx.root, operation.target));
      operation.precondition = descriptor(operation.target);
    }
    const controls = controlPaths(fx.plan.taskmem_home);
    const controlledBefore = snapshot(fx.controlled);
    const rootEntriesBefore = readdirSync(fx.root).sort();

    assert.throws(() => applyTransaction(fx.plan), /user_root.*real directory|root.*symbolic link/i);
    assert.deepEqual(snapshot(fx.controlled), controlledBefore);
    assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(aliasRoot, { recursive: true, force: true });
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery rejects a journal-bound user_root alias and preserves all evidence', () => {
  const fx = fixture();
  const realRoot = `${fx.root}-real`;
  try {
    const { controls, journal } = crashTransaction(fx);
    renameSync(fx.root, realRoot);
    symlinkSync(realRoot, fx.root, 'dir');
    const journalBefore = readFileSync(controls.journal, 'utf8');
    const backupBefore = snapshot([journal.backup_root]);
    const artifacts = expectedPublishArtifacts(journal);
    const artifactsBefore = snapshot(artifacts);
    const targetsBefore = snapshot(fx.controlled);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /user_root.*real directory|root.*symbolic link/i,
    );
    assert.equal(readFileSync(controls.journal, 'utf8'), journalBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.equal(lstatSync(fx.root).isSymbolicLink(), true);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
    rmSync(realRoot, { recursive: true, force: true });
  }
});

test('plan rejects a dangling operation leaf alias before transaction controls or target mutation', () => {
  const fx = fixture();
  const launcher = fx.plan.operations.find(operation => operation.id === 'launcher');
  try {
    rmSync(launcher.target, { force: true });
    launcher.precondition = descriptor(launcher.target);
    symlinkSync(join(fx.root, 'missing-launcher-target'), launcher.target);
    const controls = controlPaths(fx.taskmemHome);
    const unrelatedBefore = snapshot(fx.controlled.filter(path => path !== launcher.target));
    const rootEntriesBefore = readdirSync(fx.root).sort();

    assert.throws(() => applyTransaction(fx.plan), /target.*symbolic link|leaf.*alias/i);
    assert.equal(lstatSync(launcher.target).isSymbolicLink(), true);
    assert.deepEqual(snapshot(fx.controlled.filter(path => path !== launcher.target)), unrelatedBefore);
    assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery preserves evidence for a dangling operation leaf alias', () => {
  const fx = fixture();
  const launcherPlan = fx.plan.operations.find(operation => operation.id === 'launcher');
  try {
    rmSync(launcherPlan.target, { force: true });
    launcherPlan.precondition = descriptor(launcherPlan.target);
    const { controls, journal } = crashTransaction(fx, 'before-launcher');
    const launcher = journal.operations.find(operation => operation.id === 'launcher');
    symlinkSync(join(fx.root, 'missing-recovery-launcher'), launcher.path);
    const operationsBefore = structuredClone(journal.operations);
    const backupBefore = snapshot([journal.backup_root]);
    const artifacts = expectedPublishArtifacts(journal);
    const artifactsBefore = snapshot(artifacts);
    const unrelatedBefore = snapshot(fx.controlled.filter(path => path !== launcher.path));

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /target.*symbolic link|leaf.*alias/i,
    );
    const preserved = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.deepEqual(preserved.operations, operationsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
    assert.deepEqual(snapshot(fx.controlled.filter(path => path !== launcher.path)), unrelatedBefore);
    assert.equal(lstatSync(launcher.path).isSymbolicLink(), true);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('a valid partially rolled-back journal resumes without false success or evidence deletion', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackFailpoint: 'after-rollback-hermes' },
      ),
      /rollback.*failed|Injected rollback failure/i,
    );
    const partial = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.equal(partial.operations.find(operation => operation.id === 'hermes').state, 'rolled_back');
    assert.equal(existsSync(partial.backup_root), true);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(journal.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery resumes after removing an existing target', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-hermes' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const hermes = interrupted.operations.find(operation => operation.id === 'hermes');
    assert.equal(hermes.rollback_state, 'removing_target');
    assert.equal(existsSync(hermes.path), false);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery resumes after removing a reserved partial artifact', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-publish-preparing-codex');
    const index = journal.operations.findIndex(operation => operation.id === 'codex');
    const artifact = expectedPublishArtifacts(journal)[index];
    writeMode(artifact, 'partial artifact before rollback\n', 0o644);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-artifact-remove-codex' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const codex = interrupted.operations.find(operation => operation.id === 'codex');
    assert.equal(codex.rollback_state, 'removing_target');
    assert.equal(existsSync(artifact), false);
    assert.deepEqual(descriptor(codex.path), codex.target_state);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('active removing-target rollback rejects same-type target drift before mutation', () => {
  const fx = fixture();
  try {
    const { controls } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-removing-launcher' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const launcher = interrupted.operations.find(operation => operation.id === 'launcher');
    assert.equal(launcher.rollback_state, 'removing_target');
    assert.deepEqual(descriptor(launcher.path), launcher.target_state);

    writeMode(launcher.path, 'untrusted same-type replacement\n', launcher.mode);
    const targetBefore = snapshot([launcher.path]);
    const unrelatedBefore = snapshot(fx.controlled.filter(path => path !== launcher.path));
    const backupBefore = snapshot([interrupted.backup_root]);
    const artifacts = expectedPublishArtifacts(interrupted);
    const artifactsBefore = snapshot(artifacts);
    const operationsBefore = structuredClone(interrupted.operations);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /rollback.*target.*drift|target.*state.*differs/i,
    );
    const preserved = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.deepEqual(preserved.operations, operationsBefore);
    assert.match(preserved.errors.at(-1)?.message || '', /rollback.*target.*drift|target.*state.*differs/i);
    assert.deepEqual(snapshot([launcher.path]), targetBefore);
    assert.deepEqual(snapshot(fx.controlled.filter(path => path !== launcher.path)), unrelatedBefore);
    assert.deepEqual(snapshot([interrupted.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery resumes after physical nested manifest removal', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx, 'after-manifest');
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-manifest' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const runtime = interrupted.operations.find(operation => operation.id === 'runtime');
    const manifest = interrupted.operations.find(operation => operation.id === 'manifest');
    assert.equal(manifest.rollback_state, 'removing_target');
    assert.equal(existsSync(manifest.path), false);
    assert.notDeepEqual(descriptor(runtime.path), runtime.target_state);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(interrupted.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('nested manifest removal still rejects unrelated runtime drift before mutation', () => {
  const fx = fixture();
  try {
    const { controls } = crashTransaction(fx, 'after-manifest');
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-manifest' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const runtime = interrupted.operations.find(operation => operation.id === 'runtime');
    writeMode(join(runtime.path, 'runtime.mjs'), 'unrelated runtime drift\n', 0o644);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([interrupted.backup_root]);
    const artifacts = expectedPublishArtifacts(interrupted);
    const artifactsBefore = snapshot(artifacts);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /rollback.*target.*drift|target.*state.*differs/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([interrupted.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
    assert.equal(existsSync(controls.journal), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('nested manifest removal rejects an absent runtime parent before evidence mutation', () => {
  const fx = fixture();
  try {
    const { controls } = crashTransaction(fx, 'after-manifest');
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-manifest' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const runtime = interrupted.operations.find(operation => operation.id === 'runtime');
    rmSync(runtime.path, { recursive: true, force: true });
    const operationsBefore = structuredClone(interrupted.operations);
    const backupBefore = snapshot([interrupted.backup_root]);
    const artifacts = expectedPublishArtifacts(interrupted);
    const artifactsBefore = snapshot(artifacts);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /rollback.*target.*drift|target.*state.*differs/i,
    );
    const preserved = JSON.parse(readFileSync(controls.journal, 'utf8'));
    assert.deepEqual(preserved.operations, operationsBefore);
    assert.deepEqual(snapshot([interrupted.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
    assert.equal(existsSync(runtime.path), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('forward recovery resumes after physical runtime removal before target-removed journaling', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx, 'after-publish-target-remove-runtime');
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const runtime = interrupted.operations.find(operation => operation.id === 'runtime');
    const manifest = interrupted.operations.find(operation => operation.id === 'manifest');
    const runtimeArtifact = expectedPublishArtifacts(interrupted)[0];
    assert.equal(runtime.publish_state, 'removing_target');
    assert.equal(existsSync(runtime.path), false);
    assert.equal(existsSync(manifest.path), false);
    assert.equal(existsSync(runtimeArtifact), true);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(runtimeArtifact), false);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(interrupted.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('forward runtime removal rejects sibling drift before recovery mutation', () => {
  const fx = fixture();
  try {
    const { controls } = crashTransaction(fx, 'after-publish-target-remove-runtime');
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const launcher = interrupted.operations.find(operation => operation.id === 'launcher');
    writeMode(launcher.path, 'unrelated forward-removal drift\n', launcher.mode);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([interrupted.backup_root]);
    const artifacts = expectedPublishArtifacts(interrupted);
    const artifactsBefore = snapshot(artifacts);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /target.*drift.*launcher|state.*differs.*launcher/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([interrupted.backup_root]), backupBefore);
    assert.deepEqual(snapshot(artifacts), artifactsBefore);
    assert.equal(existsSync(controls.journal), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery resumes after copying an existing target snapshot', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-copy-hermes' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const hermes = interrupted.operations.find(operation => operation.id === 'hermes');
    assert.equal(hermes.rollback_state, 'restoring_snapshot');
    assert.deepEqual(descriptor(hermes.path), hermes.before);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery resumes an absent target after physical removal', () => {
  const fx = fixture();
  const hermesPlan = fx.plan.operations.find(operation => operation.id === 'hermes');
  rmSync(hermesPlan.target);
  hermesPlan.precondition = descriptor(hermesPlan.target);
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-hermes' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const hermes = interrupted.operations.find(operation => operation.id === 'hermes');
    assert.equal(hermes.before.exists, false);
    assert.equal(hermes.rollback_state, 'removing_target');
    assert.equal(existsSync(hermes.path), false);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback recovery replaces a partial nested runtime restoration from its verified snapshot', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashTransaction(fx, 'after-manifest');
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-restoring-runtime' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const runtime = interrupted.operations.find(operation => operation.id === 'runtime');
    const manifest = interrupted.operations.find(operation => operation.id === 'manifest');
    assert.equal(runtime.rollback_state, 'restoring_snapshot');
    assert.equal(existsSync(runtime.path), false);
    assert.equal(manifest.state, 'rolled_back');
    mkdirSync(runtime.path, { mode: runtime.mode });
    writeMode(join(runtime.path, 'partial-runtime.mjs'), 'partial restore\n', 0o600);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery promotes an atomic rollback removing-target successor before mutation', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { crashAt: 'after-journal-temp-rollback-removing-hermes' },
      ),
      /simulated process death/i,
    );
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    assert.equal(primary.operations.find(operation => operation.id === 'hermes').rollback_state, 'none');
    assert.equal(successor.operations.find(operation => operation.id === 'hermes').rollback_state, 'removing_target');

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(journalTemp), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, beforeState, afterState] of [
  ['target-removed', 'removing_target', 'target_removed'],
  ['restoring', 'target_removed', 'restoring_snapshot'],
]) {
  test(`recovery promotes an atomic rollback ${label} successor`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      const { controls, journal } = crashTransaction(fx);
      assert.throws(
        () => recoverInterruptedTransaction(
          { taskmemHome: fx.taskmemHome },
          { crashAt: `after-journal-temp-rollback-${label}-hermes` },
        ),
        /simulated process death/i,
      );
      const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
      const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
      const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
      assert.equal(primary.operations.find(operation => operation.id === 'hermes').rollback_state, beforeState);
      assert.equal(successor.operations.find(operation => operation.id === 'hermes').rollback_state, afterState);

      const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
      assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
      assert.deepEqual(snapshot(fx.controlled), before);
      assert.equal(existsSync(journalTemp), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('active rollback rejects unrelated drift before any recovery mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackCrashAt: 'after-rollback-target-remove-hermes' },
      ),
      /simulated process death/i,
    );
    const interrupted = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const codex = interrupted.operations.find(operation => operation.id === 'codex');
    writeMode(codex.path, 'unrelated active rollback drift\n', codex.mode);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([journal.backup_root]);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /target.*drift|state.*differs/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.equal(existsSync(controls.journal), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [boundary, expectedPublishState, targetExists] of [
  ['after-temp-codex', 'temp_ready', true],
  ['after-remove-codex', 'target_removed', false],
]) {
  test(`recovery owns and cleans the canonical publish artifact at ${boundary}`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      const { controls, journal } = crashTransaction(fx, boundary);
      const entry = journal.operations.find(operation => operation.id === 'codex');
      assert.equal(entry.state, 'started');
      assert.equal(entry.publish_state, expectedPublishState);
      assert.match(entry.publish_locator, /^[A-Za-z0-9._-]+$/);
      const artifact = join(dirname(entry.path), entry.publish_locator);
      assert.equal(existsSync(artifact), true);
      assert.equal(existsSync(entry.path), targetExists);
      assert.equal(JSON.stringify(journal).includes('new codex managed block'), false);

      const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
      assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
      assert.deepEqual(snapshot(fx.controlled), before);
      assert.equal(existsSync(artifact), false);
      assert.equal(existsSync(controls.journal), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery accepts a complete manifest artifact at the temp-ready journal boundary', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-temp-manifest');
    const manifest = journal.operations.find(operation => operation.id === 'manifest');
    assert.equal(manifest.publish_state, 'temp_ready');

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery promotes the atomic manifest temp-ready successor without false runtime drift', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-journal-temp-publish-temp-ready-manifest');
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    assert.equal(primary.operations.find(operation => operation.id === 'manifest').publish_state, 'preparing_temp');
    assert.equal(successor.operations.find(operation => operation.id === 'manifest').publish_state, 'temp_ready');

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(journalTemp), false);
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery accepts a complete manifest artifact before the temp-ready journal write', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-publish-artifact-manifest');
    const manifest = journal.operations.find(operation => operation.id === 'manifest');
    assert.equal(manifest.publish_state, 'preparing_temp');

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('publish artifact topology is canonical, unique, inside user_root, and outside every target', () => {
  const fx = fixture();
  try {
    const { journal } = crashTransaction(fx, 'after-temp-manifest');
    const artifacts = expectedPublishArtifacts(journal);
    assert.equal(new Set(artifacts).size, artifacts.length);
    for (const artifact of artifacts) {
      assert.equal(resolve(artifact), artifact);
      assert.equal(containsPath(journal.user_root, artifact), true);
      assert.equal(journal.operations.every(operation => !containsPath(operation.path, artifact)), true);
    }
    const manifestIndex = journal.operations.findIndex(operation => operation.id === 'manifest');
    assert.equal(existsSync(artifacts[manifestIndex]), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('normal apply fails closed without removing a pre-existing publish artifact', () => {
  const fx = fixture();
  const crypto = require('node:crypto');
  const originalRandomBytes = crypto.randomBytes;
  const fixedRandom = Buffer.from('010203040506', 'hex');
  crypto.randomBytes = () => fixedRandom;
  syncBuiltinESMExports();
  try {
    const transactionId = `${process.pid}-${fixedRandom.toString('hex')}`;
    const journalShape = {
      user_root: fx.root,
      operations: fx.plan.operations.map((operation, index) => ({
        path: operation.target,
        publish_locator: `.taskmem-setup-publish-${transactionId}-${index}`,
      })),
    };
    const manifestIndex = fx.plan.operations.findIndex(operation => operation.id === 'manifest');
    const artifact = expectedPublishArtifacts(journalShape)[manifestIndex];
    const sentinel = 'pre-existing artifact sentinel\n';
    writeMode(artifact, sentinel, 0o600);
    const before = snapshot(fx.controlled);
    assert.throws(() => applyTransaction(fx.plan), /publish artifact.*already exists/i);
    assert.equal(readFileSync(artifact, 'utf8'), sentinel);
    assert.equal(statSync(artifact).mode & 0o777, 0o600);
    assert.deepEqual(snapshot(fx.controlled), before);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    crypto.randomBytes = originalRandomBytes;
    syncBuiltinESMExports();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery rejects artifact topology that overlaps an operation target before mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'before-runtime');
    const manifestIndex = journal.operations.findIndex(operation => operation.id === 'manifest');
    const collision = expectedPublishArtifacts(journal)[manifestIndex];
    const codex = journal.operations.find(operation => operation.id === 'codex');
    rmSync(join(journal.backup_root, codex.snapshot_locator), { recursive: true, force: true });
    codex.path = collision;
    codex.before = descriptor(collision);
    codex.target_state = descriptor(collision);
    codex.snapshot_locator = null;
    codex.snapshot_state = 'absent';
    rebindJournal(journal);
    persistJournal(controls.journal, journal);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([journal.backup_root]);
    const primaryBytes = readFileSync(controls.journal);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /publish artifact topology|artifact path.*unsafe|outside.*target/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(readFileSync(controls.journal), primaryBytes);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [operationId, createPartial] of [
  ['codex', (path) => writeMode(path, 'partial file artifact\n', 0o644)],
  ['runtime', (path) => {
    mkdirSync(path, { mode: 0o700 });
    writeMode(join(path, 'partial-runtime.mjs'), 'partial directory artifact\n', 0o600);
  }],
]) {
  test(`recovery removes a safe partial ${operationId} artifact reserved by preparing_temp`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      const { controls, journal } = crashTransaction(fx, `after-publish-preparing-${operationId}`);
      const index = journal.operations.findIndex(operation => operation.id === operationId);
      const artifact = expectedPublishArtifacts(journal)[index];
      createPartial(artifact);

      const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
      assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
      assert.deepEqual(snapshot(fx.controlled), before);
      assert.equal(existsSync(artifact), false);
      assert.equal(existsSync(controls.journal), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, boundary, createUnsafe, expected] of [
  ['symlink', 'after-publish-preparing-codex', (path, fx) => symlinkSync(fx.plan.operations[0].source, path), /artifact.*unsafe|symbolic link/i],
  ['dangling symlink', 'after-publish-preparing-codex', path => symlinkSync('missing-artifact-target', path), /artifact.*unsafe|symbolic link/i],
  ['special entry', 'after-publish-preparing-codex', path => {
    const created = spawnSync('mkfifo', [path], { encoding: 'utf8' });
    assert.equal(created.status, 0, created.stderr || created.stdout);
  }, /artifact.*unsafe|unsupported type/i],
  ['wrong type', 'after-publish-preparing-codex', path => mkdirSync(path, { mode: 0o700 }), /artifact.*mismatch|wrong.*type/i],
  ['non-reserved partial', 'after-temp-codex', path => writeMode(path, 'partial outside preparing state\n', 0o600), /artifact.*mismatch/i],
]) {
  test(`recovery preserves evidence for a ${label} publish artifact`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx, boundary);
      const index = journal.operations.findIndex(operation => operation.id === 'codex');
      const artifact = expectedPublishArtifacts(journal)[index];
      if (existsSync(artifact)) rmSync(artifact, { recursive: true, force: true });
      createUnsafe(artifact, fx);
      const targetsBefore = snapshot(fx.controlled);
      const backupBefore = snapshot([journal.backup_root]);

      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), expected);
      assert.deepEqual(snapshot(fx.controlled), targetsBefore);
      assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
      assert.doesNotThrow(() => lstatSync(artifact));
      assert.equal(existsSync(controls.journal), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery refuses a mismatched publish artifact and preserves all evidence', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-temp-codex');
    const entry = journal.operations.find(operation => operation.id === 'codex');
    const artifact = join(dirname(entry.path), entry.publish_locator);
    writeMode(artifact, 'tampered publish artifact\n', entry.mode);
    const beforeRecovery = snapshot(fx.controlled);
    const errorCount = journal.errors.length;

    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /publish artifact|publish.*mismatch/i);
    assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
    assert.equal(existsSync(artifact), true);
    assert.equal(existsSync(controls.journal), true);
    assert.equal(existsSync(journal.backup_root), true);
    assert.equal(JSON.parse(readFileSync(controls.journal, 'utf8')).errors.length > errorCount, true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('snapshot construction failure removes partial full-content evidence without changing targets', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    assert.throws(
      () => applyTransaction(fx.plan, { snapshotFailpoint: 'after-snapshot-codex' }),
      /Injected snapshot failure/i,
    );
    assert.deepEqual(snapshot(fx.controlled), before);
    const controls = controlPaths(fx.taskmemHome);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, crashAt, operationId, drift] of [
  ['pending', 'before-runtime', 'runtime', path => writeMode(join(path, 'drift.txt'), 'pending drift\n')],
  ['preparing', 'after-publish-preparing-codex', 'codex', path => writeMode(path, 'preparing drift\n')],
  ['temp-ready', 'after-temp-codex', 'codex', path => writeMode(path, 'temp-ready drift\n')],
  ['target-removed', 'after-remove-codex', 'codex', path => writeMode(path, 'removed-boundary drift\n')],
  ['published', 'after-published-codex', 'codex', path => writeMode(path, 'published drift\n')],
  ['completed', 'after-codex', 'codex', path => writeMode(path, 'completed drift\n')],
]) {
  test(`recovery refuses ${label} target drift before changing targets or artifacts`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx, crashAt);
      const operation = journal.operations.find(entry => entry.id === operationId);
      const artifact = join(dirname(operation.path), operation.publish_locator);
      const artifactBefore = existsSync(artifact) ? descriptor(artifact) : null;
      drift(operation.path);
      const beforeRecovery = snapshot(fx.controlled);

      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /target.*drift|state.*differs|boundary.*invalid/i);
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.deepEqual(existsSync(artifact) ? descriptor(artifact) : null, artifactBefore);
      assert.equal(existsSync(controls.journal), true);
      assert.equal(existsSync(journal.backup_root), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery refuses rolled-back target drift before resuming rollback', () => {
  const fx = fixture();
  try {
    const { controls } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { rollbackFailpoint: 'after-rollback-hermes' },
      ),
      /rollback.*failed/i,
    );
    const journal = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const hermes = journal.operations.find(operation => operation.id === 'hermes');
    writeMode(hermes.path, 'rolled-back drift\n');
    const beforeRecovery = snapshot(fx.controlled);
    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /rolled-back target.*differs|target.*drift/i);
    assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
    assert.equal(existsSync(controls.journal), true);
    assert.equal(existsSync(journal.backup_root), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const invalidId of ['runtime:other', 'launcher:other', 'manifest:other', 'codex:', 'codex:two:parts', 'codex:Upper']) {
  test(`plan rejects non-canonical operation ID ${invalidId}`, () => {
    const fx = fixture();
    try {
      const operation = fx.plan.operations.find(entry => entry.id === phaseOfFixture(invalidId));
      operation.id = invalidId;
      assert.throws(() => applyTransaction(fx.plan), /operation identity|singleton.*identity/i);
      assert.equal(existsSync(controlPaths(fx.taskmemHome).journal), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('journal validation rejects manifest:other as a singleton identity before binding fallback', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx);
    journal.operations.find(operation => operation.id === 'manifest').id = 'manifest:other';
    persistJournal(controls.journal, journal);
    const beforeRecovery = snapshot(fx.controlled);
    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /operation.*identity|singleton.*identity/i);
    assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
    assert.equal(existsSync(controls.journal), true);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

function phaseOfFixture(id) {
  return id.split(':', 1)[0];
}

test('process death during snapshot construction is recoverable without orphaned contents', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-snapshot-codex');
    assert.equal(journal.phase, 'snapshot-preparing');
    assert.equal(journal.operations.find(operation => operation.id === 'codex').snapshot_state, 'preparing');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(journal.backup_root), true);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'cleaned-interrupted-snapshot-preparation');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(journal.backup_root), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, mutate] of [
  ['target drift', (fx, journal) => writeMode(journal.operations.find(operation => operation.id === 'hermes').path, 'snapshot phase drift\n')],
  ['unexpected backup entry', (_fx, journal) => writeMode(join(journal.backup_root, 'unexpected'), 'unexpected snapshot\n')],
]) {
  test(`snapshot-preparing recovery preserves evidence on ${label}`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx, 'after-snapshot-codex');
      mutate(fx, journal);
      const beforeRecovery = snapshot(fx.controlled);
      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /target.*drift|snapshot.*entries|unexpected.*snapshot/i);
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.equal(existsSync(controls.journal), true);
      assert.equal(existsSync(journal.backup_root), true);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('committing recovery finishes cleanup after backup deletion process death', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-commit-backup-cleanup');
    assert.equal(journal.phase, 'commit-cleanup');
    assert.equal(existsSync(journal.backup_root), false);
    for (const operation of fx.plan.operations) assert.deepEqual(descriptor(operation.target), operation.result);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'committed-interrupted-transaction');
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rolled-back recovery finishes cleanup after backup deletion process death', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, {
      failpoint: 'after-manifest',
      rollbackCrashAt: 'after-rollback-backup-cleanup',
    });
    assert.equal(journal.phase, 'rollback-cleanup');
    assert.equal(existsSync(journal.backup_root), false);
    assert.deepEqual(snapshot(fx.controlled), before);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('atomic journal interruption preserves the primary and cleans only its 0600 owned temp', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    assert.doesNotThrow(() => JSON.parse(readFileSync(controls.journal, 'utf8')));
    assert.equal(statSync(controls.journal).mode & 0o777, 0o600);
    assert.equal(statSync(journalTemp).mode & 0o777, 0o600);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(journalTemp), false);
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('recovery promotes the atomic rollback-hermes successor before resuming rollback', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls, journal } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { crashAt: 'after-journal-temp-rollback-hermes' },
      ),
      /simulated process death/i,
    );
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    assert.equal(existsSync(journalTemp), true);
    const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    assert.equal(successor.generation, primary.generation + 1);
    assert.deepEqual(descriptor(fx.plan.operations.find(operation => operation.id === 'hermes').target),
      fx.plan.operations.find(operation => operation.id === 'hermes').precondition);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(journalTemp), false);
    assert.equal(existsSync(controls.journal), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [operationId, boundary] of [
  ['runtime', 'target-removed'],
  ['runtime', 'published'],
  ['manifest', 'target-removed'],
  ['manifest', 'published'],
]) {
  test(`recovery promotes the atomic ${operationId} ${boundary} successor across nested target hashes`, () => {
    const fx = fixture();
    const before = snapshot(fx.controlled);
    try {
      const label = boundary === 'target-removed'
        ? `publish-target-removed-${operationId}`
        : `publish-published-${operationId}`;
      const { controls, journal } = crashTransaction(fx, `after-journal-temp-${label}`);
      const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
      assert.equal(existsSync(journalTemp), true);
      const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
      const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
      assert.equal(successor.generation, primary.generation + 1);

      const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
      assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
      assert.deepEqual(snapshot(fx.controlled), before);
      assert.equal(existsSync(journalTemp), false);
      assert.equal(existsSync(controls.journal), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('publish successor rejects unrelated completed-target drift before any recovery mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-journal-temp-publish-published-codex');
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    const launcher = successor.operations.find(operation => operation.id === 'launcher');
    writeMode(launcher.path, 'unrelated launcher publish drift\n', launcher.mode);
    launcher.target_state = descriptor(launcher.path);
    rebindJournal(successor);
    persistJournal(journalTemp, successor);
    const primaryBytes = readFileSync(controls.journal);
    const tempBytes = readFileSync(journalTemp);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([journal.backup_root]);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /successor.*closure|unrelated.*target|transition/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(readFileSync(controls.journal), primaryBytes);
    assert.deepEqual(readFileSync(journalTemp), tempBytes);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('rollback successor rejects unrelated completed-target drift before any recovery mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx);
    assert.throws(
      () => recoverInterruptedTransaction(
        { taskmemHome: fx.taskmemHome },
        { crashAt: 'after-journal-temp-rollback-hermes' },
      ),
      /simulated process death/i,
    );
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    const provider = successor.operations.find(operation => operation.id === 'codex');
    writeMode(provider.path, 'unrelated provider rollback drift\n', provider.mode);
    provider.target_state = descriptor(provider.path);
    rebindJournal(successor);
    persistJournal(journalTemp, successor);
    const primaryBytes = readFileSync(controls.journal);
    const tempBytes = readFileSync(journalTemp);
    const targetsBefore = snapshot(fx.controlled);
    const backupBefore = snapshot([journal.backup_root]);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /successor.*closure|unrelated.*target|transition/i,
    );
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(readFileSync(controls.journal), primaryBytes);
    assert.deepEqual(readFileSync(journalTemp), tempBytes);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, corrupt, verifyTemp] of [
  ['invalid JSON', temp => writeMode(temp, '{not-json\n'), (_temp, stat) => assert.equal(stat.isFile(), true)],
  ['wrong mode', temp => chmodSync(temp, 0o644), (_temp, stat) => assert.equal(stat.mode & 0o777, 0o644)],
  ['directory type', temp => { rmSync(temp); mkdirSync(temp, { mode: 0o700 }); }, (_temp, stat) => assert.equal(stat.isDirectory(), true)],
  ['symlink type', (temp, controls) => { rmSync(temp); symlinkSync(controls.journal, temp); }, (_temp, stat) => assert.equal(stat.isSymbolicLink(), true)],
]) {
  test(`recovery preserves primary and atomic temp for ${label}`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
      const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
      corrupt(journalTemp, controls);
      const primaryBytes = readFileSync(controls.journal);
      const beforeRecovery = snapshot(fx.controlled);

      assert.throws(
        () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
        /journal.*temp|atomic.*temp|successor/i,
      );
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.deepEqual(readFileSync(controls.journal), primaryBytes);
      assert.equal(existsSync(journalTemp), true);
      verifyTemp(journalTemp, lstatSync(journalTemp));
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery rejects a valid but statically mismatched atomic temp without mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    successor.pid += 1;
    persistJournal(journalTemp, successor);
    const primaryBytes = readFileSync(controls.journal);
    const tempBytes = readFileSync(journalTemp);
    const beforeRecovery = snapshot(fx.controlled);

    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /static.*binding|transaction.*contract|successor/i);
    assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
    assert.deepEqual(readFileSync(controls.journal), primaryBytes);
    assert.deepEqual(readFileSync(journalTemp), tempBytes);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, mutate, expected] of [
  ['non-successor generation', primary => structuredClone(primary), /generation.*successor|atomic.*successor/i],
  ['skipped generation', (primary, successor) => {
    successor.generation = primary.generation + 2;
    rebindJournal(successor);
    return successor;
  }, /generation.*successor|atomic.*successor/i],
  ['impossible phase and state transition', (_primary, successor) => {
    successor.phase = 'committing';
    successor.doctor.state = 'completed';
    for (const operation of successor.operations) {
      operation.state = 'completed';
      operation.publish_state = 'published';
      operation.target_state = { ...operation.after };
    }
    rebindJournal(successor);
    return successor;
  }, /transition|successor/i],
  ['content-bearing operation', (_primary, successor) => {
    successor.operations[0].content = 'must never be journaled';
    return successor;
  }, /content-free|journal.*content|successor/i],
  ['content-bearing journal', (_primary, successor) => {
    successor.content = 'must never be journaled';
    return successor;
  }, /content-free|journal.*content|successor/i],
]) {
  test(`recovery preserves evidence for ${label}`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
      const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
      const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
      const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
      persistJournal(journalTemp, mutate(primary, successor));
      const primaryBytes = readFileSync(controls.journal);
      const tempBytes = readFileSync(journalTemp);
      const beforeRecovery = snapshot(fx.controlled);

      assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), expected);
      assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
      assert.deepEqual(readFileSync(controls.journal), primaryBytes);
      assert.deepEqual(readFileSync(journalTemp), tempBytes);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery preserves two ambiguous atomic temp candidates without mutation', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
    const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
    const initialTemp = `${controls.journal}.tmp-initial`;
    writeMode(initialTemp, readFileSync(journalTemp), 0o600);
    const primaryBytes = readFileSync(controls.journal);
    const journalTempBytes = readFileSync(journalTemp);
    const initialTempBytes = readFileSync(initialTemp);
    const beforeRecovery = snapshot(fx.controlled);

    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /ambiguous.*temp|multiple.*temp/i);
    assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
    assert.deepEqual(readFileSync(controls.journal), primaryBytes);
    assert.deepEqual(readFileSync(journalTemp), journalTempBytes);
    assert.deepEqual(readFileSync(initialTemp), initialTempBytes);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, drift, shouldRecover] of [
  ['healthy newer primary', null, true],
  ['drifted newer primary', path => writeMode(path, 'newer primary drift\n'), false],
]) {
  test(`recovery cleans a stale older temp only after proving a ${label}`, () => {
    const fx = fixture();
    const original = snapshot(fx.controlled);
    try {
      const { controls, journal } = crashTransaction(fx, 'after-journal-temp-operation-started-codex');
      const journalTemp = `${controls.journal}.tmp-${journal.transaction_id}`;
      const older = JSON.parse(readFileSync(controls.journal, 'utf8'));
      const newer = JSON.parse(readFileSync(journalTemp, 'utf8'));
      persistJournal(controls.journal, newer);
      persistJournal(journalTemp, older);
      if (drift) drift(fx.plan.operations.find(operation => operation.id === 'codex').target);
      const primaryBytes = readFileSync(controls.journal);
      const tempBytes = readFileSync(journalTemp);
      const beforeRecovery = snapshot(fx.controlled);

      if (shouldRecover) {
        const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
        assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
        assert.deepEqual(snapshot(fx.controlled), original);
        assert.equal(existsSync(journalTemp), false);
        assert.equal(existsSync(controls.journal), false);
      } else {
        assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }), /target.*drift|state.*differs/i);
        assert.deepEqual(snapshot(fx.controlled), beforeRecovery);
        assert.deepEqual(readFileSync(controls.journal), primaryBytes);
        assert.deepEqual(readFileSync(journalTemp), tempBytes);
      }
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('initial atomic journal interruption is adopted and cleaned without an orphan backup', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashProcess(fx, 'after-journal-temp-snapshot-initial');
    const initialTemp = `${controls.journal}.tmp-initial`;
    assert.equal(existsSync(controls.journal), false);
    assert.equal(statSync(initialTemp).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'cleaned-interrupted-snapshot-preparation');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(initialTemp), false);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('read-only setup recovery inspection binds controls, snapshots, and every publish artifact', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx, 'after-publish-artifact-codex');
    const inspected = inspectInterruptedTransactionEvidence({ taskmemHome: fx.taskmemHome });
    const paths = inspected.evidence.map(item => item.path);
    assert.ok(paths.includes(controls.lock));
    assert.ok(paths.includes(controls.journal));
    assert.ok(paths.includes(journal.backup_root));
    for (const operation of journal.operations.filter(item => item.snapshot_locator !== null)) {
      assert.ok(paths.includes(join(journal.backup_root, operation.snapshot_locator)));
    }
    for (const artifact of expectedPublishArtifacts(journal)) assert.ok(paths.includes(artifact));
    assert.equal(JSON.stringify(inspected).includes('old codex user configuration'), false);

    const snapshotPath = join(journal.backup_root, journal.operations.find(item => item.id === 'codex').snapshot_locator);
    const first = JSON.stringify(inspected.evidence);
    writeMode(snapshotPath, 'snapshot drift\n', 0o600);
    assert.notEqual(JSON.stringify(inspectInterruptedTransactionEvidence({ taskmemHome: fx.taskmemHome }).evidence), first);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('setup recovery validates confirmed evidence under its acquired lock before successor promotion', () => {
  const fx = fixture();
  try {
    const { controls } = crashProcess(fx, 'after-journal-temp-operation-started-codex');
    const primaryBefore = readFileSync(controls.journal);
    const temp = readdirSync(fx.root).map(name => join(fx.root, name))
      .find(path => path.startsWith(`${controls.journal}.tmp-`));
    const tempBefore = readFileSync(temp);
    const targetsBefore = snapshot(fx.controlled);
    let called = false;
    assert.throws(() => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }, {
      validateExpectedRecoveryEvidence(evidence) {
        called = true;
        assert.ok(evidence.evidence.some(item => item.path === controls.lock));
        throw new Error('confirmed setup recovery evidence changed');
      },
    }), /confirmed setup recovery evidence changed/);
    assert.equal(called, true);
    assert.deepEqual(readFileSync(controls.journal), primaryBefore);
    assert.deepEqual(readFileSync(temp), tempBefore);
    assert.deepEqual(snapshot(fx.controlled), targetsBefore);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

for (const [label, arrange] of [
  ['regular file', ({ initialTemp }) => {
    writeMode(initialTemp, 'pre-existing initial journal temp\n', 0o640);
    return [initialTemp];
  }],
  ['live path alias', ({ fx, initialTemp }) => {
    const target = join(fx.root, 'live-journal-temp-target');
    writeMode(target, 'live alias target bytes\n', 0o640);
    symlinkSync(target, initialTemp);
    return [initialTemp, target];
  }],
  ['dangling path alias', ({ fx, initialTemp }) => {
    const target = join(fx.root, 'missing-journal-temp-target');
    symlinkSync(target, initialTemp);
    return [initialTemp, target];
  }],
  ['valid orphan candidate', ({ fx, controls, initialTemp }) => {
    crashProcess(fx, 'after-journal-temp-snapshot-initial');
    rmSync(controls.lock, { force: true });
    return [initialTemp];
  }],
]) {
  test(`fresh apply preserves a pre-existing initial journal temp ${label}`, () => {
    const fx = fixture();
    const controls = controlPaths(fx.taskmemHome);
    const initialTemp = `${controls.journal}.tmp-initial`;
    try {
      const evidencePaths = arrange({ fx, controls, initialTemp });
      const evidenceBefore = evidencePaths.map(leafEvidence);
      const targetsBefore = snapshot([...fx.controlled, fx.staged]);
      const operationParents = [...new Set(fx.plan.operations.map(operation => dirname(operation.target)))];
      const parentEntriesBefore = operationParents.map(path => ({ path, entries: readdirSync(path).sort() }));
      const rootEntriesBefore = readdirSync(fx.root).sort();

      assert.throws(
        () => applyTransaction(fx.plan),
        /journal.*temp.*recovery|recovery.*journal.*temp|interrupted.*requires recovery/i,
      );
      assert.deepEqual(evidencePaths.map(leafEvidence), evidenceBefore);
      assert.deepEqual(snapshot([...fx.controlled, fx.staged]), targetsBefore);
      assert.deepEqual(
        operationParents.map(path => ({ path, entries: readdirSync(path).sort() })),
        parentEntriesBefore,
      );
      assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
      assert.equal(existsSync(controls.journal), false);
      assert.equal(existsSync(controls.lock), false);
      assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

for (const [label, method, shouldInject] of [
  ['write failure', 'writeFileSync', ([target]) => typeof target === 'number'],
  ['close failure', 'closeSync', ([target], controls) => descriptorOwnsPath(target, controls.lock)],
  ['chmod failure', 'fchmodSync', ([target], controls) => descriptorOwnsPath(target, controls.lock)],
]) {
  test(`lock acquisition cleans only its creator-owned lock after ${label}`, () => {
    const fx = fixture();
    const controls = controlPaths(fx.taskmemHome);
    const before = snapshot([...fx.controlled, fx.staged]);
    const fs = require('node:fs');
    const original = fs[method];
    const injected = new Error(`injected lock ${label}`);
    let injectionCount = 0;
    fs[method] = (...args) => {
      if (injectionCount === 0 && shouldInject(args, controls)) {
        injectionCount += 1;
        throw injected;
      }
      return original(...args);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => applyTransaction(fx.plan), error => error === injected);
    } finally {
      fs[method] = original;
      syncBuiltinESMExports();
    }
    try {
      assert.equal(injectionCount, 1);
      assert.deepEqual(snapshot([...fx.controlled, fx.staged]), before);
      assert.deepEqual(leafEvidence(controls.lock), { path: controls.lock, type: 'absent' });
      assert.deepEqual(leafEvidence(controls.journal), { path: controls.journal, type: 'absent' });
      assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('recovery reclaims a lock left by a real child death before journal publication', () => {
  const fx = fixture();
  const before = snapshot([...fx.controlled, fx.staged]);
  try {
    const { controls } = crashProcess(fx, 'after-lock-acquired');
    const lock = JSON.parse(readFileSync(controls.lock, 'utf8'));
    assert.equal(Number.isInteger(lock.pid) && lock.pid > 0, true);
    assert.equal(lstatSync(controls.lock).mode & 0o777, 0o600);
    assert.equal(existsSync(controls.journal), false);
    assert.deepEqual(snapshot([...fx.controlled, fx.staged]), before);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.deepEqual(recovered, { ok: true, action: 'no-interrupted-transaction' });
    assert.deepEqual(leafEvidence(controls.lock), { path: controls.lock, type: 'absent' });
    assert.deepEqual(snapshot([...fx.controlled, fx.staged]), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('lock-only recovery reclaims an exact canonical dead-owner lock', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  try {
    const child = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    writeMode(controls.lock, `${JSON.stringify({ pid: child.pid })}\n`, 0o600);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.deepEqual(recovered, { ok: true, action: 'no-interrupted-transaction' });
    assert.deepEqual(leafEvidence(controls.lock), { path: controls.lock, type: 'absent' });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('lock-only recovery refuses and preserves an exact canonical live-owner lock', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  try {
    writeMode(controls.lock, `${JSON.stringify({ pid: process.pid })}\n`, 0o600);
    const before = leafEvidence(controls.lock);

    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /lock.*already active|active.*lock/i,
    );
    assert.deepEqual(leafEvidence(controls.lock), before);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('creator cleanup preserves a replacement installed after its lock write fails', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const fs = require('node:fs');
  const originalWrite = fs.writeFileSync;
  const replacement = 'replacement lock evidence\n';
  let injected = false;
  fs.writeFileSync = (target, ...args) => {
    if (!injected && typeof target === 'number') {
      injected = true;
      fs.rmSync(controls.lock, { force: true });
      originalWrite(controls.lock, replacement, { mode: 0o600 });
      throw new Error('injected write failure after lock replacement');
    }
    return originalWrite(target, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => applyTransaction(fx.plan), /injected write failure after lock replacement/);
  } finally {
    fs.writeFileSync = originalWrite;
    syncBuiltinESMExports();
  }
  try {
    assert.equal(injected, true);
    assert.equal(readFileSync(controls.lock, 'utf8'), replacement);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('descriptor chmod and close-boundary replacement preserve the replacement mode exactly', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const fs = require('node:fs');
  const originalClose = fs.closeSync;
  const replacement = 'replacement after creator descriptor close\n';
  let replaced = false;
  let injectingReplacement = false;
  fs.closeSync = (fd, ...args) => {
    if (!replaced && !injectingReplacement && descriptorOwnsPath(fd, controls.lock)) {
      injectingReplacement = true;
      try {
        const result = originalClose(fd, ...args);
        rmSync(controls.lock, { force: true });
        writeMode(controls.lock, replacement, 0o640);
        replaced = true;
        return result;
      } finally {
        injectingReplacement = false;
      }
    }
    return originalClose(fd, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => applyTransaction(fx.plan), /lock.*(changed|unsafe|identity|ownership)/i);
  } finally {
    fs.closeSync = originalClose;
    syncBuiltinESMExports();
  }
  try {
    assert.equal(replaced, true);
    assert.deepEqual(leafEvidence(controls.lock), {
      path: controls.lock,
      type: 'file',
      mode: 0o640,
      bytes: Buffer.from(replacement).toString('base64'),
    });
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('dead-owner reclaim preserves a replacement installed after canonical lock inspection', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const child = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  writeMode(controls.lock, `${JSON.stringify({ pid: child.pid })}\n`, 0o600);
  const fs = require('node:fs');
  const originalRead = fs.readFileSync;
  const replacement = 'replacement lock evidence\n';
  let replaced = false;
  fs.readFileSync = (path, ...args) => {
    const contents = originalRead(path, ...args);
    if (!replaced && (path === controls.lock || typeof path === 'number')) {
      replaced = true;
      fs.rmSync(controls.lock, { force: true });
      fs.writeFileSync(controls.lock, replacement, { mode: 0o600 });
    }
    return contents;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /lock.*(changed|unsafe|identity)/i,
    );
  } finally {
    fs.readFileSync = originalRead;
    syncBuiltinESMExports();
  }
  try {
    assert.equal(replaced, true);
    assert.equal(readFileSync(controls.lock, 'utf8'), replacement);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('normal release preserves a replacement lock instead of unlinking a different identity', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const replacement = 'replacement before normal release\n';
  let replaced = false;
  try {
    assert.throws(
      () => applyTransaction(fx.plan, {
        doctor() {
          rmSync(controls.lock, { force: true });
          writeMode(controls.lock, replacement, 0o600);
          replaced = true;
        },
      }),
      /lock.*(changed|unsafe|identity|ownership)/i,
    );
    assert.equal(replaced, true);
    assert.equal(readFileSync(controls.lock, 'utf8'), replacement);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('existing lock inspection refuses an alias swapped in after direct lstat', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const target = join(fx.root, 'inspection-race-target');
  writeMode(controls.lock, `${JSON.stringify({ pid: process.pid })}\n`, 0o600);
  writeMode(target, `${JSON.stringify({ pid: process.pid })}\n`, 0o600);
  const fs = require('node:fs');
  const originalOpen = fs.openSync;
  let swapped = false;
  fs.openSync = (path, flags, ...args) => {
    if (!swapped && path === controls.lock && typeof flags === 'number') {
      rmSync(controls.lock, { force: true });
      symlinkSync(target, controls.lock);
      swapped = true;
    }
    return originalOpen(path, flags, ...args);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
      /lock.*(unsafe|alias|symbolic|changed)/i,
    );
  } finally {
    fs.openSync = originalOpen;
    syncBuiltinESMExports();
  }
  try {
    assert.equal(swapped, true);
    assert.equal(lstatSync(controls.lock).isSymbolicLink(), true);
    assert.equal(readlinkSync(controls.lock), target);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

const invalidLockCases = [
  ['malformed JSON', ({ controls }) => {
    writeMode(controls.lock, '{not-json\n', 0o600);
    return [controls.lock];
  }],
  ['non-canonical schema', ({ controls }) => {
    writeMode(controls.lock, `${JSON.stringify({ pid: process.pid, extra: true })}\n`, 0o600);
    return [controls.lock];
  }],
  ['wrong mode', ({ controls }) => {
    writeMode(controls.lock, `${JSON.stringify({ pid: process.pid })}\n`, 0o644);
    return [controls.lock];
  }],
  ['directory', ({ controls }) => {
    mkdirSync(controls.lock, { mode: 0o700 });
    return [controls.lock];
  }],
  ['live alias', ({ fx, controls }) => {
    const target = join(fx.root, 'live-lock-target');
    writeMode(target, `${JSON.stringify({ pid: process.pid })}\n`, 0o600);
    symlinkSync(target, controls.lock);
    return [controls.lock, target];
  }],
  ['dangling alias', ({ fx, controls }) => {
    const target = join(fx.root, 'missing-lock-target');
    symlinkSync(target, controls.lock);
    return [controls.lock, target];
  }],
  ['special entry', ({ controls, withJournal, cleanups }) => {
    const made = spawnSync('mkfifo', [controls.lock], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr || made.stdout);
    if (withJournal) {
      const writer = spawn(process.execPath, [
        '-e',
        "require('node:fs').writeFileSync(process.argv[1], '{not-json\\n')",
        controls.lock,
      ], { stdio: 'ignore' });
      cleanups.push(() => writer.kill('SIGKILL'));
    }
    return [controls.lock];
  }],
];

for (const withJournal of [false, true]) {
  for (const [label, arrange] of invalidLockCases) {
    test(`recovery refuses and preserves ${label} lock ${withJournal ? 'with' : 'without'} a journal`, () => {
      const fx = fixture();
      const controls = controlPaths(fx.taskmemHome);
      const cleanups = [];
      let journal = null;
      try {
        if (withJournal) {
          ({ journal } = crashTransaction(fx));
          rmSync(controls.lock, { force: true });
        }
        const evidencePaths = arrange({ fx, controls, withJournal, cleanups });
        const evidenceBefore = evidencePaths.map(leafEvidence);
        const targetsBefore = snapshot([...fx.controlled, fx.staged]);
        const journalBefore = withJournal ? leafEvidence(controls.journal) : null;
        const backupBefore = withJournal ? snapshot([journal.backup_root]) : null;
        const artifactsBefore = withJournal ? expectedPublishArtifacts(journal).map(leafEvidence) : null;

        assert.throws(
          () => recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome }),
          /lock.*(unsafe|invalid|canonical|regular|mode|alias|symbolic)/i,
        );
        assert.deepEqual(evidencePaths.map(leafEvidence), evidenceBefore);
        assert.deepEqual(snapshot([...fx.controlled, fx.staged]), targetsBefore);
        if (withJournal) {
          assert.deepEqual(leafEvidence(controls.journal), journalBefore);
          assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
          assert.deepEqual(expectedPublishArtifacts(journal).map(leafEvidence), artifactsBefore);
        }
      } finally {
        for (const cleanup of cleanups) cleanup();
        rmSync(fx.root, { recursive: true, force: true });
      }
    });
  }
}

test('post-rename journal failure advances memory before a rollback crash publishes its successor', () => {
  const fx = fixture();
  const before = snapshot(fx.controlled);
  try {
    const { controls } = crashProcess(fx, {
      failpoint: 'after-journal-rename-operation-started-runtime',
      crashAt: 'after-journal-temp-rollback-removing-runtime',
    });
    const primary = JSON.parse(readFileSync(controls.journal, 'utf8'));
    const journalTemp = `${controls.journal}.tmp-${primary.transaction_id}`;
    const successor = JSON.parse(readFileSync(journalTemp, 'utf8'));
    assert.equal(successor.generation, primary.generation + 1);

    const recovered = recoverInterruptedTransaction({ taskmemHome: fx.taskmemHome });
    assert.equal(recovered.action, 'rolled-back-interrupted-transaction');
    assert.deepEqual(snapshot(fx.controlled), before);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(journalTemp), false);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

const preexistingJournalCases = [
  ['valid regular recovery journal', ({ controls }) => [controls.journal]],
  ['malformed regular bytes', ({ controls }) => {
    writeMode(controls.journal, '{not-json\n', 0o600);
    return [controls.journal];
  }],
  ['wrong mode', ({ controls }) => {
    chmodSync(controls.journal, 0o640);
    return [controls.journal];
  }],
  ['directory', ({ controls }) => {
    rmSync(controls.journal, { force: true });
    mkdirSync(controls.journal, { mode: 0o700 });
    const sentinel = join(controls.journal, 'evidence');
    writeMode(sentinel, 'directory journal evidence\n', 0o640);
    return [controls.journal, sentinel];
  }],
  ['live alias', ({ fx, controls, originalJournalBytes }) => {
    const target = join(fx.root, 'live-journal-target');
    writeMode(target, originalJournalBytes, 0o600);
    rmSync(controls.journal, { force: true });
    symlinkSync(target, controls.journal);
    return [controls.journal, target];
  }],
  ['dangling alias', ({ fx, controls }) => {
    const target = join(fx.root, 'missing-journal-target');
    rmSync(controls.journal, { force: true });
    symlinkSync(target, controls.journal);
    return [controls.journal, target];
  }],
  ['special entry', ({ controls }) => {
    rmSync(controls.journal, { force: true });
    const made = spawnSync('mkfifo', [controls.journal], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr || made.stdout);
    return [controls.journal];
  }],
];

for (const [label, arrange] of preexistingJournalCases) {
  test(`fresh apply preserves a pre-existing ${label} and all recovery evidence`, () => {
    const fx = fixture();
    try {
      const { controls, journal } = crashTransaction(fx);
      rmSync(controls.lock, { force: true });
      const originalJournalBytes = readFileSync(controls.journal);
      const evidencePaths = arrange({ fx, controls, journal, originalJournalBytes });
      const unrelated = join(fx.root, 'unrelated-evidence');
      writeMode(unrelated, 'unrelated bytes\n', 0o640);
      evidencePaths.push(unrelated);
      const evidenceBefore = evidencePaths.map(leafEvidence);
      const targetsBefore = snapshot([...fx.controlled, fx.staged]);
      const backupBefore = snapshot([journal.backup_root]);
      const artifacts = expectedPublishArtifacts(journal);
      const artifactsBefore = artifacts.map(leafEvidence);
      const operationParents = [...new Set(fx.plan.operations.map(operation => dirname(operation.target)))];
      const parentEntriesBefore = operationParents.map(path => ({ path, entries: readdirSync(path).sort() }));
      const rootEntriesBefore = readdirSync(fx.root).sort();

      assert.throws(
        () => applyTransaction(fx.plan),
        /interrupted.*transaction.*recovery|transaction.*requires recovery/i,
      );
      assert.deepEqual(evidencePaths.map(leafEvidence), evidenceBefore);
      assert.deepEqual(snapshot([...fx.controlled, fx.staged]), targetsBefore);
      assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
      assert.deepEqual(artifacts.map(leafEvidence), artifactsBefore);
      assert.deepEqual(
        operationParents.map(path => ({ path, entries: readdirSync(path).sort() })),
        parentEntriesBefore,
      );
      assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
      assert.equal(existsSync(controls.lock), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
}

test('fresh apply preserves a pre-existing primary journal together with its initial temp candidate', () => {
  const fx = fixture();
  try {
    const { controls, journal } = crashTransaction(fx);
    rmSync(controls.lock, { force: true });
    const initialTemp = `${controls.journal}.tmp-initial`;
    writeMode(initialTemp, 'pre-existing initial temp evidence\n', 0o640);
    const evidencePaths = [controls.journal, initialTemp];
    const evidenceBefore = evidencePaths.map(leafEvidence);
    const targetsBefore = snapshot([...fx.controlled, fx.staged]);
    const backupBefore = snapshot([journal.backup_root]);
    const artifacts = expectedPublishArtifacts(journal);
    const artifactsBefore = artifacts.map(leafEvidence);

    assert.throws(() => applyTransaction(fx.plan), /interrupted.*recovery|requires recovery/i);
    assert.deepEqual(evidencePaths.map(leafEvidence), evidenceBefore);
    assert.deepEqual(snapshot([...fx.controlled, fx.staged]), targetsBefore);
    assert.deepEqual(snapshot([journal.backup_root]), backupBefore);
    assert.deepEqual(artifacts.map(leafEvidence), artifactsBefore);
    assert.equal(existsSync(controls.lock), false);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('failure after the initial journal rename cleans only the newly owned primary evidence', () => {
  const fx = fixture();
  const controls = controlPaths(fx.taskmemHome);
  const targetsBefore = snapshot([...fx.controlled, fx.staged]);
  const operationParents = [...new Set(fx.plan.operations.map(operation => dirname(operation.target)))];
  const parentEntriesBefore = operationParents.map(path => ({ path, entries: readdirSync(path).sort() }));
  const rootEntriesBefore = readdirSync(fx.root).sort();
  try {
    assert.throws(
      () => applyTransaction(fx.plan, { failpoint: 'after-journal-rename-snapshot-initial' }),
      /Injected setup failure at after-journal-rename-snapshot-initial/,
    );
    assert.deepEqual(snapshot([...fx.controlled, fx.staged]), targetsBefore);
    assert.deepEqual(
      operationParents.map(path => ({ path, entries: readdirSync(path).sort() })),
      parentEntriesBefore,
    );
    assert.deepEqual(readdirSync(fx.root).sort(), rootEntriesBefore);
    assert.equal(existsSync(controls.journal), false);
    assert.equal(existsSync(`${controls.journal}.tmp-initial`), false);
    assert.equal(existsSync(controls.lock), false);
    assert.deepEqual(readdirSync(fx.root).filter(name => name.includes('setup-backups')), []);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
