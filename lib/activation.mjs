import { createHash } from 'node:crypto';
import { spawnSync as spawnChildSync } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_MODES,
  CONTROLLERS,
  initializeProject as initializeCoreProject,
  parseState,
  TaskmemError,
  validateProject as validateCoreProject,
} from './core.mjs';

const moduleRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const FIELD_LIMIT = 4096;
const TOTAL_LIMIT = 12_000;
const ADAPTER_TIMEOUT_MS = 2_000;
const ADAPTER_OUTPUT_BYTE_LIMIT = 65_536;
const COMMON_KEYS = ['project_name', 'project_goal', 'agent_mode', 'controller', 'stage', 'next_step'];
const NEW_KEYS = ['kind', 'project_name', 'slug', 'project_goal', 'project_parent', 'agent_mode', 'controller', 'stage', 'next_step'];
const EXISTING_KEYS = ['kind', 'existing_root', 'project_name', 'project_goal', 'agent_mode', 'controller', 'stage', 'next_step'];
const OPTIONAL_KEYS = ['source_session'];
const PLAN_KEYS = ['kind', 'version', 'plan_sha256', 'activation_kind', 'root', 'proposal', 'precondition'];

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  }
  return value;
}

function digest(value) {
  return `sha256:${createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex')}`;
}

function planDigest(plan) {
  const copy = structuredClone(plan);
  delete copy.plan_sha256;
  return digest(copy);
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TaskmemError(`${label} must be a plain object`);
  }
}

function validateKeys(value, required, label) {
  const allowed = new Set([...required, ...OPTIONAL_KEYS]);
  const unknown = Object.keys(value).filter(key => !allowed.has(key));
  const missing = required.filter(key => !Object.hasOwn(value, key));
  if (unknown.length || missing.length) {
    throw new TaskmemError(`${label} has an invalid key set`, 1, { unknown_keys: unknown, missing_keys: missing });
  }
}

function validateText(value, key) {
  if (typeof value !== 'string' || !value.trim()) throw new TaskmemError(`Activation field ${key} must be non-empty text`);
  if (value.length > FIELD_LIMIT) throw new TaskmemError(`Activation field ${key} exceeds the length limit`);
  if (/[\u0000-\u001f\u007f]/u.test(value)) throw new TaskmemError(`Activation field ${key} contains a control character`);
  return value;
}

function entryIdentity(path, entry) {
  return { path, dev: entry.dev, ino: entry.ino };
}

function canonicalDirectory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new TaskmemError(`${label} must be an absolute path`);
  const resolved = resolve(path);
  const filesystemRoot = parse(resolved).root;
  const parts = relative(filesystemRoot, resolved).split(sep).filter(Boolean);
  const chain = [];
  let current = filesystemRoot;
  for (let index = -1; index < parts.length; index += 1) {
    if (index >= 0) current = join(current, parts[index]);
    let entry;
    try { entry = lstatSync(current); }
    catch (error) {
      if (error?.code === 'ENOTDIR') throw new TaskmemError(`${label} has a non-directory path ancestor: ${current}`);
      throw new TaskmemError(`${label} is not an existing directory: ${resolved}`);
    }
    if (entry.isSymbolicLink()) throw new TaskmemError(`${label} has a symbolic-link path component: ${current}`);
    if (!entry.isDirectory()) throw new TaskmemError(`${label} has a non-directory path component: ${current}`);
    chain.push(entryIdentity(current, entry));
  }
  let physical;
  try { physical = realpathSync(resolved); }
  catch { throw new TaskmemError(`${label} cannot be canonicalized: ${resolved}`); }
  if (physical !== resolved) throw new TaskmemError(`${label} must be a canonical physical directory`);
  return { path: resolved, physical, entry: lstatSync(resolved), chain };
}

function assertWritable(directory) {
  if ((directory.entry.mode & 0o222) === 0) throw new TaskmemError('Project parent is not writable');
  try { accessSync(directory.path, fsConstants.W_OK | fsConstants.X_OK); }
  catch { throw new TaskmemError('Project parent is not writable'); }
}

function containedChild(parent, child) {
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && !rel.includes(sep);
}

function sameChain(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function lstatMaybe(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function normalizedProposal(proposal) {
  assertPlainObject(proposal, 'Activation proposal');
  if (proposal.kind !== 'new' && proposal.kind !== 'existing') throw new TaskmemError('Activation proposal kind must be new or existing');
  const keys = proposal.kind === 'new' ? NEW_KEYS : EXISTING_KEYS;
  validateKeys(proposal, keys, `${proposal.kind} activation proposal`);
  for (const key of keys) validateText(proposal[key], key);
  if (Object.hasOwn(proposal, 'source_session')) validateText(proposal.source_session, 'source_session');
  if (!AGENT_MODES.has(proposal.agent_mode)) throw new TaskmemError(`Unsupported agent_mode: ${proposal.agent_mode}`);
  if (!CONTROLLERS.has(proposal.controller)) throw new TaskmemError(`Unsupported controller: ${proposal.controller}`);
  if (proposal.kind === 'new' && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(proposal.slug)) {
    throw new TaskmemError('Activation slug must be lowercase kebab-case');
  }
  const normalized = Object.fromEntries([...keys, ...OPTIONAL_KEYS]
    .filter(key => Object.hasOwn(proposal, key))
    .map(key => [key, proposal[key]]));
  if (JSON.stringify(normalized).length > TOTAL_LIMIT) throw new TaskmemError('Activation proposal exceeds the total length limit');
  return normalized;
}

function expectedFacts(proposal) {
  return Object.fromEntries(COMMON_KEYS.map(key => [key, proposal[key]]));
}

function inspectProposal(proposal) {
  if (proposal.kind === 'new') {
    const parent = canonicalDirectory(proposal.project_parent, 'Project parent');
    assertWritable(parent);
    const root = join(parent.path, proposal.slug);
    if (!containedChild(parent.path, root)) throw new TaskmemError('New project root is outside the configured parent');
    if (lstatMaybe(root)) throw new TaskmemError(`New project root collision: ${root}`);
    return {
      root,
      precondition: {
        root_exists: false,
        project_parent: parent.path,
        project_parent_realpath: parent.physical,
        project_parent_chain: parent.chain,
      },
    };
  }
  const root = canonicalDirectory(proposal.existing_root, 'Existing project root');
  return {
    root: root.path,
    precondition: { root_exists: true, existing_root_realpath: root.physical, existing_root_chain: root.chain },
  };
}

export function planActivation(proposal, _context = {}) {
  const normalized = normalizedProposal(proposal);
  const inspected = inspectProposal(normalized);
  const plan = {
    kind: 'taskmem.activation-plan',
    version: 1,
    plan_sha256: '',
    activation_kind: normalized.kind,
    root: inspected.root,
    proposal: normalized,
    precondition: inspected.precondition,
  };
  plan.plan_sha256 = planDigest(plan);
  return plan;
}

function validatePlan(plan) {
  assertPlainObject(plan, 'Activation plan');
  const unknown = Object.keys(plan).filter(key => !PLAN_KEYS.includes(key));
  const missing = PLAN_KEYS.filter(key => !Object.hasOwn(plan, key));
  if (unknown.length || missing.length || plan.kind !== 'taskmem.activation-plan' || plan.version !== 1) {
    throw new TaskmemError('Activation plan shape is invalid');
  }
  if (!/^sha256:[a-f0-9]{64}$/u.test(plan.plan_sha256) || planDigest(plan) !== plan.plan_sha256) {
    throw new TaskmemError('Activation plan digest is invalid');
  }
  const proposal = normalizedProposal(plan.proposal);
  if (proposal.kind !== plan.activation_kind) throw new TaskmemError('Activation plan kind does not match its proposal');
  assertPlainObject(plan.precondition, 'Activation plan precondition');
  const preconditionKeys = proposal.kind === 'new'
    ? ['root_exists', 'project_parent', 'project_parent_realpath', 'project_parent_chain']
    : ['root_exists', 'existing_root_realpath', 'existing_root_chain'];
  const unknownPreconditions = Object.keys(plan.precondition).filter(key => !preconditionKeys.includes(key));
  const missingPreconditions = preconditionKeys.filter(key => !Object.hasOwn(plan.precondition, key));
  if (unknownPreconditions.length || missingPreconditions.length
    || plan.precondition.root_exists !== (proposal.kind === 'existing')) {
    throw new TaskmemError('Activation plan precondition shape is invalid');
  }
  const expectedRoot = proposal.kind === 'new'
    ? join(resolve(proposal.project_parent), proposal.slug)
    : resolve(proposal.existing_root);
  if (plan.root !== expectedRoot) throw new TaskmemError('Activation plan root does not match its proposal');
  return proposal;
}

function readExactResult(root, proposal, context) {
  const validate = context.validateProject || validateCoreProject;
  const validation = validate(root);
  if (!validation || validation.valid !== true || validation.schema !== '3.0' || validation.compatibility !== 'read-write') {
    throw new TaskmemError('Activation validation did not confirm a read-write v3 project');
  }
  const ready = join(root, '.taskmem', 'READY');
  if (!existsSync(ready) || lstatSync(ready).isSymbolicLink() || !lstatSync(ready).isFile()) {
    throw new TaskmemError('Activation READY evidence is missing or invalid');
  }
  const taskmemHome = resolve(String(context.taskmemHome || context.env?.TASKMEM_HOME || moduleRoot));
  const adapterName = ({ claude_code: 'claude-code', qoder_work: 'qoder-work' })[proposal.controller]
    || proposal.controller;
  const spawn = context.spawnSync || spawnChildSync;
  const child = spawn(process.execPath, [join(taskmemHome, 'adapters', `${adapterName}.mjs`), 'resume', '--root', root, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, ...(context.env || {}) },
    timeout: ADAPTER_TIMEOUT_MS,
    maxBuffer: ADAPTER_OUTPUT_BYTE_LIMIT,
  });
  if (child?.error?.code === 'ETIMEDOUT') {
    throw new TaskmemError(`Installed controller adapter resume timed out after ${ADAPTER_TIMEOUT_MS}ms`);
  }
  if (child?.error?.code === 'ENOBUFS') {
    throw new TaskmemError('Installed controller adapter resume exceeded the output limit');
  }
  if (child?.error) {
    throw new TaskmemError(`Installed controller adapter resume could not be started: ${child.error.message}`);
  }
  if (child?.signal) {
    throw new TaskmemError(`Installed controller adapter resume terminated by signal ${child.signal}`);
  }
  if (child?.status !== 0) {
    throw new TaskmemError(`Installed controller adapter resume exited with status ${String(child?.status)}${child?.stderr ? `: ${String(child.stderr).trim()}` : ''}`);
  }
  if (typeof child.stdout !== 'string' || typeof child.stderr !== 'string') {
    throw new TaskmemError('Installed controller adapter resume returned an invalid subprocess result');
  }
  if (Buffer.byteLength(child.stdout, 'utf8') > ADAPTER_OUTPUT_BYTE_LIMIT
    || Buffer.byteLength(child.stderr, 'utf8') > ADAPTER_OUTPUT_BYTE_LIMIT) {
    throw new TaskmemError('Installed controller adapter resume exceeded the output limit');
  }
  let resumed;
  try { resumed = JSON.parse(child.stdout); }
  catch { throw new TaskmemError('Installed controller adapter returned invalid JSON'); }
  const facts = expectedFacts(proposal);
  const mismatches = [...COMMON_KEYS, 'schema', 'compatibility'].filter(key => {
    const expected = key === 'schema' ? '3.0' : key === 'compatibility' ? 'read-write' : facts[key];
    return resumed[key] !== expected;
  });
  if (resumed.root !== root) mismatches.push('root');
  const state = parseState(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8')).fields;
  if (state.source_session_ref !== (proposal.source_session || '')) mismatches.push('source_session');
  if (mismatches.length) throw new TaskmemError('Installed controller adapter readback does not match confirmed activation facts', 1, { mismatched_fields: mismatches });
  return { ...resumed, ...facts };
}

function inventory(root) {
  const records = [];
  function visit(directory, prefix = '') {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const entry = lstatSync(path);
      if (entry.isSymbolicLink()) throw new TaskmemError(`Cleanup inventory contains a symbolic link: ${rel}`);
      if (entry.isDirectory()) {
        records.push({ path: rel, type: 'directory', mode: entry.mode & 0o777 });
        visit(path, rel);
      } else if (entry.isFile()) {
        records.push({
          path: rel,
          type: 'file',
          mode: entry.mode & 0o777,
          sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
        });
      } else throw new TaskmemError(`Cleanup inventory contains an unsupported entry: ${rel}`);
    }
  }
  visit(root);
  return records;
}

function exactInitializedInventory(root, records) {
  let checkpointReference;
  try {
    const state = parseState(readFileSync(join(root, '.taskmem', 'STATE.md'), 'utf8')).fields;
    if (state.checkpoint_archive !== 'archive/checkpoints'
      || typeof state.last_checkpoint_ref !== 'string'
      || !/^archive\/checkpoints\/checkpoint-[0-9A-Za-z-]+-[a-f0-9]{64}\.json$/u.test(state.last_checkpoint_ref)) {
      return false;
    }
    checkpointReference = `.taskmem/${state.last_checkpoint_ref}`;
  } catch {
    return false;
  }
  const expected = new Map([
    ['.taskmem', 'directory'],
    ['.taskmem/READY', 'file'],
    ['.taskmem/PROTOCOL.md', 'file'],
    ['.taskmem/PROJECT_MAP.json', 'file'],
    ['.taskmem/ROADMAP.md', 'file'],
    ['.taskmem/STATE.md', 'file'],
    ['.taskmem/archive', 'directory'],
    ['.taskmem/archive/INDEX.md', 'file'],
    ['.taskmem/archive/checkpoints', 'directory'],
    [checkpointReference, 'file'],
    ['.taskmem/modules', 'directory'],
  ]);
  return records.length === expected.size
    && records.every(record => expected.get(record.path) === record.type);
}

function inventoryDigest(records) {
  return digest(records);
}

function rootOwnership(root, parent) {
  const inspected = canonicalDirectory(root, 'Invocation-created project root');
  if (!containedChild(parent.physical, inspected.physical)
    || !sameChain(inspected.chain.slice(0, -1), parent.chain)) {
    throw new TaskmemError('Invocation-created project root is not the exact physical child of its confirmed parent');
  }
  return {
    dev: inspected.entry.dev,
    ino: inspected.entry.ino,
    mode: inspected.entry.mode & 0o777,
    parent_chain: parent.chain,
    inventory_sha256: inventoryDigest(inventory(root)),
  };
}

function incompleteResult(plan, error, cleanupError = null) {
  return {
    activation_complete: false,
    plan_sha256: plan.plan_sha256,
    incomplete_paths: [plan.root],
    error: cleanupError ? `${error.message}; cleanup not performed: ${cleanupError.message}` : error.message,
  };
}

function cleanupOwnedRoot(plan, proposal, ownership, error) {
  if (!ownership) return incompleteResult(plan, error);
  try {
    const parent = canonicalDirectory(proposal.project_parent, 'Project parent during cleanup');
    if (!sameChain(parent.chain, ownership.parent_chain)) {
      throw new TaskmemError('Project parent identity changed before cleanup');
    }
    const root = canonicalDirectory(plan.root, 'Invocation-created project root during cleanup');
    if (root.entry.dev !== ownership.dev || root.entry.ino !== ownership.ino || (root.entry.mode & 0o777) !== ownership.mode) {
      throw new TaskmemError('Invocation-created project root identity changed before cleanup');
    }
    if (!containedChild(parent.physical, root.physical)
      || !sameChain(root.chain.slice(0, -1), parent.chain)) {
      throw new TaskmemError('Invocation-created project root is no longer the exact physical child of its confirmed parent');
    }
    if (inventoryDigest(inventory(plan.root)) !== ownership.inventory_sha256) {
      throw new TaskmemError('Invocation-created project content changed before cleanup');
    }
    rmSync(plan.root, { recursive: true });
    if (lstatMaybe(plan.root)) throw new TaskmemError('Invocation-created project root still exists after cleanup');
    return { activation_complete: false, plan_sha256: plan.plan_sha256, incomplete_paths: [], error: error.message };
  } catch (cleanupError) {
    return incompleteResult(plan, error, cleanupError);
  }
}

export function activateProject(plan, { confirmedPlanSha256 } = {}, context = {}) {
  const proposal = validatePlan(plan);
  if (confirmedPlanSha256 !== plan.plan_sha256) throw new TaskmemError('Activation confirmation digest does not match the plan');
  let ownership = null;
  try {
    if (proposal.kind === 'new') {
      const parent = canonicalDirectory(proposal.project_parent, 'Project parent');
      assertWritable(parent);
      if (parent.path !== plan.precondition.project_parent
        || parent.physical !== plan.precondition.project_parent_realpath
        || !sameChain(parent.chain, plan.precondition.project_parent_chain)) {
        throw new TaskmemError('Activation filesystem drift changed the confirmed project parent');
      }
      if (lstatMaybe(plan.root)) {
        try {
          const existingRoot = canonicalDirectory(plan.root, 'Planned new project root');
          if (!containedChild(parent.physical, existingRoot.physical)
            || !sameChain(existingRoot.chain.slice(0, -1), parent.chain)) {
            throw new TaskmemError('Planned new project root is not the exact physical child of its confirmed parent');
          }
          const resumed = readExactResult(plan.root, proposal, context);
          return { ...resumed, activation_complete: true, idempotent: true, plan_sha256: plan.plan_sha256 };
        } catch (error) {
          throw new TaskmemError(`Activation filesystem drift or new-root collision: ${error.message}`);
        }
      }
      mkdirSync(plan.root);
      ownership = rootOwnership(plan.root, parent);
    } else {
      const existing = canonicalDirectory(proposal.existing_root, 'Existing project root');
      if (existing.path !== plan.root
        || existing.physical !== plan.precondition.existing_root_realpath
        || !sameChain(existing.chain, plan.precondition.existing_root_chain)) {
        throw new TaskmemError('Activation filesystem drift changed the confirmed existing root');
      }
    }

    const initialize = context.initializeProject || initializeCoreProject;
    const initialized = initialize({
      root: plan.root,
      'project-name': proposal.project_name,
      goal: proposal.project_goal,
      'agent-mode': proposal.agent_mode,
      controller: proposal.controller,
      stage: proposal.stage,
      'next-step': proposal.next_step,
      ...(proposal.source_session ? { 'source-session': proposal.source_session } : {}),
    });
    if (ownership && initialized?.created === true) {
      const records = inventory(plan.root);
      if (!exactInitializedInventory(plan.root, records)) throw new TaskmemError('Initialized project contains content not owned by this activation');
      ownership.inventory_sha256 = inventoryDigest(records);
    }
    const resumed = readExactResult(plan.root, proposal, context);
    return { ...resumed, activation_complete: true, idempotent: initialized?.idempotent === true, plan_sha256: plan.plan_sha256 };
  } catch (error) {
    if (!ownership && proposal.kind === 'new') throw error;
    if (proposal.kind === 'existing') return incompleteResult(plan, error);
    return cleanupOwnedRoot(plan, proposal, ownership, error);
  }
}
