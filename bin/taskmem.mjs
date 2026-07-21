#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runCli, TaskmemError } from '../lib/core.mjs';
import { activateProject, planActivation } from '../lib/activation.mjs';
import { doctorTaskmem as doctorLegacy, installTaskmem, uninstallTaskmem as uninstallLegacy } from '../lib/install.mjs';
import { applyRecoveryPlan, applySetupPlan, applyUninstallPlan, buildRecoveryPlan, buildSetupPlan, buildUninstallPlan, doctorTaskmem } from '../lib/setup.mjs';

const coreOperations = new Map([
  ['init', 'init'], ['validate', 'validate'], ['resume', 'resume'], ['log', 'log'], ['checkpoint', 'log'],
  ['handoff', 'handoff'], ['transfer-controller', 'transfer-controller'],
]);
const PROPOSAL_FILE_BYTE_LIMIT = 65_536;

export function processIo() {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    context: { env: process.env },
    isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    async prompt(question) {
      const { createInterface } = await import('node:readline/promises');
      const readline = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
      try { return await readline.question(question); }
      finally { readline.close(); }
    },
  };
}

function writeResult(io, value, json) {
  if (json) io.stdout.write(`${JSON.stringify(value)}\n`);
  else if (typeof value === 'string') io.stdout.write(`${value}\n`);
  else io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function writeError(io, error, json) {
  const normalized = error instanceof TaskmemError ? error : new TaskmemError(error?.message || String(error));
  if (json) io.stderr.write(`${JSON.stringify({ ok: false, error: normalized.message, ...normalized.details })}\n`);
  else io.stderr.write(`[taskmem] ${normalized.message}\n`);
  return normalized.code || 1;
}

function abbreviated(path, home) {
  const root = resolve(home);
  const target = resolve(path);
  return target === root ? '~' : target.startsWith(`${root}/`) ? `~${target.slice(root.length)}` : target;
}

function preview(plan, io) {
  const home = io.context?.home || io.env?.HOME || process.env.HOME;
  const lines = [
    plan.kind === 'taskmem.activation-plan' ? 'TaskMem activation preview'
      : plan.kind === 'taskmem.setup-plan' ? 'TaskMem setup preview'
      : plan.kind === 'taskmem.recovery-plan' ? `TaskMem ${plan.recovery_type} recovery preview`
        : 'TaskMem uninstall preview',
    `Plan: ${plan.plan_sha256}`,
  ];
  if (plan.kind === 'taskmem.activation-plan') {
    lines.push(`- ${plan.activation_kind}: ${abbreviated(plan.root, home)}`);
    for (const key of ['project_name', 'project_goal', 'agent_mode', 'controller', 'stage', 'next_step', 'source_session']) {
      if (Object.hasOwn(plan.proposal, key)) lines.push(`- ${key}: ${plan.proposal[key]}`);
    }
  } else if (plan.kind === 'taskmem.recovery-plan') {
    for (const item of plan.evidence) lines.push(`- evidence: ${abbreviated(item.path, home)} | ${item.state_sha256}`);
  } else {
    for (const operation of plan.operations) {
      const precondition = operation.precondition.exists
        ? `${operation.precondition.type} sha256:${operation.precondition.sha256}`
        : 'absent';
      lines.push(`- ${operation.provider}: ${abbreviated(operation.path, home)} | ${operation.action} | before ${precondition} | ${operation.managed_region}`);
    }
  }
  io.stderr.write(`${lines.join('\n')}\n`);
}

function privateProposalDirectory(path) {
  const directory = dirname(path);
  const filesystemRoot = parse(directory).root;
  const parts = relative(filesystemRoot, directory).split(sep).filter(Boolean);
  let current = filesystemRoot;
  let entry = lstatSync(current);
  for (const part of parts) {
    current = join(current, part);
    entry = lstatSync(current);
    if (entry.isSymbolicLink()) throw new TaskmemError(`Owned proposal directory has a symbolic-link path component: ${current}`);
    if (!entry.isDirectory()) throw new TaskmemError(`Owned proposal directory has a non-directory path component: ${current}`);
  }
  const uid = process.getuid?.();
  if (uid === undefined || entry.uid !== uid || (entry.mode & 0o777) !== 0o700) {
    throw new TaskmemError('Owned proposal directory must be private, owned by the current user, and mode 0700');
  }
  return { path: directory, dev: entry.dev, ino: entry.ino, uid };
}

function assertProposalIdentity(entry, expected, label) {
  if (!entry.isFile() || entry.dev !== expected.dev || entry.ino !== expected.ino
    || entry.uid !== expected.uid || (entry.mode & 0o777) !== 0o600) {
    throw new TaskmemError(`${label} changed identity before secure consumption`);
  }
}

function directEntry(path) {
  try { return lstatSync(path); }
  catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function readProposal(args, context = {}) {
  const hasJson = typeof args['proposal-json'] === 'string';
  const hasFile = typeof args['proposal-file'] === 'string';
  const hasOwnedFile = typeof args['consume-proposal-file'] === 'string';
  if (Number(hasJson) + Number(hasFile) + Number(hasOwnedFile) !== 1) {
    throw new TaskmemError('Activate requires exactly one of --proposal-json, --proposal-file, or --consume-proposal-file');
  }
  if (hasJson) {
    try { return { proposal: JSON.parse(args['proposal-json']), consume: null }; }
    catch { throw new TaskmemError('--proposal-json must contain valid JSON'); }
  }

  const path = resolve(hasOwnedFile ? args['consume-proposal-file'] : args['proposal-file']);
  let parent = null;
  if (hasOwnedFile) {
    try { parent = privateProposalDirectory(path); }
    catch (error) {
      if (error instanceof TaskmemError) throw error;
      throw new TaskmemError(`Cannot validate owned proposal directory: ${error.message}`);
    }
  }
  let fd;
  try { fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)); }
  catch (error) { throw new TaskmemError(`Cannot securely open proposal file: ${error.message}`); }
  try {
    const identity = fstatSync(fd);
    if (!identity.isFile()) throw new TaskmemError('Proposal file must be a regular file');
    if ((identity.mode & 0o777) !== 0o600) throw new TaskmemError('Proposal file permissions must be exactly 0600');
    const uid = process.getuid?.();
    if (uid === undefined || identity.uid !== uid) throw new TaskmemError('Proposal file must be owned by the current user');
    if (identity.size > PROPOSAL_FILE_BYTE_LIMIT) {
      throw new TaskmemError(`Proposal file exceeds the ${PROPOSAL_FILE_BYTE_LIMIT}-byte limit`);
    }
    const raw = readFileSync(fd, 'utf8');
    let proposal;
    try { proposal = JSON.parse(raw); }
    catch { throw new TaskmemError('Proposal file must contain valid JSON'); }
    const expected = { dev: identity.dev, ino: identity.ino, uid: identity.uid };
    const consume = !hasOwnedFile ? null : () => {
      let currentParent;
      try { currentParent = privateProposalDirectory(path); }
      catch (error) { throw new TaskmemError(`Owned proposal directory changed before secure consumption: ${error.message}`); }
      if (currentParent.dev !== parent.dev || currentParent.ino !== parent.ino || currentParent.uid !== parent.uid) {
        throw new TaskmemError('Owned proposal directory changed identity before secure consumption');
      }
      let currentFd;
      try { currentFd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0)); }
      catch (error) { throw new TaskmemError(`Owned proposal file changed before secure consumption: ${error.message}`); }
      try {
        assertProposalIdentity(fstatSync(currentFd), expected, 'Owned proposal file');
        const quarantineId = context.proposalRandomUUID?.() || randomUUID();
        if (!/^[a-f0-9-]+$/u.test(quarantineId)) throw new TaskmemError('Owned proposal quarantine identifier is invalid');
        const quarantine = join(parent.path, `.taskmem-consumed-${quarantineId}`);
        if (directEntry(quarantine)) throw new TaskmemError('Owned proposal quarantine pathname collision');
        const move = context.proposalFs?.renameSync || renameSync;
        move(path, quarantine);
        let quarantineFd;
        try { quarantineFd = openSync(quarantine, fsConstants.O_RDWR | (fsConstants.O_NOFOLLOW || 0)); }
        catch (error) { throw new TaskmemError(`Owned proposal quarantine changed before descriptor binding: ${error.message}`); }
        try {
          assertProposalIdentity(fstatSync(quarantineFd), expected, 'Owned proposal quarantine');
          if (directEntry(path)) throw new TaskmemError('Owned proposal original pathname was replaced during quarantine');
          const erase = context.proposalFs?.ftruncateSync || ftruncateSync;
          erase(quarantineFd, 0);
          const erased = fstatSync(quarantineFd);
          assertProposalIdentity(erased, expected, 'Owned proposal quarantine descriptor');
          if (erased.size !== 0) throw new TaskmemError('Owned proposal quarantine descriptor was not erased');
          if (directEntry(path)) throw new TaskmemError('Owned proposal original pathname was replaced during erasure');
          let tombstone;
          try { tombstone = lstatSync(quarantine); }
          catch (error) { throw new TaskmemError(`Owned proposal quarantine changed after descriptor erasure: ${error.message}`); }
          assertProposalIdentity(tombstone, expected, 'Owned proposal quarantine tombstone');
          if (tombstone.size !== 0) throw new TaskmemError('Owned proposal quarantine tombstone is not content-free');
        } finally { closeSync(quarantineFd); }
      } finally { closeSync(currentFd); }
    };
    return { proposal, consume };
  } finally { closeSync(fd); }
}

function isLegacyInstall(args, io) {
  const env = io.context?.env || io.env || process.env;
  const home = resolve(String(args['taskmem-home'] || args.taskmemHome || env.TASKMEM_HOME || join(env.HOME, '.taskmem')));
  const path = join(home, '.taskmem-install.json');
  if (!existsSync(path)) return false;
  if (lstatSync(path).isSymbolicLink()) return true;
  try {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    return manifest.manifest_version === 1
      || (manifest.manifest_version === 2 && manifest.launcher === null && Array.isArray(manifest.integrations) && manifest.integrations.length === 0);
  } catch { return false; }
}

async function confirmed(plan, args, io) {
  if (typeof args['confirm-plan'] === 'string') return args['confirm-plan'];
  if (!io.isTTY) throw new TaskmemError('Non-TTY mutation requires --confirm-plan with the exact current plan digest');
  preview(plan, io);
  const answer = String(await io.prompt('Apply this exact plan? Type yes to continue: ')).trim().toLowerCase();
  if (answer !== 'yes') throw new TaskmemError('Mutation was not confirmed');
  return plan.plan_sha256;
}

export async function runTaskmemCli(argv, io = processIo()) {
  const [command = 'help', ...rest] = argv;
  if (coreOperations.has(command)) {
    runCli(coreOperations.get(command), rest);
    return process.exitCode || 0;
  }
  const args = parseArgs(rest);
  const context = { ...(io.context || {}), env: io.context?.env || io.env || process.env };
  try {
    let result;
    let incomplete = false;
    if (command === 'activate') {
      const source = readProposal(args, context);
      const plan = planActivation(source.proposal, context);
      if (args['dry-run']) result = plan;
      else {
        const confirmedPlanSha256 = await confirmed(plan, args, io);
        if (confirmedPlanSha256 !== plan.plan_sha256) {
          throw new TaskmemError('Activation confirmation digest does not match the current plan');
        }
        source.consume?.();
        result = activateProject(plan, { confirmedPlanSha256 }, context);
        incomplete = result.activation_complete !== true;
      }
    } else if (command === 'install') result = installTaskmem(args, context.env);
    else if (command === 'setup') {
      const common = { ...args, env: context.env, home: context.home || context.env.HOME, recoveryTypeHint: 'setup' };
      const recovery = buildRecoveryPlan(common, context);
      const plan = recovery || buildSetupPlan(common, context);
      if (args['dry-run']) result = plan;
      else if (recovery) result = applyRecoveryPlan(plan, { confirmedPlanSha256: await confirmed(plan, args, io) }, context);
      else result = applySetupPlan(plan, { confirmedPlanSha256: await confirmed(plan, args, io) }, context);
    } else if (command === 'doctor') {
      result = isLegacyInstall(args, io) ? doctorLegacy(args, context.env) : doctorTaskmem(args, context);
    } else if (command === 'uninstall') {
      if (isLegacyInstall(args, io)) result = uninstallLegacy(args, context.env);
      else {
        const recovery = buildRecoveryPlan({ ...args, recoveryTypeHint: 'uninstall' }, context);
        const plan = recovery || buildUninstallPlan(args, context);
        if (args['dry-run']) result = plan;
        else if (recovery) result = applyRecoveryPlan(plan, { confirmedPlanSha256: await confirmed(plan, args, io) }, context);
        else result = applyUninstallPlan(plan, { confirmedPlanSha256: await confirmed(plan, args, io) }, context);
      }
    } else if (command === '--version' || command === 'version') result = '0.1.0';
    else if (command === 'help' || command === '--help') {
      result = 'Usage: taskmem <init|validate|resume|checkpoint|handoff|transfer-controller|activate|install|setup|doctor|uninstall> [options]';
    } else throw new TaskmemError(`Unknown command: ${command}`);
    writeResult(io, result, args.json);
    return incomplete ? 1 : 0;
  } catch (error) { return writeError(io, error, args.json); }
}

const direct = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const code = await runTaskmemCli(process.argv.slice(2));
  if (code) process.exitCode = code;
}
