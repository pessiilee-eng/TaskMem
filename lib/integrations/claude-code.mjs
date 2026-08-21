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
  return { type: 'command', command, timeout: 60 };
}

function legacyHandler(adapter) {
  return { type: 'command', command: `bash "$HOME/.taskmem/adapters/${adapter}"` };
}

function timedHandler(taskmemHome, adapter, defaultHome, timeout) {
  const command = defaultHome
    ? `bash "$HOME/.taskmem/adapters/${adapter}"`
    : `bash ${shellQuote(join(taskmemHome, 'adapters', adapter))}`;
  return { type: 'command', command, timeout };
}

function legacyTimedHandler(adapter) {
  return { ...legacyHandler(adapter), timeout: 10 };
}

const legacyHandlersById = Object.freeze({
  'claude-session-start-no-timeout-v1': Object.freeze(legacyHandler('claude-session-start.sh')),
  'claude-session-start-timeout-10-v1': Object.freeze(legacyTimedHandler('claude-session-start.sh')),
  'claude-session-start-custom-timeout-10-v1': null,
  'claude-stop-no-timeout-v1': Object.freeze(legacyHandler('claude-stop-check.sh')),
  'claude-stop-timeout-10-v1': Object.freeze(legacyTimedHandler('claude-stop-check.sh')),
  'claude-stop-custom-timeout-10-v1': null,
});

const CLAUDE_HOOKS = Object.freeze([
  Object.freeze({ event: 'SessionStart', adapter: 'claude-session-start.sh', legacyIds: ['claude-session-start-no-timeout-v1', 'claude-session-start-timeout-10-v1'] }),
  Object.freeze({ event: 'UserPromptSubmit', adapter: 'claude-user-prompt.sh' }),
  Object.freeze({ event: 'PreToolUse', adapter: 'claude-pre-tool-use.sh' }),
  Object.freeze({ event: 'PostToolBatch', adapter: 'claude-post-tool-batch.sh' }),
  Object.freeze({ event: 'Stop', adapter: 'claude-stop-check.sh', legacyIds: ['claude-stop-no-timeout-v1', 'claude-stop-timeout-10-v1'] }),
]);

const claudePolicy = args => policyBlock(args, { adapter: 'claude-code.mjs', provider: 'claude_code', recommendedController: 'claude_code' });

function claudeTargets(args) {
  const home = resolveProviderHome(args, { explicitKey: 'claudeHome', envKey: 'CLAUDE_CONFIG_DIR', directory: '.claude' });
  return [join(home, 'CLAUDE.md'), join(home, 'settings.json')];
}

function hookPlan(settings, event, handlerValue, legacyValues = []) {
  return planJsonNestedArrayEntry(settings, {
    path: ['hooks', event], match: { matcher: '' }, nestedPath: ['hooks'],
  }, handlerValue, legacyValues.length ? { legacyValues } : {});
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
    let current = settings;
    const hookPlans = CLAUDE_HOOKS.map(spec => {
      const next = hookPlan(
        current,
        spec.event,
        handler(taskmemHome, spec.adapter, defaultTaskmemHome),
        (spec.legacyIds || []).map((id, index) => ({
          id,
          value: index === 0 ? legacyHandler(spec.adapter) : legacyTimedHandler(spec.adapter),
        })).concat(defaultTaskmemHome || !spec.legacyIds ? [] : [{
          id: spec.event === 'SessionStart'
            ? 'claude-session-start-custom-timeout-10-v1'
            : 'claude-stop-custom-timeout-10-v1',
          value: timedHandler(taskmemHome, spec.adapter, false, 10),
        }]),
      );
      current = next.after;
      return next;
    });
    const managedSha = sha256Text(hookPlans.map(plan => plan.managed_sha256).join(':'));
    const settingsPlan = {
      action: hookPlans.every(plan => plan.action.startsWith('adopt-')) ? 'adopt-managed-json-entries' : 'update-managed-json-entries',
      before_sha256: hookPlans[0].before_sha256,
      after_sha256: hookPlans.at(-1).after_sha256,
      managed_sha256: managedSha,
      after: current,
      locator: { kind: 'json-composite', entries: hookPlans.map(durableManagedPlan), managed_sha256: managedSha },
    };
    const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: settingsPlan.after_sha256 };
    settingsPlan.uninstall_sha256 = removeManagedRegion(settingsPlan.after, settingsPlan, metadata, {
      legacyResolver: id => {
        if (id === 'claude-session-start-custom-timeout-10-v1') {
          return timedHandler(taskmemHome, 'claude-session-start.sh', false, 10);
        }
        if (id === 'claude-stop-custom-timeout-10-v1') {
          return timedHandler(taskmemHome, 'claude-stop-check.sh', false, 10);
        }
        return legacyHandlersById[id];
      },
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
