import { readFileSync } from 'node:fs';
import { renderAgentPolicy } from '../core.mjs';
import { resolveTaskmemHome } from './config.mjs';

const registry = JSON.parse(readFileSync(new URL('../../templates/integrations/legacy-block-digests.json', import.meta.url), 'utf8'));

export const legacyPolicyBlocks = Object.freeze(registry.blocks.map(entry => Object.freeze({
  label: entry.label,
  sha256: entry.sha256,
  semantic_clause_ids: Object.freeze([...entry.semantic_clause_ids]),
})));

export function policyBlock(args, { adapter, provider, recommendedController }) {
  const home = resolveTaskmemHome(args);
  const policy = renderAgentPolicy({
    launcher: args.launcher,
    adapterCommand: `/usr/bin/env node ${home}/adapters/${adapter} resume`,
    projectParent: args.projectParent,
    provider,
    recommendedController,
  });
  return {
    owner: 'taskmem-core-v3',
    open: policy.open,
    close: policy.close,
    content: policy.content,
    clauseIds: policy.clauseIds,
  };
}
