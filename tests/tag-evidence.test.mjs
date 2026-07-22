import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPrivateReleaseTag } from '../scripts/verify-private-release-tag.mjs';

const commit = 'a'.repeat(40);
const artifact = 'b'.repeat(64);
const repository = 'https://github.com/pessiilee-eng/TaskMem';
const tag = 'v0.1.0';
const linked = [
  'docs/assets/demo-resume.svg',
  'docs/evidence/demo-resume.json',
];

function ciEvidence(overrides = {}) {
  const command = name => ({ name, command: `verify ${name}`, status: 0, passed: true });
  const supported = (os, node) => ({
    kind: 'taskmem.ci-cell', version: 1, commit, artifact_sha256: artifact,
    os, node: String(node), expectation: 'supported',
    commands: [command('checksum'), command('packed_journey'), command('demos')],
    ...(os === 'linux' && node === 24 ? { syscall: command('network_syscalls') } : {}),
    passed: true,
  });
  const refusal = {
    kind: 'taskmem.ci-cell', version: 1, commit, artifact_sha256: artifact,
    os: 'windows', node: '20', expectation: 'unsupported',
    commands: [command('checksum'), command('install'), { ...command('setup_refusal'), status: 1 }],
    passed: true,
  };
  return {
    kind: 'taskmem.ci-evidence', version: 1, commit, artifact_sha256: artifact,
    supported_cells: 6, windows_refusal: 'passed', linux_network_syscalls: 'passed',
    cells: [supported('linux', 20), supported('linux', 22), supported('linux', 24),
      supported('macos', 20), supported('macos', 22), supported('macos', 24), refusal],
    passed: true, ...overrides,
  };
}

function readme(ref = tag) {
  return `# TaskMem\n\n![proof](${repository}/blob/${ref}/${linked[0]})\n\n[raw evidence](${repository}/blob/${ref}/${linked[1]})\n`;
}

function dependencies(overrides = {}) {
  return {
    github: async operation => {
      if (operation === 'auth') return { authenticated: true, login: 'maintainer' };
      return { visibility: 'private', nameWithOwner: 'pessiilee-eng/TaskMem', url: repository };
    },
    git: async args => {
      if (args[0] === 'ls-remote') return `${commit}\trefs/tags/${tag}\n`;
      if (args[0] === 'show') return readme();
      if (args[0] === 'ls-tree') return `${linked.join('\n')}\nREADME.md\n`;
      throw new Error(`Unexpected git operation: ${args.join(' ')}`);
    },
    ...overrides,
  };
}

async function verify(options = {}, deps = dependencies()) {
  return verifyPrivateReleaseTag({ ciEvidence: ciEvidence(), repository, tag, ...options }, deps);
}

test('private tag verifier binds authenticated visibility, tag, commit, artifact, and immutable links', async () => {
  assert.deepEqual(await verify(), {
    kind: 'taskmem.tag-evidence', version: 1, repository,
    repository_visibility: 'private', tag, commit, artifact_sha256: artifact,
    linked_paths: 'passed', passed: true,
  });
});

test('private tag verifier performs only read-only Git and GitHub operations', async () => {
  const calls = [];
  await verify({}, dependencies({
    github: async operation => {
      calls.push(['github', operation]);
      return operation === 'auth'
        ? { authenticated: true }
        : { visibility: 'private', nameWithOwner: 'pessiilee-eng/TaskMem', url: repository };
    },
    git: async args => {
      calls.push(['git', ...args]);
      if (args[0] === 'ls-remote') return `${commit}\trefs/tags/${tag}\n`;
      if (args[0] === 'show') return readme();
      return `${linked.join('\n')}\nREADME.md\n`;
    },
  }));
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [
    ['github', 'auth'], ['github', 'repository'],
    ['git', 'ls-remote'], ['git', 'show'], ['git', 'ls-tree'],
  ]);
  assert.deepEqual(calls.filter(call => call[0] === 'github').map(call => call[1]), ['auth', 'repository']);
  assert.deepEqual(calls.filter(call => call[0] === 'git').map(call => call[1]), ['ls-remote', 'show', 'ls-tree']);
  assert.equal(calls.find(call => call[1] === 'show')[2], `${commit}:README.md`);
  assert.equal(calls.find(call => call[1] === 'ls-tree').at(-1), commit);
});

test('private tag verifier fails closed for missing or unauthenticated visibility', async () => {
  await assert.rejects(() => verify({}, dependencies({ github: async () => ({}) })), /authenticated|visibility/i);
  await assert.rejects(() => verify({}, dependencies({
    github: async operation => operation === 'auth'
      ? { authenticated: false }
      : { visibility: 'private', nameWithOwner: 'pessiilee-eng/TaskMem', url: repository },
  })), /authenticated/i);
});

test('private tag verifier rejects public visibility and repository mismatch', async () => {
  await assert.rejects(() => verify({}, dependencies({
    github: async operation => operation === 'auth'
      ? { authenticated: true }
      : { visibility: 'public', nameWithOwner: 'pessiilee-eng/TaskMem', url: repository },
  })), /private/i);
  await assert.rejects(() => verify({}, dependencies({
    github: async operation => operation === 'auth'
      ? { authenticated: true }
      : { visibility: 'private', nameWithOwner: 'someone/else', url: 'https://github.com/someone/else' },
  })), /repository/i);
});

test('private tag verifier rejects a missing remote tag or wrong target', async () => {
  await assert.rejects(() => verify({}, dependencies({ git: async args => args[0] === 'ls-remote' ? '' : readme() })), /remote tag/i);
  await assert.rejects(() => verify({}, dependencies({
    git: async args => args[0] === 'ls-remote' ? `${'c'.repeat(40)}\trefs/tags/${tag}\n` : args[0] === 'show' ? readme() : `${linked.join('\n')}\n`,
  })), /commit|target/i);
});

test('private tag verifier rejects failed or mismatched CI evidence', async () => {
  await assert.rejects(() => verify({ ciEvidence: ciEvidence({ passed: false }) }), /CI evidence/i);
  await assert.rejects(() => verify({ ciEvidence: ciEvidence({ artifact_sha256: 'x' }) }), /artifact/i);
  const tampered = ciEvidence();
  tampered.cells[0] = { ...tampered.cells[0], commit: 'c'.repeat(40) };
  await assert.rejects(() => verify({ ciEvidence: tampered }), /CI evidence|commit/i);
});

test('private tag verifier rejects mutable README evidence URLs', async () => {
  await assert.rejects(() => verify({}, dependencies({
    git: async args => args[0] === 'ls-remote' ? `${commit}\trefs/tags/${tag}\n` : args[0] === 'show' ? readme('main') : `${linked.join('\n')}\n`,
  })), /immutable|tag|mutable/i);
});

test('private tag verifier rejects missing tagged proof paths', async () => {
  await assert.rejects(() => verify({}, dependencies({
    git: async args => args[0] === 'ls-remote' ? `${commit}\trefs/tags/${tag}\n` : args[0] === 'show' ? readme() : `${linked[0]}\nREADME.md\n`,
  })), /missing.*path|tagged tree/i);
});

test('private tag verifier rejects unrecognized evidence links and tag syntax', async () => {
  await assert.rejects(() => verify({}, dependencies({
    git: async args => args[0] === 'ls-remote' ? `${commit}\trefs/tags/${tag}\n` : args[0] === 'show' ? '# TaskMem\n' : 'README.md\n',
  })), /evidence link|linked path/i);
  await assert.rejects(() => verify({ tag: 'main' }), /tag/i);
});
