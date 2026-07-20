import { basename } from 'node:path';
import { sha256Text } from '../managed-files.mjs';

function installedTargets(provider, args) {
  const plan = args.installedPlan;
  if (!plan || plan.provider !== provider || !Array.isArray(plan.targets)) {
    throw new Error(`${provider} lifecycle requires matching setup provenance`);
  }
  const targets = [];
  const seen = new Set();
  for (const target of plan.targets) {
    if (!target?.target || !target?.plan?.after_sha256 || !Object.hasOwn(target, 'previous')) {
      throw new Error(`${provider} setup provenance is incomplete`);
    }
    if (seen.has(target.target)) throw new Error(`${provider} setup provenance contains duplicate targets`);
    seen.add(target.target);
    targets.push(target);
  }
  return targets;
}

function currentText(args, target) {
  const name = basename(target.target);
  const value = args.files?.[name];
  if (typeof value !== 'string') throw new Error(`Missing current provider file snapshot: ${name}`);
  return value;
}

export function verifyLifecycle(provider, args = {}) {
  const targets = installedTargets(provider, args);
  const checks = targets.map(target => {
    const current = currentText(args, target);
    const actual = sha256Text(current);
    return {
      target: target.target,
      expected_sha256: target.plan.after_sha256,
      actual_sha256: actual,
      healthy: actual === target.plan.after_sha256,
    };
  });
  return { provider, operation: 'verify', writes: false, status: checks.every(check => check.healthy) ? 'healthy' : 'drifted', targets: checks };
}

export function planLifecycleUninstall(provider, args = {}) {
  const targets = installedTargets(provider, args).map(target => {
    const current = currentText(args, target);
    if (sha256Text(current) !== target.plan.after_sha256) throw new Error(`Refusing ${provider} uninstall after provider file drift`);
    const action = target.kind === 'markdown-block'
      ? 'remove-managed-block'
      : target.kind === 'yaml-hook'
        ? 'remove-managed-yaml-hook'
        : 'remove-managed-json-entries';
    return {
      kind: target.kind,
      target: target.target,
      owner: target.owner,
      plan: {
        action,
        before_sha256: sha256Text(current),
        after_sha256: sha256Text(target.previous),
        managed_sha256: target.plan.managed_sha256,
        after: target.previous,
        locator: target.plan.locator,
      },
    };
  });
  return { provider, operation: 'uninstall', writes: false, targets };
}
