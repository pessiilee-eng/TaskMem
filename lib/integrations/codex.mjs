import { join } from 'node:path';
import { planMarkdownBlock } from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, resolveProviderHome } from './config.mjs';
import { legacyPolicyBlocks, policyBlock } from './policy.mjs';

const codexPolicy = args => policyBlock(args, { adapter: 'codex.mjs', provider: 'codex', recommendedController: 'codex' });

function codexTarget(args) {
  const home = resolveProviderHome(args, { explicitKey: 'codexHome', envKey: 'CODEX_HOME', directory: '.codex' });
  const files = args.files || {};
  const name = typeof files['AGENTS.override.md'] === 'string' && files['AGENTS.override.md'].length > 0 ? 'AGENTS.override.md' : 'AGENTS.md';
  return { home, name, target: join(home, name) };
}

export const codexIntegration = {
  id: 'codex',
  detect(args = {}) { return { id: 'codex', ...detectProvider(args, { explicitKey: 'codexHome', envKey: 'CODEX_HOME', directory: '.codex', executable: 'codex' }) }; },
  planSetup(args = {}) {
    const files = args.files || {};
    const { name, target } = codexTarget(args);
    const previous = files[name] || '';
    return { provider: 'codex', operation: 'setup', writes: false, targets: [{ kind: 'markdown-block', target, owner: 'taskmem-core-v3', plan: planMarkdownBlock(previous, codexPolicy(args), { legacyBlocks: legacyPolicyBlocks }) }] };
  },
  verify(args = {}) { return verifyLifecycle('codex', args, { expectedTargets: [codexTarget(args).target] }); },
  planUninstall(args = {}) { return planLifecycleUninstall('codex', args, { expectedTargets: [codexTarget(args).target] }); },
};
