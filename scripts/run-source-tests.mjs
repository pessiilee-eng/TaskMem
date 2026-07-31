#!/usr/bin/env node
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

export const SOURCE_TEST_EXCLUSIONS = Object.freeze([
  'demo-generation.test.mjs',
  'packed-artifact.test.mjs',
  'readiness.test.mjs',
]);

function testFiles(directory) {
  return readdirSync(directory)
    .filter(name => name.endsWith('.test.mjs'))
    .sort()
    .map(name => join(directory, name));
}

export function sourceTestFiles() {
  const tests = join(root, 'tests');
  const exclusions = new Set(SOURCE_TEST_EXCLUSIONS);
  const topLevel = testFiles(tests);
  for (const name of SOURCE_TEST_EXCLUSIONS) {
    if (!topLevel.includes(join(tests, name))) {
      throw new Error(`source-test exclusion no longer exists: ${name}`);
    }
  }
  return [
    ...topLevel.filter(file => !exclusions.has(file.slice(tests.length + 1))),
    ...testFiles(join(tests, 'integrations')),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = spawnSync(process.execPath, ['--test', ...sourceTestFiles()], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
