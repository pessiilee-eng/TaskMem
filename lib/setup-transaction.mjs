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
const OPERATION_STATES = new Set(['pending', 'started', 'completed', 'rolled_back']);
const PUBLISH_STATES = new Set(['none', 'preparing_temp', 'temp_ready', 'target_removed', 'published', 'rolled_back']);

function phaseOf(id) {
  return typeof id === 'string' ? id.split(':', 1)[0] : null;
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function operationBinding(journal, operation, index) {
  return hash(JSON.stringify({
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
  }));
}

function journalBinding(journal, operationBindings = journal.operations.map(operation => operation.operation_binding_sha256)) {
  return hash(JSON.stringify({
    version: journal.version,
    transaction_id: journal.transaction_id,
    user_root: journal.user_root,
    taskmem_home: journal.taskmem_home,
    phase: journal.phase,
    backup_root: journal.backup_root,
    operations: journal.operations.map((operation, index) => ({
      binding: operationBindings[index],
      state: operation.state,
      publish_state: operation.publish_state,
    })),
    doctor: journal.doctor,
  }));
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
  const bindings = journal.operations.map((operation, index) => operationBinding(journal, operation, index));
  for (let index = 0; index < journal.operations.length; index += 1) {
    journal.operations[index].operation_binding_sha256 = bindings[index];
  }
  journal.binding_sha256 = journalBinding(journal, bindings);
  writeFileSync(path, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function validateOperationIdentities(operations) {
  const ids = operations.map(operation => operation?.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !ORDER.includes(phaseOf(id)))) {
    throw new Error('Transaction operation identity is invalid');
  }
  const phases = ids.map(phaseOf);
  if (['runtime', 'launcher', 'manifest'].some(phase => phases.filter(value => value === phase).length !== 1)) {
    throw new Error('Transaction singleton operation identity is invalid');
  }
  const ranks = phases.map(id => ORDER.indexOf(id));
  if (ranks.some((rank, index) => index > 0 && rank < ranks[index - 1])) throw new Error('Transaction operation order is invalid');
  if (phaseOf(ids[0]) !== 'runtime' || phaseOf(ids.at(-1)) !== 'manifest') {
    throw new Error('Transaction must publish runtime first and manifest last');
  }
}

function validatePlan(plan) {
  if (plan?.kind !== 'taskmem.setup-transaction' || plan?.version !== 1
    || typeof plan.user_root !== 'string' || !isAbsolute(plan.user_root)
    || typeof plan.taskmem_home !== 'string' || !isAbsolute(plan.taskmem_home)
    || !Array.isArray(plan.operations) || !plan.operations.length) {
    throw new Error('TaskMem setup transaction plan is invalid');
  }
  validateOperationIdentities(plan.operations);

  const userRoot = resolve(plan.user_root);
  const home = resolve(plan.taskmem_home);
  if (plan.user_root !== userRoot || plan.taskmem_home !== home || !contained(userRoot, home)) {
    throw new Error('Transaction paths must be canonical and contained by user_root');
  }
  const targets = plan.operations.map(operation => typeof operation?.target === 'string' ? resolve(operation.target) : operation?.target);
  if (new Set(targets).size !== targets.length) throw new Error('Transaction operation targets must be unique');
  for (const operation of plan.operations) {
    if (!['file', 'directory'].includes(operation.kind) || typeof operation.target !== 'string' || !isAbsolute(operation.target)) {
      throw new Error(`Transaction operation ${operation.id} is invalid`);
    }
    if (resolve(operation.target) !== operation.target || !contained(userRoot, operation.target)) {
      throw new Error(`Transaction operation target is outside user_root: ${operation.id}`);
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
    if (operation.id === 'manifest' && operation.target !== join(home, '.taskmem-install.json')) {
      throw new Error('Manifest operation target differs from the canonical install manifest');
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

function publishLocator(transactionId, index) {
  return `.taskmem-setup-publish-${transactionId}-${index}`;
}

function publishArtifact(entry) {
  return join(dirname(entry.path), entry.publish_locator);
}

function snapshotOperations(plan, states, backupRoot, transactionId, context) {
  return plan.operations.map((operation, index) => {
    const before = states.get(operation.id);
    const locator = before.exists ? String(index) : null;
    if (locator !== null) {
      const snapshot = join(backupRoot, locator);
      cpSync(operation.target, snapshot, { recursive: before.type === 'directory', preserveTimestamps: true });
      if (!sameState(inspect(snapshot), before)) throw new Error(`Transaction snapshot differs for ${operation.id}`);
    }
    failAt(`after-snapshot-${operation.id}`, context, 'snapshotFailpoint', 'snapshot');
    return {
      id: operation.id,
      path: operation.target,
      type: operation.kind,
      mode: operation.mode,
      before: { ...before },
      after: { ...operation.result },
      snapshot_locator: locator,
      publish_locator: publishLocator(transactionId, index),
      state: 'pending',
      publish_state: 'none',
    };
  });
}

function publish(operation, entry, journalPath, journal, context) {
  const temp = publishArtifact(entry);
  rmSync(temp, { recursive: true, force: true });
  entry.publish_state = 'preparing_temp';
  writeJournal(journalPath, journal);
  if (operation.kind === 'directory') {
    cpSync(operation.source, temp, { recursive: true, preserveTimestamps: true });
    chmodSync(temp, operation.mode);
  } else {
    writeFileSync(temp, operation.content, { mode: operation.mode });
    chmodSync(temp, operation.mode);
  }
  if (!sameState(inspect(temp), operation.result)) throw new Error(`Transaction publish artifact differs for ${operation.id}`);
  entry.publish_state = 'temp_ready';
  writeJournal(journalPath, journal);
  failAt(`after-temp-${operation.id}`, context);
  rmSync(operation.target, { recursive: true, force: true });
  entry.publish_state = 'target_removed';
  writeJournal(journalPath, journal);
  failAt(`after-remove-${operation.id}`, context);
  renameSync(temp, operation.target);
  entry.publish_state = 'published';
  writeJournal(journalPath, journal);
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
  const snapshot = entry.before.exists ? join(journal.backup_root, entry.snapshot_locator) : null;
  if (snapshot !== null && !sameState(inspect(snapshot), entry.before)) {
    throw new Error(`Rollback snapshot differs for ${entry.id}`);
  }
  const artifact = publishArtifact(entry);
  if (existsSync(artifact)) rmSync(artifact, { recursive: true, force: true });
  rmSync(entry.path, { recursive: true, force: true });
  if (!entry.before.exists) return;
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
    validateRecoveryEvidence(journal);
    for (const entry of [...journal.operations].reverse()) {
      if (!['started', 'completed'].includes(entry.state)) continue;
      failAt(`before-rollback-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
      restoreSnapshot(entry, journal);
      entry.state = 'rolled_back';
      entry.publish_state = 'rolled_back';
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

function validateStateOrder(operations) {
  let section = 'completed';
  let started = false;
  for (const operation of operations) {
    if (!OPERATION_STATES.has(operation.state)) throw new Error('TaskMem setup recovery operation state is invalid');
    if (operation.state === 'completed') {
      if (section !== 'completed') throw new Error('TaskMem setup recovery operation state/order is invalid');
    } else if (operation.state === 'started') {
      if (section !== 'completed' || started) throw new Error('TaskMem setup recovery operation state/order is invalid');
      section = 'started';
      started = true;
    } else if (operation.state === 'rolled_back') {
      if (!['completed', 'rolled_back'].includes(section)) throw new Error('TaskMem setup recovery operation state/order is invalid');
      section = 'rolled_back';
    } else {
      section = section === 'pending' ? section : 'pending';
    }
  }
}

function validatePublishState(operation) {
  if (!OPERATION_STATES.has(operation.state)) throw new Error('TaskMem setup recovery operation state is invalid');
  if (!PUBLISH_STATES.has(operation.publish_state)) throw new Error('TaskMem setup recovery publish state is invalid');
  const allowed = {
    pending: ['none'],
    started: ['none', 'preparing_temp', 'temp_ready', 'target_removed', 'published'],
    completed: ['published'],
    rolled_back: ['rolled_back'],
  };
  if (!allowed[operation.state].includes(operation.publish_state)) {
    throw new Error('TaskMem setup recovery operation/publish state pairing is invalid');
  }
}

function validateRecoveryEvidence(journal) {
  const expectedEntries = journal.operations
    .filter(operation => operation.before.exists)
    .map(operation => operation.snapshot_locator)
    .sort();
  const actualEntries = readdirSync(journal.backup_root).sort();
  if (actualEntries.length !== expectedEntries.length
    || actualEntries.some((name, index) => name !== expectedEntries[index])) {
    throw new Error('TaskMem setup recovery snapshot entries are unexpected');
  }
  for (const operation of journal.operations) {
    if (operation.before.exists) {
      const snapshot = join(journal.backup_root, operation.snapshot_locator);
      let actual;
      try { actual = inspect(snapshot); }
      catch (error) { throw new Error(`TaskMem setup recovery snapshot is unsafe for ${operation.id}: ${error.message}`); }
      if (!sameState(actual, operation.before)) throw new Error(`TaskMem setup recovery snapshot differs for ${operation.id}`);
    }

    const artifact = publishArtifact(operation);
    let artifactState = { exists: false };
    if (existsSync(artifact)) {
      try { artifactState = inspect(artifact); }
      catch (error) { throw new Error(`TaskMem setup recovery publish artifact is unsafe for ${operation.id}: ${error.message}`); }
      if (!sameState(artifactState, operation.after)) {
        throw new Error(`TaskMem setup recovery publish artifact mismatch for ${operation.id}`);
      }
    }
    const actualTarget = inspect(operation.path);
    if (['none', 'published', 'rolled_back'].includes(operation.publish_state) && artifactState.exists) {
      throw new Error(`TaskMem setup recovery found an unexpected publish artifact for ${operation.id}`);
    }
    if (operation.publish_state === 'temp_ready' && !artifactState.exists) {
      throw new Error(`TaskMem setup recovery publish artifact is missing for ${operation.id}`);
    }
    if (operation.publish_state === 'target_removed') {
      const beforeRename = artifactState.exists && !actualTarget.exists;
      const afterRename = !artifactState.exists && sameState(actualTarget, operation.after);
      if (!beforeRename && !afterRename) throw new Error(`TaskMem setup recovery publish boundary is invalid for ${operation.id}`);
    }
    if (operation.state === 'started' && operation.publish_state === 'published' && !sameState(actualTarget, operation.after)) {
      throw new Error(`TaskMem setup recovery published target differs for ${operation.id}`);
    }
    if (operation.state === 'rolled_back' && !sameState(actualTarget, operation.before)) {
      throw new Error(`TaskMem setup recovery rolled-back target differs for ${operation.id}`);
    }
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
    || typeof journal.user_root !== 'string' || !isAbsolute(journal.user_root)
    || !Array.isArray(journal.operations) || !journal.operations.length || !Array.isArray(journal.errors)
    || !journal.doctor || !['pending', 'completed'].includes(journal.doctor.state)) {
    throw new Error('TaskMem setup recovery journal is invalid');
  }
  const userRoot = resolve(journal.user_root);
  if (journal.user_root !== userRoot || !contained(userRoot, taskmemHome)) throw new Error('TaskMem setup recovery journal path binding is invalid');
  if (typeof journal.transaction_id !== 'string' || !/^[A-Za-z0-9-]+$/.test(journal.transaction_id)) {
    throw new Error('TaskMem setup recovery transaction identity is invalid');
  }
  const expectedBackup = `${taskmemHome}.setup-backups-${journal.transaction_id}`;
  if (journal.backup_root !== expectedBackup) throw new Error('TaskMem setup recovery snapshot path is unsafe');
  if (!existsSync(journal.backup_root)) throw new Error('TaskMem setup recovery snapshot root is missing');
  const backup = lstatSync(journal.backup_root);
  if (backup.isSymbolicLink() || !backup.isDirectory() || (backup.mode & 0o777) !== 0o700) {
    throw new Error('TaskMem setup recovery snapshot root is unsafe');
  }

  try { validateOperationIdentities(journal.operations); }
  catch (error) { throw new Error(`TaskMem setup recovery operation is invalid: ${error.message}`); }
  const paths = journal.operations.map(operation => operation.path);
  if (new Set(paths).size !== paths.length) throw new Error('TaskMem setup recovery operation is invalid: duplicate target');
  validateStateOrder(journal.operations);
  const locators = [];
  for (let index = 0; index < journal.operations.length; index += 1) {
    const operation = journal.operations[index];
    if (typeof operation.path !== 'string' || !isAbsolute(operation.path) || resolve(operation.path) !== operation.path
      || !contained(userRoot, operation.path) || !['file', 'directory'].includes(operation.type)
      || !Number.isInteger(operation.mode) || operation.mode < 0 || operation.mode > 0o777) {
      throw new Error('TaskMem setup recovery operation is invalid');
    }
    if (operation.id === 'runtime' && operation.path !== taskmemHome) throw new Error('TaskMem setup recovery operation is invalid: runtime role');
    if (operation.id === 'manifest' && operation.path !== join(taskmemHome, '.taskmem-install.json')) {
      throw new Error('TaskMem setup recovery operation is invalid: manifest role');
    }
    assertStateShape(operation.before, `${operation.id} recovery before`);
    assertStateShape(operation.after, `${operation.id} recovery after`);
    if (!operation.after.exists || operation.after.type !== operation.type || operation.after.mode !== operation.mode) {
      throw new Error('TaskMem setup recovery operation is invalid: result state');
    }
    const expectedLocator = operation.before.exists ? String(index) : null;
    if (operation.snapshot_locator !== expectedLocator) throw new Error('TaskMem setup recovery snapshot pairing is invalid');
    if (operation.snapshot_locator !== null) locators.push(operation.snapshot_locator);
    if (operation.publish_locator !== publishLocator(journal.transaction_id, index)
      || !/^[A-Za-z0-9._-]+$/.test(operation.publish_locator)) {
      throw new Error('TaskMem setup recovery publish locator is invalid');
    }
    validatePublishState(operation);
  }
  if (new Set(locators).size !== locators.length) throw new Error('TaskMem setup recovery snapshot locators are not unique');
  const expectedOperationBindings = journal.operations.map((operation, index) => operationBinding(journal, operation, index));
  if (journal.operations.some((operation, index) => operation.operation_binding_sha256 !== expectedOperationBindings[index])
    || journal.binding_sha256 !== journalBinding(journal, expectedOperationBindings)) {
    throw new Error('TaskMem setup recovery journal binding is invalid');
  }
  if (journal.phase === 'committing'
    && (journal.doctor.state !== 'completed' || journal.operations.some(operation => operation.state !== 'completed'))) {
    throw new Error('TaskMem setup recovery operation state/order is invalid for committing phase');
  }
  return journal;
}

export function applyTransaction(plan, context = {}) {
  const taskmemHome = validatePlan(plan);
  const controls = controlPaths(taskmemHome);
  acquireLock(controls.lock);
  let journal = null;
  let backupRoot = null;
  let journalPublished = false;
  let leaveLock = false;
  try {
    if (existsSync(controls.journal)) throw new Error('An interrupted TaskMem setup transaction requires recovery');
    const states = verifyAllPreconditions(plan);
    const transactionId = `${process.pid}-${randomBytes(6).toString('hex')}`;
    backupRoot = `${taskmemHome}.setup-backups-${transactionId}`;
    mkdirSync(backupRoot, { mode: 0o700 });
    chmodSync(backupRoot, 0o700);
    journal = {
      version: 1,
      transaction_id: transactionId,
      pid: process.pid,
      user_root: resolve(plan.user_root),
      taskmem_home: taskmemHome,
      phase: 'applying',
      backup_root: backupRoot,
      operations: snapshotOperations(plan, states, backupRoot, transactionId, context),
      doctor: { state: 'pending' },
      errors: [],
    };
    writeJournal(controls.journal, journal);
    journalPublished = true;

    for (let index = 0; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index];
      const entry = journal.operations[index];
      failAt(`before-${operation.id}`, context);
      entry.state = 'started';
      writeJournal(controls.journal, journal);
      publish(operation, entry, controls.journal, journal, context);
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
    if (!journalPublished) {
      if (backupRoot !== null) rmSync(backupRoot, { recursive: true, force: true });
      rmSync(controls.journal, { force: true });
    } else if (journal?.phase === 'applying' && existsSync(controls.journal)) {
      try { rollbackJournal(controls.journal, journal, context); }
      catch (rollbackError) { throw rollbackError; }
    }
    throw error;
  } finally {
    if (!leaveLock) releaseLock(controls.lock);
  }
}

export function recoverInterruptedTransaction(args = {}, context = {}) {
  const configured = args.taskmemHome || args['taskmem-home'];
  if (typeof configured !== 'string' || !isAbsolute(configured)) throw new Error('Recovery requires an absolute taskmemHome');
  const taskmemHome = resolve(configured);
  const controls = controlPaths(taskmemHome);
  if (!existsSync(controls.journal)) return { ok: true, action: 'no-interrupted-transaction' };
  acquireLock(controls.lock, { recovery: true });
  try {
    const journal = readRecoveryJournal(controls.journal, taskmemHome);
    if (journal.phase === 'applying') {
      rollbackJournal(controls.journal, journal, context);
      return { ok: true, action: 'rolled-back-interrupted-transaction', transaction_id: journal.transaction_id };
    }
    try {
      validateRecoveryEvidence(journal);
      verifyFinalStates(journal.operations);
    }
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
