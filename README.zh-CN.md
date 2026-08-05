# TaskMem

[English](README.md) · 简体中文

继续工作，不必重新解释。

TaskMem 为编码 Agent 项目保存经过核验、归项目所有的 checkpoint。打开一个全新的 Codex、Claude Code 或 Hermes 会话，只说 `继续`，即可恢复项目目标、当前阶段、活动任务、状态和下一步，而不是依赖聊天记忆猜测。

![从新项目到新会话恢复的完整路径](docs/assets/demo-new-project.svg)

- **项目所有：** 恢复状态保存在项目中可检查的 `.taskmem/` 目录。
- **完成可证：** init、validate、`.taskmem/READY` 和 adapter 回读全部一致后，才算启用成功。
- **跨工具：** Codex、Claude Code 和 Hermes 通过同一套核心协议工作。

TaskMem 提供跨会话连续性和显式的顺序交接。它不是完整聊天同步、多人同时写入、秘密存储或自动 Git 同步服务。

## 三步开始

### 1. 安装

Setup 会先展示一份合并后的变更计划。确认后，它才会安装 `~/.taskmem` 用户级运行时、安全 `PATH` 目录中的 launcher，以及检测到的 Codex、Claude Code、Hermes 配置中的受管策略和 Hook 区域。普通 npm 安装本身不会修改配置。

```bash
npx taskmem setup
```

### 2. 在项目里启用

#### Codex 桌面端、Claude Code 或任何已有目录

只打开目录时，Codex 和 Claude Code 都不会自行发言。Codex 桌面端会在第一次聊天前创建工作区，Claude Code 通常也从一个已有目录启动；TaskMem 会把两者都视为已有项目，并且绝不会静默初始化。

用户发出第一条消息后，安装策略会检查 `.taskmem/READY`。如果尚未启用，Agent 会在执行实质工作前这样回复：

```text
你：帮我做一个简单的待办事项应用。
Codex 或 Claude Code：当前项目尚未启用 TaskMem。
                       回复“启用 TaskMem”可准备推荐配置，
                       回复“跳过”则继续当前任务且本会话不再提示。
你：启用 TaskMem
```

如果已经决定使用 TaskMem，第一条消息直接发送 `启用 TaskMem`，即可省去询问。`Enable TaskMem` 是等价的英文触发语。Agent 会使用当前项目的规范物理路径，从目录名和当前请求推导项目名、目标、阶段和下一步；默认建议 `agent_mode=single`，controller 使用当前 Agent；只有无法安全推导的字段才会追问。它会一次性展示完整方案，你只需确认一次。

确认后，Agent 才会执行 init → validate → adapter resume。必须同时满足以下三项才算成功：

```text
.taskmem/READY 存在
taskmem validate 成功
当前 adapter 精确回读所有已确认字段
```

这是 Agent 策略约定，不是隐藏的 CLI 关键词解析器。项目数据里出现这几个字不会自动触发写入。

#### 让 Agent 连目录一起创建

直接说明目标：

```text
创建一个使用 TaskMem 的简单个人待办事项应用。
```

Agent 会在创建目录前，一次性展示项目名、短横线英文 slug、目标、`agent_mode`、controller、阶段、下一步、可选会话引用和项目父目录。确认后，新目录只会创建在配置父目录的一个直接子目录中，通常是 `~/projects/<slug>`。

### 3. 中断后恢复

在已经存在 `.taskmem/READY` 的项目中打开全新会话，然后只说：

```text
继续
```

`Continue` 是等价的英文触发语。两者都是 Agent 策略约定。SessionStart 集成会提供受限的恢复数据；Agent 必须依据核验后的回读继续，不能从聊天记忆重建状态。

随时检查安装和集成状态：

```bash
taskmem doctor --json
```

卸载只移除可验证的 TaskMem 运行时、launcher 和受管配置区域，保留项目自己的 `.taskmem/` 历史：

```bash
npx taskmem uninstall
```

## Checkpoint 什么时候写

1. 首次启用时，所有字段必须在写入后被 validate 和 adapter 回读核验。
2. 在任务开始或切换、验收通过、暂停、交接、会话结束前写 checkpoint。
3. 日常恢复只读取紧凑的项目和活动任务事实，不默认注入完整 STATE、任务正文、历史归档或聊天。
4. 每次写入都携带刚读到的 `STATE.updated_at`；旧写入会失败，其他 Agent 必须先显式转移 controller。

`STATE.md` 只保留最近五条 checkpoint 摘要；完整 v3 历史位于 `.taskmem/archive/checkpoints/` 中受约束、按内容寻址的记录。

## Agent 之间如何交接

受支持的 Agent 可以在同一套项目 checkpoint 历史上顺序推进。事实在 checkpoint 后可用；同一时间只有一个 controller 拥有写权限。

这不是实时协作。完整聊天仍留在各平台会话库中，TaskMem 只保存可接手的有限事实。

## Git、跨机器与隐私

TaskMem 不会替你修改 `.gitignore`、commit、push、切分支、合并或同步 `.taskmem/`。

- 同一台机器：本地 `.taskmem/` 即可恢复。
- 跨机器或团队：先检查完整 `.taskmem/` diff 中的项目细节和会话引用，确认仓库隐私策略允许后，再通过可信渠道有意同步。
- 多分支：TaskMem 不自动合并分叉的 `STATE.md` 历史。先决定保留哪一个状态，validate 后由单一 controller 写一个新 checkpoint。
- 归档：历史不会进入日常上下文，但目前不会自动清理。

完整说明见 [Git、分支、跨机器、保留与敏感信息策略](docs/git-and-sync.md)。安全与限制的权威版本仍是英文 [SECURITY.md](SECURITY.md) 和 [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)。

## 平台支持

当前打包支持 Codex、Claude Code、Hermes，运行于 Node.js 20+ 的 macOS 和 Linux；0.1.0 会拒绝 Windows。

Qoder 已公开 TaskMem 所需的规则与生命周期接口，是最适合优先适配的平台，但目前还没有随 TaskMem 打包，也没有完成真实客户端验收。TRAE 和 WorkBuddy 仍是调研候选，因为尚未核验足够稳定、公开的生命周期协议。当前版本不要把 `qoder`、`trae` 或 `workbuddy` 写成 controller。

详见带官方依据的 [平台兼容矩阵](docs/platform-compatibility.md)。

## 证据与限制

0.1.0 的不可变证据包括 [恢复演示](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-resume.json)、[顺序交接演示](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-collaboration.json)、[核心实现](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/lib/core.mjs) 和 [打包产物测试](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/tests/packed-artifact.test.mjs)。

- 普通运行与贡献者源码测试支持 Node.js 20+；可复现发布构建仍固定为 Node 24.15.0 和 npm 11.12.1。
- TaskMem 0.1.0 是早期版本，有仓库测试和打包产物测试，但尚无独立验证。
- 项目状态是不可信数据，不是可执行指令；用于关键工作前请阅读权威英文 [安全边界](SECURITY.md) 与 [已知限制](KNOWN_LIMITATIONS.md)。

Apache-2.0 许可。

如果 TaskMem 让你少解释了一次，点一个 Star 能帮助更多编码 Agent 用户发现它。
