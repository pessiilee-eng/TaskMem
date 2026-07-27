import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { initializeProject, validateProject } from '../lib/core.mjs';
import { activateProject, planActivation } from '../lib/activation.mjs';
import { runTaskmemCli } from '../bin/taskmem.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'taskmem-activation-')));
  const projects = join(home, 'projects');
  mkdirSync(projects);
  const env = { HOME: home, PATH: process.env.PATH || '', TASKMEM_HOME: packageRoot };
  const context = { home, env, taskmemHome: packageRoot };
  const proposal = {
    kind: 'new',
    project_name: 'Reliable Checkpoints',
    slug: 'reliable-checkpoints',
    project_goal: 'Build a local tool that turns coding-agent work into reliable project checkpoints.',
    project_parent: projects,
    agent_mode: 'multi-light',
    controller: 'codex',
    stage: 'discovery',
    next_step: 'Write the first acceptance test',
    source_session: 'codex://activation-test',
  };
  return { home, projects, env, context, proposal, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

function initializeFromProposal(root, proposal) {
  return initializeProject({
    root,
    'project-name': proposal.project_name,
    goal: proposal.project_goal,
    'agent-mode': proposal.agent_mode,
    controller: proposal.controller,
    stage: proposal.stage,
    'next-step': proposal.next_step,
    ...(proposal.source_session ? { 'source-session': proposal.source_session } : {}),
  });
}

function expectedFacts(proposal) {
  return {
    project_name: proposal.project_name,
    project_goal: proposal.project_goal,
    agent_mode: proposal.agent_mode,
    controller: proposal.controller,
    stage: proposal.stage,
    next_step: proposal.next_step,
  };
}

test('new activation planning is deterministic and creates no directory before exact confirmation', () => {
  const fx = fixture();
  try {
    const first = planActivation(fx.proposal, fx.context);
    const second = planActivation(fx.proposal, fx.context);
    assert.deepEqual(first, second);
    assert.equal(first.kind, 'taskmem.activation-plan');
    assert.equal(first.version, 1);
    assert.match(first.plan_sha256, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.root, join(fx.projects, 'reliable-checkpoints'));
    assert.equal(existsSync(first.root), false);
    assert.throws(
      () => activateProject(first, { confirmedPlanSha256: `sha256:${'f'.repeat(64)}` }, fx.context),
      /confirmation digest/i,
    );
    assert.equal(existsSync(first.root), false);
  } finally { fx.cleanup(); }
});

test('proposal union rejects missing, unknown, cross-shape, unsafe, and oversized values', () => {
  const fx = fixture();
  try {
    const invalid = [
      { ...fx.proposal, sentence: 'please make a project' },
      { ...fx.proposal, existing_root: fx.projects },
      { ...fx.proposal, slug: '../escape' },
      { ...fx.proposal, slug: 'Not-Kebab' },
      { ...fx.proposal, agent_mode: 'multi' },
      { ...fx.proposal, controller: 'other' },
      { ...fx.proposal, stage: 'bad\nstage' },
      { ...fx.proposal, project_goal: 'x'.repeat(4097) },
      { ...fx.proposal, project_name: '' },
      { ...fx.proposal, project_parent: 'relative/projects' },
    ];
    for (const proposal of invalid) assert.throws(() => planActivation(proposal, fx.context));
    const existing = {
      kind: 'existing', existing_root: fx.projects, project_name: 'Existing', project_goal: 'Keep continuity',
      agent_mode: 'single', controller: 'codex', stage: 'discovery', next_step: 'Validate root', slug: 'forbidden',
    };
    assert.throws(() => planActivation(existing, fx.context), /key|shape|slug/i);
  } finally { fx.cleanup(); }
});

test('new activation refuses collisions, symlink parents, unwritable parents, and apply-time drift', () => {
  const fx = fixture();
  try {
    const plan = planActivation(fx.proposal, fx.context);
    mkdirSync(plan.root);
    assert.throws(() => activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context), /drift|collision|exists/i);
    assert.equal(readdirSync(plan.root).length, 0);
    assert.throws(() => planActivation(fx.proposal, fx.context), /collision|exists/i);
    rmSync(plan.root, { recursive: true });

    const realParent = join(fx.home, 'real-parent');
    const linkedParent = join(fx.home, 'linked-parent');
    mkdirSync(realParent);
    symlinkSync(realParent, linkedParent);
    assert.throws(() => planActivation({ ...fx.proposal, project_parent: linkedParent }, fx.context), /symbolic|real|canonical/i);

    chmodSync(realParent, 0o500);
    assert.throws(() => planActivation({ ...fx.proposal, project_parent: realParent }, fx.context), /writable|permission/i);
  } finally {
    if (existsSync(join(fx.home, 'real-parent'))) chmodSync(join(fx.home, 'real-parent'), 0o700);
    fx.cleanup();
  }
});

test('activation rejects intermediate symbolic links and non-directory path ancestors', () => {
  const fx = fixture();
  try {
    const realContainer = join(fx.home, 'real-container');
    const projects = join(realContainer, 'projects');
    const aliasContainer = join(fx.home, 'alias-container');
    mkdirSync(projects, { recursive: true });
    symlinkSync(realContainer, aliasContainer);
    assert.throws(
      () => planActivation({ ...fx.proposal, project_parent: join(aliasContainer, 'projects') }, fx.context),
      /symbolic|canonical|physical/i,
    );

    const existing = join(realContainer, 'existing');
    mkdirSync(existing);
    const existingProposal = {
      kind: 'existing', existing_root: join(aliasContainer, 'existing'), project_name: 'Existing Alias',
      project_goal: 'Reject an intermediate alias', agent_mode: 'single', controller: 'codex',
      stage: 'verification', next_step: 'Use the physical root',
    };
    assert.throws(() => planActivation(existingProposal, fx.context), /symbolic|canonical|physical/i);

    const fileAncestor = join(fx.home, 'not-a-directory');
    writeFileSync(fileAncestor, 'file\n');
    assert.throws(
      () => planActivation({ ...fx.proposal, project_parent: join(fileAncestor, 'projects') }, fx.context),
      /directory|ancestor/i,
    );
  } finally { fx.cleanup(); }
});

test('new activation never follows a planned-root alias into an external matching v3 project', () => {
  const fx = fixture();
  try {
    const plan = planActivation(fx.proposal, fx.context);
    const external = join(fx.home, 'external-matching-project');
    mkdirSync(external);
    initializeFromProposal(external, fx.proposal);
    symlinkSync(external, plan.root);
    assert.throws(
      () => activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context),
      /symbolic|alias|collision|drift/i,
    );
    assert.equal(lstatSync(plan.root).isSymbolicLink(), true);
    assert.equal(existsSync(join(external, '.taskmem', 'READY')), true);
  } finally { fx.cleanup(); }
});

test('activation applies initialize validate fresh adapter resume and exact readback in order', () => {
  const fx = fixture();
  try {
    const events = [];
    const context = {
      ...fx.context,
      initializeProject(args) { events.push('initialize'); return initializeProject(args); },
      validateProject(root) { events.push('validate'); return validateProject(root); },
      spawnSync(command, args, options) { events.push('adapter-resume'); return spawnSync(command, args, options); },
    };
    const plan = planActivation(fx.proposal, context);
    const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
    assert.equal(result.activation_complete, true);
    assert.deepEqual(events, ['initialize', 'validate', 'adapter-resume']);
    assert.deepEqual(Object.fromEntries(Object.keys(expectedFacts(fx.proposal)).map(key => [key, result[key]])), expectedFacts(fx.proposal));
    assert.equal(result.schema, '3.0');
    assert.equal(result.compatibility, 'read-write');
    assert.equal(lstatSync(join(plan.root, '.taskmem', 'READY')).isFile(), true);
    assert.match(readFileSync(join(plan.root, '.taskmem', 'STATE.md'), 'utf8'), /source_session_ref: "codex:\/\/activation-test"/);
    assert.match(
      readFileSync(join(plan.root, '.taskmem', 'STATE.md'), 'utf8'),
      /last_checkpoint_ref: "archive\/checkpoints\/checkpoint-[0-9A-Za-z-]+-[a-f0-9]{64}\.json"/,
    );
    assert.equal(readdirSync(join(plan.root, '.taskmem', 'archive', 'checkpoints')).length, 1);

    const repeated = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
    assert.equal(repeated.activation_complete, true);
    assert.equal(repeated.idempotent, true);
  } finally { fx.cleanup(); }
});

for (const failure of ['initialize', 'validate', 'adapter']) {
  test(`${failure} failure never reports activation complete and safely removes only owned TaskMem content`, () => {
    const fx = fixture();
    try {
      const context = { ...fx.context };
      if (failure === 'initialize') context.initializeProject = () => { throw new Error('injected initialize failure'); };
      if (failure === 'validate') context.validateProject = () => ({ valid: false, schema: 'mismatch' });
      if (failure === 'adapter') context.spawnSync = () => ({ status: 0, stdout: `${JSON.stringify({ ...expectedFacts(fx.proposal), schema: '3.0', compatibility: 'read-write', project_goal: 'mismatch' })}\n`, stderr: '' });
      const plan = planActivation(fx.proposal, context);
      const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
      assert.equal(result.activation_complete, false);
      assert.equal(existsSync(plan.root), false);
      assert.deepEqual(result.incomplete_paths, []);
    } finally { fx.cleanup(); }
  });
}

test('installed adapter resume is bounded and reports timeout, signal, spawn, status, malformed, and excess-output failures', () => {
  const cases = [
    {
      name: 'timeout', expected: /timed out/i,
      child: { status: null, signal: 'SIGTERM', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), stdout: '', stderr: '' },
    },
    { name: 'signal', expected: /signal.*SIGKILL/i, child: { status: null, signal: 'SIGKILL', stdout: '', stderr: '' } },
    {
      name: 'spawn', expected: /could not be started/i,
      child: { status: null, signal: null, error: Object.assign(new Error('missing'), { code: 'ENOENT' }), stdout: '', stderr: '' },
    },
    { name: 'status', expected: /status 7/i, child: { status: 7, signal: null, stdout: '', stderr: 'failed' } },
    { name: 'malformed', expected: /invalid JSON/i, child: { status: 0, signal: null, stdout: '{', stderr: '' } },
    { name: 'excess output', expected: /output limit/i, child: { status: 0, signal: null, stdout: 'x'.repeat(70_000), stderr: '' } },
  ];
  for (const failure of cases) {
    const fx = fixture();
    try {
      let options;
      const context = {
        ...fx.context,
        spawnSync(_command, _args, received) {
          options = received;
          return failure.child;
        },
      };
      const plan = planActivation(fx.proposal, context);
      const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
      assert.equal(result.activation_complete, false, failure.name);
      assert.equal(existsSync(plan.root), false, failure.name);
      assert.deepEqual(result.incomplete_paths, [], failure.name);
      assert.match(result.error, failure.expected, failure.name);
      assert.equal(options.timeout, 2_000, `${failure.name} timeout`);
      assert.equal(options.maxBuffer, 65_536, `${failure.name} maxBuffer`);
    } finally { fx.cleanup(); }
  }
});

test('incomplete cleanup preserves user content and reports the exact incomplete root', () => {
  const fx = fixture();
  try {
    const context = {
      ...fx.context,
      initializeProject({ root }) {
        writeFileSync(join(root, 'user-owned.txt'), 'preserve me\n');
        throw new Error('injected failure with user content');
      },
    };
    const plan = planActivation(fx.proposal, context);
    const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
    assert.equal(result.activation_complete, false);
    assert.deepEqual(result.incomplete_paths, [plan.root]);
    assert.equal(readFileSync(join(plan.root, 'user-owned.txt'), 'utf8'), 'preserve me\n');
  } finally { fx.cleanup(); }
});

test('cleanup preserves a matching replacement when the invocation-owned root was renamed', () => {
  const fx = fixture();
  const moved = join(fx.projects, 'invocation-owned-moved');
  try {
    const context = {
      ...fx.context,
      validateProject(root) {
        renameSync(root, moved);
        mkdirSync(root);
        cpSync(join(moved, '.taskmem'), join(root, '.taskmem'), { recursive: true });
        return { valid: false, schema: 'injected-root-replacement' };
      },
    };
    const plan = planActivation(fx.proposal, context);
    const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
    assert.equal(result.activation_complete, false);
    assert.deepEqual(result.incomplete_paths, [plan.root]);
    assert.equal(existsSync(join(plan.root, '.taskmem', 'READY')), true);
    assert.equal(existsSync(join(moved, '.taskmem', 'READY')), true);
  } finally { fx.cleanup(); }
});

test('cleanup uncertainty is exception-safe and preserves an unreadable owned root', () => {
  const fx = fixture();
  let plan;
  try {
    const context = {
      ...fx.context,
      validateProject(root) {
        chmodSync(root, 0o000);
        return { valid: false, schema: 'injected-unreadable-root' };
      },
    };
    plan = planActivation(fx.proposal, context);
    const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, context);
    assert.equal(result.activation_complete, false);
    assert.deepEqual(result.incomplete_paths, [plan.root]);
    assert.match(result.error, /validation|cleanup|inspect|permission/i);
  } finally {
    if (plan && existsSync(plan.root)) chmodSync(plan.root, 0o700);
    fx.cleanup();
  }
});

test('existing activation uses only the explicit real root and never falls back to cwd', () => {
  const fx = fixture();
  try {
    const root = join(fx.home, 'existing repository');
    const unrelated = join(fx.home, 'unrelated-cwd');
    mkdirSync(root);
    mkdirSync(unrelated);
    const proposal = {
      kind: 'existing', existing_root: root, project_name: 'Existing Repository',
      project_goal: 'Add reliable project continuity to the existing repository.', agent_mode: 'single',
      controller: 'claude_code', stage: 'discovery', next_step: 'Validate the real repository root',
    };
    const plan = planActivation(proposal, { ...fx.context, cwd: unrelated });
    assert.equal(plan.root, root);
    const result = activateProject(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...fx.context, cwd: unrelated });
    assert.equal(result.activation_complete, true);
    assert.equal(existsSync(join(root, '.taskmem', 'READY')), true);
    assert.equal(existsSync(join(unrelated, '.taskmem')), false);

    const alias = join(fx.home, 'existing-alias');
    symlinkSync(root, alias);
    assert.throws(() => planActivation({ ...proposal, existing_root: alias }, fx.context), /symbolic|real|canonical/i);
  } finally { fx.cleanup(); }
});

function cliFixture() {
  const fx = fixture();
  const chunks = { stdout: '', stderr: '' };
  const io = {
    context: fx.context, env: fx.env, isTTY: false,
    stdout: { write(value) { chunks.stdout += value; } },
    stderr: { write(value) { chunks.stderr += value; } },
  };
  return { ...fx, chunks, io };
}

test('activate CLI keeps JSON stdout clean and requires exact non-TTY confirmation', async () => {
  const fx = cliFixture();
  try {
    const encoded = JSON.stringify(fx.proposal);
    assert.equal(await runTaskmemCli(['activate', '--proposal-json', encoded, '--dry-run', '--json'], fx.io), 0);
    const plan = JSON.parse(fx.chunks.stdout);
    assert.equal(plan.kind, 'taskmem.activation-plan');
    assert.equal(fx.chunks.stderr, '');
    assert.equal(existsSync(plan.root), false);

    fx.chunks.stdout = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-json', encoded, '--json'], fx.io), 0);
    assert.equal(fx.chunks.stdout, '');
    assert.match(fx.chunks.stderr, /confirm-plan/i);
  } finally { fx.cleanup(); }
});

test('activate CLI treats --proposal-file as caller-owned and preserves it on every outcome', async () => {
  const fx = cliFixture();
  try {
    const proposalFile = join(fx.home, 'activation proposal.json');
    const proposalBytes = Buffer.from(`${JSON.stringify(fx.proposal)}\n`);
    writeFileSync(proposalFile, proposalBytes, { mode: 0o600 });
    const proposalIdentity = lstatSync(proposalFile);
    assert.equal(await runTaskmemCli(['activate', '--proposal-file', proposalFile, '--dry-run', '--json'], fx.io), 0, fx.chunks.stderr);
    const plan = JSON.parse(fx.chunks.stdout);
    assert.deepEqual(readFileSync(proposalFile), proposalBytes);
    assert.equal(lstatSync(proposalFile).ino, proposalIdentity.ino);

    const applyFile = join(fx.home, 'activation apply.json');
    const applyBytes = Buffer.from(`${JSON.stringify(fx.proposal)}\n`);
    writeFileSync(applyFile, applyBytes, { mode: 0o600 });
    const applyIdentity = lstatSync(applyFile);
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['activate', '--proposal-file', applyFile, '--confirm-plan', plan.plan_sha256, '--json'], fx.io), 0, fx.chunks.stderr);
    assert.equal(JSON.parse(fx.chunks.stdout).activation_complete, true);
    assert.deepEqual(readFileSync(applyFile), applyBytes);
    assert.equal(lstatSync(applyFile).ino, applyIdentity.ino);
    assert.equal(lstatSync(applyFile).mode & 0o777, applyIdentity.mode & 0o777);

    const malformed = join(fx.home, 'malformed proposal.json');
    const malformedBytes = Buffer.from('{');
    writeFileSync(malformed, malformedBytes, { mode: 0o600 });
    const malformedIdentity = lstatSync(malformed);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-file', malformed, '--dry-run', '--json'], fx.io), 0);
    assert.deepEqual(readFileSync(malformed), malformedBytes);
    assert.equal(lstatSync(malformed).ino, malformedIdentity.ino);

    const invalid = join(fx.home, 'invalid caller proposal.json');
    writeFileSync(invalid, `${JSON.stringify({ ...fx.proposal, slug: '../invalid' })}\n`, { mode: 0o600 });
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-file', invalid, '--dry-run', '--json'], fx.io), 0);
    assert.equal(existsSync(invalid), true);

    const unconfirmed = join(fx.home, 'unconfirmed caller proposal.json');
    writeFileSync(unconfirmed, `${JSON.stringify({ ...fx.proposal, slug: 'caller-unconfirmed' })}\n`, { mode: 0o600 });
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-file', unconfirmed, '--json'], fx.io), 0);
    assert.equal(existsSync(unconfirmed), true);

    const oversized = join(fx.home, 'oversized proposal.json');
    const oversizedBytes = Buffer.from('x'.repeat(65_537));
    writeFileSync(oversized, oversizedBytes, { mode: 0o600 });
    const oversizedIdentity = lstatSync(oversized);
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-file', oversized, '--dry-run', '--json'], fx.io), 0);
    assert.deepEqual(readFileSync(oversized), oversizedBytes);
    assert.equal(lstatSync(oversized).ino, oversizedIdentity.ino);
    assert.match(fx.chunks.stderr, /byte limit|too large/i);

    const unsafe = join(fx.home, 'unsafe-proposal.json');
    writeFileSync(unsafe, `${JSON.stringify(fx.proposal)}\n`, { mode: 0o644 });
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['activate', '--proposal-file', unsafe, '--dry-run', '--json'], fx.io), 0);
    assert.equal(existsSync(unsafe), true);
    assert.match(fx.chunks.stderr, /0600|permission|mode/i);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects --consume-proposal-file for valid input before activation or file mutation', async () => {
  const fx = cliFixture();
  try {
    const proposalFile = join(fx.home, 'creator-owned-valid.json');
    const proposalBytes = Buffer.from(`${JSON.stringify(fx.proposal)}\n`);
    writeFileSync(proposalFile, proposalBytes, { mode: 0o600 });
    const proposalIdentity = lstatSync(proposalFile);
    const plan = planActivation(fx.proposal, fx.context);
    assert.notEqual(await runTaskmemCli([
      'activate', '--consume-proposal-file', proposalFile, '--confirm-plan', plan.plan_sha256, '--json',
    ], fx.io), 0);
    assert.deepEqual(readFileSync(proposalFile), proposalBytes);
    assert.equal(lstatSync(proposalFile).ino, proposalIdentity.ino);
    assert.equal(lstatSync(proposalFile).mode & 0o777, proposalIdentity.mode & 0o777);
    assert.equal(existsSync(plan.root), false);
    assert.match(fx.chunks.stderr, /--proposal-file/);
    assert.match(fx.chunks.stderr, /creator.*(?:remove|cleanup)|creator-owned/i);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects a bare --consume-proposal-file before using proposal JSON', async () => {
  const fx = cliFixture();
  try {
    const plan = planActivation(fx.proposal, fx.context);
    assert.notEqual(await runTaskmemCli([
      'activate', '--proposal-json', JSON.stringify(fx.proposal), '--consume-proposal-file',
      '--confirm-plan', plan.plan_sha256, '--json',
    ], fx.io), 0);
    assert.equal(fx.chunks.stdout, '');
    assert.equal(existsSync(plan.root), false);
    assert.match(fx.chunks.stderr, /--consume-proposal-file is disabled/i);
    assert.match(fx.chunks.stderr, /--proposal-file/);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects a duplicate final bare --consume-proposal-file before using proposal JSON', async () => {
  const fx = cliFixture();
  try {
    const plan = planActivation(fx.proposal, fx.context);
    const unusedPath = join(fx.home, 'must-not-be-opened.json');
    assert.notEqual(await runTaskmemCli([
      'activate', '--proposal-json', JSON.stringify(fx.proposal),
      '--consume-proposal-file', unusedPath, '--consume-proposal-file',
      '--confirm-plan', plan.plan_sha256, '--json',
    ], fx.io), 0);
    assert.equal(fx.chunks.stdout, '');
    assert.equal(existsSync(unusedPath), false);
    assert.equal(existsSync(plan.root), false);
    assert.match(fx.chunks.stderr, /--consume-proposal-file is disabled/i);
    assert.match(fx.chunks.stderr, /--proposal-file/);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects --consume-proposal-file equals form before using proposal JSON', async () => {
  const fx = cliFixture();
  try {
    const plan = planActivation(fx.proposal, fx.context);
    const unusedPath = join(fx.home, 'equals-form-must-not-be-opened.json');
    assert.notEqual(await runTaskmemCli([
      'activate', '--proposal-json', JSON.stringify(fx.proposal),
      `--consume-proposal-file=${unusedPath}`,
      '--confirm-plan', plan.plan_sha256, '--json',
    ], fx.io), 0);
    assert.equal(fx.chunks.stdout, '');
    assert.equal(existsSync(unusedPath), false);
    assert.equal(existsSync(plan.root), false);
    assert.match(fx.chunks.stderr, /--consume-proposal-file is disabled/i);
    assert.match(fx.chunks.stderr, /--proposal-file/);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects --consume-proposal-file for malformed input without reading or changing it', async () => {
  const fx = cliFixture();
  try {
    const proposalFile = join(fx.home, 'creator-owned-malformed.json');
    const proposalBytes = Buffer.from('{');
    writeFileSync(proposalFile, proposalBytes, { mode: 0o600 });
    const proposalIdentity = lstatSync(proposalFile);
    assert.notEqual(await runTaskmemCli([
      'activate', '--consume-proposal-file', proposalFile, '--dry-run', '--json',
    ], fx.io), 0);
    assert.deepEqual(readFileSync(proposalFile), proposalBytes);
    assert.equal(lstatSync(proposalFile).ino, proposalIdentity.ino);
    assert.match(fx.chunks.stderr, /--proposal-file/);
    assert.match(fx.chunks.stderr, /creator.*(?:remove|cleanup)|creator-owned/i);
  } finally { fx.cleanup(); }
});

test('activate CLI rejects --consume-proposal-file for oversized input without reading or changing it', async () => {
  const fx = cliFixture();
  try {
    const proposalFile = join(fx.home, 'creator-owned-oversized.json');
    const proposalBytes = Buffer.from('x'.repeat(65_537));
    writeFileSync(proposalFile, proposalBytes, { mode: 0o600 });
    const proposalIdentity = lstatSync(proposalFile);
    assert.notEqual(await runTaskmemCli([
      'activate', '--consume-proposal-file', proposalFile, '--dry-run', '--json',
    ], fx.io), 0);
    assert.deepEqual(readFileSync(proposalFile), proposalBytes);
    assert.equal(lstatSync(proposalFile).ino, proposalIdentity.ino);
    assert.match(fx.chunks.stderr, /--proposal-file/);
    assert.match(fx.chunks.stderr, /creator.*(?:remove|cleanup)|creator-owned/i);
  } finally { fx.cleanup(); }
});
