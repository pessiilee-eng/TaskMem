import { join } from 'node:path';
import { renderAgentPolicy } from '../core.mjs';
import { planJsonNestedArrayEntry, planMarkdownBlock } from '../managed-files.mjs';

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function handler(taskmemHome, adapter) {
  const command = taskmemHome === '/home/dev/.taskmem'
    ? `bash "$HOME/.taskmem/adapters/${adapter}"`
    : `bash ${shellQuote(join(taskmemHome, 'adapters', adapter))}`;
  return { type: 'command', command, timeout: 10 };
}

function legacyHandler(adapter) {
  return { type: 'command', command: `bash "$HOME/.taskmem/adapters/${adapter}"` };
}

function policyBlock(args) {
  const home = args.taskmemHome || '/home/dev/.taskmem';
  const policy = renderAgentPolicy({
    launcher: args.launcher, adapterCommand: `/usr/bin/env node ${home}/adapters/claude.mjs resume`, projectParent: args.projectParent,
    provider: 'claude_code', recommendedController: 'claude_code',
  });
  return { owner: 'taskmem-core-v3', open: policy.open, close: policy.close, content: policy.content };
}

function hookPlan(settings, event, handlerValue, legacyValue) {
  return planJsonNestedArrayEntry(settings, {
    path: ['hooks', event], match: { matcher: '' }, nestedPath: ['hooks'],
  }, handlerValue, { legacyValues: [legacyValue] });
}

export const claudeCodeIntegration = {
  id: 'claude_code',
  detect(args = {}) { return { id: 'claude_code', detected: Boolean(args.claudeHome || args.exists?.(args.defaultHome || '')) }; },
  planSetup(args = {}) {
    const home = args.claudeHome || '/home/dev/.claude';
    const files = args.files || {};
    const taskmemHome = args.taskmemHome || '/home/dev/.taskmem';
    const settings = files['settings.json'] || '{}';
    const start = handler(taskmemHome, 'claude-session-start.sh');
    const stop = handler(taskmemHome, 'claude-stop-check.sh');
    const startPlan = hookPlan(settings, 'SessionStart', start, legacyHandler('claude-session-start.sh'));
    const stopPlan = hookPlan(startPlan.after, 'Stop', stop, legacyHandler('claude-stop-check.sh'));
    return {
      provider: 'claude_code', writes: false,
      targets: [
        { kind: 'markdown-block', target: join(home, 'CLAUDE.md'), owner: 'taskmem-core-v3', plan: planMarkdownBlock(files['CLAUDE.md'] || '', policyBlock(args)) },
        { kind: 'json-nested-array-entry', target: join(home, 'settings.json'), owner: 'taskmem-claude-session-start', plan: startPlan },
        { kind: 'json-nested-array-entry', target: join(home, 'settings.json'), owner: 'taskmem-claude-stop', plan: stopPlan },
      ],
    };
  },
  verify(args = {}) { return { provider: 'claude_code', writes: false, plan: this.planSetup(args) }; },
  planUninstall(args = {}) { return { provider: 'claude_code', writes: false, targets: this.planSetup(args).targets }; },
};
