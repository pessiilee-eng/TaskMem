import { join } from 'node:path';
import { durableManagedPlan, planJsonNestedArrayEntry, planMarkdownBlock, removeManagedRegion, sha256Text } from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, isDefaultTaskmemHome, resolveProviderHome, resolveTaskmemHome } from './config.mjs';
import { legacyPolicyBlocks, policyBlock } from './policy.mjs';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function handler(taskmemHome, adapter, defaultHome) {
  const command = defaultHome
    ? `bash "$HOME/.taskmem/adapters/${adapter}"`
    : `bash ${shellQuote(join(taskmemHome, 'adapters', adapter))}`;
  return { type: 'command', command, timeout: 10 };
}

function legacyHandler(adapter) {
  return { type: 'command', command: `bash "$HOME/.taskmem/adapters/${adapter}"` };
}

const legacyHandlersById = Object.freeze({
  'claude-session-start-no-timeout-v1': Object.freeze(legacyHandler('claude-session-start.sh')),
  'claude-stop-no-timeout-v1': Object.freeze(legacyHandler('claude-stop-check.sh')),
});

const claudePolicy = args => policyBlock(args, { adapter: 'claude-code.mjs', provider: 'claude_code', recommendedController: 'claude_code' });

function claudeTargets(args) {
  const home = resolveProviderHome(args, { explicitKey: 'claudeHome', envKey: 'CLAUDE_CONFIG_DIR', directory: '.claude' });
  return [join(home, 'CLAUDE.md'), join(home, 'settings.json')];
}

function hookPlan(settings, event, handlerValue, legacyValue, legacyId) {
  return planJsonNestedArrayEntry(settings, {
    path: ['hooks', event], match: { matcher: '' }, nestedPath: ['hooks'],
  }, handlerValue, { legacyValues: [{ id: legacyId, value: legacyValue }] });
}

export const claudeCodeIntegration = {
  id: 'claude_code',
  detect(args = {}) { return { id: 'claude_code', ...detectProvider(args, { explicitKey: 'claudeHome', envKey: 'CLAUDE_CONFIG_DIR', directory: '.claude', executable: 'claude' }) }; },
  planSetup(args = {}) {
    const home = resolveProviderHome(args, { explicitKey: 'claudeHome', envKey: 'CLAUDE_CONFIG_DIR', directory: '.claude' });
    const files = args.files || {};
    const taskmemHome = resolveTaskmemHome(args);
    const settings = files['settings.json'] || '{}';
    const defaultTaskmemHome = isDefaultTaskmemHome(args, taskmemHome, home);
    const start = handler(taskmemHome, 'claude-session-start.sh', defaultTaskmemHome);
    const stop = handler(taskmemHome, 'claude-stop-check.sh', defaultTaskmemHome);
    const startPlan = hookPlan(settings, 'SessionStart', start, legacyHandler('claude-session-start.sh'), 'claude-session-start-no-timeout-v1');
    const stopPlan = hookPlan(startPlan.after, 'Stop', stop, legacyHandler('claude-stop-check.sh'), 'claude-stop-no-timeout-v1');
    const managedSha = sha256Text(`${startPlan.managed_sha256}:${stopPlan.managed_sha256}`);
    const settingsPlan = {
      action: startPlan.action.startsWith('adopt-') && stopPlan.action.startsWith('adopt-') ? 'adopt-managed-json-entries' : 'update-managed-json-entries',
      before_sha256: startPlan.before_sha256,
      after_sha256: stopPlan.after_sha256,
      managed_sha256: managedSha,
      after: stopPlan.after,
      locator: { kind: 'json-composite', entries: [durableManagedPlan(startPlan), durableManagedPlan(stopPlan)], managed_sha256: managedSha },
    };
    const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: settingsPlan.after_sha256 };
    settingsPlan.uninstall_sha256 = removeManagedRegion(settingsPlan.after, settingsPlan, metadata, {
      legacyResolver: id => legacyHandlersById[id],
    }).after_sha256;
    const markdownBefore = files['CLAUDE.md'] || '';
    return {
      provider: 'claude_code', operation: 'setup', writes: false,
      targets: [
        { kind: 'markdown-block', target: join(home, 'CLAUDE.md'), owner: 'taskmem-core-v3', plan: planMarkdownBlock(markdownBefore, claudePolicy(args), { legacyBlocks: legacyPolicyBlocks }) },
        { kind: 'json-nested-array-entries', target: join(home, 'settings.json'), owner: 'taskmem-claude-hooks', plan: settingsPlan },
      ],
    };
  },
  verify(args = {}) { return verifyLifecycle('claude_code', args, { expectedTargets: claudeTargets(args) }); },
  planUninstall(args = {}) { return planLifecycleUninstall('claude_code', args, { expectedTargets: claudeTargets(args) }); },
};
