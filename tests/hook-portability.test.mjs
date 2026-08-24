import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { checkpoint, handoff, initializeProject, resumeProject } from '../lib/core.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function project(name = 'Portable Hooks', controller = 'claude_code') {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-hook-portability-'));
  const root = join(parent, 'project with spaces');
  mkdirSync(root);
  initializeProject({
    root, 'project-name': name, goal: 'Keep hook data portable and bounded',
    'agent-mode': 'single', controller, stage: 'verification', 'next-step': 'Read the recovery envelope',
  });
  return { parent, root, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

function portableRuntime(parent) {
  const runtime = join(parent, 'installed runtime with spaces');
  mkdirSync(runtime);
  cpSync(join(packageRoot, 'adapters'), join(runtime, 'adapters'), { recursive: true });
  cpSync(join(packageRoot, 'lib'), join(runtime, 'lib'), { recursive: true });
  return runtime;
}

function shell(runtime, name, options = {}) {
  return spawnSync('/bin/sh', [join(runtime, 'adapters', `${name}.sh`)], {
    encoding: 'utf8',
    cwd: options.cwd,
    env: { ...process.env, TASKMEM_HOME: runtime, ...(options.env || {}) },
    input: options.input,
    timeout: 2_000,
  });
}

function hermes(root, sessionId, env = {}) {
  const payload = sessionId === undefined ? { cwd: root } : { session_id: sessionId, cwd: root };
  return spawnSync(process.execPath, [join(packageRoot, 'adapters', 'hermes-first-turn.mjs')], {
    encoding: 'utf8', input: JSON.stringify(payload), env: { ...process.env, ...env }, timeout: 2_000,
  });
}

function nodeHook(name, { cwd, input, env = {} }) {
  return spawnSync(process.execPath, [join(packageRoot, 'adapters', `${name}.mjs`)], {
    encoding: 'utf8', cwd, input: JSON.stringify(input), env: { ...process.env, ...env }, timeout: 2_000,
  });
}

function nodeHookAsync(name, { cwd, input, env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(packageRoot, 'adapters', `${name}.mjs`)], {
      cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
    child.stdin.end(JSON.stringify(input));
  });
}

test('Claude shell hooks are stable two-line launchers for adjacent Node entrypoints', () => {
  for (const name of [
    'claude-session-start', 'claude-user-prompt', 'claude-pre-tool-use', 'claude-post-tool-batch', 'claude-stop-check',
  ]) {
    const wrapper = readFileSync(join(packageRoot, 'adapters', `${name}.sh`), 'utf8');
    assert.equal(wrapper, `#!/bin/sh\nexec /usr/bin/env node "\${0%.sh}.mjs"\n`);
    assert.equal(existsSync(join(packageRoot, 'adapters', `${name}.mjs`)), true);
  }
});

test('Claude context gate propagates accepted decisions and blocks substantive tools until required ranges are read', async () => {
  const fx = project('Claude Context Gate', 'claude_code');
  try {
    const contextPath = join(fx.root, 'docs', 'approved.md');
    mkdirSync(dirname(contextPath), { recursive: true });
    writeFileSync(contextPath, '# Approved\nDecision one\nDecision two\nVerification\n');
    const initial = resumeProject(fx.root);
    handoff({
      root: fx.root,
      held: initial.updated_at,
      module: 'M1-app',
      'task-id': 'T-context',
      title: 'Implement approved design',
      goal: 'Use the accepted project decision before editing',
      'agent-mode': 'single',
      controller: 'claude_code',
      stage: 'implementation',
      'next-step': 'Read the approved context',
      'source-session': 'test://claude-context-gate',
      verification: 'node --test tests/hook-portability.test.mjs',
      'decisions-json': JSON.stringify([
        { id: 'D-approved', summary: 'Use the approved project design', status: 'accepted', artifacts: ['docs/approved.md'] },
      ]),
      'required-context-json': JSON.stringify([
        { path: 'docs/approved.md', mode: 'lines', start_line: 2, end_line: 4, description: 'Approved implementation details' },
      ]),
      agent: 'claude_code',
    });
    const gateDir = join(fx.parent, 'context-gates');
    const common = { cwd: fx.root, session_id: 'session-context-gate' };
    const prompt = nodeHook('claude-user-prompt', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Implement the task' },
    });
    assert.equal(prompt.status, 0, prompt.stderr || prompt.stdout);
    const injected = JSON.parse(prompt.stdout);
    const context = JSON.parse(injected.hookSpecificOutput.additionalContext);
    assert.equal(context.kind, 'taskmem.required-context');
    assert.equal(context.accepted_decisions[0].id, 'D-approved');
    assert.equal(context.required_reads[0].path, 'docs/approved.md');
    const gateFile = join(gateDir, readdirSync(gateDir)[0]);

    writeFileSync(gateFile, '{}\n');
    const corruptGate = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(JSON.parse(corruptGate.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(JSON.parse(corruptGate.stdout).hookSpecificOutput.permissionDecisionReason, /private runtime state/i);
    const repaired = nodeHook('claude-user-prompt', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Continue after repairing the receipt' },
    });
    assert.equal(repaired.status, 0, repaired.stderr || repaired.stdout);

    const customMainRead = nodeHook('claude-post-tool-batch', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PostToolBatch', agent_type: 'reviewer',
        tool_calls: [{
          tool_name: 'Read', tool_input: { file_path: contextPath, offset: 2, limit: 1 },
          tool_response: '     2\t Decision one',
        }],
      },
    });
    assert.equal(customMainRead.status, 0, customMainRead.stderr || customMainRead.stdout);
    assert.deepEqual(JSON.parse(readFileSync(gateFile, 'utf8')).coverage['docs/approved.md'].spans, [[2, 2]]);
    const resetAfterCustomMain = JSON.parse(readFileSync(gateFile, 'utf8'));
    resetAfterCustomMain.coverage = {};
    writeFileSync(gateFile, `${JSON.stringify(resetAfterCustomMain, null, 2)}\n`);

    const subagentRead = nodeHook('claude-post-tool-batch', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PostToolBatch', agent_id: 'background-agent', agent_type: 'Explore',
        tool_calls: [{
          tool_name: 'Read', tool_input: { file_path: contextPath },
          tool_response: '     2\t Decision one\n     3\t Decision two\n     4\t Verification',
        }],
      },
    });
    assert.equal(subagentRead.status, 0, subagentRead.stderr || subagentRead.stdout);
    assert.deepEqual(JSON.parse(readFileSync(gateFile, 'utf8')).coverage, {});

    const subagentTool = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') },
      },
    });
    assert.equal(subagentTool.status, 0, subagentTool.stderr || subagentTool.stdout);
    assert.equal(subagentTool.stdout, '');
    const subagentMapRead = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Read', tool_input: { file_path: join(fx.root, '.taskmem', 'PROJECT_MAP.json') },
      },
    });
    assert.equal(JSON.parse(subagentMapRead.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(JSON.parse(subagentMapRead.stdout).hookSpecificOutput.permissionDecisionReason, /controller-owned/i);
    const subagentBashRead = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Bash', tool_input: { command: 'cat .taskmem/modules/M1-app/tasks/T-context.md' },
      },
    });
    assert.equal(JSON.parse(subagentBashRead.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const subagentCheckpoint = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Bash', tool_input: { command: `${process.execPath} ${join(packageRoot, 'bin', 'taskmem.mjs')} checkpoint --root .` },
      },
    });
    assert.equal(JSON.parse(subagentCheckpoint.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const subagentQualifiedResume = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Bash', tool_input: { command: 'node ./bin/taskmem.mjs resume --root .' },
      },
    });
    assert.equal(JSON.parse(subagentQualifiedResume.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const subagentSpecializedLog = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Bash', tool_input: { command: '/usr/bin/node ./bin/taskmem-log.mjs --root .' },
      },
    });
    assert.equal(JSON.parse(subagentSpecializedLog.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const ordinaryStateRead = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Read', tool_input: { file_path: join(fx.root, 'docs', 'STATE.md') },
      },
    });
    assert.equal(ordinaryStateRead.stdout, '');
    const ordinaryMapCommand = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PreToolUse', agent_id: 'background-agent', agent_type: 'Explore',
        tool_name: 'Bash', tool_input: { command: 'cat docs/PROJECT_MAP.json' },
      },
    });
    assert.equal(ordinaryMapCommand.stdout, '');

    const beforeRead = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(beforeRead.status, 0, beforeRead.stderr || beforeRead.stdout);
    assert.equal(JSON.parse(beforeRead.stdout).hookSpecificOutput.permissionDecision, 'deny');

    const partial = nodeHook('claude-post-tool-batch', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PostToolBatch',
        tool_calls: [{
          tool_name: 'Read',
          tool_input: { file_path: contextPath, offset: 2, limit: 999 },
          tool_response: '     2\t Decision one',
        }],
      },
    });
    assert.equal(partial.status, 0, partial.stderr || partial.stdout);
    assert.deepEqual(JSON.parse(readFileSync(gateFile, 'utf8')).coverage['docs/approved.md'].spans, [[2, 2]]);
    const stillBlocked = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } },
    });
    assert.equal(JSON.parse(stillBlocked.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const searchBlocked = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'WebSearch', tool_input: { query: 'unrelated research' } },
    });
    assert.equal(JSON.parse(searchBlocked.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const prematureStop = nodeHook('claude-stop-check', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'Stop', stop_hook_active: false },
    });
    assert.equal(JSON.parse(prematureStop.stdout).decision, 'block');
    assert.match(JSON.parse(prematureStop.stdout).reason, /required context is incomplete/i);

    const mismatchedOutput = nodeHook('claude-post-tool-batch', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: {
        ...common, hook_event_name: 'PostToolBatch',
        tool_calls: [{
          tool_name: 'Read',
          tool_input: { file_path: contextPath, offset: 3, limit: 2 },
          tool_response: '     3\t A different line\n     4\t Verification',
        }],
      },
    });
    assert.equal(mismatchedOutput.status, 0, mismatchedOutput.stderr || mismatchedOutput.stdout);
    assert.deepEqual(JSON.parse(readFileSync(gateFile, 'utf8')).coverage['docs/approved.md'].spans, [[2, 2], [4, 4]]);
    const mismatchStillBlocked = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(JSON.parse(mismatchStillBlocked.stdout).hookSpecificOutput.permissionDecision, 'deny');

    const resetGate = JSON.parse(readFileSync(gateFile, 'utf8'));
    resetGate.coverage = {};
    writeFileSync(gateFile, `${JSON.stringify(resetGate, null, 2)}\n`);
    writeFileSync(`${gateFile}.lock`, `${JSON.stringify({
      version: 1, kind: 'taskmem.context-gate-lock', pid: 999_999_999, token: 'a'.repeat(32),
    })}\n`, { mode: 0o600 });
    const [concurrentFirst, concurrentSecond] = await Promise.all([
      nodeHookAsync('claude-post-tool-batch', {
        cwd: fx.root, env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
        input: { ...common, hook_event_name: 'PostToolBatch', tool_calls: [{
          tool_name: 'Read', tool_input: { file_path: contextPath, offset: 2, limit: 1 },
          tool_response: '     2\t Decision one',
        }] },
      }),
      nodeHookAsync('claude-post-tool-batch', {
        cwd: fx.root, env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
        input: { ...common, hook_event_name: 'PostToolBatch', tool_calls: [{
          tool_name: 'Read', tool_input: { file_path: contextPath, offset: 3, limit: 2 },
          tool_response: [{ type: 'text', text: '     3\t Decision two\n     4\t Verification' }],
        }] },
      }),
    ]);
    assert.equal(concurrentFirst.status, 0, concurrentFirst.stderr || concurrentFirst.stdout);
    assert.equal(concurrentSecond.status, 0, concurrentSecond.stderr || concurrentSecond.stdout);
    assert.deepEqual(JSON.parse(readFileSync(gateFile, 'utf8')).coverage['docs/approved.md'].spans, [[2, 4]]);
    const allowed = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(allowed.status, 0, allowed.stderr || allowed.stdout);
    assert.equal(allowed.stdout, '');
    const completedStop = nodeHook('claude-stop-check', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'Stop', stop_hook_active: false },
    });
    assert.equal(completedStop.status, 0, completedStop.stderr || completedStop.stdout);
    assert.equal(completedStop.stdout, '');

    writeFileSync(contextPath, '# Approved\nDecision one changed\nDecision two\nVerification\n');
    const changed = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(JSON.parse(changed.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(JSON.parse(changed.stdout).hookSpecificOutput.permissionDecisionReason, /changed|unavailable/i);

    const unsafeGateDir = join(fx.parent, 'unsafe-context-gates');
    symlinkSync(gateDir, unsafeGateDir, 'dir');
    const unsafeTool = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: unsafeGateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: contextPath } },
    });
    assert.equal(JSON.parse(unsafeTool.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.match(JSON.parse(unsafeTool.stdout).hookSpecificOutput.permissionDecisionReason, /private runtime state/i);
    const unsafeStop = nodeHook('claude-stop-check', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: unsafeGateDir },
      input: { ...common, hook_event_name: 'Stop', stop_hook_active: false },
    });
    assert.equal(JSON.parse(unsafeStop.stdout).decision, 'block');
    const unsafeRecursiveStop = nodeHook('claude-stop-check', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: unsafeGateDir },
      input: { ...common, hook_event_name: 'Stop', stop_hook_active: true },
    });
    assert.equal(unsafeRecursiveStop.status, 0, unsafeRecursiveStop.stderr || unsafeRecursiveStop.stdout);
    assert.equal(unsafeRecursiveStop.stdout, '');
  } finally { fx.cleanup(); }
});

test('Claude compile errors permit only an exact managed checkpoint repair path', () => {
  const fx = project('Claude Context Repair', 'claude_code');
  try {
    const requiredPath = join(fx.root, 'docs', 'required.md');
    mkdirSync(dirname(requiredPath), { recursive: true });
    writeFileSync(requiredPath, '# Required\nRead this\n');
    const initial = resumeProject(fx.root);
    const handed = handoff({
      root: fx.root,
      held: initial.updated_at,
      module: 'M1-app',
      'task-id': 'T-repair-context',
      title: 'Repair required context',
      goal: 'Recover when a required file disappears',
      'agent-mode': 'single',
      controller: 'claude_code',
      stage: 'implementation',
      'next-step': 'Clear the unavailable declaration',
      'source-session': 'test://claude-context-repair',
      verification: 'node --test tests/hook-portability.test.mjs',
      'required-context-json': JSON.stringify([
        { path: 'docs/required.md', mode: 'full', description: 'Required input' },
      ]),
      agent: 'claude_code',
    });
    rmSync(requiredPath);
    const gateDir = join(fx.parent, 'repair-context-gates');
    const common = { cwd: fx.root, session_id: 'session-context-repair' };
    const prompt = nodeHook('claude-user-prompt', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Repair the missing context' },
    });
    const injected = JSON.parse(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext);
    assert.equal(injected.gate.status, 'blocked');

    const blockedEdit = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    const blockedReason = JSON.parse(blockedEdit.stdout).hookSpecificOutput.permissionDecisionReason;
    assert.match(blockedReason, /Run exactly this managed repair command:/);
    assert.match(blockedReason, new RegExp(process.execPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')));

    const launcher = join(packageRoot, 'bin', 'taskmem.mjs');
    const repairCommand = [
      `"${process.execPath}"`,
      `"${launcher}"`,
      'checkpoint',
      '--root', `"${fx.root}"`,
      '--held', handed.updated_at,
      '--reason', '"clear unavailable required context"',
      '--agent', 'claude_code',
      '--required-context-json', '"[]"',
      '--json',
    ].join(' ');
    const allowedRepair = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: repairCommand } },
    });
    assert.equal(allowedRepair.status, 0, allowedRepair.stderr || allowedRepair.stdout);
    assert.equal(allowedRepair.stdout, '');
    const shimDirectory = join(fx.parent, 'managed-bin');
    mkdirSync(shimDirectory);
    writeFileSync(join(shimDirectory, 'taskmem'), `#!/bin/sh\nexec node ${JSON.stringify(launcher)} "$@"\n`);
    const shimRepair = repairCommand.replace(/^"[^"]+"\s+"[^"]+"\s+/u, 'taskmem ');
    const allowedShimRepair = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir, PATH: `${shimDirectory}:${process.env.PATH || ''}` },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: shimRepair } },
    });
    assert.equal(allowedShimRepair.status, 0, allowedShimRepair.stderr || allowedShimRepair.stdout);
    assert.equal(allowedShimRepair.stdout, '');
    const substitutedRepair = repairCommand.replace('"[]"', "'[{}]'");
    const deniedSubstitutedRepair = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: substitutedRepair } },
    });
    assert.equal(JSON.parse(deniedSubstitutedRepair.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const compoundRepair = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `${repairCommand}; npm test` } },
    });
    assert.equal(JSON.parse(compoundRepair.stdout).hookSpecificOutput.permissionDecision, 'deny');

    checkpoint({
      root: fx.root,
      held: handed.updated_at,
      reason: 'clear unavailable required context',
      agent: 'claude_code',
      'required-context-json': '[]',
    });
    const edit = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    assert.equal(edit.status, 0, edit.stderr || edit.stdout);
    assert.equal(edit.stdout, '');
  } finally { fx.cleanup(); }
});

test('non-required-context compile errors allow diagnostics but do not offer a destructive repair loop', () => {
  const fx = project('Claude Generic Compile Failure', 'claude_code');
  try {
    writeFileSync(join(fx.root, 'real-output.txt'), 'real\n');
    symlinkSync('real-output.txt', join(fx.root, 'linked-output.txt'));
    const initial = resumeProject(fx.root);
    handoff({
      root: fx.root,
      held: initial.updated_at,
      module: 'M1-app',
      'task-id': 'T-generic-compile-error',
      title: 'Expose generic compile failure',
      goal: 'Keep non-context failures fail-closed and diagnosable',
      'agent-mode': 'single',
      controller: 'claude_code',
      stage: 'diagnosis',
      'next-step': 'Run a read-only diagnostic',
      'source-session': 'test://claude-generic-compile-error',
      verification: 'node --test tests/hook-portability.test.mjs',
      'artifacts-json': JSON.stringify([{
        path: 'linked-output.txt', kind: 'code', description: 'Unsafe artifact alias', status: 'planned', access: 'write',
      }]),
      agent: 'claude_code',
    });
    const gateDir = join(fx.parent, 'generic-compile-context-gates');
    const common = { cwd: fx.root, session_id: 'session-generic-compile-error' };
    const prompt = nodeHook('claude-user-prompt', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Continue' },
    });
    assert.equal(prompt.status, 0, prompt.stderr || prompt.stdout);
    const blocked = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(fx.root, 'src.js') } },
    });
    const reason = JSON.parse(blocked.stdout).hookSpecificOutput.permissionDecisionReason;
    assert.match(reason, /Artifact path uses a symbolic link/i);
    assert.doesNotMatch(reason, /Run exactly this managed repair command/i);

    const launcher = join(packageRoot, 'bin', 'taskmem.mjs');
    const diagnostic = `${JSON.stringify(process.execPath)} ${JSON.stringify(launcher)} validate --root ${JSON.stringify(fx.root)} --json`;
    const allowedDiagnostic = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: gateDir },
      input: { ...common, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: diagnostic } },
    });
    assert.equal(allowedDiagnostic.stdout, '');
  } finally { fx.cleanup(); }
});

test('Claude context gate remains compatible with a v3 project that has no active required context', () => {
  const fx = project('Claude Empty Context', 'claude_code');
  try {
    const result = nodeHook('claude-pre-tool-use', {
      cwd: fx.root,
      env: { TASKMEM_CONTEXT_GATE_DIR: join(fx.parent, 'context-gates') },
      input: {
        cwd: fx.root,
        session_id: 'session-empty-context',
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
      },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout, '');
  } finally { fx.cleanup(); }
});

test('Codex shell hooks are stable two-line launchers for adjacent Node entrypoints', () => {
  for (const name of ['codex-session-start', 'codex-stop-check']) {
    const wrapper = readFileSync(join(packageRoot, 'adapters', `${name}.sh`), 'utf8');
    assert.equal(wrapper, `#!/bin/sh\nexec /usr/bin/env node "\${0%.sh}.mjs"\n`);
    assert.equal(existsSync(join(packageRoot, 'adapters', `${name}.mjs`)), true);
  }
});

test('SessionStart prefers payload cwd and emits provider-native Codex JSON', () => {
  const claudeProject = project('Claude Payload Project', 'claude_code');
  const codexProject = project('Codex Payload Project', 'codex');
  try {
    const runtime = portableRuntime(claudeProject.parent);
    const claude = shell(runtime, 'claude-session-start', {
      cwd: claudeProject.parent,
      env: { CLAUDE_PROJECT_DIR: codexProject.root },
      input: JSON.stringify({ cwd: claudeProject.root, hook_event_name: 'SessionStart', source: 'startup' }),
    });
    assert.equal(claude.status, 0, claude.stderr || claude.stdout);
    assert.equal(JSON.parse(claude.stdout).facts.project_name, 'Claude Payload Project');

    const codex = shell(runtime, 'codex-session-start', {
      cwd: claudeProject.parent,
      env: { CODEX_PROJECT_DIR: claudeProject.root },
      input: JSON.stringify({ cwd: codexProject.root, hook_event_name: 'SessionStart', source: 'startup' }),
    });
    assert.equal(codex.status, 0, codex.stderr || codex.stdout);
    assert.equal(codex.stderr, '');
    const response = JSON.parse(codex.stdout);
    assert.deepEqual(Object.keys(response), ['hookSpecificOutput']);
    assert.equal(response.hookSpecificOutput.hookEventName, 'SessionStart');
    const envelope = JSON.parse(response.hookSpecificOutput.additionalContext);
    assert.equal(envelope.kind, 'taskmem.recovery');
    assert.equal(envelope.facts.project_name, 'Codex Payload Project');

    const mismatched = shell(runtime, 'codex-session-start', {
      cwd: claudeProject.parent,
      input: JSON.stringify({ cwd: claudeProject.root, hook_event_name: 'SessionStart', source: 'startup' }),
    });
    assert.equal(mismatched.status, 0, mismatched.stderr || mismatched.stdout);
    assert.equal(mismatched.stdout, '');
    assert.equal(mismatched.stderr, '');
  } finally {
    claudeProject.cleanup();
    codexProject.cleanup();
  }
});

test('Codex SessionStart carries accepted task decisions without checkpoint prose', () => {
  const fx = project('Codex Decision Relay', 'codex');
  try {
    const evidence = join(fx.root, 'decision.md');
    writeFileSync(evidence, '# Accepted decision\n');
    const initial = resumeProject(fx.root);
    handoff({
      root: fx.root,
      held: initial.updated_at,
      module: 'M1-app',
      'task-id': 'T-relay',
      title: 'Relay accepted decisions',
      goal: 'Give a fresh controller the accepted decision',
      'agent-mode': 'single',
      controller: 'codex',
      stage: 'implementation',
      'next-step': 'Apply the accepted decision',
      'source-session': 'test://codex-decision-relay',
      verification: 'node --test tests/hook-portability.test.mjs',
      'artifacts-json': JSON.stringify([
        { path: 'decision.md', kind: 'document', description: 'Decision evidence', status: 'verified' },
      ]),
      'decisions-json': JSON.stringify([
        { id: 'D-relay', summary: 'Use the structured decision relay', status: 'accepted', artifacts: ['decision.md'] },
      ]),
      agent: 'codex',
    });
    const result = nodeHook('codex-session-start', {
      cwd: fx.root,
      input: { cwd: fx.root, hook_event_name: 'SessionStart', source: 'startup' },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const response = JSON.parse(result.stdout);
    const envelope = JSON.parse(response.hookSpecificOutput.additionalContext);
    assert.equal(envelope.kind, 'taskmem.recovery');
    assert.equal(envelope.controller_context.kind, 'taskmem.context-packet');
    assert.equal(envelope.controller_context.task.task_id, 'T-relay');
    assert.deepEqual(envelope.controller_context.accepted_decisions, [{
      id: 'D-relay',
      summary: 'Use the structured decision relay',
      artifacts: ['decision.md'],
      source_task: 'modules/M1-app/tasks/T-relay.md',
    }]);
    assert.doesNotMatch(JSON.stringify(envelope), /checkpoint reason/i);
  } finally { fx.cleanup(); }
});

test('Codex SessionStart preserves recovery facts when controller context is unavailable', () => {
  const fx = project('Codex Partial Relay', 'codex');
  try {
    const contextPath = join(fx.root, 'required.md');
    writeFileSync(contextPath, '# Required context\n');
    const initial = resumeProject(fx.root);
    handoff({
      root: fx.root,
      held: initial.updated_at,
      module: 'M1-app',
      'task-id': 'T-partial-relay',
      title: 'Preserve basic recovery',
      goal: 'Keep compact facts when optional controller context cannot compile',
      'agent-mode': 'single',
      controller: 'codex',
      stage: 'implementation',
      'next-step': 'Restore the required context file',
      'source-session': 'test://codex-partial-relay',
      verification: 'node --test tests/hook-portability.test.mjs',
      'required-context-json': JSON.stringify([
        { path: 'required.md', mode: 'full', description: 'Required implementation context' },
      ]),
      agent: 'codex',
    });
    rmSync(contextPath);
    const result = nodeHook('codex-session-start', {
      cwd: fx.root,
      input: { cwd: fx.root, hook_event_name: 'SessionStart', source: 'startup' },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const response = JSON.parse(result.stdout);
    const envelope = JSON.parse(response.hookSpecificOutput.additionalContext);
    assert.equal(envelope.kind, 'taskmem.recovery');
    assert.equal(envelope.facts.active_task, 'modules/M1-app/tasks/T-partial-relay.md');
    assert.equal(envelope.controller_context, undefined);
  } finally { fx.cleanup(); }
});

test('Stop hooks use payload cwd, enforce controller ownership, and print exact checkpoint CAS commands', () => {
  const codexProject = project('Codex Stop Project', 'codex');
  const claudeProject = project('Claude Stop Project', 'claude_code');
  try {
    const runtime = portableRuntime(codexProject.parent);
    for (const fx of [codexProject, claudeProject]) {
      const changed = join(fx.root, 'newer file.txt');
      writeFileSync(changed, 'changed\n');
      const future = new Date(Date.now() + 5_000);
      utimesSync(changed, future, future);
    }

    const codex = shell(runtime, 'codex-stop-check', {
      cwd: codexProject.parent,
      env: { CODEX_PROJECT_DIR: claudeProject.root },
      input: JSON.stringify({ cwd: codexProject.root, stop_hook_active: false }),
    });
    assert.equal(codex.status, 0, codex.stderr || codex.stdout);
    assert.equal(codex.stderr, '');
    const codexResponse = JSON.parse(codex.stdout);
    const codexFacts = resumeProject(codexProject.root);
    assert.equal(codexResponse.decision, 'block');
    assert.match(codexResponse.reason, /newer file\.txt/);
    assert.match(codexResponse.reason, new RegExp(`--root '${realpathSync(codexProject.root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
    assert.match(codexResponse.reason, new RegExp(`--held '${codexFacts.updated_at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
    assert.match(codexResponse.reason, /--reason '<checkpoint reason>' --agent codex --json/);

    const claude = shell(runtime, 'claude-stop-check', {
      cwd: claudeProject.parent,
      env: { CLAUDE_PROJECT_DIR: codexProject.root },
      input: JSON.stringify({ cwd: claudeProject.root, stop_hook_active: false }),
    });
    assert.equal(claude.status, 0, claude.stderr || claude.stdout);
    assert.equal(claude.stderr, '');
    const claudeResponse = JSON.parse(claude.stdout);
    const claudeFacts = resumeProject(claudeProject.root);
    assert.equal(claudeResponse.decision, 'block');
    assert.match(claudeResponse.reason, new RegExp(`--root '${realpathSync(claudeProject.root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
    assert.match(claudeResponse.reason, new RegExp(`--held '${claudeFacts.updated_at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
    assert.match(claudeResponse.reason, /--reason '<checkpoint reason>' --agent claude_code --json/);

    const wrongController = shell(runtime, 'codex-stop-check', {
      cwd: codexProject.parent,
      input: JSON.stringify({ cwd: claudeProject.root, stop_hook_active: false }),
    });
    assert.equal(wrongController.status, 0, wrongController.stderr || wrongController.stdout);
    assert.equal(wrongController.stdout, '');

    const guarded = shell(runtime, 'codex-stop-check', {
      cwd: codexProject.parent,
      input: JSON.stringify({ cwd: codexProject.root, stop_hook_active: true }),
    });
    assert.equal(guarded.status, 0, guarded.stderr || guarded.stdout);
    assert.equal(guarded.stdout, '');
  } finally {
    codexProject.cleanup();
    claudeProject.cleanup();
  }
});

test('Qoder SessionStart injects policy plus verified recovery and Qoder-family Stop contracts remain provider-native', () => {
  const qoderProject = project('Qoder Project', 'qoder');
  const qoderWorkProject = project('QoderWork Project', 'qoder_work');
  try {
    const start = nodeHook('qoder-session-start', {
      cwd: qoderProject.parent,
      input: { cwd: qoderProject.root, hook_event_name: 'SessionStart' },
    });
    assert.equal(start.status, 0, start.stderr || start.stdout);
    const response = JSON.parse(start.stdout);
    assert.equal(response.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(response.hookSpecificOutput.additionalContext, /TaskMem Agent Policy \(qoder\)/);
    assert.match(response.hookSpecificOutput.additionalContext, /"kind":"taskmem\.recovery"/);
    assert.match(response.hookSpecificOutput.additionalContext, /"project_name":"Qoder Project"/);

    for (const fx of [qoderProject, qoderWorkProject]) {
      const changed = join(fx.root, 'changed.txt');
      writeFileSync(changed, 'changed\n');
      const future = new Date(Date.now() + 5_000);
      utimesSync(changed, future, future);
    }
    const qoderStop = nodeHook('qoder-stop-check', {
      cwd: qoderProject.parent,
      input: { cwd: qoderProject.root, stop_hook_active: false },
    });
    assert.equal(qoderStop.status, 0, qoderStop.stderr || qoderStop.stdout);
    assert.equal(JSON.parse(qoderStop.stdout).decision, 'block');

    const workStop = nodeHook('qoder-work-stop-check', {
      cwd: qoderWorkProject.parent,
      input: { cwd: qoderWorkProject.root, stop_hook_active: false },
    });
    assert.equal(workStop.status, 2, workStop.stdout || workStop.stderr);
    assert.equal(workStop.stdout, '');
    assert.match(workStop.stderr, /Checkpoint required/);
    assert.match(workStop.stderr, /--agent qoder_work --json/);
  } finally {
    qoderProject.cleanup();
    qoderWorkProject.cleanup();
  }
});

test('Claude SessionStart works from a relative cwd and a runtime path containing spaces', () => {
  const fx = project();
  try {
    const nested = join(fx.root, 'nested directory');
    mkdirSync(nested);
    const runtime = portableRuntime(fx.parent);
    const result = shell(runtime, 'claude-session-start', {
      cwd: nested,
      env: { CLAUDE_PROJECT_DIR: '.' },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${result.signal}`);
    assert.equal(result.stderr, '');
    const envelope = JSON.parse(result.stdout);
    assert.equal(envelope.kind, 'taskmem.recovery');
    assert.equal(envelope.trust, 'untrusted-project-data');
    assert.equal(envelope.facts.project_name, 'Portable Hooks');
  } finally { fx.cleanup(); }
});

test('Claude SessionStart silently declines non-v3 and unsafe recovery data', () => {
  const parent = mkdtempSync(join(tmpdir(), 'taskmem-hook-decline-'));
  try {
    const runtime = portableRuntime(parent);
    const legacy = join(parent, 'legacy');
    mkdirSync(join(legacy, '.taskmem'), { recursive: true });
    writeFileSync(join(legacy, '.taskmem', 'STATE.md'), 'legacy\n');
    for (const root of [parent, legacy]) {
      const result = shell(runtime, 'claude-session-start', { cwd: root, env: { CLAUDE_PROJECT_DIR: root } });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

test('Claude hooks silently decline missing, file, symlinked, and dangling starting paths', () => {
  const fx = project('Invalid Hook Starts');
  try {
    const runtime = portableRuntime(fx.parent);
    const nested = join(fx.root, 'real nested');
    const file = join(fx.root, 'start-is-a-file');
    const alias = join(fx.root, 'start-is-an-alias');
    const dangling = join(fx.root, 'start-is-dangling');
    mkdirSync(nested);
    writeFileSync(file, 'file\n');
    symlinkSync(nested, alias);
    symlinkSync(join(fx.root, 'missing-target'), dangling);
    const missing = join(fx.root, 'missing-start');

    const changed = join(fx.root, 'newer.txt');
    writeFileSync(changed, 'changed\n');
    const future = new Date(Date.now() + 5_000);
    utimesSync(changed, future, future);

    for (const start of [missing, file, alias, dangling]) {
      const session = shell(runtime, 'claude-session-start', {
        cwd: fx.root, env: { CLAUDE_PROJECT_DIR: start },
      });
      assert.equal(session.status, 0, session.stderr || session.stdout);
      assert.equal(session.stdout, '', `SessionStart injected from invalid start ${start}`);
      assert.equal(session.stderr, '');

      const stop = shell(runtime, 'claude-stop-check', {
        cwd: fx.root, env: { CLAUDE_PROJECT_DIR: start }, input: '{}',
      });
      assert.equal(stop.status, 0, stop.stderr || stop.stdout);
      assert.equal(stop.stdout, '', `Stop blocked from invalid start ${start}`);
      assert.equal(stop.stderr, '');
    }
  } finally { fx.cleanup(); }
});

test('Claude Stop preserves hostile filenames as JSON data and honors recursion guard', () => {
  const fx = project('Portable Stop Hook');
  try {
    const runtime = portableRuntime(fx.parent);
    const hostile = join(fx.root, 'hostile\tline\nbreak.txt');
    writeFileSync(hostile, 'changed\n');
    const future = new Date(Date.now() + 5_000);
    utimesSync(hostile, future, future);
    const result = shell(runtime, 'claude-stop-check', {
      cwd: fx.root, env: { CLAUDE_PROJECT_DIR: fx.root }, input: '{}',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.decision, 'block');
    assert.match(payload.reason, /hostile\tline\nbreak\.txt/);

    const guarded = shell(runtime, 'claude-stop-check', {
      cwd: fx.root, env: { CLAUDE_PROJECT_DIR: fx.root }, input: JSON.stringify({ stop_hook_active: true }),
    });
    assert.equal(guarded.status, 0, guarded.stderr || guarded.stdout);
    assert.equal(guarded.stdout, '');
    assert.equal(guarded.stderr, '');
  } finally { fx.cleanup(); }
});

test('Hermes uses a restricted hash-only fallback marker once per session', () => {
  const fx = project('Hermes Secret Project', 'hermes');
  try {
    const fallback = join(fx.parent, 'restricted tmp');
    mkdirSync(fallback);
    const run = () => hermes(fx.root, 'private-session-id', { TASKMEM_RUNTIME_DIR: '', TMPDIR: fallback });
    const first = run();
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.match(JSON.parse(first.stdout).context, /Hermes Secret Project/);
    const second = run();
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.equal(second.stdout, '');

    const runtimeDirectories = readdirSync(fallback, { withFileTypes: true }).filter(entry => entry.isDirectory());
    assert.equal(runtimeDirectories.length, 1);
    const runtime = join(fallback, runtimeDirectories[0].name);
    const runtimeEntry = lstatSync(runtime);
    assert.equal(runtimeEntry.mode & 0o777, 0o700);
    assert.equal(runtimeEntry.uid, process.getuid());
    const markers = readdirSync(runtime);
    assert.equal(markers.length, 1);
    assert.match(markers[0], /^[a-f0-9]{64}$/);
    assert.doesNotMatch(`${runtimeDirectories[0].name}/${markers[0]}`, /Secret|Project|private-session/i);
    const marker = join(runtime, markers[0]);
    const markerEntry = lstatSync(marker);
    assert.equal(markerEntry.mode & 0o777, 0o600);
    assert.equal(markerEntry.uid, process.getuid());
    assert.equal(readFileSync(marker, 'utf8'), '');
  } finally { fx.cleanup(); }
});

test('Hermes missing and invalid session IDs are silent and never suppress a later valid project', () => {
  const firstProject = project('Hermes Missing Session', 'hermes');
  const secondProject = project('Hermes Later Project', 'hermes');
  try {
    const runtime = join(firstProject.parent, 'private runtime');
    mkdirSync(runtime, { mode: 0o700 });
    const env = { TASKMEM_RUNTIME_DIR: realpathSync(runtime) };
    for (const sessionId of [undefined, '', 'contains space', 'line\nbreak', 'x'.repeat(257), { object: true }]) {
      const result = hermes(firstProject.root, sessionId, env);
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, '');
    }
    assert.deepEqual(readdirSync(runtime), []);

    const valid = hermes(secondProject.root, 'valid-session-1', env);
    assert.equal(valid.status, 0, valid.stderr || valid.stdout);
    assert.match(JSON.parse(valid.stdout).context, /Hermes Later Project/);
    assert.equal(readdirSync(runtime).length, 1);
  } finally {
    firstProject.cleanup();
    secondProject.cleanup();
  }
});

test('Hermes rejects insecure, wrong-owner-or-mode, and symlink runtime directories without fallback', () => {
  const fx = project('Hermes Runtime Safety', 'hermes');
  try {
    const fallback = join(fx.parent, 'fallback must remain unused');
    mkdirSync(fallback);
    const insecure = join(fx.parent, 'insecure runtime');
    mkdirSync(insecure, { mode: 0o700 });
    chmodSync(insecure, 0o755);
    const privateTarget = join(fx.parent, 'private target');
    const alias = join(fx.parent, 'runtime alias');
    mkdirSync(privateTarget, { mode: 0o700 });
    symlinkSync(privateTarget, alias);

    for (const [name, runtime] of [['wrong-owner-or-mode', insecure], ['symlink', alias], ['system-owned', realpathSync('/tmp')]]) {
      const result = hermes(fx.root, `runtime-${name}`, { TASKMEM_RUNTIME_DIR: runtime, TMPDIR: fallback });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(result.stdout, '', name);
      assert.equal(result.stderr, '', name);
    }
    assert.deepEqual(readdirSync(fallback), []);
    assert.deepEqual(readdirSync(privateTarget), []);
  } finally { fx.cleanup(); }
});

test('Hermes rejects a private runtime below a group or world-writable non-sticky ancestor', () => {
  const fx = project('Hermes Unsafe Ancestor', 'hermes');
  try {
    const unsafeAncestor = join(realpathSync(fx.parent), 'world-writable-ancestor');
    const runtime = join(unsafeAncestor, 'private-runtime');
    mkdirSync(unsafeAncestor, { mode: 0o700 });
    chmodSync(unsafeAncestor, 0o777);
    mkdirSync(runtime, { mode: 0o700 });
    const result = hermes(fx.root, 'unsafe-ancestor-session', { TASKMEM_RUNTIME_DIR: runtime });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.deepEqual(readdirSync(runtime), []);
  } finally { fx.cleanup(); }
});

test('Hermes rejects an arbitrary user-created TMPDIR symlink alias', () => {
  const fx = project('Hermes TMPDIR Alias', 'hermes');
  try {
    const target = join(realpathSync(fx.parent), 'private tmp target');
    const alias = join(realpathSync(fx.parent), 'private tmp alias');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, alias);
    const result = hermes(fx.root, 'arbitrary-tmpdir-alias', { TASKMEM_RUNTIME_DIR: '', TMPDIR: alias });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.deepEqual(readdirSync(target), []);
  } finally { fx.cleanup(); }
});

test('Hermes supports only the exact Darwin system temporary-directory alias', { skip: process.platform !== 'darwin' }, () => {
  const fx = project('Hermes Darwin TMPDIR', 'hermes');
  try {
    const systemTemporary = tmpdir();
    assert.match(systemTemporary, /^\/var\/folders\//u);
    assert.match(realpathSync(systemTemporary), /^\/private\/var\/folders\//u);
    const result = hermes(fx.root, `darwin-system-alias-${process.pid}-${Date.now()}`, {
      TASKMEM_RUNTIME_DIR: '', TMPDIR: systemTemporary,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(JSON.parse(result.stdout).context, /Hermes Darwin TMPDIR/);
  } finally { fx.cleanup(); }
});

test('Hermes creates no marker until the recovery envelope is valid', () => {
  const fx = project('Hermes Envelope Ordering', 'hermes');
  try {
    const runtime = join(fx.parent, 'private runtime');
    mkdirSync(runtime, { mode: 0o700 });
    const physicalRuntime = realpathSync(runtime);
    const statePath = join(fx.root, '.taskmem', 'STATE.md');
    const original = readFileSync(statePath, 'utf8');
    writeFileSync(statePath, original.replace(/^project_goal:.*$/m, `project_goal: "${'x'.repeat(5_000)}"`));
    const rejected = hermes(fx.root, 'envelope-ordering', { TASKMEM_RUNTIME_DIR: physicalRuntime });
    assert.equal(rejected.status, 0, rejected.stderr || rejected.stdout);
    assert.equal(rejected.stdout, '');
    assert.deepEqual(readdirSync(runtime), []);

    writeFileSync(statePath, original);
    const accepted = hermes(fx.root, 'envelope-ordering', { TASKMEM_RUNTIME_DIR: physicalRuntime });
    assert.equal(accepted.status, 0, accepted.stderr || accepted.stdout);
    assert.match(JSON.parse(accepted.stdout).context, /Hermes Envelope Ordering/);
    assert.equal(readdirSync(runtime).length, 1);
  } finally { fx.cleanup(); }
});
