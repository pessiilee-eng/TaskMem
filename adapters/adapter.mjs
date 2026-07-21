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
  const protectedKeys = new Set(['adapter', ...(operation === 'transfer-controller' ? ['from'] : ['agent'])]);
  const sanitized = [];
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token.startsWith('--') && protectedKeys.has(token.slice(2))) {
      if (rest[index + 1] !== undefined && !rest[index + 1].startsWith('--')) index += 1;
      continue;
    }
    sanitized.push(token);
  }
  const writerIdentity = operation === 'transfer-controller'
    ? ['--from', adapter]
    : ['log', 'handoff'].includes(operation) ? ['--agent', adapter] : [];
  const child = spawnSync(process.execPath, [join(home, 'bin', 'taskmem.mjs'), operation, ...sanitized, '--adapter', adapter, ...writerIdentity], {
    encoding: 'utf8',
    env: process.env,
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  process.exitCode = child.status ?? 1;
}
