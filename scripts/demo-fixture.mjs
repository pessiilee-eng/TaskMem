import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync, constants as fsConstants, fchmodSync, fstatSync, fsyncSync, mkdirSync, mkdtempSync, openSync,
  lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const FACT_KEYS = [
  'project_goal', 'agent_mode', 'controller', 'stage', 'active_task', 'status', 'next_step',
];
export const DEMO_TEST_HOOKS = Symbol('taskmem.demo.test-hooks');

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  }
  return value;
}

function normalizedProposalDigest(proposal) {
  const presented = { ...proposal };
  if (presented.project_parent) presented.project_parent = '<project-parent>';
  if (presented.existing_root) presented.existing_root = '<project-root>';
  return `sha256:${sha256(JSON.stringify(sorted(presented)))}`;
}

function captureTarball(input, fixtureRoot) {
  const path = resolve(input);
  const pathEntry = lstatSync(path);
  if (pathEntry.isSymbolicLink() || !pathEntry.isFile()) {
    throw new Error(`Tarball must be a regular non-symlink file: ${path}`);
  }
  let inputFd;
  try {
    inputFd = openSync(
      path,
      fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | (fsConstants.O_NOFOLLOW || 0),
    );
  } catch (error) {
    if (error?.code === 'ELOOP') throw new Error(`Tarball must be a regular non-symlink file: ${path}`);
    throw error;
  }
  let bytes;
  try {
    const entry = fstatSync(inputFd);
    if (!entry.isFile()) throw new Error(`Tarball must be a regular non-symlink file: ${path}`);
    bytes = readFileSync(inputFd);
  } finally { closeSync(inputFd); }

  const captureRoot = join(fixtureRoot, 'captured-input');
  mkdirSync(captureRoot, { mode: 0o700 });
  const snapshot = join(captureRoot, 'taskmem-package.tgz');
  const outputFd = openSync(
    snapshot,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW || 0),
    0o600,
  );
  try {
    writeFileSync(outputFd, bytes);
    fsyncSync(outputFd);
    fchmodSync(outputFd, 0o400);
  } finally { closeSync(outputFd); }
  return { path: snapshot, name: basename(path), sha256: sha256(bytes) };
}

function parseJson(value, label) {
  try { return JSON.parse(value); }
  catch { throw new Error(`${label} did not emit structured JSON`); }
}

function parsedResult(result, label) {
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  if (stdout) return parseJson(stdout, label);
  if (stderr) return parseJson(stderr, label);
  throw new Error(`${label} emitted no structured result`);
}

function factView(value) {
  return Object.fromEntries(FACT_KEYS.map(key => [key, value[key]]));
}

function equal(left, right) {
  try { assert.deepEqual(left, right); return true; }
  catch { return false; }
}

function checkedAssertion(name, actual, expected, { includeValues = true } = {}) {
  const passed = equal(actual, expected);
  if (!passed) {
    throw new Error(`${name} failed: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  }
  return { name, passed, ...(includeValues ? { actual, expected } : {}) };
}

function normalizedSnapshotBytes(bytes, projectRoot, relativePath) {
  if (relativePath === 'READY') {
    const ready = JSON.parse(bytes.toString('utf8'));
    ready.state_sha256 = '<normalized-state-sha256>';
    if (ready.project_map_sha256) ready.project_map_sha256 = '<normalized-project-map-sha256>';
    ready.initialized_at = '<timestamp>';
    return Buffer.from(`${JSON.stringify(ready, null, 2)}\n`);
  }
  if (relativePath === 'PROJECT_MAP.json') {
    const map = JSON.parse(bytes.toString('utf8'));
    map.state_updated_at = '<timestamp>';
    return Buffer.from(`${JSON.stringify(map, null, 2)}\n`);
  }
  return Buffer.from(bytes.toString('utf8')
    .replaceAll(projectRoot, '<project-root>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<timestamp>')
    .replace(/^project_map_sha256:\s*.*$/gmu, 'project_map_sha256: "<normalized-project-map-sha256>"')
    .replace(
      /archive\/checkpoints\/(checkpoint|legacy-ledger(?:-import)?)-[0-9A-Za-z-]+-(?:[a-f0-9]{16}|[a-f0-9]{64})\.json/g,
      'archive/checkpoints/$1-<normalized-reference>.json',
    ));
}

function normalizedSnapshotPath(relativePath, bytes) {
  const match = relativePath.match(
    /^archive\/checkpoints\/(checkpoint|legacy-ledger(?:-import)?)-[0-9A-Za-z-]+-(?:[a-f0-9]{16}|[a-f0-9]{64})\.json$/u,
  );
  if (!match) return relativePath;
  return `archive/checkpoints/${match[1]}-${sha256(bytes)}.json`;
}

function taskmemTreeSnapshot(projectRoot, { presented = false } = {}) {
  const treeRoot = join(projectRoot, '.taskmem');

  function visit(path, relativePath) {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) {
      const target = readlinkSync(path);
      const bytes = presented
        ? normalizedSnapshotBytes(Buffer.from(target), projectRoot, relativePath)
        : Buffer.from(target);
      const snapshotPath = presented ? normalizedSnapshotPath(relativePath, bytes) : relativePath;
      const node = { path: snapshotPath, type: 'symlink', sha256: sha256(bytes) };
      return { node, flattened: [node] };
    }
    if (entry.isFile()) {
      const raw = readFileSync(path);
      const bytes = presented ? normalizedSnapshotBytes(raw, projectRoot, relativePath) : raw;
      const snapshotPath = presented ? normalizedSnapshotPath(relativePath, bytes) : relativePath;
      const node = { path: snapshotPath, type: 'file', sha256: sha256(bytes) };
      return { node, flattened: [node] };
    }
    if (entry.isDirectory()) {
      const children = readdirSync(path).toSorted().map(name => (
        visit(join(path, name), relativePath === '.' ? name : `${relativePath}/${name}`)
      )).toSorted((left, right) => (
        left.node.path < right.node.path ? -1 : left.node.path > right.node.path ? 1 : 0
      ));
      const digestInput = children.map(({ node }) => ({
        name: node.path.slice(node.path.lastIndexOf('/') + 1), type: node.type, sha256: node.sha256,
      }));
      const node = { path: relativePath, type: 'directory', sha256: sha256(JSON.stringify(digestInput)) };
      return { node, flattened: [node, ...children.flatMap(child => child.flattened)] };
    }
    const node = {
      path: relativePath,
      type: 'other',
      sha256: sha256(JSON.stringify({ mode: entry.mode, size: entry.size })),
    };
    return { node, flattened: [node] };
  }

  return visit(treeRoot, '.').flattened.toSorted((left, right) => (
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0
  ));
}

function changedLeafPaths(before, after) {
  const previous = new Map(before.map(entry => [entry.path, entry]));
  const current = new Map(after.map(entry => [entry.path, entry]));
  return [...new Set([...previous.keys(), ...current.keys()])]
    .filter(path => {
      const left = previous.get(path);
      const right = current.get(path);
      if ((left?.type ?? right?.type) === 'directory') return false;
      return !equal(left, right);
    })
    .toSorted();
}

function fixture(tarball, hooks) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'taskmem-demo-fixture-')));
  const installRoot = join(root, 'install');
  const home = join(root, 'home');
  const projects = join(root, 'projects');
  let source;
  try {
    mkdirSync(installRoot);
    mkdirSync(home);
    mkdirSync(projects);
    source = captureTarball(tarball, root);
    hooks?.afterTarballCapture?.();
    const installed = spawnSync('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund', '--offline', '--package-lock=false',
      '--prefix', installRoot, source.path,
    ], {
      encoding: 'utf8',
      env: { ...process.env, npm_config_cache: join(root, 'npm-cache'), npm_config_update_notifier: 'false' },
    });
    if (installed.status !== 0) throw new Error(installed.stderr || installed.stdout || 'Unable to install packed TaskMem artifact');
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  const packageRoot = join(installRoot, 'node_modules', 'taskmem');
  const cli = join(packageRoot, 'bin', 'taskmem.mjs');
  const adapters = {
    codex: join(packageRoot, 'adapters', 'codex.mjs'),
    claude_code: join(packageRoot, 'adapters', 'claude-code.mjs'),
  };
  const env = { ...process.env, HOME: home, TASKMEM_HOME: packageRoot };
  const commands = [];
  const results = [];

  function invoke({ actor, operation, script = cli, args, presentation, transcript }) {
    const step = commands.length + 1;
    commands.push({
      step, actor, operation, cwd: '<fixture-root>', arguments: presentation,
      ...(transcript ? { transcript } : {}),
    });
    const child = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, cwd: root });
    const parsed = parsedResult(child, operation);
    results.push({ step, operation, exit_code: child.status ?? 1, parsed });
    return { ...child, parsed };
  }

  function requireSuccess(result, operation) {
    if (result.status !== 0) throw new Error(`${operation} failed: ${result.stderr || result.stdout}`);
    return result.parsed;
  }

  function requireRejection(result, operation) {
    if (result.status !== 1) throw new Error(`${operation} should reject with exit code 1`);
    return result.parsed;
  }

  function stateBytes(projectRoot) {
    return readFileSync(join(projectRoot, '.taskmem', 'STATE.md'));
  }

  return {
    source, root, projects, cli, adapters, commands, results, invoke, requireSuccess, requireRejection, stateBytes,
    rawTree(projectRoot) { return taskmemTreeSnapshot(projectRoot); },
    presentedTree(projectRoot) { return taskmemTreeSnapshot(projectRoot, { presented: true }); },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

function activation(fx, { actor, slug, projectName, goal, agentMode, controller, stage, nextStep, sourceSession }) {
  const proposal = {
    kind: 'new', project_name: projectName, slug, project_goal: goal, project_parent: fx.projects,
    agent_mode: agentMode, controller, stage, next_step: nextStep, source_session: sourceSession,
  };
  const encoded = JSON.stringify(proposal);
  const planned = fx.invoke({
    actor, operation: 'activation-plan', args: ['activate', '--proposal-json', encoded, '--dry-run', '--json'],
    presentation: { kind: 'new', slug, dry_run: true },
  });
  const plan = fx.requireSuccess(planned, 'activation-plan');
  const applyArgs = ['activate', '--proposal-json', encoded, '--confirm-plan', plan.plan_sha256, '--json'];
  const suppliedPlanSha256 = applyArgs[applyArgs.indexOf('--confirm-plan') + 1];
  const applied = fx.invoke({
    actor, operation: 'activation-apply',
    args: applyArgs,
    presentation: { kind: 'new', slug, preview_digest_supplied_verbatim: true },
  });
  const activated = fx.requireSuccess(applied, 'activation-apply');
  const runtimePlanConfirmation = {
    preview_digest_supplied_verbatim: suppliedPlanSha256 === plan.plan_sha256,
    apply_returned_preview_digest: activated.plan_sha256 === plan.plan_sha256,
  };
  assert.deepEqual(runtimePlanConfirmation, {
    preview_digest_supplied_verbatim: true,
    apply_returned_preview_digest: true,
  });
  return {
    projectRoot: plan.root,
    proposal,
    plan,
    activated,
    normalizedProposalSha256: normalizedProposalDigest(proposal),
    runtimePlanConfirmation,
  };
}

function handoffArgs({ root, held, module, taskId, title, goal, agentMode, controller, stage, nextStep, sourceSession }) {
  return [
    'handoff', '--root', root, '--held', held, '--module', module, '--task-id', taskId,
    '--title', title, '--goal', goal, '--agent-mode', agentMode, '--controller', controller,
    '--stage', stage, '--next-step', nextStep, '--source-session', sourceSession,
    '--verification', 'node scripts/generate-demos.mjs --check', '--json',
  ];
}

function logArgs(root, held, reason, stage, nextStep) {
  return [
    'log', '--root', root, '--held', held, '--reason', reason,
    '--stage', stage, '--next-step', nextStep, '--json',
  ];
}

function resultSelection(results) {
  return results.map(({ step, operation, exit_code: exitCode, parsed }) => {
    let selected;
    if (operation === 'activation-plan') {
      selected = { kind: parsed.kind, activation_kind: parsed.activation_kind };
    } else if (parsed.ok === false) {
      selected = { ok: false, error: parsed.error };
    } else {
      selected = Object.fromEntries([
        'activation_complete', 'handoff_complete', 'schema', 'compatibility', 'adapter', ...FACT_KEYS,
      ].filter(key => Object.hasOwn(parsed, key)).map(key => [key, parsed[key]]));
    }
    return { step, operation, exit_code: exitCode, parsed: selected };
  });
}

export function runPackedDemos({ tarball, hooks }) {
  const fx = fixture(tarball, hooks);
  try {
    const resume = runResumeDemo(fx);
    const collaboration = runCollaborationDemo(fx);
    return {
      artifact: { name: fx.source.name, sha256: fx.source.sha256 },
      resume,
      collaboration,
    };
  } finally { fx.cleanup(); }
}

function runResumeDemo(fx) {
  const commandStart = fx.commands.length;
  const resultStart = fx.results.length;
  const goal = 'Build a simple personal to-do app';
  const created = activation(fx, {
    actor: 'codex', slug: 'todo-app', projectName: 'Todo App', goal,
    agentMode: 'single', controller: 'codex', stage: 'planning', nextStep: 'Create the task list screen',
    sourceSession: 'demo://resume/activation',
  });
  const handed = fx.invoke({
    actor: 'codex', operation: 'create-active-task', script: fx.adapters.codex,
    args: handoffArgs({
      root: created.projectRoot, held: created.activated.updated_at, module: 'M-todo-app', taskId: 'T-build-task-list',
      title: 'Build the task list', goal, agentMode: 'single', controller: 'codex', stage: 'planning',
      nextStep: 'Create the task list screen', sourceSession: 'demo://resume/task',
    }),
    presentation: { module: 'M-todo-app', task_id: 'T-build-task-list', held: '<timestamp>' },
  });
  const handoff = fx.requireSuccess(handed, 'create-active-task');
  const checkpointed = fx.invoke({
    actor: 'codex', operation: 'checkpoint-for-resume', script: fx.adapters.codex,
    args: logArgs(created.projectRoot, handoff.updated_at, 'Save the task list implementation checkpoint', 'implementation', 'Add due dates and filters'),
    presentation: { stage: 'implementation', next_step: 'Add due dates and filters', held: '<timestamp>' },
  });
  fx.requireSuccess(checkpointed, 'checkpoint-for-resume');
  const transcript = { adapter: 'codex', user_utterances: ['Continue'] };
  const resumedProcess = fx.invoke({
    actor: 'codex', operation: 'fresh-adapter-resume', script: fx.adapters.codex,
    args: ['resume', '--root', created.projectRoot, '--json'],
    presentation: { root: '<project-root>' }, transcript,
  });
  const resumed = fx.requireSuccess(resumedProcess, 'fresh-adapter-resume');
  const restored = factView(resumed);
  const expected = {
    project_goal: goal,
    agent_mode: 'single',
    controller: 'codex',
    stage: 'implementation',
    active_task: 'modules/M-todo-app/tasks/T-build-task-list.md',
    status: 'in_progress',
    next_step: 'Add due dates and filters',
  };
  return {
    title: 'Simple to-do app resumed from a fresh Codex adapter process',
    activation: {
      normalized_proposal_sha256: created.normalizedProposalSha256,
      runtime_plan_confirmation: created.runtimePlanConfirmation,
    },
    transcript,
    commands: fx.commands.slice(commandStart),
    results: resultSelection(fx.results.slice(resultStart)),
    restored,
    assertions: [
      checkedAssertion(
        'activation used the exact preview confirmation',
        created.activated.plan_sha256,
        created.plan.plan_sha256,
        { includeValues: false },
      ),
      checkedAssertion('fresh adapter restored the exact checkpoint facts', restored, expected),
      checkedAssertion('fresh process transcript contains only the continue utterance', transcript.user_utterances, ['Continue']),
    ],
  };
}

function runCollaborationDemo(fx) {
  const commandStart = fx.commands.length;
  const resultStart = fx.results.length;
  const goal = 'Prove supported adapters can collaborate through explicit ownership';
  const created = activation(fx, {
    actor: 'codex', slug: 'collaboration-proof', projectName: 'Collaboration Proof', goal,
    agentMode: 'multi-light', controller: 'codex', stage: 'implementation', nextStep: 'Create the collaboration task',
    sourceSession: 'demo://collaboration/activation',
  });
  const handed = fx.invoke({
    actor: 'codex', operation: 'create-collaboration-task', script: fx.adapters.codex,
    args: handoffArgs({
      root: created.projectRoot, held: created.activated.updated_at, module: 'M-demo-collaboration', taskId: 'T-collaboration-proof',
      title: 'Prove sequential adapter collaboration', goal, agentMode: 'multi-light', controller: 'codex', stage: 'implementation',
      nextStep: 'Transfer controller ownership to Claude Code', sourceSession: 'demo://collaboration/task',
    }),
    presentation: { module: 'M-demo-collaboration', task_id: 'T-collaboration-proof', held: '<timestamp>' },
  });
  const handoff = fx.requireSuccess(handed, 'create-collaboration-task');

  const sequence = [];
  const codexCheckpointProcess = fx.invoke({
    actor: 'codex', operation: 'codex-checkpoint', script: fx.adapters.codex,
    args: logArgs(created.projectRoot, handoff.updated_at, 'Publish the Codex collaboration checkpoint', 'implementation', 'Transfer controller ownership to Claude Code'),
    presentation: { stage: 'implementation', next_step: 'Transfer controller ownership to Claude Code', held: '<timestamp>' },
  });
  const codexCheckpoint = fx.requireSuccess(codexCheckpointProcess, 'codex-checkpoint');
  sequence.push({ actor: 'codex', operation: 'checkpoint', outcome: 'accepted' });

  const claudeReadProcess = fx.invoke({
    actor: 'claude_code', operation: 'claude-read-before-transfer', script: fx.adapters.claude_code,
    args: ['resume', '--root', created.projectRoot, '--json'], presentation: { root: '<project-root>' },
  });
  const claudeRead = fx.requireSuccess(claudeReadProcess, 'claude-read-before-transfer');
  sequence.push({ actor: 'claude_code', operation: 'resume', outcome: 'read-only' });
  const initialCheckpoint = factView(claudeRead);

  const beforeClaudeWrite = fx.stateBytes(created.projectRoot);
  const beforeClaudeTree = fx.rawTree(created.projectRoot);
  const beforeClaudeTreePresented = fx.presentedTree(created.projectRoot);
  const claudeRejectedProcess = fx.invoke({
    actor: 'claude_code', operation: 'claude-write-before-transfer', script: fx.adapters.claude_code,
    args: logArgs(created.projectRoot, claudeRead.updated_at, 'Attempt a write before controller transfer', 'implementation', 'This rejected step must not persist'),
    presentation: { stage: 'implementation', next_step: 'This rejected step must not persist', held: '<timestamp>' },
  });
  const claudeRejected = fx.requireRejection(claudeRejectedProcess, 'claude-write-before-transfer');
  const afterClaudeTree = fx.rawTree(created.projectRoot);
  const afterClaudeTreePresented = fx.presentedTree(created.projectRoot);
  const claudeStateUnchanged = beforeClaudeWrite.equals(fx.stateBytes(created.projectRoot));
  const claudeTreeUnchanged = equal(beforeClaudeTree, afterClaudeTree);
  sequence.push({ actor: 'claude_code', operation: 'checkpoint', outcome: 'rejected' });

  const beforeStaleTransfer = fx.stateBytes(created.projectRoot);
  const beforeStaleTree = fx.rawTree(created.projectRoot);
  const beforeStaleTreePresented = fx.presentedTree(created.projectRoot);
  const staleControllerBefore = claudeRead.controller;
  const staleTransferProcess = fx.invoke({
    actor: 'codex', operation: 'stale-controller-transfer', script: fx.adapters.codex,
    args: [
      'transfer-controller', '--root', created.projectRoot, '--held', created.activated.updated_at,
      '--from', 'codex', '--to', 'claude_code', '--reason', 'Prove stale ownership transfer is rejected', '--json',
    ],
    presentation: {
      from: 'codex', to: 'claude_code', held: '<stale-timestamp>', reason: 'Prove stale ownership transfer is rejected',
    },
  });
  if (staleTransferProcess.status !== 3) throw new Error('stale-controller-transfer should reject with exit code 3');
  const staleTransferRejected = staleTransferProcess.parsed;
  const afterStaleTree = fx.rawTree(created.projectRoot);
  const afterStaleTreePresented = fx.presentedTree(created.projectRoot);
  const staleStateUnchanged = beforeStaleTransfer.equals(fx.stateBytes(created.projectRoot));
  const staleAuditMutations = changedLeafPaths(beforeStaleTree, afterStaleTree);
  const staleReadbackProcess = fx.invoke({
    actor: 'codex', operation: 'stale-transfer-readback', script: fx.adapters.codex,
    args: ['resume', '--root', created.projectRoot, '--json'], presentation: { root: '<project-root>' },
  });
  const staleReadback = fx.requireSuccess(staleReadbackProcess, 'stale-transfer-readback');

  const transferSource = 'codex';
  const transferProcess = fx.invoke({
    actor: 'codex', operation: 'explicit-controller-transfer', script: fx.adapters.codex,
    args: [
      'transfer-controller', '--root', created.projectRoot, '--held', codexCheckpoint.updated_at,
      '--from', transferSource, '--to', 'claude_code', '--reason', 'Move the sequential demo writer to Claude Code', '--json',
    ],
    presentation: { from: transferSource, to: 'claude_code', held: '<timestamp>', reason: 'Move the sequential demo writer to Claude Code' },
  });
  fx.requireSuccess(transferProcess, 'explicit-controller-transfer');
  sequence.push({ actor: 'codex', operation: 'transfer-controller', outcome: 'accepted' });

  const claudeAfterProcess = fx.invoke({
    actor: 'claude_code', operation: 'claude-resume-after-transfer', script: fx.adapters.claude_code,
    args: ['resume', '--root', created.projectRoot, '--json'], presentation: { root: '<project-root>' },
  });
  const claudeAfter = fx.requireSuccess(claudeAfterProcess, 'claude-resume-after-transfer');
  sequence.push({ actor: 'claude_code', operation: 'resume', outcome: 'writer' });

  const claudeCheckpointProcess = fx.invoke({
    actor: 'claude_code', operation: 'claude-checkpoint-after-transfer', script: fx.adapters.claude_code,
    args: logArgs(created.projectRoot, claudeAfter.updated_at, 'Advance the sequential collaboration proof', 'verification', 'Verify the former controller is read-only'),
    presentation: { stage: 'verification', next_step: 'Verify the former controller is read-only', held: '<timestamp>' },
  });
  fx.requireSuccess(claudeCheckpointProcess, 'claude-checkpoint-after-transfer');
  sequence.push({ actor: 'claude_code', operation: 'checkpoint', outcome: 'accepted' });

  const codexReadProcess = fx.invoke({
    actor: 'codex', operation: 'codex-read-after-transfer', script: fx.adapters.codex,
    args: ['resume', '--root', created.projectRoot, '--json'], presentation: { root: '<project-root>' },
  });
  const codexRead = fx.requireSuccess(codexReadProcess, 'codex-read-after-transfer');
  const finalCheckpoint = factView(codexRead);
  sequence.push({ actor: 'codex', operation: 'resume', outcome: 'read-only' });

  const beforeCodexWrite = fx.stateBytes(created.projectRoot);
  const beforeCodexTree = fx.rawTree(created.projectRoot);
  const beforeCodexTreePresented = fx.presentedTree(created.projectRoot);
  const codexRejectedProcess = fx.invoke({
    actor: 'codex', operation: 'codex-write-after-transfer', script: fx.adapters.codex,
    args: logArgs(created.projectRoot, codexRead.updated_at, 'Attempt a write after controller transfer', 'verification', 'This rejected step must not persist'),
    presentation: { stage: 'verification', next_step: 'This rejected step must not persist', held: '<timestamp>' },
  });
  const codexRejected = fx.requireRejection(codexRejectedProcess, 'codex-write-after-transfer');
  const afterCodexTree = fx.rawTree(created.projectRoot);
  const afterCodexTreePresented = fx.presentedTree(created.projectRoot);
  const codexStateUnchanged = beforeCodexWrite.equals(fx.stateBytes(created.projectRoot));
  const codexTreeUnchanged = equal(beforeCodexTree, afterCodexTree);
  sequence.push({ actor: 'codex', operation: 'checkpoint', outcome: 'rejected' });

  const expectedInitial = {
    project_goal: goal,
    agent_mode: 'multi-light',
    controller: 'codex',
    stage: 'implementation',
    active_task: 'modules/M-demo-collaboration/tasks/T-collaboration-proof.md',
    status: 'in_progress',
    next_step: 'Transfer controller ownership to Claude Code',
  };
  const expectedFinal = {
    ...expectedInitial,
    controller: 'claude_code',
    stage: 'verification',
    next_step: 'Verify the former controller is read-only',
  };
  const expectedClaudeRejection = {
    ok: false, error: 'v3 checkpoint requires --agent equal to current controller: codex',
  };
  const expectedCodexRejection = {
    ok: false, error: 'v3 checkpoint requires --agent equal to current controller: claude_code',
  };
  const expectedStaleRejection = {
    ok: false, error: 'compare-before-write conflict; controller was not transferred',
  };
  return {
    title: 'Sequential collaboration through explicit controller transfer',
    commands: fx.commands.slice(commandStart),
    results: resultSelection(fx.results.slice(resultStart)),
    sequence,
    initial_checkpoint: initialCheckpoint,
    final_checkpoint: finalCheckpoint,
    rejections: {
      claude_before_transfer: {
        exit_code: claudeRejectedProcess.status,
        result: { ok: claudeRejected.ok, error: claudeRejected.error },
        error: claudeRejected.error,
        state_unchanged: claudeStateUnchanged,
        tree_snapshot: {
          before: beforeClaudeTreePresented,
          after: afterClaudeTreePresented,
          unchanged: claudeTreeUnchanged,
        },
      },
      codex_after_transfer: {
        exit_code: codexRejectedProcess.status,
        result: { ok: codexRejected.ok, error: codexRejected.error },
        error: codexRejected.error,
        state_unchanged: codexStateUnchanged,
        tree_snapshot: {
          before: beforeCodexTreePresented,
          after: afterCodexTreePresented,
          unchanged: codexTreeUnchanged,
        },
      },
    },
    stale_transfer: {
      exit_code: staleTransferProcess.status,
      result: { ok: staleTransferRejected.ok, error: staleTransferRejected.error },
      controller_before: staleControllerBefore,
      controller_after: staleReadback.controller,
      state_unchanged: staleStateUnchanged,
      audit_mutations: staleAuditMutations,
      tree_snapshot: { before: beforeStaleTreePresented, after: afterStaleTreePresented },
    },
    assertions: [
      checkedAssertion('Claude Code sees the identical Codex checkpoint facts', initialCheckpoint, expectedInitial),
      checkedAssertion('Claude Code write rejects before transfer', claudeRejectedProcess.status, 1),
      checkedAssertion('Claude Code rejection is exact', {
        ok: claudeRejected.ok, error: claudeRejected.error,
      }, expectedClaudeRejection),
      checkedAssertion('rejected Claude Code write leaves state unchanged', claudeStateUnchanged, true),
      checkedAssertion('rejected Claude Code write leaves the complete TaskMem tree unchanged', claudeTreeUnchanged, true),
      checkedAssertion('stale transfer rejects with conflict status', staleTransferProcess.status, 3),
      checkedAssertion('stale transfer conflict result is exact', {
        ok: staleTransferRejected.ok, error: staleTransferRejected.error,
      }, expectedStaleRejection),
      checkedAssertion('stale transfer leaves STATE unchanged', staleStateUnchanged, true),
      checkedAssertion('stale transfer leaves controller ownership unchanged', staleReadback.controller, 'codex'),
      checkedAssertion('stale transfer records only the honest conflict audit mutation', staleAuditMutations, ['conflicts.log']),
      checkedAssertion('transfer source argument matches the published Codex identity', transferSource, 'codex'),
      checkedAssertion('explicit transfer moves controller ownership', claudeAfter.controller, 'claude_code'),
      checkedAssertion('Claude Code advances and checkpoints after transfer', finalCheckpoint, expectedFinal),
      checkedAssertion('Codex remains able to read after transfer', factView(codexRead), expectedFinal),
      checkedAssertion('Codex write rejects after transfer', codexRejectedProcess.status, 1),
      checkedAssertion('Codex rejection is exact', {
        ok: codexRejected.ok, error: codexRejected.error,
      }, expectedCodexRejection),
      checkedAssertion('rejected Codex write leaves state unchanged', codexStateUnchanged, true),
      checkedAssertion('rejected Codex write leaves the complete TaskMem tree unchanged', codexTreeUnchanged, true),
    ],
  };
}
