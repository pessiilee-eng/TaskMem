#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_NODE = '24.15.0';
const REQUIRED_NPM = '11.12.1';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dependencyFields = ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies'];
const lifecycleHooks = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepublishOnly', 'prepare', 'prepack', 'postpack'];

function fail(message) { throw new Error(message); }

function regularOrAbsent(path, label) {
  if (!existsSync(path)) return;
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`${label} must be a regular file: ${path}`);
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
  if (metadata.name !== 'taskmem' || metadata.version !== '0.1.0') fail('Release package identity must be taskmem@0.1.0');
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
  if (existsSync(destination)) {
    const entry = lstatSync(destination);
    if (entry.isSymbolicLink() || !entry.isDirectory()) fail(`Artifact destination must be a real directory: ${destination}`);
  } else mkdirSync(destination, { recursive: true, mode: 0o755 });

  const stem = `${metadata.name}-${metadata.version}`;
  const tarball = join(destination, `${stem}.tgz`);
  const checksum = join(destination, `${stem}.sha256`);
  const manifest = join(destination, `${stem}.manifest.json`);
  for (const [path, label] of [[tarball, 'tarball'], [checksum, 'checksum'], [manifest, 'manifest']]) {
    regularOrAbsent(path, label);
    rmSync(path, { force: true });
  }

  const npmCache = mkdtempSync(join(tmpdir(), 'taskmem-npm-pack-cache-'));
  let packed;
  try {
    packed = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', destination], {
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
  regularOrAbsent(tarball, 'tarball');
  if (!existsSync(tarball)) fail(`npm pack did not create ${tarball}`);
  const bytes = readFileSync(tarball);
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
  writeFileSync(checksum, `${sha256}  ${basename(tarball)}\n`, { mode: 0o644 });
  writeFileSync(manifest, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o644 });
  if (githubOutput) {
    const target = process.env.GITHUB_OUTPUT;
    if (!target) fail('--github-output requires GITHUB_OUTPUT');
    appendFileSync(target, `tarball=${outputPath(projectRoot, tarball)}\nchecksum=${outputPath(projectRoot, checksum)}\nmanifest=${outputPath(projectRoot, manifest)}\n`);
  }
  return result;
}

function parse(argv) {
  let destination;
  let githubOutput = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--destination') destination = argv[++index];
    else if (argv[index] === '--github-output') githubOutput = true;
    else fail(`Unknown argument: ${argv[index]}`);
  }
  if (destination === undefined) destination = join(root, 'dist');
  if (!destination) fail('--destination requires a path');
  return { destination, githubOutput };
}

if (process.argv[1] && realpathSync.native(resolve(process.argv[1])) === realpathSync.native(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(`${JSON.stringify(buildReleaseArtifact(parse(process.argv.slice(2))))}\n`); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
