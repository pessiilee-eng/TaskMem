import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  inspectHost,
  resolveBinTarget,
  resolveProjectParent,
  resolveTaskmemHome,
} from '../lib/host.mjs';

function fakeHost(overrides = {}) {
  const directories = new Map([
    ['/home/dev', { mode: 0o700 }],
    ['/home/dev/.local', { mode: 0o700 }],
    ['/home/dev/.local/bin', { mode: 0o700 }],
    ['/home/dev/projects', { mode: 0o700 }],
    ['/usr/bin', { mode: 0o755, uid: 0 }],
  ]);
  for (const [path, value] of Object.entries(overrides.directories || {})) directories.set(path, value);
  const files = new Map(Object.entries(overrides.files || {}));
  const writes = [];
  const entry = path => {
    if (files.has(path)) return { type: 'file', uid: 1000, mode: 0o600, content: '', ...files.get(path) };
    if (directories.has(path)) return { type: 'directory', uid: 1000, ...directories.get(path) };
    return null;
  };
  return {
    platform: 'linux',
    nodeVersion: '20.0.0',
    home: '/home/dev',
    uid: 1000,
    env: { HOME: '/home/dev', PATH: '/home/dev/.local/bin:/usr/bin' },
    sourceRoot: '/opt/taskmem-source',
    npmCache: '/home/dev/.npm',
    tmpdir: '/tmp',
    writes,
    fs: {
      lstat(path) {
        const found = entry(path);
        if (!found) { const error = new Error(`ENOENT: ${path}`); error.code = 'ENOENT'; throw error; }
        return found;
      },
      realpath(path) {
        const found = entry(path);
        if (!found) { const error = new Error(`ENOENT: ${path}`); error.code = 'ENOENT'; throw error; }
        return found.realpath || path;
      },
      access(path) {
        const found = entry(path);
        if (!found || found.writable === false) { const error = new Error(`EACCES: ${path}`); error.code = 'EACCES'; throw error; }
      },
      readFile(path) { return entry(path)?.content ?? ''; },
      writeFile(...args) { writes.push(args); },
    },
    ...overrides,
  };
}

test('unsupported hosts fail before an operation is planned', () => {
  assert.throws(() => inspectHost({}, fakeHost({ platform: 'win32', nodeVersion: '24.4.0' })), /Windows is not supported in this TaskMem release/);
  assert.throws(() => inspectHost({}, fakeHost({ nodeVersion: '19.9.0' })), /Node.js 20 or newer/);
  assert.equal(inspectHost({}, fakeHost({ platform: 'darwin' })).platform, 'darwin');
  assert.equal(inspectHost({}, fakeHost()).platform, 'linux');
});

test('host planning resolves configured homes and project parent with durable preconditions', () => {
  const host = fakeHost({ env: { HOME: '/home/dev', PATH: '/home/dev/.local/bin', TASKMEM_HOME: '/home/dev/.taskmem' } });
  const home = resolveTaskmemHome({}, host);
  assert.equal(home.path, '/home/dev/.taskmem');
  assert.equal(home.preconditions.path, '/home/dev/.taskmem');
  assert.equal(home.preconditions.exists, false);
  assert.equal(home.preconditions.type, 'absent');
  assert.equal(resolveProjectParent({}, host).path, '/home/dev/projects');
  assert.equal(resolveProjectParent({ 'project-parent': '/home/dev/projects' }, host).path, '/home/dev/projects');
});

test('project parents may be safely creatable leaves but never lack safe ownership preconditions', () => {
  const creatable = resolveProjectParent({ 'project-parent': '/home/dev/new-projects' }, fakeHost());
  assert.equal(creatable.path, '/home/dev/new-projects');
  assert.equal(creatable.preconditions.exists, false);
  assert.equal(creatable.preconditions.type, 'absent');
  assert.equal(creatable.preconditions.parent.path, '/home/dev');
  assert.throws(() => resolveProjectParent({}, fakeHost({ directories: { '/home/dev/projects': { uid: undefined } } })), /owner precondition/);
  assert.throws(() => resolveProjectParent({}, fakeHost({ directories: { '/home/dev/projects': { mode: undefined } } })), /mode precondition/);
});

test('an absent project-parent leaf canonicalizes through its safe nearest symlink ancestor', () => {
  const host = fakeHost({
    directories: {
      '/home/dev/linked': { mode: 0o700, realpath: '/home/dev/actual' },
      '/home/dev/actual': { mode: 0o700 },
      '/home/dev/unsafe': { type: 'symlink' },
    },
  });
  assert.equal(resolveProjectParent({ 'project-parent': '/home/dev/linked/new-projects' }, host).path, '/home/dev/actual/new-projects');
  assert.throws(() => resolveProjectParent({ 'project-parent': '/home/dev/unsafe/new-projects' }, host), /symbolic link/);
});

test('real filesystem ancestor symlinks are canonicalized only for absent project-parent leaves', () => {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-host-symlink-'));
  const actual = join(root, 'actual');
  const linked = join(root, 'linked');
  mkdirSync(actual);
  symlinkSync(actual, linked);
  const context = {
    platform: process.platform,
    nodeVersion: process.versions.node,
    home: root,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    env: { HOME: root, PATH: '' },
    sourceRoot: '/safe-taskmem-source',
    npmCache: '/safe-npm-cache',
    tmpdir: '/safe-tmp',
  };
  try {
    assert.equal(resolveProjectParent({ 'project-parent': join(linked, 'new-projects') }, context).path, join(realpathSync(actual), 'new-projects'));
    assert.throws(() => resolveProjectParent({ 'project-parent': linked }, context), /symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('launcher selection is write-free and uses only safe user-owned PATH directories', () => {
  const host = fakeHost();
  const target = resolveBinTarget({}, host);
  assert.equal(target.path, '/home/dev/.local/bin/taskmem');
  assert.equal(target.preconditions.parent.owner, 1000);
  assert.equal(target.preconditions.parent.type, 'directory');
  assert.equal(host.writes.length, 0);
});

test('launcher selection skips transient, source, temporary, symlink, and unsafe paths', () => {
  const host = fakeHost({
    env: { HOME: '/home/dev', PATH: '/home/dev/.npm/_npx/a/bin:/opt/taskmem-source/bin:/tmp/bin:/bad/bin:/home/dev/.local/bin' },
    directories: {
      '/home/dev/.npm/_npx/a/bin': { mode: 0o700 },
      '/opt/taskmem-source/bin': { mode: 0o700 },
      '/tmp/bin': { mode: 0o700 },
      '/bad/bin': { mode: 0o777 },
    },
  });
  assert.equal(resolveBinTarget({}, host).path, '/home/dev/.local/bin/taskmem');
  assert.throws(() => resolveBinTarget({}, fakeHost({ env: { HOME: '/home/dev', PATH: '/usr/bin' } })), /No safe user-owned writable PATH directory/);
  assert.throws(() => resolveBinTarget({}, fakeHost({ directories: { '/home/dev/.local/bin': { type: 'symlink' } } })), /symbolic link/);
});

test('transient and source exclusions use canonical paths rather than bypassable aliases', () => {
  const host = fakeHost({
    env: { HOME: '/home/dev', PATH: '/alias/npx-bin:/home/dev/.local/bin' },
    directories: {
      '/alias/npx-bin': { mode: 0o700, realpath: '/home/dev/.npm/_npx/a/bin' },
      '/alias/projects': { mode: 0o700, realpath: '/opt/taskmem-source/projects' },
    },
  });
  assert.equal(resolveBinTarget({}, host).path, '/home/dev/.local/bin/taskmem');
  assert.throws(() => resolveProjectParent({ 'project-parent': '/alias/projects' }, host), /transient or source/);
});

test('explicit bin-dir must be a real PATH member and safe ancestor symlinks canonicalize instead of failing', () => {
  const host = fakeHost({
    env: { HOME: '/home/dev', PATH: '/home/dev/.local/bin' },
    directories: {
      '/home/dev/linked-projects': { mode: 0o700, realpath: '/home/dev/actual-projects' },
      '/home/dev/actual-projects': { mode: 0o700 },
    },
  });
  assert.throws(() => resolveBinTarget({ 'bin-dir': '/home/dev/not-on-path' }, host), /PATH member/);
  const parent = resolveProjectParent({ 'project-parent': '/home/dev/linked-projects' }, host);
  assert.equal(parent.path, '/home/dev/actual-projects');
});

test('project parent rejects non-directories and unwritable directories', () => {
  assert.throws(() => resolveProjectParent({ 'project-parent': '/home/dev/file' }, fakeHost({ files: { '/home/dev/file': {} } })), /directory/);
  assert.throws(() => resolveProjectParent({}, fakeHost({ directories: { '/home/dev/projects': { mode: 0o700, uid: 1000, writable: false } } })), /not writable/);
});
