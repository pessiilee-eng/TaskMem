import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const builder = join(root, 'scripts', 'build-release-artifact.mjs');
const checksumVerifier = join(root, 'scripts', 'verify-checksum.mjs');
const artifactVerifier = join(root, 'scripts', 'verify-packed-artifact.mjs');

function run(script, args = [], options = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd || root,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
  });
}

function command(executable, args = [], options = {}) {
  return spawnSync(executable, args, {
    cwd: options.cwd || root,
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
  });
}

function output(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function cleanSnapshot(destination) {
  mkdirSync(destination, { recursive: true });
  const listed = command('git', ['ls-files', '--cached', '--others', '--exclude-standard']);
  assert.equal(listed.status, 0, listed.stderr || listed.stdout);
  for (const file of listed.stdout.split('\n').filter(Boolean)) {
    const source = join(root, file);
    const target = join(destination, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, { recursive: true, preserveTimestamps: true });
  }
  for (const args of [
    ['init'],
    ['add', '.'],
    ['-c', 'user.name=taskmem-test', '-c', 'user.email=taskmem-test@example.invalid', 'commit', '-m', 'snapshot'],
  ]) {
    const result = command('git', args, { cwd: destination });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
  assert.equal(command('git', ['status', '--short'], { cwd: destination }).stdout, '');
}

test('release builder emits the frozen artifact, checksum, and sorted manifest', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-'));
  try {
    const destination = join(temporary, 'dist');
    const built = output(run(builder, ['--destination', destination]));
    assert.equal(built.kind, 'taskmem.release-artifact');
    assert.equal(built.package, 'taskmem');
    assert.equal(built.version, '0.3.0');
    assert.equal(built.tarball, join(destination, 'taskmem-0.3.0.tgz'));
    assert.match(built.sha256, /^[a-f0-9]{64}$/);
    assert.equal(built.runtime_dependencies, 0);
    assert.equal(built.lifecycle_mutations, 0);
    assert.ok(built.files.length > 0);
    assert.deepEqual(built.files, [...built.files].sort((a, b) => a.path.localeCompare(b.path)));
    for (const entry of built.files) {
      assert.deepEqual(Object.keys(entry).sort(), ['mode', 'path', 'size']);
      assert.match(entry.path, /^package\//);
      assert.equal(Number.isInteger(entry.size), true);
      assert.match(entry.mode, /^0[0-7]{3}$/);
    }

    const checksumPath = join(destination, 'taskmem-0.3.0.sha256');
    const manifestPath = join(destination, 'taskmem-0.3.0.manifest.json');
    assert.equal(readFileSync(checksumPath, 'utf8'), `${built.sha256}  taskmem-0.3.0.tgz\n`);
    assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')), built);
    const verified = output(run(checksumVerifier, [checksumPath]));
    assert.deepEqual(verified, {
      kind: 'taskmem.checksum-verification',
      ok: true,
      algorithm: 'sha256',
      file: 'taskmem-0.3.0.tgz',
      sha256: built.sha256,
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('two independent clean Git repositories reproduce identical tarball bytes and manifests', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-reproducible-'));
  try {
    const first = join(temporary, 'first');
    const second = join(temporary, 'second');
    cleanSnapshot(first);
    cleanSnapshot(second);
    const firstResult = output(run(join(first, 'scripts', 'build-release-artifact.mjs'), [], { cwd: first }));
    const secondResult = output(run(join(second, 'scripts', 'build-release-artifact.mjs'), [], { cwd: second }));
    assert.equal(firstResult.sha256, secondResult.sha256);
    assert.deepEqual(firstResult.files, secondResult.files);
    assert.deepEqual(
      readFileSync(join(first, 'dist', 'taskmem-0.3.0.tgz')),
      readFileSync(join(second, 'dist', 'taskmem-0.3.0.tgz')),
    );
    assert.equal(
      readFileSync(join(first, 'dist', 'taskmem-0.3.0.manifest.json'), 'utf8'),
      readFileSync(join(second, 'dist', 'taskmem-0.3.0.manifest.json'), 'utf8'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('release builder appends exact relative paths to explicit and environment GitHub outputs', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-github-output-'));
  try {
    const project = join(temporary, 'project');
    cleanSnapshot(project);
    const projectBuilder = join(project, 'scripts', 'build-release-artifact.mjs');
    const expected = [
      'stem=taskmem-0.3.0',
      'tarball=dist/taskmem-0.3.0.tgz',
      'checksum=dist/taskmem-0.3.0.sha256',
      'manifest=dist/taskmem-0.3.0.manifest.json',
      '',
    ].join('\n');

    const explicit = join(temporary, 'explicit-output.txt');
    writeFileSync(explicit, 'before=kept\n');
    output(run(projectBuilder, ['--github-output', explicit], { cwd: project, env: { GITHUB_OUTPUT: '' } }));
    assert.equal(readFileSync(explicit, 'utf8'), `before=kept\n${expected}`);

    const fallback = join(temporary, 'fallback-output.txt');
    writeFileSync(fallback, '');
    output(run(projectBuilder, ['--github-output'], { cwd: project, env: { GITHUB_OUTPUT: fallback } }));
    assert.equal(readFileSync(fallback, 'utf8'), expected);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('release builder rejects malformed arguments and unsafe GitHub outputs before artifact mutation', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-invalid-args-'));
  try {
    const cases = [
      { label: 'unknown argument', args: project => ['--destination', join(project, 'out'), '--unknown'], pattern: /unknown argument/i },
      { label: 'missing destination operand', args: () => ['--destination'], pattern: /destination requires a path/i },
      { label: 'duplicate destination', args: project => ['--destination', join(project, 'out'), '--destination', join(project, 'out')], pattern: /duplicate.*destination/i },
      { label: 'missing GitHub output', args: project => ['--destination', join(project, 'out'), '--github-output'], pattern: /github-output requires/i },
      { label: 'duplicate GitHub output', args: project => ['--destination', join(project, 'out'), '--github-output', join(project, 'one'), '--github-output', join(project, 'two')], pattern: /duplicate.*github-output/i },
    ];
    for (const item of cases) {
      const project = join(temporary, item.label.replaceAll(' ', '-'));
      cleanSnapshot(project);
      const result = run(join(project, 'scripts', 'build-release-artifact.mjs'), item.args(project), {
        cwd: project,
        env: { GITHUB_OUTPUT: '' },
      });
      assert.notEqual(result.status, 0, item.label);
      assert.match(result.stderr, item.pattern, item.label);
      assert.equal(existsSync(join(project, 'dist')), false, item.label);
      assert.equal(existsSync(join(project, 'out')), false, item.label);
    }

    const project = join(temporary, 'dangling-output');
    cleanSnapshot(project);
    const dangling = join(project, 'github-output');
    symlinkSync(join(project, 'missing-output-target'), dangling);
    const result = run(join(project, 'scripts', 'build-release-artifact.mjs'), ['--destination', join(project, 'out'), '--github-output'], {
      cwd: project,
      env: { GITHUB_OUTPUT: dangling },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular file/i);
    assert.equal(existsSync(join(project, 'out')), false);
    assert.equal(lstatSync(dangling).isSymbolicLink(), true);
    assert.equal(existsSync(join(project, 'missing-output-target')), false);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

for (const [label, linkedName] of [
  ['tarball', 'taskmem-0.3.0.tgz'],
  ['checksum', 'taskmem-0.3.0.sha256'],
  ['manifest', 'taskmem-0.3.0.manifest.json'],
  ['unrelated file', null],
]) {
  test(`release builder rejects GitHub output hard-linked to ${label} before mutation`, () => {
    const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-hardlink-'));
    try {
      const destination = join(temporary, 'dist');
      mkdirSync(destination);
      const prior = new Map([
        ['taskmem-0.3.0.tgz', Buffer.from('prior tarball\n')],
        ['taskmem-0.3.0.sha256', Buffer.from('prior checksum\n')],
        ['taskmem-0.3.0.manifest.json', Buffer.from('prior manifest\n')],
      ]);
      for (const [name, bytes] of prior) writeFileSync(join(destination, name), bytes);
      const unrelated = join(temporary, 'unrelated.txt');
      if (!linkedName) writeFileSync(unrelated, 'unrelated content\n');
      const source = linkedName ? join(destination, linkedName) : unrelated;
      const githubOutput = join(temporary, 'github-output.txt');
      linkSync(source, githubOutput);
      const sourceBefore = readFileSync(source);

      const result = run(builder, ['--destination', destination, '--github-output', githubOutput]);
      assert.notEqual(result.status, 0, label);
      assert.match(result.stderr, /hard link|single-link|must not alias/i, label);
      for (const [name, bytes] of prior) assert.deepEqual(readFileSync(join(destination, name)), bytes, `${label}:${name}`);
      assert.deepEqual(readFileSync(source), sourceBefore, label);
      assert.deepEqual(readFileSync(githubOutput), sourceBefore, label);
      assert.equal(lstatSync(githubOutput).nlink, 2, label);
      assert.deepEqual(readdirSync(destination).filter(name => name.startsWith('.taskmem-release-staging-')), [], label);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

test('release builder preflights every final target before changing any prior output', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-preflight-'));
  try {
    for (const unsafe of ['checksum-directory', 'manifest-dangling-alias']) {
      const destination = join(temporary, unsafe);
      mkdirSync(destination);
      const tarball = join(destination, 'taskmem-0.3.0.tgz');
      const checksum = join(destination, 'taskmem-0.3.0.sha256');
      const manifest = join(destination, 'taskmem-0.3.0.manifest.json');
      writeFileSync(tarball, 'prior tarball\n');
      writeFileSync(checksum, 'prior checksum\n');
      writeFileSync(manifest, 'prior manifest\n');
      if (unsafe === 'checksum-directory') {
        rmSync(checksum);
        mkdirSync(checksum);
      } else {
        rmSync(manifest);
        symlinkSync(join(destination, 'missing-manifest'), manifest);
      }

      const result = run(builder, ['--destination', destination]);
      assert.notEqual(result.status, 0, unsafe);
      assert.equal(readFileSync(tarball, 'utf8'), 'prior tarball\n', unsafe);
      if (unsafe === 'checksum-directory') assert.equal(readdirSync(checksum).length, 0, unsafe);
      else assert.equal(readFileSync(checksum, 'utf8'), 'prior checksum\n', unsafe);
      assert.equal(existsSync(join(destination, 'missing-manifest')), false, unsafe);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('release builder rolls back prior regular outputs when staged publication fails', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-builder-publish-rollback-'));
  try {
    const destination = join(temporary, 'dist');
    mkdirSync(destination);
    const prior = new Map([
      ['taskmem-0.3.0.tgz', Buffer.from('prior tarball\n')],
      ['taskmem-0.3.0.sha256', Buffer.from('prior checksum\n')],
      ['taskmem-0.3.0.manifest.json', Buffer.from('prior manifest\n')],
    ]);
    for (const [name, bytes] of prior) writeFileSync(join(destination, name), bytes);
    const preserved = join(destination, '.taskmem-release-staging-user-data');
    mkdirSync(preserved);
    writeFileSync(join(preserved, 'sentinel'), 'keep\n');

    const result = run(builder, ['--destination', destination], {
      env: { TASKMEM_RELEASE_FAILPOINT: 'after-publish-checksum' },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /after-publish-checksum/);
    for (const [name, bytes] of prior) assert.deepEqual(readFileSync(join(destination, name)), bytes, name);
    assert.equal(readFileSync(join(preserved, 'sentinel'), 'utf8'), 'keep\n');
    assert.deepEqual(readdirSync(destination).filter(name => name.startsWith('.taskmem-release-staging-')), ['.taskmem-release-staging-user-data']);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('checksum verifier rejects extra entries, escaping names, symlinks, wrong basenames, and mismatches', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-checksum-'));
  const checksum = join(temporary, 'taskmem-0.3.0.sha256');
  const tarball = join(temporary, 'taskmem-0.3.0.tgz');
  try {
    writeFileSync(tarball, 'artifact');
    const invalid = [
      `${'0'.repeat(64)}  taskmem-0.3.0.tgz\n${'0'.repeat(64)}  second.tgz\n`,
      `${'0'.repeat(64)}  ../taskmem-0.3.0.tgz\n`,
      `${'0'.repeat(64)}  wrong-name.tgz\n`,
      `${'0'.repeat(64)}  taskmem-0.3.0.tgz\n`,
    ];
    for (const line of invalid) {
      writeFileSync(checksum, line);
      assert.notEqual(run(checksumVerifier, [checksum]).status, 0, line);
    }
    rmSync(tarball);
    writeFileSync(join(temporary, 'outside.tgz'), 'artifact');
    symlinkSync(join(temporary, 'outside.tgz'), tarball);
    writeFileSync(checksum, `${'0'.repeat(64)}  taskmem-0.3.0.tgz\n`);
    assert.notEqual(run(checksumVerifier, [checksum]).status, 0);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('packed artifact verifier exercises the isolated public journey and audits exact provider configuration restoration', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-packed-journey-'));
  try {
    const destination = join(temporary, 'dist');
    const built = output(run(builder, ['--destination', destination]));
    const verified = output(run(artifactVerifier, [built.tarball]));
    assert.equal(verified.kind, 'taskmem.packed-artifact-verification');
    assert.equal(verified.ok, true);
    assert.equal(verified.package, 'taskmem@0.3.0');
    assert.equal(verified.normal_install.inert, true);
    assert.equal(verified.ignore_scripts_install.ok, true);
    assert.equal(verified.journey.setup, true);
    assert.equal(verified.journey.activation, true);
    assert.equal(verified.journey.fresh_process_resume, true);
    assert.equal(verified.journey.controller_transfer, true);
    assert.equal(verified.journey.second_adapter_resume, true);
    assert.equal(verified.journey.hermes.before_native_approval, 'configured_pending_consent');
    assert.equal(verified.journey.hermes.before_ready, false);
    assert.equal(verified.journey.hermes.after_native_approval, 'healthy');
    assert.equal(verified.journey.hermes.after_structural_health, 'healthy');
    assert.equal(verified.journey.hermes.after_ready, false);
    assert.equal(verified.journey.hermes.approval_audit.taskmem_wrote_approval, false);
    assert.equal(verified.journey.hermes.approval_audit.native_helper_changed_approval, true);
    assert.deepEqual(verified.journey.hermes.approval_audit.taskmem_mutations, []);
    assert.deepEqual(verified.journey.hermes.approval_audit.observations.map(item => item.phase), [
      'before_setup', 'after_setup',
      'before_pending_doctor', 'after_pending_doctor',
      'before_native_helper', 'after_native_helper',
      'before_healthy_doctor', 'after_healthy_doctor',
      'before_uninstall', 'after_uninstall', 'final',
    ]);
    assert.equal(verified.journey.codex.hook_trust, 'configured_provider_trust_unverified');
    assert.equal(verified.journey.codex.structural_health, 'healthy');
    assert.match(verified.journey.codex.review_action, /Codex.*\/hooks/i);
    assert.deepEqual(verified.journey.codex.hooks, {
      unrelated_session_start_preserved: true,
      unrelated_stop_preserved: true,
      taskmem_handlers_exact: true,
      exact_original_bytes_restored: true,
    });
    assert.equal(verified.journey.doctor, true);
    assert.equal(verified.journey.doctor_ready, false);
    assert.equal(verified.journey.uninstall, true);
    assert.deepEqual(verified.journey.audited_provider_configuration, {
      files: [
        'codex/AGENTS.md',
        'codex/hooks.json',
        'claude/CLAUDE.md',
        'claude/settings.json',
        'hermes/SOUL.md',
        'hermes/config.yaml',
      ],
      exact_original_bytes_restored: true,
    });
    assert.equal(Object.hasOwn(verified.journey, 'configuration_restored'), false);
    assert.equal(verified.privacy.violations.length, 0);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('packed artifact verifier rejects a tarball filename that disagrees with package identity', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'taskmem-packed-filename-'));
  try {
    const destination = join(temporary, 'dist');
    const built = output(run(builder, ['--destination', destination]));
    const renamed = join(destination, 'taskmem-wrong-version.tgz');
    cpSync(built.tarball, renamed);
    const result = run(artifactVerifier, [renamed]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /filename does not match the package identity/i);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('approval audit derives TaskMem writes from complete lifecycle observations', async () => {
  const { deriveApprovalAudit } = await import('../scripts/verify-packed-artifact.mjs');
  const absent = { exists: false };
  const approved = { exists: true, sha256: 'a'.repeat(64), mode: 0o600 };
  const phases = [
    ['before_setup', absent], ['after_setup', absent],
    ['before_pending_doctor', absent], ['after_pending_doctor', absent],
    ['before_native_helper', absent], ['after_native_helper', approved],
    ['before_healthy_doctor', approved], ['after_healthy_doctor', approved],
    ['before_uninstall', approved], ['after_uninstall', approved], ['final', approved],
  ].map(([phase, state]) => ({ phase, state }));
  const clean = deriveApprovalAudit(phases);
  assert.equal(clean.taskmem_wrote_approval, false);
  assert.equal(clean.native_helper_changed_approval, true);
  assert.deepEqual(clean.taskmem_mutations, []);

  for (const [phase, boundary, state] of [
    ['after_setup', 'setup', approved],
    ['after_pending_doctor', 'pending_doctor', approved],
    ['before_native_helper', 'project_journey', approved],
    ['after_healthy_doctor', 'healthy_doctor', absent],
    ['after_uninstall', 'uninstall', absent],
    ['final', 'final_readback', absent],
  ]) {
    const changed = phases.map(item => item.phase === phase ? { ...item, state } : item);
    const dirty = deriveApprovalAudit(changed);
    assert.equal(dirty.taskmem_wrote_approval, true, phase);
    assert.equal(dirty.taskmem_mutations.includes(boundary), true, phase);
  }
  assert.throws(() => deriveApprovalAudit(phases.slice(1)), /complete ordered lifecycle/i);
});

for (const [label, content] of [
  ['personal path', 'private /Users/example/work\n'],
  ['internal workflow marker', 'artifact .agent-harness/state.yaml\n'],
  ['private key', '-----BEGIN PRIVATE KEY-----\n'],
  ['encrypted PKCS8 private key', '-----BEGIN ENCRYPTED PRIVATE KEY-----\n'],
  ['bearer token', 'Authorization: Bearer secret-value\n'],
  ['NPM_TOKEN assignment', 'NPM_TOKEN=synthetic-fixture-value\n'],
  ['NODE_AUTH_TOKEN assignment', 'NODE_AUTH_TOKEN: synthetic-fixture-value\n'],
  ['equivalent GitHub token assignment', 'github_token = "synthetic-fixture-value"\n'],
  ['npm token shape', `npm_${'x'.repeat(36)}\n`],
  ['GitHub classic token shape', `ghp_${'x'.repeat(36)}\n`],
  ['GitHub fine-grained token shape', `github_pat_${'x'.repeat(24)}_${'y'.repeat(32)}\n`],
  ['scoped install', 'npm install @example/taskmem\n'],
  ['NUL-prefixed bearer and key material', '\0Authorization: Bearer hidden-secret\n-----BEGIN PRIVATE KEY-----\n'],
]) {
  test(`packed artifact privacy scan rejects ${label}`, () => {
    const temporary = mkdtempSync(join(tmpdir(), 'taskmem-packed-private-'));
    const packageRoot = join(temporary, 'package');
    mkdirSync(packageRoot);
    writeFileSync(join(packageRoot, 'package.json'), '{"name":"taskmem","version":"0.3.0"}\n');
    writeFileSync(join(packageRoot, 'README.md'), content);
    const tarball = join(temporary, 'taskmem-0.3.0.tgz');
    const packed = spawnSync('tar', ['-czf', tarball, '-C', temporary, 'package'], { encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr || packed.stdout);
    try {
      const result = run(artifactVerifier, ['--privacy-only', tarball]);
      assert.notEqual(result.status, 0);
      const report = JSON.parse(result.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.privacy.violations.length > 0, true);
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  });
}
