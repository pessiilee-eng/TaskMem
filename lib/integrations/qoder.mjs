import { join } from 'node:path';
import {
  durableManagedPlan,
  planJsonNestedArrayEntry,
  removeManagedRegion,
  sha256Text,
} from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, isDefaultTaskmemHome, resolveProviderHome, resolveTaskmemHome } from './config.mjs';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function handler(taskmemHome, adapter, defaultHome) {
  const target = defaultHome ? `"$HOME/.taskmem/adapters/${adapter}"` : shellQuote(join(taskmemHome, 'adapters', adapter));
  return { type: 'command', command: `/usr/bin/env node ${target}`, timeout: 10 };
}

function hookPlan(settings, event, value) {
  return planJsonNestedArrayEntry(settings, {
    path: ['hooks', event], match: { matcher: '' }, nestedPath: ['hooks'],
  }, value);
}

function qoderTarget(args) {
  const home = resolveProviderHome(args, { explicitKey: 'qoderHome', envKey: 'QODER_CONFIG_DIR', directory: '.qoder' });
  return { home, target: join(home, 'settings.json') };
}

function settingsPlan(args, home) {
  const before = args.files?.['settings.json'] || '{}';
  const taskmemHome = resolveTaskmemHome(args);
  const defaultHome = isDefaultTaskmemHome(args, taskmemHome, home);
  const start = hookPlan(before, 'SessionStart', handler(taskmemHome, 'qoder-session-start.mjs', defaultHome));
  const stop = hookPlan(start.after, 'Stop', handler(taskmemHome, 'qoder-stop-check.mjs', defaultHome));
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

export const qoderIntegration = {
  id: 'qoder',
  detect(args = {}) {
    return { id: 'qoder', ...detectProvider(args, {
      explicitKey: 'qoderHome', envKey: 'QODER_CONFIG_DIR', directory: '.qoder', executable: 'qoder',
    }) };
  },
  planSetup(args = {}) {
    const { home, target } = qoderTarget(args);
    return {
      provider: 'qoder', operation: 'setup', writes: false,
      targets: [{
        kind: 'json-nested-array-entries',
        target,
        owner: 'taskmem-qoder-hooks',
        plan: settingsPlan(args, home),
      }],
    };
  },
  verify(args = {}) {
    return verifyLifecycle('qoder', args, { expectedTargets: [qoderTarget(args).target] });
  },
  planUninstall(args = {}) {
    return planLifecycleUninstall('qoder', args, { expectedTargets: [qoderTarget(args).target] });
  },
};
