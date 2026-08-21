import { createHash, randomBytes } from 'node:crypto';
import {
  constants as fsConstants,
  chmodSync,
  closeSync,
  cpSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const ORDER = Object.freeze(['runtime', 'launcher', 'codex', 'claude_code', 'hermes', 'qoder', 'qoder_work', 'manifest']);
const DIGEST = /^[a-f0-9]{64}$/;
const OPERATION_STATES = new Set(['pending', 'started', 'completed', 'rolled_back']);
const PUBLISH_STATES = new Set(['none', 'preparing_temp', 'temp_ready', 'removing_target', 'target_removed', 'published', 'rolled_back']);
const ROLLBACK_STATES = new Set(['none', 'removing_target', 'target_removed', 'restoring_snapshot', 'restored']);
const ACTIVE_ROLLBACK_STATES = new Set(['removing_target', 'target_removed', 'restoring_snapshot']);
const SNAPSHOT_STATES = new Set(['absent', 'pending', 'preparing', 'complete']);
const JOURNAL_PHASES = new Set(['snapshot-preparing', 'applying', 'committing', 'commit-cleanup', 'rollback-cleanup']);
const PROVIDER_PHASES = new Set(['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work']);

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
    generation: journal.generation,
    transaction_id: journal.transaction_id,
    user_root: journal.user_root,
    taskmem_home: journal.taskmem_home,
    phase: journal.phase,
    backup_root: journal.backup_root,
    operations: journal.operations.map((operation, index) => ({
      binding: operationBindings[index],
      state: operation.state,
      publish_state: operation.publish_state,
      rollback_state: operation.rollback_state,
      snapshot_state: operation.snapshot_state,
      target_state: operation.target_state,
    })),
    doctor: journal.doctor,
  }));
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function lstatIfPresent(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function pathExists(path) {
  return lstatIfPresent(path) !== null;
}

function validateLeafIdentity(path, label) {
  const entry = lstatIfPresent(path);
  if (entry === null) return;
  if (entry.isSymbolicLink()) throw new Error(`${label} is a symbolic link: ${path}`);
  if (!entry.isFile() && !entry.isDirectory()) throw new Error(`${label} has unsupported type: ${path}`);
}

function validateAncestorChain(userRoot, parentPath, label) {
  if (!contained(userRoot, parentPath)) throw new Error(`${label}; parent is outside user_root`);
  let rootEntry;
  try { rootEntry = lstatSync(userRoot); }
  catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`${label}; user_root is unavailable: ${userRoot}`);
    throw error;
  }
  if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
    throw new Error(`${label}; user_root is not a real directory: ${userRoot}`);
  }
  const rel = relative(userRoot, parentPath);
  if (rel === '') return { parent_exists: true, first_missing: null };
  let current = userRoot;
  for (const component of rel.split(sep)) {
    current = join(current, component);
    let entry;
    try { entry = lstatSync(current); }
    catch (error) {
      if (error?.code === 'ENOENT') return { parent_exists: false, first_missing: current };
      throw error;
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(`${label}; ancestor is not a real directory: ${current}`);
    }
  }
  return { parent_exists: true, first_missing: null };
}

function treeHash(root, virtualFile = null) {
  if (virtualFile !== null && dirname(virtualFile.path) !== root) {
    throw new Error(`Transaction virtual file is not a direct child: ${virtualFile.path}`);
  }
  const records = [];
  function visit(current) {
    const names = readdirSync(current);
    if (virtualFile !== null && current === root) {
      const virtualName = basename(virtualFile.path);
      if (names.includes(virtualName)) throw new Error(`Transaction virtual file already exists: ${virtualFile.path}`);
      names.push(virtualName);
    }
    for (const name of names.sort()) {
      const path = join(current, name);
      if (current === root && name === '.runtime') {
        const entry = lstatSync(path);
        if (entry.isSymbolicLink() || !entry.isDirectory()) {
          throw new Error(`Transaction runtime receipt path is unsafe: ${path}`);
        }
        continue;
      }
      if (virtualFile !== null && path === virtualFile.path) {
        const rel = relative(root, path);
        records.push(`${rel}\0file\0${virtualFile.mode.toString(8)}\0${virtualFile.sha256}`);
        continue;
      }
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

function matchesCanonicalNestedRemovalParent(journal, active, operation, actual) {
  if (active.id !== 'manifest' || active.path !== join(journal.taskmem_home, '.taskmem-install.json')
    || active.type !== 'file' || !active.target_state.exists || active.target_state.type !== 'file'
    || operation.id !== 'runtime' || operation.path !== journal.taskmem_home || operation.type !== 'directory'
    || dirname(active.path) !== operation.path || !operation.target_state.exists
    || operation.target_state.type !== 'directory' || !actual.exists || actual.type !== 'directory'
    || actual.mode !== operation.target_state.mode) return false;
  if (inspect(active.path).exists) return false;
  return treeHash(operation.path, {
    path: active.path,
    mode: active.target_state.mode,
    sha256: active.target_state.sha256,
  }) === operation.target_state.sha256;
}

function inspect(path) {
  const entry = lstatIfPresent(path);
  if (entry === null) return { exists: false, type: 'absent', mode: null, sha256: null };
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

function sameLockStat(entry, inspected) {
  return entry !== null && entry.isFile() && !entry.isSymbolicLink()
    && entry.dev === inspected.dev && entry.ino === inspected.ino
    && (entry.mode & 0o777) === inspected.mode;
}

function lockMatchesInspection(path, inspected, { requireBytes = true } = {}) {
  if (!sameLockStat(lstatIfPresent(path), inspected)) return false;
  let fd = null;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0));
    if (!sameLockStat(fstatSync(fd), inspected)) return false;
    if (requireBytes && readFileSync(fd, 'utf8') !== inspected.bytes) return false;
    return sameLockStat(lstatIfPresent(path), inspected);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* a failed comparison must not mutate the entry */ }
    }
  }
}

function inspectLockOwner(path) {
  const entry = lstatIfPresent(path);
  if (entry === null) throw new Error('TaskMem setup transaction lock is unsafe because it disappeared during inspection');
  if (entry.isSymbolicLink()) throw new Error('TaskMem setup transaction lock is unsafe because aliases are forbidden');
  if (!entry.isFile()) throw new Error('TaskMem setup transaction lock is unsafe because it is not a regular file');
  if ((entry.mode & 0o777) !== 0o600) throw new Error('TaskMem setup transaction lock is unsafe because its mode is not 0600');

  let fd = null;
  let bytes;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0) | (fsConstants.O_NONBLOCK || 0));
    const opened = fstatSync(fd);
    if (!sameLockStat(opened, { dev: entry.dev, ino: entry.ino, mode: entry.mode & 0o777 })) {
      throw new Error('TaskMem setup transaction lock is unsafe because it changed during inspection');
    }
    bytes = readFileSync(fd, 'utf8');
  } catch (error) {
    if (/^TaskMem setup transaction lock/.test(String(error?.message || ''))) throw error;
    throw new Error(`TaskMem setup transaction lock is unsafe to open: ${error?.code || error?.message || error}`);
  } finally {
    if (fd !== null) closeSync(fd);
  }
  let owner;
  try { owner = JSON.parse(bytes); }
  catch { throw new Error('TaskMem setup transaction lock is invalid JSON'); }
  if (owner === null || typeof owner !== 'object' || Array.isArray(owner)
    || Object.keys(owner).length !== 1 || !Object.hasOwn(owner, 'pid')
    || !Number.isInteger(owner.pid) || owner.pid <= 0
    || bytes !== `${JSON.stringify({ pid: owner.pid })}\n`) {
    throw new Error('TaskMem setup transaction lock is not canonical {pid} JSON');
  }
  return {
    pid: owner.pid,
    dev: entry.dev,
    ino: entry.ino,
    mode: entry.mode & 0o777,
    bytes,
  };
}

function acquireLock(path, { recovery = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  let fd = null;
  let created = false;
  let createdIdentity = null;
  let lockWritten = false;
  try {
    fd = openSync(path, 'wx', 0o600);
    created = true;
    const opened = fstatSync(fd);
    createdIdentity = { dev: opened.dev, ino: opened.ino, mode: opened.mode & 0o777 };
    const bytes = `${JSON.stringify({ pid: process.pid })}\n`;
    writeFileSync(fd, bytes);
    lockWritten = true;
    createdIdentity.bytes = bytes;
    fchmodSync(fd, 0o600);
    createdIdentity.mode = 0o600;
    closeSync(fd);
    fd = null;
    if (!lockMatchesInspection(path, createdIdentity)) {
      throw new Error('TaskMem setup transaction lock is unsafe because it changed during acquisition');
    }
    return { ...createdIdentity };
  } catch (error) {
    if (created) {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* preserve the acquisition error */ }
      }
      try {
        if (createdIdentity !== null && lockMatchesInspection(path, createdIdentity, { requireBytes: lockWritten })) {
          rmSync(path, { force: true });
        }
      } catch { /* preserve the acquisition error */ }
      throw error;
    }
    if (error?.code !== 'EEXIST') throw error;
  }
  const owner = inspectLockOwner(path);
  if (recovery) {
    if (!pidAlive(owner.pid)) {
      if (!lockMatchesInspection(path, owner)) {
        throw new Error('TaskMem setup transaction lock is unsafe because it changed after inspection');
      }
      rmSync(path, { force: true });
      return acquireLock(path, { recovery: false });
    }
  }
  throw new Error('TaskMem setup transaction lock is already active');
}

function releaseLock(path, ownership) {
  if (!lockMatchesInspection(path, ownership)) {
    throw new Error('TaskMem setup transaction lock ownership changed before release');
  }
  rmSync(path, { force: true });
}

function journalTempPath(path, journal, label = 'update') {
  return label === 'snapshot-initial' ? `${path}.tmp-initial` : `${path}.tmp-${journal.transaction_id}`;
}

function writeJournal(path, journal, context = {}, label = 'update', ownership = null) {
  const candidate = JSON.parse(JSON.stringify(journal));
  candidate.generation = Number.isInteger(journal.generation) ? journal.generation + 1 : 0;
  const bindings = candidate.operations.map((operation, index) => operationBinding(candidate, operation, index));
  for (let index = 0; index < candidate.operations.length; index += 1) {
    candidate.operations[index].operation_binding_sha256 = bindings[index];
  }
  candidate.binding_sha256 = journalBinding(candidate, bindings);
  const temp = journalTempPath(path, journal, label);
  let fd = null;
  let tempCreated = false;
  try {
    fd = openSync(temp, 'wx', 0o600);
    tempCreated = true;
    writeFileSync(fd, `${JSON.stringify(candidate, null, 2)}\n`);
    closeSync(fd);
    fd = null;
    chmodSync(temp, 0o600);
    failAt(`after-journal-temp-${label}`, context);
    renameSync(temp, path);
    if (ownership !== null) ownership.primaryPublished = true;
    journal.generation = candidate.generation;
    journal.binding_sha256 = candidate.binding_sha256;
    for (let index = 0; index < journal.operations.length; index += 1) {
      journal.operations[index].operation_binding_sha256 = bindings[index];
    }
    failAt(`after-journal-rename-${label}`, context);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    if (tempCreated && !error?.simulatedCrash) rmSync(temp, { force: true });
    throw error;
  }
}

function validateOperationIdentities(operations) {
  const ids = operations.map(operation => operation?.id);
  const canonical = id => {
    if (['runtime', 'launcher', 'manifest'].includes(id)) return true;
    if (typeof id !== 'string') return false;
    const match = /^(codex|claude_code|hermes|qoder|qoder_work)(?::([a-z0-9][a-z0-9._-]*))?$/.exec(id);
    return match !== null && PROVIDER_PHASES.has(match[1]);
  };
  if (new Set(ids).size !== ids.length || ids.some(id => !canonical(id))) {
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
      if (typeof operation.source !== 'string' || !isAbsolute(operation.source)) throw new Error('Directory source must be absolute');
      const source = inspect(operation.source);
      if (source.type !== 'directory' || !sameState(source, operation.result)) throw new Error('Directory source does not match its result');
      const runtimeDirectory = operation.id === 'runtime' && resolve(operation.target) === home;
      const qoderWorkRuntime = dirname(dirname(dirname(operation.source)));
      const qoderWorkStage = dirname(qoderWorkRuntime);
      const qoderWorkStagePattern = new RegExp(`^${basename(home).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.setup-stage-[1-9][0-9]*-[a-f0-9]{24}$`);
      const qoderWorkSkillDirectory = operation.id === 'qoder_work'
        && basename(operation.target) === 'taskmem'
        && basename(dirname(operation.target)) === 'skills'
        && operation.source === join(qoderWorkRuntime, 'templates', 'integrations', 'qoder-work')
        && dirname(qoderWorkStage) === dirname(home)
        && qoderWorkStagePattern.test(basename(qoderWorkStage));
      if (!runtimeDirectory && !qoderWorkSkillDirectory) {
        throw new Error('Directory operation is not a canonical managed target');
      }
    }
    if (operation.id === 'manifest' && operation.target !== join(home, '.taskmem-install.json')) {
      throw new Error('Manifest operation target differs from the canonical install manifest');
    }
    const runtimeCreatesParent = operation.id === 'manifest' && dirname(operation.target) === home
      && plan.operations[0].id === 'runtime' && plan.operations[0].result.type === 'directory';
    const parentPath = dirname(operation.target);
    const parentChain = validateAncestorChain(userRoot, parentPath, `Transaction operation parent is unavailable: ${operation.id}`);
    if (!parentChain.parent_exists && !runtimeCreatesParent) {
      throw new Error(`Transaction operation parent is unavailable: ${operation.id}`);
    }
  }
  for (const operation of plan.operations) {
    validateLeafIdentity(operation.target, `Transaction target for ${operation.id}`);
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

function operationPath(operation) {
  return operation.path ?? operation.target;
}

function publishArtifacts(operations, userRoot) {
  const paths = operations.map(operationPath);
  const artifacts = operations.map((operation, index) => {
    const enclosing = paths.filter(path => contained(path, paths[index]));
    const outermost = enclosing.find(path => enclosing.every(candidate => contained(path, candidate)));
    if (outermost === undefined) throw new Error(`Transaction publish artifact topology is invalid for ${operation.id}`);
    return join(dirname(outermost), operation.publish_locator);
  });
  if (new Set(artifacts).size !== artifacts.length) throw new Error('Transaction publish artifact paths must be unique');
  for (let index = 0; index < artifacts.length; index += 1) {
    const artifact = artifacts[index];
    if (resolve(artifact) !== artifact || !contained(userRoot, artifact)
      || paths.some(path => contained(path, artifact))) {
      throw new Error(`Transaction publish artifact path is unsafe for ${operations[index].id}`);
    }
  }
  return artifacts;
}

function publishArtifact(journal, entry) {
  const index = journal.operations.indexOf(entry);
  if (index < 0) throw new Error(`Transaction publish artifact operation is unknown: ${entry.id}`);
  return publishArtifacts(journal.operations, journal.user_root)[index];
}

function journalOperations(plan, states, transactionId) {
  return plan.operations.map((operation, index) => {
    const before = states.get(operation.id);
    const locator = before.exists ? String(index) : null;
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
      rollback_state: 'none',
      snapshot_state: before.exists ? 'pending' : 'absent',
      target_state: { ...before },
    };
  });
}

function operationPathClosure(journal, current) {
  const indexes = new Set();
  for (let index = 0; index < journal.operations.length; index += 1) {
    const path = journal.operations[index].path;
    if (contained(current.path, path) || contained(path, current.path)) indexes.add(index);
  }
  return indexes;
}

function refreshTargetStates(journal, current) {
  for (const index of operationPathClosure(journal, current)) {
    const operation = journal.operations[index];
    operation.target_state = inspect(operation.path);
  }
}

function prepareSnapshots(plan, journalPath, journal, context) {
  for (let index = 0; index < plan.operations.length; index += 1) {
    const operation = plan.operations[index];
    const entry = journal.operations[index];
    if (!entry.before.exists) continue;
    entry.snapshot_state = 'preparing';
    writeJournal(journalPath, journal, context, `snapshot-preparing-${operation.id}`);
    const snapshot = join(journal.backup_root, entry.snapshot_locator);
    cpSync(operation.target, snapshot, { recursive: entry.before.type === 'directory', preserveTimestamps: true });
    if (!sameState(inspect(snapshot), entry.before)) throw new Error(`Transaction snapshot differs for ${operation.id}`);
    failAt(`after-snapshot-${operation.id}`, context, 'snapshotFailpoint', 'snapshot');
    entry.snapshot_state = 'complete';
    writeJournal(journalPath, journal, context, `snapshot-complete-${operation.id}`);
  }
}

function publish(operation, entry, journalPath, journal, context) {
  const temp = publishArtifact(journal, entry);
  if (pathExists(temp)) throw new Error(`Transaction publish artifact already exists for ${operation.id}`);
  entry.publish_state = 'preparing_temp';
  writeJournal(journalPath, journal, context, `publish-preparing-${operation.id}`);
  failAt(`after-publish-preparing-${operation.id}`, context);
  if (operation.kind === 'directory') {
    cpSync(operation.source, temp, {
      recursive: true,
      preserveTimestamps: true,
      errorOnExist: true,
      force: false,
    });
    chmodSync(temp, operation.mode);
  } else {
    writeFileSync(temp, operation.content, { mode: operation.mode, flag: 'wx' });
    chmodSync(temp, operation.mode);
  }
  if (!sameState(inspect(temp), operation.result)) throw new Error(`Transaction publish artifact differs for ${operation.id}`);
  failAt(`after-publish-artifact-${operation.id}`, context);
  entry.publish_state = 'temp_ready';
  writeJournal(journalPath, journal, context, `publish-temp-ready-${operation.id}`);
  failAt(`after-temp-${operation.id}`, context);
  entry.publish_state = 'removing_target';
  writeJournal(journalPath, journal, context, `publish-removing-${operation.id}`);
  rmSync(operation.target, { recursive: true, force: true });
  failAt(`after-publish-target-remove-${operation.id}`, context);
  entry.publish_state = 'target_removed';
  refreshTargetStates(journal, entry);
  writeJournal(journalPath, journal, context, `publish-target-removed-${operation.id}`);
  failAt(`after-remove-${operation.id}`, context);
  renameSync(temp, operation.target);
  entry.publish_state = 'published';
  refreshTargetStates(journal, entry);
  writeJournal(journalPath, journal, context, `publish-published-${operation.id}`);
  failAt(`after-published-${operation.id}`, context);
  const actual = inspect(operation.target);
  if (!sameState(actual, operation.result)) throw new Error(`Transaction publish result differs for ${operation.id}`);
}

function simulatedCrash(name) {
  const error = new Error(`Simulated process death at ${name}`);
  error.simulatedCrash = true;
  return error;
}

function failAt(name, context, key = 'failpoint', label = 'setup') {
  const scopedCrashKey = key === 'failpoint' ? 'crashAt' : key.replace(/Failpoint$/, 'CrashAt');
  if (context?.crashAt === name || context?.[scopedCrashKey] === name) throw simulatedCrash(name);
  if (context?.[key] === name) throw new Error(`Injected ${label} failure at ${name}`);
}

function rollbackOperation(journalPath, entry, journal, context) {
  const snapshot = entry.before.exists ? join(journal.backup_root, entry.snapshot_locator) : null;
  if (snapshot !== null && !sameState(inspect(snapshot), entry.before)) {
    throw new Error(`Rollback snapshot differs for ${entry.id}`);
  }
  const artifact = publishArtifact(journal, entry);
  if (entry.rollback_state === 'none') {
    entry.rollback_state = 'removing_target';
    writeJournal(journalPath, journal, context, `rollback-removing-${entry.id}`);
    failAt(`after-rollback-removing-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
  }
  if (entry.rollback_state === 'removing_target') {
    if (pathExists(artifact)) rmSync(artifact, { recursive: true, force: true });
    failAt(`after-rollback-artifact-remove-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
    rmSync(entry.path, { recursive: true, force: true });
    failAt(`after-rollback-target-remove-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
    entry.rollback_state = 'target_removed';
    refreshTargetStates(journal, entry);
    writeJournal(journalPath, journal, context, `rollback-target-removed-${entry.id}`);
    failAt(`after-rollback-target-removed-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
  }
  if (entry.rollback_state === 'target_removed' && entry.before.exists) {
    entry.rollback_state = 'restoring_snapshot';
    writeJournal(journalPath, journal, context, `rollback-restoring-${entry.id}`);
    failAt(`after-rollback-restoring-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
  }
  if (entry.rollback_state === 'restoring_snapshot') {
    rmSync(entry.path, { recursive: true, force: true });
    cpSync(snapshot, entry.path, { recursive: entry.before.type === 'directory', preserveTimestamps: true });
    chmodSync(entry.path, entry.before.mode);
    failAt(`after-rollback-copy-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
    if (!sameState(inspect(entry.path), entry.before)) throw new Error(`Rollback restoration differs for ${entry.id}`);
  }
  entry.state = 'rolled_back';
  entry.publish_state = 'rolled_back';
  entry.rollback_state = 'restored';
  refreshTargetStates(journal, entry);
  writeJournal(journalPath, journal, context, `rollback-${entry.id}`);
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
      rollbackOperation(journalPath, entry, journal, context);
      context.onEvent?.(`rollback:${entry.id}`);
      failAt(`after-rollback-${entry.id}`, context, 'rollbackFailpoint', 'rollback');
    }
    failAt('before-rollback-cleanup', context, 'rollbackFailpoint', 'rollback');
    for (const entry of journal.operations) {
      if (!sameState(entry.target_state, entry.before)) throw new Error(`Rollback target drift for ${entry.id}`);
    }
    journal.phase = 'rollback-cleanup';
    writeJournal(journalPath, journal, context, 'rollback-cleanup');
    rmSync(journal.backup_root, { recursive: true, force: true });
    failAt('after-rollback-backup-cleanup', context, 'rollbackFailpoint', 'rollback');
    rmSync(journalPath, { force: true });
  } catch (error) {
    if (error?.simulatedCrash) throw error;
    if (pathExists(journalPath)) recordError(journalPath, journal, error);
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
  const activeRollbackIndexes = operations
    .map((operation, index) => ACTIVE_ROLLBACK_STATES.has(operation.rollback_state) ? index : -1)
    .filter(index => index >= 0);
  if (activeRollbackIndexes.length > 1
    || (activeRollbackIndexes.length === 1
      && operations.slice(activeRollbackIndexes[0] + 1).some(operation => ['started', 'completed'].includes(operation.state)))) {
    throw new Error('TaskMem setup recovery rollback state/order is invalid');
  }
}

function validatePublishState(operation) {
  if (!OPERATION_STATES.has(operation.state)) throw new Error('TaskMem setup recovery operation state is invalid');
  if (!PUBLISH_STATES.has(operation.publish_state)) throw new Error('TaskMem setup recovery publish state is invalid');
  if (!ROLLBACK_STATES.has(operation.rollback_state)) throw new Error('TaskMem setup recovery rollback state is invalid');
  const allowed = {
    pending: ['none'],
    started: ['none', 'preparing_temp', 'temp_ready', 'removing_target', 'target_removed', 'published'],
    completed: ['published'],
    rolled_back: ['rolled_back'],
  };
  if (!allowed[operation.state].includes(operation.publish_state)) {
    throw new Error('TaskMem setup recovery operation/publish state pairing is invalid');
  }
  const rollbackAllowed = operation.state === 'pending'
    ? operation.rollback_state === 'none'
    : operation.state === 'rolled_back'
      ? operation.rollback_state === 'restored'
      : ['none', 'removing_target', 'target_removed', 'restoring_snapshot'].includes(operation.rollback_state);
  if (!rollbackAllowed) throw new Error('TaskMem setup recovery operation/rollback state pairing is invalid');
  if (operation.rollback_state === 'restoring_snapshot' && !operation.before.exists) {
    throw new Error('TaskMem setup recovery rollback restoration state is invalid');
  }
}

function validateRecoveryEvidence(journal) {
  const backupExists = pathExists(journal.backup_root);
  const cleanupPhase = ['commit-cleanup', 'rollback-cleanup'].includes(journal.phase);
  const emptySnapshotPreparation = journal.phase === 'snapshot-preparing'
    && journal.operations.every(operation => ['pending', 'absent'].includes(operation.snapshot_state));
  if (!backupExists && !cleanupPhase && !emptySnapshotPreparation) {
    throw new Error('TaskMem setup recovery snapshot root is missing');
  }
  if (backupExists) {
    const backup = lstatSync(journal.backup_root);
    if (backup.isSymbolicLink() || !backup.isDirectory() || (backup.mode & 0o777) !== 0o700) {
      throw new Error('TaskMem setup recovery snapshot root is unsafe');
    }
    const expectedEntries = journal.operations
      .filter(operation => operation.snapshot_state === 'complete'
        || (operation.snapshot_state === 'preparing' && pathExists(join(journal.backup_root, operation.snapshot_locator))))
      .map(operation => operation.snapshot_locator)
      .sort();
    const actualEntries = readdirSync(journal.backup_root).sort();
    if (actualEntries.length !== expectedEntries.length
      || actualEntries.some((name, index) => name !== expectedEntries[index])) {
      throw new Error('TaskMem setup recovery snapshot entries are unexpected');
    }
  }
  const activeRollbackIndex = journal.operations.findIndex(operation => ACTIVE_ROLLBACK_STATES.has(operation.rollback_state));
  const activeRollback = activeRollbackIndex >= 0 ? journal.operations[activeRollbackIndex] : null;
  const rollbackClosure = activeRollback === null ? new Set() : operationPathClosure(journal, activeRollback);
  const activeForwardIndex = journal.operations.findIndex(operation => operation.rollback_state === 'none'
    && operation.publish_state === 'removing_target');
  const activeForward = activeForwardIndex >= 0 ? journal.operations[activeForwardIndex] : null;
  const activeForwardTarget = activeForward === null ? null : inspect(activeForward.path);
  for (let operationIndex = 0; operationIndex < journal.operations.length; operationIndex += 1) {
    const operation = journal.operations[operationIndex];
    if (backupExists && operation.snapshot_state === 'complete') {
      const snapshot = join(journal.backup_root, operation.snapshot_locator);
      let actual;
      try { actual = inspect(snapshot); }
      catch (error) { throw new Error(`TaskMem setup recovery snapshot is unsafe for ${operation.id}: ${error.message}`); }
      if (!sameState(actual, operation.before)) throw new Error(`TaskMem setup recovery snapshot differs for ${operation.id}`);
    }
    if (backupExists && operation.snapshot_state === 'preparing') {
      const snapshot = join(journal.backup_root, operation.snapshot_locator);
      if (pathExists(snapshot)) {
        const partial = lstatSync(snapshot);
        if (partial.isSymbolicLink() || (!partial.isFile() && !partial.isDirectory())) {
          throw new Error(`TaskMem setup recovery preparing snapshot is unsafe for ${operation.id}`);
        }
      }
    }
    if (['target_removed', 'restoring_snapshot'].includes(operation.rollback_state)
      && operation.target_state.exists) {
      throw new Error(`TaskMem setup recovery rollback target state is invalid for ${operation.id}`);
    }
    if (operation.rollback_state === 'restored' && !rollbackClosure.has(operationIndex)
      && !sameState(operation.target_state, operation.before)) {
      throw new Error(`TaskMem setup recovery rolled-back target state differs for ${operation.id}`);
    }

    const artifact = publishArtifact(journal, operation);
    let artifactState = { exists: false };
    if (pathExists(artifact)) {
      try { artifactState = inspect(artifact); }
      catch (error) { throw new Error(`TaskMem setup recovery publish artifact is unsafe for ${operation.id}: ${error.message}`); }
      const partialArtifactAllowed = (operation.publish_state === 'preparing_temp' && operation.rollback_state === 'none')
        || operation.rollback_state === 'removing_target';
      if (!sameState(artifactState, operation.after)
        && (!partialArtifactAllowed || artifactState.type !== operation.after.type)) {
        throw new Error(`TaskMem setup recovery publish artifact mismatch for ${operation.id}`);
      }
    }
    const actualTarget = inspect(operation.path);
    const targetMatchesRecorded = sameState(actualTarget, operation.target_state);
    if (operation.rollback_state === 'none') {
      if (['none', 'published', 'rolled_back'].includes(operation.publish_state) && artifactState.exists) {
        throw new Error(`TaskMem setup recovery found an unexpected publish artifact for ${operation.id}`);
      }
      if (operation.publish_state === 'temp_ready' && !artifactState.exists) {
        throw new Error(`TaskMem setup recovery publish artifact is missing for ${operation.id}`);
      }
      if (operation.publish_state === 'removing_target') {
        if (!artifactState.exists || (!sameState(actualTarget, operation.target_state) && actualTarget.exists)) {
          throw new Error(`TaskMem setup recovery target boundary is invalid for ${operation.id}`);
        }
      }
    } else if (operation.rollback_state !== 'removing_target' && artifactState.exists) {
      throw new Error(`TaskMem setup recovery found an unexpected rollback artifact for ${operation.id}`);
    }
    const rollbackRemovingTarget = rollbackClosure.has(operationIndex)
      && activeRollback?.rollback_state === 'removing_target';
    const rollbackRestoringSnapshot = rollbackClosure.has(operationIndex)
      && activeRollback?.rollback_state === 'restoring_snapshot';
    if (rollbackRemovingTarget) {
      const physicalRemovalMayReachTarget = contained(activeRollback.path, operation.path);
      const canonicalNestedParent = matchesCanonicalNestedRemovalParent(
        journal,
        activeRollback,
        operation,
        actualTarget,
      );
      if (!targetMatchesRecorded && !(physicalRemovalMayReachTarget && !actualTarget.exists)
        && !canonicalNestedParent) {
        throw new Error(`TaskMem setup recovery rollback target drift: state differs for ${operation.id}`);
      }
    } else if (rollbackRestoringSnapshot) {
      // An interrupted cpSync may leave a partial object; this exception is bounded by the durable
      // restoring state and the active operation's exact nested path closure.
      if (actualTarget.exists && actualTarget.type !== operation.type) {
        throw new Error(`TaskMem setup recovery rollback target type differs for ${operation.id}`);
      }
    } else if (activeForward !== null) {
      // A directory removal can make journaled descendants disappear before the boundary is
      // recorded. Bound that exception to the one active operation's actual path closure.
      const activeWasPhysicallyRemoved = !activeForwardTarget.exists;
      const physicalRemovalMayReachTarget = contained(activeForward.path, operation.path);
      const canonicalNestedParent = activeWasPhysicallyRemoved
        && matchesCanonicalNestedRemovalParent(journal, activeForward, operation, actualTarget);
      if (!targetMatchesRecorded
        && !(activeWasPhysicallyRemoved && physicalRemovalMayReachTarget && !actualTarget.exists)
        && !canonicalNestedParent) {
        throw new Error(`TaskMem setup recovery forward target drift: state differs for ${operation.id}`);
      }
    } else if (operation.rollback_state === 'none' && operation.publish_state === 'target_removed') {
      const beforeRename = artifactState.exists && !actualTarget.exists;
      const afterRename = !artifactState.exists && sameState(actualTarget, operation.after);
      if (!beforeRename && !afterRename) throw new Error(`TaskMem setup recovery publish boundary is invalid for ${operation.id}`);
    } else if (!targetMatchesRecorded) {
      throw new Error(`TaskMem setup recovery target drift: state differs for ${operation.id}`);
    }
    if (journal.phase === 'snapshot-preparing' && !sameState(operation.target_state, operation.before)) {
      throw new Error(`TaskMem setup recovery snapshot-phase target drift for ${operation.id}`);
    }
    if (journal.phase === 'commit-cleanup' && !sameState(operation.target_state, operation.after)) {
      throw new Error(`TaskMem setup recovery committed target drift for ${operation.id}`);
    }
    if (journal.phase === 'rollback-cleanup' && !sameState(operation.target_state, operation.before)) {
      throw new Error(`TaskMem setup recovery rolled-back target drift for ${operation.id}`);
    }
  }
}

function validateJournalStructure(journal, taskmemHome) {
  const allowedJournalKeys = new Set([
    'version', 'generation', 'transaction_id', 'pid', 'user_root', 'taskmem_home', 'phase',
    'backup_root', 'operations', 'doctor', 'errors', 'binding_sha256',
  ]);
  if (journal && typeof journal === 'object' && Object.keys(journal).some(key => !allowedJournalKeys.has(key))) {
    throw new Error('TaskMem setup recovery journal violates the content-free schema');
  }
  if (journal?.version !== 1 || !Number.isInteger(journal.generation) || journal.generation < 0
    || journal.taskmem_home !== taskmemHome || !JOURNAL_PHASES.has(journal.phase)
    || !Number.isInteger(journal.pid) || journal.pid <= 0
    || typeof journal.user_root !== 'string' || !isAbsolute(journal.user_root)
    || !Array.isArray(journal.operations) || !journal.operations.length || !Array.isArray(journal.errors)
    || !journal.doctor || Object.keys(journal.doctor).length !== 1
    || !['pending', 'completed'].includes(journal.doctor.state)) {
    throw new Error('TaskMem setup recovery journal is invalid');
  }
  const userRoot = resolve(journal.user_root);
  if (journal.user_root !== userRoot || !contained(userRoot, taskmemHome)) throw new Error('TaskMem setup recovery journal path binding is invalid');
  if (typeof journal.transaction_id !== 'string' || !/^[A-Za-z0-9-]+$/.test(journal.transaction_id)) {
    throw new Error('TaskMem setup recovery transaction identity is invalid');
  }
  const expectedBackup = `${taskmemHome}.setup-backups-${journal.transaction_id}`;
  if (journal.backup_root !== expectedBackup) throw new Error('TaskMem setup recovery snapshot path is unsafe');
  if (journal.errors.some(error => !error || typeof error !== 'object'
    || Object.keys(error).some(key => !['phase', 'message'].includes(key))
    || typeof error.phase !== 'string' || typeof error.message !== 'string')) {
    throw new Error('TaskMem setup recovery journal errors are invalid');
  }

  try { validateOperationIdentities(journal.operations); }
  catch (error) { throw new Error(`TaskMem setup recovery operation is invalid: ${error.message}`); }
  const paths = journal.operations.map(operation => operation.path);
  if (new Set(paths).size !== paths.length) throw new Error('TaskMem setup recovery operation is invalid: duplicate target');
  validateStateOrder(journal.operations);
  const allowedOperationKeys = new Set([
    'id', 'path', 'type', 'mode', 'before', 'after', 'snapshot_locator', 'publish_locator',
    'state', 'publish_state', 'rollback_state', 'snapshot_state', 'target_state', 'operation_binding_sha256',
  ]);
  const locators = [];
  for (let index = 0; index < journal.operations.length; index += 1) {
    const operation = journal.operations[index];
    if (Object.keys(operation).some(key => !allowedOperationKeys.has(key))) {
      throw new Error('TaskMem setup recovery journal operation violates the content-free schema');
    }
    if (typeof operation.path !== 'string' || !isAbsolute(operation.path) || resolve(operation.path) !== operation.path
      || !contained(userRoot, operation.path) || !['file', 'directory'].includes(operation.type)
      || !Number.isInteger(operation.mode) || operation.mode < 0 || operation.mode > 0o777) {
      throw new Error('TaskMem setup recovery operation is invalid');
    }
    if (operation.id === 'runtime' && operation.path !== taskmemHome) throw new Error('TaskMem setup recovery operation is invalid: runtime role');
    if (operation.id === 'manifest' && operation.path !== join(taskmemHome, '.taskmem-install.json')) {
      throw new Error('TaskMem setup recovery operation is invalid: manifest role');
    }
    const runtimeModelsParent = operation.id === 'manifest' && dirname(operation.path) === taskmemHome
      && journal.operations[0].id === 'runtime' && journal.operations[0].path === taskmemHome
      && journal.operations[0].type === 'directory';
    const parentChain = validateAncestorChain(
      userRoot,
      dirname(operation.path),
      `TaskMem setup recovery operation parent is unavailable: ${operation.id}`,
    );
    if (!parentChain.parent_exists && !runtimeModelsParent) {
      throw new Error(`TaskMem setup recovery operation parent is unavailable: ${operation.id}`);
    }
    assertStateShape(operation.before, `${operation.id} recovery before`);
    assertStateShape(operation.after, `${operation.id} recovery after`);
    assertStateShape(operation.target_state, `${operation.id} recovery target`);
    if ([operation.before, operation.after, operation.target_state]
      .some(state => Object.keys(state).some(key => !['exists', 'type', 'mode', 'sha256'].includes(key)))) {
      throw new Error('TaskMem setup recovery journal state violates the content-free schema');
    }
    if (!operation.after.exists || operation.after.type !== operation.type || operation.after.mode !== operation.mode) {
      throw new Error('TaskMem setup recovery operation is invalid: result state');
    }
    const expectedLocator = operation.before.exists ? String(index) : null;
    if (operation.snapshot_locator !== expectedLocator) throw new Error('TaskMem setup recovery snapshot pairing is invalid');
    if (operation.snapshot_locator !== null) locators.push(operation.snapshot_locator);
    if (!SNAPSHOT_STATES.has(operation.snapshot_state)
      || (operation.before.exists && !['pending', 'preparing', 'complete'].includes(operation.snapshot_state))
      || (!operation.before.exists && operation.snapshot_state !== 'absent')) {
      throw new Error('TaskMem setup recovery snapshot state pairing is invalid');
    }
    if (operation.publish_locator !== publishLocator(journal.transaction_id, index)
      || !/^[A-Za-z0-9._-]+$/.test(operation.publish_locator)) {
      throw new Error('TaskMem setup recovery publish locator is invalid');
    }
    validatePublishState(operation);
  }
  for (const operation of journal.operations) {
    validateLeafIdentity(operation.path, `TaskMem setup recovery target for ${operation.id}`);
  }
  if (new Set(locators).size !== locators.length) throw new Error('TaskMem setup recovery snapshot locators are not unique');
  try { publishArtifacts(journal.operations, userRoot); }
  catch (error) { throw new Error(`TaskMem setup recovery publish artifact topology is invalid: ${error.message}`); }
  const expectedOperationBindings = journal.operations.map((operation, index) => operationBinding(journal, operation, index));
  if (journal.operations.some((operation, index) => operation.operation_binding_sha256 !== expectedOperationBindings[index])
    || journal.binding_sha256 !== journalBinding(journal, expectedOperationBindings)) {
    throw new Error('TaskMem setup recovery journal binding is invalid');
  }
  if (journal.phase === 'committing'
    && (journal.doctor.state !== 'completed' || journal.operations.some(operation => operation.state !== 'completed'))) {
    throw new Error('TaskMem setup recovery operation state/order is invalid for committing phase');
  }
  if (journal.phase === 'snapshot-preparing'
    && (journal.doctor.state !== 'pending'
      || journal.operations.some(operation => operation.state !== 'pending' || operation.publish_state !== 'none'))) {
    throw new Error('TaskMem setup recovery snapshot preparation state is invalid');
  }
  if (journal.phase !== 'snapshot-preparing'
    && journal.operations.some(operation => !['complete', 'absent'].includes(operation.snapshot_state))) {
    throw new Error('TaskMem setup recovery snapshot state is incomplete');
  }
  if (journal.phase === 'commit-cleanup'
    && (journal.doctor.state !== 'completed' || journal.operations.some(operation => operation.state !== 'completed'))) {
    throw new Error('TaskMem setup recovery commit cleanup state is invalid');
  }
  if (journal.phase === 'rollback-cleanup'
    && journal.operations.some(operation => !['pending', 'rolled_back'].includes(operation.state))) {
    throw new Error('TaskMem setup recovery rollback cleanup state is invalid');
  }
  if (journal.phase !== 'applying'
    && journal.operations.some(operation => ACTIVE_ROLLBACK_STATES.has(operation.rollback_state))) {
    throw new Error('TaskMem setup recovery active rollback phase is invalid');
  }
}

function parseJournalFile(path, taskmemHome, label) {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile() || (entry.mode & 0o777) !== 0o600) {
    throw new Error(`TaskMem setup recovery ${label} is unsafe`);
  }
  let journal;
  try { journal = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(`TaskMem setup recovery ${label} is invalid: ${error.message}`); }
  validateJournalStructure(journal, taskmemHome);
  return journal;
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameStaticContract(primary, successor) {
  return primary.version === successor.version
    && primary.transaction_id === successor.transaction_id
    && primary.pid === successor.pid
    && primary.user_root === successor.user_root
    && primary.taskmem_home === successor.taskmem_home
    && primary.backup_root === successor.backup_root
    && primary.operations.length === successor.operations.length
    && primary.operations.every((operation, index) => (
      operation.operation_binding_sha256 === successor.operations[index].operation_binding_sha256
    ));
}

function sameOperationDynamic(primary, successor, { target = true } = {}) {
  return primary.state === successor.state
    && primary.publish_state === successor.publish_state
    && primary.rollback_state === successor.rollback_state
    && primary.snapshot_state === successor.snapshot_state
    && (!target || sameJson(primary.target_state, successor.target_state));
}

function targetChangesStayInPathClosure(primary, successor, currentIndex) {
  const allowed = operationPathClosure(primary, primary.operations[currentIndex]);
  return primary.operations.every((operation, index) => (
    sameJson(operation.target_state, successor.operations[index].target_state) || allowed.has(index)
  ));
}

function validateJournalSuccessor(primary, successor) {
  if (successor.generation !== primary.generation + 1) {
    throw new Error('TaskMem setup atomic journal generation is not the unique successor');
  }
  if (!sameStaticContract(primary, successor)) {
    throw new Error('TaskMem setup atomic journal static transaction contract differs');
  }
  const sameOperations = primary.operations.every((operation, index) => (
    sameOperationDynamic(operation, successor.operations[index])
  ));
  const sameDoctor = sameJson(primary.doctor, successor.doctor);
  const sameErrors = sameJson(primary.errors, successor.errors);
  if (!sameErrors) {
    const appendedError = successor.errors.length === primary.errors.length + 1
      && primary.errors.every((error, index) => sameJson(error, successor.errors[index]));
    if (appendedError && primary.phase === successor.phase && sameDoctor && sameOperations) return;
    throw new Error('TaskMem setup atomic journal error transition is invalid');
  }

  if (primary.phase === 'snapshot-preparing' && successor.phase === 'snapshot-preparing' && sameDoctor) {
    const changed = primary.operations.filter((operation, index) => (
      !sameOperationDynamic(operation, successor.operations[index])
    ));
    if (changed.length === 1) {
      const index = primary.operations.findIndex((operation, current) => !sameOperationDynamic(operation, successor.operations[current]));
      const before = primary.operations[index];
      const after = successor.operations[index];
      const snapshotStep = (before.snapshot_state === 'pending' && after.snapshot_state === 'preparing')
        || (before.snapshot_state === 'preparing' && after.snapshot_state === 'complete');
      if (snapshotStep && before.state === after.state && before.publish_state === after.publish_state
        && before.rollback_state === after.rollback_state && sameJson(before.target_state, after.target_state)) return;
    }
  }
  if (primary.phase === 'snapshot-preparing' && successor.phase === 'applying' && sameDoctor && sameOperations) return;

  if (primary.phase === 'applying' && successor.phase === 'applying' && sameDoctor) {
    const nonTargetChanges = [];
    for (let index = 0; index < primary.operations.length; index += 1) {
      if (!sameOperationDynamic(primary.operations[index], successor.operations[index], { target: false })) nonTargetChanges.push(index);
    }
    if (nonTargetChanges.length === 1) {
      const index = nonTargetChanges[0];
      const before = primary.operations[index];
      const after = successor.operations[index];
      const otherTargetsSame = primary.operations.every((operation, current) => (
        current === index || sameOperationDynamic(operation, successor.operations[current])
      ));
      const stateStarted = before.state === 'pending' && after.state === 'started'
        && before.publish_state === after.publish_state && before.snapshot_state === after.snapshot_state
        && before.rollback_state === after.rollback_state
        && sameJson(before.target_state, after.target_state) && otherTargetsSame;
      const publishSteps = new Set([
        'none:preparing_temp',
        'preparing_temp:temp_ready',
        'temp_ready:removing_target',
      ]);
      const publishStep = before.state === after.state && before.state === 'started'
        && publishSteps.has(`${before.publish_state}:${after.publish_state}`)
        && before.rollback_state === after.rollback_state && before.snapshot_state === after.snapshot_state
        && sameJson(before.target_state, after.target_state)
        && otherTargetsSame;
      const refreshedPublishStep = before.state === after.state && before.state === 'started'
        && ['removing_target:target_removed', 'target_removed:published'].includes(`${before.publish_state}:${after.publish_state}`)
        && before.rollback_state === after.rollback_state && before.snapshot_state === after.snapshot_state
        && targetChangesStayInPathClosure(primary, successor, index)
        && primary.operations.every((operation, current) => (
          current === index || sameOperationDynamic(operation, successor.operations[current], { target: false })
        ));
      const completed = before.state === 'started' && after.state === 'completed'
        && before.publish_state === 'published' && after.publish_state === 'published'
        && before.rollback_state === after.rollback_state && before.snapshot_state === after.snapshot_state
        && sameJson(before.target_state, after.target_state)
        && otherTargetsSame;
      const rollbackStarted = before.state === after.state && ['started', 'completed'].includes(before.state)
        && before.publish_state === after.publish_state && before.rollback_state === 'none'
        && after.rollback_state === 'removing_target' && before.snapshot_state === after.snapshot_state
        && sameJson(before.target_state, after.target_state) && otherTargetsSame;
      const rollbackTargetRemoved = before.state === after.state && ['started', 'completed'].includes(before.state)
        && before.publish_state === after.publish_state && before.rollback_state === 'removing_target'
        && after.rollback_state === 'target_removed' && before.snapshot_state === after.snapshot_state
        && targetChangesStayInPathClosure(primary, successor, index)
        && primary.operations.every((operation, current) => (
          current === index || sameOperationDynamic(operation, successor.operations[current], { target: false })
        ));
      const rollbackRestoring = before.state === after.state && ['started', 'completed'].includes(before.state)
        && before.publish_state === after.publish_state && before.rollback_state === 'target_removed'
        && before.before.exists && after.rollback_state === 'restoring_snapshot'
        && before.snapshot_state === after.snapshot_state
        && sameJson(before.target_state, after.target_state) && otherTargetsSame;
      const validRollbackCompletion = (before.rollback_state === 'target_removed' && !before.before.exists)
        || (before.rollback_state === 'restoring_snapshot' && before.before.exists);
      const rolledBack = ['started', 'completed'].includes(before.state) && after.state === 'rolled_back'
        && after.publish_state === 'rolled_back' && after.rollback_state === 'restored'
        && validRollbackCompletion
        && before.snapshot_state === after.snapshot_state
        && targetChangesStayInPathClosure(primary, successor, index)
        && primary.operations.every((operation, current) => (
          current === index || sameOperationDynamic(operation, successor.operations[current], { target: false })
        ));
      if (stateStarted || publishStep || refreshedPublishStep || completed
        || rollbackStarted || rollbackTargetRemoved || rollbackRestoring || rolledBack) return;
    }
  }
  if (primary.phase === 'applying' && successor.phase === 'applying'
    && primary.doctor.state === 'pending' && successor.doctor.state === 'completed' && sameOperations) return;
  if (primary.phase === 'applying' && successor.phase === 'committing' && sameDoctor && sameOperations) return;
  if (primary.phase === 'committing' && successor.phase === 'commit-cleanup' && sameDoctor
    && sameOperations) return;
  if (primary.phase === 'applying' && successor.phase === 'rollback-cleanup' && sameDoctor
    && sameOperations) return;
  throw new Error('TaskMem setup atomic journal successor transition is invalid');
}

function journalTempCandidates(journalPath) {
  if (!pathExists(dirname(journalPath))) return [];
  const prefix = `${basename(journalPath)}.tmp-`;
  return readdirSync(dirname(journalPath))
    .filter(name => name.startsWith(prefix))
    .map(name => join(dirname(journalPath), name))
    .sort();
}

function validateInitialJournal(journal) {
  if (journal.generation !== 0 || journal.phase !== 'snapshot-preparing'
    || journal.doctor.state !== 'pending' || pathExists(journal.backup_root)
    || journal.operations.some(operation => operation.state !== 'pending' || operation.publish_state !== 'none'
      || !['pending', 'absent'].includes(operation.snapshot_state)
      || !sameState(operation.target_state, operation.before))) {
    throw new Error('TaskMem setup initial recovery journal temp is not an initial generation');
  }
}

function readRecoveryJournal(journalPath, taskmemHome) {
  const candidates = journalTempCandidates(journalPath);
  if (!pathExists(journalPath)) {
    const initialTemp = `${journalPath}.tmp-initial`;
    if (candidates.length !== 1 || candidates[0] !== initialTemp) {
      throw new Error('TaskMem setup recovery has ambiguous or non-initial journal temp candidates');
    }
    const initial = parseJournalFile(initialTemp, taskmemHome, 'initial journal temp');
    validateInitialJournal(initial);
    validateRecoveryEvidence(initial);
    renameSync(initialTemp, journalPath);
    return initial;
  }

  const primary = parseJournalFile(journalPath, taskmemHome, 'journal');
  if (candidates.length === 0) return primary;
  if (candidates.length !== 1) throw new Error('TaskMem setup recovery has ambiguous journal temp candidates');
  const tempPath = candidates[0];
  const expectedTemp = journalTempPath(journalPath, primary);
  if (tempPath !== expectedTemp) throw new Error('TaskMem setup recovery has an ambiguous journal temp candidate');
  const successor = parseJournalFile(tempPath, taskmemHome, 'journal temp');
  if (!sameStaticContract(primary, successor)) {
    throw new Error('TaskMem setup atomic journal static transaction contract differs');
  }
  if (successor.generation < primary.generation) {
    validateRecoveryEvidence(primary);
    rmSync(tempPath, { force: true });
    return primary;
  }
  validateJournalSuccessor(primary, successor);
  validateRecoveryEvidence(successor);
  renameSync(tempPath, journalPath);
  return successor;
}

function inspectRecoveryJournalReadOnly(journalPath, taskmemHome) {
  const candidates = journalTempCandidates(journalPath);
  if (!pathExists(journalPath)) {
    if (candidates.length === 0) return null;
    const initialTemp = `${journalPath}.tmp-initial`;
    if (candidates.length !== 1 || candidates[0] !== initialTemp) {
      throw new Error('TaskMem setup recovery has ambiguous or non-initial journal temp candidates');
    }
    const initial = parseJournalFile(initialTemp, taskmemHome, 'initial journal temp');
    validateInitialJournal(initial);
    return initial;
  }
  const primary = parseJournalFile(journalPath, taskmemHome, 'journal');
  if (candidates.length === 0) return primary;
  if (candidates.length !== 1) throw new Error('TaskMem setup recovery has ambiguous journal temp candidates');
  const tempPath = candidates[0];
  if (tempPath !== journalTempPath(journalPath, primary)) {
    throw new Error('TaskMem setup recovery has an ambiguous journal temp candidate');
  }
  const successor = parseJournalFile(tempPath, taskmemHome, 'journal temp');
  if (!sameStaticContract(primary, successor)) {
    throw new Error('TaskMem setup atomic journal static transaction contract differs');
  }
  if (successor.generation < primary.generation) return primary;
  validateJournalSuccessor(primary, successor);
  return successor;
}

export function inspectInterruptedTransactionEvidence(args = {}) {
  const configured = args.taskmemHome || args['taskmem-home'];
  if (typeof configured !== 'string' || !isAbsolute(configured)) {
    throw new Error('Recovery evidence inspection requires an absolute taskmemHome');
  }
  const taskmemHome = resolve(configured);
  const controls = controlPaths(taskmemHome);
  const candidates = journalTempCandidates(controls.journal);
  const journal = inspectRecoveryJournalReadOnly(controls.journal, taskmemHome);
  const paths = [controls.lock, controls.journal, ...candidates];
  if (journal) {
    paths.push(journal.backup_root);
    for (const operation of journal.operations) {
      if (operation.snapshot_locator !== null) paths.push(join(journal.backup_root, operation.snapshot_locator));
      paths.push(publishArtifact(journal, operation));
    }
    for (const path of paths) {
      validateAncestorChain(journal.user_root, dirname(path), 'TaskMem setup recovery evidence path is unsafe');
      validateLeafIdentity(path, 'TaskMem setup recovery evidence');
    }
  }
  const evidence = [...new Set(paths)].sort().map(path => ({ path, state: inspect(path) }));
  return {
    kind: 'taskmem.setup-recovery-evidence', version: 1,
    taskmem_home: taskmemHome, user_root: journal?.user_root || null,
    evidence,
  };
}

export function applyTransaction(plan, context = {}) {
  const taskmemHome = validatePlan(plan);
  const controls = controlPaths(taskmemHome);
  let journal = null;
  let backupRoot = null;
  const journalOwnership = { primaryPublished: false };
  let leaveLock = false;
  let transactionFailed = false;
  const lockOwnership = acquireLock(controls.lock);
  try {
    failAt('after-lock-acquired', context);
    if (pathExists(controls.journal)) throw new Error('An interrupted TaskMem setup transaction requires recovery');
    if (journalTempCandidates(controls.journal).length > 0) {
      throw new Error('An interrupted TaskMem setup journal temp requires recovery');
    }
    const states = verifyAllPreconditions(plan);
    const transactionId = `${process.pid}-${randomBytes(6).toString('hex')}`;
    backupRoot = `${taskmemHome}.setup-backups-${transactionId}`;
    journal = {
      version: 1,
      transaction_id: transactionId,
      pid: process.pid,
      user_root: resolve(plan.user_root),
      taskmem_home: taskmemHome,
      phase: 'snapshot-preparing',
      backup_root: backupRoot,
      operations: journalOperations(plan, states, transactionId),
      doctor: { state: 'pending' },
      errors: [],
    };
    const artifacts = publishArtifacts(journal.operations, journal.user_root);
    const occupied = artifacts.findIndex(artifact => pathExists(artifact));
    if (occupied >= 0) {
      throw new Error(`Transaction publish artifact already exists for ${journal.operations[occupied].id}`);
    }
    writeJournal(controls.journal, journal, context, 'snapshot-initial', journalOwnership);
    mkdirSync(backupRoot, { mode: 0o700 });
    chmodSync(backupRoot, 0o700);
    prepareSnapshots(plan, controls.journal, journal, context);
    journal.phase = 'applying';
    writeJournal(controls.journal, journal, context, 'applying');

    for (let index = 0; index < plan.operations.length; index += 1) {
      const operation = plan.operations[index];
      const entry = journal.operations[index];
      failAt(`before-${operation.id}`, context);
      entry.state = 'started';
      writeJournal(controls.journal, journal, context, `operation-started-${operation.id}`);
      publish(operation, entry, controls.journal, journal, context);
      entry.state = 'completed';
      writeJournal(controls.journal, journal, context, `operation-completed-${operation.id}`);
      context.onEvent?.(`publish:${operation.id}`);
      failAt(`after-${operation.id}`, context);
    }

    failAt('before-doctor', context);
    verifyFinalStates(plan.operations);
    context.doctor?.();
    journal.doctor.state = 'completed';
    writeJournal(controls.journal, journal, context, 'doctor-completed');
    context.onEvent?.('doctor');
    failAt('after-doctor', context);

    journal.phase = 'committing';
    writeJournal(controls.journal, journal, context, 'committing');
    failAt('before-journal-cleanup', context);
    journal.phase = 'commit-cleanup';
    writeJournal(controls.journal, journal, context, 'commit-cleanup');
    rmSync(journal.backup_root, { recursive: true, force: true });
    failAt('after-commit-backup-cleanup', context);
    rmSync(controls.journal, { force: true });
    return { ok: true, action: 'committed', transaction_id: transactionId };
  } catch (error) {
    transactionFailed = true;
    if (error?.simulatedCrash) {
      leaveLock = true;
      throw error;
    }
    if (!journalOwnership.primaryPublished) {
      if (backupRoot !== null) rmSync(backupRoot, { recursive: true, force: true });
    } else if (journal?.phase === 'snapshot-preparing' && pathExists(controls.journal)) {
      try {
        validateRecoveryEvidence(journal);
        rmSync(journal.backup_root, { recursive: true, force: true });
        rmSync(controls.journal, { force: true });
      } catch (cleanupError) {
        if (pathExists(controls.journal)) recordError(controls.journal, journal, cleanupError);
        throw cleanupError;
      }
    } else if (journal?.phase === 'applying' && pathExists(controls.journal)) {
      try { rollbackJournal(controls.journal, journal, context); }
      catch (rollbackError) {
        if (rollbackError?.simulatedCrash) leaveLock = true;
        throw rollbackError;
      }
    }
    throw error;
  } finally {
    if (!leaveLock) {
      try { releaseLock(controls.lock, lockOwnership); }
      catch (releaseError) {
        if (!transactionFailed) throw releaseError;
      }
    }
  }
}

export function recoverInterruptedTransaction(args = {}, context = {}) {
  const configured = args.taskmemHome || args['taskmem-home'];
  if (typeof configured !== 'string' || !isAbsolute(configured)) throw new Error('Recovery requires an absolute taskmemHome');
  const taskmemHome = resolve(configured);
  const controls = controlPaths(taskmemHome);
  const hasInitialEvidence = pathExists(controls.journal)
    || journalTempCandidates(controls.journal).length > 0 || pathExists(controls.lock);
  if (!hasInitialEvidence && typeof context.validateExpectedRecoveryEvidence !== 'function') {
    return { ok: true, action: 'no-interrupted-transaction' };
  }
  const lockOwnership = acquireLock(controls.lock, { recovery: true });
  let recoveryFailed = false;
  const succeed = result => {
    context.afterSuccessfulRecoveryBeforeUnlock?.(result);
    return result;
  };
  try {
    if (typeof context.validateExpectedRecoveryEvidence === 'function') {
      const lockedEvidence = inspectInterruptedTransactionEvidence({ taskmemHome });
      context.validateExpectedRecoveryEvidence(lockedEvidence);
    }
    const hasJournal = pathExists(controls.journal);
    const tempCandidates = journalTempCandidates(controls.journal);
    if (!hasJournal && tempCandidates.length === 0) {
      return succeed({ ok: true, action: 'no-interrupted-transaction' });
    }
    const journal = readRecoveryJournal(controls.journal, taskmemHome);
    failAt('after-recovery-journal-read', context);
    if (journal.phase === 'snapshot-preparing') {
      try { validateRecoveryEvidence(journal); }
      catch (error) {
        recordError(controls.journal, journal, error);
        throw error;
      }
      rmSync(journal.backup_root, { recursive: true, force: true });
      rmSync(controls.journal, { force: true });
      return succeed({ ok: true, action: 'cleaned-interrupted-snapshot-preparation', transaction_id: journal.transaction_id });
    }
    if (journal.phase === 'applying') {
      rollbackJournal(controls.journal, journal, context);
      return succeed({ ok: true, action: 'rolled-back-interrupted-transaction', transaction_id: journal.transaction_id });
    }
    if (journal.phase === 'rollback-cleanup') {
      try { validateRecoveryEvidence(journal); }
      catch (error) {
        recordError(controls.journal, journal, error);
        throw error;
      }
      rmSync(journal.backup_root, { recursive: true, force: true });
      rmSync(controls.journal, { force: true });
      return succeed({ ok: true, action: 'rolled-back-interrupted-transaction', transaction_id: journal.transaction_id });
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
    return succeed({ ok: true, action: 'committed-interrupted-transaction', transaction_id: journal.transaction_id });
  } catch (error) {
    recoveryFailed = true;
    throw error;
  } finally {
    try { releaseLock(controls.lock, lockOwnership); }
    catch (releaseError) {
      if (!recoveryFailed) throw releaseError;
    }
  }
}
