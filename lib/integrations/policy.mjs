import { readFileSync } from 'node:fs';
import { renderAgentPolicy } from '../core.mjs';
import { resolveTaskmemHome } from './config.mjs';

const registry = JSON.parse(readFileSync(new URL('../../templates/integrations/legacy-block-digests.json', import.meta.url), 'utf8'));

export const legacyPolicyBlocks = Object.freeze(registry.blocks.map(entry => Object.freeze({
  label: entry.label,
  sha256: entry.sha256,
  semantic_clause_ids: Object.freeze([...entry.semantic_clause_ids]),
})));

const LEGACY_POLICY_VARIANTS = Object.freeze({
  'taskmem-core-v3-codex-2026-07-20': Object.freeze({ controller: 'codex', adapter: 'codex.mjs' }),
  'taskmem-core-v3-claude-code-2026-07-20': Object.freeze({ controller: 'claude_code', adapter: 'claude-code.mjs' }),
  'taskmem-core-v3-hermes-2026-07-20': Object.freeze({ controller: 'hermes', adapter: 'hermes.mjs' }),
});

export function legacyPolicyBlock(label) {
  const variant = LEGACY_POLICY_VARIANTS[label];
  if (!variant) return null;
  const { controller, adapter } = variant;
  return [
    '<!-- taskmem-core-v3 -->',
    '## 新项目与 TaskMem v3（先于一切）',
    '',
    'TaskMem 的唯一机制实现位于 `~/.taskmem/`；项目里只保存 `.taskmem/` 数据。禁止由本工具自行复制协议、发明 schema，或把 `~/.claude/taskmem/`、`~/.taskmem-template/` 当成独立实现。',
    '',
    '### 新项目初始化',
    '',
    `1. 在建目录之前，一次性向用户确认：项目名（并转换为短横线小写英文目录名）、项目目标、\`agent_mode\`、主控 \`controller\`、当前阶段 \`stage\`、下一步 \`next_step\`。本工具的建议 controller 是 \`${controller}\`，但以用户确认值为准。`,
    '2. 所有新项目必须位于 `~/projects/<slug>/`；若无权限创建，停止并提醒用户从 `~/projects` 重新启动，禁止回退到当前目录。',
    '3. 只有确认完上述字段后才能创建项目根目录，然后运行：',
    '',
    '```bash',
    'node ~/.taskmem/bin/taskmem-init.mjs --root ~/projects/<slug> --project-name "<name>" --goal "<goal>" --agent-mode <single|multi-light|multi-heavy|ultracode> --controller <codex|claude_code|hermes> --stage "<stage>" --next-step "<next_step>" --source-session "<optional session ref>" --json',
    '```',
    '',
    '4. 初始化后必须依次运行 `taskmem-validate` 和本工具的 resume adapter：',
    '',
    '```bash',
    'node ~/.taskmem/bin/taskmem-validate.mjs --root ~/projects/<slug> --json',
    `node ~/.taskmem/adapters/${adapter} resume --root ~/projects/<slug> --json`,
    '```',
    '',
    '只有 `.taskmem/READY` 存在、validate 成功、回读的项目目标/agent_mode/主控/阶段/下一步与用户确认值一致，才可让用户切换任务并说“继续”。只创建了空目录、部分文件或初始化失败时必须明确报告“未完成”，禁止空目录交接。',
    '',
    '### 会话恢复与继续',
    '',
    '- 进入含 `.taskmem/` 的项目时，先运行本工具 resume adapter，再读 `.taskmem/STATE.md`；若有 `active_task`，继续读该任务卡。',
    '- 用户说“继续”时，只依据 STATE 和 active_task 复述项目目标、agent_mode、当前阶段和下一步；不得从聊天记忆猜测。',
    '- v3 项目可读写；v2 模块化项目可兼容读取，也可通过共享核心执行原 schema 的 checkpoint 和 handoff，但不迁移；历史四文件项目只读，禁止批量迁移或静默改写。',
    '- 同一会话只有 controller 写 TaskMem。完整聊天留在各工具会话库；TaskMem 只记可接手状态、关键决策、任务、验证和原始会话引用。',
    '',
    '### 跨工作区交接（硬门禁）',
    '',
    '当当前会话讨论的是另一个既有项目，尤其当前 cwd 对目标项目只有读取权限时，禁止直接让用户切换目录后说“继续”。必须先读取目标 STATE 的 `updated_at`，再运行共享 handoff：',
    '',
    '```bash',
    `node ~/.taskmem/bin/taskmem-handoff.mjs --root <target-project> --held <STATE.updated_at> --module <module-id> --task-id <task-id> --title "<title>" --goal "<task goal>" --agent-mode <single|multi-light|multi-heavy|ultracode> --controller <codex|claude_code|hermes> --stage "<stage>" --next-step "<next step>" --source-session "<session ref>" --verification "<verification>" --agent ${controller} --json`,
    `node ~/.taskmem/adapters/${adapter} resume --root <target-project> --json`,
    '```',
    '',
    '只有 handoff 返回 `handoff_complete: true`，且回读的 `active_task`、`active_task_facts`、阶段和下一步与本次任务一致，才能让用户切换任务并说“继续”。目标目录不可写时，应请求一次精确写入授权；授权被拒绝、命令失败或回读不一致时，必须报告“交接未完成”，禁止给出虚假的“继续”指令。完整聊天仍留在原 Agent 会话库，只写任务事实和源会话引用。',
    '',
    '### Checkpoint',
    '',
    '任务开始/切换、验收通过、暂停、交接、会话结束前都必须写 checkpoint：',
    '',
    '```bash',
    `node ~/.taskmem/bin/taskmem-log.mjs --root <project> --held <STATE.updated_at> --reason "<what changed and next>" --agent ${controller} --json`,
    '```',
    '',
    'held 不匹配时禁止覆盖；按冲突输出重读 STATE 或请求用户裁决。',
    '<!-- /taskmem-core-v3 -->',
  ].join('\n');
}

function shellToken(value) {
  if (typeof value !== 'string' || !value || /^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function policyBlock(args, { adapter, provider, recommendedController }) {
  const home = resolveTaskmemHome(args);
  const policy = renderAgentPolicy({
    launcher: shellToken(args.launcher),
    adapterCommand: `/usr/bin/env node ${shellToken(`${home}/adapters/${adapter}`)} resume`,
    projectParent: args.projectParent,
    provider,
    recommendedController,
  });
  return {
    owner: 'taskmem-core-v3',
    open: policy.open,
    close: policy.close,
    content: policy.content,
    clauseIds: policy.clauseIds,
  };
}
