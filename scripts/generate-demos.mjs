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
    description: 'Two recognizable chat windows show the complete TaskMem flow in Codex or Claude Code: the first session enables TaskMem with one confirmation, and a fresh session restores the verified work after the user says Continue.',
    headline: 'Two chats. One continuous project.',
    subtitle: 'The same simple flow works in Codex and Claude Code.',
    firstStep: '01 · FIRST SESSION',
    firstSession: 'Codex / Claude Code · todo-app/',
    userLabel: 'YOU',
    agentLabel: 'AGENT',
    userMessage: 'Help me build a simple to-do app.',
    agentOfferLine1: 'TaskMem is not enabled here yet.',
    agentOfferLine2: 'Enable it before I start?',
    enable: 'Enable TaskMem',
    proposalLine1: 'I will use todo-app · single mode,',
    proposalLine2: 'with this Agent in control. Confirm?',
    confirm: 'Confirm',
    readyTitle: '✓ TaskMem is ready',
    activationProof: 'initialized · validated · read back',
    resumeStep: '02 · FRESH SESSION',
    freshSession: 'New Codex / Claude Code chat',
    resumeCommand: 'Continue',
    restoredTitle: '✓ Work restored',
    restoredProject: 'Personal to-do app',
    stageLabel: 'Now',
    nextLabel: 'Next',
    footer: 'First chat: enable once. Later chats: continue from the verified checkpoint.',
    walkthrough: 'generated walkthrough',
  }),
  'zh-CN': Object.freeze({
    id: 'taskmem-new-project-zh-cn',
    title: '从 Codex 或 Claude Code 新项目到 TaskMem 验证恢复',
    description: '两个清晰的聊天窗口展示 Codex 或 Claude Code 中的完整 TaskMem 流程：第一次会话确认并启用，之后的新会话中用户只说继续，Agent 就恢复经过核验的工作。',
    headline: '两个会话，一项工作不断档。',
    subtitle: 'Codex 和 Claude Code 都按同一套简单流程工作。',
    firstStep: '01 · 第一次会话',
    firstSession: 'Codex / Claude Code · todo-app/',
    userLabel: '你',
    agentLabel: 'AGENT',
    userMessage: '帮我做一个简单的待办应用。',
    agentOfferLine1: '这个项目还没有启用 TaskMem。',
    agentOfferLine2: '要先启用再开始吗？',
    enable: '启用 TaskMem',
    proposalLine1: '我会使用 todo-app · single 模式，',
    proposalLine2: '由当前 Agent 主控。确认这样启用吗？',
    confirm: '确认',
    readyTitle: '✓ TaskMem 已就绪',
    activationProof: '已初始化 · 已验证 · 已回读',
    resumeStep: '02 · 全新会话',
    freshSession: '新的 Codex / Claude Code 聊天',
    resumeCommand: '继续',
    restoredTitle: '✓ 工作已恢复',
    restoredProject: '个人待办应用',
    stageLabel: '当前',
    nextLabel: '下一步',
    footer: '第一次聊天启用一次；之后的新会话从已验证 checkpoint 继续。',
    walkthrough: '生成的流程示意',
  }),
});

function newProjectSvg(evidence, language = 'en') {
  const copy = NEW_PROJECT_COPY[language];
  if (!copy) throw new Error(`Unsupported new-project demo language: ${language}`);
  const restored = evidence.restored;
  const localizedValues = language === 'zh-CN'
    ? {
      stage: '实现中',
      nextStep: '添加截止日期和筛选功能',
    }
    : {
      stage: restored.stage,
      nextStep: restored.next_step,
    };
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="860" viewBox="0 0 1200 860" role="img" aria-labelledby="${copy.id}-title ${copy.id}-description">
  <title id="${copy.id}-title">${escapeXml(copy.title)}</title>
  <desc id="${copy.id}-description">${escapeXml(copy.description)}</desc>
  <rect width="1200" height="860" rx="30" fill="#0B0D0E"/>
  <rect x="36" y="34" width="1128" height="792" rx="22" fill="#15191B" stroke="#596367" stroke-width="2"/>
  <rect x="68" y="66" width="116" height="30" rx="15" fill="#D7FF3F"/>
  <text x="126" y="87" text-anchor="middle" fill="#111514" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="14" font-weight="800">TASKMEM</text>
  <text x="68" y="136" fill="#F4F7F5" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="34" font-weight="760">${escapeXml(copy.headline)}</text>
  <text x="68" y="169" fill="#AEB8B5" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="18">${escapeXml(copy.subtitle)}</text>

  <g font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif">
    <text x="68" y="218" fill="#D7FF3F" font-size="13" font-weight="800" letter-spacing="1.5">${escapeXml(copy.firstStep)}</text>
    <rect x="68" y="234" width="650" height="500" rx="18" fill="#202629" stroke="#4A5559"/>
    <circle cx="94" cy="260" r="6" fill="#FF706B"/>
    <circle cx="114" cy="260" r="6" fill="#F3C969"/>
    <circle cx="134" cy="260" r="6" fill="#73D89A"/>
    <text x="158" y="266" fill="#AEB8B5" font-size="13" font-weight="650">${escapeXml(copy.firstSession)}</text>

    <text x="690" y="302" text-anchor="end" fill="#AEB8B5" font-size="10" font-weight="800" letter-spacing="1">${escapeXml(copy.userLabel)}</text>
    <rect x="344" y="310" width="346" height="46" rx="16" fill="#D7FF3F"/>
    <text x="669" y="339" text-anchor="end" fill="#111514" font-size="15" font-weight="720">${escapeXml(copy.userMessage)}</text>

    <text x="94" y="378" fill="#AEB8B5" font-size="10" font-weight="800" letter-spacing="1">${escapeXml(copy.agentLabel)}</text>
    <rect x="94" y="386" width="390" height="66" rx="16" fill="#2B3336"/>
    <text x="112" y="412" fill="#F4F7F5" font-size="15" font-weight="690">${escapeXml(copy.agentOfferLine1)}</text>
    <text x="112" y="436" fill="#C8D0CD" font-size="15">${escapeXml(copy.agentOfferLine2)}</text>

    <rect x="472" y="466" width="218" height="44" rx="15" fill="#D7FF3F"/>
    <text x="669" y="494" text-anchor="end" fill="#111514" font-size="15" font-weight="800">${escapeXml(copy.enable)}</text>

    <rect x="94" y="524" width="450" height="66" rx="16" fill="#2B3336"/>
    <text x="112" y="550" fill="#F4F7F5" font-size="15" font-weight="690">${escapeXml(copy.proposalLine1)}</text>
    <text x="112" y="574" fill="#C8D0CD" font-size="15">${escapeXml(copy.proposalLine2)}</text>

    <rect x="548" y="604" width="142" height="44" rx="15" fill="#D7FF3F"/>
    <text x="669" y="632" text-anchor="end" fill="#111514" font-size="15" font-weight="800">${escapeXml(copy.confirm)}</text>

    <rect x="94" y="666" width="332" height="52" rx="16" fill="#173326" stroke="#4B9B69"/>
    <text x="112" y="688" fill="#73D89A" font-size="15" font-weight="800">${escapeXml(copy.readyTitle)}</text>
    <text x="112" y="708" fill="#B7C7BF" font-size="11">${escapeXml(copy.activationProof)}</text>

    <path d="M742 449 H770" stroke="#768185" stroke-width="3" stroke-linecap="round"/>
    <path d="M766 442 L776 449 L766 456" fill="none" stroke="#768185" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>

    <text x="790" y="218" fill="#D7FF3F" font-size="13" font-weight="800" letter-spacing="1.2">${escapeXml(copy.resumeStep)}</text>
    <rect x="790" y="234" width="342" height="500" rx="18" fill="#202629" stroke="#4A5559"/>
    <circle cx="816" cy="260" r="6" fill="#FF706B"/>
    <circle cx="836" cy="260" r="6" fill="#F3C969"/>
    <circle cx="856" cy="260" r="6" fill="#73D89A"/>
    <text x="880" y="266" fill="#AEB8B5" font-size="13" font-weight="650">${escapeXml(copy.freshSession)}</text>

    <text x="1106" y="316" text-anchor="end" fill="#AEB8B5" font-size="10" font-weight="800" letter-spacing="1">${escapeXml(copy.userLabel)}</text>
    <rect x="934" y="324" width="172" height="48" rx="16" fill="#D7FF3F"/>
    <text x="1085" y="354" text-anchor="end" fill="#111514" font-size="17" font-weight="800">${escapeXml(copy.resumeCommand)}</text>

    <text x="816" y="398" fill="#AEB8B5" font-size="10" font-weight="800" letter-spacing="1">${escapeXml(copy.agentLabel)}</text>
    <rect x="816" y="406" width="290" height="214" rx="16" fill="#2B3336"/>
    <text x="836" y="440" fill="#73D89A" font-size="18" font-weight="800">${escapeXml(copy.restoredTitle)}</text>
    <text x="836" y="477" fill="#F4F7F5" font-size="17" font-weight="740">${escapeXml(copy.restoredProject)}</text>
    <line x1="836" y1="495" x2="1086" y2="495" stroke="#465054"/>
    <text x="836" y="526" fill="#AEB8B5" font-size="13">${escapeXml(copy.stageLabel)}</text>
    <text x="1086" y="526" text-anchor="end" fill="#F4F7F5" font-size="14" font-weight="720">${escapeXml(localizedValues.stage)}</text>
    <text x="836" y="558" fill="#AEB8B5" font-size="13">${escapeXml(copy.nextLabel)}</text>
    <text x="836" y="585" fill="#F4F7F5" font-size="14" font-weight="720">${escapeXml(localizedValues.nextStep)}</text>
  </g>

  <line x1="68" y1="766" x2="1132" y2="766" stroke="#3D4649"/>
  <text x="68" y="808" fill="#C8D0CD" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="15">${escapeXml(copy.footer)}</text>
  <text x="1132" y="808" text-anchor="end" fill="#7F8B8F" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12">${escapeXml(copy.walkthrough)}</text>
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
