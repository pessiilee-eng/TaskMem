#!/usr/bin/env node
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_TEST_HOOKS, runPackedDemos } from './demo-fixture.mjs';

export { DEMO_TEST_HOOKS };

export const OUTPUT_PATHS = Object.freeze([
  'docs/evidence/demo-resume.json',
  'docs/evidence/demo-collaboration.json',
  'docs/assets/demo-resume.svg',
  'docs/assets/demo-collaboration.svg',
  'docs/assets/demo-new-project.svg',
  'docs/assets/demo-new-project.zh-CN.svg',
]);

export const COLLABORATION_CAPTION = 'Checkpoint facts are immediately available to supported adapters; write ownership moves only through an explicit controller transfer.';
export const BANNED_CLAIMS = Object.freeze([
  'live sync', 'real-time streaming', 'simultaneous agents', 'simultaneous writers', 'concurrent writers', 'multi-writer',
]);

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function terminalSvg({ id, title, description, eyebrow, lines, caption }) {
  const width = 1200;
  const height = 630;
  const lineHeight = 35;
  const lineMarkup = lines.map((line, index) => {
    const y = 190 + (index * lineHeight);
    const tone = line.tone === 'success' ? '#7EE787' : line.tone === 'muted' ? '#A9B7C6' : '#F5F7FA';
    return `  <text x="82" y="${y}" fill="${tone}" font-size="20">${escapeXml(line.text)}</text>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${id}-title ${id}-description">
  <title id="${id}-title">${escapeXml(title)}</title>
  <desc id="${id}-description">${escapeXml(description)}</desc>
  <rect width="1200" height="630" rx="28" fill="#071018"/>
  <rect x="34" y="34" width="1132" height="562" rx="18" fill="#0D1824" stroke="#7892A8" stroke-width="2"/>
  <circle cx="68" cy="68" r="7" fill="#FF7B72"/>
  <circle cx="92" cy="68" r="7" fill="#D29922"/>
  <circle cx="116" cy="68" r="7" fill="#7EE787"/>
  <text x="82" y="120" fill="#79C0FF" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="16" letter-spacing="1.6">${escapeXml(eyebrow)}</text>
  <text x="82" y="158" fill="#F5F7FA" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="28" font-weight="700">${escapeXml(title)}</text>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace">
${lineMarkup}
  </g>
  <line x1="82" y1="515" x2="1118" y2="515" stroke="#425466"/>
  <text x="82" y="548" fill="#D7E0E8" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="15">${escapeXml(caption)}</text>
</svg>
`;
}

function resumeSvg(evidence) {
  return terminalSvg({
    id: 'taskmem-demo-resume',
    eyebrow: `SUMMARIZED RUNTIME EVENTS  ·  ARTIFACT SHA-256 ${evidence.artifact.sha256.slice(0, 16)}…`,
    title: 'Resume without re-explanation',
    description: 'A terminal-style proof showing an exact activation, checkpoint, and fresh Codex adapter resume from the verified TaskMem package.',
    lines: [
      { text: 'event 01  activation preview planned and confirmed exactly', tone: 'muted' },
      { text: 'event 02  normalized proposal digest bound to the evidence', tone: 'success' },
      { text: 'event 03  active task T-build-task-list saved as in_progress', tone: 'success' },
      { text: 'event 04  checkpoint advanced to stage=implementation', tone: 'muted' },
      { text: 'event 05  fresh Codex adapter transcript contains only Continue', tone: 'muted' },
      { text: 'event 06  goal, mode, controller, stage, task, status, and next step restored', tone: 'success' },
    ],
    caption: 'A fresh Codex adapter process receives only Continue and reads the durable checkpoint facts from TaskMem.',
  });
}

function collaborationSvg(evidence) {
  return terminalSvg({
    id: 'taskmem-demo-collaboration',
    eyebrow: `PACKED ARTIFACT  SHA-256 ${evidence.artifact.sha256.slice(0, 16)}…`,
    title: 'Sequential collaboration with one writer',
    description: 'A terminal-style proof of read access, rejected writes, explicit controller transfer, and a successful checkpoint by the new controller.',
    lines: [
      { text: 'codex        ✓ checkpoint: controller=codex', tone: 'success' },
      { text: 'claude_code  ✓ resume: identical checkpoint facts', tone: 'success' },
      { text: 'claude_code  ✗ write rejected before transfer; state unchanged' },
      { text: 'codex        ✓ explicit transfer: codex → claude_code', tone: 'success' },
      { text: 'claude_code  ✓ advance and checkpoint: stage=verification', tone: 'success' },
      { text: 'codex        ✓ read succeeds; write rejects; state unchanged', tone: 'success' },
    ],
    caption: COLLABORATION_CAPTION,
  });
}

const NEW_PROJECT_COPY = Object.freeze({
  en: Object.freeze({
    id: 'taskmem-new-project',
    title: 'From a new Codex or Claude Code project to verified TaskMem recovery',
    description: 'A three-step illustrated workflow: after the first user message in a simple to-do app project, Codex or Claude Code offers one short opt-in, the user confirms recommended activation facts once, and a later fresh session restores a verified checkpoint.',
    headline: 'One short opt-in. One verified start.',
    subtitle: 'Open the folder in Codex or Claude Code. TaskMem waits for your first message.',
    firstStep: '01 · FIRST MESSAGE',
    readyMissing: '.taskmem/READY  not found',
    userMessage: 'You: Help me build a to-do app.',
    agentOffer: 'Agent: Enable TaskMem first?',
    enable: 'Enable TaskMem',
    confirmStep: '02 · CONFIRM ONCE',
    activationTitle: 'Recommended activation',
    activationLines: [
      'root        current workspace',
      'agent_mode  single',
      'controller  current agent',
      'stage       planning',
    ],
    confirm: 'Confirm this proposal?',
    activationProof: 'init ✓  validate ✓  readback ✓',
    resumeStep: '03 · AFTER WORK, FRESH SESSION',
    freshSession: 'Fresh supported-agent session',
    resumeCommand: 'Continue',
    restoredTitle: 'VERIFIED CHECKPOINT RESTORED',
    labels: Object.freeze({ goal: 'goal', stage: 'stage', task: 'task', next: 'next' }),
    footer: 'No silent initialization · no long setup prompt · exact init → validate → adapter readback',
    walkthrough: 'generated walkthrough',
  }),
  'zh-CN': Object.freeze({
    id: 'taskmem-new-project-zh-cn',
    title: '从 Codex 或 Claude Code 新项目到 TaskMem 验证恢复',
    description: '三步流程示意：用户在简单待办应用项目中发出第一条消息后，Codex 或 Claude Code 提示一次启用；用户确认推荐配置；之后的新会话恢复经过核验的 checkpoint。',
    headline: '一次简短启用，一次可靠开始。',
    subtitle: '在 Codex 或 Claude Code 中打开目录；TaskMem 会等待你的第一条消息。',
    firstStep: '01 · 第一条消息',
    readyMissing: '.taskmem/READY  未找到',
    userMessage: '你：帮我做一个简单的待办应用。',
    agentOffer: 'Agent：要先启用 TaskMem 吗？',
    enable: '启用 TaskMem',
    confirmStep: '02 · 确认一次',
    activationTitle: '推荐配置',
    activationLines: [
      '目录        当前工作区',
      '协作模式    single',
      '主控        当前 Agent',
      '阶段        planning',
    ],
    confirm: '确认这个方案？',
    activationProof: '初始化 ✓  验证 ✓  回读 ✓',
    resumeStep: '03 · 工作后，新会话',
    freshSession: '全新的受支持 Agent 会话',
    resumeCommand: '继续',
    restoredTitle: '已恢复核验通过的 CHECKPOINT',
    labels: Object.freeze({ goal: '目标', stage: '阶段', task: '任务', next: '下一步' }),
    footer: '不静默初始化 · 不要求冗长配置 · 精确执行 init → validate → adapter 回读',
    walkthrough: '生成的流程示意',
  }),
});

function newProjectSvg(evidence, language = 'en') {
  const copy = NEW_PROJECT_COPY[language];
  if (!copy) throw new Error(`Unsupported new-project demo language: ${language}`);
  const restored = evidence.restored;
  const wrap = (value, width = 23) => {
    const text = String(value).slice(0, width * 2 + 2);
    const preferredBreak = text.length > width ? text.lastIndexOf(' ', width) : -1;
    const breakAt = preferredBreak > 0 ? preferredBreak : Math.min(text.length, width);
    return [text.slice(0, breakAt), text.slice(breakAt).trimStart()];
  };
  const localizedValues = language === 'zh-CN'
    ? {
      goal: '构建一个简单的个人待办应用',
      stage: '实现中',
      nextStep: '添加截止日期和筛选功能',
    }
    : {
      goal: restored.project_goal,
      stage: restored.stage,
      nextStep: restored.next_step,
    };
  const [goalFirst, goalSecond] = language === 'zh-CN'
    ? [localizedValues.goal, '']
    : wrap(localizedValues.goal);
  const [nextStepFirst, nextStepSecond] = language === 'zh-CN'
    ? [localizedValues.nextStep, '']
    : wrap(localizedValues.nextStep);
  const taskId = String(restored.active_task).split('/').pop().replace(/\.md$/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="720" viewBox="0 0 1200 720" role="img" aria-labelledby="${copy.id}-title ${copy.id}-description">
  <title id="${copy.id}-title">${escapeXml(copy.title)}</title>
  <desc id="${copy.id}-description">${escapeXml(copy.description)}</desc>
  <rect width="1200" height="720" rx="30" fill="#0B0D0E"/>
  <rect x="36" y="34" width="1128" height="652" rx="22" fill="#15191B" stroke="#596367" stroke-width="2"/>
  <rect x="68" y="66" width="116" height="30" rx="15" fill="#D7FF3F"/>
  <text x="126" y="87" text-anchor="middle" fill="#111514" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="14" font-weight="800">TASKMEM</text>
  <text x="68" y="136" fill="#F4F7F5" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="34" font-weight="760">${escapeXml(copy.headline)}</text>
  <text x="68" y="169" fill="#AEB8B5" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="18">${escapeXml(copy.subtitle)}</text>

  <g font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif">
    <text x="68" y="218" fill="#D7FF3F" font-size="13" font-weight="800" letter-spacing="1.5">${escapeXml(copy.firstStep)}</text>
    <rect x="68" y="234" width="324" height="340" rx="18" fill="#202629" stroke="#4A5559"/>
    <circle cx="94" cy="260" r="6" fill="#FF706B"/>
    <circle cx="114" cy="260" r="6" fill="#F3C969"/>
    <circle cx="134" cy="260" r="6" fill="#73D89A"/>
    <text x="94" y="303" fill="#F4F7F5" font-size="16" font-weight="700">Codex / Claude Code · todo-app/</text>
    <text x="94" y="337" fill="#AEB8B5" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="15">${escapeXml(copy.readyMissing)}</text>
    <rect x="92" y="367" width="276" height="76" rx="14" fill="#2B3336"/>
    <text x="108" y="393" fill="#C8D0CD" font-size="14">${escapeXml(copy.userMessage)}</text>
    <text x="108" y="418" fill="#F4F7F5" font-size="14" font-weight="650">${escapeXml(copy.agentOffer)}</text>
    <rect x="152" y="469" width="216" height="58" rx="17" fill="#D7FF3F"/>
    <text x="260" y="505" text-anchor="middle" fill="#111514" font-size="16" font-weight="800">${escapeXml(copy.enable)}</text>

    <path d="M407 403 H424" stroke="#768185" stroke-width="3" stroke-linecap="round"/>
    <path d="M420 397 L428 403 L420 409" fill="none" stroke="#768185" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>

    <text x="444" y="218" fill="#D7FF3F" font-size="13" font-weight="800" letter-spacing="1.5">${escapeXml(copy.confirmStep)}</text>
    <rect x="444" y="234" width="312" height="340" rx="18" fill="#202629" stroke="#4A5559"/>
    <text x="470" y="278" fill="#F4F7F5" font-size="18" font-weight="700">${escapeXml(copy.activationTitle)}</text>
    <g fill="#C8D0CD" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="15">
      <text x="470" y="318">${escapeXml(copy.activationLines[0])}</text>
      <text x="470" y="350">${escapeXml(copy.activationLines[1])}</text>
      <text x="470" y="382">${escapeXml(copy.activationLines[2])}</text>
      <text x="470" y="414">${escapeXml(copy.activationLines[3])}</text>
    </g>
    <rect x="470" y="445" width="260" height="48" rx="13" fill="#2B3336" stroke="#D7FF3F"/>
    <text x="600" y="475" text-anchor="middle" fill="#F4F7F5" font-size="16" font-weight="700">${escapeXml(copy.confirm)}</text>
    <text x="470" y="535" fill="#73D89A" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="14">${escapeXml(copy.activationProof)}</text>

    <path d="M771 403 H788" stroke="#768185" stroke-width="3" stroke-linecap="round"/>
    <path d="M784 397 L792 403 L784 409" fill="none" stroke="#768185" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>

    <text x="808" y="218" fill="#D7FF3F" font-size="13" font-weight="800" letter-spacing="1.2">${escapeXml(copy.resumeStep)}</text>
    <rect x="808" y="234" width="324" height="340" rx="18" fill="#202629" stroke="#4A5559"/>
    <text x="834" y="278" fill="#F4F7F5" font-size="18" font-weight="700">${escapeXml(copy.freshSession)}</text>
    <rect x="972" y="303" width="134" height="48" rx="16" fill="#D7FF3F"/>
    <text x="1039" y="334" text-anchor="middle" fill="#111514" font-size="18" font-weight="800">${escapeXml(copy.resumeCommand)}</text>
    <text x="834" y="386" fill="#73D89A" font-size="15" font-weight="750">${escapeXml(copy.restoredTitle)}</text>
    <g fill="#C8D0CD" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="14">
      <text x="834" y="421">${escapeXml(copy.labels.goal)}       ${escapeXml(goalFirst)}</text>
      <text x="926" y="447">${escapeXml(goalSecond)}</text>
      <text x="834" y="473">${escapeXml(copy.labels.stage)}      ${escapeXml(localizedValues.stage)}</text>
      <text x="834" y="499">${escapeXml(copy.labels.task)}       ${escapeXml(taskId)}</text>
      <text x="834" y="525">${escapeXml(copy.labels.next)}       ${escapeXml(nextStepFirst)}</text>
      <text x="926" y="551">${escapeXml(nextStepSecond)}</text>
    </g>
  </g>

  <line x1="68" y1="612" x2="1132" y2="612" stroke="#3D4649"/>
  <text x="68" y="648" fill="#C8D0CD" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="16">${escapeXml(copy.footer)}</text>
  <text x="1132" y="648" text-anchor="end" fill="#7F8B8F" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12">${escapeXml(copy.walkthrough)}</text>
</svg>
`;
}

export function generateDemoOutputs(options) {
  const { tarball } = options;
  const generated = runPackedDemos({ tarball, hooks: options[DEMO_TEST_HOOKS] });
  const resume = {
    kind: 'taskmem.proof-demo', version: 1, demo: 'durable-resume', artifact: generated.artifact,
    ...generated.resume,
  };
  const collaboration = {
    kind: 'taskmem.proof-demo', version: 1, demo: 'sequential-collaboration', artifact: generated.artifact,
    ...generated.collaboration,
  };
  return new Map([
    [OUTPUT_PATHS[0], json(resume)],
    [OUTPUT_PATHS[1], json(collaboration)],
    [OUTPUT_PATHS[2], resumeSvg(resume)],
    [OUTPUT_PATHS[3], collaborationSvg(collaboration)],
    [OUTPUT_PATHS[4], newProjectSvg(resume, 'en')],
    [OUTPUT_PATHS[5], newProjectSvg(resume, 'zh-CN')],
  ]);
}

function existingRegularFile(path, label) {
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Error(`${label} must be a regular non-symlink file`);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

function canonicalOutputRoot(outputRoot) {
  const resolved = resolve(outputRoot);
  const filesystemRoot = parsePath(resolved).root;
  const parts = relative(filesystemRoot, resolved).split(sep).filter(Boolean);
  let current = filesystemRoot;
  for (const part of parts) {
    current = join(current, part);
    const entry = lstatSync(current);
    if (entry.isSymbolicLink()) throw new Error(`Output root has a symbolic-link ancestor: ${current}`);
    if (!entry.isDirectory()) throw new Error(`Output root has a non-directory ancestor: ${current}`);
  }
  if (realpathSync(resolved) !== resolved) throw new Error('Output root must be a canonical directory');
  return resolved;
}

function containedTarget(outputRoot, path) {
  const target = resolve(outputRoot, path);
  const rel = relative(outputRoot, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Generated output escapes the output root: ${path}`);
  }
  return target;
}

function safeParent(outputRoot, path, { create }) {
  const parent = dirname(containedTarget(outputRoot, path));
  const rel = relative(outputRoot, parent);
  let current = outputRoot;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    let entry;
    try { entry = lstatSync(current); }
    catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      if (!create) return false;
      mkdirSync(current, { mode: 0o755 });
      entry = lstatSync(current);
    }
    if (entry.isSymbolicLink()) throw new Error(`Output path has a symbolic-link ancestor: ${current}`);
    if (!entry.isDirectory()) throw new Error(`Output path has a non-directory ancestor: ${current}`);
  }
  return true;
}

class DirectoryIdentityError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'DirectoryIdentityError';
  }
}

function captureDirectoryIdentity(path, label) {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new DirectoryIdentityError(`Directory identity verification failed: ${label} is not a real directory`);
  }
  return { path, label, dev: entry.dev, ino: entry.ino };
}

function verifyDirectoryIdentity(identity) {
  let entry;
  try { entry = lstatSync(identity.path); }
  catch (error) {
    throw new DirectoryIdentityError(`Directory identity changed: ${identity.label} is unavailable`, { cause: error });
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()
    || entry.dev !== identity.dev || entry.ino !== identity.ino) {
    throw new DirectoryIdentityError(`Directory identity changed: ${identity.label}`);
  }
}

function bindOutputDirectoryChain(outputRoot, path, bindings = new Map()) {
  function bind(current, label) {
    if (bindings.has(current)) verifyDirectoryIdentity(bindings.get(current));
    else bindings.set(current, captureDirectoryIdentity(current, label));
  }

  bind(outputRoot, 'output root');
  const parent = dirname(containedTarget(outputRoot, path));
  const rel = relative(outputRoot, parent);
  let current = outputRoot;
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part);
    bind(current, relative(outputRoot, current));
  }
  return bindings;
}

function bindAllOutputDirectories(outputRoot) {
  const bindings = new Map();
  for (const path of OUTPUT_PATHS) bindOutputDirectoryChain(outputRoot, path, bindings);
  return bindings;
}

function verifyAllDirectoryIdentities(bindings) {
  for (const identity of bindings.values()) verifyDirectoryIdentity(identity);
}

export function synchronizeDemoOutputs(options) {
  const { outputs, root: requestedOutputRoot, mode } = options;
  let outputRoot = requestedOutputRoot;
  if (!(outputs instanceof Map) || !OUTPUT_PATHS.every(path => outputs.has(path)) || outputs.size !== OUTPUT_PATHS.length) {
    throw new Error('Generator must provide the exact deterministic output set');
  }
  if (mode !== 'write' && mode !== 'check') throw new Error('Mode must be write or check');
  outputRoot = canonicalOutputRoot(outputRoot);

  if (mode === 'check') {
    const failures = [];
    for (const path of OUTPUT_PATHS) {
      const target = join(outputRoot, path);
      if (!safeParent(outputRoot, path, { create: false }) || !existingRegularFile(target, path)) failures.push(`${path}: missing`);
      else {
        const bindings = bindOutputDirectoryChain(outputRoot, path);
        verifyAllDirectoryIdentities(bindings);
        if (!readFileSync(target).equals(Buffer.from(outputs.get(path)))) failures.push(`${path}: byte drift`);
        verifyAllDirectoryIdentities(bindings);
      }
    }
    if (failures.length) throw new Error(`Generated demo outputs are not current:\n${failures.join('\n')}`);
    return { status: 'current', paths: [...OUTPUT_PATHS] };
  }

  for (const path of OUTPUT_PATHS) {
    const target = containedTarget(outputRoot, path);
    if (safeParent(outputRoot, path, { create: false })) existingRegularFile(target, path);
  }
  for (const path of OUTPUT_PATHS) safeParent(outputRoot, path, { create: true });
  const directoryBindings = bindAllOutputDirectories(outputRoot);
  verifyAllDirectoryIdentities(directoryBindings);

  const staging = realpathSync(mkdtempSync(join(outputRoot, '.taskmem-demo-stage-')));
  let cleanupStaging = true;
  try {
    verifyAllDirectoryIdentities(directoryBindings);
    const publications = OUTPUT_PATHS.map((path, index) => {
      const target = containedTarget(outputRoot, path);
      safeParent(outputRoot, path, { create: false });
      const existed = existingRegularFile(target, path);
      const staged = join(staging, `output-${index}`);
      writeFileSync(staged, outputs.get(path), { flag: 'wx', mode: 0o600 });
      chmodSync(staged, 0o644);
      return {
        index,
        path,
        target,
        staged,
        backup: join(staging, `backup-${index}`),
        existed,
        backedUp: false,
        published: false,
      };
    });

    try {
      for (const publication of publications) {
        if (publication.existed) {
          verifyAllDirectoryIdentities(directoryBindings);
          renameSync(publication.target, publication.backup);
          publication.backedUp = true;
          verifyAllDirectoryIdentities(directoryBindings);
        }
        verifyAllDirectoryIdentities(directoryBindings);
        renameSync(publication.staged, publication.target);
        publication.published = true;
        options[DEMO_TEST_HOOKS]?.afterOutputPublish?.({
          index: publication.index,
          path: publication.path,
        });
        verifyAllDirectoryIdentities(directoryBindings);
      }
    } catch (publicationError) {
      const rollbackErrors = [];
      for (const publication of publications.toReversed()) {
        if (!publication.published && !publication.backedUp) continue;
        try {
          if (publication.published) {
            verifyAllDirectoryIdentities(directoryBindings);
            rmSync(publication.target);
            publication.published = false;
            verifyAllDirectoryIdentities(directoryBindings);
          }
          if (publication.backedUp) {
            verifyAllDirectoryIdentities(directoryBindings);
            renameSync(publication.backup, publication.target);
            publication.backedUp = false;
            verifyAllDirectoryIdentities(directoryBindings);
          }
        } catch (rollbackError) {
          rollbackErrors.push(`${publication.path}: ${rollbackError.message}`);
          cleanupStaging = false;
          break;
        }
      }
      if (rollbackErrors.length) {
        throw new Error(`${publicationError.message}\nRollback stopped; private recovery artifacts were preserved:\n${rollbackErrors.join('\n')}`, {
          cause: publicationError,
        });
      }
      throw publicationError;
    }
    return { status: 'written', paths: [...OUTPUT_PATHS] };
  } catch (error) {
    if (error instanceof DirectoryIdentityError) cleanupStaging = false;
    throw error;
  } finally {
    if (cleanupStaging) rmSync(staging, { recursive: true, force: true });
  }
}

function parse(argv) {
  let tarball;
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--tarball') {
      if (tarball !== undefined) throw new Error('Duplicate --tarball');
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--tarball requires a path');
      tarball = value;
      index += 1;
    } else if (token === '--write' || token === '--check') {
      if (mode !== undefined) throw new Error('Choose exactly one of --write or --check');
      mode = token.slice(2);
    } else throw new Error(`Unknown argument: ${token}`);
  }
  if (!tarball) throw new Error('--tarball is required');
  if (!mode) throw new Error('Choose exactly one of --write or --check');
  return { tarball, mode };
}

async function main(argv) {
  const args = parse(argv);
  const outputs = generateDemoOutputs({ tarball: args.tarball });
  const result = synchronizeDemoOutputs({ outputs, root, mode: args.mode });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
