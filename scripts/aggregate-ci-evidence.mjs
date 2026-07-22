#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCiCellEvidence } from './write-ci-cell-evidence.mjs';

const EXPECTED = Object.freeze([
  ['linux', '20', 'supported'], ['linux', '22', 'supported'], ['linux', '24', 'supported'],
  ['macos', '20', 'supported'], ['macos', '22', 'supported'], ['macos', '24', 'supported'],
  ['windows', '20', 'unsupported'],
]);
const EVIDENCE_KEYS = Object.freeze([
  'kind', 'version', 'commit', 'artifact_sha256', 'supported_cells',
  'windows_refusal', 'linux_network_syscalls', 'cells', 'passed',
]);

function fail(message) { throw new Error(message); }
function identity(cell) { return `${cell.os}-${cell.node}-${cell.expectation}`; }
export function expectedCellIdentities() { return EXPECTED.map(([os, node, expectation]) => `${os}-${node}-${expectation}`); }

export function aggregateCiEvidence({ commit, artifactManifest, cells }) {
  if (!/^[a-f0-9]{40}$/.test(commit || '')) fail('Aggregate commit must be 40 lowercase hexadecimal digits');
  if (!artifactManifest || artifactManifest.kind !== 'taskmem.release-artifact'
    || artifactManifest.package !== 'taskmem' || typeof artifactManifest.version !== 'string'
    || !/^[a-f0-9]{64}$/.test(artifactManifest.sha256 || '')) {
    fail('Artifact manifest is not canonical TaskMem release evidence');
  }
  if (!Array.isArray(cells) || cells.length !== EXPECTED.length) fail('Aggregation requires exactly seven CI cells');
  const validated = cells.map(validateCiCellEvidence);
  const byIdentity = new Map();
  for (const cell of validated) {
    const key = identity(cell);
    if (byIdentity.has(key)) fail(`Duplicate CI cell: ${key}`);
    byIdentity.set(key, cell);
    if (cell.commit !== commit) fail(`CI cell commit mismatch: ${key}`);
    if (cell.artifact_sha256 !== artifactManifest.sha256) fail(`CI cell artifact SHA-256 mismatch: ${key}`);
    if (cell.passed !== true || cell.commands.some(command => command.passed !== true)) fail(`CI cell command did not pass: ${key}`);
  }
  const expected = expectedCellIdentities();
  const missing = expected.filter(key => !byIdentity.has(key));
  const extra = [...byIdentity.keys()].filter(key => !expected.includes(key));
  if (missing.length || extra.length) fail(`Missing or extra CI cells: missing=${missing.join(',')} extra=${extra.join(',')}`);
  const linux24 = byIdentity.get('linux-24-supported');
  if (!linux24.syscall || linux24.syscall.name !== 'network_syscalls' || linux24.syscall.passed !== true) fail('Linux Node 24 syscall evidence must pass');
  return {
    kind: 'taskmem.ci-evidence', version: 1, commit,
    artifact_sha256: artifactManifest.sha256, supported_cells: 6,
    windows_refusal: 'passed', linux_network_syscalls: 'passed',
    cells: expected.map(key => byIdentity.get(key)), passed: true,
  };
}

export function validateAggregatedCiEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('CI evidence must be an object');
  const keys = Object.keys(value);
  const missing = EVIDENCE_KEYS.filter(key => !keys.includes(key));
  const extra = keys.filter(key => !EVIDENCE_KEYS.includes(key));
  if (missing.length || extra.length) fail(`CI evidence has missing or extra keys: missing=${missing.join(',')} extra=${extra.join(',')}`);
  if (value.kind !== 'taskmem.ci-evidence' || value.version !== 1 || value.passed !== true
    || value.supported_cells !== 6 || value.windows_refusal !== 'passed'
    || value.linux_network_syscalls !== 'passed') fail('CI evidence aggregate gates did not pass');
  const canonical = aggregateCiEvidence({
    commit: value.commit,
    artifactManifest: {
      kind: 'taskmem.release-artifact', package: 'taskmem', version: 'bound-by-ci-evidence',
      sha256: value.artifact_sha256,
    },
    cells: value.cells,
  });
  const actualOrder = value.cells.map(identity);
  if (JSON.stringify(actualOrder) !== JSON.stringify(expectedCellIdentities())) fail('CI evidence cells are not in deterministic canonical order');
  return canonical;
}

function collectJsonFiles(directory) {
  if (!existsSync(directory) || !lstatSync(directory).isDirectory()) fail(`Cell directory does not exist: ${directory}`);
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectJsonFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(path);
  }
  return files.sort();
}

function parse(argv) {
  const options = {};
  const allowed = new Set(['commit', 'manifest', 'cells', 'output']);
  for (let index = 0; index < argv.length; index += 2) {
    const token = argv[index];
    if (!token?.startsWith('--') || !allowed.has(token.slice(2))) fail(`Unknown argument: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${token} requires a value`);
    const key = token.slice(2);
    if (options[key]) fail(`Duplicate ${token}`);
    options[key] = value;
  }
  for (const key of allowed) if (!options[key]) fail(`--${key} is required`);
  return options;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const options = parse(process.argv.slice(2));
    const artifactManifest = JSON.parse(readFileSync(resolve(options.manifest), 'utf8'));
    const cells = collectJsonFiles(resolve(options.cells)).map(path => JSON.parse(readFileSync(path, 'utf8')));
    const evidence = aggregateCiEvidence({ commit: options.commit, artifactManifest, cells });
    writeFileSync(resolve(options.output), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
