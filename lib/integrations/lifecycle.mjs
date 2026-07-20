import { basename } from 'node:path';
import { removeManagedRegion, sha256Text, verifyManagedRegion } from '../managed-files.mjs';
import { legacyPolicyBlock } from './policy.mjs';

const LEGACY_JSON_SHAPES = Object.freeze({
  'claude-session-start-no-timeout-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"' }),
  'claude-stop-no-timeout-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"' }),
});

function legacyShape(id) {
  return LEGACY_JSON_SHAPES[id] || legacyPolicyBlock(id);
}

function installedTargets(provider, args, expectedTargets) {
  const plan = args.installedPlan;
  if (!plan || plan.provider !== provider || !Array.isArray(plan.targets)) {
    throw new Error(`${provider} lifecycle requires matching setup provenance`);
  }
  const targets = [];
  const seen = new Set();
  for (const target of plan.targets) {
    if (!target?.target || !target?.plan?.after_sha256 || !target?.plan?.locator) {
      throw new Error(`${provider} setup provenance is incomplete`);
    }
    if (!/^[a-f0-9]{64}$/.test(target.plan.uninstall_sha256 || '')) {
      throw new Error(`${provider} setup uninstall provenance is incomplete`);
    }
    if (seen.has(target.target)) throw new Error(`${provider} setup provenance contains duplicate targets`);
    seen.add(target.target);
    targets.push(target);
  }
  if (expectedTargets) {
    if (targets.length !== expectedTargets.length || targets.some((target, index) => target.target !== expectedTargets[index])) {
      throw new Error(`${provider} setup target provenance drifted`);
    }
  }
  return targets;
}

function currentText(args, target) {
  const name = basename(target.target);
  const value = args.files?.[name];
  if (typeof value !== 'string') throw new Error(`Missing current provider file snapshot: ${name}`);
  return value;
}

export function verifyLifecycle(provider, args = {}, { expectedTargets, verifyTarget } = {}) {
  const targets = installedTargets(provider, args, expectedTargets);
  const checks = targets.map(target => {
    const current = currentText(args, target);
    const actual = sha256Text(current);
    let structureHealthy = false;
    if (actual === target.plan.after_sha256) {
      try {
        if (typeof verifyTarget === 'function' && target.kind === 'yaml-hook') structureHealthy = verifyTarget(current, target) === true;
        else {
          const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: actual };
          verifyManagedRegion(current, target.plan, metadata);
          const removal = removeManagedRegion(current, target.plan, metadata, { legacyResolver: legacyShape });
          if (removal.after_sha256 !== target.plan.uninstall_sha256) throw new Error('managed uninstall outcome differs from the plan');
          structureHealthy = true;
        }
      } catch { structureHealthy = false; }
    }
    return {
      target: target.target,
      expected_sha256: target.plan.after_sha256,
      actual_sha256: actual,
      healthy: actual === target.plan.after_sha256 && structureHealthy,
    };
  });
  return { provider, operation: 'verify', writes: false, status: checks.every(check => check.healthy) ? 'healthy' : 'drifted', targets: checks };
}

export function planLifecycleUninstall(provider, args = {}, { removeTarget, expectedTargets } = {}) {
  const targets = installedTargets(provider, args, expectedTargets).map(target => {
    const current = currentText(args, target);
    if (sha256Text(current) !== target.plan.after_sha256) throw new Error(`Refusing ${provider} uninstall after provider file drift`);
    let removal;
    if (target.kind === 'yaml-hook') {
      if (typeof removeTarget !== 'function') throw new Error('YAML uninstall requires provider structural removal');
      removal = removeTarget(current, target);
    } else {
      const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: sha256Text(current) };
      removal = removeManagedRegion(current, target.plan, metadata, { legacyResolver: legacyShape });
    }
    if (removal.after_sha256 !== target.plan.uninstall_sha256) {
      throw new Error(`Refusing ${provider} uninstall because structural uninstall outcome differs from provenance`);
    }
    return {
      kind: target.kind,
      target: target.target,
      owner: target.owner,
      plan: removal,
    };
  });
  return { provider, operation: 'uninstall', writes: false, targets };
}
