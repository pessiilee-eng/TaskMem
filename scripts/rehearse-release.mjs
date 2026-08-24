#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { hostname, platform } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, TextDecoder } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { validateAggregatedCiEvidence } from './aggregate-ci-evidence.mjs';

export const READINESS_KIND = 'taskmem.release-readiness';
export const READINESS_VERSION = 1;
export const RELEASE_PACKAGE = 'taskmem';
export const RELEASE_VERSION = '0.3.0';
export const FINAL_REPOSITORY = 'https://github.com/pessiilee-eng/TaskMem';
export const RELEASE_NODE_VERSION = '24.15.0';
export const RELEASE_NPM_VERSION = '11.12.1';

const CANONICAL_PACKAGE_KEYS = Object.freeze([
  'name',
  'version',
  'description',
  'license',
  'type',
  'engines',
  'packageManager',
  'bin',
  'exports',
  'files',
  'scripts',
  'repository',
  'bugs',
  'homepage',
  'keywords',
  'publishConfig',
]);
const CANONICAL_PACKAGE_FILES = Object.freeze([
  'adapters/',
  'bin/',
  'lib/',
  'templates/',
  'CHANGELOG.md',
  'LICENSE',
  'PROTOCOL.md',
  'README.md',
  'README.zh-CN.md',
  'SECURITY.md',
]);
const CANONICAL_PACKAGE_BIN = Object.freeze({
  taskmem: './bin/taskmem.mjs',
  'taskmem-init': './bin/taskmem-init.mjs',
  'taskmem-validate': './bin/taskmem-validate.mjs',
  'taskmem-resume': './bin/taskmem-resume.mjs',
  'taskmem-log': './bin/taskmem-log.mjs',
  'taskmem-handoff': './bin/taskmem-handoff.mjs',
});
const CANONICAL_PACKAGE_SCRIPTS = Object.freeze({
  test: 'npm run test:source',
  'test:source': 'node tests/run.mjs && node scripts/run-source-tests.mjs',
  'test:privacy': 'node --test tests/release.test.mjs',
  'test:artifact': 'node scripts/build-release-artifact.mjs && node scripts/check-runtime-policy.mjs dist/taskmem-0.3.0.tgz && node scripts/verify-packed-artifact.mjs dist/taskmem-0.3.0.tgz',
  'test:demos': 'node scripts/generate-demos.mjs --tarball dist/taskmem-0.3.0.tgz --check',
  'release:check': 'node scripts/rehearse-release.mjs',
});
const DEPENDENCY_FIELDS = Object.freeze([
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'optionalDependencies',
  'bundledDependencies',
  'bundleDependencies',
]);
const LIFECYCLE_HOOKS = Object.freeze([
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepack',
  'postpack',
  'prepublish',
  'prepublishOnly',
  'publish',
  'postpublish',
  'preversion',
  'version',
  'postversion',
]);

export const REQUIRED_LOCAL_GATES = Object.freeze([
  'clean_commit',
  'full_checkout_tests',
  'package_metadata',
  'artifact_checksum',
  'packed_artifact',
  'setup_lifecycle',
  'proposal_activation',
  'interruption_resume',
  'adapter_transfer',
  'doctor_uninstall',
  'demo_drift',
  'public_copy_assets',
  'workflow_policy',
  'current_host',
]);

const READINESS_KEYS = Object.freeze([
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
const GATE_KEYS = Object.freeze([
  'name', 'command', 'exit_code', 'duration_ms', 'status', 'evidence_path',
]);
const TAG_KEYS = Object.freeze([
  'kind', 'version', 'repository', 'repository_visibility', 'tag', 'commit',
  'artifact_sha256', 'linked_paths', 'passed',
]);
const REGISTRY_KEYS = Object.freeze([
  'kind', 'version', 'package', 'release', 'repository',
  'prepublish_repository_visibility', 'tag', 'commit', 'artifact_sha256',
  'fresh_home', 'fresh_npm_cache', 'npm_page', 'rendered_readme',
  'repository_metadata', 'journey', 'passed',
]);
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const physicalProjectRoot = realpathSync.native(projectRoot);

export const LIFECYCLE_GATE_SPECS = Object.freeze([
  Object.freeze({
    name: 'setup_lifecycle',
    args: Object.freeze([
      '--test',
      'tests/setup-plan.test.mjs',
      'tests/setup-transaction.test.mjs',
      'tests/setup-e2e.test.mjs',
    ]),
    evidence_path: 'tests/setup-e2e.test.mjs',
  }),
  Object.freeze({
    name: 'proposal_activation',
    args: Object.freeze(['--test', 'tests/activation.test.mjs']),
    evidence_path: 'tests/activation.test.mjs',
  }),
  Object.freeze({
    name: 'interruption_resume',
    args: Object.freeze([
      '--test',
      'tests/compact-context.test.mjs',
      'tests/setup-cli.test.mjs',
    ]),
    evidence_path: 'tests/setup-cli.test.mjs',
  }),
  Object.freeze({
    name: 'adapter_transfer',
    args: Object.freeze([
      '--test',
      'tests/adapter-identity.test.mjs',
      'tests/controller-transfer.test.mjs',
    ]),
    evidence_path: 'tests/controller-transfer.test.mjs',
  }),
  Object.freeze({
    name: 'doctor_uninstall',
    args: Object.freeze(['--test', 'tests/release.test.mjs']),
    evidence_path: 'tests/release.test.mjs',
  }),
]);

function fail(message) {
  throw new Error(message);
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  const actual = Object.keys(value);
  const missing = expected.filter((key) => !actual.includes(key));
  const extra = actual.filter((key) => !expected.includes(key));
  if (missing.length || extra.length) {
    fail(`${label} has missing or extra keys: missing=${missing.join(',')} extra=${extra.join(',')}`);
  }
}

function requireCanonical(value, expected, label) {
  if (!isDeepStrictEqual(value, expected)) {
    fail(`${label} must match the canonical package.json value`);
  }
}

function contained(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function validatePackageMetadata(value) {
  if (!value || value.name !== RELEASE_PACKAGE || value.version !== RELEASE_VERSION) {
    fail(`Package identity must be exactly ${RELEASE_PACKAGE}@${RELEASE_VERSION}`);
  }

  const hasAuthor = Object.hasOwn(value, 'author');
  requireCanonical(
    value.files,
    CANONICAL_PACKAGE_FILES,
    'Package files allowlist and deterministic order',
  );

  const dependencyField = DEPENDENCY_FIELDS.find((field) => Object.hasOwn(value, field));
  if (dependencyField) {
    fail(`Package must have zero dependencies; remove ${dependencyField}`);
  }
  const lifecycleHook = LIFECYCLE_HOOKS.find((hook) => Object.hasOwn(value.scripts || {}, hook));
  if (lifecycleHook) {
    fail(`Package must have zero lifecycle hooks; remove scripts.${lifecycleHook}`);
  }
  exactKeys(
    value,
    hasAuthor ? [...CANONICAL_PACKAGE_KEYS, 'author'] : CANONICAL_PACKAGE_KEYS,
    'Canonical package.json metadata',
  );

  requireCanonical(value.description, 'Continue coding work across sessions and hand it off safely across agents.', 'Package description');
  requireCanonical(value.license, 'Apache-2.0', 'Package license');
  requireCanonical(value.type, 'module', 'Package module type');
  requireCanonical(value.engines, { node: '>=20' }, 'Package runtime floor');
  requireCanonical(value.packageManager, `npm@${RELEASE_NPM_VERSION}`, 'Package toolchain');
  requireCanonical(value.bin, CANONICAL_PACKAGE_BIN, 'Package executable map');
  requireCanonical(value.exports, { '.': './lib/core.mjs' }, 'Package exports');
  requireCanonical(value.scripts, CANONICAL_PACKAGE_SCRIPTS, 'Package scripts');
  requireCanonical(value.repository, {
    type: 'git',
    url: 'git+https://github.com/pessiilee-eng/TaskMem.git',
  }, 'Package repository');
  requireCanonical(value.bugs, {
    url: 'https://github.com/pessiilee-eng/TaskMem/issues',
  }, 'Package bugs URL');
  requireCanonical(value.homepage, `${FINAL_REPOSITORY}#readme`, 'Package homepage');
  requireCanonical(value.keywords, [
    'coding-agents',
    'project-memory',
    'cross-session',
    'agent-handoff',
    'codex',
    'claude-code',
    'hermes',
    'qoder',
    'qoderwork',
  ], 'Package keywords');
  requireCanonical(value.publishConfig, { access: 'public' }, 'Package public metadata');

  if (hasAuthor) {
    const author = typeof value.author === 'string' ? value.author : value.author?.email;
    if (!author || isMachineLocalEmail(author)) {
      fail('Package author email must be valid and not machine-local');
    }
  }
  return value;
}

export function isMachineLocalEmail(value, currentHostname = hostname()) {
  const match = String(value || '').match(/<?([^<>\s]+@[^<>\s]+)>?/);
  if (!match) return Boolean(value);
  const domain = match[1].split('@')[1].toLowerCase();
  const machine = String(currentHostname || '').toLowerCase();
  return domain === 'localhost'
    || domain.endsWith('.localhost')
    || domain.endsWith('.local')
    || (machine && domain === machine);
}

function validateArtifactManifest(value) {
  if (!value || value.kind !== 'taskmem.release-artifact'
    || value.package !== RELEASE_PACKAGE || value.version !== RELEASE_VERSION
    || !/^[a-f0-9]{64}$/.test(value.sha256 || '')) {
    fail('Artifact manifest is not canonical TaskMem release evidence');
  }
  return value;
}

function tarText(header, start, length, label) {
  const field = header.subarray(start, start + length);
  const nul = field.indexOf(0);
  const end = nul === -1 ? field.length : nul;
  if (nul !== -1 && field.subarray(nul + 1).some((byte) => byte !== 0)) {
    fail(`Packed artifact has a non-canonical ${label}`);
  }
  let value;
  try {
    value = new TextDecoder('utf-8', { fatal: true }).decode(field.subarray(0, end));
  } catch {
    fail(`Packed artifact has invalid UTF-8 in ${label}`);
  }
  if ([...value].some((character) => {
    const code = character.codePointAt(0);
    return code < 0x20 || code === 0x7f;
  })) {
    fail(`Packed artifact has control characters in ${label}`);
  }
  return value;
}

function tarOctal(header, start, length, label) {
  const raw = header.subarray(start, start + length).toString('ascii')
    .replace(/\0.*$/, '')
    .trim();
  if (!/^[0-7]+$/.test(raw)) fail(`Packed artifact has an invalid ${label}`);
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`Packed artifact has an unsafe ${label}`);
  }
  return value;
}

function parseCanonicalTar(tarballBytes) {
  let archive;
  try {
    archive = gunzipSync(tarballBytes);
  } catch (error) {
    fail(`Packed artifact is not a valid gzip stream: ${error.message}`);
  }
  const entries = [];
  let offset = 0;
  let zeroBlocks = 0;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) {
      zeroBlocks += 1;
      if (zeroBlocks === 2) {
        if (archive.subarray(offset).some((byte) => byte !== 0)) {
          fail('Packed artifact has data after the end-of-archive marker');
        }
        return entries;
      }
      continue;
    }
    if (zeroBlocks) fail('Packed artifact has an entry after a zero header block');

    const storedChecksum = tarOctal(header, 148, 8, 'header checksum');
    let actualChecksum = 0;
    for (let index = 0; index < header.length; index += 1) {
      actualChecksum += index >= 148 && index < 156 ? 0x20 : header[index];
    }
    if (storedChecksum !== actualChecksum) fail('Packed artifact header checksum mismatch');

    const name = tarText(header, 0, 100, 'entry name');
    const prefix = tarText(header, 345, 155, 'entry prefix');
    const path = prefix ? `${prefix}/${name}` : name;
    const type = header[156];
    if (type !== 0 && type !== 0x30) {
      fail(`Packed artifact entry is not a regular file: ${path}`);
    }
    const size = tarOctal(header, 124, 12, 'entry size');
    const mode = tarOctal(header, 100, 8, 'entry mode') & 0o777;
    const dataEnd = offset + size;
    const paddedEnd = offset + Math.ceil(size / 512) * 512;
    if (dataEnd > archive.length || paddedEnd > archive.length) {
      fail(`Packed artifact entry is truncated: ${path}`);
    }
    entries.push({
      path,
      size,
      mode: `0${mode.toString(8).padStart(3, '0')}`,
      data: archive.subarray(offset, dataEnd),
    });
    offset = paddedEnd;
  }
  fail('Packed artifact is missing the canonical end-of-archive marker');
}

function packedSourcePath(path) {
  if (typeof path !== 'string' || !path.startsWith('package/')
    || path.includes('\\') || path.includes('\0')) {
    fail(`Packed artifact has an unsafe archive path: ${path}`);
  }
  const sourcePath = path.slice('package/'.length);
  const segments = sourcePath.split('/');
  if (!sourcePath || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    fail(`Packed artifact has an unsafe archive path: ${path}`);
  }
  return sourcePath;
}

function rawGit(checkoutRoot, args, label) {
  const result = spawnSync('git', args, {
    cwd: checkoutRoot,
    encoding: null,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = result.error?.message
      || result.stderr?.toString('utf8').trim()
      || `exit ${result.status}`;
    fail(`${label} failed: ${detail}`);
  }
  return result.stdout;
}

function commitReleaseFiles(checkoutRoot, commit) {
  const allowlist = ['package.json', ...CANONICAL_PACKAGE_FILES];
  const pathspecs = allowlist.map((path) => path.replace(/\/$/, ''));
  const tree = rawGit(
    checkoutRoot,
    ['ls-tree', '-r', '-z', commit, '--', ...pathspecs],
    'Commit-derived release allowlist lookup',
  );
  if (!tree.length || tree[tree.length - 1] !== 0) {
    fail(`Commit-derived release allowlist is empty or malformed at ${commit}`);
  }
  let decoded;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(
      tree.subarray(0, tree.length - 1),
    );
  } catch {
    fail(`Commit-derived release allowlist contains invalid UTF-8 at ${commit}`);
  }
  const expected = new Map();
  for (const record of decoded.split('\0')) {
    const match = record.match(/^([0-7]{6}) ([a-z]+) ([a-f0-9]{40})\t([\s\S]+)$/);
    if (!match) fail(`Commit-derived release allowlist has a malformed tree entry at ${commit}`);
    const [, gitMode, type, blob, sourcePath] = match;
    const allowed = sourcePath === 'package.json' || CANONICAL_PACKAGE_FILES.some((path) => (
      path.endsWith('/') ? sourcePath.startsWith(path) : sourcePath === path
    ));
    if (!allowed) {
      fail(`Commit-derived release allowlist escaped its canonical roots: ${sourcePath}`);
    }
    if (type !== 'blob') {
      fail(`Commit-derived release path is not a blob: ${sourcePath}`);
    }
    const packedMode = {
      100644: '0644',
      100755: '0755',
    }[gitMode];
    if (!packedMode) {
      fail(`Commit-derived release path has unsupported Git mode ${gitMode}: ${sourcePath}`);
    }
    const packedPath = `package/${sourcePath}`;
    packedSourcePath(packedPath);
    if (expected.has(packedPath)) {
      fail(`Commit-derived release allowlist has a duplicate path: ${sourcePath}`);
    }
    expected.set(packedPath, {
      sourcePath,
      blob,
      gitMode,
      packedMode,
    });
  }
  for (const path of allowlist) {
    const present = path.endsWith('/')
      ? [...expected.values()].some((entry) => entry.sourcePath.startsWith(path))
      : expected.has(`package/${path}`);
    if (!present) {
      fail(`Commit-derived release allowlist is missing canonical path: ${path}`);
    }
  }
  return expected;
}

function requireExactCommitPathSet(expected, actual, label) {
  const missing = [...expected.keys()].filter((path) => !actual.has(path));
  const extra = [...actual.keys()].filter((path) => !expected.has(path));
  if (missing.length || extra.length) {
    fail(`${label} must equal the complete commit-derived expected path set: missing=${missing.join(',')} extra=${extra.join(',')}`);
  }
}

export function verifyArtifactCommitSnapshot(
  artifact,
  commit,
  { checkoutRoot = projectRoot } = {},
) {
  validateArtifactManifest(artifact);
  if (!/^[a-f0-9]{40}$/.test(commit || '')) {
    fail('Artifact commit snapshot must be 40 lowercase hexadecimal digits');
  }
  checkoutRoot = resolve(checkoutRoot);
  const physicalCheckoutRoot = realpathSync.native(checkoutRoot);
  const expectedTarball = `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.tgz`;
  if (artifact.tarball !== expectedTarball) {
    fail(`Artifact manifest tarball must be exactly ${expectedTarball}`);
  }
  const tarball = resolve(checkoutRoot, artifact.tarball);
  const tarballEntry = lstatSync(tarball);
  if (tarballEntry.isSymbolicLink() || !tarballEntry.isFile() || tarballEntry.nlink !== 1
    || !contained(physicalCheckoutRoot, realpathSync.native(tarball))) {
    fail('Packed artifact must be one contained direct regular file with one link');
  }
  const tarballBytes = readFileSync(tarball);
  const tarballSha = createHash('sha256').update(tarballBytes).digest('hex');
  if (tarballSha !== artifact.sha256) {
    fail('Packed artifact bytes drifted from the artifact manifest SHA-256');
  }

  if (!Array.isArray(artifact.files) || !artifact.files.length) {
    fail('Artifact manifest must list every packed regular file');
  }
  const manifestFiles = new Map();
  for (const file of artifact.files) {
    exactKeys(file, ['path', 'size', 'mode'], 'Artifact manifest file');
    packedSourcePath(file.path);
    if (manifestFiles.has(file.path)) fail(`Artifact manifest has a duplicate path: ${file.path}`);
    if (!Number.isInteger(file.size) || file.size < 0 || !/^0[0-7]{3}$/.test(file.mode || '')) {
      fail(`Artifact manifest has invalid file metadata: ${file.path}`);
    }
    manifestFiles.set(file.path, file);
  }
  const manifestPaths = [...manifestFiles.keys()];
  if (!isDeepStrictEqual(
    manifestPaths,
    [...manifestPaths].sort((left, right) => left.localeCompare(right)),
  )) {
    fail('Artifact manifest file order is not deterministic');
  }

  const expectedFiles = commitReleaseFiles(checkoutRoot, commit);
  const packedEntries = parseCanonicalTar(tarballBytes);
  const packedFiles = new Map();
  for (const entry of packedEntries) {
    packedSourcePath(entry.path);
    if (packedFiles.has(entry.path)) {
      fail(`Packed artifact has a duplicate archive path: ${entry.path}`);
    }
    packedFiles.set(entry.path, entry);
  }

  requireExactCommitPathSet(expectedFiles, manifestFiles, 'Artifact manifest paths');
  requireExactCommitPathSet(expectedFiles, packedFiles, 'Packed artifact paths');
  for (const [path, expected] of expectedFiles) {
    const manifestFile = manifestFiles.get(path);
    const packedFile = packedFiles.get(path);
    const blob = rawGit(
      checkoutRoot,
      ['cat-file', 'blob', expected.blob],
      `Commit blob read for ${expected.sourcePath}`,
    );
    if (manifestFile.mode !== expected.packedMode || packedFile.mode !== expected.packedMode) {
      fail(`Git tree mode binding mismatch for ${path}: ${expected.gitMode} must map to ${expected.packedMode}`);
    }
    if (manifestFile.size !== blob.length || packedFile.size !== blob.length) {
      fail(`Packed artifact size does not match commit blob ${commit}:${expected.sourcePath}`);
    }
    if (!packedFile.data.equals(blob)) {
      fail(`Packed artifact bytes do not match commit blob ${commit}:${expected.sourcePath}`);
    }
  }
  return {
    commit,
    artifact_sha256: tarballSha,
    files_verified: expectedFiles.size,
  };
}

function validateGates(gates) {
  if (!Array.isArray(gates)) fail('Local gates must be an array');
  const byName = new Map();
  for (const gate of gates) {
    exactKeys(gate, GATE_KEYS, 'Local gate');
    if (!REQUIRED_LOCAL_GATES.includes(gate.name)) fail(`Unexpected local gate: ${gate.name}`);
    if (byName.has(gate.name)) fail(`Duplicate local gate: ${gate.name}`);
    if (typeof gate.command !== 'string' || !gate.command.trim()) {
      fail(`Local gate ${gate.name} is missing its exact command`);
    }
    if (!Number.isInteger(gate.exit_code)) fail(`Local gate ${gate.name} has an invalid exit code`);
    if (!Number.isInteger(gate.duration_ms) || gate.duration_ms < 0) {
      fail(`Local gate ${gate.name} has an invalid duration`);
    }
    if (gate.status === 'skipped') fail(`Skipped local gate is forbidden: ${gate.name}`);
    if (!['passed', 'failed'].includes(gate.status)) {
      fail(`Local gate ${gate.name} has an invalid status`);
    }
    if (typeof gate.evidence_path !== 'string' || !gate.evidence_path
      || isAbsolute(gate.evidence_path)
      || gate.evidence_path.split(/[\\/]/).includes('..')) {
      fail(`Local gate ${gate.name} has an invalid evidence path`);
    }
    byName.set(gate.name, Object.freeze({ ...gate }));
  }
  const missing = REQUIRED_LOCAL_GATES.filter((name) => !byName.has(name));
  if (missing.length) fail(`Missing local gate: ${missing.join(', ')}`);
  if (gates.length !== REQUIRED_LOCAL_GATES.length) fail('Local gate set is not exact');
  return REQUIRED_LOCAL_GATES.map((name) => byName.get(name));
}

function validateCiEvidence(value, artifact, commit) {
  let validated;
  try {
    validated = validateAggregatedCiEvidence(value);
  } catch (error) {
    fail(`CI evidence is invalid: ${error.message}`);
  }
  if (validated.commit !== commit) fail('CI evidence commit mismatch');
  if (validated.artifact_sha256 !== artifact.sha256) fail('CI evidence artifact SHA-256 mismatch');
  return validated;
}

function validateTagEvidence(value, artifact, commit) {
  exactKeys(value, TAG_KEYS, 'Tag evidence');
  if (value.kind !== 'taskmem.tag-evidence' || value.version !== 1
    || value.repository !== FINAL_REPOSITORY
    || value.repository_visibility !== 'private'
    || value.tag !== `v${RELEASE_VERSION}`
    || value.commit !== commit
    || value.artifact_sha256 !== artifact.sha256
    || value.linked_paths !== 'passed'
    || value.passed !== true) {
    fail('Tag evidence does not bind the private repository, exact tag, commit, artifact, and tagged README paths');
  }
  return value;
}

function validateRegistryEvidence(value, artifact, commit) {
  exactKeys(value, REGISTRY_KEYS, 'Registry evidence');
  if (value.kind !== 'taskmem.registry-evidence' || value.version !== 1
    || value.package !== RELEASE_PACKAGE || value.release !== RELEASE_VERSION
    || value.repository !== FINAL_REPOSITORY
    || value.prepublish_repository_visibility !== 'private'
    || value.tag !== `v${RELEASE_VERSION}` || value.commit !== commit
    || value.artifact_sha256 !== artifact.sha256
    || value.fresh_home !== true || value.fresh_npm_cache !== true
    || value.npm_page !== 'passed' || value.rendered_readme !== 'passed'
    || value.repository_metadata !== 'passed' || value.journey !== 'passed'
    || value.passed !== true) {
    fail('Registry evidence does not bind exact public package identity, page, metadata, and fresh journey');
  }
  return value;
}

export function evaluateReadiness(options = {}) {
  const gates = validateGates(options.gates);
  const packageMetadata = validatePackageMetadata(options.packageMetadata);
  const artifact = validateArtifactManifest(options.artifactManifest);
  const commit = options.commit;
  if (!/^[a-f0-9]{40}$/.test(commit || '')) {
    fail('Release commit must be 40 lowercase hexadecimal digits');
  }
  if ((Array.isArray(options.externalActions) && options.externalActions.length)
    || options.externalMutationsPerformed === true) {
    fail('Recorded external mutation makes the local rehearsal invalid');
  }

  const ci = options.ciEvidence === undefined
    ? undefined
    : validateCiEvidence(options.ciEvidence, artifact, commit);
  const tag = options.tagEvidence === undefined
    ? undefined
    : validateTagEvidence(options.tagEvidence, artifact, commit);
  const registry = options.registryEvidence === undefined
    ? undefined
    : validateRegistryEvidence(options.registryEvidence, artifact, commit);

  if (tag && !ci) fail('Tag evidence requires bound CI evidence');
  if (registry && (!ci || !tag)) fail('Registry evidence requires bound CI and tag evidence');

  const localPassed = gates.every((gate) => gate.status === 'passed' && gate.exit_code === 0);
  const ciStatus = ci ? 'passed' : 'pending';
  const tagStatus = tag ? 'passed' : 'pending';
  const registryStatus = registry ? 'passed' : 'pending';
  const privatePush = localPassed;
  const packagePublish = privatePush && ciStatus === 'passed' && tagStatus === 'passed';
  const publicVisibility = packagePublish && registryStatus === 'passed';

  const verdict = {
    kind: READINESS_KIND,
    version: READINESS_VERSION,
    package: packageMetadata.name,
    release: packageMetadata.version,
    artifact_sha256: artifact.sha256,
    commit,
    gates,
    local_gates_passed: localPassed,
    ci_evidence: ciStatus,
    tag_evidence: tagStatus,
    registry_evidence: registryStatus,
    ready_for_private_push_approval: privatePush,
    ready_for_package_publish_approval: packagePublish,
    ready_for_public_visibility_approval: publicVisibility,
    external_mutations_performed_by_rehearsal: false,
  };
  exactKeys(verdict, READINESS_KEYS, 'Readiness verdict');
  return verdict;
}

function elapsedMilliseconds(started) {
  return Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1_000_000));
}

function runProcess(command, args) {
  const started = process.hrtime.bigint();
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    result,
    duration_ms: elapsedMilliseconds(started),
    exact: [command, ...args].join(' '),
  };
}

function processFailure(execution) {
  return execution.result.error?.message
    || execution.result.stderr?.trim()
    || execution.result.stdout?.trim()
    || `exit ${execution.result.status}`;
}

function requirePassed(execution, label) {
  if (execution.result.status !== 0) fail(`${label} failed: ${processFailure(execution)}`);
  return execution;
}

function gate(name, execution, evidencePath) {
  const exitCode = Number.isInteger(execution.result.status) ? execution.result.status : 1;
  return {
    name,
    command: execution.exact,
    exit_code: exitCode,
    duration_ms: execution.duration_ms,
    status: exitCode === 0 ? 'passed' : 'failed',
    evidence_path: evidencePath,
  };
}

function runCleanCommitGate() {
  const started = process.hrtime.bigint();
  const status = spawnSync('git', ['status', '--short', '--untracked-files=all'], {
    cwd: projectRoot, encoding: 'utf8',
  });
  if (status.status !== 0) fail(`Clean worktree check failed: ${processFailure({ result: status })}`);
  if (status.stdout.trim()) fail('Clean worktree gate failed: tracked or non-ignored untracked changes exist');
  const commit = requirePassed(runProcess('git', ['rev-parse', 'HEAD']), 'Commit identity').result.stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(commit)) fail('Commit identity is not canonical');
  const email = requirePassed(runProcess('git', ['log', '-1', '--format=%ae']), 'Commit author email').result.stdout.trim();
  if (isMachineLocalEmail(email)) fail('Commit author email is machine-local');
  return {
    commit,
    started,
    gate: {
      name: 'clean_commit',
      command: 'initial: git status --short --untracked-files=all && git rev-parse HEAD && git log -1 --format=%ae',
      exit_code: 0,
      duration_ms: elapsedMilliseconds(started),
      status: 'passed',
      evidence_path: '.git/HEAD',
    },
  };
}

function revalidateCleanCommitGate(clean) {
  const started = process.hrtime.bigint();
  const headBefore = requirePassed(
    runProcess('git', ['rev-parse', 'HEAD']),
    'Final commit identity',
  ).result.stdout.trim();
  if (headBefore !== clean.commit) {
    fail(`Final HEAD drifted from the initial clean commit ${clean.commit}`);
  }
  const status = spawnSync('git', ['status', '--short', '--untracked-files=all'], {
    cwd: projectRoot,
    encoding: 'utf8',
  });
  if (status.status !== 0) {
    fail(`Final clean worktree check failed: ${processFailure({ result: status })}`);
  }
  if (status.stdout.trim()) {
    fail('Final clean worktree gate failed: tracked or non-ignored untracked changes exist');
  }
  const headAfter = requirePassed(
    runProcess('git', ['rev-parse', 'HEAD']),
    'Final commit identity after status',
  ).result.stdout.trim();
  if (headAfter !== clean.commit) {
    fail(`Final HEAD drifted during clean revalidation from ${clean.commit}`);
  }
  clean.gate.command = `${clean.gate.command}; final: git rev-parse HEAD == ${clean.commit} && git status --short --untracked-files=all && git rev-parse HEAD == ${clean.commit}`;
  clean.gate.duration_ms += elapsedMilliseconds(started);
}

function inspectOutputPath(output) {
  if (!contained(projectRoot, output) || output === projectRoot) {
    fail('Readiness output must stay inside the checkout');
  }
  const rel = relative(projectRoot, output);
  let current = projectRoot;
  const segments = rel.split(sep);
  for (let index = 0; index < segments.length; index += 1) {
    current = resolve(current, segments[index]);
    let entry;
    try {
      entry = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') break;
      fail(`Readiness output cannot be inspected: ${error.message}`);
    }
    if (entry.isSymbolicLink()) {
      fail(`Readiness output contains a symbolic link: ${relative(projectRoot, current)}`);
    }
    const leaf = index === segments.length - 1;
    if (!leaf && !entry.isDirectory()) {
      fail(`Readiness output has a non-directory ancestor: ${relative(projectRoot, current)}`);
    }
    if (leaf && (!entry.isFile() || entry.nlink !== 1)) {
      fail('Existing readiness output must be one direct regular file with one link');
    }
    let physical;
    try {
      physical = realpathSync.native(current);
    } catch (error) {
      fail(`Readiness output cannot be physically resolved: ${error.message}`);
    }
    if (!contained(physicalProjectRoot, physical)) {
      fail(`Readiness output escapes the physical checkout: ${relative(projectRoot, current)}`);
    }
  }
  return output;
}

export function readinessOutputPath(value = `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.readiness.json`) {
  if (typeof value !== 'string' || !value || value.includes('\0')) {
    fail('Readiness output path is invalid');
  }
  return inspectOutputPath(resolve(projectRoot, value));
}

function writeReadinessVerdict(output, verdict) {
  inspectOutputPath(output);
  mkdirSync(dirname(output), { recursive: true, mode: 0o755 });
  inspectOutputPath(output);
  let descriptor;
  try {
    descriptor = openSync(
      output,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW || 0),
      0o644,
    );
    const entry = fstatSync(descriptor);
    if (!entry.isFile() || entry.nlink !== 1) {
      fail('Readiness output descriptor must be one direct regular file with one link');
    }
    const physicalParent = realpathSync.native(dirname(output));
    if (!contained(physicalProjectRoot, physicalParent)) {
      fail('Readiness output parent escapes the physical checkout');
    }
    ftruncateSync(descriptor, 0);
    writeFileSync(descriptor, `${JSON.stringify(verdict, null, 2)}\n`);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function internalGate(name, command, started, evidencePath) {
  return {
    name,
    command,
    exit_code: 0,
    duration_ms: elapsedMilliseconds(started),
    status: 'passed',
    evidence_path: evidencePath,
  };
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(`${label} is not valid JSON: ${error.message}`);
  }
}

function safeEvidencePath(value, label) {
  if (!value) return undefined;
  const path = resolve(projectRoot, value);
  const rel = relative(projectRoot, path);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    fail(`${label} must be inside the checkout`);
  }
  if (!existsSync(path)) fail(`${label} does not exist`);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || realpathSync(path) !== path) {
    fail(`${label} must be a direct regular file`);
  }
  return path;
}

function optionalEvidence(path, label) {
  const safe = safeEvidencePath(path, label);
  return safe ? readJson(safe, label) : undefined;
}

function parse(argv) {
  const options = {};
  const allowed = new Set(['ci-evidence', 'tag-evidence', 'registry-evidence', 'output']);
  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index];
    if (!token?.startsWith('--') || !allowed.has(token.slice(2))) fail(`Unknown argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${token} requires a value`);
    const key = token.slice(2);
    if (options[key]) fail(`Duplicate ${token}`);
    options[key] = value;
  }
  return options;
}

export function runReleaseRehearsal(options = {}) {
  const gates = [];
  const clean = runCleanCommitGate();
  gates.push(clean.gate);

  const tests = requirePassed(runProcess('npm', ['test']), 'Full checkout tests');
  gates.push(gate('full_checkout_tests', tests, 'tests/'));

  const metadataStarted = process.hrtime.bigint();
  const packageMetadata = validatePackageMetadata(readJson(resolve(projectRoot, 'package.json'), 'package.json'));
  gates.push(internalGate(
    'package_metadata',
    'internal: validate canonical package.json identity, public metadata, toolchain, exact files allowlist, zero dependencies, and zero lifecycle hooks',
    metadataStarted,
    'package.json',
  ));

  const artifactStarted = process.hrtime.bigint();
  const build = requirePassed(
    runProcess(process.execPath, ['scripts/build-release-artifact.mjs']),
    'Artifact build',
  );
  const checksumPath = `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.sha256`;
  const checksum = requirePassed(
    runProcess(process.execPath, ['scripts/verify-checksum.mjs', checksumPath]),
    'Independent artifact checksum',
  );
  let checksumEvidence;
  try {
    checksumEvidence = JSON.parse(checksum.result.stdout);
  } catch {
    fail('Independent artifact checksum did not emit canonical JSON evidence');
  }
  exactKeys(
    checksumEvidence,
    ['kind', 'ok', 'algorithm', 'file', 'sha256'],
    'Checksum evidence',
  );
  const artifactManifestPath = resolve(projectRoot, `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.manifest.json`);
  const artifact = validateArtifactManifest(readJson(artifactManifestPath, 'artifact manifest'));
  if (checksumEvidence.kind !== 'taskmem.checksum-verification'
    || checksumEvidence.ok !== true
    || checksumEvidence.algorithm !== 'sha256'
    || checksumEvidence.file !== `${RELEASE_PACKAGE}-${RELEASE_VERSION}.tgz`
    || checksumEvidence.sha256 !== artifact.sha256) {
    fail('Independent checksum evidence does not bind the actual release tarball and manifest');
  }
  const snapshotCommand = `internal: verify ${artifact.tarball} SHA-256, complete commit-derived release path set, and Git mode/size/bytes with git ls-tree/cat-file at ${clean.commit}`;
  verifyArtifactCommitSnapshot(artifact, clean.commit);
  const artifactChecksumGate = gate(
    'artifact_checksum',
    {
      result: checksum.result,
      exact: `${build.exact} && ${checksum.exact} && ${snapshotCommand}`,
      duration_ms: elapsedMilliseconds(artifactStarted),
    },
    checksumPath,
  );
  gates.push(artifactChecksumGate);

  const packedStarted = process.hrtime.bigint();
  const policy = requirePassed(
    runProcess(process.execPath, [
      'scripts/check-runtime-policy.mjs',
      `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.tgz`,
    ]),
    'Packed runtime policy',
  );
  const journey = requirePassed(
    runProcess(process.execPath, [
      'scripts/verify-packed-artifact.mjs',
      `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.tgz`,
    ]),
    'Packed artifact journey',
  );
  const packedExecution = {
    result: journey.result,
    exact: `${policy.exact} && ${journey.exact}`,
    duration_ms: elapsedMilliseconds(packedStarted),
  };
  const packedEvidence = `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.manifest.json`;
  gates.push(gate('packed_artifact', packedExecution, packedEvidence));
  for (const spec of LIFECYCLE_GATE_SPECS) {
    const execution = requirePassed(
      runProcess(process.execPath, [...spec.args]),
      `Independent ${spec.name} gate`,
    );
    gates.push(gate(spec.name, execution, spec.evidence_path));
  }

  const demos = requirePassed(runProcess('npm', ['run', 'test:demos']), 'Deterministic demo drift');
  gates.push(gate('demo_drift', demos, 'docs/evidence/demo-resume.json'));

  const publicAssetsStarted = process.hrtime.bigint();
  const publicClaims = requirePassed(
    runProcess(process.execPath, ['scripts/check-public-claims.mjs']),
    'Public copy claims',
  );
  const launchAssets = requirePassed(
    runProcess(process.execPath, ['scripts/verify-launch-assets.mjs']),
    'Public launch assets',
  );
  gates.push(gate('public_copy_assets', {
    result: launchAssets.result,
    exact: `${publicClaims.exact} && ${launchAssets.exact}`,
    duration_ms: elapsedMilliseconds(publicAssetsStarted),
  }, 'docs/assets/social-preview.png'));

  const workflowPolicy = requirePassed(
    runProcess(process.execPath, ['--test', 'tests/release.test.mjs']),
    'Workflow policy',
  );
  gates.push(gate('workflow_policy', workflowPolicy, 'tests/release.test.mjs'));

  const hostStarted = process.hrtime.bigint();
  if (platform() !== 'darwin') fail('Current-host rehearsal gate requires macOS');
  if (process.versions.node !== RELEASE_NODE_VERSION) {
    fail(`Current-host rehearsal gate requires Node ${RELEASE_NODE_VERSION}`);
  }
  const npmInspection = requirePassed(runProcess('npm', ['--version']), 'Current-host npm inspection');
  if (npmInspection.result.stdout.trim() !== RELEASE_NPM_VERSION) {
    fail(`Current-host rehearsal gate requires npm ${RELEASE_NPM_VERSION}`);
  }
  gates.push(internalGate(
    'current_host',
    `internal: require macOS, Node ${RELEASE_NODE_VERSION}, and npm ${RELEASE_NPM_VERSION}`,
    hostStarted,
    `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.manifest.json`,
  ));

  const ciEvidence = optionalEvidence(options['ci-evidence'], 'CI evidence');
  const tagEvidence = optionalEvidence(options['tag-evidence'], 'tag evidence');
  const registryEvidence = optionalEvidence(options['registry-evidence'], 'registry evidence');
  const finalArtifactStarted = process.hrtime.bigint();
  const finalChecksum = requirePassed(
    runProcess(process.execPath, ['scripts/verify-checksum.mjs', checksumPath]),
    'Final independent artifact checksum',
  );
  let finalChecksumEvidence;
  try {
    finalChecksumEvidence = JSON.parse(finalChecksum.result.stdout);
  } catch {
    fail('Final independent artifact checksum did not emit canonical JSON evidence');
  }
  exactKeys(
    finalChecksumEvidence,
    ['kind', 'ok', 'algorithm', 'file', 'sha256'],
    'Final checksum evidence',
  );
  if (!isDeepStrictEqual(finalChecksumEvidence, checksumEvidence)) {
    fail('Final checksum evidence drifted from the initially verified artifact');
  }
  const finalArtifact = validateArtifactManifest(
    readJson(artifactManifestPath, 'final artifact manifest'),
  );
  if (!isDeepStrictEqual(finalArtifact, artifact)) {
    fail('Final artifact manifest drifted from its initially verified bytes');
  }
  verifyArtifactCommitSnapshot(finalArtifact, clean.commit);
  artifactChecksumGate.command = `${artifactChecksumGate.command}; pre-verdict repeat: ${finalChecksum.exact} && ${snapshotCommand}`;
  artifactChecksumGate.duration_ms += elapsedMilliseconds(finalArtifactStarted);
  revalidateCleanCommitGate(clean);

  return evaluateReadiness({
    packageMetadata,
    artifactManifest: artifact,
    commit: clean.commit,
    gates,
    ciEvidence,
    tagEvidence,
    registryEvidence,
    externalActions: [],
    externalMutationsPerformed: false,
  });
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const options = parse(process.argv.slice(2));
    const output = readinessOutputPath(
      options.output || `dist/${RELEASE_PACKAGE}-${RELEASE_VERSION}.readiness.json`,
    );
    const verdict = runReleaseRehearsal(options);
    writeReadinessVerdict(output, verdict);
    process.stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
