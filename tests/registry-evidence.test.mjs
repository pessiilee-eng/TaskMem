import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as registryVerifier from '../scripts/verify-public-registry.mjs';

const {
  evaluateInterruptionEvidence,
  verifyPublicRegistry,
} = registryVerifier;

const bytes = Buffer.from('canonical public package bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const commit = 'a'.repeat(40);
const repository = 'https://github.com/pessiilee-eng/TaskMem';

function tagEvidence(overrides = {}) {
  return {
    kind: 'taskmem.tag-evidence', version: 1, repository,
    repository_visibility: 'private', tag: 'v0.1.0', commit,
    artifact_sha256: sha256, linked_paths: 'passed', passed: true,
    ...overrides,
  };
}

function dependencies(overrides = {}) {
  return {
    createFreshRoots: async () => ({
      home: '/isolated/home', cache: '/isolated/npm-cache', workspace: '/isolated/workspace',
      home_was_empty: true, cache_was_empty: true,
    }),
    acquire: async context => ({
      bytes,
      tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
      metadata: {
        name: 'taskmem', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' },
      },
      npmPage: `<html><h1>TaskMem</h1><p>0.1.0 npx taskmem setup ${repository}</p></html>`,
      context,
    }),
    journey: async context => ({
      setup: true, activation: true, checkpoint: true, interruption_resume: true,
      doctor: true, uninstall: true,
      runtime_source: 'downloaded-artifact', checkout_used: false, context,
    }),
    ...overrides,
  };
}

async function verify(options = {}, deps = dependencies()) {
  return verifyPublicRegistry({
    packageName: 'taskmem', expectedVersion: '0.1.0', expectedSha256: sha256,
    tagEvidence: tagEvidence(), repository, projectRoot: '/checkout/must-not-be-used',
    ...options,
  }, deps);
}

async function capturePublicAcquisition(baseEnv = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'taskmem-registry-acquire-'));
  const tarball = join(workspace, 'taskmem-0.1.0.tgz');
  const calls = [];
  writeFileSync(tarball, bytes);
  try {
    await registryVerifier.acquirePublicArtifact({
      packageName: 'taskmem', version: '0.1.0',
      home: '/isolated/home', cache: '/isolated/npm-cache', workspace,
    }, {
      baseEnv,
      runCommand(command, args, options) {
        calls.push({ command, args, env: options.env });
        if (args[0] === 'pack') {
          return { status: 0, stdout: JSON.stringify([{ filename: 'taskmem-0.1.0.tgz' }]), stderr: '' };
        }
        return {
          status: 0,
          stdout: JSON.stringify({
            name: 'taskmem', version: '0.1.0',
            repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' },
          }),
          stderr: '',
        };
      },
      fetchPage: async () => ({ ok: true, text: async () => '<h1>TaskMem</h1>' }),
    });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
  return { calls, workspace };
}

test('public registry acquisition pins npm pack and npm view to the official npm registry', async () => {
  assert.equal(
    typeof registryVerifier.acquirePublicArtifact,
    'function',
    'the default acquisition path must be directly testable without registry access',
  );

  const { calls, workspace } = await capturePublicAcquisition({
    npm_config_registry: 'https://mirror.invalid',
    NPM_CONFIG_REGISTRY: 'https://another-mirror.invalid',
  });

  assert.deepEqual(calls.map(call => [call.command, call.args]), [
    ['npm', [
      'pack', 'taskmem@0.1.0', '--json', '--ignore-scripts', '--pack-destination', workspace,
      '--registry', 'https://registry.npmjs.org',
    ]],
    ['npm', [
      'view', 'taskmem@0.1.0', 'name', 'version', 'repository', '--json',
      '--registry', 'https://registry.npmjs.org',
    ]],
  ]);
  for (const call of calls) {
    assert.equal(call.env.npm_config_registry, undefined);
    assert.equal(call.env.NPM_CONFIG_REGISTRY, undefined);
  }
});

test('public registry acquisition removes every inherited npm config before restoring controlled settings', async () => {
  const { calls } = await capturePublicAcquisition({
    npm_config_registry: 'https://mirror.invalid',
    NPM_CONFIG_USERCONFIG: '/untrusted/npmrc',
    NpM_CoNfIg_PrOxY: 'https://proxy.invalid',
    npm_config_cache: '/untrusted/cache',
    NPM_CONFIG_AUDIT: 'true',
    nPm_CoNfIg_FuNd: 'true',
    PATH: '/safe/bin',
  });

  for (const call of calls) {
    const npmConfigKeys = Object.keys(call.env)
      .filter(key => key.toLowerCase().startsWith('npm_config_'))
      .sort();
    assert.deepEqual(npmConfigKeys, [
      'npm_config_audit',
      'npm_config_cache',
      'npm_config_fund',
    ]);
    assert.equal(call.env.npm_config_cache, '/isolated/npm-cache');
    assert.equal(call.env.npm_config_audit, 'false');
    assert.equal(call.env.npm_config_fund, 'false');
    assert.equal(call.env.PATH, '/safe/bin');
  }
});

test('public registry acquisition removes every case-insensitive proxy variable', async () => {
  const { calls } = await capturePublicAcquisition({
    HTTP_PROXY: 'http://uppercase-http.invalid',
    http_proxy: 'http://lowercase-http.invalid',
    HtTp_PrOxY: 'http://mixed-http.invalid',
    HTTPS_PROXY: 'http://uppercase-https.invalid',
    https_proxy: 'http://lowercase-https.invalid',
    HtTpS_pRoXy: 'http://mixed-https.invalid',
    ALL_PROXY: 'socks://uppercase-all.invalid',
    all_proxy: 'socks://lowercase-all.invalid',
    AlL_PrOxY: 'socks://mixed-all.invalid',
    NO_PROXY: 'registry.npmjs.org',
    no_proxy: 'localhost',
    No_PrOxY: 'example.invalid',
    PATH: '/safe/bin',
  });
  const proxyKeys = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);

  for (const call of calls) {
    assert.deepEqual(
      Object.keys(call.env).filter(key => proxyKeys.has(key.toLowerCase())),
      [],
    );
    assert.equal(call.env.PATH, '/safe/bin');
  }
});

test('default journey interprets observable checkpoint and fresh-resume state summaries', () => {
  const activation = {
    activation_complete: true,
    updated_at: '2026-07-22T05:00:00.000Z',
    stage: 'verification',
    next_step: 'Resume from the public artifact',
  };
  const checkpoint = {
    project_name: 'Registry Verification',
    updated_at: '2026-07-22T05:00:01.000Z',
    stage: 'registry-interruption-checkpoint',
    next_step: 'Resume after the public registry interruption checkpoint',
  };
  const resume = { ...checkpoint };

  assert.deepEqual(evaluateInterruptionEvidence({
    activation, checkpoint, resume, projectName: 'Registry Verification',
  }), { checkpoint: true, interruption_resume: true });

  assert.deepEqual(evaluateInterruptionEvidence({
    activation, checkpoint: { ...checkpoint, updated_at: activation.updated_at }, resume,
    projectName: 'Registry Verification',
  }), { checkpoint: false, interruption_resume: false });
  assert.deepEqual(evaluateInterruptionEvidence({
    activation, checkpoint, resume: { ...resume, next_step: 'marker lost' },
    projectName: 'Registry Verification',
  }), { checkpoint: true, interruption_resume: false });
});

test('registry verifier emits evidence only after exact bytes, metadata, page, and fresh journey pass', async () => {
  assert.deepEqual(await verify(), {
    kind: 'taskmem.registry-evidence', version: 1, package: 'taskmem', release: '0.1.0',
    repository, prepublish_repository_visibility: 'private', tag: 'v0.1.0', commit,
    artifact_sha256: sha256, fresh_home: true, fresh_npm_cache: true,
    npm_page: 'passed', rendered_readme: 'passed', repository_metadata: 'passed',
    journey: 'passed', passed: true,
  });
});

test('registry verifier passes isolated roots and never the checkout to acquisition or journey', async () => {
  const contexts = [];
  await verify({}, dependencies({
    acquire: async context => {
      contexts.push(context);
      return {
        bytes, tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
        metadata: { name: 'taskmem', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' } },
        npmPage: `<h1>TaskMem</h1> 0.1.0 npx taskmem setup ${repository}`,
      };
    },
    journey: async context => {
      contexts.push(context);
      return {
        setup: true, activation: true, checkpoint: true, interruption_resume: true,
        doctor: true, uninstall: true, runtime_source: 'downloaded-artifact', checkout_used: false,
      };
    },
  }));
  assert.equal(contexts.length, 2);
  for (const context of contexts) {
    assert.equal(JSON.stringify(context).includes('/checkout/must-not-be-used'), false);
    assert.equal(context.home, '/isolated/home');
    assert.equal(context.cache, '/isolated/npm-cache');
  }
});

test('registry verifier rejects a wrong version or artifact checksum', async () => {
  await assert.rejects(() => verify({ expectedVersion: '0.3.0' }), /tag|version/i);
  await assert.rejects(() => verify({ expectedSha256: 'c'.repeat(64) }), /tag|artifact/i);
  await assert.rejects(() => verify({}, dependencies({
    acquire: async () => ({
      bytes: Buffer.from('different'), tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
      metadata: { name: 'taskmem', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' } },
      npmPage: `<h1>TaskMem</h1> 0.1.0 npx taskmem setup ${repository}`,
    }),
  })), /SHA-256|bytes/i);
});

test('registry verifier rejects missing, failed, public, or mismatched private-tag evidence', async () => {
  await assert.rejects(() => verify({ tagEvidence: null }), /tag evidence/i);
  await assert.rejects(() => verify({ tagEvidence: tagEvidence({ passed: false }) }), /tag evidence/i);
  await assert.rejects(() => verify({ tagEvidence: tagEvidence({ repository_visibility: 'public' }) }), /private/i);
  await assert.rejects(() => verify({ tagEvidence: tagEvidence({ repository: 'https://github.com/other/repo' }) }), /repository/i);
});

test('registry verifier rejects warm HOME or cache roots', async () => {
  await assert.rejects(() => verify({}, dependencies({
    createFreshRoots: async () => ({
      home: '/isolated/home', cache: '/isolated/npm-cache', workspace: '/isolated/workspace',
      home_was_empty: false, cache_was_empty: true,
    }),
  })), /fresh HOME/i);
  await assert.rejects(() => verify({}, dependencies({
    createFreshRoots: async () => ({
      home: '/isolated/home', cache: '/isolated/npm-cache', workspace: '/isolated/workspace',
      home_was_empty: true, cache_was_empty: false,
    }),
  })), /fresh npm cache/i);
});

test('registry verifier refuses fresh roots inside the source checkout', async () => {
  await assert.rejects(() => verify({}, dependencies({
    createFreshRoots: async () => ({
      home: '/checkout/must-not-be-used/home',
      cache: '/checkout/must-not-be-used/cache',
      workspace: '/checkout/must-not-be-used/workspace',
      home_was_empty: true,
      cache_was_empty: true,
    }),
  })), /checkout|source/i);
});

test('registry verifier rejects checkout leakage and any failed journey gate', async () => {
  await assert.rejects(() => verify({}, dependencies({
    journey: async () => ({
      setup: true, activation: true, checkpoint: true, interruption_resume: true,
      doctor: true, uninstall: true, runtime_source: 'checkout', checkout_used: true,
    }),
  })), /checkout|downloaded artifact/i);
  for (const gate of ['setup', 'activation', 'checkpoint', 'interruption_resume', 'doctor', 'uninstall']) {
    await assert.rejects(() => verify({}, dependencies({
      journey: async () => ({
        setup: true, activation: true, checkpoint: true, interruption_resume: true,
        doctor: true, uninstall: true, runtime_source: 'downloaded-artifact', checkout_used: false,
        [gate]: false,
      }),
    })), new RegExp(gate.replace('_', '.?'), 'i'));
    await assert.rejects(() => verify({}, dependencies({
      journey: async () => {
        const result = {
          setup: true, activation: true, checkpoint: true, interruption_resume: true,
          doctor: true, uninstall: true, runtime_source: 'downloaded-artifact', checkout_used: false,
        };
        delete result[gate];
        return result;
      },
    })), new RegExp(gate.replace('_', '.?'), 'i'));
  }
});

test('registry verifier rejects npm page fetch or rendered-copy failure', async () => {
  await assert.rejects(() => verify({}, dependencies({
    acquire: async () => ({
      bytes, tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
      metadata: { name: 'taskmem', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' } },
      npmPage: '',
    }),
  })), /npm page/i);
  for (const missing of ['TaskMem', '0.1.0', 'npx taskmem setup', repository]) {
    const page = `<h1>TaskMem</h1> 0.1.0 npx taskmem setup ${repository}`.replace(missing, '');
    await assert.rejects(() => verify({}, dependencies({
      acquire: async () => ({
        bytes, tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
        metadata: { name: 'taskmem', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' } },
        npmPage: page,
      }),
    })), /rendered|npm page/i);
  }
});

test('registry verifier rejects wrong package or repository metadata', async () => {
  await assert.rejects(() => verify({}, dependencies({
    acquire: async () => ({
      bytes, tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
      metadata: { name: 'other', version: '0.1.0', repository: { url: 'git+https://github.com/pessiilee-eng/TaskMem.git' } },
      npmPage: `<h1>TaskMem</h1> 0.1.0 npx taskmem setup ${repository}`,
    }),
  })), /package metadata/i);
  await assert.rejects(() => verify({}, dependencies({
    acquire: async () => ({
      bytes, tarball: '/isolated/workspace/taskmem-0.1.0.tgz',
      metadata: { name: 'taskmem', version: '0.1.0', repository: { url: 'https://github.com/other/repo' } },
      npmPage: `<h1>TaskMem</h1> 0.1.0 npx taskmem setup ${repository}`,
    }),
  })), /repository metadata/i);
});
