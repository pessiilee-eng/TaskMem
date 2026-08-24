#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_NODE = '24.15.0';
const REQUIRED_NPM = '11.12.1';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dependencyFields = ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies'];
const lifecycleHooks = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepublishOnly', 'prepare', 'prepack', 'postpack'];

function fail(message) { throw new Error(message); }

function entryOrAbsent(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function fileSnapshot(path, label) {
  const entry = entryOrAbsent(path);
  if (!entry) return { exists: false };
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`${label} must be a regular file: ${path}`);
  return {
    exists: true,
    dev: entry.dev,
    ino: entry.ino,
    mode: entry.mode,
    nlink: entry.nlink,
    size: entry.size,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
  };
}

function sameSnapshot(path, expected) {
  const current = entryOrAbsent(path);
  if (!expected.exists) return current === null;
  if (!current || current.isSymbolicLink() || !current.isFile()
    || current.dev !== expected.dev || current.ino !== expected.ino
    || current.mode !== expected.mode || current.nlink !== expected.nlink
    || current.size !== expected.size) return false;
  return createHash('sha256').update(readFileSync(path)).digest('hex') === expected.sha256;
}

function validateDirectoryOrAbsent(path, label) {
  const entry = entryOrAbsent(path);
  if (entry && (entry.isSymbolicLink() || !entry.isDirectory())) fail(`${label} must be a real directory: ${path}`);
  return entry !== null;
}

function validateAppendTarget(path) {
  const snapshot = fileSnapshot(path, 'GitHub output');
  if (!snapshot.exists) fail(`GitHub output must be an existing regular file: ${path}`);
  const parent = dirname(path);
  const parentEntry = entryOrAbsent(parent);
  if (!parentEntry || parentEntry.isSymbolicLink() || !parentEntry.isDirectory()) {
    fail(`GitHub output parent must be a real directory: ${parent}`);
  }
  return snapshot;
}

function rollbackPublished(operations) {
  const errors = [];
  for (const operation of [...operations].reverse()) {
    try {
      if (operation.published) {
        const current = entryOrAbsent(operation.target);
        if (!current || current.isSymbolicLink() || !current.isFile()
          || current.dev !== operation.published.dev || current.ino !== operation.published.ino) {
          throw new Error(`Published target identity changed: ${operation.target}`);
        }
        rmSync(operation.target);
      }
      if (operation.backedUp) {
        if (entryOrAbsent(operation.target)) throw new Error(`Cannot restore occupied target: ${operation.target}`);
        renameSync(operation.backup, operation.target);
      }
    } catch (error) { errors.push(error.message); }
  }
  return errors;
}

function publishStagedOutputs(outputs, failpoint, afterPublish) {
  const operations = [];
  try {
    for (const output of outputs) {
      const operation = {
        ...output,
        backup: join(dirname(output.staged), `.prior-${output.label}`),
        backedUp: false,
        published: null,
      };
      operations.push(operation);
      if (output.snapshot.exists) {
        renameSync(output.target, operation.backup);
        operation.backedUp = true;
      }
      renameSync(output.staged, output.target);
      const published = lstatSync(output.target);
      operation.published = { dev: published.dev, ino: published.ino };
      if (failpoint === `after-publish-${output.label}`) fail(`Injected release failure: ${failpoint}`);
    }
    afterPublish();
  } catch (error) {
    const rollbackErrors = rollbackPublished(operations);
    if (rollbackErrors.length) {
      const failed = new Error(`${error.message}; release rollback failed: ${rollbackErrors.join('; ')}`);
      failed.preserveStaging = true;
      throw failed;
    }
    throw error;
  }
}

function toolchain() {
  if (process.versions.node !== REQUIRED_NODE) {
    fail(`Release artifacts require Node ${REQUIRED_NODE}; received ${process.versions.node}`);
  }
  const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
  if (npm.status !== 0) fail(npm.stderr || 'Unable to inspect npm version');
  if (npm.stdout.trim() !== REQUIRED_NPM) fail(`Release artifacts require npm ${REQUIRED_NPM}; received ${npm.stdout.trim()}`);
}

function packageMetadata(projectRoot) {
  const metadata = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
  if (metadata.name !== 'taskmem' || !/^\d+\.\d+\.\d+$/.test(metadata.version || '')) {
    fail('Release package identity must be taskmem at a canonical semantic version');
  }
  if (metadata.engines?.node !== '>=20' || metadata.packageManager !== `npm@${REQUIRED_NPM}`) fail('Release runtime or builder toolchain metadata drifted');
  for (const field of dependencyFields) {
    const value = metadata[field];
    if (value !== undefined && (Array.isArray(value) ? value.length : Object.keys(value || {}).length)) {
      fail(`Release package must not declare ${field}`);
    }
  }
  for (const hook of lifecycleHooks) if (metadata.scripts?.[hook] !== undefined) fail(`Release package must not declare ${hook}`);
  return metadata;
}

function outputPath(projectRoot, path) {
  const rel = relative(projectRoot, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split('\\').join('/') : path;
}

export function buildReleaseArtifact({ projectRoot = root, destination = join(projectRoot, 'dist'), githubOutput = false } = {}) {
  toolchain();
  projectRoot = resolve(projectRoot);
  destination = resolve(destination);
  const metadata = packageMetadata(projectRoot);
  const stem = `${metadata.name}-${metadata.version}`;
  const tarball = join(destination, `${stem}.tgz`);
  const checksum = join(destination, `${stem}.sha256`);
  const manifest = join(destination, `${stem}.manifest.json`);
  const finalTargets = [
    { target: tarball, label: 'tarball' },
    { target: checksum, label: 'checksum' },
    { target: manifest, label: 'manifest' },
  ];
  let githubOutputPath = null;
  if (githubOutput !== false && githubOutput !== null) {
    const rawGithubOutput = githubOutput === true ? process.env.GITHUB_OUTPUT : githubOutput;
    if (typeof rawGithubOutput !== 'string' || !rawGithubOutput) fail('--github-output requires a path or GITHUB_OUTPUT');
    githubOutputPath = resolve(rawGithubOutput);
  }
  if (githubOutputPath && finalTargets.some(item => item.target === githubOutputPath)) {
    fail('GitHub output must not overlap a release artifact');
  }
  const destinationExists = validateDirectoryOrAbsent(destination, 'Artifact destination');
  const snapshots = finalTargets.map(item => ({ ...item, snapshot: fileSnapshot(item.target, item.label) }));
  const githubOutputSnapshot = githubOutputPath ? validateAppendTarget(githubOutputPath) : null;
  if (githubOutputSnapshot) {
    const aliased = snapshots.find(item => item.snapshot.exists
      && item.snapshot.dev === githubOutputSnapshot.dev && item.snapshot.ino === githubOutputSnapshot.ino);
    if (aliased) fail(`GitHub output must not alias the existing ${aliased.label}`);
    if (githubOutputSnapshot.nlink !== 1) fail('GitHub output must be a single-link regular file');
  }

  if (!destinationExists) mkdirSync(destination, { recursive: true, mode: 0o755 });
  const staging = mkdtempSync(join(destination, '.taskmem-release-staging-'));
  const stagedTarball = join(staging, basename(tarball));
  const stagedChecksum = join(staging, basename(checksum));
  const stagedManifest = join(staging, basename(manifest));
  let preserveStaging = false;
  try {
    const npmCache = mkdtempSync(join(tmpdir(), 'taskmem-npm-pack-cache-'));
    let packed;
    try {
      packed = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', staging], {
        cwd: projectRoot,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: npmCache, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false' },
      });
    } finally {
      rmSync(npmCache, { recursive: true, force: true });
    }
    if (packed.status !== 0) fail(packed.stderr || packed.stdout || 'npm pack failed');
    let report;
    try { report = JSON.parse(packed.stdout); }
    catch { fail(`npm pack did not return JSON: ${packed.stdout}`); }
    if (!Array.isArray(report) || report.length !== 1 || report[0].filename !== basename(tarball)) fail('npm pack returned an unexpected artifact');
    const stagedTarballEntry = entryOrAbsent(stagedTarball);
    if (!stagedTarballEntry || stagedTarballEntry.isSymbolicLink() || !stagedTarballEntry.isFile()) {
      fail(`npm pack did not create a regular artifact: ${stagedTarball}`);
    }
    const bytes = readFileSync(stagedTarball);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const files = [...(report[0].files || [])].map(entry => ({
      path: `package/${String(entry.path).replace(/^package\//, '')}`,
      size: entry.size,
      mode: `0${Number(entry.mode).toString(8).padStart(3, '0')}`,
    })).sort((left, right) => left.path.localeCompare(right.path));
    const result = {
      kind: 'taskmem.release-artifact',
      package: metadata.name,
      version: metadata.version,
      tarball: outputPath(projectRoot, tarball),
      sha256,
      files,
      runtime_dependencies: 0,
      lifecycle_mutations: 0,
    };
    writeFileSync(stagedChecksum, `${sha256}  ${basename(tarball)}\n`, { mode: 0o644 });
    writeFileSync(stagedManifest, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o644 });

    for (const item of snapshots) {
      if (!sameSnapshot(item.target, item.snapshot)) fail(`Release target changed after preflight: ${item.target}`);
    }
    if (githubOutputPath && !sameSnapshot(githubOutputPath, githubOutputSnapshot)) fail('GitHub output changed after preflight');
    const staged = [stagedTarball, stagedChecksum, stagedManifest];
    publishStagedOutputs(snapshots.map((item, index) => ({ ...item, staged: staged[index] })), process.env.TASKMEM_RELEASE_FAILPOINT, () => {
      if (githubOutputPath) {
        appendFileSync(githubOutputPath, `stem=${stem}\ntarball=${outputPath(projectRoot, tarball)}\nchecksum=${outputPath(projectRoot, checksum)}\nmanifest=${outputPath(projectRoot, manifest)}\n`);
      }
    });
    return result;
  } catch (error) {
    preserveStaging = error?.preserveStaging === true;
    throw error;
  } finally {
    if (!preserveStaging) rmSync(staging, { recursive: true, force: true });
  }
}

function parse(argv) {
  let destination;
  let githubOutput = false;
  let destinationSeen = false;
  let githubOutputSeen = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--destination') {
      if (destinationSeen) fail('Duplicate --destination');
      destinationSeen = true;
      const operand = argv[index + 1];
      if (!operand || operand.startsWith('--')) fail('--destination requires a path');
      destination = operand;
      index += 1;
    } else if (argv[index] === '--github-output') {
      if (githubOutputSeen) fail('Duplicate --github-output');
      githubOutputSeen = true;
      const operand = argv[index + 1];
      if (operand && !operand.startsWith('--')) {
        githubOutput = operand;
        index += 1;
      } else {
        githubOutput = process.env.GITHUB_OUTPUT || '';
        if (!githubOutput) fail('--github-output requires a path or GITHUB_OUTPUT');
      }
    }
    else fail(`Unknown argument: ${argv[index]}`);
  }
  if (destination === undefined) destination = join(root, 'dist');
  return { destination, githubOutput };
}

if (process.argv[1] && realpathSync.native(resolve(process.argv[1])) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(`${JSON.stringify(buildReleaseArtifact(parse(process.argv.slice(2))))}\n`); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
