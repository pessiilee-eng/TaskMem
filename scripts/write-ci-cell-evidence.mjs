#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CELL_KEYS = ['kind', 'version', 'commit', 'artifact_sha256', 'os', 'node', 'expectation', 'commands', 'syscall', 'passed'];
const INPUT_KEYS = ['commit', 'artifact_sha256', 'os', 'node', 'expectation', 'commands', 'syscall'];
const COMMAND_KEYS = ['name', 'command', 'status', 'passed'];
const RUNTIME_NETWORK_KEYS = [
  'kind', 'ok', 'skipped', 'platform', 'traced_commands', 'violations', 'acquisition_outside_trace',
];
const RUNTIME_NETWORK_COMMANDS = ['version', 'help', 'validate', 'resume', 'codex-adapter-resume'];

function fail(message) { throw new Error(message); }

function exactKeys(value, allowed, label, required = allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`);
  const keys = Object.keys(value);
  const extra = keys.filter(key => !allowed.includes(key));
  const missing = required.filter(key => !keys.includes(key));
  if (extra.length) fail(`${label} has unknown or extra keys: ${extra.join(', ')}`);
  if (missing.length) fail(`${label} is missing keys: ${missing.join(', ')}`);
}

function normalizeOs(value) {
  const normalized = String(value).toLowerCase();
  if (normalized === 'darwin') return 'macos';
  if (normalized === 'win32') return 'windows';
  return normalized;
}

function expectedCommandNames(os, expectation) {
  return expectation === 'supported'
    ? ['checksum', 'packed_journey', 'demos']
    : ['checksum', 'install', 'setup_refusal'];
}

function validateResult(result, expectedName) {
  exactKeys(result, COMMAND_KEYS, `Command result ${expectedName}`);
  if (result.name !== expectedName) fail(`Command gates must be exactly ordered: expected ${expectedName}, received ${result.name}`);
  if (typeof result.command !== 'string' || !result.command.trim()) fail(`Command ${expectedName} must record its exact command`);
  if (!Number.isInteger(result.status)) fail(`Command ${expectedName} status must be an integer`);
  if (result.passed !== true) fail(`Command ${expectedName} must have passed`);
  if (expectedName === 'setup_refusal') {
    if (result.status === 0) fail('setup_refusal must record the expected nonzero refusal status');
  } else if (result.status !== 0) fail(`Command ${expectedName} must exit with status 0`);
  return { ...result };
}

export function createCiCellEvidence(input) {
  exactKeys(input, INPUT_KEYS, 'Cell input', ['commit', 'artifact_sha256', 'os', 'node', 'expectation', 'commands']);
  if (!/^[a-f0-9]{40}$/.test(input.commit)) fail('Cell commit must be 40 lowercase hexadecimal digits');
  if (!/^[a-f0-9]{64}$/.test(input.artifact_sha256)) fail('Cell artifact SHA-256 must be 64 lowercase hexadecimal digits');
  const os = normalizeOs(input.os);
  const node = String(input.node);
  const expectation = input.expectation;
  if (!['20', '22', '24'].includes(node)) fail(`Unsupported Node cell: ${node}`);
  if (expectation === 'supported') {
    if (!['linux', 'macos'].includes(os)) fail(`Supported cells require linux or macos, received ${os}`);
  } else if (expectation === 'unsupported') {
    if (os !== 'windows' || node !== '20') fail('The only unsupported cell is windows Node 20');
  } else fail(`Invalid cell expectation: ${expectation}`);
  if (!Array.isArray(input.commands)) fail('Cell command gates must be an array');
  const names = expectedCommandNames(os, expectation);
  if (input.commands.length !== names.length) fail(`Command gates must be exactly: ${names.join(', ')}`);
  const commands = input.commands.map((result, index) => validateResult(result, names[index]));
  const needsSyscall = os === 'linux' && node === '24';
  if (needsSyscall && !input.syscall) fail('Linux Node 24 requires syscall evidence');
  if (!needsSyscall && input.syscall !== undefined) fail('Syscall evidence is allowed only for Linux Node 24');
  const evidence = {
    kind: 'taskmem.ci-cell', version: 1, commit: input.commit,
    artifact_sha256: input.artifact_sha256, os, node, expectation, commands,
  };
  if (needsSyscall) evidence.syscall = validateResult(input.syscall, 'network_syscalls');
  evidence.passed = true;
  return evidence;
}

export function validateCiCellEvidence(value) {
  exactKeys(value, CELL_KEYS, 'CI cell', [
    'kind', 'version', 'commit', 'artifact_sha256', 'os', 'node', 'expectation', 'commands', 'passed',
  ]);
  if (value.kind !== 'taskmem.ci-cell' || value.version !== 1 || value.passed !== true) fail('CI cell contract is not passed taskmem.ci-cell version 1 evidence');
  const rebuilt = createCiCellEvidence({
    commit: value.commit,
    artifact_sha256: value.artifact_sha256,
    os: value.os,
    node: value.node,
    expectation: value.expectation,
    commands: value.commands,
    ...(value.syscall === undefined ? {} : { syscall: value.syscall }),
  });
  return rebuilt;
}

function commandResult(name, command, result, pass = result.status === 0) {
  return { name, command, status: result.status ?? 1, passed: pass };
}

export function localTarballSpec(path) {
  return pathToFileURL(resolve(path)).href;
}

export function npmCliPath(env = process.env) {
  if (typeof env.npm_execpath !== 'string' || !env.npm_execpath.trim()) {
    fail('npm_execpath is required for the Windows local tarball install');
  }
  return resolve(env.npm_execpath);
}

export function createSyscallEvidence(report, { command } = {}) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    fail('Linux Node 24 syscall result is required; strace may be missing');
  }
  exactKeys(report, RUNTIME_NETWORK_KEYS, 'Linux Node 24 syscall result');
  const tracedCommandsPass = Array.isArray(report.traced_commands)
    && report.traced_commands.length === RUNTIME_NETWORK_COMMANDS.length
    && report.traced_commands.every((name, index) => name === RUNTIME_NETWORK_COMMANDS[index]);
  if (report.kind !== 'taskmem.runtime-network-verification'
      || report.ok !== true
      || report.skipped !== false
      || report.platform !== 'linux'
      || !tracedCommandsPass
      || !Array.isArray(report.violations)
      || report.violations.length !== 0
      || report.acquisition_outside_trace !== true) {
    fail(`Linux Node 24 syscall result did not pass; traced commands must be exactly: ${RUNTIME_NETWORK_COMMANDS.join(', ')}`);
  }
  if (typeof command !== 'string' || !command.trim()) fail('Linux Node 24 syscall command is required');
  return { name: 'network_syscalls', command, status: 0, passed: true };
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function regular(path, label) {
  if (!existsSync(path)) fail(`${label} does not exist: ${path}`);
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isFile()) fail(`${label} must be a regular file: ${path}`);
}

function artifactSha(tarball, manifestPath) {
  regular(tarball, 'Tarball');
  regular(manifestPath, 'Artifact manifest');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (manifest.kind !== 'taskmem.release-artifact' || manifest.sha256 !== actual) fail('Artifact manifest does not bind the downloaded tarball SHA-256');
  return actual;
}

function runSupported(options) {
  const commands = [
    ['checksum', process.execPath, ['scripts/verify-checksum.mjs', options.checksum]],
    ['packed_journey', process.execPath, ['scripts/verify-packed-artifact.mjs', options.tarball]],
    ['demos', process.execPath, ['scripts/generate-demos.mjs', '--tarball', options.tarball, '--check']],
  ].map(([name, executable, args]) => {
    const result = run(executable, args);
    return commandResult(name, [executable, ...args].join(' '), result);
  });
  let syscall;
  if (options.syscallResult) {
    regular(options.syscallResult, 'Syscall result');
    const report = JSON.parse(readFileSync(options.syscallResult, 'utf8'));
    syscall = createSyscallEvidence(report, {
      command: `${process.execPath} scripts/verify-runtime-network.mjs ${options.tarball}`,
    });
  }
  return { commands, ...(syscall ? { syscall } : {}) };
}

function runWindows(options) {
  const isolated = mkdtempSync(join(tmpdir(), 'taskmem-windows-refusal-'));
  try {
    const home = join(isolated, 'home');
    const prefix = join(isolated, 'install');
    const cache = join(isolated, 'cache');
    mkdirSync(home, { recursive: true });
    mkdirSync(cache, { recursive: true });
    const before = readdirSync(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home, TASKMEM_HOME: join(home, '.taskmem'), npm_config_cache: cache };
    const checksumArgs = ['scripts/verify-checksum.mjs', options.checksum];
    const checksum = run(process.execPath, checksumArgs, { env });
    const installArgs = [
      'install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefix,
      localTarballSpec(options.tarball),
    ];
    const npmCli = npmCliPath(env);
    regular(npmCli, 'npm CLI');
    const install = run(process.execPath, [npmCli, ...installArgs], { env });
    if (install.status !== 0) {
      fail(`Windows local tarball install failed: ${install.error?.message || install.stderr || install.stdout || `status ${install.status}`}`);
    }
    const cli = join(prefix, 'node_modules', 'taskmem', 'bin', 'taskmem.mjs');
    const setupArgs = [cli, 'setup', '--agents', 'codex', '--project-parent', join(home, 'projects'), '--dry-run', '--json'];
    const refusal = run(process.execPath, setupArgs, { env });
    const unchanged = JSON.stringify(before) === JSON.stringify(readdirSync(home));
    const refused = refusal.status !== 0 && /Windows is not supported/i.test(refusal.stderr || refusal.stdout) && unchanged;
    return {
      commands: [
        commandResult('checksum', [process.execPath, ...checksumArgs].join(' '), checksum),
        commandResult('install', [process.execPath, npmCli, ...installArgs].join(' '), install),
        commandResult('setup_refusal', [process.execPath, ...setupArgs].join(' '), refusal, refused),
      ],
    };
  } finally { rmSync(isolated, { recursive: true, force: true }); }
}

function parse(argv) {
  const options = {};
  const allowed = new Set(['commit', 'manifest', 'tarball', 'checksum', 'os', 'node', 'expectation', 'output', 'syscall-result']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--') || !allowed.has(token.slice(2))) fail(`Unknown argument: ${token}`);
    const key = token.slice(2);
    if (options[key] !== undefined) fail(`Duplicate ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) fail(`${token} requires a value`);
    options[key] = value;
    index += 1;
  }
  for (const key of [...allowed].filter(key => key !== 'syscall-result')) if (!options[key]) fail(`--${key} is required`);
  options.syscallResult = options['syscall-result'];
  delete options['syscall-result'];
  return options;
}

async function main(argv) {
  const options = parse(argv);
  const artifact_sha256 = artifactSha(resolve(options.tarball), resolve(options.manifest));
  const results = options.expectation === 'unsupported' ? runWindows(options) : runSupported(options);
  const evidence = createCiCellEvidence({
    commit: options.commit, artifact_sha256, os: options.os, node: options.node,
    expectation: options.expectation, ...results,
  });
  writeFileSync(resolve(options.output), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
