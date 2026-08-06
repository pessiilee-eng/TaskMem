import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  BANNED_CLAIMS,
  COLLABORATION_CAPTION,
  DEMO_TEST_HOOKS,
  NEW_PROJECT_FACT_TRANSLATIONS,
  OUTPUT_PATHS,
  generateDemoOutputs,
  localizeNewProjectFacts,
  synchronizeDemoOutputs,
} from '../scripts/generate-demos.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const tarball = join(projectRoot, 'dist', 'taskmem-0.1.0.tgz');
const generator = join(projectRoot, 'scripts', 'generate-demos.mjs');
const roots = [];

function temporaryRoot(label) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `taskmem-demo-test-${label}-`)));
  roots.push(root);
  return root;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseOutputs(outputs) {
  return {
    resume: JSON.parse(outputs.get('docs/evidence/demo-resume.json')),
    collaboration: JSON.parse(outputs.get('docs/evidence/demo-collaboration.json')),
    resumeSvg: outputs.get('docs/assets/demo-resume.svg'),
    collaborationSvg: outputs.get('docs/assets/demo-collaboration.svg'),
    newProjectSvg: outputs.get('docs/assets/demo-new-project.svg'),
    newProjectZhSvg: outputs.get('docs/assets/demo-new-project.zh-CN.svg'),
  };
}

function assertEvidenceEnvelope(evidence, demo, tarballSha256) {
  assert.equal(evidence.kind, 'taskmem.proof-demo');
  assert.equal(evidence.version, 1);
  assert.equal(evidence.demo, demo);
  assert.equal(evidence.artifact.name, 'taskmem-0.1.0.tgz');
  assert.equal(evidence.artifact.sha256, tarballSha256);
  assert.ok(evidence.commands.length > 0);
  assert.ok(evidence.commands.every(command => command.cwd === '<fixture-root>'));
  assert.ok(evidence.results.length > 0);
  assert.ok(evidence.results.every(result => Number.isInteger(result.exit_code)));
  assert.ok(evidence.assertions.length > 0);
  assert.ok(evidence.assertions.every(assertion => assertion.passed === true));
}

function assertCompleteTreeSnapshot(snapshot) {
  assert.ok(snapshot.length > 0);
  assert.deepEqual(snapshot.map(entry => entry.path), snapshot.map(entry => entry.path).toSorted());
  assert.equal(new Set(snapshot.map(entry => entry.path)).size, snapshot.length);
  for (const entry of snapshot) {
    assert.deepEqual(Object.keys(entry).toSorted(), ['path', 'sha256', 'type']);
    assert.match(entry.path, /^(?:\.|[^/].*)$/);
    assert.match(entry.type, /^(?:directory|file|symlink|other)$/);
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
  }
}

function assertRejectedWriteEvidence(rejection, expectedError) {
  assert.equal(rejection.exit_code, 1);
  assert.deepEqual(rejection.result, { ok: false, error: expectedError });
  assert.equal(rejection.state_unchanged, true);
  assert.equal(rejection.tree_snapshot.unchanged, true);
  assertCompleteTreeSnapshot(rejection.tree_snapshot.before);
  assertCompleteTreeSnapshot(rejection.tree_snapshot.after);
  assert.deepEqual(rejection.tree_snapshot.after, rejection.tree_snapshot.before);
}

function assertSafePresentation(value) {
  assert.doesNotMatch(value, /\/Users\/|\/private\/tmp\/|taskmem-demo-(?:fixture|test)-/);
  assert.doesNotMatch(value, /(?:BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+\S+|(?:NPM|NODE_AUTH)_TOKEN)/i);
  for (const phrase of BANNED_CLAIMS) assert.doesNotMatch(value, new RegExp(phrase, 'i'));
}

test.after(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

test('packed artifact produces deterministic resume and sequential-collaboration evidence', () => {
  assert.equal(existsSync(tarball), true, 'build the frozen release artifact before generating demos');
  const first = generateDemoOutputs({ tarball });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  const second = generateDemoOutputs({ tarball });
  assert.deepEqual([...first.keys()], OUTPUT_PATHS);
  assert.deepEqual([...second.keys()], OUTPUT_PATHS);
  for (const path of OUTPUT_PATHS) assert.deepEqual(second.get(path), first.get(path), path);

  const tarballSha256 = sha256(readFileSync(tarball));
  const {
    resume, collaboration, resumeSvg, collaborationSvg, newProjectSvg, newProjectZhSvg,
  } = parseOutputs(first);
  assertEvidenceEnvelope(resume, 'durable-resume', tarballSha256);
  assertEvidenceEnvelope(collaboration, 'sequential-collaboration', tarballSha256);

  assert.deepEqual(resume.transcript, { adapter: 'codex', user_utterances: ['Continue'] });
  assert.equal(resume.results.find(result => result.operation === 'fresh-adapter-resume').parsed.adapter, 'codex');
  assert.deepEqual(resume.restored, {
    project_goal: 'Build a simple personal to-do app',
    agent_mode: 'single',
    controller: 'codex',
    stage: 'implementation',
    active_task: 'modules/M-todo-app/tasks/T-build-task-list.md',
    status: 'in_progress',
    next_step: 'Add due dates and filters',
  });
  assert.deepEqual(Object.keys(resume.activation).sort(), ['normalized_proposal_sha256', 'runtime_plan_confirmation']);
  assert.match(resume.activation.normalized_proposal_sha256, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(resume.activation.runtime_plan_confirmation, {
    preview_digest_supplied_verbatim: true,
    apply_returned_preview_digest: true,
  });
  const activationApply = resume.commands.find(command => command.operation === 'activation-apply');
  assert.equal(activationApply.arguments.preview_digest_supplied_verbatim, true);
  assert.equal(Object.hasOwn(activationApply.arguments, 'confirm_exact_preview'), false);
  assert.equal(Object.hasOwn(
    resume.results.find(result => result.operation === 'activation-plan').parsed,
    'proposal_bound',
  ), false);

  assert.deepEqual(collaboration.sequence.map(step => step.actor), [
    'codex', 'claude_code', 'claude_code', 'codex', 'claude_code', 'claude_code', 'codex', 'codex',
  ]);
  assert.deepEqual(collaboration.initial_checkpoint, {
    project_goal: 'Prove supported adapters can collaborate through explicit ownership',
    agent_mode: 'multi-light',
    controller: 'codex',
    stage: 'implementation',
    active_task: 'modules/M-demo-collaboration/tasks/T-collaboration-proof.md',
    status: 'in_progress',
    next_step: 'Transfer controller ownership to Claude Code',
  });
  assert.deepEqual(collaboration.final_checkpoint, {
    ...collaboration.initial_checkpoint,
    controller: 'claude_code',
    stage: 'verification',
    next_step: 'Verify the former controller is read-only',
  });
  assert.equal(collaboration.results.find(result => result.operation === 'claude-read-before-transfer').parsed.adapter, 'claude_code');
  assert.equal(collaboration.results.find(result => result.operation === 'codex-read-after-transfer').parsed.adapter, 'codex');
  assert.equal(
    collaboration.commands.find(command => command.operation === 'explicit-controller-transfer').arguments.from,
    'codex',
  );
  assert.ok(collaboration.assertions.some(assertion => (
    assertion.name === 'transfer source argument matches the published Codex identity'
    && assertion.passed === true
  )));
  assertRejectedWriteEvidence(
    collaboration.rejections.claude_before_transfer,
    'v3 checkpoint requires --agent equal to current controller: codex',
  );
  assertRejectedWriteEvidence(
    collaboration.rejections.codex_after_transfer,
    'v3 checkpoint requires --agent equal to current controller: claude_code',
  );
  assert.equal(collaboration.stale_transfer.exit_code, 3);
  assert.deepEqual(collaboration.stale_transfer.result, {
    ok: false,
    error: 'compare-before-write conflict; controller was not transferred',
  });
  assert.equal(collaboration.stale_transfer.controller_before, 'codex');
  assert.equal(collaboration.stale_transfer.controller_after, 'codex');
  assert.equal(collaboration.stale_transfer.state_unchanged, true);
  assert.deepEqual(collaboration.stale_transfer.audit_mutations, ['conflicts.log']);
  assertCompleteTreeSnapshot(collaboration.stale_transfer.tree_snapshot.before);
  assertCompleteTreeSnapshot(collaboration.stale_transfer.tree_snapshot.after);
  assert.notDeepEqual(
    collaboration.stale_transfer.tree_snapshot.after,
    collaboration.stale_transfer.tree_snapshot.before,
  );

  assert.match(resumeSvg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(resumeSvg, /<svg\b[^>]*role="img"/);
  assert.match(resumeSvg, /<title\b[^>]*>[^<]+<\/title>/);
  assert.match(resumeSvg, /<desc\b[^>]*>[^<]+<\/desc>/);
  assert.match(resumeSvg, /<text\b/);
  assert.doesNotMatch(resumeSvg, /<(?:image|foreignObject)\b/i);
  assert.doesNotMatch(resumeSvg, /\$/);
  assert.doesNotMatch(resumeSvg, /--confirm-exact-preview|fresh-codex-session|taskmem checkpoint --stage/i);
  assert.match(resumeSvg, /summarized runtime events/i);
  assert.doesNotMatch(resumeSvg, /[一-龥]/);
  assert.match(collaborationSvg, /<text\b/);
  assert.match(collaborationSvg, new RegExp(COLLABORATION_CAPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(collaborationSvg, /<(?:image|foreignObject)\b/i);
  assert.match(newProjectSvg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(newProjectSvg, /<svg\b[^>]*role="img"/);
  assert.match(newProjectSvg, /width="520" height="1340" viewBox="0 0 520 1340"/);
  assert.match(newProjectSvg, /<rect x="32" y="206" width="456" height="546"/);
  assert.match(newProjectSvg, /<rect x="32" y="854" width="456" height="360"/);
  assert.match(newProjectSvg, /<path d="M260 772 V804"/);
  assert.doesNotMatch(newProjectSvg, /font-size="(?:[0-9]|1[0-3])"/);
  assert.ok(18 * (360 / 520) >= 12, '18px body copy must remain at least 12px in a 360px README viewport');
  assert.match(newProjectSvg, /<title\b[^>]*>[^<]+<\/title>/);
  assert.match(newProjectSvg, /<desc\b[^>]*>[^<]+<\/desc>/);
  assert.match(newProjectSvg, /Codex \/ Claude Code · todo-app\//);
  assert.match(newProjectSvg, /<text x="301" y="317"[^>]*font-size="18"[^>]*>Help me build a simple to-do app\.<\/text>/);
  assert.match(newProjectSvg, /<text x="68" y="398"[^>]*font-size="18"[^>]*>TaskMem is not enabled here yet\.<\/text>/);
  assert.match(newProjectSvg, /<text x="68" y="423"[^>]*font-size="18"[^>]*>Enable it before I start\?<\/text>/);
  assert.doesNotMatch(newProjectSvg, /benchmarking/i);
  assert.doesNotMatch(newProjectSvg, /[一-龥]/);
  assert.match(newProjectSvg, /01 · FIRST SESSION/);
  assert.match(newProjectSvg, /<text x="371" y="487" text-anchor="middle"[^>]*font-size="18"[^>]*>Enable TaskMem<\/text>/);
  assert.match(newProjectSvg, /<text x="68" y="548"[^>]*font-size="18"[^>]*>I will use todo-app · single mode,<\/text>/);
  assert.match(newProjectSvg, /<text x="68" y="573"[^>]*font-size="18"[^>]*>with this Agent in control\. Confirm\?<\/text>/);
  assert.match(newProjectSvg, /<text x="402" y="637" text-anchor="middle"[^>]*font-size="18"[^>]*>Confirm<\/text>/);
  assert.match(newProjectSvg, /✓ TaskMem is ready/);
  assert.match(newProjectSvg, /initialized · validated · read back/);
  assert.match(newProjectSvg, /02 · FRESH SESSION/);
  assert.match(newProjectSvg, /New Codex \/ Claude Code chat/);
  assert.match(newProjectSvg, /<text x="402" y="964" text-anchor="middle"[^>]*font-size="18"[^>]*>Continue<\/text>/);
  assert.match(newProjectSvg, /✓ Work restored/);
  assert.match(newProjectSvg, /Personal to-do app/);
  assert.match(newProjectSvg, />Now<\/text>/);
  assert.match(newProjectSvg, /implementation/);
  assert.match(newProjectSvg, />Next<\/text>/);
  assert.match(newProjectSvg, /<text x="68" y="1182"[^>]*font-size="18"[^>]*>Add due dates and filters<\/text>/);
  assert.doesNotMatch(newProjectSvg, /T-build-task-list|Recommended activation|Confirm this proposal/);
  const englishFlow = [
    '01 · FIRST SESSION', 'Help me build a simple to-do app.', 'TaskMem is not enabled here yet.',
    '>Enable TaskMem</', 'I will use todo-app · single mode,', '>Confirm</', '✓ TaskMem is ready',
    '02 · FRESH SESSION', '>Continue</', '✓ Work restored',
  ];
  for (let index = 1; index < englishFlow.length; index += 1) {
    assert.ok(newProjectSvg.indexOf(englishFlow[index - 1]) < newProjectSvg.indexOf(englishFlow[index]));
  }
  assert.doesNotMatch(newProjectSvg, /artifact [a-f0-9]{12}/);
  assert.doesNotMatch(newProjectSvg, /<(?:image|foreignObject)\b/i);

  assert.match(newProjectZhSvg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(newProjectZhSvg, /<svg\b[^>]*role="img"/);
  assert.match(newProjectZhSvg, /width="520" height="1340" viewBox="0 0 520 1340"/);
  assert.match(newProjectZhSvg, /<rect x="32" y="206" width="456" height="546"/);
  assert.match(newProjectZhSvg, /<rect x="32" y="854" width="456" height="360"/);
  assert.doesNotMatch(newProjectZhSvg, /font-size="(?:[0-9]|1[0-3])"/);
  assert.match(newProjectZhSvg, /Codex \/ Claude Code · todo-app\//);
  assert.match(newProjectZhSvg, /<text x="301" y="317"[^>]*font-size="18"[^>]*>帮我做一个简单的待办应用。<\/text>/);
  assert.match(newProjectZhSvg, /<text x="68" y="398"[^>]*font-size="18"[^>]*>这个项目还没有启用 TaskMem。<\/text>/);
  assert.match(newProjectZhSvg, /<text x="68" y="423"[^>]*font-size="18"[^>]*>要先启用再开始吗？<\/text>/);
  assert.match(newProjectZhSvg, /<text x="371" y="487" text-anchor="middle"[^>]*font-size="18"[^>]*>启用 TaskMem<\/text>/);
  assert.match(newProjectZhSvg, /01 · 第一次会话/);
  assert.match(newProjectZhSvg, /<text x="68" y="548"[^>]*font-size="18"[^>]*>我会使用 todo-app · single 模式，<\/text>/);
  assert.match(newProjectZhSvg, /<text x="68" y="573"[^>]*font-size="18"[^>]*>由当前 Agent 主控。确认这样启用吗？<\/text>/);
  assert.match(newProjectZhSvg, /<text x="402" y="637" text-anchor="middle"[^>]*font-size="18"[^>]*>确认<\/text>/);
  assert.match(newProjectZhSvg, /✓ TaskMem 已就绪/);
  assert.match(newProjectZhSvg, /已初始化 · 已验证 · 已回读/);
  assert.match(newProjectZhSvg, /02 · 全新会话/);
  assert.match(newProjectZhSvg, /新的 Codex \/ Claude Code 聊天/);
  assert.match(newProjectZhSvg, /<text x="402" y="964" text-anchor="middle"[^>]*font-size="18"[^>]*>继续<\/text>/);
  assert.match(newProjectZhSvg, /✓ 工作已恢复/);
  assert.match(newProjectZhSvg, /个人待办应用/);
  assert.match(newProjectZhSvg, />当前<\/text>/);
  assert.match(newProjectZhSvg, /实现中/);
  assert.match(newProjectZhSvg, />下一步<\/text>/);
  assert.match(newProjectZhSvg, /<text x="68" y="1182"[^>]*font-size="18"[^>]*>添加截止日期和筛选功能<\/text>/);
  assert.doesNotMatch(newProjectZhSvg, /T-build-task-list|推荐配置|确认这个方案/);
  const chineseFlow = [
    '01 · 第一次会话', '帮我做一个简单的待办应用。', '这个项目还没有启用 TaskMem。',
    '>启用 TaskMem</', '我会使用 todo-app · single 模式，', '>确认</', '✓ TaskMem 已就绪',
    '02 · 全新会话', '>继续</', '✓ 工作已恢复',
  ];
  for (let index = 1; index < chineseFlow.length; index += 1) {
    assert.ok(newProjectZhSvg.indexOf(chineseFlow[index - 1]) < newProjectZhSvg.indexOf(chineseFlow[index]));
  }
  assert.doesNotMatch(newProjectZhSvg, /Help me build|Enable TaskMem|Work restored|FRESH SESSION/);
  assert.doesNotMatch(newProjectZhSvg, /checkpoint/i);
  assert.doesNotMatch(newProjectZhSvg, /生成的流程示意/);
  assert.doesNotMatch(newProjectZhSvg, /<(?:image|foreignObject)\b/i);

  for (const value of first.values()) assertSafePresentation(String(value));
});

test('new-project fact localization stays evidence-keyed and fails closed', () => {
  const restored = {
    stage: 'implementation',
    next_step: 'Add due dates and filters',
  };

  assert.deepEqual(localizeNewProjectFacts(restored, 'en'), {
    stage: 'implementation',
    nextStep: 'Add due dates and filters',
  });
  assert.deepEqual(localizeNewProjectFacts(restored, 'zh-CN'), {
    stage: '实现中',
    nextStep: '添加截止日期和筛选功能',
  });
  assert.equal(NEW_PROJECT_FACT_TRANSLATIONS['zh-CN'].stages.implementation, '实现中');
  assert.equal(
    NEW_PROJECT_FACT_TRANSLATIONS['zh-CN'].nextSteps['Add due dates and filters'],
    '添加截止日期和筛选功能',
  );
  assert.throws(
    () => localizeNewProjectFacts({ ...restored, stage: 'verification' }, 'zh-CN'),
    /Missing zh-CN translation for restored stage: verification/,
  );
  assert.throws(
    () => localizeNewProjectFacts({ ...restored, next_step: 'Ship it' }, 'zh-CN'),
    /Missing zh-CN translation for restored next step: Ship it/,
  );
  assert.throws(
    () => localizeNewProjectFacts(restored, 'fr'),
    /Unsupported new-project fact language: fr/,
  );
});

test('write publishes the exact output set and check detects missing or drifted bytes without mutation', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('sync');
  const written = synchronizeDemoOutputs({ outputs, root, mode: 'write' });
  assert.deepEqual(written.paths, OUTPUT_PATHS);
  assert.equal(written.status, 'written');
  assert.equal(synchronizeDemoOutputs({ outputs, root, mode: 'check' }).status, 'current');

  const missing = resolve(root, OUTPUT_PATHS[0]);
  rmSync(missing);
  assert.throws(() => synchronizeDemoOutputs({ outputs, root, mode: 'check' }), /missing/i);
  assert.equal(existsSync(missing), false);

  synchronizeDemoOutputs({ outputs, root, mode: 'write' });
  const drifted = resolve(root, OUTPUT_PATHS[1]);
  writeFileSync(drifted, 'drifted\n');
  const before = readFileSync(drifted);
  assert.throws(() => synchronizeDemoOutputs({ outputs, root, mode: 'check' }), /drift/i);
  assert.deepEqual(readFileSync(drifted), before);
});

test('generation rejects a symlink instead of trusting a tarball alias', () => {
  const root = temporaryRoot('tarball-link');
  const linked = join(root, 'taskmem.tgz');
  mkdirSync(root, { recursive: true });
  symlinkSync(tarball, linked);
  assert.throws(() => generateDemoOutputs({ tarball: linked }), /regular.*non-symlink|symbolic/i);
});

test('generation promptly rejects a FIFO input as a non-regular artifact', () => {
  const root = temporaryRoot('tarball-fifo');
  const fifo = join(root, 'taskmem.tgz');
  assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  const result = spawnSync(process.execPath, [generator, '--tarball', fifo, '--check'], {
    encoding: 'utf8',
    timeout: 1000,
    killSignal: 'SIGKILL',
  });
  assert.equal(result.error, undefined, 'FIFO rejection must return before the timeout');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /regular.*non-symlink/i);
});

test('captured tarball bytes remain the installed and hash-bound source after caller-path replacement', () => {
  const root = temporaryRoot('tarball-swap');
  const callerPath = join(root, 'taskmem-0.1.0.tgz');
  const original = readFileSync(tarball);
  writeFileSync(callerPath, original);
  let replaced = false;
  const outputs = generateDemoOutputs({
    tarball: callerPath,
    [DEMO_TEST_HOOKS]: {
      afterTarballCapture() {
        rmSync(callerPath);
        writeFileSync(callerPath, 'replacement is not a package\n');
        replaced = true;
      },
    },
  });
  assert.equal(replaced, true);
  assert.notEqual(sha256(readFileSync(callerPath)), sha256(original));
  assert.equal(JSON.parse(outputs.get('docs/evidence/demo-resume.json')).artifact.sha256, sha256(original));
});

test('write and check reject a symlinked output ancestor without touching its outside target', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('output-alias');
  const outside = temporaryRoot('output-outside');
  const victim = join(outside, 'victim.txt');
  writeFileSync(victim, 'preserve outside bytes\n');
  symlinkSync(outside, join(root, 'docs'));
  for (const mode of ['check', 'write']) {
    assert.throws(() => synchronizeDemoOutputs({ outputs, root, mode }), /symbolic|symlink|canonical/i);
    assert.equal(readFileSync(victim, 'utf8'), 'preserve outside bytes\n');
  }
  assert.deepEqual(readFileSync(victim), Buffer.from('preserve outside bytes\n'));
});

test('write uses private random staging and cannot overwrite a precreated old-temp symlink victim', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('old-temp');
  const outside = temporaryRoot('old-temp-victim');
  const victim = join(outside, 'victim.txt');
  const evidence = join(root, 'docs', 'evidence');
  mkdirSync(evidence, { recursive: true });
  writeFileSync(victim, 'victim stays unchanged\n');
  symlinkSync(victim, join(evidence, `demo-resume.json.tmp-${process.pid}`));
  assert.equal(synchronizeDemoOutputs({ outputs, root, mode: 'write' }).status, 'written');
  assert.equal(readFileSync(victim, 'utf8'), 'victim stays unchanged\n');
});

test('write binds every output parent identity and never publishes through a replacement alias', () => {
  const original = generateDemoOutputs({ tarball });
  const replacement = new Map(original);
  replacement.set(OUTPUT_PATHS[0], 'replacement resume bytes\n');
  replacement.set(OUTPUT_PATHS[1], 'replacement collaboration bytes\n');
  const root = temporaryRoot('parent-swap');
  const outside = temporaryRoot('parent-outside');
  const evidence = join(root, 'docs', 'evidence');
  const displaced = join(root, 'docs', 'displaced-evidence');
  const outsideVictim = join(outside, 'victim.txt');
  synchronizeDemoOutputs({ outputs: original, root, mode: 'write' });
  writeFileSync(outsideVictim, 'outside remains untouched\n');

  assert.throws(() => synchronizeDemoOutputs({
    outputs: replacement,
    root,
    mode: 'write',
    [DEMO_TEST_HOOKS]: {
      afterOutputPublish({ index }) {
        if (index !== 0) return;
        renameSync(evidence, displaced);
        symlinkSync(outside, evidence);
      },
    },
  }), /directory identity (?:changed|verification failed)/i);

  assert.equal(readFileSync(outsideVictim, 'utf8'), 'outside remains untouched\n');
  assert.equal(existsSync(join(outside, 'demo-collaboration.json')), false);
  assert.deepEqual(readFileSync(join(displaced, 'demo-collaboration.json')), Buffer.from(original.get(OUTPUT_PATHS[1])));
  const recovery = readdirSync(root).filter(name => name.startsWith('.taskmem-demo-stage-'));
  assert.equal(recovery.length, 1, 'unsafe automatic restoration must preserve private recovery artifacts');
  assert.deepEqual(readFileSync(join(root, recovery[0], 'backup-0')), Buffer.from(original.get(OUTPUT_PATHS[0])));
});

test('write publishes all outputs as exact 0644 files independent of umask', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('output-modes');
  const previousUmask = process.umask(0o077);
  try { synchronizeDemoOutputs({ outputs, root, mode: 'write' }); }
  finally { process.umask(previousUmask); }
  for (const path of OUTPUT_PATHS) {
    const target = resolve(root, path);
    assert.equal(lstatSync(target).isFile(), true, path);
    assert.equal(statSync(target).mode & 0o777, 0o644, path);
  }
});

test('write preflights every output before an invalid later parent can replace earlier JSON', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('preflight-all');
  const evidence = join(root, 'docs', 'evidence');
  mkdirSync(evidence, { recursive: true });
  const resume = join(evidence, 'demo-resume.json');
  const collaboration = join(evidence, 'demo-collaboration.json');
  writeFileSync(resume, 'old resume bytes\n');
  writeFileSync(collaboration, 'old collaboration bytes\n');
  writeFileSync(join(root, 'docs', 'assets'), 'blocks the later SVG parent\n');
  assert.throws(() => synchronizeDemoOutputs({ outputs, root, mode: 'write' }), /non-directory/i);
  assert.equal(readFileSync(resume, 'utf8'), 'old resume bytes\n');
  assert.equal(readFileSync(collaboration, 'utf8'), 'old collaboration bytes\n');
});

test('write rolls back the complete output set when a later publication fails', () => {
  const outputs = generateDemoOutputs({ tarball });
  const root = temporaryRoot('publish-rollback');
  synchronizeDemoOutputs({ outputs, root, mode: 'write' });
  const previous = new Map(OUTPUT_PATHS.map((path, index) => [path, Buffer.from(`prior-${index}\n`)]));
  const previousModes = [0o600, 0o620, 0o640, 0o644, 0o664, 0o604];
  for (const [index, [path, bytes]] of [...previous].entries()) {
    const target = resolve(root, path);
    writeFileSync(target, bytes);
    chmodSync(target, previousModes[index]);
  }
  assert.throws(() => synchronizeDemoOutputs({
    outputs,
    root,
    mode: 'write',
    [DEMO_TEST_HOOKS]: {
      afterOutputPublish({ index }) {
        if (index === 1) throw new Error('injected publication failure');
      },
    },
  }), /injected publication failure/);
  for (const [index, [path, bytes]] of [...previous].entries()) {
    const target = resolve(root, path);
    assert.deepEqual(readFileSync(target), bytes, path);
    assert.equal(lstatSync(target).isFile(), true, path);
    assert.equal(statSync(target).mode & 0o777, previousModes[index], path);
  }
  assert.deepEqual(readdirSync(root).filter(name => name.startsWith('.taskmem-demo-stage-')), []);
});
