import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  aggregateCiEvidence,
  expectedCellIdentities,
} from '../scripts/aggregate-ci-evidence.mjs';
import {
  createCiCellEvidence,
  createSyscallEvidence,
  localTarballSpec,
  npmCliPath,
} from '../scripts/write-ci-cell-evidence.mjs';

const commit = 'a'.repeat(40);
const sha256 = 'b'.repeat(64);
const tracedCommands = ['version', 'help', 'validate', 'resume', 'codex-adapter-resume'];

function syscallReport(overrides = {}) {
  return {
    kind: 'taskmem.runtime-network-verification',
    ok: true,
    skipped: false,
    platform: 'linux',
    traced_commands: tracedCommands,
    violations: [],
    acquisition_outside_trace: true,
    ...overrides,
  };
}

function command(name, status = 0) {
  return { name, command: `verify ${name}`, status, passed: true };
}

function cell(os, node, expectation = 'supported') {
  const commands = expectation === 'supported'
    ? [command('checksum'), command('packed_journey'), command('demos')]
    : [command('checksum'), command('install'), command('setup_refusal', 1)];
  return createCiCellEvidence({
    commit,
    artifact_sha256: sha256,
    os,
    node,
    expectation,
    commands,
    ...(os === 'linux' && String(node) === '24'
      ? { syscall: command('network_syscalls') }
      : {}),
  });
}

function completeCells() {
  return [
    cell('linux', 20), cell('linux', 22), cell('linux', 24),
    cell('macos', 20), cell('macos', 22), cell('macos', 24),
    cell('windows', 20, 'unsupported'),
  ];
}

function aggregate(cells = completeCells(), overrides = {}) {
  return aggregateCiEvidence({
    commit,
    artifactManifest: {
      kind: 'taskmem.release-artifact', package: 'taskmem', version: '0.1.0', sha256,
    },
    cells,
    ...overrides,
  });
}

test('Windows local install uses an absolute file URL independent of npm prefix cwd', () => {
  const relative = 'downloads/release/taskmem-0.1.0.tgz';
  assert.equal(localTarballSpec(relative), pathToFileURL(resolve(relative)).href);
});

test('Windows local install requires the npm CLI path injected by npm exec', () => {
  assert.equal(npmCliPath({ npm_execpath: '/opt/npm/bin/npm-cli.js' }), '/opt/npm/bin/npm-cli.js');
  assert.throws(() => npmCliPath({}), /npm_execpath/i);
});

test('cell writer emits the canonical supported-cell contract', () => {
  assert.deepEqual(Object.keys(cell('macos', 20)), [
    'kind', 'version', 'commit', 'artifact_sha256', 'os', 'node',
    'expectation', 'commands', 'passed',
  ]);
  assert.deepEqual(cell('macos', 20), {
    kind: 'taskmem.ci-cell',
    version: 1,
    commit,
    artifact_sha256: sha256,
    os: 'macos',
    node: '20',
    expectation: 'supported',
    commands: [command('checksum'), command('packed_journey'), command('demos')],
    passed: true,
  });
});

test('cell writer requires the Linux Node 24 syscall gate', () => {
  assert.throws(() => createCiCellEvidence({
    commit,
    artifact_sha256: sha256,
    os: 'linux',
    node: 24,
    expectation: 'supported',
    commands: [command('checksum'), command('packed_journey'), command('demos')],
  }), /syscall/i);
});

test('missing strace cannot become passing writer or aggregate evidence', () => {
  assert.throws(
    () => createSyscallEvidence(undefined, { command: 'strace -f node taskmem' }),
    /syscall result|strace/i,
  );
  assert.throws(
    () => createSyscallEvidence({
      kind: 'taskmem.runtime-network-verification',
      ok: false,
      skipped: false,
      platform: 'linux',
      error: 'spawnSync strace ENOENT',
    }, { command: 'strace -f node taskmem' }),
    /syscall result|strace/i,
  );

  const noSyscall = completeCells();
  delete noSyscall[2].syscall;
  assert.throws(() => aggregate(noSyscall), /syscall/i);
});

test('syscall writer requires the exact canonical traced-command report', () => {
  const options = { command: 'node scripts/verify-runtime-network.mjs taskmem.tgz' };
  assert.deepEqual(createSyscallEvidence(syscallReport(), options), {
    name: 'network_syscalls', command: options.command, status: 0, passed: true,
  });

  const tamperedCommands = [
    tracedCommands.slice(0, -1),
    ['version', 'help', 'validate', 'resume', 'resume'],
    ['help', 'version', 'validate', 'resume', 'codex-adapter-resume'],
    [...tracedCommands, 'extra-command'],
  ];
  for (const commands of tamperedCommands) {
    assert.throws(
      () => createSyscallEvidence(syscallReport({ traced_commands: commands }), options),
      /traced.?commands|syscall result/i,
    );
  }
  assert.throws(
    () => createSyscallEvidence(syscallReport({ unexpected: true }), options),
    /unknown|extra/i,
  );
});

test('cell writer rejects missing, extra, or failed command gates', () => {
  const base = {
    commit, artifact_sha256: sha256, os: 'macos', node: 22, expectation: 'supported',
  };
  assert.throws(() => createCiCellEvidence({ ...base, commands: [command('checksum'), command('packed_journey')] }), /command gates/i);
  assert.throws(() => createCiCellEvidence({
    ...base,
    commands: [command('checksum'), command('packed_journey'), command('demos'), command('extra')],
  }), /command gates/i);
  assert.throws(() => createCiCellEvidence({
    ...base,
    commands: [command('checksum'), { ...command('packed_journey'), passed: false }, command('demos')],
  }), /passed/i);
});

test('cell writer rejects extra contract keys and invalid identities', () => {
  assert.throws(() => createCiCellEvidence({
    commit, artifact_sha256: sha256, os: 'macos', node: 20, expectation: 'supported',
    commands: [command('checksum'), command('packed_journey'), command('demos')], extra: true,
  }), /extra|unknown/i);
  assert.throws(() => createCiCellEvidence({
    commit: commit.toUpperCase(), artifact_sha256: sha256, os: 'macos', node: 20, expectation: 'supported',
    commands: [command('checksum'), command('packed_journey'), command('demos')],
  }), /commit/i);
});

test('aggregator emits deterministic sorted evidence for exactly seven cells', () => {
  const result = aggregate(completeCells().toReversed());
  assert.deepEqual(result, {
    kind: 'taskmem.ci-evidence',
    version: 1,
    commit,
    artifact_sha256: sha256,
    supported_cells: 6,
    windows_refusal: 'passed',
    linux_network_syscalls: 'passed',
    cells: completeCells(),
    passed: true,
  });
  assert.deepEqual(expectedCellIdentities(), [
    'linux-20-supported', 'linux-22-supported', 'linux-24-supported',
    'macos-20-supported', 'macos-22-supported', 'macos-24-supported',
    'windows-20-unsupported',
  ]);
});

test('aggregator rejects a wrong artifact SHA or commit', () => {
  const wrongSha = completeCells();
  wrongSha[0] = { ...wrongSha[0], artifact_sha256: 'c'.repeat(64) };
  assert.throws(() => aggregate(wrongSha), /artifact/i);
  const wrongCommit = completeCells();
  wrongCommit[0] = { ...wrongCommit[0], commit: 'd'.repeat(40) };
  assert.throws(() => aggregate(wrongCommit), /commit/i);
});

test('aggregator rejects duplicate, missing, or extra cells', () => {
  const cells = completeCells();
  assert.throws(() => aggregate([...cells.slice(0, -1), cells[0]]), /duplicate|missing/i);
  assert.throws(() => aggregate(cells.slice(0, -1)), /exactly seven|missing/i);
  assert.throws(() => aggregate([...cells, { ...cells[0], node: '99' }]), /exactly seven|extra/i);
});

test('aggregator rejects missing syscall proof and failed commands', () => {
  const noSyscall = completeCells();
  noSyscall[2] = { ...noSyscall[2] };
  delete noSyscall[2].syscall;
  assert.throws(() => aggregate(noSyscall), /syscall/i);
  const failed = completeCells();
  failed[3] = {
    ...failed[3],
    commands: failed[3].commands.map(item => item.name === 'demos' ? { ...item, passed: false } : item),
    passed: false,
  };
  assert.throws(() => aggregate(failed), /passed|command/i);
});

test('aggregator rejects an invalid artifact manifest or extra cell keys', () => {
  assert.throws(() => aggregate(undefined, { artifactManifest: { sha256 } }), /manifest/i);
  const extra = completeCells();
  extra[0] = { ...extra[0], surprise: true };
  assert.throws(() => aggregate(extra), /extra|unknown/i);
});
