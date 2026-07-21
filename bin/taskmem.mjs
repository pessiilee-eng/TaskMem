#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runCli, TaskmemError } from '../lib/core.mjs';
import { doctorTaskmem as doctorLegacy, installTaskmem, uninstallTaskmem as uninstallLegacy } from '../lib/install.mjs';
import { applyRecoveryPlan, applySetupPlan, applyUninstallPlan, buildRecoveryPlan, buildSetupPlan, buildUninstallPlan, doctorTaskmem } from '../lib/setup.mjs';

const coreOperations = new Map([
  ['init', 'init'], ['validate', 'validate'], ['resume', 'resume'], ['log', 'log'], ['checkpoint', 'log'],
  ['handoff', 'handoff'], ['transfer-controller', 'transfer-controller'],
]);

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
    plan.kind === 'taskmem.setup-plan' ? 'TaskMem setup preview'
      : plan.kind === 'taskmem.recovery-plan' ? `TaskMem ${plan.recovery_type} recovery preview`
        : 'TaskMem uninstall preview',
    `Plan: ${plan.plan_sha256}`,
  ];
  if (plan.kind === 'taskmem.recovery-plan') {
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
    if (command === 'install') result = installTaskmem(args, context.env);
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
      result = 'Usage: taskmem <init|validate|resume|checkpoint|handoff|transfer-controller|install|setup|doctor|uninstall> [options]';
    } else throw new TaskmemError(`Unknown command: ${command}`);
    writeResult(io, result, args.json);
    return 0;
  } catch (error) { return writeError(io, error, args.json); }
}

const direct = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (direct) {
  const code = await runTaskmemCli(process.argv.slice(2));
  if (code) process.exitCode = code;
}
