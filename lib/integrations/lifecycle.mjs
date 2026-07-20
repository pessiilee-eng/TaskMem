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

function assertDigest(value, label) {
  if (!/^[a-f0-9]{64}$/.test(value || '')) throw new Error(`${label} is incomplete`);
}

function assertExactKeys(value, required, optional, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} is not canonical`);
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  if (required.some(key => !Object.hasOwn(value, key)) || keys.some(key => !allowed.has(key))) {
    throw new Error(`${label} is not canonical`);
  }
}

function assertBasePlan(plan, label) {
  if (!plan || typeof plan !== 'object') throw new Error(`${label} is incomplete`);
  for (const key of ['before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256']) {
    assertDigest(plan[key], `${label} ${key}`);
  }
  if (typeof plan.action !== 'string' || !plan.action || !plan.locator) throw new Error(`${label} is incomplete`);
}

function assertMarkdownPlan(plan) {
  const locator = plan.locator;
  const base = ['kind', 'owner', 'open', 'close', 'managed_sha256'];
  if (locator?.kind !== 'markdown-block' || locator.managed_sha256 !== plan.managed_sha256
    || locator.owner !== 'taskmem-core-v3' || locator.open !== '<!-- taskmem-core-v3 -->'
    || locator.close !== '<!-- /taskmem-core-v3 -->') {
    throw new Error('Markdown lifecycle locator provenance is invalid');
  }
  if (plan.action === 'adopt-managed-block') {
    assertExactKeys(locator, base, [], 'Adopted Markdown locator');
    if (plan.before_sha256 !== plan.after_sha256) throw new Error('Adopted Markdown action phase is invalid');
    return;
  }
  if (plan.before_sha256 === plan.after_sha256 || plan.uninstall_sha256 !== plan.before_sha256) {
    throw new Error('Non-adopted Markdown action phase is invalid');
  }
  if (plan.action === 'append-managed-block') {
    assertExactKeys(locator, base, ['insertion'], 'Appended Markdown locator');
    assertExactKeys(locator.insertion, ['prefix', 'suffix'], [], 'Markdown insertion provenance');
    if (typeof locator.insertion.prefix !== 'string' || typeof locator.insertion.suffix !== 'string') {
      throw new Error('Markdown insertion provenance is invalid');
    }
    return;
  }
  if (plan.action === 'replace-legacy-managed-block') {
    assertExactKeys(locator, base, ['legacy_label', 'legacy_managed_sha256'], 'Legacy Markdown locator');
    if (typeof locator.legacy_label !== 'string' || !locator.legacy_label) throw new Error('Legacy Markdown locator provenance is invalid');
    assertDigest(locator.legacy_managed_sha256, 'Legacy Markdown locator digest');
    return;
  }
  throw new Error('Markdown lifecycle action provenance is invalid');
}

function assertNestedUndo(locator, action, index) {
  const expectedLegacy = index === 0 ? 'claude-session-start-no-timeout-v1' : 'claude-stop-no-timeout-v1';
  const base = ['kind', 'path', 'match', 'nestedPath', 'managed_sha256'];
  if (action === 'adopt-managed-json-entry') {
    assertExactKeys(locator, base, [], 'Adopted Claude child locator');
    return;
  }
  if (action === 'append-managed-json-entry') {
    assertExactKeys(locator, base, ['undo'], 'Appended Claude child locator');
    const undo = locator.undo;
    if (undo?.kind === 'restore-empty-document') assertExactKeys(undo, ['kind'], [], 'Claude empty-document undo');
    else if (undo?.kind === 'remove-inserted-fragment') {
      assertExactKeys(undo, ['kind', 'offset', 'fragment'], [], 'Claude insertion undo');
      if (!Number.isInteger(undo.offset) || undo.offset < 0 || typeof undo.fragment !== 'string' || !undo.fragment) {
        throw new Error('Claude insertion undo provenance is invalid');
      }
    } else throw new Error('Claude appended child undo provenance is invalid');
    return;
  }
  if (action === 'replace-legacy-managed-json-entry') {
    assertExactKeys(locator, base, ['legacy_managed_sha256', 'undo'], 'Legacy Claude child locator');
    assertDigest(locator.legacy_managed_sha256, 'Legacy Claude child locator digest');
    assertExactKeys(locator.undo, ['kind', 'legacy_id'], [], 'Claude legacy undo');
    if (locator.undo.kind !== 'restore-legacy-json' || locator.undo.legacy_id !== expectedLegacy) {
      throw new Error('Claude legacy undo provenance is invalid');
    }
    return;
  }
  throw new Error('Claude child lifecycle action provenance is invalid');
}

function assertClaudeChild(plan, index) {
  assertExactKeys(plan, ['action', 'before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256', 'locator'], [], 'Claude child plan');
  assertBasePlan(plan, 'Claude child plan');
  const event = index === 0 ? 'SessionStart' : 'Stop';
  const locator = plan.locator;
  if (locator?.kind !== 'json-nested-array-entry' || JSON.stringify(locator.path) !== JSON.stringify(['hooks', event])
    || JSON.stringify(locator.match) !== JSON.stringify({ matcher: '' }) || JSON.stringify(locator.nestedPath) !== JSON.stringify(['hooks'])
    || locator.managed_sha256 !== plan.managed_sha256) {
    throw new Error('Claude child locator provenance is invalid');
  }
  const adopted = plan.action === 'adopt-managed-json-entry';
  if (adopted ? plan.before_sha256 !== plan.after_sha256
    : plan.before_sha256 === plan.after_sha256 || plan.uninstall_sha256 !== plan.before_sha256) {
    throw new Error('Claude child action phase provenance is invalid');
  }
  assertNestedUndo(locator, plan.action, index);
}

function assertClaudeComposite(plan) {
  const locator = plan.locator;
  assertExactKeys(locator, ['kind', 'entries', 'managed_sha256'], [], 'Claude composite locator');
  if (locator.kind !== 'json-composite' || !Array.isArray(locator.entries) || locator.entries.length !== 2) {
    throw new Error('Claude composite locator provenance is invalid');
  }
  locator.entries.forEach(assertClaudeChild);
  const [start, stop] = locator.entries;
  if (plan.before_sha256 !== start.before_sha256 || start.after_sha256 !== stop.before_sha256
    || stop.after_sha256 !== plan.after_sha256) throw new Error('Claude composite setup hash chain is invalid');
  const managedSha = sha256Text(`${start.managed_sha256}:${stop.managed_sha256}`);
  if (plan.managed_sha256 !== managedSha || locator.managed_sha256 !== managedSha) {
    throw new Error('Claude composite managed provenance is invalid');
  }
  const allAdopted = locator.entries.every(entry => entry.action === 'adopt-managed-json-entry');
  if (allAdopted) {
    if (plan.action !== 'adopt-managed-json-entries' || plan.before_sha256 !== plan.after_sha256) {
      throw new Error('Claude adopted composite action phase is invalid');
    }
  } else if (plan.action !== 'update-managed-json-entries' || plan.before_sha256 === plan.after_sha256) {
    throw new Error('Claude updated composite action phase is invalid');
  }
}

function assertYamlPlan(plan) {
  const locator = plan.locator;
  const base = ['kind', 'event', 'managed_sha256'];
  if (locator?.kind !== 'yaml-hook' || locator.event !== 'pre_llm_call' || locator.managed_sha256 !== plan.managed_sha256) {
    throw new Error('Hermes lifecycle locator provenance is invalid');
  }
  if (plan.action === 'adopt-managed-yaml-hook') {
    assertExactKeys(locator, base, [], 'Adopted Hermes locator');
    if (plan.before_sha256 !== plan.after_sha256) throw new Error('Adopted Hermes action phase is invalid');
    return;
  }
  if (plan.before_sha256 === plan.after_sha256 || plan.uninstall_sha256 !== plan.before_sha256) {
    throw new Error('Non-adopted Hermes action phase is invalid');
  }
  if (plan.action === 'append-managed-yaml-hook') {
    assertExactKeys(locator, base, ['undo'], 'Appended Hermes locator');
    assertExactKeys(locator.undo, ['kind', 'offset', 'fragment'], [], 'Hermes insertion undo');
    if (locator.undo.kind !== 'remove-inserted-fragment' || !Number.isInteger(locator.undo.offset)
      || locator.undo.offset < 0 || typeof locator.undo.fragment !== 'string' || !locator.undo.fragment) {
      throw new Error('Hermes insertion undo provenance is invalid');
    }
    return;
  }
  if (plan.action === 'replace-legacy-managed-yaml-hook') {
    assertExactKeys(locator, base, ['legacy_managed_sha256', 'undo'], 'Legacy Hermes locator');
    assertDigest(locator.legacy_managed_sha256, 'Legacy Hermes locator digest');
    assertExactKeys(locator.undo, ['kind', 'legacy_id'], [], 'Hermes legacy undo');
    if (locator.undo.kind !== 'restore-legacy-yaml' || locator.undo.legacy_id !== 'hermes-home-hook-v1') {
      throw new Error('Hermes legacy undo provenance is invalid');
    }
    return;
  }
  throw new Error('Hermes lifecycle action provenance is invalid');
}

const PROVIDER_TARGETS = Object.freeze({
  codex: Object.freeze([
    Object.freeze({ kind: 'markdown-block', owner: 'taskmem-core-v3' }),
  ]),
  claude_code: Object.freeze([
    Object.freeze({ kind: 'markdown-block', owner: 'taskmem-core-v3' }),
    Object.freeze({ kind: 'json-nested-array-entries', owner: 'taskmem-claude-hooks' }),
  ]),
  hermes: Object.freeze([
    Object.freeze({ kind: 'markdown-block', owner: 'taskmem-core-v3' }),
    Object.freeze({ kind: 'yaml-hook', owner: 'taskmem-hermes-pre-llm-call' }),
  ]),
});

function assertLifecycleTarget(provider, target, index) {
  const expected = PROVIDER_TARGETS[provider]?.[index];
  if (!expected || target.kind !== expected.kind || target.owner !== expected.owner) {
    throw new Error(`${provider} lifecycle target kind or owner provenance is invalid`);
  }
  assertBasePlan(target.plan, `${provider} lifecycle plan`);
  if (target.kind === 'markdown-block') return assertMarkdownPlan(target.plan);
  if (provider === 'claude_code' && target.kind === 'json-nested-array-entries') return assertClaudeComposite(target.plan);
  if (provider === 'hermes' && target.kind === 'yaml-hook') return assertYamlPlan(target.plan);
  throw new Error(`${provider} lifecycle target action provenance is invalid`);
}

export function verifyLifecycle(provider, args = {}, { expectedTargets, verifyTarget } = {}) {
  const targets = installedTargets(provider, args, expectedTargets);
  const checks = targets.map((target, index) => {
    const current = currentText(args, target);
    const actual = sha256Text(current);
    let structureHealthy = false;
    if (actual === target.plan.after_sha256) {
      try {
        assertLifecycleTarget(provider, target, index);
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
  const targets = installedTargets(provider, args, expectedTargets).map((target, index) => {
    const current = currentText(args, target);
    assertLifecycleTarget(provider, target, index);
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
