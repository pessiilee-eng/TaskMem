import { createHash } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const SUPPORTED_PLATFORMS = new Set(['darwin', 'linux']);

function missing(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
}

function statType(stat) {
  if (typeof stat?.type === 'string') return stat.type;
  if (stat?.isSymbolicLink?.()) return 'symlink';
  if (stat?.isDirectory?.()) return 'directory';
  if (stat?.isFile?.()) return 'file';
  return 'special';
}

function modeOf(stat) {
  return typeof stat?.mode === 'number' ? stat.mode & 0o777 : null;
}

function ownerOf(stat) {
  return Number.isInteger(stat?.uid) ? stat.uid : null;
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

function contextValue(context, key, fallback) {
  return context?.[key] === undefined ? fallback : context[key];
}

export function defaultHostContext() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  return {
    platform: process.platform,
    nodeVersion: process.versions.node,
    env: process.env,
    home: homedir(),
    uid,
    sourceRoot: packageRoot,
    npmCache: process.env.npm_config_cache || join(homedir(), '.npm'),
    tmpdir: tmpdir(),
    fs: {
      lstat: lstatSync,
      realpath: realpathSync,
      readFile: readFileSync,
      access(path) { accessSync(path, constants.W_OK); },
    },
  };
}

function normalizedContext(context = defaultHostContext()) {
  const defaults = defaultHostContext();
  return {
    ...defaults,
    ...context,
    env: contextValue(context, 'env', defaults.env),
    fs: { ...defaults.fs, ...(context?.fs || {}) },
  };
}

function assertSupported(context) {
  if (context.platform === 'win32') throw new Error('Windows is not supported in this TaskMem release');
  if (!SUPPORTED_PLATFORMS.has(context.platform)) throw new Error(`Unsupported platform: ${context.platform}`);
  const major = Number.parseInt(String(context.nodeVersion).split('.')[0], 10);
  if (!Number.isInteger(major) || major < 20) throw new Error('Node.js 20 or newer is required');
}

function inspectPath(path, context, { requireDirectory = false, allowAbsent = true } = {}) {
  const absolute = resolve(path);
  let stat;
  try {
    stat = context.fs.lstat(absolute);
  } catch (error) {
    if (!missing(error)) throw error;
    if (!allowAbsent) throw new Error(`Path does not exist: ${absolute}`);
    return { path: absolute, exists: false, type: 'absent', mode: null, owner: null, sha256: null };
  }
  const type = statType(stat);
  if (type === 'symlink') throw new Error(`Refusing symbolic link: ${absolute}`);
  if (type === 'special') throw new Error(`Unsupported special file: ${absolute}`);
  if (requireDirectory && type !== 'directory') throw new Error(`Expected directory: ${absolute}`);
  let realpath = absolute;
  try { realpath = resolve(context.fs.realpath(absolute)); } catch (error) { if (!missing(error)) throw error; }
  let sha256 = null;
  if (type === 'file') {
    const bytes = context.fs.readFile(absolute);
    sha256 = createHash('sha256').update(bytes).digest('hex');
  }
  return { path: absolute, realpath, exists: true, type, mode: modeOf(stat), owner: ownerOf(stat), sha256 };
}

function assertOwnedWritable(directory, context) {
  const precondition = inspectPath(directory, context, { requireDirectory: true, allowAbsent: false });
  if (precondition.owner === null) throw new Error(`Directory owner precondition is unavailable: ${precondition.path}`);
  if (precondition.mode === null) throw new Error(`Directory mode precondition is unavailable: ${precondition.path}`);
  if (context.uid !== null && precondition.owner !== null && precondition.owner !== context.uid) {
    throw new Error(`Directory is not owned by the current user: ${precondition.path}`);
  }
  if (precondition.mode !== null && (precondition.mode & 0o022) !== 0) {
    throw new Error(`Directory has unsafe permissions: ${precondition.path}`);
  }
  try { context.fs.access(precondition.path, 'w'); } catch { throw new Error(`Directory is not writable: ${precondition.path}`); }
  return precondition;
}

function existingParent(path, context) {
  let current = resolve(path);
  while (true) {
    const inspected = inspectPath(current, context, { allowAbsent: true });
    if (inspected.exists) return inspected;
    const parent = dirname(current);
    if (parent === current) throw new Error(`No existing parent for path: ${path}`);
    current = parent;
  }
}

function canonicalPath(path, context) {
  let current = resolve(path);
  const suffix = [];
  while (true) {
    let inspected;
    try {
      inspected = inspectPath(current, context, { allowAbsent: true });
    } catch (error) {
      if (!/Refusing symbolic link/.test(error.message) || suffix.length === 0) throw error;
      const realpath = resolve(context.fs.realpath(current));
      const resolved = inspectPath(realpath, context, { requireDirectory: true, allowAbsent: false });
      return resolve(resolved.realpath || realpath, ...suffix);
    }
    if (inspected.exists) return resolve(inspected.realpath || current, ...suffix);
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    suffix.unshift(basename(current));
    current = parent;
  }
}

function isUnsafeLocation(path, context) {
  const candidates = [resolve(path), canonicalPath(path, context)];
  for (const root of [context.sourceRoot, context.tmpdir, context.npmCache].filter(Boolean)) {
    const roots = [resolve(root), canonicalPath(root, context)];
    if (candidates.some(candidate => roots.some(safeRoot => contained(safeRoot, candidate)))) return true;
  }
  return false;
}

function rejectUnsafeLocation(path, context, label) {
  if (isUnsafeLocation(path, context)) throw new Error(`${label} cannot be inside a transient or source directory: ${resolve(path)}`);
}

export function inspectHost(args = {}, context = defaultHostContext()) {
  const host = normalizedContext(context);
  assertSupported(host);
  return {
    ok: true,
    platform: host.platform,
    node_version: host.nodeVersion,
    writes: false,
    args: { ...args },
  };
}

export function resolveTaskmemHome(args = {}, context = defaultHostContext()) {
  const host = normalizedContext(context);
  assertSupported(host);
  const configured = args['taskmem-home'] || args.taskmemHome || host.env.TASKMEM_HOME || join(host.home, '.taskmem');
  const path = resolve(String(configured));
  if (path === dirname(path)) throw new Error('TASKMEM_HOME cannot be the filesystem root');
  rejectUnsafeLocation(path, host, 'TASKMEM_HOME');
  const target = inspectPath(path, host);
  if (target.exists && target.type !== 'directory') throw new Error(`TASKMEM_HOME must be a directory: ${path}`);
  const parent = existingParent(dirname(path), host);
  if (parent.type !== 'directory') throw new Error(`TASKMEM_HOME parent must be a directory: ${parent.path}`);
  const parentPrecondition = assertOwnedWritable(parent.path, host);
  return { path, preconditions: { ...target, parent: parentPrecondition } };
}

export function resolveProjectParent(args = {}, context = defaultHostContext()) {
  const host = normalizedContext(context);
  assertSupported(host);
  const configured = args['project-parent'] || args.projectParent || join(host.home, 'projects');
  const path = resolve(String(configured));
  rejectUnsafeLocation(path, host, 'Project parent');
  const target = inspectPath(path, host);
  if (target.exists) {
    if (target.type !== 'directory') throw new Error(`Expected directory: ${path}`);
    const precondition = assertOwnedWritable(path, host);
    return { path: precondition.realpath || path, preconditions: precondition };
  }
  const canonical = canonicalPath(path, host);
  const parent = existingParent(dirname(canonical), host);
  if (parent.type !== 'directory') throw new Error(`Project parent ancestor must be a directory: ${parent.path}`);
  const parentPrecondition = assertOwnedWritable(parent.path, host);
  return { path: canonical, preconditions: { ...target, parent: parentPrecondition } };
}

function transientBin(path, host) {
  return isUnsafeLocation(path, host);
}

export function resolveBinTarget(args = {}, context = defaultHostContext()) {
  const host = normalizedContext(context);
  assertSupported(host);
  const requested = args['bin-dir'] || args.binDir;
  const pathMembers = String(host.env.PATH || '').split(delimiter).filter(Boolean).map(path => resolve(path));
  if (requested && !pathMembers.includes(resolve(requested))) throw new Error('Explicit bin-dir must be a PATH member');
  const candidates = requested ? [requested] : pathMembers;
  let rejectedSymlink = null;
  for (const candidate of candidates) {
    const directory = resolve(candidate);
    if (transientBin(directory, host)) continue;
    try {
      const precondition = assertOwnedWritable(directory, host);
      const path = join(directory, 'taskmem');
      const target = inspectPath(path, host);
      if (target.exists && target.type !== 'file') throw new Error(`Launcher target is not a regular file: ${path}`);
      return { path, preconditions: { ...target, parent: precondition } };
    } catch (error) {
      if (/symbolic link/i.test(error.message)) rejectedSymlink = error;
    }
  }
  if (rejectedSymlink) throw rejectedSymlink;
  throw new Error('No safe user-owned writable PATH directory is available for the taskmem launcher');
}
