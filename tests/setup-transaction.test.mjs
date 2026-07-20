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
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { applyTransaction, recoverInterruptedTransaction } from '../lib/setup-transaction.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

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
    plan: { kind: 'taskmem.setup-transaction', version: 1, taskmem_home: taskmemHome, operations },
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
    assert.throws(() => applyTransaction(fx.plan, { failpoint: 'after-journal-cleanup' }), /Injected/);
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
      /Injected rollback failure/,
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
