import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function runAdapter(adapter, argv = process.argv.slice(2)) {
  const [operation = 'resume', ...rest] = argv;
  if (!['init', 'validate', 'resume', 'log'].includes(operation)) {
    process.stderr.write(`[taskmem:${adapter}] unsupported operation: ${operation}\n`);
    process.exitCode = 1;
    return;
  }
  const home = dirname(dirname(fileURLToPath(import.meta.url)));
  const child = spawnSync(process.execPath, [join(home, 'bin', `taskmem-${operation}.mjs`), ...rest, '--adapter', adapter], {
    encoding: 'utf8',
    env: process.env,
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  process.exitCode = child.status ?? 1;
}
