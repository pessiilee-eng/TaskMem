#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) { throw new Error(message); }

export function classifyStrace(text) {
  const violations = String(text).split(/\r?\n/).filter(line => /\bAF_INET6?\b/.test(line));
  return { ok: violations.length === 0, violations };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', env: options.env || process.env, cwd: options.cwd });
  if (result.status !== 0) fail(`${command} failed: ${result.error?.message || result.stderr || result.stdout}`);
  return result;
}

export function verifyRuntimeNetwork(tarballPath, { platform = process.platform } = {}) {
  if (platform !== 'linux') {
    return {
      kind: 'taskmem.runtime-network-verification', ok: true, skipped: true,
      platform, reason: 'linux-only', evidence: 'deferred-to-task-10-ci',
    };
  }
  const tarball = resolve(tarballPath);
  if (!existsSync(tarball)) fail(`Tarball does not exist: ${tarball}`);
  const artifact = lstatSync(tarball);
  if (artifact.isSymbolicLink() || !artifact.isFile()) fail(`Tarball must be a regular file: ${tarball}`);
  run('strace', ['-V']);
  const isolated = mkdtempSync(join(tmpdir(), 'taskmem-runtime-network-'));
  try {
    const prefix = join(isolated, 'install');
    const cache = join(isolated, 'npm-cache');
    mkdirSync(cache, { recursive: true });
    const env = {
      ...process.env,
      HOME: join(isolated, 'home'),
      npm_config_cache: cache,
      npm_config_registry: 'http://127.0.0.1:9',
    };
    mkdirSync(env.HOME, { recursive: true });
    run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefix, tarball], { env });
    const installed = join(prefix, 'node_modules', 'taskmem');
    const cli = join(installed, 'bin', 'taskmem.mjs');
    const project = join(isolated, 'project');
    mkdirSync(project);
    run(process.execPath, [
      join(installed, 'bin', 'taskmem-init.mjs'), '--root', project,
      '--project-name', 'Runtime Network Verification', '--goal', 'Trace read-only TaskMem operations',
      '--agent-mode', 'single', '--controller', 'codex', '--stage', 'verification',
      '--next-step', 'Inspect network syscalls', '--json',
    ], { env });
    const traces = [];
    const commands = [
      ['version', cli, ['--version', '--json']],
      ['help', cli, ['help', '--json']],
      ['validate', join(installed, 'bin', 'taskmem-validate.mjs'), ['--root', project, '--json']],
      ['resume', join(installed, 'bin', 'taskmem-resume.mjs'), ['--root', project, '--json']],
      ['codex-adapter-resume', join(installed, 'adapters', 'codex.mjs'), ['resume', '--root', project, '--json']],
    ];
    for (const [name, script, args] of commands) {
      const log = join(isolated, `${name}.strace`);
      run('strace', ['-f', '-e', 'trace=network', '-o', log, process.execPath, script, ...args], { env });
      traces.push({ command: name, ...classifyStrace(readFileSync(log, 'utf8')) });
    }
    const violations = traces.flatMap(trace => trace.violations.map(line => ({ command: trace.command, line })));
    return {
      kind: 'taskmem.runtime-network-verification', ok: violations.length === 0, skipped: false,
      platform, traced_commands: traces.map(trace => trace.command), violations,
      acquisition_outside_trace: true,
    };
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) fail('Usage: verify-runtime-network.mjs <artifact.tgz>');
    const result = verifyRuntimeNetwork(process.argv[2]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
