import { join } from 'node:path';
import { renderAgentPolicy } from '../core.mjs';
import { planMarkdownBlock } from '../managed-files.mjs';

function policyBlock(args) {
  const home = args.taskmemHome || '/home/dev/.taskmem';
  const policy = renderAgentPolicy({
    launcher: args.launcher,
    adapterCommand: `/usr/bin/env node ${home}/adapters/codex.mjs resume`,
    projectParent: args.projectParent,
    provider: 'codex',
    recommendedController: 'codex',
  });
  return { owner: 'taskmem-core-v3', open: policy.open, close: policy.close, content: policy.content };
}

export const codexIntegration = {
  id: 'codex',
  detect(args = {}) { return { id: 'codex', detected: Boolean(args.codexHome || args.exists?.(args.defaultHome || '')) }; },
  planSetup(args = {}) {
    const home = args.codexHome || '/home/dev/.codex';
    const files = args.files || {};
    const name = typeof files['AGENTS.override.md'] === 'string' && files['AGENTS.override.md'].length > 0 ? 'AGENTS.override.md' : 'AGENTS.md';
    const target = join(home, name);
    return { provider: 'codex', writes: false, targets: [{ kind: 'markdown-block', target, owner: 'taskmem-core-v3', plan: planMarkdownBlock(files[name] || '', policyBlock(args)) }] };
  },
  verify(args = {}) { return { provider: 'codex', writes: false, plan: this.planSetup(args) }; },
  planUninstall(args = {}) { return { provider: 'codex', writes: false, targets: this.planSetup(args).targets }; },
};
