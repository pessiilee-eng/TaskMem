import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { aggregateCiEvidence } from '../scripts/aggregate-ci-evidence.mjs';
import {
  evaluateReadiness,
  LIFECYCLE_GATE_SPECS,
  readinessOutputPath,
  REQUIRED_LOCAL_GATES,
  verifyArtifactCommitSnapshot,
} from '../scripts/rehearse-release.mjs';
import { createCiCellEvidence } from '../scripts/write-ci-cell-evidence.mjs';

const commit = 'a'.repeat(40);
const artifactSha = 'b'.repeat(64);
const repository = 'https://github.com/pessiilee-eng/TaskMem';
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const sourceRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const npmLookup = spawnSync('sh', ['-c', 'command -v npm'], { encoding: 'utf8' });
assert.equal(npmLookup.status, 0, npmLookup.stderr || 'npm is required for readiness tests');
const realNpm = npmLookup.stdout.trim();
assert.ok(realNpm.startsWith('/'), `npm must resolve to an absolute executable path: ${realNpm}`);
const frozenPath = `${dirname(realNpm)}:/usr/bin:/bin`;

function runChecked(command, args, options) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function createRehearsalFixture() {
  mkdirSync(join(sourceRoot, 'dist'), { recursive: true });
  const base = mkdtempSync(join(sourceRoot, 'dist', 'taskmem-readiness-red-'));
  const checkout = join(base, 'checkout');
  const fakeBin = join(base, 'bin');
  mkdirSync(checkout);
  for (const name of readdirSync(sourceRoot)) {
    if (['.git', 'dist', '.DS_Store'].includes(name)) continue;
    cpSync(join(sourceRoot, name), join(checkout, name), { recursive: true });
  }
  mkdirSync(fakeBin, { mode: 0o700 });
  const npm = join(fakeBin, 'npm');
  writeFileSync(npm, [
    '#!/bin/sh',
    'if [ "$1" = "test" ]; then exit 0; fi',
    'if [ "$1" = "run" ] && [ "$2" = "test:demos" ]; then',
    '  if [ -n "$TASKMEM_TEST_FINAL_MUTATION_PATH" ]; then',
    '    printf "\\n%s\\n" "$TASKMEM_TEST_FINAL_MUTATION_MARKER" >> "$TASKMEM_TEST_FINAL_MUTATION_PATH"',
    '  fi',
    '  exit 0',
    'fi',
    'if [ "$1" = "pack" ] && [ -n "$TASKMEM_TEST_TRANSIENT_PACK_PATH" ]; then',
    '  git show "HEAD:$TASKMEM_TEST_TRANSIENT_PACK_PATH" > "$TASKMEM_TEST_TRANSIENT_BACKUP"',
    '  printf "\\n%s\\n" "$TASKMEM_TEST_TRANSIENT_MARKER" >> "$TASKMEM_TEST_TRANSIENT_PACK_PATH"',
    '  "$TASKMEM_TEST_REAL_NPM" "$@"',
    '  taskmem_pack_status=$?',
    '  cp "$TASKMEM_TEST_TRANSIENT_BACKUP" "$TASKMEM_TEST_TRANSIENT_PACK_PATH"',
    '  exit "$taskmem_pack_status"',
    'fi',
    'if [ "$1" = "pack" ] && [ -n "$TASKMEM_TEST_TRANSIENT_REMOVE_PATH" ]; then',
    '  git show "HEAD:$TASKMEM_TEST_TRANSIENT_REMOVE_PATH" > "$TASKMEM_TEST_TRANSIENT_REMOVE_BACKUP"',
    '  rm "$TASKMEM_TEST_TRANSIENT_REMOVE_PATH"',
    '  "$TASKMEM_TEST_REAL_NPM" "$@"',
    '  taskmem_pack_status=$?',
    '  cp "$TASKMEM_TEST_TRANSIENT_REMOVE_BACKUP" "$TASKMEM_TEST_TRANSIENT_REMOVE_PATH"',
    '  if [ -n "$TASKMEM_TEST_TRANSIENT_REMOVE_MODE" ]; then',
    '    chmod "$TASKMEM_TEST_TRANSIENT_REMOVE_MODE" "$TASKMEM_TEST_TRANSIENT_REMOVE_PATH"',
    '  fi',
    '  exit "$taskmem_pack_status"',
    'fi',
    'if [ "$1" = "pack" ] && [ -n "$TASKMEM_TEST_TRANSIENT_MODE_PATH" ]; then',
    '  chmod 0644 "$TASKMEM_TEST_TRANSIENT_MODE_PATH"',
    '  "$TASKMEM_TEST_REAL_NPM" "$@"',
    '  taskmem_pack_status=$?',
    '  chmod 0755 "$TASKMEM_TEST_TRANSIENT_MODE_PATH"',
    '  exit "$taskmem_pack_status"',
    'fi',
    'exec "$TASKMEM_TEST_REAL_NPM" "$@"',
    '',
  ].join('\n'), { mode: 0o700 });
  chmodSync(npm, 0o700);
  runChecked('git', ['init', '-q'], { cwd: checkout });
  runChecked('git', ['config', 'user.name', 'Readiness Fixture'], { cwd: checkout });
  runChecked('git', ['config', 'user.email', 'readiness@example.com'], { cwd: checkout });
  runChecked('git', ['add', '-A'], { cwd: checkout });
  runChecked('git', ['commit', '-qm', 'readiness fixture'], { cwd: checkout });
  return {
    base,
    checkout,
    env: { ...process.env, PATH: `${fakeBin}:${frozenPath}`, TASKMEM_TEST_REAL_NPM: realNpm },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

function runFixtureRehearsal(fixture, output, env = {}) {
  return spawnSync(process.execPath, [
    'scripts/rehearse-release.mjs',
    ...(output ? ['--output', output] : []),
  ], {
    cwd: fixture.checkout,
    env: { ...fixture.env, ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function writeTarOctal(header, start, length, value) {
  header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, start, length, 'ascii');
}

function createTarball(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data);
    const header = Buffer.alloc(512);
    header.write(entry.path, 0, 100, 'utf8');
    writeTarOctal(header, 100, 8, entry.mode || 0o644);
    writeTarOctal(header, 108, 8, 0);
    writeTarOctal(header, 116, 8, 0);
    writeTarOctal(header, 124, 12, data.length);
    writeTarOctal(header, 136, 12, 0);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (const byte of header) checksum += byte;
    header.write(checksum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
    header[154] = 0;
    header[155] = 0x20;
    blocks.push(header, data, Buffer.alloc(Math.ceil(data.length / 512) * 512 - data.length));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function writeSnapshotTarball(checkout, entries, files) {
  const bytes = createTarball(entries);
  mkdirSync(join(checkout, 'dist'), { recursive: true });
  writeFileSync(join(checkout, 'dist', 'taskmem-0.1.1.tgz'), bytes);
  return {
    kind: 'taskmem.release-artifact',
    package: 'taskmem',
    version: '0.1.1',
    tarball: 'dist/taskmem-0.1.1.tgz',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    files,
    runtime_dependencies: 0,
    lifecycle_mutations: 0,
  };
}

function localGates(overrides = {}) {
  return REQUIRED_LOCAL_GATES.map((name) => ({
    name,
    command: `verify ${name}`,
    exit_code: 0,
    duration_ms: 1,
    status: 'passed',
    evidence_path: `dist/evidence/${name}.json`,
    ...(overrides[name] || {}),
  }));
}

function command(name, status = 0) {
  return { name, command: `verify ${name}`, status, passed: true };
}

function ciCell(os, node, expectation = 'supported', boundCommit = commit, sha = artifactSha) {
  const commands = expectation === 'supported'
    ? [command('checksum'), command('packed_journey'), command('demos')]
    : [command('checksum'), command('install'), command('setup_refusal', 1)];
  return createCiCellEvidence({
    commit: boundCommit,
    artifact_sha256: sha,
    os,
    node,
    expectation,
    commands,
    ...(os === 'linux' && Number(node) === 24
      ? { syscall: command('network_syscalls') }
      : {}),
  });
}

function ciEvidence(boundCommit = commit, sha = artifactSha) {
  return aggregateCiEvidence({
    commit: boundCommit,
    artifactManifest: {
      kind: 'taskmem.release-artifact',
      package: 'taskmem',
      version: '0.1.1',
      sha256: sha,
    },
    cells: [
      ciCell('linux', 20, 'supported', boundCommit, sha),
      ciCell('linux', 22, 'supported', boundCommit, sha),
      ciCell('linux', 24, 'supported', boundCommit, sha),
      ciCell('macos', 20, 'supported', boundCommit, sha),
      ciCell('macos', 22, 'supported', boundCommit, sha),
      ciCell('macos', 24, 'supported', boundCommit, sha),
      ciCell('windows', 20, 'unsupported', boundCommit, sha),
    ],
  });
}

function tagEvidence(overrides = {}) {
  return {
    kind: 'taskmem.tag-evidence',
    version: 1,
    repository,
    repository_visibility: 'private',
    tag: 'v0.1.1',
    commit,
    artifact_sha256: artifactSha,
    linked_paths: 'passed',
    passed: true,
    ...overrides,
  };
}

function registryEvidence(overrides = {}) {
  return {
    kind: 'taskmem.registry-evidence',
    version: 1,
    package: 'taskmem',
    release: '0.1.1',
    repository,
    prepublish_repository_visibility: 'private',
    tag: 'v0.1.1',
    commit,
    artifact_sha256: artifactSha,
    fresh_home: true,
    fresh_npm_cache: true,
    npm_page: 'passed',
    rendered_readme: 'passed',
    repository_metadata: 'passed',
    journey: 'passed',
    passed: true,
    ...overrides,
  };
}

function inputs(overrides = {}) {
  return {
    packageMetadata: structuredClone(packageJson),
    artifactManifest: {
      kind: 'taskmem.release-artifact',
      package: 'taskmem',
      version: '0.1.1',
      sha256: artifactSha,
    },
    commit,
    gates: localGates(),
    externalActions: [],
    externalMutationsPerformed: false,
    ...overrides,
  };
}

test('readiness rejects a missing local gate', () => {
  assert.throws(
    () => evaluateReadiness(inputs({ gates: localGates().slice(1) })),
    /missing local gate/i,
  );
});

test('package exposes the exact local release-check entrypoint', () => {
  assert.equal(packageJson.scripts['release:check'], 'node scripts/rehearse-release.mjs');
});

test('readiness rejects a skipped local gate', () => {
  assert.throws(
    () => evaluateReadiness(inputs({
      gates: localGates({ clean_commit: { status: 'skipped' } }),
    })),
    /skipped local gate/i,
  );
});

test('release rehearsal rejects an existing output symlink leaf without touching its target', () => {
  const fixture = createRehearsalFixture();
  const victim = join(fixture.base, 'outside-readiness.json');
  const output = join(fixture.checkout, 'dist', 'linked-readiness.json');
  try {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(victim, 'sentinel\n');
    symlinkSync(victim, output);
    const result = runFixtureRehearsal(fixture, 'dist/linked-readiness.json');
    if (result.status === 0) assert.notEqual(readFileSync(victim, 'utf8'), 'sentinel\n');
    assert.notEqual(result.status, 0, result.stdout);
    assert.equal(readFileSync(victim, 'utf8'), 'sentinel\n');
    assert.match(result.stderr, /output.*symbolic link|symbolic link.*output/i);
  } finally {
    fixture.cleanup();
  }
});

test('readiness output rejects a lexical checkout escape before rehearsal', () => {
  assert.throws(
    () => readinessOutputPath('../outside-readiness.json'),
    /inside the checkout/i,
  );
});

test('release rehearsal rejects a symlinked output ancestor without writing outside the checkout', () => {
  const fixture = createRehearsalFixture();
  const outside = join(fixture.base, 'outside-directory');
  const linkedAncestor = join(fixture.checkout, 'dist', 'linked-ancestor');
  const victim = join(outside, 'readiness.json');
  try {
    mkdirSync(dirname(linkedAncestor), { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, linkedAncestor);
    const result = runFixtureRehearsal(fixture, 'dist/linked-ancestor/readiness.json');
    if (result.status === 0) assert.equal(readFileSync(victim, 'utf8').includes('taskmem.release-readiness'), true);
    assert.notEqual(result.status, 0, result.stdout);
    assert.equal(existsSync(victim), false);
    assert.match(result.stderr, /output.*symbolic link|symbolic link.*output/i);
  } finally {
    fixture.cleanup();
  }
});

test('clean gate rejects a non-ignored untracked packable source', () => {
  const fixture = createRehearsalFixture();
  const untracked = join(fixture.checkout, 'lib', 'untracked-pack-surface.mjs');
  try {
    writeFileSync(untracked, 'export const untrackedPackSurface = true;\n');
    const result = runFixtureRehearsal(fixture);
    if (result.status === 0) {
      const manifest = JSON.parse(readFileSync(
        join(fixture.checkout, 'dist', 'taskmem-0.1.1.manifest.json'),
        'utf8',
      ));
      assert.equal(
        manifest.files.some((entry) => entry.path === `package/lib/${basename(untracked)}`),
        true,
      );
    }
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /clean.*worktree|untracked/i);
  } finally {
    fixture.cleanup();
  }
});

test('release rehearsal rejects a tarball built from a transient tracked mutation after clean restore', () => {
  const fixture = createRehearsalFixture();
  const trackedPath = 'lib/core.mjs';
  const marker = '// TASKMEM_TRANSIENT_PACK_MUTATION';
  try {
    const result = runFixtureRehearsal(fixture, undefined, {
      TASKMEM_TEST_TRANSIENT_PACK_PATH: trackedPath,
      TASKMEM_TEST_TRANSIENT_BACKUP: join(fixture.base, 'core-backup.mjs'),
      TASKMEM_TEST_TRANSIENT_MARKER: marker,
    });
    assert.equal(
      runChecked('git', ['status', '--short', '--untracked-files=all'], {
        cwd: fixture.checkout,
      }).stdout,
      '',
    );
    const packed = runChecked('tar', [
      '-xOf',
      join(fixture.checkout, 'dist', 'taskmem-0.1.1.tgz'),
      `package/${trackedPath}`,
    ]);
    assert.match(packed.stdout, new RegExp(marker));
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /artifact.*commit|commit.*blob|snapshot/i);
  } finally {
    fixture.cleanup();
  }
});

test('release rehearsal rejects a tracked allowlisted file omitted only during pack then restored', () => {
  const fixture = createRehearsalFixture();
  const trackedPath = 'adapters/claude-stop-response.mjs';
  try {
    const result = runFixtureRehearsal(fixture, undefined, {
      TASKMEM_TEST_TRANSIENT_REMOVE_PATH: trackedPath,
      TASKMEM_TEST_TRANSIENT_REMOVE_BACKUP: join(fixture.base, 'adapter-backup.mjs'),
      TASKMEM_TEST_TRANSIENT_REMOVE_MODE: '0755',
    });
    assert.equal(
      runChecked('git', ['status', '--short', '--untracked-files=all'], {
        cwd: fixture.checkout,
      }).stdout,
      '',
    );
    const listing = runChecked('tar', [
      '-tzf',
      join(fixture.checkout, 'dist', 'taskmem-0.1.1.tgz'),
    ]).stdout.split('\n');
    assert.equal(listing.includes(`package/${trackedPath}`), false);
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /commit-derived|expected path|missing.*claude-stop-response/i);
  } finally {
    fixture.cleanup();
  }
});

test('release rehearsal rejects transient executable-bit drift restored after pack', () => {
  const fixture = createRehearsalFixture();
  const trackedPath = 'adapters/codex-session-start.sh';
  try {
    const result = runFixtureRehearsal(fixture, undefined, {
      TASKMEM_TEST_TRANSIENT_MODE_PATH: trackedPath,
    });
    assert.equal(
      runChecked('git', ['status', '--short', '--untracked-files=all'], {
        cwd: fixture.checkout,
      }).stdout,
      '',
    );
    const manifest = JSON.parse(readFileSync(
      join(fixture.checkout, 'dist', 'taskmem-0.1.1.manifest.json'),
      'utf8',
    ));
    assert.equal(
      manifest.files.find((entry) => entry.path === `package/${trackedPath}`).mode,
      '0644',
    );
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /git.*mode|mode.*commit|mode binding/i);
  } finally {
    fixture.cleanup();
  }
});

test('release rehearsal rejects tracked drift found by final clean revalidation', () => {
  const fixture = createRehearsalFixture();
  try {
    const result = runFixtureRehearsal(fixture, undefined, {
      TASKMEM_TEST_FINAL_MUTATION_PATH: 'lib/core.mjs',
      TASKMEM_TEST_FINAL_MUTATION_MARKER: '// TASKMEM_FINAL_CLEAN_MUTATION',
    });
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /final clean worktree/i);
    assert.match(
      runChecked('git', ['status', '--short', '--untracked-files=all'], {
        cwd: fixture.checkout,
      }).stdout,
      /lib\/core\.mjs/,
    );
  } finally {
    fixture.cleanup();
  }
});

test('commit snapshot verifier rejects unsafe, duplicate, untracked, byte, artifact, and commit drift', () => {
  mkdirSync(join(sourceRoot, 'dist'), { recursive: true });
  const base = mkdtempSync(join(sourceRoot, 'dist', 'taskmem-snapshot-negation-'));
  const checkout = join(base, 'checkout');
  const trackedPath = 'lib/tracked.mjs';
  const trackedBytes = Buffer.from('export const tracked = true;\n');
  const packedPath = `package/${trackedPath}`;
  const committedFiles = new Map([
    ['package.json', Buffer.from('{"fixture":true}\n')],
    ['adapters/adapter.mjs', Buffer.from('export const adapter = true;\n')],
    ['bin/taskmem.mjs', Buffer.from('#!/usr/bin/env node\n')],
    [trackedPath, trackedBytes],
    ['templates/T-task.md', Buffer.from('# task\n')],
    ...packageJson.files
      .filter((path) => !path.endsWith('/'))
      .map((path) => [path, Buffer.from(`${path}\n`)]),
  ]);
  const executablePaths = new Set(['bin/taskmem.mjs']);
  const canonicalEntries = [...committedFiles].map(([path, data]) => ({
    path: `package/${path}`,
    data,
    mode: executablePaths.has(path) ? 0o755 : 0o644,
  })).sort((left, right) => left.path.localeCompare(right.path));
  const canonicalFiles = canonicalEntries.map((entry) => ({
    path: entry.path,
    size: entry.data.length,
    mode: entry.mode === 0o755 ? '0755' : '0644',
  }));
  try {
    for (const [path, data] of committedFiles) {
      mkdirSync(dirname(join(checkout, path)), { recursive: true });
      writeFileSync(join(checkout, path), data);
      if (executablePaths.has(path)) chmodSync(join(checkout, path), 0o755);
    }
    runChecked('git', ['init', '-q'], { cwd: checkout });
    runChecked('git', ['config', 'user.name', 'Snapshot Fixture'], { cwd: checkout });
    runChecked('git', ['config', 'user.email', 'snapshot@example.com'], { cwd: checkout });
    runChecked('git', ['add', '.'], { cwd: checkout });
    runChecked('git', ['commit', '-qm', 'snapshot fixture'], { cwd: checkout });
    const snapshotCommit = runChecked('git', ['rev-parse', 'HEAD'], {
      cwd: checkout,
    }).stdout.trim();
    const canonical = writeSnapshotTarball(
      checkout,
      canonicalEntries,
      canonicalFiles,
    );
    assert.deepEqual(
      verifyArtifactCommitSnapshot(canonical, snapshotCommit, { checkoutRoot: checkout }),
      {
        commit: snapshotCommit,
        artifact_sha256: canonical.sha256,
        files_verified: committedFiles.size,
      },
    );

    const cases = [
      {
        label: 'unsafe archive path',
        entries: [...canonicalEntries, { path: 'package/../escape', data: trackedBytes }],
        files: [
          ...canonicalFiles,
          { path: 'package/../escape', size: trackedBytes.length, mode: '0644' },
        ].sort((left, right) => left.path.localeCompare(right.path)),
        pattern: /unsafe archive path/i,
      },
      {
        label: 'duplicate archive path',
        entries: [
          ...canonicalEntries,
          { path: packedPath, data: trackedBytes },
        ],
        files: canonicalFiles,
        pattern: /duplicate archive path/i,
      },
      {
        label: 'untracked or missing commit path',
        entries: [
          ...canonicalEntries,
          { path: 'package/lib/untracked.mjs', data: trackedBytes },
        ],
        files: [
          ...canonicalFiles,
          { path: 'package/lib/untracked.mjs', size: trackedBytes.length, mode: '0644' },
        ].sort((left, right) => left.path.localeCompare(right.path)),
        pattern: /complete commit-derived.*extra=.*untracked/i,
      },
      {
        label: 'modified commit bytes',
        entries: canonicalEntries.map((entry) => entry.path === packedPath ? {
          ...entry,
          data: Buffer.from('export const tracked = false;\n'),
        } : entry),
        files: canonicalFiles.map((file) => file.path === packedPath ? {
          ...file,
          size: Buffer.byteLength('export const tracked = false;\n'),
        } : file),
        pattern: /not match commit blob/i,
      },
    ];
    for (const item of cases) {
      const artifact = writeSnapshotTarball(checkout, item.entries, item.files);
      assert.throws(
        () => verifyArtifactCommitSnapshot(
          artifact,
          snapshotCommit,
          { checkoutRoot: checkout },
        ),
        item.pattern,
        item.label,
      );
    }

    const artifactDrift = {
      ...writeSnapshotTarball(
        checkout,
        canonicalEntries,
        canonicalFiles,
      ),
      sha256: '0'.repeat(64),
    };
    assert.throws(
      () => verifyArtifactCommitSnapshot(
        artifactDrift,
        snapshotCommit,
        { checkoutRoot: checkout },
      ),
      /artifact.*drifted.*sha-256/i,
    );
    assert.throws(
      () => verifyArtifactCommitSnapshot(
        writeSnapshotTarball(checkout, canonicalEntries, canonicalFiles),
        'f'.repeat(40),
        { checkoutRoot: checkout },
      ),
      /commit-derived release allowlist lookup|commit snapshot/i,
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('clean rehearsal records byte, asset, and independently executed lifecycle evidence', () => {
  const fixture = createRehearsalFixture();
  try {
    const result = runFixtureRehearsal(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const verdict = JSON.parse(result.stdout);
    const gates = new Map(verdict.gates.map((entry) => [entry.name, entry]));
    assert.match(
      gates.get('artifact_checksum').command,
      /build-release-artifact\.mjs && .*verify-checksum\.mjs dist\/taskmem-0\.1\.1\.sha256/,
    );
    assert.match(
      gates.get('artifact_checksum').command,
      /complete commit-derived release path set,? and git mode\/size\/bytes with git ls-tree\/cat-file at [a-f0-9]{40}/i,
    );
    assert.match(
      gates.get('artifact_checksum').command,
      /pre-verdict repeat: .*verify-checksum\.mjs.*git ls-tree\/cat-file/i,
    );
    assert.equal(gates.get('artifact_checksum').evidence_path, 'dist/taskmem-0.1.1.sha256');
    assert.match(
      gates.get('clean_commit').command,
      /initial:.*final:.*git status --short --untracked-files=all/i,
    );
    assert.match(
      gates.get('public_copy_assets').command,
      /check-public-claims\.mjs && .*verify-launch-assets\.mjs/,
    );
    assert.equal(gates.get('public_copy_assets').evidence_path, 'docs/assets/social-preview.png');
    assert.match(
      gates.get('package_metadata').command,
      /canonical package\.json.*exact files allowlist.*zero dependencies.*zero lifecycle hooks/i,
    );

    assert.deepEqual(
      LIFECYCLE_GATE_SPECS.map((entry) => entry.name),
      [
        'setup_lifecycle',
        'proposal_activation',
        'interruption_resume',
        'adapter_transfer',
        'doctor_uninstall',
      ],
    );
    const lifecycle = LIFECYCLE_GATE_SPECS.map((entry) => gates.get(entry.name));
    assert.equal(new Set(lifecycle.map((entry) => entry.command)).size, lifecycle.length);
    for (const entry of lifecycle) {
      assert.equal(entry.status, 'passed');
      assert.equal(entry.exit_code, 0);
      assert.equal(Number.isInteger(entry.duration_ms), true);
      assert.equal(entry.duration_ms >= 0, true);
      assert.match(entry.evidence_path, /^tests\/.+\.test\.mjs$/);
    }

    const output = join(fixture.checkout, 'dist', 'taskmem-0.1.1.readiness.json');
    assert.equal(lstatSync(output).isFile(), true);
    assert.equal(lstatSync(output).isSymbolicLink(), false);
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), verdict);
    assert.equal(verdict.local_gates_passed, true);
    assert.equal(verdict.ready_for_private_push_approval, true);
  } finally {
    fixture.cleanup();
  }
});

for (const [label, files] of [
  ['addition', [...packageJson.files, 'scripts/']],
  ['omission', packageJson.files.filter((entry) => entry !== 'templates/')],
  ['reordering', packageJson.files.toReversed()],
  ['lookalike path', packageJson.files.map((entry) => entry === 'adapters/' ? 'adapter/' : entry)],
]) {
  test(`package metadata rejects files allowlist ${label}`, () => {
    assert.throws(
      () => evaluateReadiness(inputs({
        packageMetadata: { ...packageJson, files },
      })),
      /files allowlist/i,
    );
  });
}

for (const [label, mutate] of [
  ['runtime floor drift', (value) => { value.engines.node = '>=22'; }],
  ['toolchain drift', (value) => { value.packageManager = 'npm@99.0.0'; }],
  ['dependency insertion', (value) => { value.dependencies = { lookalike: '1.0.0' }; }],
  ['lifecycle hook insertion', (value) => { value.scripts.postinstall = 'node install.mjs'; }],
  ['public metadata drift', (value) => { value.publishConfig.access = 'restricted'; }],
]) {
  test(`package metadata rejects ${label}`, () => {
    const metadata = structuredClone(packageJson);
    mutate(metadata);
    assert.throws(
      () => evaluateReadiness(inputs({ packageMetadata: metadata })),
      /package|dependency|lifecycle|toolchain|metadata/i,
    );
  });
}

test('readiness emits the stable v1 shape and keeps absent remote proof pending', () => {
  const result = evaluateReadiness(inputs());
  assert.deepEqual(Object.keys(result), [
    'kind',
    'version',
    'package',
    'release',
    'artifact_sha256',
    'commit',
    'gates',
    'local_gates_passed',
    'ci_evidence',
    'tag_evidence',
    'registry_evidence',
    'ready_for_private_push_approval',
    'ready_for_package_publish_approval',
    'ready_for_public_visibility_approval',
    'external_mutations_performed_by_rehearsal',
  ]);
  assert.deepEqual({
    kind: result.kind,
    version: result.version,
    package: result.package,
    release: result.release,
    artifact_sha256: result.artifact_sha256,
    commit: result.commit,
    local_gates_passed: result.local_gates_passed,
    ci_evidence: result.ci_evidence,
    tag_evidence: result.tag_evidence,
    registry_evidence: result.registry_evidence,
    ready_for_private_push_approval: result.ready_for_private_push_approval,
    ready_for_package_publish_approval: result.ready_for_package_publish_approval,
    ready_for_public_visibility_approval: result.ready_for_public_visibility_approval,
    external_mutations_performed_by_rehearsal: result.external_mutations_performed_by_rehearsal,
  }, {
    kind: 'taskmem.release-readiness',
    version: 1,
    package: 'taskmem',
    release: '0.1.1',
    artifact_sha256: artifactSha,
    commit,
    local_gates_passed: true,
    ci_evidence: 'pending',
    tag_evidence: 'pending',
    registry_evidence: 'pending',
    ready_for_private_push_approval: true,
    ready_for_package_publish_approval: false,
    ready_for_public_visibility_approval: false,
    external_mutations_performed_by_rehearsal: false,
  });
  assert.equal(result.gates.length, REQUIRED_LOCAL_GATES.length);
  for (const gate of result.gates) {
    assert.deepEqual(Object.keys(gate), [
      'name', 'command', 'exit_code', 'duration_ms', 'status', 'evidence_path',
    ]);
  }
});

test('readiness fails closed for the wrong package or artifact checksum', () => {
  assert.throws(
    () => evaluateReadiness(inputs({
      packageMetadata: { ...inputs().packageMetadata, name: 'taskmem-lookalike' },
    })),
    /package identity/i,
  );
  assert.throws(
    () => evaluateReadiness(inputs({
      ciEvidence: ciEvidence(commit, 'c'.repeat(64)),
    })),
    /artifact.*mismatch/i,
  );
});

test('readiness rejects incomplete CI matrix or missing Linux syscall proof', () => {
  const incomplete = ciEvidence();
  incomplete.cells = incomplete.cells.slice(0, -1);
  assert.throws(() => evaluateReadiness(inputs({ ciEvidence: incomplete })), /seven|missing|cells/i);

  const noSyscall = ciEvidence();
  delete noSyscall.cells[2].syscall;
  assert.throws(() => evaluateReadiness(inputs({ ciEvidence: noSyscall })), /syscall/i);
});

test('local, demo, and public-claim failures keep every approval false', () => {
  for (const gateName of ['full_checkout_tests', 'demo_drift', 'public_copy_assets']) {
    const result = evaluateReadiness(inputs({
      gates: localGates({ [gateName]: { status: 'failed', exit_code: 1 } }),
      ciEvidence: ciEvidence(),
      tagEvidence: tagEvidence(),
      registryEvidence: registryEvidence(),
    }));
    assert.equal(result.local_gates_passed, false);
    assert.equal(result.ready_for_private_push_approval, false);
    assert.equal(result.ready_for_package_publish_approval, false);
    assert.equal(result.ready_for_public_visibility_approval, false);
  }
});

test('machine-local package author email fails closed', () => {
  assert.throws(
    () => evaluateReadiness(inputs({
      packageMetadata: {
        ...inputs().packageMetadata,
        author: 'Release Worker <taskmem@localhost>',
      },
    })),
    /author email.*machine-local/i,
  );
});

test('CI and tag evidence must bind the exact commit and artifact', () => {
  assert.throws(
    () => evaluateReadiness(inputs({ ciEvidence: ciEvidence('c'.repeat(40)) })),
    /CI evidence commit mismatch/i,
  );
  assert.throws(
    () => evaluateReadiness(inputs({
      ciEvidence: ciEvidence(),
      tagEvidence: tagEvidence({ commit: 'c'.repeat(40) }),
    })),
    /tag evidence/i,
  );
  assert.throws(
    () => evaluateReadiness(inputs({
      ciEvidence: ciEvidence(),
      tagEvidence: tagEvidence({ artifact_sha256: 'c'.repeat(64) }),
    })),
    /tag evidence/i,
  );
});

test('public or unverified tag visibility and missing tagged paths fail closed', () => {
  for (const overrides of [
    { repository_visibility: 'public' },
    { passed: false },
    { linked_paths: 'pending' },
  ]) {
    assert.throws(
      () => evaluateReadiness(inputs({
        ciEvidence: ciEvidence(),
        tagEvidence: tagEvidence(overrides),
      })),
      /tag evidence/i,
    );
  }
});

test('registry evidence must bind identity, rendered page, metadata, and journey', () => {
  for (const overrides of [
    { package: 'taskmem-lookalike' },
    { release: '9.9.9' },
    { npm_page: 'failed' },
    { rendered_readme: 'failed' },
    { repository_metadata: 'failed' },
    { journey: 'failed' },
  ]) {
    assert.throws(
      () => evaluateReadiness(inputs({
        ciEvidence: ciEvidence(),
        tagEvidence: tagEvidence(),
        registryEvidence: registryEvidence(overrides),
      })),
      /registry evidence/i,
    );
  }
});

test('remote proof cannot skip its predecessor evidence', () => {
  assert.throws(
    () => evaluateReadiness(inputs({ tagEvidence: tagEvidence() })),
    /requires bound CI/i,
  );
  assert.throws(
    () => evaluateReadiness(inputs({
      ciEvidence: ciEvidence(),
      registryEvidence: registryEvidence(),
    })),
    /requires bound CI and tag/i,
  );
});

test('recorded external mutation invalidates the local rehearsal', () => {
  assert.throws(
    () => evaluateReadiness(inputs({ externalActions: ['git push origin HEAD'] })),
    /external mutation/i,
  );
  assert.throws(
    () => evaluateReadiness(inputs({ externalMutationsPerformed: true })),
    /external mutation/i,
  );
});

test('exact local, CI, private-tag, and registry proof unlock approvals in order', () => {
  const result = evaluateReadiness(inputs({
    ciEvidence: ciEvidence(),
    tagEvidence: tagEvidence(),
    registryEvidence: registryEvidence(),
  }));
  assert.equal(result.local_gates_passed, true);
  assert.equal(result.ci_evidence, 'passed');
  assert.equal(result.tag_evidence, 'passed');
  assert.equal(result.registry_evidence, 'passed');
  assert.equal(result.ready_for_private_push_approval, true);
  assert.equal(result.ready_for_package_publish_approval, true);
  assert.equal(result.ready_for_public_visibility_approval, true);
  assert.equal(result.external_mutations_performed_by_rehearsal, false);
});
