import { basename, join } from 'node:path';
import {
  durableManagedPlan,
  planJsonNestedArrayEntry,
  planMarkdownBlock,
  removeManagedRegion,
  sha256Text,
  verifyManagedRegion,
} from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, isDefaultTaskmemHome, resolveProviderHome, resolveTaskmemHome } from './config.mjs';
import { legacyPolicyBlocks, policyBlock } from './policy.mjs';

const codexPolicy = args => policyBlock(args, { adapter: 'codex.mjs', provider: 'codex', recommendedController: 'codex' });
const providerTrustNotice = 'Codex hook trust remains provider-owned; TaskMem does not write or infer hook trust approval.';

function codexTarget(args) {
  const home = resolveProviderHome(args, { explicitKey: 'codexHome', envKey: 'CODEX_HOME', directory: '.codex' });
  const files = args.files || {};
  const name = typeof files['AGENTS.override.md'] === 'string' && files['AGENTS.override.md'].length > 0 ? 'AGENTS.override.md' : 'AGENTS.md';
  return { home, name, target: join(home, name) };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function handler(taskmemHome, adapter, defaultHome) {
  const command = defaultHome
    ? `bash "$HOME/.taskmem/adapters/${adapter}"`
    : `bash ${shellQuote(join(taskmemHome, 'adapters', adapter))}`;
  return { type: 'command', command, timeout: 10 };
}

function hookPlan(hooks, event, handlerValue) {
  return planJsonNestedArrayEntry(hooks, {
    path: ['hooks', event],
    match: { matcher: '' },
    nestedPath: ['hooks'],
  }, handlerValue);
}

function hooksSetupPlan(args, home) {
  const taskmemHome = resolveTaskmemHome(args);
  const defaultTaskmemHome = isDefaultTaskmemHome(args, taskmemHome, home);
  const before = args.files?.['hooks.json'] || '{}';
  const start = hookPlan(before, 'SessionStart', handler(taskmemHome, 'codex-session-start.sh', defaultTaskmemHome));
  const stop = hookPlan(start.after, 'Stop', handler(taskmemHome, 'codex-stop-check.sh', defaultTaskmemHome));
  const managedSha = sha256Text(`${start.managed_sha256}:${stop.managed_sha256}`);
  const plan = {
    action: start.action.startsWith('adopt-') && stop.action.startsWith('adopt-')
      ? 'adopt-managed-json-entries'
      : 'update-managed-json-entries',
    before_sha256: start.before_sha256,
    after_sha256: stop.after_sha256,
    managed_sha256: managedSha,
    after: stop.after,
    locator: {
      kind: 'json-composite',
      entries: [durableManagedPlan(start), durableManagedPlan(stop)],
      managed_sha256: managedSha,
    },
  };
  const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: plan.after_sha256 };
  plan.uninstall_sha256 = removeManagedRegion(plan.after, plan, metadata).after_sha256;
  return plan;
}

function expectedTargets(args) {
  const policy = codexTarget(args);
  return [policy.target, join(policy.home, 'hooks.json')];
}

function validDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function installedTargets(args) {
  const installed = args.installedPlan;
  if (!installed || installed.provider !== 'codex' || !Array.isArray(installed.targets)) {
    throw new Error('codex lifecycle requires matching setup provenance');
  }
  const expected = expectedTargets(args);
  if (installed.targets.length !== expected.length
    || installed.targets.some((target, index) => target.target !== expected[index])) {
    throw new Error('codex setup target provenance drifted');
  }
  for (const target of installed.targets) {
    if (!target?.plan?.locator || !target.owner
      || ['before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256']
        .some(key => !validDigest(target.plan[key]))) {
      throw new Error('codex setup uninstall provenance is incomplete');
    }
  }
  return installed.targets;
}

function currentText(args, target) {
  const value = args.files?.[basename(target.target)];
  if (typeof value !== 'string') throw new Error(`Missing current provider file snapshot: ${basename(target.target)}`);
  return value;
}

function assertHookChild(entry, event, expectedHandler) {
  const locator = entry?.locator;
  if (!entry || !['adopt-managed-json-entry', 'append-managed-json-entry'].includes(entry.action)
    || !validDigest(entry.before_sha256) || !validDigest(entry.after_sha256)
    || !validDigest(entry.uninstall_sha256) || !validDigest(entry.managed_sha256)
    || locator?.kind !== 'json-nested-array-entry'
    || JSON.stringify(locator.path) !== JSON.stringify(['hooks', event])
    || JSON.stringify(locator.match) !== JSON.stringify({ matcher: '' })
    || JSON.stringify(locator.nestedPath) !== JSON.stringify(['hooks'])
    || locator.managed_sha256 !== entry.managed_sha256) {
    throw new Error('Codex hook child locator provenance is invalid');
  }
  if (entry.managed_sha256 !== sha256Text(stableJson(expectedHandler))) {
    throw new Error('Codex hook handler managed provenance is invalid');
  }
  if (entry.action === 'adopt-managed-json-entry') {
    if (entry.before_sha256 !== entry.after_sha256 || Object.hasOwn(locator, 'undo')) {
      throw new Error('Codex adopted hook action phase provenance is invalid');
    }
    return;
  }
  if (entry.before_sha256 === entry.after_sha256 || entry.uninstall_sha256 !== entry.before_sha256) {
    throw new Error('Codex appended hook action phase provenance is invalid');
  }
  const undo = locator.undo;
  const restoreEmpty = undo?.kind === 'restore-empty-document' && Object.keys(undo).length === 1;
  const removeFragment = undo?.kind === 'remove-inserted-fragment'
    && Number.isInteger(undo.offset) && undo.offset >= 0
    && typeof undo.fragment === 'string' && undo.fragment.length > 0
    && Object.keys(undo).length === 3;
  if (!restoreEmpty && !removeFragment) throw new Error('Codex appended hook undo provenance is invalid');
}

function assertHooksPlan(target, args) {
  if (target.kind !== 'json-nested-array-entries' || target.owner !== 'taskmem-codex-hooks') {
    throw new Error('Codex hook target ownership provenance is invalid');
  }
  const plan = target.plan;
  const entries = plan.locator?.entries;
  if (plan.locator?.kind !== 'json-composite' || !Array.isArray(entries) || entries.length !== 2) {
    throw new Error('Codex hook composite locator provenance is invalid');
  }
  const policy = codexTarget(args);
  const taskmemHome = resolveTaskmemHome(args);
  const defaultTaskmemHome = isDefaultTaskmemHome(args, taskmemHome, policy.home);
  assertHookChild(entries[0], 'SessionStart', handler(taskmemHome, 'codex-session-start.sh', defaultTaskmemHome));
  assertHookChild(entries[1], 'Stop', handler(taskmemHome, 'codex-stop-check.sh', defaultTaskmemHome));
  if (plan.before_sha256 !== entries[0].before_sha256
    || entries[0].after_sha256 !== entries[1].before_sha256
    || entries[1].after_sha256 !== plan.after_sha256) {
    throw new Error('Codex hook composite hash chain is invalid');
  }
  const managedSha = sha256Text(`${entries[0].managed_sha256}:${entries[1].managed_sha256}`);
  if (plan.managed_sha256 !== managedSha || plan.locator.managed_sha256 !== managedSha) {
    throw new Error('Codex hook composite managed provenance is invalid');
  }
  const adopted = entries.every(entry => entry.action === 'adopt-managed-json-entry');
  if (adopted
    ? plan.action !== 'adopt-managed-json-entries' || plan.before_sha256 !== plan.after_sha256
    : plan.action !== 'update-managed-json-entries' || plan.before_sha256 === plan.after_sha256) {
    throw new Error('Codex hook composite action phase provenance is invalid');
  }
}

function hooksVerification(args, target) {
  const current = currentText(args, target);
  const actual = sha256Text(current);
  let healthy = false;
  if (actual === target.plan.after_sha256) {
    try {
      assertHooksPlan(target, args);
      const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: actual };
      verifyManagedRegion(current, target.plan, metadata);
      const removal = removeManagedRegion(current, target.plan, metadata);
      if (removal.after_sha256 !== target.plan.uninstall_sha256) {
        throw new Error('managed uninstall outcome differs from the plan');
      }
      healthy = true;
    } catch { healthy = false; }
  }
  return {
    target: target.target,
    expected_sha256: target.plan.after_sha256,
    actual_sha256: actual,
    healthy,
  };
}

export const codexIntegration = {
  id: 'codex',
  detect(args = {}) { return { id: 'codex', ...detectProvider(args, { explicitKey: 'codexHome', envKey: 'CODEX_HOME', directory: '.codex', executable: 'codex' }) }; },
  planSetup(args = {}) {
    const files = args.files || {};
    const { home, name, target } = codexTarget(args);
    const previous = files[name] || '';
    return {
      provider: 'codex',
      operation: 'setup',
      writes: false,
      provider_trust_notice: providerTrustNotice,
      targets: [
        {
          kind: 'markdown-block',
          target,
          owner: 'taskmem-core-v3',
          plan: planMarkdownBlock(previous, codexPolicy(args), { legacyBlocks: legacyPolicyBlocks }),
        },
        {
          kind: 'json-nested-array-entries',
          target: join(home, 'hooks.json'),
          owner: 'taskmem-codex-hooks',
          plan: hooksSetupPlan(args, home),
        },
      ],
    };
  },
  verify(args = {}) {
    const targets = installedTargets(args);
    const policy = verifyLifecycle('codex', {
      ...args,
      installedPlan: { provider: 'codex', targets: [targets[0]] },
    }, { expectedTargets: [targets[0].target] });
    const checks = [...policy.targets, hooksVerification(args, targets[1])];
    return {
      provider: 'codex',
      operation: 'verify',
      writes: false,
      provider_trust_notice: providerTrustNotice,
      status: checks.every(check => check.healthy) ? 'healthy' : 'drifted',
      structural_status: checks.every(check => check.healthy) ? 'healthy' : 'drifted',
      provider_hook_trust: 'unverified',
      targets: checks,
    };
  },
  planUninstall(args = {}) {
    const targets = installedTargets(args);
    const policy = planLifecycleUninstall('codex', {
      ...args,
      installedPlan: { provider: 'codex', targets: [targets[0]] },
    }, { expectedTargets: [targets[0].target] });
    const hooks = targets[1];
    const current = currentText(args, hooks);
    if (sha256Text(current) !== hooks.plan.after_sha256) {
      throw new Error('Refusing codex uninstall after provider file drift');
    }
    assertHooksPlan(hooks, args);
    const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: sha256Text(current) };
    const removal = removeManagedRegion(current, hooks.plan, metadata);
    if (removal.after_sha256 !== hooks.plan.uninstall_sha256) {
      throw new Error('Refusing codex uninstall because structural uninstall outcome differs from provenance');
    }
    return {
      provider: 'codex',
      operation: 'uninstall',
      writes: false,
      provider_trust_notice: providerTrustNotice,
      targets: [...policy.targets, {
        kind: hooks.kind,
        target: hooks.target,
        owner: hooks.owner,
        plan: removal,
      }],
    };
  },
};
