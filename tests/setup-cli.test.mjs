import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runTaskmemCli } from '../bin/taskmem.mjs';
import { buildUninstallPlan } from '../lib/setup.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture({ tty = false, answer = '' } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'taskmem-setup-cli-'));
  for (const path of ['.local/bin', 'projects', '.codex']) mkdirSync(join(home, path), { recursive: true });
  const chunks = { stdout: '', stderr: '' };
  const env = { HOME: home, PATH: join(home, '.local/bin'), TASKMEM_HOME: join(home, '.taskmem') };
  const context = {
    platform: 'linux', nodeVersion: '20.0.0', home, env,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    sourceRoot: packageRoot, packageRoot, tmpdir: '/var/tmp/taskmem-tests', npmCache: '/var/cache/npm-test',
  };
  const io = {
    context, env, isTTY: tty,
    stdout: { write(value) { chunks.stdout += value; } },
    stderr: { write(value) { chunks.stderr += value; } },
    async prompt() { return answer; },
  };
  return { home, chunks, io, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

function crashWithOwnedSetupStage(fx) {
  const args = { agents: 'codex', env: fx.io.env, home: fx.home };
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args, context: fx.io.context });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildSetupPlan(value.args, value.context); api.applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, onSetupEvent(label) { if (label === 'stage-ready') process.kill(process.pid, 'SIGKILL'); } });`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
  assert.equal(child.signal, 'SIGKILL', child.stderr || child.stdout);
  const stages = readdirSync(fx.home).filter(name => name.includes('.setup-stage-'));
  assert.equal(stages.length, 1);
  const stage = realpathSync(join(fx.home, stages[0]));
  const metadata = join(stage, '.taskmem-setup-stage.json');
  assert.equal(lstatSync(stage).isDirectory(), true);
  assert.equal(lstatSync(stage).mode & 0o777, 0o700);
  assert.equal(lstatSync(metadata).mode & 0o777, 0o600);
  return { stage, metadata };
}

test('setup dry-run JSON writes exactly one plan line to stdout and preview only to stderr', async () => {
  const fx = fixture();
  try {
    const code = await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io);
    assert.equal(code, 0);
    assert.equal(fx.chunks.stdout.trim().split('\n').length, 1);
    assert.equal(JSON.parse(fx.chunks.stdout).kind, 'taskmem.setup-plan');
    assert.equal(fx.chunks.stderr, '');
  } finally { fx.cleanup(); }
});

test('non-TTY mutation requires exact --confirm-plan and errors remain off stdout', async () => {
  const fx = fixture();
  try {
    const code = await runTaskmemCli(['setup', '--agents', 'codex', '--json'], fx.io);
    assert.notEqual(code, 0);
    assert.equal(fx.chunks.stdout, '');
    assert.match(fx.chunks.stderr, /confirm-plan/i);
  } finally { fx.cleanup(); }
});

test('non-TTY setup accepts the exact current --confirm-plan digest', async () => {
  const fx = fixture();
  try {
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    const digest = JSON.parse(fx.chunks.stdout).plan_sha256;
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    const code = await runTaskmemCli(['setup', '--agents', 'codex', '--confirm-plan', digest, '--json'], fx.io);
    assert.equal(code, 0);
    assert.equal(JSON.parse(fx.chunks.stdout).ok, true);
    assert.equal(fx.chunks.stderr, '');
  } finally { fx.cleanup(); }
});

test('TTY setup prints preview and prompt to stderr and accepts the exact digest', async () => {
  const fx = fixture({ tty: true, answer: 'yes' });
  try {
    const code = await runTaskmemCli(['setup', '--agents', 'codex', '--json'], fx.io);
    assert.equal(code, 0);
    assert.match(fx.chunks.stderr, /TaskMem setup preview/i);
    assert.equal(fx.chunks.stdout.trim().split('\n').length, 1);
    assert.equal(JSON.parse(fx.chunks.stdout).ok, true);
  } finally { fx.cleanup(); }
});

test('CLI uninstall recovery confirmation performs recovery only before a fresh confirmed uninstall', async () => {
  const fx = fixture();
  try {
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    const setupDigest = JSON.parse(fx.chunks.stdout).plan_sha256;
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--confirm-plan', setupDigest, '--json'], fx.io), 0);
    const args = { agents: 'codex', env: fx.io.env, home: fx.home };
    const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
    const payload = JSON.stringify({ args, context: fx.io.context });
    const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildUninstallPlan(value.args, value.context); try { api.applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, uninstallCrashAt: 'after-launcher' }); } catch (error) { if (!error.simulatedCrash) throw error; process.exit(86); }`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
    assert.equal(child.status, 86, child.stderr || child.stdout);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.equal(await runTaskmemCli(['uninstall', '--dry-run', '--json'], fx.io), 0);
    const recoveryDigest = JSON.parse(fx.chunks.stdout).plan_sha256;
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['uninstall', '--confirm-plan', recoveryDigest, '--json'], fx.io), 0, fx.chunks.stderr);
    assert.equal(JSON.parse(fx.chunks.stdout).recovered, true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['uninstall', '--dry-run', '--json'], fx.io), 0);
    const uninstallDigest = JSON.parse(fx.chunks.stdout).plan_sha256;
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['uninstall', '--confirm-plan', uninstallDigest, '--json'], fx.io), 0, fx.chunks.stderr);
    assert.equal(JSON.parse(fx.chunks.stdout).uninstalled, true);
  } finally { fx.cleanup(); }
});

test('interrupted setup CLI preview and no-confirm are write-free, then confirmed recovery is recovery-only', async () => {
  const fx = fixture();
  try {
    const args = { agents: 'codex', env: fx.io.env, home: fx.home };
    const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
    const payload = JSON.stringify({ args, context: fx.io.context });
    const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildSetupPlan(value.args, value.context); try { api.applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, transaction: { crashAt: 'after-codex' } }); } catch (error) { if (!/simulated process death/i.test(error.message)) throw error; process.exit(86); }`;
    assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', source, payload]).status, 86);
    const evidenceBefore = readdirSync(fx.home).sort();
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    const recovery = JSON.parse(fx.chunks.stdout);
    assert.equal(recovery.kind, 'taskmem.recovery-plan');
    assert.equal(recovery.recovery_type, 'setup');
    assert.deepEqual(readdirSync(fx.home).sort(), evidenceBefore);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['setup', '--agents', 'codex', '--json'], fx.io), 0);
    assert.deepEqual(readdirSync(fx.home).sort(), evidenceBefore);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--confirm-plan', recovery.plan_sha256, '--json'], fx.io), 0, fx.chunks.stderr);
    assert.equal(JSON.parse(fx.chunks.stdout).recovered, true);
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    assert.equal(JSON.parse(fx.chunks.stdout).kind, 'taskmem.setup-plan');
  } finally { fx.cleanup(); }
});

test('interrupted uninstall CLI dry-run and no-confirm are zero-write recovery previews', async () => {
  const fx = fixture();
  try {
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    const setupDigest = JSON.parse(fx.chunks.stdout).plan_sha256;
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--confirm-plan', setupDigest, '--json'], fx.io), 0);
    const args = { agents: 'codex', env: fx.io.env, home: fx.home };
    const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
    const payload = JSON.stringify({ args, context: fx.io.context });
    const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildUninstallPlan(value.args, value.context); try { api.applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, uninstallCrashAt: 'after-launcher' }); } catch (error) { if (!error.simulatedCrash) throw error; process.exit(86); }`;
    assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', source, payload]).status, 86);
    const evidenceBefore = readdirSync(fx.home).sort();
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.equal(await runTaskmemCli(['uninstall', '--dry-run', '--json'], fx.io), 0);
    const recovery = JSON.parse(fx.chunks.stdout);
    assert.equal(recovery.kind, 'taskmem.recovery-plan');
    assert.deepEqual(readdirSync(fx.home).sort(), evidenceBefore);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['uninstall', '--json'], fx.io), 0);
    assert.deepEqual(readdirSync(fx.home).sort(), evidenceBefore);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.equal(await runTaskmemCli(['uninstall', '--confirm-plan', recovery.plan_sha256, '--json'], fx.io), 0);
    assert.equal(JSON.parse(fx.chunks.stdout).recovered, true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
  } finally { fx.cleanup(); }
});

test('SIGKILL before Task 5 journal publication leaves confirmation-gated owned stage recovery', async () => {
  const fx = fixture();
  try {
    const { stage } = crashWithOwnedSetupStage(fx);
    const before = readdirSync(stage).sort();
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    const recovery = JSON.parse(fx.chunks.stdout);
    assert.equal(recovery.kind, 'taskmem.recovery-plan');
    assert.equal(recovery.recovery_type, 'setup');
    assert.ok(recovery.evidence.some(item => item.path === stage));
    assert.deepEqual(readdirSync(stage).sort(), before);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.notEqual(await runTaskmemCli(['setup', '--agents', 'codex', '--json'], fx.io), 0);
    assert.equal(existsSync(stage), true);
    fx.chunks.stdout = '';
    fx.chunks.stderr = '';
    assert.equal(
      await runTaskmemCli(['setup', '--agents', 'codex', '--confirm-plan', recovery.plan_sha256, '--json'], fx.io),
      0,
      fx.chunks.stderr,
    );
    assert.equal(JSON.parse(fx.chunks.stdout).recovered, true);
    assert.equal(existsSync(stage), false);
    fx.chunks.stdout = '';
    assert.equal(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
    assert.equal(JSON.parse(fx.chunks.stdout).kind, 'taskmem.setup-plan');
  } finally { fx.cleanup(); }
});

for (const [label, corrupt] of [
  ['malformed', ({ metadata }) => writeFileSync(metadata, '{bad\n')],
  ['aliased', ({ metadata }) => {
    const target = `${metadata}.real`;
    renameSync(metadata, target);
    symlinkSync(target, metadata);
  }],
  ['special', ({ metadata }) => {
    rmSync(metadata);
    mkdirSync(metadata);
  }],
  ['wrong-mode', ({ metadata }) => chmodSync(metadata, 0o644)],
  ['content-bearing', ({ metadata }) => {
    const value = JSON.parse(readFileSync(metadata, 'utf8'));
    writeFileSync(metadata, `${JSON.stringify({ ...value, secret: 'must remain private' })}\n`);
    chmodSync(metadata, 0o600);
  }],
  ['ambiguous', ({ stage }) => cpSync(stage, `${stage}-duplicate`, { recursive: true })],
]) {
  test(`unsafe setup stage ${label} evidence is preserved and refused`, async () => {
    const fx = fixture();
    try {
      const owned = crashWithOwnedSetupStage(fx);
      corrupt(owned);
      const rootBefore = readdirSync(fx.home).sort();
      fx.chunks.stdout = '';
      fx.chunks.stderr = '';
      assert.notEqual(await runTaskmemCli(['setup', '--agents', 'codex', '--dry-run', '--json'], fx.io), 0);
      assert.deepEqual(readdirSync(fx.home).sort(), rootBefore);
      assert.equal(existsSync(owned.stage), true);
    } finally { fx.cleanup(); }
  });
}
