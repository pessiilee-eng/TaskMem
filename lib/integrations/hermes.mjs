import { join } from 'node:path';
import { renderAgentPolicy } from '../core.mjs';
import { planMarkdownBlock, sha256Text } from '../managed-files.mjs';

function yamlError(message) { throw new Error(`Unsafe YAML: ${message}`); }

function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'"'"'`)}'`;
}

function assertStrictYaml(text) {
  if (!text) return;
  if (/\t/.test(text)) yamlError('tabs are unsupported');
  if (/^\s*(---|\.\.\.|%)/m.test(text)) yamlError('directives are unsupported');
  if (/[{}\[\],&*!]/.test(text) || /(^|\s)\*[A-Za-z0-9_-]+/.test(text)) yamlError('flow collections, anchors, and aliases are unsupported');
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^(\s*)([A-Za-z_][A-Za-z0-9_-]*):/);
    if (!match) continue;
    const key = `${match[1].length}:${match[2]}`;
    if (seen.has(key)) yamlError(`duplicate key ${match[2]}`);
    seen.add(key);
  }
}

function yamlHookPlan(currentText, command) {
  const before = currentText || '';
  assertStrictYaml(before);
  const managed = `command: "${command}"\n      timeout: 10`;
  const exact = new RegExp(`^\\s*- command: "${command.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}"\\r?\\n\\s+timeout: 10\\s*$`, 'm');
  if (exact.test(before)) return { action: 'adopt-managed-yaml-hook', before_sha256: sha256Text(before), after_sha256: sha256Text(before), managed_sha256: sha256Text(managed), after: before, locator: { kind: 'yaml-hook', event: 'pre_llm_call', managed_sha256: sha256Text(managed) } };
  if (/taskmem/i.test(before)) yamlError('conflicting TaskMem hook');
  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  const hook = `hooks:${newline}  pre_llm_call:${newline}    - ${managed.replace(/\n/g, newline)}${newline}`;
  if (/^hooks:/m.test(before)) {
    if (/^  pre_llm_call:/m.test(before)) yamlError('existing pre_llm_call requires manual merge');
    const lines = before.split(/\r?\n/);
    const hooksIndex = lines.findIndex(line => line === 'hooks:');
    const end = lines.findIndex((line, index) => index > hooksIndex && line && !line.startsWith(' '));
    const insertion = end < 0 ? lines.length - (lines.at(-1) === '' ? 1 : 0) : end;
    lines.splice(insertion, 0, '  pre_llm_call:', `    - ${managed.split('\n')[0]}`, '      timeout: 10');
    const after = lines.join(newline);
    return { action: 'append-managed-yaml-hook', before_sha256: sha256Text(before), after_sha256: sha256Text(after), managed_sha256: sha256Text(managed), after, locator: { kind: 'yaml-hook', event: 'pre_llm_call', managed_sha256: sha256Text(managed) } };
  }
  const separator = before && !before.endsWith(newline) ? newline : '';
  const after = `${before}${separator}${hook}`;
  return { action: 'append-managed-yaml-hook', before_sha256: sha256Text(before), after_sha256: sha256Text(after), managed_sha256: sha256Text(managed), after, locator: { kind: 'yaml-hook', event: 'pre_llm_call', managed_sha256: sha256Text(managed) } };
}

function policyBlock(args) {
  const home = args.taskmemHome || '/home/dev/.taskmem';
  const policy = renderAgentPolicy({ launcher: args.launcher, adapterCommand: `/usr/bin/env node ${home}/adapters/hermes.mjs resume`, projectParent: args.projectParent, provider: 'hermes', recommendedController: 'hermes' });
  return { owner: 'taskmem-core-v3', open: policy.open, close: policy.close, content: policy.content };
}

function consentState(args, command) {
  if (args.consentText === undefined) return 'configured_pending_consent';
  try {
    const value = JSON.parse(args.consentText);
    return value?.event === 'pre_llm_call' && value?.command === command ? 'healthy' : 'configured_pending_consent';
  } catch { return 'consent_state_unverified'; }
}

export const hermesIntegration = {
  id: 'hermes',
  detect(args = {}) { return { id: 'hermes', detected: Boolean(args.hermesHome || args.exists?.(args.defaultHome || '')) }; },
  planSetup(args = {}) {
    const home = args.hermesHome || '/home/dev/.hermes';
    const taskmemHome = args.taskmemHome || '/home/dev/.taskmem';
    const command = `/usr/bin/env node ${shellQuote(join(taskmemHome, 'adapters', 'hermes-first-turn.mjs'))}`;
    const files = args.files || {};
    return { provider: 'hermes', writes: false, requires_provider_consent: true, targets: [
      { kind: 'markdown-block', target: join(home, 'SOUL.md'), owner: 'taskmem-core-v3', plan: planMarkdownBlock(files['SOUL.md'] || '', policyBlock(args)) },
      { kind: 'yaml-hook', target: join(home, 'config.yaml'), owner: 'taskmem-hermes-pre-llm-call', plan: yamlHookPlan(files['config.yaml'] || '', command) },
    ] };
  },
  verify(args = {}) {
    const taskmemHome = args.taskmemHome || '/home/dev/.taskmem';
    const command = `/usr/bin/env node ${shellQuote(join(taskmemHome, 'adapters', 'hermes-first-turn.mjs'))}`;
    return { provider: 'hermes', writes: false, consent_state: consentState(args, command), plan: this.planSetup(args) };
  },
  planUninstall(args = {}) { return { provider: 'hermes', writes: false, targets: this.planSetup(args).targets, provider_native_revocation_guidance: true }; },
};
