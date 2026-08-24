import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TaskmemError } from './core.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const MANIFEST = '.taskmem-install.json';
const LEGACY_SCOPED_PACKAGE = '@pessiilee-eng/taskmem';
const INSTALL_PATHS = Object.freeze([
  'package.json',
  'LICENSE',
  'README.md',
  'SECURITY.md',
  'PROTOCOL.md',
  'CHANGELOG.md',
  'bin',
  'lib',
  'adapters',
  'templates',
]);

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sha256(path) {
  return sha256Bytes(readFileSync(path));
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function digestMap(files) {
  return sha256Bytes(JSON.stringify(Object.entries(files).sort(([left], [right]) => left.localeCompare(right))));
}

function readPackageIdentity(root) {
  let value;
  try { value = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); }
  catch (error) { throw new TaskmemError(`Invalid package metadata: ${error.message}`); }
  if (typeof value?.name !== 'string' || !value.name || typeof value?.version !== 'string' || !value.version) {
    throw new TaskmemError('Package metadata requires name and version');
  }
  return { name: value.name, version: value.version };
}

export function resolveTaskmemHome(env = process.env) {
  const configured = env.TASKMEM_HOME || join(env.HOME || homedir(), '.taskmem');
  const target = resolve(configured);
  if (target === dirname(target)) throw new TaskmemError('TASKMEM_HOME cannot be the filesystem root');
  return target;
}

function walkFiles(root, current = root, { skipManifest = true } = {}) {
  const files = [];
  for (const name of readdirSync(current).sort()) {
    const path = join(current, name);
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new TaskmemError(`Installed tree contains a symbolic link: ${relative(root, path)}`);
    if (current === root && name === MANIFEST && skipManifest) {
      if (!entry.isFile()) throw new TaskmemError('Install manifest must be a regular file');
      continue;
    }
    if (current === root && name === '.runtime') {
      if (!entry.isDirectory()) throw new TaskmemError('Installed private runtime state must be a directory');
      continue;
    }
    if (entry.isDirectory()) files.push(...walkFiles(root, path, { skipManifest: false }));
    else if (entry.isFile()) files.push(relative(root, path));
    else throw new TaskmemError(`Installed tree contains an unsupported entry type: ${relative(root, path)}`);
  }
  return files;
}

function installFiles(root) {
  const files = [];
  for (const item of INSTALL_PATHS) {
    const source = join(root, item);
    if (!existsSync(source)) throw new TaskmemError(`Package is missing required install path: ${item}`);
    const entry = lstatSync(source);
    if (entry.isSymbolicLink()) throw new TaskmemError(`Package install path contains a symbolic link: ${item}`);
    if (entry.isDirectory()) files.push(...walkFiles(root, source, { skipManifest: false }));
    else if (entry.isFile()) files.push(item);
    else throw new TaskmemError(`Package install path has unsupported type: ${item}`);
  }
  return [...new Set(files)].sort();
}

function runtimeFileHashes(root) {
  return Object.fromEntries(installFiles(root).map(file => [file, sha256(join(root, file))]));
}

function assertManifestFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new TaskmemError('Invalid install manifest runtime files');
  for (const [file, digest] of Object.entries(files)) {
    const resolved = resolve('/', file);
    const normalized = relative('/', resolved);
    if (!file || isAbsolute(file) || normalized !== file || normalized.startsWith('..') || isAbsolute(normalized)) {
      throw new TaskmemError(`Unsafe install manifest path: ${file}`);
    }
    if (!/^[a-f0-9]{64}$/.test(String(digest))) throw new TaskmemError(`Invalid install manifest digest for: ${file}`);
  }
}

function assertManifestPath(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) {
    throw new TaskmemError(`Invalid install manifest path for ${label}`);
  }
}

function assertManifestPlan(plan, label, { managed = false } = {}) {
  if (!plan || typeof plan !== 'object' || typeof plan.action !== 'string' || !plan.action) {
    throw new TaskmemError(`Invalid install manifest provenance for ${label}`);
  }
  const digests = ['before_sha256', 'after_sha256', 'uninstall_sha256', ...(managed ? ['managed_sha256'] : [])];
  if (digests.some(key => !/^[a-f0-9]{64}$/.test(String(plan[key] || '')))) {
    throw new TaskmemError(`Invalid install manifest digest for ${label}`);
  }
  if (managed && (!plan.locator || typeof plan.locator !== 'object')) {
    throw new TaskmemError(`Invalid install manifest provenance for ${label}`);
  }
}

function assertManifestOwnership(manifest) {
  assertManifestPath(manifest.project_parent, 'project parent');
  if (manifest.launcher !== null) {
    if (!manifest.launcher || typeof manifest.launcher.owner !== 'string' || !manifest.launcher.owner) {
      throw new TaskmemError('Invalid install manifest launcher ownership');
    }
    assertManifestPath(manifest.launcher.target, 'launcher');
    assertManifestPlan(manifest.launcher.plan, 'launcher');
  }
  if (!Array.isArray(manifest.integrations)) throw new TaskmemError('Invalid install manifest integrations');
  const providers = new Set();
  const supported = new Set(['codex', 'claude_code', 'hermes', 'qoder', 'qoder_work']);
  for (const integration of manifest.integrations) {
    if (!supported.has(integration?.provider) || providers.has(integration.provider) || !Array.isArray(integration.targets)) {
      throw new TaskmemError('Invalid install manifest provider ownership');
    }
    providers.add(integration.provider);
    for (const target of integration.targets) {
      if (typeof target?.kind !== 'string' || !target.kind || typeof target?.owner !== 'string' || !target.owner) {
        throw new TaskmemError(`Invalid install manifest ownership for ${integration.provider}`);
      }
      assertManifestPath(target.target, `${integration.provider} target`);
      assertManifestPlan(target.plan, `${integration.provider} target`, { managed: true });
    }
  }
}

function parseManifest(target, expectedPackage = null) {
  const path = join(target, MANIFEST);
  if (!existsSync(path)) throw new TaskmemError(`Refusing to modify unmanaged TASKMEM_HOME: ${target}`);
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) {
    throw new TaskmemError('Install manifest must be a regular file and not a symbolic link');
  }
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new TaskmemError(`Invalid TaskMem install manifest: ${error.message}`); }
  if (raw?.manifest_version === 1) {
    if (raw.package !== LEGACY_SCOPED_PACKAGE || typeof raw.version !== 'string' || !raw.version) {
      throw new TaskmemError('Legacy install manifest package identity is not recognized');
    }
    assertManifestFiles(raw.files);
    return {
      raw,
      manifest_version: 1,
      package: { name: raw.package, version: raw.version },
      files: raw.files,
    };
  }
  if (raw?.manifest_version !== 2) throw new TaskmemError(`Unsupported install manifest version: ${raw?.manifest_version}`);
  if (typeof raw.package?.name !== 'string' || !raw.package.name
    || typeof raw.package?.version !== 'string' || !raw.package.version) {
    throw new TaskmemError('Install manifest package identity is invalid');
  }
  if (expectedPackage && raw.package.name !== expectedPackage.name) {
    throw new TaskmemError('Install manifest package identity does not match the selected package');
  }
  assertManifestFiles(raw.runtime?.files);
  if (!/^[a-f0-9]{64}$/.test(String(raw.runtime?.sha256 || '')) || raw.runtime.sha256 !== digestMap(raw.runtime.files)) {
    throw new TaskmemError('Install manifest runtime digest is invalid');
  }
  assertManifestOwnership(raw);
  return { raw, manifest_version: 2, package: raw.package, files: raw.runtime.files };
}

function assertInstalledIntegrity(target, parsedManifest) {
  const expected = new Set(Object.keys(parsedManifest.files));
  const actual = walkFiles(target);
  const problems = [];
  for (const [file, digest] of Object.entries(parsedManifest.files)) {
    const path = join(target, file);
    if (!existsSync(path) || !statSync(path).isFile()) problems.push(`missing:${file}`);
    else if (sha256(path) !== digest) problems.push(`changed:${file}`);
  }
  for (const file of actual) if (!expected.has(file)) problems.push(`unexpected:${file}`);
  if (problems.length) throw new TaskmemError('TaskMem installation failed its integrity check', 2, { target, problems });
  return problems;
}

function inspectExistingTarget(target, expectedPackage = null) {
  if (!existsSync(target)) return null;
  const entry = lstatSync(target);
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new TaskmemError(`TASKMEM_HOME must be a real directory: ${target}`);
  walkFiles(target);
  const manifest = parseManifest(target, expectedPackage);
  assertInstalledIntegrity(target, manifest);
  return manifest;
}

function durablePlan(plan) {
  if (!plan || typeof plan !== 'object') return null;
  const output = {};
  for (const key of ['action', 'before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256', 'locator']) {
    if (plan[key] !== undefined) output[key] = structuredClone(plan[key]);
  }
  return output;
}

function durableLauncher(launcher) {
  if (!launcher) return null;
  return {
    target: launcher.target,
    owner: launcher.owner,
    plan: durablePlan(launcher.plan),
  };
}

function durableIntegrations(entries = []) {
  return entries.map(entry => ({
    provider: entry.provider || entry.id,
    targets: (entry.targets || []).map(target => ({
      kind: target.kind,
      target: target.target,
      owner: target.owner,
      plan: durablePlan(target.plan),
    })),
  }));
}

export function buildInstallManifest(plan, integrationEntries = plan?.integrations || []) {
  if (!plan?.package?.name || !plan?.package?.version || !plan?.project_parent || !plan?.runtime?.files) {
    throw new TaskmemError('Runtime install plan is incomplete');
  }
  const manifest = {
    manifest_version: 2,
    package: { name: plan.package.name, version: plan.package.version },
    project_parent: plan.project_parent,
    runtime: {
      files: { ...plan.runtime.files },
      sha256: plan.runtime.sha256,
    },
    launcher: durableLauncher(plan.launcher),
    integrations: durableIntegrations(integrationEntries),
  };
  assertManifestFiles(manifest.runtime.files);
  if (manifest.runtime.sha256 !== digestMap(manifest.runtime.files)) throw new TaskmemError('Runtime install plan digest is invalid');
  assertManifestOwnership(manifest);
  return manifest;
}

function selectedTarget(args, context) {
  if (args.taskmemHome || args['taskmem-home']) return resolve(String(args.taskmemHome || args['taskmem-home']));
  return resolveTaskmemHome(context?.env || process.env);
}

export function inspectRuntimeInstall(args = {}, context = {}) {
  const source = resolve(context.packageRoot || packageRoot);
  const target = selectedTarget(args, context);
  if (source === target) {
    const files = runtimeFileHashes(source);
    return { ok: true, healthy: true, writes: false, source, target, source_equals_target: true, package: readPackageIdentity(source), files };
  }
  const expectedPackage = readPackageIdentity(source);
  const manifest = inspectExistingTarget(target, expectedPackage);
  if (!manifest) return { ok: true, healthy: false, writes: false, source, target, status: 'absent' };
  return {
    ok: true,
    healthy: true,
    writes: false,
    source,
    target,
    manifest_version: manifest.manifest_version,
    package: manifest.package,
    manifest: manifest.raw,
  };
}

export function planRuntimeInstall(args = {}, context = {}) {
  const source = resolve(context.packageRoot || packageRoot);
  const target = selectedTarget(args, context);
  const packageInfo = readPackageIdentity(source);
  const files = runtimeFileHashes(source);
  const projectParent = resolve(String(args.projectParent || args['project-parent'] || context.projectParent
    || join(context?.env?.HOME || homedir(), 'projects')));
  if (source === target) {
    return {
      kind: 'taskmem.runtime-install-plan',
      version: 1,
      writes: false,
      action: 'source-equals-target',
      idempotent: true,
      source,
      target,
      package: packageInfo,
      project_parent: projectParent,
      runtime: { files, sha256: digestMap(files) },
      runtime_operation: null,
      launcher: args.launcher || null,
      integrations: args.integrations || [],
    };
  }
  const existing = inspectExistingTarget(target, packageInfo);
  return {
    kind: 'taskmem.runtime-install-plan',
    version: 1,
    writes: false,
    action: existing ? (existing.manifest_version === 1 ? 'upgrade-managed-installation' : 'replace-managed-installation') : 'install',
    previous_manifest_version: existing?.manifest_version || null,
    source,
    target,
    package: packageInfo,
    project_parent: projectParent,
    runtime: { files, sha256: digestMap(files) },
    runtime_operation: {
      id: 'runtime',
      kind: 'directory',
      source,
      target,
      action: existing ? 'replace' : 'create',
    },
    launcher: args.launcher || null,
    integrations: args.integrations || [],
  };
}

export function planRuntimeUninstall(args = {}, context = {}) {
  const inspected = inspectRuntimeInstall(args, context);
  if (!inspected.healthy || inspected.source_equals_target) {
    if (inspected.source_equals_target) throw new TaskmemError('Refusing to uninstall the active package source directory');
    throw new TaskmemError(`Refusing to modify unmanaged TASKMEM_HOME: ${inspected.target}`);
  }
  return {
    kind: 'taskmem.runtime-uninstall-plan',
    version: 1,
    writes: false,
    action: 'uninstall-managed-runtime',
    target: inspected.target,
    package: inspected.package,
    manifest_version: inspected.manifest_version,
  };
}

function manifestForCopiedRuntime(root, env) {
  const packageInfo = readPackageIdentity(root);
  const files = runtimeFileHashes(root);
  return buildInstallManifest({
    package: packageInfo,
    project_parent: resolve(join(env.HOME || homedir(), 'projects')),
    runtime: { files, sha256: digestMap(files) },
    launcher: null,
    integrations: [],
  });
}

function copyPackage(staging, env) {
  mkdirSync(staging, { recursive: true, mode: 0o755 });
  for (const item of INSTALL_PATHS) {
    const source = join(packageRoot, item);
    if (!existsSync(source)) throw new TaskmemError(`Package is missing required install path: ${item}`);
    cpSync(source, join(staging, item), { recursive: true, preserveTimestamps: true });
  }
  const manifest = manifestForCopiedRuntime(staging, env);
  writeFileSync(join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
  return manifest;
}

export function installTaskmem(args = {}, env = process.env) {
  const target = resolveTaskmemHome(env);
  if (target === packageRoot) throw new TaskmemError('TASKMEM_HOME cannot be the package source directory');
  const expectedPackage = readPackageIdentity(packageRoot);
  const existing = inspectExistingTarget(target, expectedPackage);
  if (args['dry-run']) {
    return {
      ok: true,
      dry_run: true,
      action: existing ? 'replace-managed-installation' : 'install',
      source: packageRoot,
      target,
      writes_agent_configuration: false,
    };
  }

  mkdirSync(dirname(target), { recursive: true });
  const staging = `${target}.installing-${process.pid}`;
  const backup = existing ? `${target}.backup-${timestamp()}` : null;
  rmSync(staging, { recursive: true, force: true });
  try {
    const manifest = copyPackage(staging, env);
    if (existing) renameSync(target, backup);
    if (env.TASKMEM_INSTALL_FAILPOINT === 'before-publish') throw new TaskmemError('Injected install failure before publish', 4);
    renameSync(staging, target);
    return {
      ok: true,
      installed: true,
      target,
      backup,
      version: manifest.package.version,
      writes_agent_configuration: false,
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (backup && existsSync(backup) && !existsSync(target)) renameSync(backup, target);
    if (error instanceof TaskmemError) throw error;
    throw new TaskmemError(`TaskMem install failed: ${error.message}`, 4);
  }
}

export function doctorTaskmem(_args = {}, env = process.env) {
  const target = resolveTaskmemHome(env);
  const manifest = inspectExistingTarget(target, readPackageIdentity(packageRoot));
  if (!manifest) throw new TaskmemError(`Refusing to modify unmanaged TASKMEM_HOME: ${target}`);
  return {
    ok: true,
    healthy: true,
    target,
    version: manifest.package.version,
    problems: [],
  };
}

export function uninstallTaskmem(args = {}, env = process.env) {
  const target = resolveTaskmemHome(env);
  const manifest = inspectExistingTarget(target, readPackageIdentity(packageRoot));
  if (!manifest) throw new TaskmemError(`Refusing to modify unmanaged TASKMEM_HOME: ${target}`);
  const backup = `${target}.uninstalled-${timestamp()}`;
  if (args['dry-run']) {
    return { ok: true, dry_run: true, target, backup, version: manifest.package.version };
  }
  renameSync(target, backup);
  return { ok: true, uninstalled: true, target, backup, version: manifest.package.version };
}
