import { join } from 'node:path';
import { planMarkdownBlock, sha256Text } from '../managed-files.mjs';
import { planLifecycleUninstall, verifyLifecycle } from './lifecycle.mjs';
import { detectProvider, resolveProviderHome, resolveTaskmemHome } from './config.mjs';
import { legacyPolicyBlocks, policyBlock } from './policy.mjs';

function yamlError(message) { throw new Error(`Unsafe YAML: ${message}`); }

function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'"'"'`)}'`;
}

function parseStrictYaml(text) {
  if (/\t/.test(text)) yamlError('tabs are unsupported');
  if (/^\s*(---|\.\.\.|%)/m.test(text)) yamlError('directives are unsupported');
  if (/(^|:\s*)[\[{]|[\]}]\s*$|:\s*[&*!]|^\s*<<:/m.test(text)) yamlError('flow collections, anchors, aliases, and tags are unsupported');
  const lines = text.split(/\r?\n/);
  const nodes = [];
  const stack = [];
  const keysByParent = new Map();
  let previousIndent = 0;
  let previousCanParent = true;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    if (indent % 2 !== 0) yamlError(`ambiguous indentation on line ${lineIndex + 1}`);
    if (indent > previousIndent && (indent !== previousIndent + 2 || !previousCanParent)) yamlError(`ambiguous indentation on line ${lineIndex + 1}`);
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    if (indent > 0 && (!stack.length || stack.at(-1).indent !== indent - 2)) yamlError(`ambiguous indentation on line ${lineIndex + 1}`);
    const trimmed = line.slice(indent);
    const sequence = trimmed.match(/^-\s+([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/);
    const mapping = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/);
    if (!sequence && !mapping) {
      if (!trimmed.startsWith('- ')) yamlError(`unsupported structure on line ${lineIndex + 1}`);
      previousIndent = indent;
      previousCanParent = false;
      continue;
    }
    const parentPath = stack.at(-1)?.path || '$';
    const key = (sequence || mapping)[1];
    const value = (sequence || mapping)[2] || '';
    const itemPath = sequence ? `${parentPath}[${lineIndex}]` : parentPath;
    const scope = sequence ? itemPath : parentPath;
    const seen = keysByParent.get(scope) || new Set();
    if (seen.has(key)) yamlError(`duplicate key ${key}`);
    seen.add(key);
    keysByParent.set(scope, seen);
    const path = `${scope}.${key}`;
    nodes.push({ key, value, indent, lineIndex, parentPath, path, sequence: Boolean(sequence) });
    if (sequence) stack.push({ indent, path: itemPath });
    else if (!value) stack.push({ indent, path });
    previousIndent = indent;
    previousCanParent = Boolean(sequence) || !value;
  }
  return { lines, nodes, newline: text.includes('\r\n') ? '\r\n' : '\n' };
}

function nodeEnd(parsed, node) {
  const next = parsed.nodes.find(candidate => candidate.lineIndex > node.lineIndex && candidate.indent <= node.indent);
  return next?.lineIndex ?? parsed.lines.length - (parsed.lines.at(-1) === '' ? 1 : 0);
}

function isExactYamlHookItem(parsed, commandNode, timeoutNode) {
  if (!timeoutNode) return false;
  const itemPath = commandNode.path.slice(0, commandNode.path.lastIndexOf('.'));
  const fields = parsed.nodes.filter(node => node.parentPath === itemPath && node.indent === commandNode.indent + 2);
  return fields.length === 1 && fields[0] === timeoutNode;
}

function removeYamlHookItem(parsed, commandNode, timeoutNode) {
  const lines = [...parsed.lines];
  lines.splice(timeoutNode.lineIndex, 1);
  lines.splice(commandNode.lineIndex, 1);
  return lines.join(parsed.newline);
}

function quotedCommand(raw) {
  if (!raw.startsWith('"') || !raw.endsWith('"')) yamlError('hook commands must be double-quoted strings');
  try { return JSON.parse(raw); }
  catch { yamlError('hook command quoting is invalid'); }
}

function yamlPlan(action, before, after, managed, locator = {}, uninstall = before) {
  const managedSha = sha256Text(managed);
  return {
    action,
    before_sha256: sha256Text(before),
    after_sha256: sha256Text(after),
    uninstall_sha256: sha256Text(uninstall),
    managed_sha256: managedSha,
    after,
    locator: { kind: 'yaml-hook', event: 'pre_llm_call', managed_sha256: managedSha, ...locator },
  };
}

function insertedYamlUndo(before, after) {
  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const fragment = after.slice(prefix, after.length - suffix);
  if (`${after.slice(0, prefix)}${after.slice(after.length - suffix)}` !== before || !fragment) yamlError('append provenance is not a single insertion');
  return { kind: 'remove-inserted-fragment', offset: prefix, fragment };
}

function appendedYamlPlan(before, after, managed) {
  return yamlPlan('append-managed-yaml-hook', before, after, managed, { undo: insertedYamlUndo(before, after) });
}

function assertYamlHookProvenance(target, command) {
  const managedSha = sha256Text(`command: ${JSON.stringify(command)}\n      timeout: 10`);
  const locator = target?.plan?.locator;
  if (locator?.kind !== 'yaml-hook' || locator?.event !== 'pre_llm_call'
    || locator?.managed_sha256 !== managedSha || target?.plan?.managed_sha256 !== managedSha) {
    throw new Error('Hermes hook provenance does not match the managed command and timeout');
  }
  return managedSha;
}

function hasRootYamlHook(current, command) {
  const parsed = parseStrictYaml(current);
  const hooksNode = parsed.nodes.find(node => node.key === 'hooks' && node.indent === 0 && node.parentPath === '$' && !node.value);
  const preNode = hooksNode && parsed.nodes.find(node => node.key === 'pre_llm_call' && node.indent === 2
    && node.parentPath === hooksNode.path && !node.value);
  if (!preNode) return false;
  const end = nodeEnd(parsed, preNode);
  return parsed.nodes.some(node => {
    if (!node.sequence || node.key !== 'command' || node.indent !== 4
      || node.lineIndex <= preNode.lineIndex || node.lineIndex >= end || quotedCommand(node.value) !== command) return false;
    const itemPath = node.path.slice(0, node.path.lastIndexOf('.'));
    const timeout = parsed.nodes.find(candidate => candidate.key === 'timeout' && candidate.indent === 6
      && candidate.parentPath === itemPath && candidate.value === '10');
    return isExactYamlHookItem(parsed, node, timeout);
  });
}

function yamlHookPlan(currentText, command) {
  const before = currentText || '';
  const parsed = parseStrictYaml(before);
  const commandLiteral = JSON.stringify(command);
  const managed = `command: ${commandLiteral}\n      timeout: 10`;
  const hooks = parsed.nodes.filter(node => node.key === 'hooks' && node.indent === 0 && node.parentPath === '$');
  if (hooks.length > 1) yamlError('duplicate key hooks');
  const hooksNode = hooks[0];
  if (hooksNode?.value) yamlError('hooks must be a mapping container');
  const preNodes = hooksNode
    ? parsed.nodes.filter(node => node.key === 'pre_llm_call' && node.indent === 2 && node.parentPath === hooksNode.path)
    : [];
  if (preNodes.length > 1) yamlError('duplicate key pre_llm_call');
  const preNode = preNodes[0];
  if (preNode?.value) yamlError('pre_llm_call must be a mapping container');
  if (preNode) {
    const end = nodeEnd(parsed, preNode);
    const commandNodes = parsed.nodes.filter(node => node.sequence && node.key === 'command' && node.indent === 4
      && node.lineIndex > preNode.lineIndex && node.lineIndex < end);
    const candidates = commandNodes.map(node => {
      const itemPath = node.path.slice(0, node.path.lastIndexOf('.'));
      const timeout = parsed.nodes.find(candidate => candidate.key === 'timeout' && candidate.indent === 6
        && candidate.parentPath === itemPath);
      return {
        node,
        command: quotedCommand(node.value),
        timeout: timeout?.value,
        timeoutNode: timeout,
        exact: isExactYamlHookItem(parsed, node, timeout),
      };
    });
    const current = candidates.filter(item => item.command === command && item.timeout === '10');
    if (current.some(item => !item.exact)) yamlError('managed hook item may contain only command and timeout');
    if (current.length > 1) yamlError('duplicate managed hook');
    if (current.length === 1) {
      const uninstall = removeYamlHookItem(parsed, current[0].node, current[0].timeoutNode);
      return yamlPlan('adopt-managed-yaml-hook', before, before, managed, {}, uninstall);
    }
    const legacyCommand = '/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs';
    const legacyCommandLine = `    - command: ${JSON.stringify(legacyCommand)}`;
    const legacy = candidates.filter(item => item.command === legacyCommand && item.timeout === '10');
    if (legacy.some(item => !item.exact)) yamlError('legacy hook item may contain only command and timeout');
    if (legacy.length > 1) yamlError('duplicate legacy hook');
    if (legacy.length === 1) {
      if (parsed.lines[legacy[0].node.lineIndex] !== legacyCommandLine) {
        yamlError('legacy hook requires the canonical legacy command line');
      }
      const lines = [...parsed.lines];
      lines[legacy[0].node.lineIndex] = `    - command: ${commandLiteral}`;
      const after = lines.join(parsed.newline);
      return yamlPlan('replace-legacy-managed-yaml-hook', before, after, managed, {
        legacy_managed_sha256: sha256Text(`${legacyCommand}\n      timeout: 10`),
        undo: { kind: 'restore-legacy-yaml', legacy_id: 'hermes-home-hook-v1' },
      });
    }
    if (candidates.some(item => /taskmem/i.test(item.command))) yamlError('conflicting TaskMem hook');
    const lines = [...parsed.lines];
    lines.splice(end, 0, `    - command: ${commandLiteral}`, '      timeout: 10');
    return appendedYamlPlan(before, lines.join(parsed.newline), managed);
  }
  if (hooksNode) {
    const lines = [...parsed.lines];
    lines.splice(nodeEnd(parsed, hooksNode), 0, '  pre_llm_call:', `    - command: ${commandLiteral}`, '      timeout: 10');
    return appendedYamlPlan(before, lines.join(parsed.newline), managed);
  }
  const newline = parsed.newline;
  const separator = before && !before.endsWith(newline) ? newline : '';
  const after = `${before}${separator}hooks:${newline}  pre_llm_call:${newline}    - command: ${commandLiteral}${newline}      timeout: 10${newline}`;
  return appendedYamlPlan(before, after, managed);
}

function removeYamlHook(current, target, command) {
  assertYamlHookProvenance(target, command);
  const locator = target.plan.locator;
  let after;
  if (locator.undo?.kind === 'remove-inserted-fragment') {
    const { offset, fragment } = locator.undo;
    if (current.slice(offset, offset + fragment.length) !== fragment) throw new Error('Hermes insertion provenance differs from current content');
    after = `${current.slice(0, offset)}${current.slice(offset + fragment.length)}`;
  } else {
    const parsed = parseStrictYaml(current);
    const hooksNode = parsed.nodes.find(node => node.key === 'hooks' && node.indent === 0 && node.parentPath === '$');
    const preNode = hooksNode && parsed.nodes.find(node => node.key === 'pre_llm_call' && node.indent === 2 && node.parentPath === hooksNode.path);
    if (!preNode) throw new Error('managed Hermes hook is missing');
    const end = nodeEnd(parsed, preNode);
    const commandNode = parsed.nodes.find(node => node.sequence && node.key === 'command' && node.indent === 4
      && node.lineIndex > preNode.lineIndex && node.lineIndex < end && quotedCommand(node.value) === command);
    if (!commandNode) throw new Error('managed Hermes hook is missing');
    const itemPath = commandNode.path.slice(0, commandNode.path.lastIndexOf('.'));
    const timeoutNode = parsed.nodes.find(node => node.key === 'timeout' && node.indent === 6 && node.parentPath === itemPath && node.value === '10');
    if (!timeoutNode) throw new Error('managed Hermes timeout is missing');
    if (!isExactYamlHookItem(parsed, commandNode, timeoutNode)) throw new Error('managed Hermes hook item may contain only command and timeout');
    if (locator.undo?.kind === 'restore-legacy-yaml') {
      if (locator.undo.legacy_id !== 'hermes-home-hook-v1') throw new Error('recognized Hermes legacy shape is unavailable');
      const lines = [...parsed.lines];
      lines[commandNode.lineIndex] = '    - command: "/usr/bin/env node $HOME/.taskmem/adapters/hermes-first-turn.mjs"';
      after = lines.join(parsed.newline);
    } else {
      after = removeYamlHookItem(parsed, commandNode, timeoutNode);
    }
  }
  if (hasRootYamlHook(after, command)) throw new Error('Managed Hermes hook remains after structural undo');
  return {
    action: locator.undo?.kind === 'restore-legacy-yaml' ? 'restore-legacy-managed-yaml-hook' : 'remove-managed-yaml-hook',
    before_sha256: sha256Text(current),
    after_sha256: sha256Text(after),
    managed_sha256: target.plan.managed_sha256,
    after,
    locator,
  };
}

function verifyYamlHook(current, target, command) {
  assertYamlHookProvenance(target, command);
  const parsed = parseStrictYaml(current);
  const hooksNode = parsed.nodes.find(node => node.key === 'hooks' && node.indent === 0 && node.parentPath === '$' && !node.value);
  const preNode = hooksNode && parsed.nodes.find(node => node.key === 'pre_llm_call' && node.indent === 2 && node.parentPath === hooksNode.path && !node.value);
  if (!preNode) return false;
  const end = nodeEnd(parsed, preNode);
  const commandNode = parsed.nodes.find(node => node.sequence && node.key === 'command' && node.indent === 4
    && node.lineIndex > preNode.lineIndex && node.lineIndex < end && quotedCommand(node.value) === command);
  if (!commandNode) return false;
  const itemPath = commandNode.path.slice(0, commandNode.path.lastIndexOf('.'));
  const timeoutNode = parsed.nodes.find(node => node.key === 'timeout' && node.indent === 6 && node.parentPath === itemPath && node.value === '10');
  if (!timeoutNode) return false;
  try {
    const removal = removeYamlHook(current, target, command);
    return removal.after_sha256 === target.plan.uninstall_sha256;
  } catch { return false; }
}

function hermesTargets(args) {
  const home = resolveProviderHome(args, { explicitKey: 'hermesHome', envKey: 'HERMES_HOME', directory: '.hermes' });
  return [join(home, 'SOUL.md'), join(home, 'config.yaml')];
}

const hermesPolicy = args => policyBlock(args, { adapter: 'hermes.mjs', provider: 'hermes', recommendedController: 'hermes' });

function consentState(args, command) {
  let consentText = args.consentText;
  if (args.consentSnapshots !== undefined) {
    if (!Array.isArray(args.consentSnapshots) || args.consentSnapshots.length !== 2
      || args.consentSnapshots[0] !== args.consentSnapshots[1]) return 'consent_state_unverified';
    [consentText] = args.consentSnapshots;
  }
  if (consentText === undefined) return 'configured_pending_consent';
  try {
    const value = JSON.parse(consentText);
    return value?.event === 'pre_llm_call' && value?.command === command ? 'healthy' : 'configured_pending_consent';
  } catch { return 'consent_state_unverified'; }
}

export const hermesIntegration = {
  id: 'hermes',
  detect(args = {}) { return { id: 'hermes', ...detectProvider(args, { explicitKey: 'hermesHome', envKey: 'HERMES_HOME', directory: '.hermes', executable: 'hermes' }) }; },
  planSetup(args = {}) {
    const home = resolveProviderHome(args, { explicitKey: 'hermesHome', envKey: 'HERMES_HOME', directory: '.hermes' });
    const taskmemHome = resolveTaskmemHome(args);
    const command = `/usr/bin/env node ${shellQuote(join(taskmemHome, 'adapters', 'hermes-first-turn.mjs'))}`;
    const files = args.files || {};
    const soulBefore = files['SOUL.md'] || '';
    const yamlBefore = files['config.yaml'] || '';
    return {
      provider: 'hermes',
      operation: 'setup',
      writes: false,
      requires_provider_consent: true,
      provider_consent_notice: 'Hermes requires its own first-use approval for this exact command; TaskMem confirmation does not grant provider consent.',
      targets: [
      { kind: 'markdown-block', target: join(home, 'SOUL.md'), owner: 'taskmem-core-v3', plan: planMarkdownBlock(soulBefore, hermesPolicy(args), { legacyBlocks: legacyPolicyBlocks }) },
      { kind: 'yaml-hook', target: join(home, 'config.yaml'), owner: 'taskmem-hermes-pre-llm-call', plan: yamlHookPlan(yamlBefore, command) },
      ],
    };
  },
  verify(args = {}) {
    const taskmemHome = resolveTaskmemHome(args);
    const command = `/usr/bin/env node ${shellQuote(join(taskmemHome, 'adapters', 'hermes-first-turn.mjs'))}`;
    const consent = consentState(args, command);
    if (!args.installedPlan) return { provider: 'hermes', operation: 'verify', writes: false, status: 'provenance_unverified', consent_state: consent, targets: [] };
    const lifecycle = verifyLifecycle('hermes', args, {
      expectedTargets: hermesTargets(args),
      verifyTarget: (current, target) => verifyYamlHook(current, target, command),
    });
    return { ...lifecycle, status: lifecycle.status === 'healthy' ? consent : lifecycle.status, consent_state: consent };
  },
  planUninstall(args = {}) {
    const taskmemHome = resolveTaskmemHome(args);
    const command = `/usr/bin/env node ${shellQuote(join(taskmemHome, 'adapters', 'hermes-first-turn.mjs'))}`;
    return {
      ...planLifecycleUninstall('hermes', args, {
        expectedTargets: hermesTargets(args),
        removeTarget: (current, target) => removeYamlHook(current, target, command),
      }),
      provider_native_revocation_guidance: 'Revoke any residual approval through Hermes provider-native consent controls; TaskMem does not edit the allowlist.',
    };
  },
};
