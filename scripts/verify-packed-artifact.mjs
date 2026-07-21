#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dependencyFields = ['dependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies'];
const lifecycleHooks = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepublishOnly', 'prepare', 'prepack', 'postpack'];
const verifierRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fail(message) { throw new Error(message); }

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) fail(`${command} ${args.join(' ')} failed: ${result.error?.message || result.stderr || result.stdout}`);
  return result;
}

function jsonCommand(command, args, options = {}) {
  const result = run(command, args, options);
  try { return JSON.parse(result.stdout); }
  catch { fail(`${command} ${args.join(' ')} did not emit JSON: ${result.stdout}`); }
}

function archive(tarball, operation, entries = []) {
  return run('tar', [operation, tarball, ...(entries.length ? ['--', ...entries] : [])]).stdout;
}

function archiveEntries(tarball) {
  const names = archive(tarball, '-tzf').split('\n').filter(Boolean);
  const verbose = archive(tarball, '-tvzf').split('\n').filter(Boolean);
  if (names.length !== verbose.length) fail('Tarball entry listing is ambiguous');
  return names.map((name, index) => {
    const normalized = posix.normalize(name).replace(/\/$/, '');
    if (name.startsWith('/') || isAbsolute(name) || name.includes('\\') || name.split('/').includes('..')
      || normalized !== name.replace(/\/$/, '') || (!name.startsWith('package/') && name !== 'package')) {
      fail(`Unsafe tarball path: ${name}`);
    }
    const type = verbose[index][0];
    if (!['-', 'd'].includes(type)) fail(`Tarball contains a non-regular entry: ${name}`);
    return { name, type };
  });
}

function entryText(tarball, name) { return archive(tarball, '-xOzf', [name]); }

function inspectPrivacy(tarball, entries) {
  const violations = [];
  const patterns = [
    ['personal-home-path', /\/(?:Users|home)\/[A-Za-z0-9._-]+\//g],
    ['internal-workflow-marker', /(?:\.agent-harness\/|\.worktrees\/|docs\/superpowers\/|workflow-hub|M3-taskmem-core|new-home-renovation|TokenTracker)/g],
    ['private-key-material', /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}/g],
    ['credential-token-shape', /\b(?:npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
    ['bearer-or-token', /\bAuthorization\s*:\s*Bearer\s+\S+|\b(?:npm[_-]?token|node[_-]?auth[_-]?token|github[_-]?token|gh[_-]?token|auth[_-]?token|private[_-]?token|client[_-]?secret|api[_-]?key|access[_-]?token|secret[_-]?token)\s*[:=]\s*['"]?[^\s'"]+/gi],
    ['scoped-npm-install', /\bnpm\s+(?:i|install|add)\s+@[-a-z0-9_.]+\/[a-z0-9_.-]+/gi],
  ];
  for (const entry of entries.filter(item => item.type === '-')) {
    const text = entryText(tarball, entry.name);
    if (text.includes('\0')) violations.push({ path: entry.name, rule: 'nul-or-binary-content', match: '<NUL>' });
    for (const [rule, pattern] of patterns) {
      for (const match of text.matchAll(pattern)) violations.push({ path: entry.name, rule, match: match[0] });
    }
  }
  return { scanned_files: entries.filter(item => item.type === '-').length, violations };
}

function packageMetadata(tarball, entries) {
  const metadataEntry = entries.find(item => item.name === 'package/package.json' && item.type === '-');
  if (!metadataEntry) fail('Packed artifact is missing package/package.json');
  const metadata = JSON.parse(entryText(tarball, metadataEntry.name));
  if (metadata.name !== 'taskmem' || metadata.version !== '0.1.0') fail('Packed identity is not taskmem@0.1.0');
  if (metadata.engines?.node !== '>=20' || metadata.packageManager !== 'npm@11.12.1') fail('Packed runtime or builder metadata drifted');
  for (const field of dependencyFields) {
    const value = metadata[field];
    if (value !== undefined && (Array.isArray(value) ? value.length : Object.keys(value || {}).length)) fail(`Packed package declares ${field}`);
  }
  for (const hook of lifecycleHooks) if (metadata.scripts?.[hook] !== undefined) fail(`Packed package declares ${hook}`);
  return metadata;
}

function snapshot(paths) {
  return Object.fromEntries(paths.map(path => {
    if (!existsSync(path)) return [path, { exists: false }];
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink()) fail(`Audit target must be a regular file: ${path}`);
    const bytes = readFileSync(path);
    return [path, { exists: true, sha256: createHash('sha256').update(bytes).digest('hex'), mode: entry.mode & 0o777 }];
  }));
}

export function deriveApprovalAudit(observations) {
  const phases = [
    'before_setup', 'after_setup',
    'before_pending_doctor', 'after_pending_doctor',
    'before_native_helper', 'after_native_helper',
    'before_healthy_doctor', 'after_healthy_doctor',
    'before_uninstall', 'after_uninstall', 'final',
  ];
  if (!Array.isArray(observations) || observations.length !== phases.length
    || observations.some((item, index) => item?.phase !== phases[index] || !item.state || typeof item.state !== 'object')) {
    fail('Approval audit requires the complete ordered lifecycle observations');
  }
  const states = new Map(observations.map(item => [item.phase, item.state]));
  const equal = (left, right) => JSON.stringify(states.get(left)) === JSON.stringify(states.get(right));
  const boundaries = [
    ['setup', 'before_setup', 'after_setup'],
    ['setup_to_pending_boundary', 'after_setup', 'before_pending_doctor'],
    ['pending_doctor', 'before_pending_doctor', 'after_pending_doctor'],
    ['project_journey', 'after_pending_doctor', 'before_native_helper'],
    ['native_helper_to_healthy_boundary', 'after_native_helper', 'before_healthy_doctor'],
    ['healthy_doctor', 'before_healthy_doctor', 'after_healthy_doctor'],
    ['healthy_to_uninstall_boundary', 'after_healthy_doctor', 'before_uninstall'],
    ['uninstall', 'before_uninstall', 'after_uninstall'],
    ['final_readback', 'after_uninstall', 'final'],
  ];
  const taskmemMutations = boundaries.filter(([, before, after]) => !equal(before, after)).map(([label]) => label);
  return {
    observations: structuredClone(observations),
    native_helper_changed_approval: !equal('before_native_helper', 'after_native_helper'),
    taskmem_mutations: taskmemMutations,
    taskmem_wrote_approval: taskmemMutations.length > 0,
  };
}

function install(tarball, prefix, env, ignoreScripts) {
  mkdirSync(prefix, { recursive: true });
  const args = ['install', '--offline', '--no-audit', '--no-fund', '--prefix', prefix];
  if (ignoreScripts) args.push('--ignore-scripts');
  args.push(tarball);
  run('npm', args, { env });
  const installed = join(prefix, 'node_modules', 'taskmem');
  if (!existsSync(join(installed, 'package.json'))) fail('npm install did not create node_modules/taskmem');
  return installed;
}

function cliJson(node, script, args, env) {
  return jsonCommand(node, [script, ...args], { env });
}

function confirmedMutation(node, cli, command, args, env) {
  const plan = cliJson(node, cli, [command, ...args, '--dry-run', '--json'], env);
  return cliJson(node, cli, [command, ...args, '--confirm-plan', plan.plan_sha256, '--json'], env);
}

function fullJourney(tarball) {
  const isolated = mkdtempSync(join(verifierRoot, '.taskmem-packed-verify-'));
  const home = join(isolated, 'home');
  const projects = join(home, 'projects');
  const bin = join(home, '.local', 'bin');
  const cacheNormal = join(isolated, 'npm-cache-normal');
  const cacheJourney = join(isolated, 'npm-cache-journey');
  const normalPrefix = join(isolated, 'normal-install');
  const journeyPrefix = join(isolated, 'journey-install');
  const codexConfig = join(home, '.codex', 'AGENTS.md');
  const claudeConfig = join(home, '.claude', 'CLAUDE.md');
  const claudeSettings = join(home, '.claude', 'settings.json');
  const hermesSoul = join(home, '.hermes', 'SOUL.md');
  const hermesConfig = join(home, '.hermes', 'config.yaml');
  const approval = join(home, '.hermes', 'native-approvals.json');
  const auditedConfigs = [codexConfig, claudeConfig, claudeSettings, hermesSoul, hermesConfig, approval];
  try {
    for (const directory of [home, projects, bin, dirname(codexConfig), dirname(claudeConfig), dirname(hermesSoul), cacheNormal, cacheJourney]) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    writeFileSync(codexConfig, '# user codex configuration\n');
    writeFileSync(claudeConfig, '# user claude configuration\n');
    writeFileSync(claudeSettings, '{"permissions":{}}\n');
    writeFileSync(hermesSoul, '# user hermes configuration\n');
    writeFileSync(hermesConfig, 'model: local\n');
    const originalConfigurations = snapshot(auditedConfigs.slice(0, -1));
    const beforeNormal = snapshot(auditedConfigs);
    const commonEnv = {
      ...process.env,
      HOME: home,
      PATH: `${bin}:${process.env.PATH || '/usr/bin:/bin'}`,
      TASKMEM_HOME: join(home, '.taskmem'),
      CODEX_HOME: join(home, '.codex'),
      CLAUDE_HOME: join(home, '.claude'),
      HERMES_HOME: join(home, '.hermes'),
      npm_config_userconfig: join(isolated, 'empty-npmrc'),
      npm_config_registry: 'http://127.0.0.1:9',
    };
    install(tarball, normalPrefix, { ...commonEnv, npm_config_cache: cacheNormal }, false);
    const afterNormal = snapshot(auditedConfigs);
    if (JSON.stringify(afterNormal) !== JSON.stringify(beforeNormal) || existsSync(join(home, '.taskmem'))) {
      fail('Normal npm install mutated user or Agent configuration');
    }
    const installed = install(tarball, journeyPrefix, { ...commonEnv, npm_config_cache: cacheJourney }, true);
    const node = process.execPath;
    const cli = join(installed, 'bin', 'taskmem.mjs');
    const approvalObservations = [];
    const observeApproval = phase => approvalObservations.push({ phase, state: snapshot([approval])[approval] });
    const setupArgs = ['--agents', 'codex,claude_code,hermes', '--project-parent', projects];
    observeApproval('before_setup');
    const setup = confirmedMutation(node, cli, 'setup', setupArgs, commonEnv);
    observeApproval('after_setup');
    if (!setup.ok) fail('Packed setup did not complete');

    observeApproval('before_pending_doctor');
    const pending = cliJson(node, cli, ['doctor', '--json'], commonEnv);
    observeApproval('after_pending_doctor');
    if (pending.integrations?.hermes !== 'configured_pending_consent' || pending.ready !== false) fail('Hermes pending-consent state was not preserved');

    const proposal = {
      kind: 'new', project_name: 'Packed Journey', slug: 'packed-journey',
      project_goal: 'Prove process-boundary TaskMem continuity', project_parent: projects,
      agent_mode: 'multi-light', controller: 'codex', stage: 'verification',
      next_step: 'Resume through another process', source_session: 'packed-artifact-verification',
    };
    const preview = cliJson(node, cli, ['activate', '--proposal-json', JSON.stringify(proposal), '--dry-run', '--json'], commonEnv);
    const activated = cliJson(node, cli, ['activate', '--proposal-json', JSON.stringify(proposal), '--confirm-plan', preview.plan_sha256, '--json'], commonEnv);
    if (!activated.activation_complete) fail('Packed activation did not complete');
    const project = join(projects, proposal.slug);
    cliJson(node, join(home, '.taskmem', 'bin', 'taskmem-validate.mjs'), ['--root', project, '--json'], commonEnv);
    const firstResume = cliJson(node, join(home, '.taskmem', 'adapters', 'codex.mjs'), ['resume', '--root', project, '--json'], commonEnv);
    cliJson(node, join(home, '.taskmem', 'adapters', 'codex.mjs'), [
      'log', '--root', project, '--held', firstResume.updated_at, '--reason', 'Packed journey checkpoint', '--json',
    ], commonEnv);
    const freshResume = cliJson(node, join(home, '.taskmem', 'adapters', 'codex.mjs'), ['resume', '--root', project, '--json'], commonEnv);
    const transferred = cliJson(node, join(home, '.taskmem', 'adapters', 'codex.mjs'), [
      'transfer-controller', '--root', project, '--held', freshResume.updated_at,
      '--from', 'codex', '--to', 'claude_code', '--reason', 'Packed journey transfer', '--json',
    ], commonEnv);
    const secondResume = cliJson(node, join(home, '.taskmem', 'adapters', 'claude-code.mjs'), ['resume', '--root', project, '--json'], commonEnv);
    if (transferred.controller !== 'claude_code' || secondResume.controller !== 'claude_code') fail('Controller transfer did not survive second-adapter resume');

    const consentCommand = `/usr/bin/env node ${join(home, '.taskmem', 'adapters', 'hermes-first-turn.mjs')}`;
    const simulatedNativeApproval = `${JSON.stringify({ event: 'pre_llm_call', command: consentCommand })}\n`;
    observeApproval('before_native_helper');
    writeFileSync(approval, simulatedNativeApproval, { mode: 0o600 });
    observeApproval('after_native_helper');
    observeApproval('before_healthy_doctor');
    const healthy = cliJson(node, cli, ['doctor', '--consentText', simulatedNativeApproval.trim(), '--json'], commonEnv);
    observeApproval('after_healthy_doctor');
    if (!healthy.ready || healthy.integrations?.hermes !== 'healthy') fail('Hermes native approval fixture was not recognized');

    observeApproval('before_uninstall');
    const uninstall = confirmedMutation(node, cli, 'uninstall', ['--consentText', simulatedNativeApproval.trim()], commonEnv);
    observeApproval('after_uninstall');
    if (!uninstall.uninstalled || existsSync(join(home, '.taskmem'))) fail('Packed uninstall did not remove TaskMem runtime');
    if (JSON.stringify(snapshot(auditedConfigs.slice(0, -1))) !== JSON.stringify(originalConfigurations)) fail('Uninstall did not restore user configuration exactly');
    if (!existsSync(join(project, '.taskmem', 'READY'))) fail('Uninstall removed project memory');
    observeApproval('final');
    const approvalAudit = deriveApprovalAudit(approvalObservations);
    if (approvalAudit.taskmem_wrote_approval) fail(`TaskMem mutated Hermes provider approval during: ${approvalAudit.taskmem_mutations.join(', ')}`);
    if (!approvalAudit.native_helper_changed_approval) fail('Simulated Hermes native approval helper did not create the expected transition');
    return {
      normal_install: { inert: true, scripts_enabled: true },
      ignore_scripts_install: { ok: true, scripts_disabled: true },
      journey: {
        setup: true,
        activation: true,
        fresh_process_resume: freshResume.project_name === proposal.project_name,
        controller_transfer: transferred.controller === 'claude_code',
        second_adapter_resume: secondResume.adapter === 'claude_code',
        hermes: {
          before_native_approval: pending.integrations.hermes,
          before_ready: pending.ready,
          after_native_approval: healthy.integrations.hermes,
          after_ready: healthy.ready,
          approval_audit: approvalAudit,
        },
        doctor: healthy.ok,
        uninstall: uninstall.uninstalled,
        configuration_restored: true,
      },
    };
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
}

export function verifyPackedArtifact(tarballPath, { privacyOnly = false } = {}) {
  const tarball = resolve(tarballPath);
  if (!existsSync(tarball)) fail(`Tarball does not exist: ${tarball}`);
  const tarballEntry = lstatSync(tarball);
  if (tarballEntry.isSymbolicLink() || !tarballEntry.isFile()) fail(`Tarball must be a regular file: ${tarball}`);
  const entries = archiveEntries(tarball);
  const privacy = inspectPrivacy(tarball, entries);
  let metadata = null;
  try { metadata = packageMetadata(tarball, entries); }
  catch (error) {
    if (!privacyOnly) throw error;
  }
  const base = {
    kind: 'taskmem.packed-artifact-verification',
    ok: privacy.violations.length === 0,
    tarball,
    package: metadata ? `${metadata.name}@${metadata.version}` : null,
    files: entries.length,
    privacy,
  };
  if (privacyOnly || !base.ok) return base;
  return { ...base, ...fullJourney(tarball) };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const privacyOnly = args[0] === '--privacy-only';
    const tarball = privacyOnly ? args[1] : args[0];
    if (!tarball || args.length !== (privacyOnly ? 2 : 1)) fail('Usage: verify-packed-artifact.mjs [--privacy-only] <artifact.tgz>');
    const result = verifyPackedArtifact(tarball, { privacyOnly });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
