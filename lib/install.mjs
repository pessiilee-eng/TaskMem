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
const INSTALL_PATHS = [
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
];

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export function resolveTaskmemHome(env = process.env) {
  const configured = env.TASKMEM_HOME || join(env.HOME || homedir(), '.taskmem');
  const target = resolve(configured);
  if (target === dirname(target)) throw new TaskmemError('TASKMEM_HOME cannot be the filesystem root');
  return target;
}

function walkFiles(root, current = root) {
  const files = [];
  for (const name of readdirSync(current).sort()) {
    const path = join(current, name);
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new TaskmemError(`Installed tree contains a symbolic link: ${relative(root, path)}`);
    if (current === root && name === MANIFEST) {
      if (!entry.isFile()) throw new TaskmemError('Install manifest must be a regular file');
      continue;
    }
    if (entry.isDirectory()) files.push(...walkFiles(root, path));
    else if (entry.isFile()) files.push(relative(root, path));
    else throw new TaskmemError(`Installed tree contains an unsupported entry type: ${relative(root, path)}`);
  }
  return files;
}

function buildManifest(root) {
  const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const files = Object.fromEntries(walkFiles(root).map(file => [file, sha256(join(root, file))]));
  return {
    manifest_version: 1,
    package: packageJson.name,
    version: packageJson.version,
    installed_at: new Date().toISOString(),
    files,
  };
}

function readManifest(target) {
  const path = join(target, MANIFEST);
  if (!existsSync(path)) throw new TaskmemError(`Refusing to modify unmanaged TASKMEM_HOME: ${target}`);
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) {
    throw new TaskmemError('Install manifest must be a regular file and not a symbolic link');
  }
  try {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    if (manifest.manifest_version !== 1 || manifest.package !== '@pessiilee-eng/taskmem' || typeof manifest.files !== 'object' || manifest.files === null) {
      throw new Error('unexpected manifest');
    }
    for (const [file, digest] of Object.entries(manifest.files)) {
      const resolved = resolve(target, file);
      const contained = relative(target, resolved);
      if (!file || isAbsolute(file) || contained !== file || contained.startsWith('..') || isAbsolute(contained)) {
        throw new TaskmemError(`Unsafe install manifest path: ${file}`);
      }
      if (!/^[a-f0-9]{64}$/.test(String(digest))) throw new TaskmemError(`Invalid install manifest digest for: ${file}`);
    }
    return manifest;
  } catch (error) {
    if (error instanceof TaskmemError) throw error;
    throw new TaskmemError(`Invalid TaskMem install manifest: ${error.message}`);
  }
}

function assertSafeExistingTarget(target) {
  if (!existsSync(target)) return null;
  const entry = lstatSync(target);
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new TaskmemError(`TASKMEM_HOME must be a real directory: ${target}`);
  walkFiles(target);
  return readManifest(target);
}

function copyPackage(staging) {
  mkdirSync(staging, { recursive: true, mode: 0o755 });
  for (const item of INSTALL_PATHS) {
    const source = join(packageRoot, item);
    if (!existsSync(source)) throw new TaskmemError(`Package is missing required install path: ${item}`);
    cpSync(source, join(staging, item), { recursive: true, preserveTimestamps: true });
  }
  const manifest = buildManifest(staging);
  writeFileSync(join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
  return manifest;
}

export function installTaskmem(args = {}, env = process.env) {
  const target = resolveTaskmemHome(env);
  if (target === packageRoot) throw new TaskmemError('TASKMEM_HOME cannot be the package source directory');
  const existing = assertSafeExistingTarget(target);
  if (existing) doctorTaskmem({}, env);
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
    const manifest = copyPackage(staging);
    if (existing) renameSync(target, backup);
    if (env.TASKMEM_INSTALL_FAILPOINT === 'before-publish') throw new TaskmemError('Injected install failure before publish', 4);
    renameSync(staging, target);
    return {
      ok: true,
      installed: true,
      target,
      backup,
      version: manifest.version,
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
  const manifest = assertSafeExistingTarget(target);
  const problems = [];
  const expected = new Set(Object.keys(manifest.files));
  const actual = walkFiles(target);
  for (const [file, digest] of Object.entries(manifest.files)) {
    const path = join(target, file);
    if (!existsSync(path) || !statSync(path).isFile()) problems.push(`missing:${file}`);
    else if (sha256(path) !== digest) problems.push(`changed:${file}`);
  }
  for (const file of actual) {
    if (!expected.has(file)) problems.push(`unexpected:${file}`);
  }
  if (problems.length) {
    throw new TaskmemError('TaskMem installation failed its integrity check', 2, { target, problems });
  }
  return {
    ok: true,
    healthy: true,
    target,
    version: manifest.version,
    problems,
  };
}

export function uninstallTaskmem(args = {}, env = process.env) {
  const target = resolveTaskmemHome(env);
  const manifest = assertSafeExistingTarget(target);
  doctorTaskmem({}, env);
  const backup = `${target}.uninstalled-${timestamp()}`;
  if (args['dry-run']) {
    return { ok: true, dry_run: true, target, backup, version: manifest.version };
  }
  renameSync(target, backup);
  return { ok: true, uninstalled: true, target, backup, version: manifest.version };
}
