import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  cpSync,
  existsSync,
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
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskmemError } from './core.mjs';
import { defaultHostContext, inspectHost, resolveBinTarget, resolveProjectParent, resolveTaskmemHome } from './host.mjs';
import { buildInstallManifest, inspectRuntimeInstall, planRuntimeInstall } from './install.mjs';
import { detectIntegrations, integrationDrivers } from './integrations/index.mjs';
import { durableManagedPlan, sha256Text } from './managed-files.mjs';
import { applyTransaction, inspectInterruptedTransactionEvidence, recoverInterruptedTransaction } from './setup-transaction.mjs';

const moduleRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const INSTALL_PATHS = Object.freeze([
  'package.json', 'LICENSE', 'README.md', 'SECURITY.md', 'PROTOCOL.md', 'CHANGELOG.md',
  'bin', 'lib', 'adapters', 'templates',
]);
const PROVIDER_FILES = Object.freeze({
  codex: ['AGENTS.override.md', 'AGENTS.md', 'hooks.json'],
  claude_code: ['CLAUDE.md', 'settings.json'],
  hermes: ['SOUL.md', 'config.yaml'],
  qoder: ['settings.json'],
  qoder_work: [
    Object.freeze({ key: 'taskmem', path: 'skills/taskmem', type: 'directory' }),
    'settings.json',
  ],
});
const PROVIDER_HOME_KEYS = Object.freeze({
  codex: 'codexHome',
  claude_code: 'claudeHome',
  hermes: 'hermesHome',
  qoder: 'qoderHome',
  qoder_work: 'qoderWorkHome',
});
const ABSENT = Object.freeze({ exists: false, type: 'absent', mode: null, sha256: null });

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  }
  return value;
}

function digest(value) { return `sha256:${sha256(JSON.stringify(sorted(value)))}`; }

function planDigest(plan) {
  const copy = structuredClone(plan);
  delete copy.plan_sha256;
  return digest(copy);
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function lstatMaybe(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function canonicalPath(path) {
  let current = resolve(path);
  const suffix = [];
  let entry = lstatMaybe(current);
  while (entry === null) {
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    suffix.unshift(basename(current));
    current = parent;
    entry = lstatMaybe(current);
  }
  if (entry.isSymbolicLink()) throw new TaskmemError(`Refusing symbolic link: ${current}`);
  return resolve(realpathNative(current), ...suffix);
}

function assertPhysicalContainment(userRoot, target, label = 'TaskMem recovery path') {
  if (resolve(userRoot) !== userRoot || resolve(target) !== target || !contained(userRoot, target)) {
    throw new TaskmemError(`${label} is outside the journal-bound user_root`);
  }
  const rootEntry = lstatMaybe(userRoot);
  if (!rootEntry?.isDirectory() || rootEntry.isSymbolicLink() || realpathNative(userRoot) !== userRoot) {
    throw new TaskmemError(`${label} user_root is not a canonical physical directory`);
  }
  const parts = relative(userRoot, target).split(sep).filter(Boolean);
  let current = userRoot;
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index]);
    const entry = lstatMaybe(current);
    if (!entry) return;
    if (entry.isSymbolicLink()) throw new TaskmemError(`${label} has a symbolic-link ancestor: ${current}`);
    if (index < parts.length - 1 && !entry.isDirectory()) {
      throw new TaskmemError(`${label} has a non-directory ancestor: ${current}`);
    }
    if (!contained(userRoot, realpathNative(current))) {
      throw new TaskmemError(`${label} escapes the journal-bound user_root: ${current}`);
    }
  }
}

function realpathNative(path) {
  return defaultHostContext().fs.realpath(path);
}

function treeHash(root) {
  const records = [];
  function visit(current) {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const entry = lstatSync(path);
      if (current === root && name === '.runtime') {
        if (entry.isSymbolicLink() || !entry.isDirectory()) {
          throw new TaskmemError(`Managed runtime receipt path is unsafe: ${path}`);
        }
        continue;
      }
      const rel = relative(root, path);
      const mode = entry.mode & 0o777;
      if (entry.isSymbolicLink()) throw new TaskmemError(`Refusing symbolic link in managed tree: ${path}`);
      if (entry.isDirectory()) {
        records.push(`${rel}\0directory\0${mode.toString(8)}\0`);
        visit(path);
      } else if (entry.isFile()) records.push(`${rel}\0file\0${mode.toString(8)}\0${sha256(readFileSync(path))}`);
      else throw new TaskmemError(`Unsupported entry in managed tree: ${path}`);
    }
  }
  visit(root);
  return sha256(records.join('\n'));
}

function stagedRuntimeHash(source, manifestContent) {
  const records = [];
  function visit(rel) {
    const path = join(source, rel);
    const entry = lstatSync(path);
    const mode = entry.mode & 0o777;
    if (entry.isSymbolicLink()) throw new TaskmemError(`Refusing symbolic link in package runtime: ${path}`);
    if (entry.isDirectory()) {
      records.push(`${rel}\0directory\0${mode.toString(8)}\0`);
      for (const name of readdirSync(path).sort()) visit(join(rel, name));
    } else if (entry.isFile()) records.push(`${rel}\0file\0${mode.toString(8)}\0${sha256(readFileSync(path))}`);
    else throw new TaskmemError(`Unsupported package runtime entry: ${path}`);
  }
  for (const name of [...INSTALL_PATHS, '.taskmem-install.json'].sort()) {
    if (name === '.taskmem-install.json') records.push(`${name}\0file\0${(0o644).toString(8)}\0${sha256(manifestContent)}`);
    else visit(name);
  }
  return sha256(records.join('\n'));
}

function state(path) {
  const entry = lstatMaybe(path);
  if (entry === null) return { ...ABSENT };
  if (entry.isSymbolicLink()) throw new TaskmemError(`Refusing symbolic link: ${path}`);
  if (entry.isFile()) return { exists: true, type: 'file', mode: entry.mode & 0o777, sha256: sha256(readFileSync(path)) };
  if (entry.isDirectory()) return { exists: true, type: 'directory', mode: entry.mode & 0o777, sha256: treeHash(path) };
  throw new TaskmemError(`Unsupported filesystem entry: ${path}`);
}

function stateBinding(value) { return digest(value); }

function regularText(path, fallback = '') {
  const entry = lstatMaybe(path);
  if (entry === null) return fallback;
  if (entry.isSymbolicLink() || !entry.isFile()) throw new TaskmemError(`Provider target must be a regular file: ${path}`);
  return readFileSync(path, 'utf8');
}

function hostContext(context = {}) {
  const defaults = defaultHostContext();
  return { ...defaults, ...context, env: context.env ?? defaults.env, fs: { ...defaults.fs, ...(context.fs || {}) } };
}

function setupPaths(args, context) {
  const host = hostContext(context);
  inspectHost(args, host);
  const configuredHome = resolve(String(args['taskmem-home'] || args.taskmemHome || host.env.TASKMEM_HOME || join(host.home, '.taskmem')));
  const source = resolve(context.packageRoot || host.sourceRoot || moduleRoot);
  const taskmem = configuredHome === source
    ? { path: configuredHome }
    : resolveTaskmemHome(args, host);
  const project = resolveProjectParent(args, host);
  if (project.preconditions?.exists === false) throw new TaskmemError(`Project parent must exist before setup: ${project.path}`);
  let launcherArgs = args;
  if (args.binDir || args['bin-dir']) {
    const requested = canonicalPath(String(args.binDir || args['bin-dir']));
    const matched = String(host.env.PATH || '').split(delimiter).filter(Boolean)
      .find(member => canonicalPath(member) === requested);
    if (!matched) throw new TaskmemError('Explicit bin-dir must be an exact safe PATH member');
    launcherArgs = { ...args, binDir: matched, 'bin-dir': undefined };
  }
  const launcher = resolveBinTarget(launcherArgs, host);
  taskmem.path = canonicalPath(taskmem.path);
  project.path = canonicalPath(project.path);
  launcher.path = canonicalPath(launcher.path);
  const userRoot = canonicalPath(host.home || host.env.HOME || homedir());
  for (const path of [taskmem.path, project.path, launcher.path]) {
    if (!contained(userRoot, path)) throw new TaskmemError(`Setup target is outside the user home: ${path}`);
  }
  return { host, source, userRoot, taskmem, project, launcher };
}

function providerHome(driver, args) {
  const key = PROVIDER_HOME_KEYS[driver.id];
  const directory = ({ claude_code: '.claude', qoder_work: '.qoderwork' })[driver.id] || `.${driver.id}`;
  return canonicalPath(String(args[key] || join(args.home, directory)));
}

function providerFileSpecs(provider) {
  return PROVIDER_FILES[provider].map(entry => typeof entry === 'string'
    ? { key: entry, path: entry }
    : entry);
}

function providerHomeFromTargets(provider, targets) {
  const settings = targets.find(target => basename(target.target) === 'settings.json');
  if (settings) return dirname(settings.target);
  if (provider === 'qoder_work') {
    const skill = targets.find(target => basename(target.target) === 'SKILL.md');
    if (skill) return dirname(dirname(dirname(skill.target)));
  }
  return dirname(targets[0].target);
}

function providerArgs(args, paths, drivers) {
  const base = {
    ...args,
    env: paths.host.env,
    home: paths.host.home,
    taskmemHome: paths.taskmem.path,
    projectParent: paths.project.path,
    launcher: paths.launcher.path,
  };
  const filesByProvider = {};
  for (const driver of drivers) {
    const home = providerHome(driver, base);
    base[PROVIDER_HOME_KEYS[driver.id]] = home;
    const files = {};
    const directories = {};
    for (const spec of providerFileSpecs(driver.id)) {
      const target = join(home, spec.path);
      if (spec.type === 'directory') directories[spec.key] = state(target);
      else files[spec.key] = regularText(target);
    }
    filesByProvider[driver.id] = { files, directories };
  }
  return { base, filesByProvider };
}

function durableIntegration(entry) {
  return {
    provider: entry.provider,
    targets: entry.targets.map(target => ({
      kind: target.kind,
      target: target.target,
      owner: target.owner,
      plan: durableManagedPlan(target.plan),
    })),
  };
}

function launcherPlan(target, taskmemHome) {
  const before = regularText(target);
  const after = `#!/bin/sh\nexec node ${JSON.stringify(join(taskmemHome, 'bin', 'taskmem.mjs'))} "$@"\n`;
  if (before && before !== after) throw new TaskmemError(`Refusing to replace an unmanaged launcher: ${target}`);
  return {
    target,
    owner: 'taskmem-launcher',
    content: after,
    plan: {
      action: before === after ? 'adopt-launcher' : 'create-launcher',
      before_sha256: sha256(before),
      after_sha256: sha256(after),
      uninstall_sha256: sha256(''),
    },
  };
}

function publicOperation({ id, provider, path, action, before, resultSha, description }) {
  return {
    id,
    provider,
    path,
    action,
    precondition: before,
    precondition_sha256: stateBinding(before),
    result_sha256: resultSha.startsWith('sha256:') ? resultSha : `sha256:${resultSha}`,
    managed_region: description,
  };
}

function controlEntries(taskmemHome, kind = 'setup') {
  const parent = dirname(taskmemHome);
  const base = basename(taskmemHome);
  const names = lstatMaybe(parent)?.isDirectory() ? readdirSync(parent) : [];
  const exact = kind === 'setup'
    ? new Set([`${base}.setup.lock`, `${base}.setup-journal.json`])
    : new Set([`${base}.uninstall-journal.json`]);
  const prefixes = kind === 'setup'
    ? [`${base}.setup-journal.json.tmp-`]
    : [`${base}.uninstall-journal.json.tmp-`];
  return names.filter(name => exact.has(name) || prefixes.some(prefix => name.startsWith(prefix))).sort().map(name => join(parent, name));
}

function uninstallBackupEntries(taskmemHome) {
  const parent = dirname(taskmemHome);
  const prefix = `${basename(taskmemHome)}.uninstall-backup-`;
  return (lstatMaybe(parent)?.isDirectory() ? readdirSync(parent) : [])
    .filter(name => name.startsWith(prefix)).sort().map(name => join(parent, name));
}

function setupStageEntries(taskmemHome) {
  const parent = dirname(taskmemHome);
  const prefix = `${basename(taskmemHome)}.setup-stage-`;
  return (lstatMaybe(parent)?.isDirectory() ? readdirSync(parent) : [])
    .filter(name => name.startsWith(prefix)).sort().map(name => join(parent, name));
}

function requireDeadSetupStageOwner(pid, context) {
  try { (context.pidProbe || (owner => process.kill(owner, 0)))(pid); }
  catch (error) {
    if (error?.code === 'ESRCH') return;
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      throw new TaskmemError('TaskMem setup stage owner is live or permission-protected');
    }
    throw new TaskmemError(`TaskMem setup stage owner liveness probe failed: ${error?.code || error?.message || error}`);
  }
  throw new TaskmemError('TaskMem setup stage owner is live');
}

function setupStageMetadata(stage, taskmemHome, context = {}) {
  const entry = lstatMaybe(stage);
  if (!entry || entry.isSymbolicLink() || !entry.isDirectory() || (entry.mode & 0o777) !== 0o700) {
    throw new TaskmemError(`TaskMem setup stage is unsafe: ${stage}`);
  }
  const match = new RegExp(`^${basename(taskmemHome).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.setup-stage-([1-9][0-9]*)-([a-f0-9]{24})$`).exec(basename(stage));
  if (!match) throw new TaskmemError('TaskMem setup stage identity is invalid');
  const metadataPath = join(stage, '.taskmem-setup-stage.json');
  const metadataEntry = lstatMaybe(metadataPath);
  if (!metadataEntry || metadataEntry.isSymbolicLink() || !metadataEntry.isFile() || (metadataEntry.mode & 0o777) !== 0o600) {
    throw new TaskmemError('TaskMem setup stage metadata is unsafe');
  }
  let metadata;
  const bytes = readFileSync(metadataPath, 'utf8');
  try { metadata = JSON.parse(bytes); }
  catch (error) { throw new TaskmemError(`TaskMem setup stage metadata is invalid: ${error.message}`); }
  const expectedKeys = ['id', 'kind', 'runtime_sha256', 'stage_path', 'state', 'taskmem_home', 'version'];
  if (JSON.stringify(Object.keys(metadata).sort()) !== JSON.stringify(expectedKeys)
    || metadata.kind !== 'taskmem.setup-stage' || metadata.version !== 1
    || metadata.id !== `${match[1]}-${match[2]}` || metadata.stage_path !== stage
    || metadata.taskmem_home !== taskmemHome || !['preparing', 'ready'].includes(metadata.state)
    || (metadata.state === 'preparing' ? metadata.runtime_sha256 !== null : !validDigest(metadata.runtime_sha256))
    || bytes !== `${JSON.stringify(metadata)}\n`) {
    throw new TaskmemError('TaskMem setup stage metadata violates the content-free schema');
  }
  const names = readdirSync(stage).sort();
  if (names.some(name => !['.taskmem-setup-stage.json', 'runtime'].includes(name))) {
    throw new TaskmemError('TaskMem setup stage contains ambiguous evidence');
  }
  const runtime = join(stage, 'runtime');
  const runtimeState = state(runtime);
  if (runtimeState.exists && runtimeState.type !== 'directory') throw new TaskmemError('TaskMem setup stage runtime is unsafe');
  if (metadata.state === 'ready' && (!runtimeState.exists || runtimeState.sha256 !== metadata.runtime_sha256)) {
    throw new TaskmemError('TaskMem setup stage runtime differs from its metadata');
  }
  requireDeadSetupStageOwner(Number(match[1]), context);
  return {
    stage, metadataPath, runtime, metadata,
    identity: { dev: entry.dev, ino: entry.ino },
    evidence: [stage, metadataPath, runtime].map(path => {
      const current = state(path);
      return { path, state: current, state_sha256: stateBinding(current) };
    }),
  };
}

function inspectSetupStages(taskmemHome, context = {}) {
  const entries = setupStageEntries(taskmemHome);
  if (entries.length > 1) throw new TaskmemError('TaskMem setup stage evidence is ambiguous');
  return entries.map(stage => setupStageMetadata(stage, taskmemHome, context));
}

function refuseSetupControls(taskmemHome) {
  const entries = controlEntries(taskmemHome, 'setup');
  const stages = setupStageEntries(taskmemHome);
  if (entries.length || stages.length) {
    const unsafe = entries.find(path => {
      const entry = lstatMaybe(path);
      return entry?.isSymbolicLink() || (!entry?.isFile() && !entry?.isDirectory());
    });
    throw new TaskmemError(unsafe
      ? `Unsafe TaskMem setup control entry requires manual inspection: ${unsafe}`
      : 'An interrupted TaskMem setup transaction requires recovery');
  }
}

function setupModel(args = {}, context = {}) {
  const paths = setupPaths(args, context);
  refuseSetupControls(paths.taskmem.path);
  const detectionArgs = { ...args, env: paths.host.env, home: paths.host.home };
  const drivers = detectIntegrations(detectionArgs);
  const { base: common, filesByProvider } = providerArgs(args, paths, drivers);
  const integrations = drivers.map(driver => driver.planSetup({ ...common, ...filesByProvider[driver.id] }));
  const launcher = launcherPlan(paths.launcher.path, paths.taskmem.path);
  const runtimePlan = planRuntimeInstall({
    taskmemHome: paths.taskmem.path,
    projectParent: paths.project.path,
  }, { packageRoot: paths.source, env: paths.host.env, projectParent: paths.project.path });
  const manifest = buildInstallManifest({ ...runtimePlan, launcher, integrations }, integrations);
  const manifestContent = `${JSON.stringify(manifest, null, 2)}\n`;
  const operations = [];
  const runtimeBefore = state(paths.taskmem.path);
  const runtimeResult = stagedRuntimeHash(paths.source, manifestContent);
  operations.push(publicOperation({
    id: 'runtime', provider: 'taskmem', path: paths.taskmem.path,
    action: runtimePlan.action, before: runtimeBefore, resultSha: runtimeResult,
    description: 'TaskMem managed runtime tree',
  }));
  const launcherBefore = state(paths.launcher.path);
  operations.push(publicOperation({
    id: 'launcher', provider: 'taskmem', path: paths.launcher.path, action: launcher.plan.action,
    before: launcherBefore, resultSha: launcher.plan.after_sha256, description: 'TaskMem command launcher',
  }));
  for (const integration of integrations) {
    integration.targets.forEach((target, index) => {
      const qoderWorkSkillDirectory = integration.provider === 'qoder_work' && index === 0;
      const operationPath = target.target;
      const before = state(operationPath);
      let resultSha = target.plan.after_sha256;
      let action = target.plan.action;
      if (qoderWorkSkillDirectory) {
        const source = join(paths.source, 'templates', 'integrations', 'qoder-work');
        const expected = state(source);
        if (!expected.exists || expected.type !== 'directory') {
          throw new TaskmemError('Packaged QoderWork Skill directory is missing');
        }
        if (before.exists && (before.type !== 'directory' || before.mode !== expected.mode
          || before.sha256 !== expected.sha256)) {
          throw new TaskmemError(`Refusing to replace an unmanaged QoderWork Skill directory: ${operationPath}`);
        }
        resultSha = expected.sha256;
        action = before.exists ? 'adopt-managed-skill-directory' : 'create-managed-skill-directory';
      }
      operations.push(publicOperation({
        id: index === 0 ? integration.provider : `${integration.provider}:${index}`,
        provider: integration.provider, path: operationPath, action,
        before, resultSha,
        description: target.owner === 'taskmem-codex-hooks'
          ? `${target.owner} managed region; Codex hook trust is provider-owned and unverified until the user inspects /hooks`
          : `${target.owner} managed region`,
      }));
    });
  }
  const manifestPath = join(paths.taskmem.path, '.taskmem-install.json');
  operations.push(publicOperation({
    id: 'manifest', provider: 'taskmem', path: manifestPath, action: 'write-install-manifest',
    before: state(manifestPath), resultSha: sha256(manifestContent), description: 'Content-free TaskMem ownership manifest',
  }));
  const plan = {
    kind: 'taskmem.setup-plan', version: 1, plan_sha256: '',
    taskmem_home: paths.taskmem.path, bin_target: paths.launcher.path, project_parent: paths.project.path,
    integrations: integrations.map(entry => entry.provider), operations, requires_confirmation: true,
  };
  plan.plan_sha256 = planDigest(plan);
  return { plan, paths, drivers, integrations, launcher, runtimePlan, manifest, manifestContent };
}

export function buildSetupPlan(args = {}, context = {}) { return setupModel(args, context).plan; }

function setupArgsFromPlan(plan, context) {
  const args = {
    agents: plan.integrations.join(','), taskmemHome: plan.taskmem_home,
    projectParent: plan.project_parent, binDir: dirname(plan.bin_target),
    env: context.env, home: context.home || context.env?.HOME,
  };
  for (const provider of plan.integrations) {
    const operations = plan.operations.filter(item => item.provider === provider);
    if (operations.length) args[PROVIDER_HOME_KEYS[provider]] = providerHomeFromTargets(provider, operations.map(operation => ({ target: operation.path })));
  }
  return args;
}

function copyRuntime(source, staging, manifestContent) {
  mkdirSync(staging, { recursive: true, mode: 0o755 });
  chmodSync(staging, 0o755);
  for (const item of INSTALL_PATHS) cpSync(join(source, item), join(staging, item), { recursive: true, preserveTimestamps: true });
  writeFileSync(join(staging, '.taskmem-install.json'), manifestContent, { mode: 0o644 });
}

function createSetupStage(model, context = {}) {
  const id = `${process.pid}-${randomBytes(12).toString('hex')}`;
  const stage = `${model.plan.taskmem_home}.setup-stage-${id}`;
  const runtime = join(stage, 'runtime');
  const metadataPath = join(stage, '.taskmem-setup-stage.json');
  mkdirSync(stage, { mode: 0o700 });
  chmodSync(stage, 0o700);
  const metadata = {
    kind: 'taskmem.setup-stage', version: 1, id,
    taskmem_home: model.plan.taskmem_home, stage_path: stage,
    state: 'preparing', runtime_sha256: null,
  };
  writeFileSync(metadataPath, `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(metadataPath, 0o600);
  copyRuntime(model.paths.source, runtime, model.manifestContent);
  metadata.state = 'ready';
  metadata.runtime_sha256 = state(runtime).sha256;
  const temp = join(stage, '.taskmem-setup-stage.json.tmp');
  writeFileSync(temp, `${JSON.stringify(metadata)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(temp, 0o600);
  renameSync(temp, metadataPath);
  context.onSetupEvent?.('stage-ready');
  return { stage, runtime };
}

function transactionPlan(model, staging) {
  const operationById = new Map(model.plan.operations.map(operation => [operation.id, operation]));
  const runtime = operationById.get('runtime');
  const result = state(staging);
  if (runtime.result_sha256 !== `sha256:${result.sha256}`) throw new TaskmemError('Staged runtime result does not match the confirmed plan');
  const operations = [{ id: 'runtime', kind: 'directory', target: runtime.path, source: staging, mode: 0o755, precondition: runtime.precondition, result }];
  const launcher = operationById.get('launcher');
  operations.push({ id: 'launcher', kind: 'file', target: launcher.path, content: model.launcher.content, mode: 0o755, precondition: launcher.precondition, result: { exists: true, type: 'file', mode: 0o755, sha256: model.launcher.plan.after_sha256 } });
  for (const integration of model.integrations) {
    integration.targets.forEach((target, index) => {
      const id = index === 0 ? integration.provider : `${integration.provider}:${index}`;
      const visible = operationById.get(id);
      if (integration.provider === 'qoder_work' && index === 0) {
        const source = join(staging, 'templates', 'integrations', 'qoder-work');
        const result = state(source);
        if (visible.result_sha256 !== `sha256:${result.sha256}`) {
          throw new TaskmemError('Staged QoderWork Skill directory differs from the confirmed plan');
        }
        operations.push({
          id, kind: 'directory', target: target.target, source,
          mode: visible.precondition.exists ? visible.precondition.mode : 0o755,
          precondition: visible.precondition,
          result: { ...result, mode: visible.precondition.exists ? visible.precondition.mode : 0o755 },
        });
        return;
      }
      operations.push({ id, kind: 'file', target: target.target, content: target.plan.after, mode: visible.precondition.exists ? visible.precondition.mode : 0o600, precondition: visible.precondition, result: { exists: true, type: 'file', mode: visible.precondition.exists ? visible.precondition.mode : 0o600, sha256: target.plan.after_sha256 } });
    });
  }
  const manifest = operationById.get('manifest');
  operations.push({ id: 'manifest', kind: 'file', target: manifest.path, content: model.manifestContent, mode: 0o644, precondition: manifest.precondition, result: { exists: true, type: 'file', mode: 0o644, sha256: sha256(model.manifestContent) } });
  return { kind: 'taskmem.setup-transaction', version: 1, user_root: model.paths.userRoot, taskmem_home: model.paths.taskmem.path, operations };
}

export function applySetupPlan(plan, options = {}, context = {}) {
  if (plan?.kind !== 'taskmem.setup-plan' || planDigest(plan) !== plan.plan_sha256) throw new TaskmemError('Setup plan digest is invalid');
  if (options.dryRun) return { ...plan, dry_run: true };
  if (options.confirmedPlanSha256 !== plan.plan_sha256) throw new TaskmemError('Setup confirmation digest does not match the plan');
  const model = setupModel(setupArgsFromPlan(plan, context), context);
  if (model.plan.plan_sha256 !== plan.plan_sha256) throw new TaskmemError('Filesystem drift changed the current plan after preview');
  let staging = null;
  try {
    staging = createSetupStage(model, context);
    const transaction = transactionPlan(model, staging.runtime);
    const committed = applyTransaction(transaction, { ...context.transaction, doctor: () => {
      const result = doctorTaskmem(setupArgsFromPlan(plan, context), { ...context, ignoreInterruptedTransaction: true });
      if (!result.ok) throw new TaskmemError('Structural doctor rejected setup');
    } });
    return { ok: true, kind: 'taskmem.setup-result', installed: true, plan_sha256: plan.plan_sha256, transaction_id: committed.transaction_id };
  } finally {
    if (staging !== null) rmSync(staging.stage, { recursive: true, force: true });
  }
}

function validDigest(value) { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }

function safeRelativeFile(file) {
  return typeof file === 'string' && file.length > 0 && !isAbsolute(file)
    && relative('/', resolve('/', file)) === file && !file.startsWith('..');
}

function readManifest(taskmemHome, userRoot = null) {
  const path = join(taskmemHome, '.taskmem-install.json');
  const entry = lstatMaybe(path);
  if (!entry) throw new TaskmemError(`Managed TaskMem install manifest is missing: ${path}`);
  if (entry.isSymbolicLink() || !entry.isFile()) throw new TaskmemError('TaskMem install manifest is unsafe');
  let manifest;
  try { manifest = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new TaskmemError(`Invalid TaskMem install manifest: ${error.message}`); }
  if (manifest.manifest_version !== 2 || !manifest.runtime?.files || !Array.isArray(manifest.integrations)) {
    throw new TaskmemError('TaskMem install manifest is not a managed setup manifest');
  }
  const files = Object.entries(manifest.runtime.files);
  if (files.some(([file, hash]) => !safeRelativeFile(file) || !validDigest(hash))
    || manifest.runtime.sha256 !== sha256(JSON.stringify(files.sort(([left], [right]) => left.localeCompare(right))))) {
    throw new TaskmemError('TaskMem install manifest runtime ownership is invalid');
  }
  const ownershipPaths = [manifest.launcher?.target, ...manifest.integrations.flatMap(integration => (integration.targets || []).map(target => target.target))];
  if (!manifest.launcher?.owner || !manifest.launcher?.plan || ownershipPaths.some(target => typeof target !== 'string' || !isAbsolute(target) || resolve(target) !== target)
    || (userRoot && ownershipPaths.some(target => !contained(userRoot, target)))) {
    throw new TaskmemError('TaskMem install manifest ownership paths are invalid');
  }
  if (!manifest.launcher.plan.action || ['before_sha256', 'after_sha256', 'uninstall_sha256'].some(key => !validDigest(manifest.launcher.plan[key]))) {
    throw new TaskmemError('TaskMem install manifest launcher provenance is invalid');
  }
  const providers = new Set();
  for (const integration of manifest.integrations) {
    if (!['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work'].includes(integration.provider) || providers.has(integration.provider)
      || !Array.isArray(integration.targets) || !integration.targets.length) throw new TaskmemError('TaskMem install manifest integration ownership is invalid');
    providers.add(integration.provider);
    for (const target of integration.targets) {
      if (!target.owner || !target.plan || ['before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256'].some(key => !validDigest(target.plan[key]))) {
        throw new TaskmemError('TaskMem install manifest integration provenance is invalid');
      }
    }
  }
  return manifest;
}

function installedRuntimeFiles(root) {
  const files = [];
  function visit(current) {
    for (const name of readdirSync(current).sort()) {
      if (current === root && name === '.taskmem-install.json') continue;
      const path = join(current, name);
      const entry = lstatSync(path);
      if (current === root && name === '.runtime') {
        if (entry.isSymbolicLink() || !entry.isDirectory()) throw new TaskmemError('Managed runtime private state directory is unsafe');
        continue;
      }
      if (entry.isSymbolicLink()) throw new TaskmemError(`Managed runtime contains a symbolic link: ${relative(root, path)}`);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) files.push(relative(root, path));
      else throw new TaskmemError(`Managed runtime contains an unsupported entry: ${relative(root, path)}`);
    }
  }
  visit(root);
  return files;
}

function assertRuntimeIntegrity(taskmemHome, manifest) {
  const expectedFiles = Object.keys(manifest.runtime.files).sort();
  const actualFiles = installedRuntimeFiles(taskmemHome);
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) throw new TaskmemError('TaskMem runtime inventory drifted');
  for (const [file, expected] of Object.entries(manifest.runtime.files)) {
    const path = join(taskmemHome, file);
    const entry = lstatMaybe(path);
    if (!entry?.isFile() || entry.isSymbolicLink() || sha256(readFileSync(path)) !== expected) {
      throw new TaskmemError(`TaskMem runtime file drifted: ${file}`);
    }
  }
}

function lifecycleArgs(args, context, manifest, integration) {
  const files = {};
  const directories = {};
  for (const target of integration.targets) {
    if (target.kind === 'managed-directory') directories[basename(target.target)] = state(target.target);
    else files[basename(target.target)] = regularText(target.target);
  }
  return {
    ...args, env: context.env, home: context.home || context.env?.HOME,
    taskmemHome: canonicalPath(String(args.taskmemHome || args['taskmem-home'] || context.env?.TASKMEM_HOME || join(context.home, '.taskmem'))),
    projectParent: manifest.project_parent,
    [PROVIDER_HOME_KEYS[integration.provider]]: providerHomeFromTargets(integration.provider, integration.targets),
    files, directories, installedPlan: integration,
  };
}

function interrupted(taskmemHome, { ownedLock = null } = {}) {
  const lockPath = `${taskmemHome}.setup.lock`;
  const setupEntries = controlEntries(taskmemHome, 'setup')
    .filter(path => !(ownedLock && path === lockPath && sameIdentity(path, ownedLock)));
  return setupEntries.length > 0 || controlEntries(taskmemHome, 'uninstall').length > 0
    || uninstallBackupEntries(taskmemHome).length > 0 || setupStageEntries(taskmemHome).length > 0;
}

function recoveryEvidence(args = {}, context = {}) {
  const host = hostContext(context);
  const taskmemHome = canonicalPath(String(args.taskmemHome || args['taskmem-home'] || host.env.TASKMEM_HOME || join(host.home, '.taskmem')));
  const userRoot = canonicalPath(host.home || host.env.HOME);
  if (!contained(userRoot, taskmemHome)) throw new TaskmemError('TaskMem recovery target is outside the user home');
  const setup = controlEntries(taskmemHome, 'setup');
  const uninstall = controlEntries(taskmemHome, 'uninstall');
  const backups = uninstallBackupEntries(taskmemHome);
  const stages = inspectSetupStages(taskmemHome, context);
  const lockPath = `${taskmemHome}.setup.lock`;
  const setupSpecific = setup.filter(path => path !== lockPath);
  const uninstallSpecific = [...uninstall, ...backups];
  if (setupSpecific.length && uninstallSpecific.length) {
    throw new TaskmemError('TaskMem recovery evidence is ambiguous between setup and uninstall');
  }
  let recoveryType = setupSpecific.length || stages.length ? 'setup' : uninstallSpecific.length ? 'uninstall' : null;
  if (!recoveryType && setup.includes(lockPath)) {
    recoveryType = args.recoveryTypeHint === 'setup' ? 'setup' : 'uninstall';
  }
  if (!recoveryType) return null;
  if (recoveryType === 'setup') {
    const transaction = inspectInterruptedTransactionEvidence({ taskmemHome });
    const entriesByPath = new Map(transaction.evidence.map(item => [item.path, {
      path: item.path, state: item.state, state_sha256: stateBinding(item.state),
    }]));
    for (const stage of stages) for (const item of stage.evidence) entriesByPath.set(item.path, item);
    const entries = [...entriesByPath.values()].sort((left, right) => left.path.localeCompare(right.path));
    return { taskmemHome, userRoot, recoveryType, entries, stages };
  }
  const entries = [...new Set([...setup.filter(path => path === lockPath), ...uninstallSpecific])].sort();
  return {
    taskmemHome,
    userRoot,
    recoveryType,
    stages: [], entries: entries.map(path => {
      const current = state(path);
      return { path, state: current, state_sha256: stateBinding(current) };
    }),
  };
}

function recoveryEvidenceBinding(evidence) {
  const lockPath = `${evidence.taskmemHome}.setup.lock`;
  return digest(evidence.entries.filter(item => item.path !== lockPath));
}

export function buildRecoveryPlan(args = {}, context = {}) {
  const evidence = recoveryEvidence(args, context);
  if (!evidence) return null;
  const plan = {
    kind: 'taskmem.recovery-plan', version: 1, plan_sha256: '',
    taskmem_home: evidence.taskmemHome, recovery_type: evidence.recoveryType,
    evidence: evidence.entries,
    recovery_evidence_sha256: recoveryEvidenceBinding(evidence),
    stale_setup_stages: evidence.stages.map(stage => stage.stage),
    requires_confirmation: true,
  };
  plan.plan_sha256 = planDigest(plan);
  return plan;
}

export function applyRecoveryPlan(plan, options = {}, context = {}) {
  if (plan?.kind !== 'taskmem.recovery-plan' || planDigest(plan) !== plan.plan_sha256) {
    throw new TaskmemError('Recovery plan digest is invalid');
  }
  if (options.dryRun) return { ...plan, dry_run: true };
  if (options.confirmedPlanSha256 !== plan.plan_sha256) {
    throw new TaskmemError('Recovery confirmation digest does not match the plan');
  }
  const args = {
    taskmemHome: plan.taskmem_home,
    home: context.home || context.env?.HOME,
    env: context.env,
    recoveryTypeHint: plan.recovery_type,
  };
  const current = buildRecoveryPlan(args, context);
  if (!current || current.plan_sha256 !== plan.plan_sha256) {
    throw new TaskmemError('Filesystem drift changed the current recovery plan after preview');
  }
  context.onRecoveryEvent?.('after-recompute');
  let lockedStages = [];
  const validateExpectedRecoveryEvidence = () => {
    const locked = recoveryEvidence(args, context);
    if (!locked || recoveryEvidenceBinding(locked) !== plan.recovery_evidence_sha256) {
      throw new TaskmemError('Confirmed recovery evidence changed before the shared lock was acquired');
    }
    lockedStages = locked.stages.map(stage => ({ path: stage.stage, identity: stage.identity }));
  };
  const afterSuccessfulRecoveryBeforeUnlock = () => {
    context.onRecoveryEvent?.('after-recovery-before-unlock');
    if (!plan.stale_setup_stages.length) return;
    const currentStages = inspectSetupStages(plan.taskmem_home, context);
    if (JSON.stringify(currentStages.map(stage => stage.stage)) !== JSON.stringify(plan.stale_setup_stages)) {
      throw new TaskmemError('Confirmed setup stage identity changed before cleanup');
    }
    for (const stage of currentStages) {
      const expected = plan.evidence.find(item => item.path === stage.stage);
      const locked = lockedStages.find(item => item.path === stage.stage);
      const actual = state(stage.stage);
      if (!expected || expected.state_sha256 !== stateBinding(actual)
        || !locked || stage.identity.dev !== locked.identity.dev || stage.identity.ino !== locked.identity.ino) {
        throw new TaskmemError('Confirmed setup stage state changed before cleanup');
      }
      assertPhysicalContainment(canonicalPath(context.home || context.env?.HOME), stage.stage, 'TaskMem setup stage cleanup');
      rmSync(stage.stage, { recursive: true, force: true });
    }
  };
  const recovered = plan.recovery_type === 'setup'
    ? recoverInterruptedTransaction({ taskmemHome: plan.taskmem_home }, {
      ...(context.transaction || context), validateExpectedRecoveryEvidence, afterSuccessfulRecoveryBeforeUnlock,
    })
    : recoverInterruptedUninstall(args, { ...context, validateExpectedRecoveryEvidence });
  return {
    ok: true, kind: 'taskmem.recovery-result', recovered: true,
    recovery_type: plan.recovery_type, plan_sha256: plan.plan_sha256,
    action: recovered.action,
  };
}

export function doctorTaskmem(args = {}, context = {}) {
  const host = hostContext(context);
  const taskmemHome = canonicalPath(String(args.taskmemHome || args['taskmem-home'] || host.env.TASKMEM_HOME || join(host.home, '.taskmem')));
  if (!context.ignoreInterruptedTransaction && interrupted(taskmemHome)) {
    const stageShaped = setupStageEntries(taskmemHome).length > 0;
    const recoveryType = stageShaped ? 'setup' : recoveryEvidence(args, context)?.recoveryType || 'setup';
    return {
      ok: false, ready: false, kind: 'taskmem.doctor', runtime: 'interrupted', launcher: 'interrupted',
      interruption: recoveryType, integrations: {}, project_parent: 'unverified',
      pending_actions: [`Run taskmem ${recoveryType} --dry-run to preview and confirm recovery before making new changes.`],
    };
  }
  const manifest = readManifest(taskmemHome, canonicalPath(host.home || host.env.HOME));
  let runtime = 'healthy';
  try {
    assertRuntimeIntegrity(taskmemHome, manifest);
  } catch { runtime = 'drifted'; }
  const launcherPath = manifest.launcher?.target;
  const expectedLauncher = launcherPath && manifest.launcher.plan?.after_sha256;
  const launcherState = launcherPath ? state(launcherPath) : ABSENT;
  const pathMembers = String(host.env.PATH || '').split(delimiter).filter(Boolean).flatMap(member => {
    try {
      const canonical = canonicalPath(member);
      return lstatMaybe(canonical)?.isDirectory() ? [canonical] : [];
    } catch { return []; }
  });
  const launcher = launcherState.exists && launcherState.sha256 === expectedLauncher
    && (launcherState.mode & 0o111) !== 0 && pathMembers.includes(dirname(launcherPath)) ? 'healthy' : 'drifted';
  let projectParent = 'healthy';
  try {
    const current = state(manifest.project_parent);
    if (!current.exists || current.type !== 'directory') throw new Error('missing project parent');
    resolveProjectParent({ projectParent: manifest.project_parent }, host);
  }
  catch { projectParent = 'drifted'; }
  const integrations = {};
  const integrationStructuralHealth = {};
  const pendingActions = [];
  for (const installed of manifest.integrations) {
    const driver = integrationDrivers.find(candidate => candidate.id === installed.provider);
    if (!driver) {
      integrations[installed.provider] = 'unsupported';
      integrationStructuralHealth[installed.provider] = 'unsupported';
      continue;
    }
    let result;
    try { result = driver.verify(lifecycleArgs(args, host, manifest, installed)); }
    catch { result = { status: 'drifted' }; }
    const pendingStructuralStatus = ['configured_pending_consent', 'consent_state_unverified'].includes(result.status);
    const structuralStatus = result.structural_status || (pendingStructuralStatus ? 'healthy' : result.status);
    integrationStructuralHealth[installed.provider] = structuralStatus;
    if (result.provider_hook_trust === 'unverified' && structuralStatus === 'healthy') {
      integrations[installed.provider] = 'configured_provider_trust_unverified';
      pendingActions.push('Open Codex /hooks and verify the installed TaskMem SessionStart and Stop hooks are trusted and enabled; TaskMem will not write or infer hook trust approval.');
    } else {
      integrations[installed.provider] = result.status;
    }
    if (result.status === 'configured_pending_consent') {
      pendingActions.push('Approve the exact TaskMem pre_llm_call command through Hermes provider-native first-use consent.');
    } else if (result.status === 'consent_state_unverified') {
      pendingActions.push('Inspect Hermes provider-native consent state; TaskMem will not repair or replace it.');
    }
  }
  const structuralStatuses = [runtime, launcher, projectParent, ...Object.values(integrationStructuralHealth)];
  const structurallyOkay = (context.ignoreInterruptedTransaction || !interrupted(taskmemHome))
    && structuralStatuses.every(status => status === 'healthy');
  const ready = structurallyOkay && Object.values(integrations).every(status => status === 'healthy');
  return {
    ok: structurallyOkay,
    ready,
    kind: 'taskmem.doctor',
    runtime,
    launcher,
    integrations,
    integration_structural_health: integrationStructuralHealth,
    project_parent: projectParent,
    pending_actions: pendingActions,
  };
}

function uninstallModel(args = {}, context = {}) {
  const host = hostContext(context);
  inspectHost(args, host);
  const taskmemHome = canonicalPath(String(args.taskmemHome || args['taskmem-home'] || host.env.TASKMEM_HOME || join(host.home, '.taskmem')));
  const userRoot = canonicalPath(host.home || host.env.HOME);
  if (!contained(userRoot, taskmemHome)) throw new TaskmemError('Uninstall target is outside the user home');
  if (interrupted(taskmemHome, { ownedLock: context.ownedUninstallLock })) throw new TaskmemError('An interrupted TaskMem setup transaction must be recovered before uninstall');
  const manifest = readManifest(taskmemHome, canonicalPath(host.home || host.env.HOME));
  assertRuntimeIntegrity(taskmemHome, manifest);
  // This validates every runtime hash and rejects unmanaged or changed runtime files.
  inspectRuntimeInstall({ taskmemHome }, { packageRoot: context.packageRoot || moduleRoot, env: host.env });
  const operations = [];
  const details = [];
  let revocationGuidance = null;
  for (const installed of manifest.integrations) {
    const driver = integrationDrivers.find(candidate => candidate.id === installed.provider);
    if (!driver) throw new TaskmemError(`Unsupported managed integration: ${installed.provider}`);
    const planned = driver.planUninstall(lifecycleArgs(args, host, manifest, installed));
    if (planned.provider_native_revocation_guidance) revocationGuidance = planned.provider_native_revocation_guidance;
    planned.targets.forEach((target, index) => {
      const before = state(target.target);
      const id = index === 0 ? installed.provider : `${installed.provider}:${index}`;
      operations.push(publicOperation({ id, provider: installed.provider, path: target.target, action: target.plan.action, before, resultSha: target.plan.after_sha256, description: `${target.owner} managed region only` }));
      details.push({
        id,
        target: target.target,
        content: target.plan.after,
        mode: before.mode,
        remove_directory: target.kind === 'managed-directory',
      });
    });
  }
  const launcherPath = manifest.launcher?.target;
  if (!launcherPath) throw new TaskmemError('Managed setup launcher provenance is missing');
  const launcherBefore = state(launcherPath);
  if (!launcherBefore.exists || launcherBefore.sha256 !== manifest.launcher.plan.after_sha256) throw new TaskmemError('Refusing uninstall after launcher drift');
  operations.push(publicOperation({ id: 'launcher', provider: 'taskmem', path: launcherPath, action: 'remove-launcher', before: launcherBefore, resultSha: sha256(''), description: 'TaskMem command launcher' }));
  const runtimeBefore = state(taskmemHome);
  operations.push(publicOperation({ id: 'runtime', provider: 'taskmem', path: taskmemHome, action: 'remove-runtime', before: runtimeBefore, resultSha: sha256(''), description: 'TaskMem managed runtime tree; project .taskmem directories are out of scope' }));
  const plan = {
    kind: 'taskmem.uninstall-plan', version: 1, plan_sha256: '', taskmem_home: taskmemHome,
    bin_target: launcherPath, project_parent: manifest.project_parent,
    integrations: manifest.integrations.map(entry => entry.provider), operations, requires_confirmation: true,
    provider_native_revocation_guidance: revocationGuidance,
  };
  plan.plan_sha256 = planDigest(plan);
  return { plan, details, manifest, host };
}

export function buildUninstallPlan(args = {}, context = {}) { return uninstallModel(args, context).plan; }

function uninstallArgsFromPlan(plan, context) {
  const args = { taskmemHome: plan.taskmem_home, env: context.env, home: context.home || context.env?.HOME };
  for (const provider of plan.integrations) {
    const operations = plan.operations.filter(item => item.provider === provider);
    if (operations.length) args[PROVIDER_HOME_KEYS[provider]] = providerHomeFromTargets(provider, operations.map(operation => ({ target: operation.path })));
  }
  return args;
}

function sameIdentity(path, identity) {
  try {
    const entry = lstatSync(path);
    return entry.isFile() && !entry.isSymbolicLink() && entry.dev === identity.dev && entry.ino === identity.ino;
  } catch { return false; }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === 'EPERM'; }
}

function inspectLock(path) {
  const entry = lstatMaybe(path);
  if (!entry || entry.isSymbolicLink() || !entry.isFile() || (entry.mode & 0o777) !== 0o600) {
    throw new TaskmemError('TaskMem uninstall lock is unsafe');
  }
  const bytes = readFileSync(path, 'utf8');
  let owner;
  try { owner = JSON.parse(bytes); } catch { throw new TaskmemError('TaskMem uninstall lock is invalid JSON'); }
  if (!Number.isInteger(owner?.pid) || owner.pid <= 0 || Object.keys(owner).length !== 1
    || bytes !== `${JSON.stringify({ pid: owner.pid })}\n`) throw new TaskmemError('TaskMem uninstall lock is not canonical');
  return { pid: owner.pid, dev: entry.dev, ino: entry.ino };
}

function failUninstall(context, label, kind = 'uninstallFailpoint') {
  context.onUninstallEvent?.(label);
  if (context[kind] === label) {
    const error = new TaskmemError(kind === 'uninstallCrashAt' ? `Simulated uninstall process death at ${label}` : `Injected uninstall failure at ${label}`);
    if (kind === 'uninstallCrashAt') error.simulatedCrash = true;
    throw error;
  }
}

function acquireSimpleLock(path, context = {}, { recovery = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  let fd = null;
  let identity = null;
  try {
    fd = openSync(path, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    const opened = fstatSync(fd);
    identity = { dev: opened.dev, ino: opened.ino };
    failUninstall(context, 'lock-opened', 'uninstallLockFailpoint');
    writeFileSync(fd, `${JSON.stringify({ pid: process.pid })}\n`);
    failUninstall(context, 'lock-written', 'uninstallLockFailpoint');
    closeSync(fd);
    fd = null;
    failUninstall(context, 'lock-closed', 'uninstallLockFailpoint');
    if (!sameIdentity(path, identity)) throw new TaskmemError('TaskMem uninstall lock ownership changed during acquisition');
    return identity;
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch { /* preserve original acquisition error */ } }
    if (identity && sameIdentity(path, identity)) rmSync(path, { force: true });
    if (error?.code !== 'EEXIST' || !recovery) throw error;
  }
  const owner = inspectLock(path);
  if (pidAlive(owner.pid)) throw new TaskmemError('TaskMem uninstall lock is owned by a live process');
  if (!sameIdentity(path, owner)) throw new TaskmemError('TaskMem uninstall lock ownership changed before stale reclaim');
  rmSync(path, { force: true });
  return acquireSimpleLock(path, context, { recovery: false });
}

function releaseSimpleLock(path, identity) {
  if (!sameIdentity(path, identity)) throw new TaskmemError('TaskMem uninstall lock ownership changed before release');
  rmSync(path, { force: true });
}

function journalBinding(journal) {
  const copy = structuredClone(journal);
  delete copy.binding_sha256;
  return digest(copy);
}

function validateJournal(journal, taskmemHome, userRoot) {
  if (journal?.kind !== 'taskmem.uninstall-journal' || journal.version !== 1) throw new TaskmemError('TaskMem uninstall recovery journal identity is invalid');
  if (!Number.isInteger(journal.generation) || journal.generation < 0) throw new TaskmemError('TaskMem uninstall recovery journal generation is invalid');
  if (!['preparing', 'applying', 'committing'].includes(journal.phase)) throw new TaskmemError('TaskMem uninstall recovery journal phase is invalid');
  if (journal.taskmem_home !== taskmemHome) throw new TaskmemError('TaskMem uninstall recovery journal taskmem_home is invalid');
  if (journal.user_root !== userRoot) throw new TaskmemError('TaskMem uninstall recovery journal user_root is invalid');
  if (!Array.isArray(journal.operations) || !journal.operations.length) throw new TaskmemError('TaskMem uninstall recovery journal operations are invalid');
  if (journal.binding_sha256 !== journalBinding(journal)) throw new TaskmemError('TaskMem uninstall recovery journal binding is invalid');
  if (!contained(userRoot, journal.taskmem_home) || !contained(userRoot, journal.backup_root)
    || !/^[0-9]+-[a-z0-9]+$/.test(journal.transaction_id)
    || journal.backup_root !== `${taskmemHome}.uninstall-backup-${journal.transaction_id}`) {
    throw new TaskmemError('TaskMem uninstall recovery journal path binding is invalid');
  }
  const ids = journal.operations.map(operation => operation.id);
  if (new Set(ids).size !== ids.length || ids.at(-2) !== 'launcher' || ids.at(-1) !== 'runtime') {
    throw new TaskmemError('TaskMem uninstall recovery operation order is invalid');
  }
  for (let index = 0; index < journal.operations.length; index += 1) {
    const operation = journal.operations[index];
    if (!contained(userRoot, operation.path) || resolve(operation.path) !== operation.path
      || !['pending', 'completed'].includes(operation.state)
      || !['pending', 'complete', 'absent'].includes(operation.snapshot_state)
      || stateBinding(operation.before) !== operation.before_binding_sha256
      || stateBinding(operation.after) !== operation.after_binding_sha256) {
      throw new TaskmemError('TaskMem uninstall recovery operation binding is invalid');
    }
    if (operation.snapshot_locator !== null
      && (operation.snapshot_locator !== String(index)
        || dirname(join(journal.backup_root, operation.snapshot_locator)) !== journal.backup_root)) {
      throw new TaskmemError('TaskMem uninstall recovery snapshot locator is invalid');
    }
    const providerOperation = !['launcher', 'runtime'].includes(operation.id);
    const managedDirectoryRemoval = providerOperation
      && operation.before.type === 'directory' && operation.after.exists === false;
    if (managedDirectoryRemoval) {
      if (operation.forward_locator !== null || operation.forward_sha256 !== null || operation.forward_state !== 'absent'
        || operation.rollback_locator !== null || operation.rollback_sha256 !== null || operation.rollback_state !== 'absent') {
        throw new TaskmemError('TaskMem uninstall managed-directory artifact binding is invalid');
      }
    } else if (providerOperation) {
      if (operation.forward_locator !== `forward-${index}` || operation.rollback_locator !== `rollback-${index}`
        || operation.forward_sha256 !== operation.after.sha256 || operation.rollback_sha256 !== operation.before.sha256
        || !['pending', 'complete', 'published'].includes(operation.forward_state)
        || !['pending', 'complete', 'published'].includes(operation.rollback_state)) {
        throw new TaskmemError('TaskMem uninstall recovery artifact binding is invalid');
      }
    } else if (operation.forward_locator !== null || operation.forward_sha256 !== null
      || operation.forward_state !== 'absent'
      || (operation.id === 'launcher'
        ? operation.rollback_locator !== `rollback-${index}` || operation.rollback_sha256 !== operation.before.sha256
          || !['pending', 'complete', 'published'].includes(operation.rollback_state)
        : operation.rollback_locator !== null || operation.rollback_sha256 !== null || operation.rollback_state !== 'absent')) {
      throw new TaskmemError('TaskMem uninstall recovery artifact binding is invalid');
    }
  }
  const backupEntry = lstatMaybe(journal.backup_root);
  if (backupEntry && (backupEntry.isSymbolicLink() || !backupEntry.isDirectory() || (backupEntry.mode & 0o777) !== 0o700)) {
    throw new TaskmemError('TaskMem uninstall recovery backup root is unsafe');
  }
  if (!backupEntry && (journal.phase === 'applying'
    || (journal.phase === 'preparing' && journal.operations.some(operation => operation.snapshot_state !== 'pending' && operation.snapshot_state !== 'absent')))) {
    throw new TaskmemError('TaskMem uninstall recovery backup root is missing');
  }
  return journal;
}

function immutableJournalContract(journal) {
  const copy = structuredClone(journal);
  delete copy.binding_sha256;
  delete copy.generation;
  delete copy.phase;
  for (const operation of copy.operations) {
    delete operation.snapshot_state;
    delete operation.state;
    delete operation.forward_state;
    delete operation.rollback_state;
  }
  return copy;
}

function validateUninstallJournalSuccessor(primary, successor) {
  if (successor.generation !== primary.generation + 1
    || JSON.stringify(immutableJournalContract(primary)) !== JSON.stringify(immutableJournalContract(successor))) {
    throw new TaskmemError('TaskMem uninstall journal temp is not the unique immutable successor');
  }
  const dynamic = [];
  primary.operations.forEach((operation, index) => {
    for (const field of ['snapshot_state', 'state', 'forward_state', 'rollback_state']) {
      if (operation[field] !== successor.operations[index][field]) dynamic.push({ index, field, before: operation[field], after: successor.operations[index][field] });
    }
  });
  if (primary.phase !== successor.phase) {
    const legal = dynamic.length === 0
      && ((primary.phase === 'preparing' && successor.phase === 'applying'
        && primary.operations.every(operation => ['complete', 'absent'].includes(operation.snapshot_state)
          && ['complete', 'absent'].includes(operation.forward_state)))
        || (primary.phase === 'applying' && successor.phase === 'committing'
          && primary.operations.every(operation => operation.state === 'completed')));
    if (legal) return;
    throw new TaskmemError('TaskMem uninstall journal phase transition is invalid');
  }
  if (dynamic.length !== 1) throw new TaskmemError('TaskMem uninstall journal successor transition is invalid');
  const change = dynamic[0];
  const firstSnapshot = primary.operations.findIndex(operation => operation.snapshot_state === 'pending');
  const firstForward = primary.operations.findIndex(operation => operation.forward_state === 'pending');
  const firstOperation = primary.operations.findIndex(operation => operation.state === 'pending');
  const lastRollback = primary.operations.findLastIndex(operation => operation.state === 'completed'
    && ['pending', 'complete'].includes(operation.rollback_state));
  const legal = primary.phase === 'preparing'
    && ((change.field === 'snapshot_state' && change.index === firstSnapshot && change.before === 'pending' && change.after === 'complete')
      || (change.field === 'forward_state' && firstSnapshot === -1 && change.index === firstForward && change.before === 'pending' && change.after === 'complete'))
    || primary.phase === 'applying'
      && change.field === 'state' && change.index === firstOperation && change.before === 'pending' && change.after === 'completed'
    || primary.phase === 'applying'
      && change.field === 'rollback_state' && change.index === lastRollback
      && ((change.before === 'pending' && change.after === 'complete') || (change.before === 'complete' && change.after === 'published'));
  if (!legal) throw new TaskmemError('TaskMem uninstall journal successor transition is invalid');
}

function writeJournal(path, journal, context, { initial = false } = {}) {
  assertPhysicalContainment(journal.user_root, path, 'TaskMem uninstall journal');
  const next = structuredClone(journal);
  if (!initial) next.generation += 1;
  next.binding_sha256 = journalBinding(next);
  const temp = `${path}.tmp-${next.transaction_id}`;
  assertPhysicalContainment(journal.user_root, temp, 'TaskMem uninstall journal temp');
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(temp, 0o600);
  failUninstall(context, 'after-journal-temp', 'uninstallCrashAt');
  renameSync(temp, path);
  Object.assign(journal, next);
}

function parseJournal(path, taskmemHome, userRoot) {
  assertPhysicalContainment(userRoot, path, 'TaskMem uninstall recovery journal');
  const entry = lstatMaybe(path);
  if (!entry || entry.isSymbolicLink() || !entry.isFile() || (entry.mode & 0o777) !== 0o600) {
    throw new TaskmemError('TaskMem uninstall recovery journal entry is unsafe');
  }
  let value;
  try { value = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new TaskmemError(`TaskMem uninstall recovery journal is invalid: ${error.message}`); }
  return validateJournal(value, taskmemHome, userRoot);
}

function artifactPath(journal, locator) { return locator === null ? null : join(journal.backup_root, locator); }

function validateRecoveryPaths(journal, journalPath) {
  assertPhysicalContainment(journal.user_root, journalPath, 'TaskMem uninstall recovery journal');
  assertPhysicalContainment(journal.user_root, journal.backup_root, 'TaskMem uninstall recovery backup');
  for (const operation of journal.operations) {
    assertPhysicalContainment(journal.user_root, operation.path, `TaskMem uninstall recovery target ${operation.id}`);
    for (const locator of [operation.snapshot_locator, operation.forward_locator, operation.rollback_locator]) {
      if (locator !== null) assertPhysicalContainment(journal.user_root, artifactPath(journal, locator), `TaskMem uninstall recovery artifact ${operation.id}`);
    }
  }
  assertPhysicalContainment(journal.user_root, join(journal.backup_root, 'runtime'), 'TaskMem uninstall runtime recovery artifact');
}

function readRecoveryJournal(taskmemHome, userRoot) {
  const primaryPath = `${taskmemHome}.uninstall-journal.json`;
  const entries = controlEntries(taskmemHome, 'uninstall');
  const temps = entries.filter(path => path !== primaryPath);
  assertPhysicalContainment(userRoot, primaryPath, 'TaskMem uninstall recovery journal');
  for (const tempPath of temps) assertPhysicalContainment(userRoot, tempPath, 'TaskMem uninstall recovery journal temp');
  if (temps.length > 1) throw new TaskmemError('TaskMem uninstall recovery has ambiguous journal temp candidates');
  const primary = lstatMaybe(primaryPath) ? parseJournal(primaryPath, taskmemHome, userRoot) : null;
  const temp = temps.length ? parseJournal(temps[0], taskmemHome, userRoot) : null;
  if (!primary && !temp) return null;
  if (!primary) {
    if (temp.generation !== 0 || temp.phase !== 'preparing'
      || temp.operations.some(operation => operation.state !== 'pending'
        || !['pending', 'absent'].includes(operation.snapshot_state)
        || !['pending', 'absent'].includes(operation.forward_state)
        || !['pending', 'absent'].includes(operation.rollback_state))
      || lstatMaybe(temp.backup_root)) {
      throw new TaskmemError('TaskMem uninstall orphan journal temp is not an initial generation');
    }
    validateRecoveryPaths(temp, primaryPath);
    renameSync(temps[0], primaryPath);
    return temp;
  }
  if (!temp) return primary;
  validateUninstallJournalSuccessor(primary, temp);
  validateRecoveryPaths(temp, primaryPath);
  renameSync(temps[0], primaryPath);
  return temp;
}

function uninstallJournal(model, plan, transactionId) {
  const visible = new Map(plan.operations.map(operation => [operation.id, operation]));
  const operations = model.details.map((detail, index) => {
    const item = visible.get(detail.id);
    const after = detail.remove_directory
      ? { ...ABSENT }
      : { exists: true, type: 'file', mode: detail.mode, sha256: item.result_sha256.slice(7) };
    return {
      id: detail.id, path: detail.target, before: item.precondition, after,
      before_binding_sha256: item.precondition_sha256, after_binding_sha256: stateBinding(after),
      snapshot_locator: String(index), snapshot_state: 'pending', state: 'pending',
      forward_locator: detail.remove_directory ? null : `forward-${index}`,
      forward_sha256: detail.remove_directory ? null : after.sha256,
      forward_state: detail.remove_directory ? 'absent' : 'pending',
      rollback_locator: detail.remove_directory ? null : `rollback-${index}`,
      rollback_sha256: detail.remove_directory ? null : item.precondition.sha256,
      rollback_state: detail.remove_directory ? 'absent' : 'pending',
    };
  });
  for (const id of ['launcher', 'runtime']) {
    const item = visible.get(id);
    operations.push({
      id, path: item.path, before: item.precondition, after: { ...ABSENT },
      before_binding_sha256: item.precondition_sha256, after_binding_sha256: stateBinding(ABSENT),
      snapshot_locator: id === 'launcher' ? String(operations.length) : null,
      snapshot_state: id === 'launcher' ? 'pending' : 'absent', state: 'pending',
      forward_locator: null, forward_sha256: null, forward_state: 'absent',
      rollback_locator: id === 'launcher' ? `rollback-${operations.length}` : null,
      rollback_sha256: id === 'launcher' ? item.precondition.sha256 : null,
      rollback_state: id === 'launcher' ? 'pending' : 'absent',
    });
  }
  const journal = {
    kind: 'taskmem.uninstall-journal', version: 1, generation: 0, transaction_id: transactionId,
    pid: process.pid, user_root: canonicalPath(model.host.home || model.host.env.HOME),
    taskmem_home: plan.taskmem_home, backup_root: `${plan.taskmem_home}.uninstall-backup-${transactionId}`,
    plan_sha256: plan.plan_sha256, phase: 'preparing', operations,
  };
  journal.binding_sha256 = journalBinding(journal);
  return journal;
}

function sameState(left, right) {
  return left.exists === right.exists && left.type === right.type && left.mode === right.mode && left.sha256 === right.sha256;
}

function sameContentState(left, right) {
  return left.exists === right.exists && left.type === right.type && left.sha256 === right.sha256;
}

function snapshotPath(journal, operation) { return join(journal.backup_root, operation.snapshot_locator); }

function restoreInterrupted(journal, journalPath, context = {}) {
  validateRecoveryPaths(journal, journalPath);
  const rollbackErrors = [];
  const operationIds = [...journal.operations].reverse().map(operation => operation.id);
  for (const operationId of operationIds) {
    let operation = journal.operations.find(item => item.id === operationId);
    try {
      validateRecoveryPaths(journal, journalPath);
      const actual = state(operation.path);
      if (sameState(actual, operation.before)) continue;
      const publishedWithProtectedMode = operation.after.type === 'file' && sameContentState(actual, operation.after) && actual.mode === 0o600;
      const restoredWithProtectedMode = operation.before.type === 'file' && sameContentState(actual, operation.before) && actual.mode === 0o600;
      if (restoredWithProtectedMode && operation.rollback_state === 'complete') {
        chmodSync(operation.path, operation.before.mode);
        operation.rollback_state = 'published';
        writeJournal(journalPath, journal, context);
        continue;
      }
      if (!sameState(actual, operation.after) && !publishedWithProtectedMode) throw new TaskmemError(`Uninstall recovery drift for ${operation.id}`);
      if (operation.state === 'pending') {
        operation.state = 'completed';
        writeJournal(journalPath, journal, context);
        operation = journal.operations.find(item => item.id === operationId);
      }
      failUninstall(context, operation.id === 'runtime' ? 'runtime' : operation.id === 'launcher' ? 'launcher' : 'provider', 'uninstallRollbackFailpoint');
      failUninstall(context, `before-recovery-${operation.id}`, 'uninstallRecoveryFailpoint');
      if (operation.id === 'runtime') {
        const source = join(journal.backup_root, 'runtime');
        assertPhysicalContainment(journal.user_root, source, 'TaskMem uninstall runtime rollback artifact');
        assertPhysicalContainment(journal.user_root, operation.path, 'TaskMem uninstall runtime rollback target');
        if (!sameState(state(source), operation.before)) throw new TaskmemError('Uninstall runtime recovery snapshot drift');
        renameSync(source, operation.path);
      } else if (operation.before.type === 'directory' && operation.after.exists === false) {
        const snapshot = snapshotPath(journal, operation);
        assertPhysicalContainment(journal.user_root, snapshot, `TaskMem uninstall directory snapshot ${operation.id}`);
        assertPhysicalContainment(journal.user_root, operation.path, `TaskMem uninstall directory target ${operation.id}`);
        if (!sameState(state(snapshot), operation.before)) {
          throw new TaskmemError(`Uninstall directory recovery snapshot drift for ${operation.id}`);
        }
        renameSync(snapshot, operation.path);
      } else {
        const snapshot = snapshotPath(journal, operation);
        const rollback = artifactPath(journal, operation.rollback_locator);
        assertPhysicalContainment(journal.user_root, snapshot, `TaskMem uninstall snapshot ${operation.id}`);
        assertPhysicalContainment(journal.user_root, rollback, `TaskMem uninstall rollback artifact ${operation.id}`);
        assertPhysicalContainment(journal.user_root, operation.path, `TaskMem uninstall rollback target ${operation.id}`);
        if (!sameState(state(snapshot), operation.before)) throw new TaskmemError(`Uninstall recovery snapshot drift for ${operation.id}`);
        if (operation.rollback_state === 'pending') {
          cpSync(snapshot, rollback, { preserveTimestamps: true });
          chmodSync(rollback, 0o600);
          if (!sameContentState(state(rollback), operation.before) || state(rollback).mode !== 0o600) {
            throw new TaskmemError(`Uninstall rollback artifact drift for ${operation.id}`);
          }
          operation.rollback_state = 'complete';
          writeJournal(journalPath, journal, context);
          operation = journal.operations.find(item => item.id === operationId);
          failUninstall(context, `after-rollback-temp-${operation.id}`, 'uninstallCrashAt');
        }
        if (!sameContentState(state(rollback), operation.before) || state(rollback).mode !== 0o600) {
          throw new TaskmemError(`Uninstall rollback artifact drift for ${operation.id}`);
        }
        renameSync(rollback, operation.path);
        failUninstall(context, `after-rollback-rename-${operation.id}`, 'uninstallCrashAt');
        chmodSync(operation.path, operation.before.mode);
        operation.rollback_state = 'published';
        writeJournal(journalPath, journal, context);
        operation = journal.operations.find(item => item.id === operationId);
      }
      failUninstall(context, `after-recovery-${operation.id}`, 'uninstallRecoveryFailpoint');
    } catch (error) {
      if (error?.simulatedCrash) throw error;
      rollbackErrors.push(`${operation.id}: ${error.message}`);
    }
  }
  if (rollbackErrors.length) {
    throw new TaskmemError('TaskMem uninstall rollback failed; recovery evidence was preserved', 4, {
      backup: journal.backup_root, journal: journalPath, rollback_errors: rollbackErrors,
    });
  }
  for (const operation of journal.operations) {
    if (!sameState(state(operation.path), operation.before)) throw new TaskmemError(`Uninstall rollback verification failed for ${operation.id}`);
  }
  rmSync(journal.backup_root, { recursive: true, force: true });
  rmSync(journalPath, { force: true });
}

export function recoverInterruptedUninstall(args = {}, context = {}) {
  const host = hostContext(context);
  const taskmemHome = canonicalPath(String(args.taskmemHome || args['taskmem-home'] || host.env.TASKMEM_HOME || join(host.home, '.taskmem')));
  const userRoot = canonicalPath(host.home || host.env.HOME);
  const journalPath = `${taskmemHome}.uninstall-journal.json`;
  const entries = controlEntries(taskmemHome, 'uninstall');
  const lockPath = `${taskmemHome}.setup.lock`;
  assertPhysicalContainment(userRoot, lockPath, 'TaskMem uninstall recovery lock');
  for (const path of [...entries, ...uninstallBackupEntries(taskmemHome)]) {
    assertPhysicalContainment(userRoot, path, 'TaskMem uninstall recovery evidence');
  }
  if (!entries.length) {
    if (uninstallBackupEntries(taskmemHome).length) throw new TaskmemError('TaskMem uninstall recovery backup exists without a journal');
    if (lstatMaybe(lockPath) === null) return { ok: true, action: 'no-interrupted-uninstall' };
    const stale = acquireSimpleLock(lockPath, context, { recovery: true });
    releaseSimpleLock(lockPath, stale);
    return { ok: true, action: 'cleaned-interrupted-uninstall-lock' };
  }
  const ownership = acquireSimpleLock(lockPath, context, { recovery: true });
  let failed = false;
  let simulatedCrash = false;
  try {
    context.validateExpectedRecoveryEvidence?.();
    const journal = readRecoveryJournal(taskmemHome, userRoot);
    if (!journal) throw new TaskmemError('TaskMem uninstall recovery journal is missing');
    validateRecoveryPaths(journal, journalPath);
    const backups = uninstallBackupEntries(taskmemHome);
    if (backups.length > 1 || (backups.length === 1 && backups[0] !== journal.backup_root)) {
      throw new TaskmemError('TaskMem uninstall recovery has ambiguous backup evidence');
    }
    if (journal.phase === 'committing') {
      for (const operation of journal.operations) {
        if (!sameState(state(operation.path), operation.after)) throw new TaskmemError(`Uninstall commit recovery drift for ${operation.id}`);
      }
      assertPhysicalContainment(journal.user_root, journal.backup_root, 'TaskMem uninstall recovery backup cleanup');
      assertPhysicalContainment(journal.user_root, journalPath, 'TaskMem uninstall recovery journal cleanup');
      rmSync(journal.backup_root, { recursive: true, force: true });
      rmSync(journalPath, { force: true });
      return { ok: true, action: 'completed-interrupted-uninstall', plan_sha256: journal.plan_sha256 };
    }
    restoreInterrupted(journal, journalPath, context);
    return { ok: true, action: 'rolled-back-interrupted-uninstall', plan_sha256: journal.plan_sha256 };
  } catch (error) { failed = true; simulatedCrash = error?.simulatedCrash === true; throw error; }
  finally {
    if (!simulatedCrash) {
      assertPhysicalContainment(userRoot, lockPath, 'TaskMem uninstall recovery lock release');
      try { releaseSimpleLock(lockPath, ownership); }
      catch (error) { if (!failed) throw error; }
    }
  }
}

export function applyUninstallPlan(plan, options = {}, context = {}) {
  if (plan?.kind !== 'taskmem.uninstall-plan' || planDigest(plan) !== plan.plan_sha256) throw new TaskmemError('Uninstall plan digest is invalid');
  if (options.dryRun) return { ...plan, dry_run: true };
  if (options.confirmedPlanSha256 !== plan.plan_sha256) throw new TaskmemError('Uninstall confirmation digest does not match the plan');
  const prelockModel = uninstallModel(uninstallArgsFromPlan(plan, context), context);
  if (prelockModel.plan.plan_sha256 !== plan.plan_sha256) {
    throw new TaskmemError('Filesystem drift changed the current uninstall plan after preview');
  }
  const lockPath = `${plan.taskmem_home}.setup.lock`;
  const journalPath = `${plan.taskmem_home}.uninstall-journal.json`;
  const ownership = acquireSimpleLock(lockPath, context);
  let model;
  try {
    model = uninstallModel(uninstallArgsFromPlan(plan, context), { ...context, ownedUninstallLock: ownership });
    if (model.plan.plan_sha256 !== plan.plan_sha256) throw new TaskmemError('Filesystem drift changed the current uninstall plan after preview');
  } catch (error) {
    releaseSimpleLock(lockPath, ownership);
    throw error;
  }
  const transactionId = `${process.pid}-${Date.now().toString(36)}`;
  const journal = uninstallJournal(model, plan, transactionId);
  let journalPublished = false;
  let simulatedCrash = false;
  let failed = false;
  try {
    writeJournal(journalPath, journal, context, { initial: true });
    journalPublished = true;
    assertPhysicalContainment(journal.user_root, journal.backup_root, 'TaskMem uninstall backup root');
    mkdirSync(journal.backup_root, { mode: 0o700 });
    chmodSync(journal.backup_root, 0o700);
    for (const operation of journal.operations.filter(item => item.snapshot_locator !== null)) {
      const snapshot = snapshotPath(journal, operation);
      assertPhysicalContainment(journal.user_root, operation.path, `TaskMem uninstall snapshot source ${operation.id}`);
      assertPhysicalContainment(journal.user_root, snapshot, `TaskMem uninstall snapshot ${operation.id}`);
      cpSync(operation.path, snapshot, {
        recursive: operation.before.type === 'directory',
        preserveTimestamps: true,
      });
      chmodSync(snapshot, operation.before.mode);
      operation.snapshot_state = 'complete';
      writeJournal(journalPath, journal, context);
    }
    for (const detail of model.details.filter(item => !item.remove_directory)) {
      const operation = journal.operations.find(item => item.id === detail.id);
      const forward = artifactPath(journal, operation.forward_locator);
      assertPhysicalContainment(journal.user_root, forward, `TaskMem uninstall forward artifact ${operation.id}`);
      writeFileSync(forward, detail.content, { mode: 0o600, flag: 'wx' });
      chmodSync(forward, 0o600);
      const staged = state(forward);
      if (staged.type !== 'file' || staged.mode !== 0o600 || staged.sha256 !== operation.forward_sha256) {
        throw new TaskmemError(`Uninstall forward artifact drift for ${operation.id}`);
      }
      operation.forward_state = 'complete';
      writeJournal(journalPath, journal, context);
      failUninstall(context, `after-forward-temp-${operation.id}`, 'uninstallCrashAt');
    }
    journal.phase = 'applying';
    writeJournal(journalPath, journal, context);
    for (const detail of model.details) {
      const operation = journal.operations.find(item => item.id === detail.id);
      if (detail.remove_directory) {
        assertPhysicalContainment(journal.user_root, detail.target, `TaskMem uninstall directory target ${operation.id}`);
        rmSync(detail.target, { recursive: true, force: true });
        operation.state = 'completed';
        writeJournal(journalPath, journal, context);
        continue;
      }
      const forward = artifactPath(journal, operation.forward_locator);
      assertPhysicalContainment(journal.user_root, forward, `TaskMem uninstall forward artifact ${operation.id}`);
      assertPhysicalContainment(journal.user_root, detail.target, `TaskMem uninstall target ${operation.id}`);
      if (state(forward).mode !== 0o600 || state(forward).sha256 !== operation.forward_sha256) {
        throw new TaskmemError(`Uninstall forward artifact drift for ${operation.id}`);
      }
      renameSync(forward, detail.target);
      failUninstall(context, `after-forward-rename-${operation.id}`, 'uninstallCrashAt');
      chmodSync(detail.target, detail.mode);
      operation.state = 'completed';
      writeJournal(journalPath, journal, context);
    }
    failUninstall(context, 'after-provider');
    failUninstall(context, 'after-provider', 'uninstallCrashAt');
    assertPhysicalContainment(journal.user_root, plan.bin_target, 'TaskMem uninstall launcher target');
    rmSync(plan.bin_target, { force: true });
    journal.operations.find(item => item.id === 'launcher').state = 'completed';
    writeJournal(journalPath, journal, context);
    failUninstall(context, 'after-launcher');
    failUninstall(context, 'after-launcher', 'uninstallCrashAt');
    const runtimeArtifact = join(journal.backup_root, 'runtime');
    assertPhysicalContainment(journal.user_root, plan.taskmem_home, 'TaskMem uninstall runtime target');
    assertPhysicalContainment(journal.user_root, runtimeArtifact, 'TaskMem uninstall runtime artifact');
    renameSync(plan.taskmem_home, runtimeArtifact);
    journal.operations.find(item => item.id === 'runtime').state = 'completed';
    writeJournal(journalPath, journal, context);
    failUninstall(context, 'after-runtime');
    failUninstall(context, 'after-runtime', 'uninstallCrashAt');
    for (const operation of journal.operations) {
      if (!sameState(state(operation.path), operation.after)) throw new TaskmemError(`Uninstall result verification failed for ${operation.id}`);
    }
    journal.phase = 'committing';
    writeJournal(journalPath, journal, context);
    failUninstall(context, 'after-committing', 'uninstallCrashAt');
    assertPhysicalContainment(journal.user_root, journal.backup_root, 'TaskMem uninstall backup cleanup');
    assertPhysicalContainment(journal.user_root, journalPath, 'TaskMem uninstall journal cleanup');
    rmSync(journal.backup_root, { recursive: true, force: true });
    rmSync(journalPath, { force: true });
    return { ok: true, kind: 'taskmem.uninstall-result', uninstalled: true, plan_sha256: plan.plan_sha256, provider_native_revocation_guidance: plan.provider_native_revocation_guidance };
  } catch (error) {
    failed = true;
    simulatedCrash = error?.simulatedCrash === true;
    if (simulatedCrash) throw error;
    if (!journalPublished) throw error;
    try { restoreInterrupted(journal, journalPath, context); }
    catch (rollbackError) { throw rollbackError; }
    throw error;
  } finally {
    if (!journalPublished && !simulatedCrash) rmSync(`${journalPath}.tmp-${transactionId}`, { force: true });
    if (!simulatedCrash) {
      try { releaseSimpleLock(lockPath, ownership); }
      catch (error) { if (!failed) throw error; }
    }
  }
}
