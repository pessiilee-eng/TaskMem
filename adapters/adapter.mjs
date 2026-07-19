import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function runAdapter(adapter, argv = process.argv.slice(2)) {
  const [operation = 'resume', ...rest] = argv;
  if (!['init', 'validate', 'resume', 'log', 'handoff', 'transfer-controller'].includes(operation)) {
    process.stderr.write(`[taskmem:${adapter}] unsupported operation: ${operation}\n`);
    process.exitCode = 1;
    return;
  }
  const home = dirname(dirname(fileURLToPath(import.meta.url)));
  const writerIdentity = operation === 'transfer-controller'
    ? ['--from', adapter]
    : ['log', 'handoff'].includes(operation) ? ['--agent', adapter] : [];
  const child = spawnSync(process.execPath, [join(home, 'bin', 'taskmem.mjs'), operation, ...rest, '--adapter', adapter, ...writerIdentity], {
    encoding: 'utf8',
    env: process.env,
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  process.exitCode = child.status ?? 1;
}
