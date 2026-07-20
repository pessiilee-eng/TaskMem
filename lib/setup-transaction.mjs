import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const ORDER = Object.freeze(['runtime', 'launcher', 'codex', 'claude_code', 'hermes', 'manifest']);
const DIGEST = /^[a-f0-9]{64}$/;

function phaseOf(id) {
  return typeof id === 'string' ? id.split(':', 1)[0] : null;
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function treeHash(root) {
  const records = [];
  function visit(current) {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const entry = lstatSync(path);
      const rel = relative(root, path);
      const mode = entry.mode & 0o777;
      if (entry.isSymbolicLink()) throw new Error(`Transaction path contains a symbolic link: ${path}`);
      if (entry.isDirectory()) {
        records.push(`${rel}\0directory\0${mode.toString(8)}\0`);
        visit(path);
      } else if (entry.isFile()) records.push(`${rel}\0file\0${mode.toString(8)}\0${hash(readFileSync(path))}`);
      else throw new Error(`Transaction path contains an unsupported entry: ${path}`);
    }
  }
  visit(root);
  return hash(records.join('\n'));
}

function inspect(path) {
  if (!existsSync(path)) return { exists: false, type: 'absent', mode: null, sha256: null };
  const entry = lstatSync(path);
  if (entry.isSymbolicLink()) throw new Error(`Transaction target is a symbolic link: ${path}`);
  if (entry.isFile()) return { exists: true, type: 'file', mode: entry.mode & 0o777, sha256: hash(readFileSync(path)) };
  if (entry.isDirectory()) return { exists: true, type: 'directory', mode: entry.mode & 0o777, sha256: treeHash(path) };
  throw new Error(`Transaction target has unsupported type: ${path}`);
}

function sameState(actual, expected) {
  return actual.exists === expected.exists && actual.type === expected.type
    && actual.mode === expected.mode && actual.sha256 === expected.sha256;
}

function assertStateShape(state, label) {
  if (!state || typeof state !== 'object' || typeof state.exists !== 'boolean') throw new Error(`${label} state is incomplete`);
  if (state.exists) {
    if (!['file', 'directory'].includes(state.type) || !Number.isInteger(state.mode) || state.mode < 0 || state.mode > 0o777
      || !DIGEST.test(String(state.sha256 || ''))) throw new Error(`${label} state is invalid`);
  } else if (state.type !== 'absent' || state.mode !== null || state.sha256 !== null) throw new Error(`${label} absent state is invalid`);
}

function controlPaths(taskmemHome) {
  return {
    lock: `${taskmemHome}.setup.lock`,
    journal: `${taskmemHome}.setup-journal.json`,
  };
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== 'ESRCH'; }
}

function acquireLock(path, { recovery = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    const fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify({ pid: process.pid })}\n`);
    closeSync(fd);
    chmodSync(path, 0o600);
    return;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  if (recovery) {
    let owner = null;
    try { owner = JSON.parse(readFileSync(path, 'utf8')); } catch { /* fail closed below */ }
    if (!pidAlive(owner?.pid)) {
      rmSync(path, { force: true });
      return acquireLock(path, { recovery: false });
    }
  }
  throw new Error('TaskMem setup transaction lock is already active');
}

function releaseLock(path) {
  rmSync(path, { force: true });
}

function writeJournal(path, journal) {
  writeFileSync(path, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function validatePlan(plan) {
  if (plan?.kind !== 'taskmem.setup-transaction' || plan?.version !== 1
    || typeof plan.taskmem_home !== 'string' || !isAbsolute(plan.taskmem_home)
    || !Array.isArray(plan.operations) || !plan.operations.length) {
    throw new Error('TaskMem setup transaction plan is invalid');
  }
  const ids = plan.operations.map(operation => operation?.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !ORDER.includes(phaseOf(id)))) throw new Error('Transaction operation identity is invalid');
  const phases = ids.map(phaseOf);
  if (['runtime', 'launcher', 'manifest'].some(phase => phases.filter(value => value === phase).length !== 1)) {
    throw new Error('Transaction singleton operation identity is invalid');
  }
  const ranks = phases.map(id => ORDER.indexOf(id));
  if (ranks.some((rank, index) => index > 0 && rank < ranks[index - 1])) throw new Error('Transaction publish order is invalid');
  if (phaseOf(ids[0]) !== 'runtime' || phaseOf(ids.at(-1)) !== 'manifest') {
    throw new Error('Transaction must publish runtime first and manifest last');
  }

  const home = resolve(plan.taskmem_home);
  for (const operation of plan.operations) {
    if (!['file', 'directory'].includes(operation.kind) || typeof operation.target !== 'string' || !isAbsolute(operation.target)) {
      throw new Error(`Transaction operation ${operation.id} is invalid`);
    }
    assertStateShape(operation.precondition, `${operation.id} precondition`);
    assertStateShape(operation.result, `${operation.id} result`);
    if (!operation.result.exists || operation.result.type !== operation.kind || !Number.isInteger(operation.mode)
      || operation.mode !== operation.result.mode) throw new Error(`Transaction operation ${operation.id} result is invalid`);
    if (operation.kind === 'file') {
      if (typeof operation.content !== 'string' || hash(operation.content) !== operation.result.sha256) {
        throw new Error(`Transaction operation ${operation.id} content does not match its result`);
      }
    } else {
      if (typeof operation.source !== 'string' || !isAbsolute(operation.source)) throw new Error('Runtime source must be absolute');
      const source = inspect(operation.source);
      if (source.type !== 'directory' || !sameState(source, operation.result)) throw new Error('Runtime source does not match its result');
      if (resolve(operation.target) !== home) throw new Error('Runtime operation target differs from taskmem_home');
    }
    const parent = inspect(dirname(operation.target));
    const runtimeCreatesParent = operation.id === 'manifest' && dirname(operation.target) === home
      && plan.operations[0].id === 'runtime' && plan.operations[0].result.type === 'directory';
    if ((!parent.exists || parent.type !== 'directory') && !runtimeCreatesParent) {
      throw new Error(`Transaction operation parent is unavailable: ${operation.id}`);
    }
  }
  return home;
}

function verifyAllPreconditions(plan) {
  const actual = new Map();
  for (const operation of plan.operations) {
    const state = inspect(operation.target);
    actual.set(operation.id, state);
    if (!sameState(state, operation.precondition)) throw new Error(`Transaction precondition failed for ${operation.id}`);
  }
  return actual;
}

function verifyFinalStates(operations) {
  for (const operation of operations) {
    const expected = operation.result || operation.after;
    const actual = inspect(operation.target || operation.path);
    if (!sameState(actual, expected)) throw new Error(`Transaction recovery drift for ${operation.id}`);
  }
}

function snapshotOperations(plan, states, backupRoot) {
  return plan.operations.map((operation, index) => {
    const before = states.get(operation.id);
    const locator = before.exists ? String(index) : null;
    if (locator !== null) {
      const snapshot = join(backupRoot, locator);
      cpSync(operation.target, snapshot, { recursive: before.type === 'directory', preserveTimestamps: true });
      if (!sameState(inspect(snapshot), before)) throw new Error(`Transaction snapshot differs for ${operation.id}`);
    }
    return {
      id: operation.id,
      path: operation.target,
      type: operation.kind,
      mode: operation.mode,
      before: { ...before },
      after: { ...operation.result },
      snapshot_locator: locator,
      state: 'pending',
    };
  });
}

function publish(operation) {
  const temp = `${operation.target}.setup-publish-${process.pid}`;
  rmSync(temp, { recursive: true, force: true });
  if (operation.kind === 'directory') {
    cpSync(operation.source, temp, { recursive: true, preserveTimestamps: true });
    chmodSync(temp, operation.mode);
  } else {
    writeFileSync(temp, operation.content, { mode: operation.mode });
    chmodSync(temp, operation.mode);
  }
  rmSync(operation.target, { recursive: true, force: true });
  renameSync(temp, operation.target);
  const actual = inspect(operation.target);
  if (!sameState(actual, operation.result)) throw new Error(`Transaction publish result differs for ${operation.id}`);
}

function simulatedCrash(name) {
  const error = new Error(`Simulated process death at ${name}`);
  error.simulatedCrash = true;
  return error;
}

function failAt(name, context, key = 'failpoint', label = 'setup') {
  if (context?.crashAt === name) throw simulatedCrash(name);
  if (context?.[key] === name) throw new Error(`Injected ${label} failure at ${name}`);
}

function restoreSnapshot(entry, journal) {
  rmSync(entry.path, { recursive: true, force: true });
  if (!entry.before.exists) return;
  const snapshot = join(journal.backup_root, entry.snapshot_locator);
  if (!contained(journal.backup_root, snapshot) || !existsSync(snapshot)) throw new Error(`Rollback snapshot is unavailable for ${entry.id}`);
  cpSync(snapshot, entry.path, { recursive: entry.before.type === 'directory', preserveTimestamps: true });
  chmodSync(entry.path, entry.before.mode);
  if (!sameState(inspect(entry.path), entry.before)) throw new Error(`Rollback restoration differs for ${entry.id}`);
}

function recordError(journalPath, journal, error) {
  journal.errors.push({ phase: journal.phase, message: String(error?.message || error) });
  writeJournal(journalPath, journal);
}

function rollbackJournal(journalPath, journal, context = {}) {
  try {
    for (const entry of [...journal.operations].reverse()) {
      if (!['started', 'completed'].includes(entry.state)) continue;
      failAt(`before-rollback-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
      restoreSnapshot(entry, journal);
      entry.state = 'rolled_back';
      writeJournal(journalPath, journal);
      context.onEvent?.(`rollback:${entry.id}`);
      failAt(`after-rollback-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
    }
    failAt('before-rollback-cleanup', context, 'rollbackFailpoint', 'rollback');
    rmSync(journal.backup_root, { recursive: true, force: true });
    rmSync(journalPath, { force: true });
    failAt('after-rollback-cleanup', context, 'rollbackFailpoint', 'rollback');
  } catch (error) {
    if (existsSync(journalPath)) recordError(journalPath, journal, error);
    const wrapped = new Error(`TaskMem setup rollback failed: ${error.message}`);
    wrapped.cause = error;
    throw wrapped;
  }
}

function readRecoveryJournal(journalPath, taskmemHome) {
  const entry = lstatSync(journalPath);
  if (entry.isSymbolicLink() || !entry.isFile() || (entry.mode & 0o777) !== 0o600) {
    throw new Error('TaskMem setup recovery journal is unsafe');
  }
  let journal;
  try { journal = JSON.parse(readFileSync(journalPath, 'utf8')); }
  catch (error) { throw new Error(`TaskMem setup recovery journal is invalid: ${error.message}`); }
  if (journal?.version !== 1 || journal.taskmem_home !== taskmemHome || !['applying', 'committing'].includes(journal.phase)
    || !Array.isArray(journal.operations) || !Array.isArray(journal.errors)) throw new Error('TaskMem setup recovery journal is invalid');
  const expectedPrefix = `${taskmemHome}.setup-backups-`;
  if (typeof journal.backup_root !== 'string' || !journal.backup_root.startsWith(expectedPrefix)
    || dirname(journal.backup_root) !== dirname(taskmemHome)) throw new Error('TaskMem setup recovery snapshot path is unsafe');
  if (existsSync(journal.backup_root)) {
    const backup = lstatSync(journal.backup_root);
    if (backup.isSymbolicLink() || !backup.isDirectory() || (backup.mode & 0o777) !== 0o700) {
      throw new Error('TaskMem setup recovery snapshot root is unsafe');
    }
  }
  for (const operation of journal.operations) {
    if (!ORDER.includes(phaseOf(operation.id)) || typeof operation.path !== 'string' || !isAbsolute(operation.path)) {
      throw new Error('TaskMem setup recovery operation is invalid');
    }
    assertStateShape(operation.before, `${operation.id} recovery before`);
    assertStateShape(operation.after, `${operation.id} recovery after`);
    if (operation.snapshot_locator !== null
      && (!/^\d+$/.test(String(operation.snapshot_locator))
        || !contained(journal.backup_root, join(journal.backup_root, operation.snapshot_locator)))) {
      throw new Error('TaskMem setup recovery snapshot locator is unsafe');
    }
  }
  return journal;
}

export function applyTransaction(plan, context = {}) {
  const taskmemHome = validatePlan(plan);
  const controls = controlPaths(taskmemHome);
  acquireLock(controls.lock);
  let journal = null;
  let leaveLock = false;
  try {
    if (existsSync(controls.journal)) throw new Error('An interrupted TaskMem setup transaction requires recovery');
    const states = verifyAllPreconditions(plan);
    const transactionId = `${process.pid}-${randomBytes(6).toString('hex')}`;
    const backupRoot = `${taskmemHome}.setup-backups-${transactionId}`;
    mkdirSync(backupRoot, { mode: 0o700 });
    chmodSync(backupRoot, 0o700);
    journal = {
      version: 1,
      transaction_id: transactionId,
      pid: process.pid,
      taskmem_home: taskmemHome,
      phase: 'applying',
      backup_root: backupRoot,
      operations: snapshotOperations(plan, states, backupRoot),
      doctor: { state: 'pending' },
      errors: [],
    };
    writeJournal(controls.journal, journal);

    for (let index = 0; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index];
      const entry = journal.operations[index];
      failAt(`before-${operation.id}`, context);
      entry.state = 'started';
      writeJournal(controls.journal, journal);
      publish(operation);
      entry.state = 'completed';
      writeJournal(controls.journal, journal);
      context.onEvent?.(`publish:${operation.id}`);
      failAt(`after-${operation.id}`, context);
    }

    failAt('before-doctor', context);
    verifyFinalStates(plan.operations);
    context.doctor?.();
    journal.doctor.state = 'completed';
    writeJournal(controls.journal, journal);
    context.onEvent?.('doctor');
    failAt('after-doctor', context);

    journal.phase = 'committing';
    writeJournal(controls.journal, journal);
    failAt('before-journal-cleanup', context);
    rmSync(journal.backup_root, { recursive: true, force: true });
    rmSync(controls.journal, { force: true });
    failAt('after-journal-cleanup', context);
    return { ok: true, action: 'committed', transaction_id: transactionId };
  } catch (error) {
    if (error?.simulatedCrash) {
      leaveLock = true;
      throw error;
    }
    if (journal?.phase === 'applying' && existsSync(controls.journal)) {
      try { rollbackJournal(controls.journal, journal, context); }
      catch (rollbackError) { throw rollbackError; }
    }
    throw error;
  } finally {
    if (!leaveLock) releaseLock(controls.lock);
  }
}

export function recoverInterruptedTransaction(args = {}, _context = {}) {
  const configured = args.taskmemHome || args['taskmem-home'];
  if (typeof configured !== 'string' || !isAbsolute(configured)) throw new Error('Recovery requires an absolute taskmemHome');
  const taskmemHome = resolve(configured);
  const controls = controlPaths(taskmemHome);
  if (!existsSync(controls.journal)) return { ok: true, action: 'no-interrupted-transaction' };
  acquireLock(controls.lock, { recovery: true });
  try {
    const journal = readRecoveryJournal(controls.journal, taskmemHome);
    if (journal.phase === 'applying') {
      rollbackJournal(controls.journal, journal);
      return { ok: true, action: 'rolled-back-interrupted-transaction', transaction_id: journal.transaction_id };
    }
    try { verifyFinalStates(journal.operations); }
    catch (error) {
      recordError(controls.journal, journal, error);
      throw error;
    }
    rmSync(journal.backup_root, { recursive: true, force: true });
    rmSync(controls.journal, { force: true });
    return { ok: true, action: 'committed-interrupted-transaction', transaction_id: journal.transaction_id };
  } finally {
    releaseLock(controls.lock);
  }
}
