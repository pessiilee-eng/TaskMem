import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySetupPlan,
  applyUninstallPlan,
  buildSetupPlan,
  buildUninstallPlan,
  doctorTaskmem,
} from '../lib/setup.mjs';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'taskmem-setup-plan-'));
  for (const path of ['.local/bin', 'projects', '.codex']) mkdirSync(join(home, path), { recursive: true });
  writeFileSync(join(home, '.codex', 'AGENTS.md'), 'private user rule\n');
  const env = { HOME: home, PATH: join(home, '.local/bin'), TASKMEM_HOME: join(home, '.taskmem') };
  const context = {
    platform: 'linux', nodeVersion: '20.0.0', home, env,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    sourceRoot: packageRoot, packageRoot, tmpdir: '/var/tmp/taskmem-tests', npmCache: '/var/cache/npm-test',
  };
  return { home, env, context, args: { agents: 'codex', env, home }, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test('setup plan has the frozen deterministic envelope and redacts configuration contents', () => {
  const fx = fixture();
  try {
    const first = buildSetupPlan(fx.args, fx.context);
    const second = buildSetupPlan(fx.args, fx.context);
    assert.deepEqual(first, second);
    assert.deepEqual(Object.keys(first), [
      'kind', 'version', 'plan_sha256', 'taskmem_home', 'bin_target', 'project_parent',
      'integrations', 'operations', 'requires_confirmation',
    ]);
    assert.equal(first.kind, 'taskmem.setup-plan');
    assert.equal(first.version, 1);
    assert.match(first.plan_sha256, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(first.integrations, ['codex']);
    assert.equal(first.requires_confirmation, true);
    assert.equal(first.operations.some(operation => operation.path === join(realpathSync(fx.home), '.codex', 'hooks.json')), true);
    assert.match(
      first.operations.find(operation => operation.id === 'codex:1').managed_region,
      /hook trust.*unverified.*\/hooks/i,
    );
    assert.equal(JSON.stringify(first).includes('private user rule'), false);
    for (const operation of first.operations) {
      assert.equal(typeof operation.precondition_sha256, 'string');
      assert.equal(typeof operation.result_sha256, 'string');
    }
  } finally { fx.cleanup(); }
});

test('planning and dry-run are write-free; host and detection failures fail closed', () => {
  const fx = fixture();
  try {
    const plan = buildSetupPlan(fx.args, fx.context);
    assert.equal(existsSync(plan.taskmem_home), false);
    const dry = applySetupPlan(plan, { dryRun: true }, fx.context);
    assert.equal(dry.dry_run, true);
    assert.equal(existsSync(plan.taskmem_home), false);
    assert.throws(() => buildSetupPlan(fx.args, { ...fx.context, platform: 'win32' }), /not supported/i);
    assert.throws(() => buildSetupPlan({ ...fx.args, agents: undefined, exists: () => false, executableExists: () => false }, fx.context), /No supported Agent/i);
    assert.throws(() => buildSetupPlan(fx.args, { ...fx.context, env: { ...fx.env, PATH: '' } }), /No safe.*launcher/i);
  } finally { fx.cleanup(); }
});

test('apply requires the exact current digest and refuses drift after preview', () => {
  const fx = fixture();
  try {
    const plan = buildSetupPlan(fx.args, fx.context);
    assert.throws(
      () => applySetupPlan(plan, { confirmedPlanSha256: `sha256:${'0'.repeat(64)}` }, fx.context),
      /confirmation digest does not match/i,
    );
    writeFileSync(join(fx.home, '.codex', 'AGENTS.md'), 'changed after preview\n');
    assert.throws(
      () => applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context),
      /drift|current plan/i,
    );
    assert.equal(existsSync(plan.taskmem_home), false);
  } finally { fx.cleanup(); }
});

test('doctor and uninstall planning require managed provenance', () => {
  const fx = fixture();
  try {
    assert.throws(() => doctorTaskmem(fx.args, fx.context), /managed|manifest|installed/i);
    assert.throws(() => buildUninstallPlan(fx.args, fx.context), /managed|manifest|installed/i);
  } finally { fx.cleanup(); }
});

test('planning refuses atomic journal temp candidates and dangling provider targets', () => {
  const fx = fixture();
  try {
    const journalTemp = `${join(fx.home, '.taskmem')}.setup-journal.json.tmp-initial`;
    symlinkSync(join(fx.home, 'missing-journal-target'), journalTemp);
    assert.throws(() => buildSetupPlan(fx.args, fx.context), /journal|transaction|control/i);
    rmSync(journalTemp, { force: true });
    const agents = join(fx.home, '.codex', 'AGENTS.md');
    rmSync(agents);
    symlinkSync(join(fx.home, 'missing-provider-target'), agents);
    assert.throws(() => buildSetupPlan(fx.args, fx.context), /symbolic link|regular file/i);
  } finally { fx.cleanup(); }
});

test('setup apply preserves an explicit second safe PATH launcher choice', () => {
  const fx = fixture();
  const second = join(fx.home, 'second-bin');
  mkdirSync(second);
  const context = { ...fx.context, env: { ...fx.env, PATH: `${join(fx.home, '.local', 'bin')}:${second}` } };
  const args = { ...fx.args, env: context.env, binDir: second };
  try {
    const plan = buildSetupPlan(args, context);
    assert.equal(plan.bin_target, join(realpathSync(fx.home), 'second-bin', 'taskmem'));
    assert.equal(applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, context).ok, true);
    assert.equal(existsSync(join(second, 'taskmem')), true);
    assert.equal(existsSync(join(fx.home, '.local', 'bin', 'taskmem')), false);
  } finally { fx.cleanup(); }
});

test('setup applies, verifies, and uninstalls Qoder and QoderWork documented user-level surfaces', () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.home, '.qoder'), { recursive: true });
    mkdirSync(join(fx.home, '.qoderwork', 'skills'), { recursive: true });
    writeFileSync(join(fx.home, '.qoder', 'settings.json'), '{"qoder":true}');
    writeFileSync(join(fx.home, '.qoderwork', 'settings.json'), '{"qoderwork":true}');
    const args = { ...fx.args, agents: 'qoder,qoder_work' };
    const plan = buildSetupPlan(args, fx.context);
    assert.deepEqual(plan.integrations, ['qoder', 'qoder_work']);
    const paths = plan.operations.map(operation => operation.path);
    assert.equal(paths.includes(join(realpathSync(fx.home), '.qoder', 'settings.json')), true);
    assert.equal(paths.includes(join(realpathSync(fx.home), '.qoderwork', 'settings.json')), true);
    assert.equal(paths.includes(join(realpathSync(fx.home), '.qoderwork', 'skills', 'taskmem')), true);
    assert.equal(applySetupPlan(plan, { confirmedPlanSha256: plan.plan_sha256 }, fx.context).ok, true);
    assert.match(readFileSync(join(fx.home, '.qoderwork', 'skills', 'taskmem', 'SKILL.md'), 'utf8'), /TaskMem cross-session continuity/);
    const doctor = doctorTaskmem(args, fx.context);
    assert.equal(doctor.ready, true);
    assert.deepEqual(doctor.integrations, { qoder: 'healthy', qoder_work: 'healthy' });
    const skillDirectory = join(fx.home, '.qoderwork', 'skills', 'taskmem');
    writeFileSync(join(skillDirectory, 'unmanaged.txt'), 'user content\n');
    assert.equal(doctorTaskmem(args, fx.context).integrations.qoder_work, 'drifted');
    assert.throws(() => buildUninstallPlan(args, fx.context), /directory drift/);
    rmSync(join(skillDirectory, 'unmanaged.txt'));
    const rollbackPlan = buildUninstallPlan(args, fx.context);
    assert.throws(
      () => applyUninstallPlan(
        rollbackPlan,
        { confirmedPlanSha256: rollbackPlan.plan_sha256 },
        { ...fx.context, uninstallFailpoint: 'after-provider' },
      ),
      /Injected uninstall failure/,
    );
    assert.equal(doctorTaskmem(args, fx.context).integrations.qoder_work, 'healthy');
    const uninstall = buildUninstallPlan(args, fx.context);
    assert.equal(applyUninstallPlan(uninstall, { confirmedPlanSha256: uninstall.plan_sha256 }, fx.context).ok, true);
    assert.equal(readFileSync(join(fx.home, '.qoder', 'settings.json'), 'utf8'), '{"qoder":true}');
    assert.equal(readFileSync(join(fx.home, '.qoderwork', 'settings.json'), 'utf8'), '{"qoderwork":true}');
    assert.equal(existsSync(join(fx.home, '.qoderwork', 'skills', 'taskmem')), false);
  } finally { fx.cleanup(); }
});

test('setup refuses to replace an existing unmanaged QoderWork Skill directory', () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.home, '.qoderwork', 'skills', 'taskmem'), { recursive: true });
    writeFileSync(join(fx.home, '.qoderwork', 'skills', 'taskmem', 'notes.txt'), 'user content\n');
    assert.throws(
      () => buildSetupPlan({ ...fx.args, agents: 'qoder_work' }, fx.context),
      /unmanaged QoderWork Skill directory/,
    );
  } finally { fx.cleanup(); }
});
