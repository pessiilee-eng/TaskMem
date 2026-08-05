# Platform compatibility and adapter roadmap

“Supported” means TaskMem ships the provider integration, tests its managed configuration and lifecycle contract, exercises it through the source and packed-artifact suites, and documents any provider-owned consent boundary. A product that could theoretically run TaskMem commands is not automatically a supported adapter.

| Platform | Current status | Evidence and next gate |
| --- | --- | --- |
| Codex | Packaged and source-verified | User-level `AGENTS.md` policy plus SessionStart and Stop hooks are installed and structurally verified. Provider hook trust remains provider-owned. |
| Claude Code | Packaged and source-verified | User-level policy and SessionStart/Stop hooks are installed, verified, and covered by portable hook tests. |
| Hermes | Packaged and source-verified | User-level policy plus `pre_llm_call` recovery are covered; native hook approval remains provider-owned. |
| Qoder | Feasible next adapter; not currently supported | Official docs expose user/project `AGENTS.md`, shared CLI/IDE settings, and `SessionStart` and `Stop` hooks. A TaskMem driver still needs implementation, fixture tests, a packed journey, uninstall proof, and real Qoder-client verification. |
| TRAE | Research candidate; not currently supported | Official changelog entries document Hooks, nested rules including `AGENTS.md`, and project/global skills. A stable public hook payload, response, configuration, consent, and uninstall contract has not yet been verified. |
| WorkBuddy | Exploratory; not currently supported | Official docs describe Skills, task workspaces, connectors, and a Hook extension, but not a verified coding-project SessionStart/Stop contract suitable for TaskMem's activation and checkpoint guarantees. WorkBuddy is distinct from CodeBuddy. |

The current controller enum is exactly `codex | claude_code | hermes`. Do not label a project with a future platform name or reuse another controller identity as a shortcut.

## Official integration surfaces reviewed

### Qoder

- [Rules and project `AGENTS.md`](https://docs.qoder.com/user-guide/rules)
- [Qoder CLI rules and user-level `~/.qoder/AGENTS.md`](https://docs.qoder.com/zh/cli/using-cli)
- [Hooks, including SessionStart and Stop](https://docs.qoder.com/extensions/hooks)
- [User and project Skills](https://docs.qoder.com/extensions/skills)

Qoder is the best next implementation candidate because its public model maps to TaskMem's current policy + SessionStart + Stop architecture. Until the adapter is shipped and real-client tested, the honest status is “feasible,” not “supported.”

### TRAE

- [TRAE changelog](https://www.trae.ai/changelog) documents Hooks, nested rules, `AGENTS.md`, and Skills milestones.

Those capabilities are promising, but a changelog is not enough to freeze TaskMem's security-sensitive managed-file and hook contract.

### WorkBuddy

- [Skills](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)
- [Task Bar and independent workspaces](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Task-Bar)
- [Connectors](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)
- [Changelog](https://www.workbuddy.cn/docs/workbuddy/Changelog)

A future WorkBuddy integration may be a TaskMem Skill rather than a coding-agent controller adapter. That product decision should wait for an official lifecycle contract and a real project-folder journey.

## Admission checklist for a new adapter

1. Official, versioned policy and lifecycle documentation.
2. User-level policy injection with bounded, reversible ownership.
3. Session-start recovery before the first model turn.
4. A stop or equivalent checkpoint guard.
5. Exact provider identity for controller writes and transfers.
6. Preview, confirmation, doctor, drift detection, and uninstall coverage.
7. Portable source tests, packed-artifact tests, and one real-client verification report.
