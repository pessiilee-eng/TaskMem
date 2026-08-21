import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { applyRecoveryPlan, applySetupPlan, applyUninstallPlan, buildRecoveryPlan, buildSetupPlan, buildUninstallPlan, doctorTaskmem, recoverInterruptedUninstall } from '../lib/setup.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'taskmem-setup-e2e-'));
  for (const path of ['.local/bin', 'projects', '.codex']) mkdirSync(join(home, path), { recursive: true });
  const agents = join(home, '.codex', 'AGENTS.md');
  writeFileSync(agents, 'keep this unrelated rule\n');
  const projectMemory = join(home, 'projects', 'kept', '.taskmem');
  mkdirSync(projectMemory, { recursive: true });
  writeFileSync(join(projectMemory, 'STATE.md'), 'preserve project state\n');
  const env = { HOME: home, PATH: join(home, '.local/bin'), TASKMEM_HOME: join(home, '.taskmem') };
  const context = {
    platform: 'linux', nodeVersion: '20.0.0', home, env,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    sourceRoot: packageRoot, packageRoot, tmpdir: '/var/tmp/taskmem-tests', npmCache: '/var/cache/npm-test',
  };
  return { home, agents, projectMemory, context, args: { agents: 'codex', env, home }, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

function crashWithOwnedSetupStage(fx) {
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args: fx.args, context: fx.context });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildSetupPlan(value.args, value.context); api.applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, onSetupEvent(label) { if (label === 'stage-ready') process.kill(process.pid, 'SIGKILL'); } });`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
  assert.equal(child.signal, 'SIGKILL', child.stderr || child.stdout);
  const stages = readdirSync(fx.home).filter(name => name.includes('.setup-stage-'));
  assert.equal(stages.length, 1);
  return realpathSync(join(fx.home, stages[0]));
}

async function pauseWithOwnedSetupStage(fx) {
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args: fx.args, context: fx.context });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildSetupPlan(value.args, value.context); api.applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, onSetupEvent(label) { if (label === 'stage-ready') { process.stdout.write('STAGE_READY\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); } } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, payload], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  await new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => reject(new Error(`live setup did not pause: ${stderr}`)), 5000);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (!stdout.includes('STAGE_READY')) return;
      clearTimeout(timeout);
      resolve();
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`live setup exited before pause: code=${code} signal=${signal} ${stderr}`));
    });
  });
  const stages = readdirSync(fx.home).filter(name => name.includes('.setup-stage-'));
  assert.equal(stages.length, 1);
  return { child, stage: realpathSync(join(fx.home, stages[0])) };
}

async function killPausedChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGKILL');
  await once(child, 'exit');
}

test('setup remains healthy after private runtime receipts, is repeatable, and uninstall preserves unrelated and project state', () => {
  const fx = fixture();
  try {
    let plan = buildSetupPlan(fx.args, fx.context);
    assert.equal(applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context).ok, true);
    const installedContext = { ...fx.context, packageRoot: join(fx.home, '.taskmem') };
    plan = buildSetupPlan(fx.args, installedContext);
    assert.equal(plan.operations.find(operation => operation.id === 'launcher').action, 'adopt-launcher');
    assert.match(plan.operations.find(operation => operation.id === 'codex').action, /^adopt-/);
    assert.match(plan.operations.find(operation => operation.id === 'codex:1').action, /^adopt-/);
    assert.equal(applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, installedContext).ok, true);

    const gateDirectory = join(fx.home, '.taskmem', '.runtime', 'context-gates');
    mkdirSync(gateDirectory, { recursive: true, mode: 0o700 });
    writeFileSync(join(gateDirectory, 'receipt.json'), '{"kind":"taskmem.context-gate"}\n', { mode: 0o600 });

    const doctor = doctorTaskmem(fx.args, fx.context);
    assert.deepEqual(doctor, {
      ok: true, ready: false, kind: 'taskmem.doctor', runtime: 'healthy', launcher: 'healthy',
      integrations: { codex: 'configured_provider_trust_unverified' },
      integration_structural_health: { codex: 'healthy' },
      project_parent: 'healthy',
      pending_actions: [
        'Open Codex /hooks and verify the installed TaskMem SessionStart and Stop hooks are trusted and enabled; TaskMem will not write or infer hook trust approval.',
      ],
    });

    const uninstall = buildUninstallPlan(fx.args, fx.context);
    writeFileSync(join(gateDirectory, 'after-plan-receipt.json'), '{"kind":"taskmem.context-gate"}\n', { mode: 0o600 });
    assert.equal(applyUninstallPlan(uninstall, { confirmedPlanSha256: uninstall.plan_sha256 }, fx.context).ok, true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), false);
    assert.equal(readFileSync(fx.agents, 'utf8'), 'keep this unrelated rule\n');
    const hooks = JSON.parse(readFileSync(join(fx.home, '.codex', 'hooks.json'), 'utf8'));
    assert.deepEqual(hooks.hooks.SessionStart, [{ matcher: '', hooks: [] }]);
    assert.deepEqual(hooks.hooks.Stop, [{ matcher: '', hooks: [] }]);
    assert.equal(readFileSync(join(fx.projectMemory, 'STATE.md'), 'utf8'), 'preserve project state\n');
  } finally { fx.cleanup(); }
});

test('Hermes doctor distinguishes structural health from provider-owned consent readiness', () => {
  const fx = fixture();
  mkdirSync(join(fx.home, '.hermes'), { recursive: true });
  try {
    const args = { ...fx.args, agents: 'hermes', hermesHome: join(fx.home, '.hermes') };
    const plan = buildSetupPlan(args, fx.context);
    applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context);
    const pending = doctorTaskmem(args, fx.context);
    assert.equal(pending.ok, true);
    assert.equal(pending.ready, false);
    assert.equal(pending.integrations.hermes, 'configured_pending_consent');
    assert.deepEqual(pending.pending_actions, [
      'Approve the exact TaskMem pre_llm_call command through Hermes provider-native first-use consent.',
    ]);
    const unverified = doctorTaskmem({ ...args, consentSnapshots: ['{bad', '{bad'] }, fx.context);
    assert.equal(unverified.ok, true);
    assert.equal(unverified.ready, false);
    assert.equal(unverified.integrations.hermes, 'consent_state_unverified');
    assert.match(buildUninstallPlan(args, fx.context).provider_native_revocation_guidance, /provider-native/);
  } finally { fx.cleanup(); }
});

function installedFixture() {
  const fx = fixture();
  const plan = buildSetupPlan(fx.args, fx.context);
  applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context);
  return fx;
}

test('confirmed recovery refuses a paused stage whose canonical owner PID is live', async () => {
  const fx = fixture();
  let paused;
  try {
    paused = await pauseWithOwnedSetupStage(fx);
    const previewContext = {
      ...fx.context,
      pidProbe() { throw Object.assign(new Error('definitely absent during preview'), { code: 'ESRCH' }); },
    };
    const plan = buildRecoveryPlan(fx.args, previewContext);
    assert.throws(
      () => applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context),
      /stage.*owner.*live|live.*stage/i,
    );
    assert.equal(existsSync(paused.stage), true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), false);
  } finally {
    if (paused) await killPausedChild(paused.child);
    fx.cleanup();
  }
});

for (const code of ['EPERM', 'EACCES', 'EIO']) {
  test(`setup stage owner probe ${code} fails closed and preserves evidence`, () => {
    const fx = fixture();
    try {
      const stage = crashWithOwnedSetupStage(fx);
      let probes = 0;
      assert.throws(() => buildRecoveryPlan(fx.args, {
        ...fx.context,
        pidProbe() {
          probes += 1;
          throw Object.assign(new Error(`injected ${code}`), { code });
        },
      }), /stage.*owner.*live|liveness|permission|probe/i);
      assert.equal(probes, 1);
      assert.equal(existsSync(stage), true);
    } finally { fx.cleanup(); }
  });
}

test('definitely dead setup stage owner remains confirmation-recoverable through the injected probe', () => {
  const fx = fixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    let probes = 0;
    const context = {
      ...fx.context,
      pidProbe() {
        probes += 1;
        throw Object.assign(new Error('definitely absent'), { code: 'ESRCH' });
      },
    };
    const plan = buildRecoveryPlan(fx.args, context);
    assert.ok(probes > 0);
    assert.equal(applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, context).recovered, true);
    assert.equal(existsSync(stage), false);
    assert.ok(probes >= 3);
  } finally { fx.cleanup(); }
});

test('stage-only process death is a structured setup interruption in doctor', () => {
  const fx = fixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    const diagnosis = doctorTaskmem(fx.args, fx.context);
    assert.equal(diagnosis.kind, 'taskmem.doctor');
    assert.equal(diagnosis.ok, false);
    assert.equal(diagnosis.interruption, 'setup');
    assert.equal(diagnosis.runtime, 'interrupted');
    assert.equal(existsSync(stage), true);
  } finally { fx.cleanup(); }
});

test('stage-only evidence blocks fresh direct setup planning and application', () => {
  const fx = fixture();
  try {
    const preStagePlan = buildSetupPlan(fx.args, fx.context);
    const stage = crashWithOwnedSetupStage(fx);
    assert.throws(() => buildSetupPlan(fx.args, fx.context), /stage|interrupted.*setup|recovery/i);
    assert.throws(
      () => applySetupPlan(preStagePlan, { confirmedPlanSha256: preStagePlan.plan_sha256 }, fx.context),
      /stage|interrupted.*setup|recovery/i,
    );
    assert.equal(existsSync(stage), true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), false);
  } finally { fx.cleanup(); }
});

test('stage-only evidence blocks fresh direct uninstall planning and application', () => {
  const fx = installedFixture();
  try {
    const preStagePlan = buildUninstallPlan(fx.args, fx.context);
    const stage = crashWithOwnedSetupStage(fx);
    assert.throws(() => buildUninstallPlan(fx.args, fx.context), /stage|interrupted.*setup|recovery/i);
    assert.throws(
      () => applyUninstallPlan(preStagePlan, { confirmedPlanSha256: preStagePlan.plan_sha256 }, fx.context),
      /stage|interrupted.*setup|recovery/i,
    );
    assert.equal(existsSync(stage), true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
  } finally { fx.cleanup(); }
});

test('unsafe stage-shaped evidence is reported by doctor and preserved by direct lifecycle gates', () => {
  const fx = installedFixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    const metadata = join(stage, '.taskmem-setup-stage.json');
    writeFileSync(metadata, '{malformed\n');
    const diagnosis = doctorTaskmem(fx.args, fx.context);
    assert.equal(diagnosis.kind, 'taskmem.doctor');
    assert.equal(diagnosis.interruption, 'setup');
    assert.throws(() => buildSetupPlan(fx.args, fx.context), /stage|interrupted.*setup|recovery/i);
    assert.throws(() => buildUninstallPlan(fx.args, fx.context), /stage|interrupted.*setup|recovery/i);
    assert.equal(readFileSync(metadata, 'utf8'), '{malformed\n');
  } finally { fx.cleanup(); }
});

test('forged outside-home uninstall plan performs zero writes before complete model recomputation', () => {
  const fx = installedFixture();
  const outsideParent = join(tmpdir(), `taskmem-outside-uninstall-${process.pid}-${Date.now().toString(36)}`);
  try {
    const plan = buildUninstallPlan(fx.args, fx.context);
    const forged = reboundPlan({ ...plan, taskmem_home: join(outsideParent, '.taskmem') });
    const homeBefore = readdirSync(fx.home).sort();
    const agentsBefore = readFileSync(fx.agents);
    assert.equal(existsSync(outsideParent), false);
    assert.throws(
      () => applyUninstallPlan(forged, { confirmedPlanSha256: forged.plan_sha256 }, fx.context),
      /outside.*home|managed.*manifest|current uninstall plan|refus/i,
    );
    assert.equal(existsSync(outsideParent), false);
    assert.deepEqual(readdirSync(fx.home).sort(), homeBefore);
    assert.deepEqual(readFileSync(fx.agents), agentsBefore);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
  } finally {
    rmSync(outsideParent, { recursive: true, force: true });
    fx.cleanup();
  }
});

for (const invalidKind of ['dangling-alias', 'malformed']) {
  test(`doctor ignores ${invalidKind} and non-directory PATH members while judging the installed launcher`, () => {
    const fx = installedFixture();
    try {
      const nonDirectory = join(fx.home, 'path-regular-file');
      writeFileSync(nonDirectory, 'not a PATH directory\n');
      let invalid;
      if (invalidKind === 'dangling-alias') {
        invalid = join(fx.home, 'dangling-path-member');
        symlinkSync(join(fx.home, 'missing-path-target'), invalid);
      } else invalid = '\0malformed-path-member';
      const context = {
        ...fx.context,
        env: { ...fx.context.env, PATH: `${invalid}:${nonDirectory}:${join(fx.home, '.local', 'bin')}` },
      };
      const diagnosis = doctorTaskmem(fx.args, context);
      assert.equal(diagnosis.kind, 'taskmem.doctor');
      assert.equal(diagnosis.ok, true);
      assert.equal(diagnosis.launcher, 'healthy');
    } finally { fx.cleanup(); }
  });
}

test('uninstall rejects digest mismatch and target drift without mutation', () => {
  const fx = installedFixture();
  try {
    const plan = buildUninstallPlan(fx.args, fx.context);
    assert.throws(() => applyUninstallPlan(plan, { confirmedPlanSha256: `sha256:${'0'.repeat(64)}` }, fx.context), /confirmation digest/i);
    writeFileSync(fx.agents, `${readFileSync(fx.agents, 'utf8')}post-preview drift\n`);
    assert.throws(() => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context), /drift|managed|refus/i);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
    assert.equal(existsSync(join(fx.home, '.local', 'bin', 'taskmem')), true);
  } finally { fx.cleanup(); }
});

for (const failpoint of ['after-provider', 'after-launcher', 'after-runtime']) {
  test(`uninstall restores every target after ${failpoint} mutation failure`, () => {
    const fx = installedFixture();
    try {
      const plan = buildUninstallPlan(fx.args, fx.context);
      const before = {
        agents: readFileSync(fx.agents, 'utf8'),
        launcher: readFileSync(plan.bin_target, 'utf8'),
      };
      assert.throws(
        () => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...fx.context, uninstallFailpoint: failpoint }),
        /Injected uninstall failure/,
      );
      assert.equal(readFileSync(fx.agents, 'utf8'), before.agents);
      assert.equal(readFileSync(plan.bin_target, 'utf8'), before.launcher);
      assert.equal(existsSync(plan.taskmem_home), true);
      assert.deepEqual(readdirSync(fx.home).filter(name => name.includes('uninstall-backup') || name.endsWith('.setup.lock')), []);
    } finally { fx.cleanup(); }
  });
}

test('uninstall preserves 0700 recovery evidence when rollback itself fails', () => {
  const fx = installedFixture();
  try {
    const plan = buildUninstallPlan(fx.args, fx.context);
    assert.throws(
      () => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
        ...fx.context, uninstallFailpoint: 'after-provider', uninstallRollbackFailpoint: 'provider',
      }),
      /rollback.*failed|recovery evidence/i,
    );
    const evidence = readdirSync(fx.home).find(name => name.includes('uninstall-backup'));
    assert.ok(evidence);
    assert.equal((lstatSync(join(fx.home, evidence)).mode & 0o777), 0o700);
  } finally { fx.cleanup(); }
});

test('uninstall lock cleanup preserves a replacement lock identity', () => {
  const fx = installedFixture();
  try {
    const plan = buildUninstallPlan(fx.args, fx.context);
    const lock = `${plan.taskmem_home}.setup.lock`;
    const replacement = '{"pid":999999}\n';
    assert.throws(() => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
      ...fx.context,
      onUninstallEvent(label) {
        if (label !== 'lock-written') return;
        renameSync(lock, `${lock}.original`);
        writeFileSync(lock, replacement, { mode: 0o600 });
      },
    }), /lock.*changed|ownership/i);
    assert.equal(readFileSync(lock, 'utf8'), replacement);
    assert.equal(existsSync(plan.taskmem_home), true);
  } finally { fx.cleanup(); }
});

function crashUninstall(fx, crashAt) {
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args: fx.args, context: fx.context, crashAt });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildUninstallPlan(value.args, value.context); try { api.applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, uninstallCrashAt: value.crashAt }); } catch (error) { if (!error.simulatedCrash) throw error; process.exit(86); }`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
  assert.equal(child.status, 86, child.stderr || child.stdout);
}

function crashRecovery(fx, crashAt) {
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args: fx.args, context: fx.context, crashAt });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); try { api.recoverInterruptedUninstall(value.args, { ...value.context, uninstallCrashAt: value.crashAt }); } catch (error) { if (!error.simulatedCrash) throw error; process.exit(86); }`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
  assert.equal(child.status, 86, child.stderr || child.stdout);
}

function crashSetup(fx, crashAt) {
  const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
  const payload = JSON.stringify({ args: fx.args, context: fx.context, crashAt });
  const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); const plan = api.buildSetupPlan(value.args, value.context); try { api.applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...value.context, transaction: { crashAt: value.crashAt } }); } catch (error) { if (!/simulated process death/i.test(error.message)) throw error; process.exit(86); }`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
  assert.equal(child.status, 86, child.stderr || child.stdout);
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}

function reboundJournal(journal) {
  const copy = structuredClone(journal);
  delete copy.binding_sha256;
  journal.binding_sha256 = `sha256:${createHash('sha256').update(JSON.stringify(sorted(copy))).digest('hex')}`;
  return journal;
}

function reboundPlan(plan) {
  const copy = structuredClone(plan);
  delete copy.plan_sha256;
  plan.plan_sha256 = `sha256:${createHash('sha256').update(JSON.stringify(sorted(copy))).digest('hex')}`;
  return plan;
}

for (const crashAt of ['after-provider', 'after-launcher', 'after-runtime']) {
  test(`real child death at ${crashAt} is detected and deterministically rolled back`, () => {
    const fx = installedFixture();
    try {
      const originalPlan = buildUninstallPlan(fx.args, fx.context);
      crashUninstall(fx, crashAt);
      const diagnosis = doctorTaskmem(fx.args, fx.context);
      assert.equal(diagnosis.ok, false);
      assert.equal(diagnosis.runtime, 'interrupted');
      assert.equal(recoverInterruptedUninstall(fx.args, fx.context).action, 'rolled-back-interrupted-uninstall');
      const rebuilt = buildUninstallPlan(fx.args, fx.context);
      assert.equal(rebuilt.plan_sha256, originalPlan.plan_sha256);
      assert.equal(readFileSync(fx.agents, 'utf8').includes('keep this unrelated rule'), true);
    } finally { fx.cleanup(); }
  });
}

test('recovery interruption preserves evidence and the next recovery converges', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-provider');
    assert.throws(
      () => recoverInterruptedUninstall(fx.args, { ...fx.context, uninstallRecoveryFailpoint: 'after-recovery-codex' }),
      /rollback failed|evidence/i,
    );
    assert.ok(readdirSync(fx.home).some(name => name.includes('uninstall-journal')));
    assert.equal(recoverInterruptedUninstall(fx.args, fx.context).action, 'rolled-back-interrupted-uninstall');
    assert.equal(doctorTaskmem(fx.args, fx.context).ok, true);
  } finally { fx.cleanup(); }
});

test('initial atomic journal temp is promoted, while ambiguous candidates are preserved and refused', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-journal-temp');
    const temp = readdirSync(fx.home).find(name => name.includes('uninstall-journal.json.tmp-'));
    assert.ok(temp);
    const second = `${temp}-ambiguous`;
    cpSync(join(fx.home, temp), join(fx.home, second));
    assert.throws(() => recoverInterruptedUninstall(fx.args, fx.context), /ambiguous/i);
    assert.equal(existsSync(join(fx.home, temp)), true);
    assert.equal(existsSync(join(fx.home, second)), true);
    rmSync(join(fx.home, second));
    assert.equal(recoverInterruptedUninstall(fx.args, fx.context).action, 'rolled-back-interrupted-uninstall');
  } finally { fx.cleanup(); }
});

test('uninstall recovery refuses an illegal generation-plus-one journal successor', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-provider');
    const journalName = readdirSync(fx.home).find(name => name.endsWith('.uninstall-journal.json'));
    const journalPath = join(fx.home, journalName);
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    const successor = reboundJournal({ ...journal, generation: journal.generation + 1, phase: 'committing' });
    const tempPath = `${journalPath}.tmp-${journal.transaction_id}`;
    writeFileSync(tempPath, `${JSON.stringify(successor, null, 2)}\n`, { mode: 0o600 });
    assert.throws(() => recoverInterruptedUninstall(fx.args, fx.context), /successor|transition|immutable/i);
    assert.equal(existsSync(journalPath), true);
    assert.equal(existsSync(tempPath), true);
  } finally { fx.cleanup(); }
});

for (const aliasKind of ['live', 'dangling']) {
  test(`uninstall recovery rejects an intermediate ${aliasKind} ancestor alias and preserves evidence`, () => {
    const fx = installedFixture();
    const outside = aliasKind === 'live' ? mkdtempSync(join(tmpdir(), 'taskmem-alias-outside-')) : join(fx.home, 'missing-alias-target');
    try {
      crashUninstall(fx, 'after-provider');
      const original = join(fx.home, '.codex');
      const moved = join(fx.home, '.codex-real');
      renameSync(original, moved);
      symlinkSync(outside, original);
      assert.throws(() => recoverInterruptedUninstall(fx.args, fx.context), /ancestor|symbolic|alias|contain/i);
      assert.ok(readdirSync(fx.home).some(name => name.includes('uninstall-journal')));
      assert.ok(readdirSync(fx.home).some(name => name.includes('uninstall-backup')));
    } finally {
      if (aliasKind === 'live') rmSync(outside, { recursive: true, force: true });
      fx.cleanup();
    }
  });
}

for (const crashAt of ['after-forward-temp-codex', 'after-forward-rename-codex']) {
  test(`provider forward artifact recovery converges after real child death at ${crashAt}`, () => {
    const fx = installedFixture();
    try {
      crashUninstall(fx, crashAt);
      if (crashAt === 'after-forward-temp-codex') {
        const backup = readdirSync(fx.home).find(name => name.includes('uninstall-backup'));
        assert.equal(lstatSync(join(fx.home, backup)).mode & 0o777, 0o700);
        assert.equal(lstatSync(join(fx.home, backup, 'forward-0')).mode & 0o777, 0o600);
      }
      assert.equal(recoverInterruptedUninstall(fx.args, fx.context).action, 'rolled-back-interrupted-uninstall');
      assert.equal(doctorTaskmem(fx.args, fx.context).ok, true);
      assert.deepEqual(readdirSync(dirname(fx.agents)).filter(name => name.includes('taskmem-uninstall')), []);
    } finally { fx.cleanup(); }
  });
}

for (const crashAt of ['after-rollback-temp-codex', 'after-rollback-rename-codex']) {
  test(`provider rollback artifact recovery converges after real child death at ${crashAt}`, () => {
    const fx = installedFixture();
    try {
      crashUninstall(fx, 'after-provider');
      crashRecovery(fx, crashAt);
      if (crashAt === 'after-rollback-temp-codex') {
        const backup = readdirSync(fx.home).find(name => name.includes('uninstall-backup'));
        assert.equal(lstatSync(join(fx.home, backup, 'rollback-0')).mode & 0o777, 0o600);
      }
      assert.equal(recoverInterruptedUninstall(fx.args, fx.context).action, 'rolled-back-interrupted-uninstall');
      assert.equal(doctorTaskmem(fx.args, fx.context).ok, true);
    } finally { fx.cleanup(); }
  });
}

test('doctor distinguishes interrupted setup and uninstall recovery commands without writing', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-launcher');
    const before = readdirSync(fx.home).sort();
    const uninstall = doctorTaskmem(fx.args, fx.context);
    assert.equal(uninstall.runtime, 'interrupted');
    assert.equal(uninstall.interruption, 'uninstall');
    assert.match(uninstall.pending_actions[0], /taskmem uninstall/);
    assert.deepEqual(readdirSync(fx.home).sort(), before);
  } finally { fx.cleanup(); }
});

test('doctor identifies interrupted setup evidence and directs setup recovery without writing', () => {
  const fx = installedFixture();
  try {
    crashSetup(fx, 'after-codex');
    const before = readdirSync(fx.home).sort();
    const setup = doctorTaskmem(fx.args, fx.context);
    assert.equal(setup.runtime, 'interrupted');
    assert.equal(setup.interruption, 'setup');
    assert.match(setup.pending_actions[0], /taskmem setup/);
    assert.deepEqual(readdirSync(fx.home).sort(), before);
  } finally { fx.cleanup(); }
});

test('recovery reclaims dead locks but preserves canonical live-owner locks', () => {
  const fx = installedFixture();
  try {
    const lock = `${join(fx.home, '.taskmem')}.setup.lock`;
    writeFileSync(lock, `${JSON.stringify({ pid: process.pid })}\n`, { mode: 0o600 });
    assert.throws(() => recoverInterruptedUninstall(fx.args, fx.context), /live process/i);
    assert.equal(readFileSync(lock, 'utf8'), `${JSON.stringify({ pid: process.pid })}\n`);
  } finally { fx.cleanup(); }
});

for (const failpoint of ['lock-opened', 'lock-written', 'lock-closed']) {
  test(`lock ${failpoint} failure cleans only its creator-owned entry`, () => {
    const fx = installedFixture();
    try {
      const plan = buildUninstallPlan(fx.args, fx.context);
      assert.throws(
        () => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, { ...fx.context, uninstallLockFailpoint: failpoint }),
        /Injected uninstall failure/,
      );
      assert.equal(lstatSync(plan.taskmem_home).isDirectory(), true);
      assert.equal(existsSync(`${plan.taskmem_home}.setup.lock`), false);
      assert.equal(readdirSync(fx.home).some(name => name.includes('uninstall-journal') || name.includes('uninstall-backup')), false);
    } finally { fx.cleanup(); }
  });
}

test('real child death in committing phase completes uninstall instead of restoring it', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-committing');
    const recovered = recoverInterruptedUninstall(fx.args, fx.context);
    assert.equal(recovered.action, 'completed-interrupted-uninstall');
    assert.equal(existsSync(join(fx.home, '.taskmem')), false);
    assert.equal(existsSync(join(fx.home, '.local', 'bin', 'taskmem')), false);
  } finally { fx.cleanup(); }
});

test('interrupted uninstall recovery is deterministic, write-free until exact confirmation, and recovery-only', () => {
  const fx = installedFixture();
  try {
    crashUninstall(fx, 'after-launcher');
    const before = {
      runtime: existsSync(join(fx.home, '.taskmem')),
      launcher: existsSync(join(fx.home, '.local', 'bin', 'taskmem')),
      agents: readFileSync(fx.agents, 'utf8'),
    };
    const first = buildRecoveryPlan(fx.args, fx.context);
    const second = buildRecoveryPlan(fx.args, fx.context);
    assert.deepEqual(first, second);
    assert.equal(first.kind, 'taskmem.recovery-plan');
    assert.equal(first.recovery_type, 'uninstall');
    assert.equal(JSON.stringify(first).includes('keep this unrelated rule'), false);
    assert.throws(() => applyRecoveryPlan(first, { confirmedPlanSha256: `sha256:${'0'.repeat(64)}` }, fx.context), /confirmation digest/i);
    assert.deepEqual({
      runtime: existsSync(join(fx.home, '.taskmem')),
      launcher: existsSync(join(fx.home, '.local', 'bin', 'taskmem')),
      agents: readFileSync(fx.agents, 'utf8'),
    }, before);
    const recovered = applyRecoveryPlan(first, { confirmedPlanSha256: first.plan_sha256 }, fx.context);
    assert.equal(recovered.recovered, true);
    assert.equal(existsSync(join(fx.home, '.taskmem')), true);
    assert.equal(existsSync(join(fx.home, '.local', 'bin', 'taskmem')), true);
    assert.equal(buildRecoveryPlan(fx.args, fx.context), null);
  } finally { fx.cleanup(); }
});

test('uninstall holds the lock across final recomputation and refuses post-lock drift', () => {
  const fx = installedFixture();
  try {
    const plan = buildUninstallPlan(fx.args, fx.context);
    let changed = false;
    assert.throws(() => applyUninstallPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
      ...fx.context,
      onUninstallEvent(label) {
        if (label === 'lock-closed' && !changed) {
          changed = true;
          writeFileSync(fx.agents, `${readFileSync(fx.agents, 'utf8')}post-lock drift\n`);
        }
      },
    }), /drift|current uninstall plan|managed/i);
    assert.equal(existsSync(plan.taskmem_home), true);
    assert.equal(existsSync(plan.bin_target), true);
    assert.equal(existsSync(`${plan.taskmem_home}.setup.lock`), false);
  } finally { fx.cleanup(); }
});

test('confirmed stage-only setup recovery serializes final cleanup before releasing the shared lock', () => {
  const fx = fixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    const plan = buildRecoveryPlan(fx.args, fx.context);
    const lock = `${plan.taskmem_home}.setup.lock`;
    let callbackObserved = false;
    const recovered = applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
      ...fx.context,
      onRecoveryEvent(label) {
        if (label !== 'after-recovery-before-unlock') return;
        callbackObserved = true;
        assert.equal(existsSync(stage), true);
        assert.equal(existsSync(lock), true);
        const contender = buildRecoveryPlan(fx.args, fx.context);
        assert.throws(
          () => applyRecoveryPlan(contender, { confirmedPlanSha256: contender.plan_sha256 }, fx.context),
          /lock.*active/i,
        );
        assert.equal(existsSync(stage), true);
      },
    });
    assert.equal(recovered.recovered, true);
    assert.equal(callbackObserved, true);
    assert.equal(existsSync(stage), false);
    assert.equal(existsSync(lock), false);
    assert.equal(buildRecoveryPlan(fx.args, fx.context), null);
  } finally { fx.cleanup(); }
});

test('ordinary setup after-success callback failure preserves the stage and releases the shared lock', () => {
  const fx = fixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    const plan = buildRecoveryPlan(fx.args, fx.context);
    const lock = `${plan.taskmem_home}.setup.lock`;
    assert.throws(() => applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
      ...fx.context,
      onRecoveryEvent(label) {
        if (label === 'after-recovery-before-unlock') throw new Error('injected stage cleanup callback failure');
      },
    }), /injected stage cleanup callback failure/);
    assert.equal(existsSync(stage), true);
    assert.equal(existsSync(lock), false);
    const retry = buildRecoveryPlan(fx.args, fx.context);
    assert.equal(applyRecoveryPlan(retry, { confirmedPlanSha256: retry.plan_sha256 }, fx.context).recovered, true);
    assert.equal(existsSync(stage), false);
  } finally { fx.cleanup(); }
});

test('process death in setup after-success callback preserves both stage and recovery lock', () => {
  const fx = fixture();
  try {
    const stage = crashWithOwnedSetupStage(fx);
    const plan = buildRecoveryPlan(fx.args, fx.context);
    const lock = `${plan.taskmem_home}.setup.lock`;
    const moduleUrl = new URL('../lib/setup.mjs', import.meta.url).href;
    const payload = JSON.stringify({ plan, context: fx.context });
    const source = `const api = await import(${JSON.stringify(moduleUrl)}); const value = JSON.parse(process.argv[1]); api.applyRecoveryPlan(value.plan, { confirmedPlanSha256: value.plan.plan_sha256 }, { ...value.context, onRecoveryEvent(label) { if (label === 'after-recovery-before-unlock') process.kill(process.pid, 'SIGKILL'); } });`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, payload], { encoding: 'utf8' });
    assert.equal(child.signal, 'SIGKILL', child.stderr || child.stdout);
    assert.equal(existsSync(stage), true);
    assert.equal(existsSync(lock), true);
    const retry = buildRecoveryPlan(fx.args, fx.context);
    assert.equal(applyRecoveryPlan(retry, { confirmedPlanSha256: retry.plan_sha256 }, fx.context).recovered, true);
    assert.equal(existsSync(stage), false);
    assert.equal(existsSync(lock), false);
  } finally { fx.cleanup(); }
});

test('setup recovery plan binds snapshot and derived publish-artifact states', () => {
  const fx = installedFixture();
  try {
    crashSetup(fx, 'after-publish-artifact-codex');
    const first = buildRecoveryPlan(fx.args, fx.context);
    const backup = first.evidence.find(item => item.path.includes('.setup-backups-') && item.state.type === 'directory');
    const snapshot = first.evidence.find(item => backup && dirname(item.path) === backup.path
      && /^\d+$/.test(item.path.split('/').at(-1)) && item.state.type === 'file');
    const artifact = first.evidence.find(item => item.path.includes('.taskmem-setup-publish-') && item.state.exists);
    assert.ok(backup);
    assert.ok(snapshot);
    assert.ok(artifact);
    writeFileSync(snapshot.path, 'confirmed snapshot drift\n');
    const second = buildRecoveryPlan(fx.args, fx.context);
    assert.notEqual(second.plan_sha256, first.plan_sha256);
  } finally { fx.cleanup(); }
});

for (const evidenceKind of ['snapshot', 'publish-artifact']) {
  test(`confirmed setup recovery rechecks ${evidenceKind} evidence under the shared lock`, () => {
    const fx = installedFixture();
    try {
      crashSetup(fx, 'after-publish-artifact-codex');
      const plan = buildRecoveryPlan(fx.args, fx.context);
      const backup = plan.evidence.find(item => item.path.includes('.setup-backups-') && item.state.type === 'directory');
      const evidence = evidenceKind === 'snapshot'
        ? plan.evidence.find(item => backup && dirname(item.path) === backup.path
          && /^\d+$/.test(item.path.split('/').at(-1)) && item.state.type === 'file')
        : plan.evidence.find(item => item.path.includes('.taskmem-setup-publish-') && item.state.exists);
      const before = readFileSync(evidence.path);
      assert.throws(() => applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
        ...fx.context,
        onRecoveryEvent(label) {
          if (label === 'after-recompute') writeFileSync(evidence.path, `${evidenceKind} under-lock drift\n`);
        },
      }), /evidence.*changed|drift/i);
      assert.equal(existsSync(evidence.path), true);
      assert.notDeepEqual(readFileSync(evidence.path), before);
      assert.ok(readdirSync(fx.home).some(name => name.includes('setup-journal')));
    } finally { fx.cleanup(); }
  });
}

test('confirmed J0 setup recovery refuses a valid J1 introduced before Task 5 lock acquisition', () => {
  const fx = installedFixture();
  try {
    crashSetup(fx, 'after-journal-temp-operation-started-codex');
    const plan = buildRecoveryPlan(fx.args, fx.context);
    const journal = plan.evidence.find(item => item.path.endsWith('.setup-journal.json')).path;
    const temp = plan.evidence.find(item => item.path.includes('.setup-journal.json.tmp-')).path;
    const j1 = readFileSync(temp);
    const targetsBefore = {
      agents: readFileSync(fx.agents),
      runtime: existsSync(join(fx.home, '.taskmem')),
    };
    let raced = false;
    assert.throws(() => applyRecoveryPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, {
      ...fx.context,
      onRecoveryEvent(label) {
        if (label !== 'after-recompute' || raced) return;
        raced = true;
        const moduleUrl = new URL('../lib/setup-transaction.mjs', import.meta.url).href;
        const source = `const api = await import(${JSON.stringify(moduleUrl)}); try { api.recoverInterruptedTransaction({ taskmemHome: process.argv[1] }, { crashAt: 'after-recovery-journal-read' }); } catch (error) { if (!/simulated process death/i.test(error.message)) throw error; process.exit(86); }`;
        const child = spawnSync(process.execPath, ['--input-type=module', '-e', source, plan.taskmem_home], { encoding: 'utf8' });
        assert.equal(child.status, 86, child.stderr || child.stdout);
      },
    }), /evidence.*changed|confirmed.*evidence/i);
    assert.equal(raced, true);
    assert.deepEqual(readFileSync(journal), j1);
    assert.equal(existsSync(temp), false);
    assert.deepEqual(readFileSync(fx.agents), targetsBefore.agents);
    assert.equal(existsSync(join(fx.home, '.taskmem')), targetsBefore.runtime);
  } finally { fx.cleanup(); }
});
