import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildInstallManifest,
  inspectRuntimeInstall,
  planRuntimeInstall,
  planRuntimeUninstall,
} from '../lib/install.mjs';

const candidate = dirname(dirname(fileURLToPath(import.meta.url)));
const digest = value => createHash('sha256').update(value).digest('hex');

function sourceFixture(root, { name = '@pessiilee-eng/taskmem', version = '9.8.7' } = {}) {
  const source = join(root, 'source');
  mkdirSync(source);
  const files = {
    'package.json': `${JSON.stringify({ name, version })}\n`,
    LICENSE: 'license\n',
    'README.md': 'readme\n',
    'SECURITY.md': 'security\n',
    'PROTOCOL.md': 'protocol\n',
    'CHANGELOG.md': 'changes\n',
    'bin/taskmem.mjs': '#!/usr/bin/env node\n',
    'lib/core.mjs': 'export const core = true;\n',
    'adapters/codex.mjs': 'export {};\n',
    'templates/T-task.md': '# Task\n',
  };
  for (const [file, contents] of Object.entries(files)) {
    const path = join(source, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  return source;
}

function treeFiles(root, current = root) {
  const entries = {};
  for (const name of readdirSync(current).sort()) {
    if (current === root && name === '.taskmem-install.json') continue;
    const path = join(current, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) Object.assign(entries, treeFiles(root, path));
    else if (stat.isFile()) entries[relative(root, path)] = digest(readFileSync(path));
  }
  return entries;
}

function legacyTarget(root, source, overrides = {}) {
  const target = join(root, 'target');
  cpSync(source, target, { recursive: true });
  const packageJson = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  const manifest = {
    manifest_version: 1,
    package: packageJson.name,
    version: packageJson.version,
    installed_at: '2026-01-01T00:00:00.000Z',
    files: treeFiles(target),
    ...overrides,
  };
  writeFileSync(join(target, '.taskmem-install.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return target;
}

function installArgs(root, target, extras = {}) {
  return {
    taskmemHome: target,
    projectParent: join(root, 'projects'),
    launcher: {
      target: join(root, 'bin', 'taskmem'),
      owner: 'taskmem-launcher',
      plan: {
        action: 'write-launcher',
        before_sha256: digest(''),
        after_sha256: digest('launcher'),
        uninstall_sha256: digest(''),
        after: 'private launcher source must not persist',
      },
    },
    integrations: [{
      provider: 'codex',
      targets: [{
        kind: 'markdown-block',
        target: join(root, '.codex', 'AGENTS.md'),
        owner: 'taskmem-core-v3',
        plan: {
          action: 'append-managed-block',
          before_sha256: digest('private user configuration'),
          after_sha256: digest('private user configuration\nunrelated-user-hook'),
          uninstall_sha256: digest('private user configuration'),
          managed_sha256: digest('owned'),
          locator: { kind: 'markdown-block', owner: 'taskmem-core-v3', managed_sha256: digest('owned') },
          after: 'private user configuration\nunrelated-user-hook',
        },
      }],
    }],
    ...extras,
  };
}

function context(source, root) {
  return { packageRoot: source, env: { HOME: root, TASKMEM_HOME: join(root, 'unused') } };
}

test('manifest v2 derives structured package identity and omits configuration contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-v2-'));
  try {
    const source = sourceFixture(root, { name: 'taskmem-fixture', version: '4.5.6' });
    const args = installArgs(root, join(root, 'runtime'));
    const plan = planRuntimeInstall(args, context(source, root));
    const manifest = buildInstallManifest(plan, args.integrations);

    assert.equal(plan.writes, false);
    assert.equal(manifest.manifest_version, 2);
    assert.deepEqual(manifest.package, { name: 'taskmem-fixture', version: '4.5.6' });
    assert.equal(manifest.project_parent, join(root, 'projects'));
    assert.equal(manifest.launcher.owner, 'taskmem-launcher');
    assert.equal(manifest.integrations[0].provider, 'codex');
    assert.equal(manifest.integrations[0].targets[0].owner, 'taskmem-core-v3');
    assert.match(manifest.runtime.sha256, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(manifest).includes('private user configuration'), false);
    assert.equal(JSON.stringify(manifest).includes('unrelated-user-hook'), false);
    assert.equal(JSON.stringify(manifest).includes('private launcher source'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('planner accepts only a healthy scoped v1 installation as an upgrade input', () => {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-v1-'));
  try {
    const source = sourceFixture(root);
    const target = legacyTarget(root, source);
    const args = installArgs(root, target);
    const plan = planRuntimeInstall(args, context(source, root));
    assert.equal(plan.action, 'upgrade-managed-installation');
    assert.equal(plan.previous_manifest_version, 1);
    assert.equal(inspectRuntimeInstall(args, context(source, root)).healthy, true);
    assert.equal(planRuntimeUninstall(args, context(source, root)).action, 'uninstall-managed-runtime');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('planner refuses unknown manifest versions and package identities', () => {
  for (const override of [
    { manifest_version: 99 },
    { package: 'different-package' },
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-refuse-'));
    try {
      const source = sourceFixture(root);
      const target = legacyTarget(root, source, override);
      assert.throws(() => planRuntimeInstall(installArgs(root, target), context(source, root)), /manifest version|package identity/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('source-equals-target is an explicit write-free idempotent plan', () => {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-self-'));
  try {
    const source = sourceFixture(root);
    const before = JSON.stringify(treeFiles(source));
    const plan = planRuntimeInstall(installArgs(root, source), context(source, root));
    assert.equal(plan.action, 'source-equals-target');
    assert.equal(plan.idempotent, true);
    assert.equal(plan.runtime_operation, null);
    assert.equal(JSON.stringify(treeFiles(source)), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manifest validation rejects path escape, nested symlinks, and changed installed files', () => {
  const cases = [
    {
      name: 'path escape',
      mutate(root, target) {
        const manifestPath = join(target, '.taskmem-install.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        manifest.files['../outside'] = digest('outside');
        writeFileSync(manifestPath, JSON.stringify(manifest));
      },
      error: /unsafe.*path/i,
    },
    {
      name: 'nested symlink',
      mutate(root, target) {
        rmSync(join(target, 'README.md'));
        writeFileSync(join(root, 'outside'), 'outside');
        symlinkSync(join(root, 'outside'), join(target, 'README.md'));
      },
      error: /symbolic link/i,
    },
    {
      name: 'changed file',
      mutate(_root, target) { writeFileSync(join(target, 'README.md'), 'changed\n'); },
      error: /integrity|changed/i,
    },
  ];
  for (const fixture of cases) {
    const root = mkdtempSync(join(tmpdir(), `taskmem-manifest-${fixture.name.replace(' ', '-')}-`));
    try {
      const source = sourceFixture(root);
      const target = legacyTarget(root, source);
      fixture.mutate(root, target);
      assert.throws(() => inspectRuntimeInstall(installArgs(root, target), context(source, root)), fixture.error);
      assert.throws(() => planRuntimeUninstall(installArgs(root, target), context(source, root)), fixture.error);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('manifest v2 refuses unsafe ownership paths and invalid provenance digests', () => {
  for (const mutate of [
    manifest => { manifest.launcher.target = '../escaped-launcher'; },
    manifest => { manifest.integrations[0].targets[0].plan.after_sha256 = 'not-a-digest'; },
  ]) {
    const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-v2-unsafe-'));
    try {
      const source = sourceFixture(root);
      const target = join(root, 'target');
      const args = installArgs(root, target);
      const plan = planRuntimeInstall(args, context(source, root));
      const manifest = buildInstallManifest(plan, args.integrations);
      cpSync(source, target, { recursive: true });
      mutate(manifest);
      writeFileSync(join(target, '.taskmem-install.json'), `${JSON.stringify(manifest)}\n`);
      assert.throws(() => inspectRuntimeInstall(args, context(source, root)), /manifest.*(?:path|digest)|unsafe.*path/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('package metadata is read from the selected source rather than the repository package', () => {
  const root = mkdtempSync(join(tmpdir(), 'taskmem-manifest-metadata-'));
  try {
    const source = sourceFixture(root, { name: 'selected-source', version: '1.2.3' });
    const plan = planRuntimeInstall(installArgs(root, join(root, 'runtime')), context(source, root));
    assert.deepEqual(plan.package, { name: 'selected-source', version: '1.2.3' });
    assert.notEqual(plan.package.name, JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8')).name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
