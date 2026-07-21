#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) { throw new Error(message); }

function regular(path, label) {
  if (!existsSync(path)) fail(`${label} does not exist: ${path}`);
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`${label} must be a regular file: ${path}`);
}

export function verifyChecksum(checksumPath) {
  checksumPath = resolve(checksumPath);
  regular(checksumPath, 'Checksum');
  const raw = readFileSync(checksumPath, 'utf8');
  const match = raw.match(/^([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*\.tgz)\n$/);
  if (!match) fail('Checksum must contain exactly one basename-bound SHA-256 entry');
  const [, expected, filename] = match;
  if (filename.includes('/') || filename.includes('\\') || basename(filename) !== filename) fail('Checksum target must be a basename');
  const checksumBase = basename(checksumPath, '.sha256');
  if (`${checksumBase}.tgz` !== filename) fail('Checksum filename does not match its tarball basename');
  const parent = dirname(checksumPath);
  const tarball = resolve(parent, filename);
  if (tarball !== join(parent, filename) || !tarball.startsWith(`${parent}${sep}`)) fail('Checksum target escapes its directory');
  regular(tarball, 'Tarball');
  const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (actual !== expected) fail('Tarball SHA-256 does not match checksum');
  return { kind: 'taskmem.checksum-verification', ok: true, algorithm: 'sha256', file: filename, sha256: actual };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) fail('Usage: verify-checksum.mjs <checksum.sha256>');
    process.stdout.write(`${JSON.stringify(verifyChecksum(process.argv[2]))}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
