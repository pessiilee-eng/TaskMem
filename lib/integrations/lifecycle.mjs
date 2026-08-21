import { basename, join } from 'node:path';
import { removeManagedRegion, sha256Text, verifyManagedRegion } from '../managed-files.mjs';
import { resolveTaskmemHome } from './config.mjs';
import { legacyPolicyBlock } from './policy.mjs';

const LEGACY_JSON_SHAPES = Object.freeze({
  'claude-session-start-no-timeout-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"' }),
  'claude-session-start-timeout-10-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"', timeout: 10 }),
  'claude-stop-no-timeout-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"' }),
  'claude-stop-timeout-10-v1': Object.freeze({ type: 'command', command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"', timeout: 10 }),
});

const CLAUDE_HOOK_EVENTS = Object.freeze([
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolBatch', 'Stop',
]);
const CLAUDE_LEGACY_IDS = Object.freeze({
  SessionStart: Object.freeze(['claude-session-start-no-timeout-v1', 'claude-session-start-timeout-10-v1', 'claude-session-start-custom-timeout-10-v1']),
  Stop: Object.freeze(['claude-stop-no-timeout-v1', 'claude-stop-timeout-10-v1', 'claude-stop-custom-timeout-10-v1']),
});

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'"'"'`)}'`;
}

function legacyShape(id, args) {
  if (id === 'claude-session-start-custom-timeout-10-v1' || id === 'claude-stop-custom-timeout-10-v1') {
    const adapter = id.includes('session-start') ? 'claude-session-start.sh' : 'claude-stop-check.sh';
    return {
      type: 'command',
      command: `bash ${shellQuote(join(resolveTaskmemHome(args), 'adapters', adapter))}`,
      timeout: 10,
    };
  }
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

function currentDirectory(args, target) {
  const name = basename(target.target);
  const value = args.directories?.[name];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Missing current provider directory snapshot: ${name}`);
  }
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

function assertMarkdownPlan(plan, expected = {
  owner: 'taskmem-core-v3',
  open: '<!-- taskmem-core-v3 -->',
  close: '<!-- /taskmem-core-v3 -->',
}) {
  const locator = plan.locator;
  const base = ['kind', 'owner', 'open', 'close', 'managed_sha256'];
  if (locator?.kind !== 'markdown-block' || locator.managed_sha256 !== plan.managed_sha256
    || locator.owner !== expected.owner || locator.open !== expected.open
    || locator.close !== expected.close) {
    throw new Error('Markdown lifecycle locator provenance is invalid');
  }
  if (plan.action === 'adopt-managed-block') {
    assertExactKeys(locator, base, expected.allowInsertionOnAdopt ? ['insertion'] : [], 'Adopted Markdown locator');
    if (plan.before_sha256 !== plan.after_sha256) throw new Error('Adopted Markdown action phase is invalid');
    if (locator.insertion) {
      assertExactKeys(locator.insertion, ['prefix', 'suffix'], [], 'Adopted Markdown insertion provenance');
      if (typeof locator.insertion.prefix !== 'string' || typeof locator.insertion.suffix !== 'string') {
        throw new Error('Adopted Markdown insertion provenance is invalid');
      }
    }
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

function assertManagedDirectoryPlan(plan) {
  const locator = plan.locator;
  assertExactKeys(locator, ['kind', 'root_mode', 'entries', 'managed_sha256'], [], 'Managed directory locator');
  if (locator.kind !== 'managed-directory' || locator.managed_sha256 !== plan.managed_sha256
    || !Number.isInteger(locator.root_mode) || locator.root_mode < 0 || locator.root_mode > 0o777
    || !Array.isArray(locator.entries) || !locator.entries.length) {
    throw new Error('Managed directory locator provenance is invalid');
  }
  const seen = new Set();
  const records = [];
  for (const entry of locator.entries) {
    const required = entry.type === 'directory' ? ['path', 'type', 'mode'] : ['path', 'type', 'mode', 'sha256'];
    assertExactKeys(entry, required, [], 'Managed directory entry');
    const segments = typeof entry.path === 'string' ? entry.path.split('/') : [];
    if (typeof entry.path !== 'string' || !entry.path || entry.path.startsWith('/') || entry.path.includes('\\')
      || segments.some(segment => !segment || segment === '.' || segment === '..')
      || seen.has(entry.path) || !['file', 'directory'].includes(entry.type)
      || !Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777
      || (entry.type === 'file' && !/^[a-f0-9]{64}$/.test(entry.sha256 || ''))) {
      throw new Error('Managed directory entry provenance is invalid');
    }
    seen.add(entry.path);
    records.push(entry.type === 'directory'
      ? `${entry.path}\0directory\0${entry.mode.toString(8)}\0`
      : `${entry.path}\0file\0${entry.mode.toString(8)}\0${entry.sha256}`);
  }
  if (JSON.stringify([...locator.entries].map(entry => entry.path))
      !== JSON.stringify([...locator.entries].map(entry => entry.path).sort())
    || sha256Text(records.join('\n')) !== plan.managed_sha256) {
    throw new Error('Managed directory inventory provenance is invalid');
  }
  const create = plan.action === 'create-managed-directory'
    && plan.after_sha256 === plan.managed_sha256 && plan.uninstall_sha256 === plan.before_sha256;
  const adopt = plan.action === 'adopt-managed-directory'
    && plan.before_sha256 === plan.after_sha256 && plan.after_sha256 === plan.managed_sha256;
  const remove = plan.action === 'remove-managed-directory'
    && plan.before_sha256 === plan.managed_sha256 && plan.after_sha256 === plan.uninstall_sha256;
  if (!create && !adopt && !remove) {
    throw new Error('Managed directory action provenance is invalid');
  }
}

function assertProviderJsonChild(plan, event, label) {
  assertExactKeys(plan, ['action', 'before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256', 'locator'], [], `${label} child plan`);
  assertBasePlan(plan, `${label} child plan`);
  const locator = plan.locator;
  if (locator?.kind !== 'json-nested-array-entry'
    || JSON.stringify(locator.path) !== JSON.stringify(['hooks', event])
    || JSON.stringify(locator.match) !== JSON.stringify({ matcher: '' })
    || JSON.stringify(locator.nestedPath) !== JSON.stringify(['hooks'])
    || locator.managed_sha256 !== plan.managed_sha256) {
    throw new Error(`${label} child locator provenance is invalid`);
  }
  if (plan.action === 'adopt-managed-json-entry') {
    assertExactKeys(locator, ['kind', 'path', 'match', 'nestedPath', 'managed_sha256'], [], `${label} adopted child locator`);
    if (plan.before_sha256 !== plan.after_sha256) throw new Error(`${label} adopted child action phase is invalid`);
    return;
  }
  if (plan.action !== 'append-managed-json-entry' || plan.before_sha256 === plan.after_sha256
    || plan.uninstall_sha256 !== plan.before_sha256) {
    throw new Error(`${label} child action phase is invalid`);
  }
  const undo = locator.undo;
  if (undo?.kind === 'restore-empty-document') {
    assertExactKeys(undo, ['kind'], [], `${label} empty-document undo`);
  } else {
    assertExactKeys(undo, ['kind', 'offset', 'fragment'], [], `${label} insertion undo`);
    if (undo.kind !== 'remove-inserted-fragment' || !Number.isInteger(undo.offset)
      || undo.offset < 0 || typeof undo.fragment !== 'string' || !undo.fragment) {
      throw new Error(`${label} insertion undo provenance is invalid`);
    }
  }
}

function assertProviderJsonComposite(plan, events, label) {
  const locator = plan.locator;
  assertExactKeys(locator, ['kind', 'entries', 'managed_sha256'], [], `${label} composite locator`);
  if (locator.kind !== 'json-composite' || !Array.isArray(locator.entries)
    || locator.entries.length !== events.length) throw new Error(`${label} composite locator provenance is invalid`);
  locator.entries.forEach((entry, index) => assertProviderJsonChild(entry, events[index], label));
  if (plan.before_sha256 !== locator.entries[0].before_sha256
    || locator.entries.some((entry, index) => index > 0 && locator.entries[index - 1].after_sha256 !== entry.before_sha256)
    || locator.entries.at(-1).after_sha256 !== plan.after_sha256) {
    throw new Error(`${label} composite setup hash chain is invalid`);
  }
  const managedSha = sha256Text(locator.entries.map(entry => entry.managed_sha256).join(':'));
  if (plan.managed_sha256 !== managedSha || locator.managed_sha256 !== managedSha) {
    throw new Error(`${label} composite managed provenance is invalid`);
  }
  const adopted = locator.entries.every(entry => entry.action === 'adopt-managed-json-entry');
  if (adopted
    ? plan.action !== 'adopt-managed-json-entries' || plan.before_sha256 !== plan.after_sha256
    : plan.action !== 'update-managed-json-entries' || plan.before_sha256 === plan.after_sha256) {
    throw new Error(`${label} composite action phase provenance is invalid`);
  }
}

function assertNestedUndo(locator, action, event) {
  const expectedLegacy = CLAUDE_LEGACY_IDS[event];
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
    if (!expectedLegacy || locator.undo.kind !== 'restore-legacy-json' || !expectedLegacy.includes(locator.undo.legacy_id)) {
      throw new Error('Claude legacy undo provenance is invalid');
    }
    return;
  }
  throw new Error('Claude child lifecycle action provenance is invalid');
}

function assertClaudeChild(plan, event) {
  assertExactKeys(plan, ['action', 'before_sha256', 'after_sha256', 'uninstall_sha256', 'managed_sha256', 'locator'], [], 'Claude child plan');
  assertBasePlan(plan, 'Claude child plan');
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
  assertNestedUndo(locator, plan.action, event);
}

function assertClaudeComposite(plan) {
  const locator = plan.locator;
  assertExactKeys(locator, ['kind', 'entries', 'managed_sha256'], [], 'Claude composite locator');
  if (locator.kind !== 'json-composite' || !Array.isArray(locator.entries)) {
    throw new Error('Claude composite locator provenance is invalid');
  }
  const events = locator.entries.length === CLAUDE_HOOK_EVENTS.length
    ? CLAUDE_HOOK_EVENTS
    : locator.entries.length === 2 ? ['SessionStart', 'Stop'] : null;
  if (!events) throw new Error('Claude composite locator provenance is invalid');
  locator.entries.forEach((entry, index) => assertClaudeChild(entry, events[index]));
  const [start] = locator.entries;
  const stop = locator.entries.at(-1);
  if (plan.before_sha256 !== start.before_sha256
    || locator.entries.some((entry, index) => index > 0 && locator.entries[index - 1].after_sha256 !== entry.before_sha256)
    || stop.after_sha256 !== plan.after_sha256) throw new Error('Claude composite setup hash chain is invalid');
  const managedSha = sha256Text(locator.entries.map(entry => entry.managed_sha256).join(':'));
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
  qoder: Object.freeze([
    Object.freeze({ kind: 'json-nested-array-entries', owner: 'taskmem-qoder-hooks' }),
  ]),
  qoder_work: Object.freeze([
    Object.freeze({ kind: 'managed-directory', owner: 'taskmem-qoderwork-skill' }),
    Object.freeze({ kind: 'json-nested-array-entry', owner: 'taskmem-qoderwork-stop-hook' }),
  ]),
});

function assertLifecycleTarget(provider, target, index) {
  const expected = PROVIDER_TARGETS[provider]?.[index];
  if (!expected || target.kind !== expected.kind || target.owner !== expected.owner) {
    throw new Error(`${provider} lifecycle target kind or owner provenance is invalid`);
  }
  assertBasePlan(target.plan, `${provider} lifecycle plan`);
  if (target.kind === 'markdown-block') return assertMarkdownPlan(target.plan);
  if (provider === 'qoder_work' && target.kind === 'managed-directory') return assertManagedDirectoryPlan(target.plan);
  if (provider === 'claude_code' && target.kind === 'json-nested-array-entries') return assertClaudeComposite(target.plan);
  if (provider === 'hermes' && target.kind === 'yaml-hook') return assertYamlPlan(target.plan);
  if (provider === 'qoder' && target.kind === 'json-nested-array-entries') {
    return assertProviderJsonComposite(target.plan, ['SessionStart', 'Stop'], 'Qoder');
  }
  if (provider === 'qoder_work' && target.kind === 'json-nested-array-entry') {
    return assertProviderJsonChild(target.plan, 'Stop', 'QoderWork');
  }
  throw new Error(`${provider} lifecycle target action provenance is invalid`);
}

export function verifyLifecycle(provider, args = {}, { expectedTargets, verifyTarget } = {}) {
  const targets = installedTargets(provider, args, expectedTargets);
  const checks = targets.map((target, index) => {
    if (target.kind === 'managed-directory') {
      const current = currentDirectory(args, target);
      let healthy = false;
      try {
        assertLifecycleTarget(provider, target, index);
        healthy = current.exists === true && current.type === 'directory'
          && current.mode === target.plan.locator.root_mode
          && current.sha256 === target.plan.after_sha256;
      } catch { healthy = false; }
      return {
        target: target.target,
        expected_sha256: target.plan.after_sha256,
        actual_sha256: current.sha256,
        healthy,
      };
    }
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
          const removal = removeManagedRegion(current, target.plan, metadata, { legacyResolver: id => legacyShape(id, args) });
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
    if (target.kind === 'managed-directory') {
      const current = currentDirectory(args, target);
      assertLifecycleTarget(provider, target, index);
      if (current.exists !== true || current.type !== 'directory'
        || current.mode !== target.plan.locator.root_mode || current.sha256 !== target.plan.after_sha256) {
        throw new Error(`Refusing ${provider} uninstall after provider directory drift`);
      }
      return {
        kind: target.kind,
        target: target.target,
        owner: target.owner,
        plan: {
          ...target.plan,
          action: 'remove-managed-directory',
          before_sha256: target.plan.after_sha256,
          after_sha256: target.plan.uninstall_sha256,
        },
      };
    }
    const current = currentText(args, target);
    assertLifecycleTarget(provider, target, index);
    if (sha256Text(current) !== target.plan.after_sha256) throw new Error(`Refusing ${provider} uninstall after provider file drift`);
    let removal;
    if (target.kind === 'yaml-hook') {
      if (typeof removeTarget !== 'function') throw new Error('YAML uninstall requires provider structural removal');
      removal = removeTarget(current, target);
    } else {
      const metadata = { exists: true, type: 'file', mode: 0o600, owner: 0, sha256: sha256Text(current) };
      removal = removeManagedRegion(current, target.plan, metadata, { legacyResolver: id => legacyShape(id, args) });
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
