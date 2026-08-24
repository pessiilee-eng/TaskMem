# Platform compatibility and adapter roadmap

“Supported” means TaskMem ships the provider integration, tests its managed configuration and lifecycle contract, exercises it through the source and packed-artifact suites, and documents any provider-owned consent boundary. A product that could theoretically run TaskMem commands is not automatically a supported adapter.

| Platform | Current status | Evidence and next gate |
| --- | --- | --- |
| Codex | Packaged and source-verified | User-level `AGENTS.md` policy plus SessionStart and Stop hooks are installed and structurally verified. Provider hook trust remains provider-owned. |
| Claude Code | Packaged and source-verified | User-level policy plus SessionStart, UserPromptSubmit, PreToolUse, PostToolBatch, and Stop hooks are installed and covered by portable tests. The prompt/tool hooks enforce hash- and range-bound required reads before substantive tools. |
| Hermes | Packaged and source-verified | User-level policy plus `pre_llm_call` recovery are covered; native hook approval remains provider-owned. |
| Qoder | Packaged and contract-verified; real-client verification pending | The 0.3.0 package manages user-level `SessionStart` and `Stop` hooks and includes setup, drift, rollback, doctor, and uninstall tests. |
| QoderWork | Packaged and contract-verified; real-client verification pending | The 0.3.0 package installs a user-level TaskMem Skill and documented exit-2 `Stop` guard. It deliberately does not claim Qoder IDE-style SessionStart context output. |
| TRAE | Research candidate; not currently supported | Official changelog entries document Hooks, nested rules including `AGENTS.md`, and project/global skills. A stable public hook payload, response, configuration, consent, and uninstall contract has not yet been verified. |
| WorkBuddy | Packaged manual Skill/adapter path; no automatic setup claim | The 0.3.0 package ships a fixed `workbuddy` adapter identity plus a source template for a user-created custom Skill. Official desktop docs do not expose a stable TaskMem-style SessionStart/Stop setup contract, so TaskMem does not mutate WorkBuddy settings. WorkBuddy is distinct from CodeBuddy CLI. |

The 0.3.0 controller enum is `codex | claude_code | hermes | qoder | qoder_work | workbuddy`.

## Official integration surfaces reviewed

### Qoder

- [Rules and project `AGENTS.md`](https://docs.qoder.com/user-guide/rules)
- [Qoder CLI rules and user-level `~/.qoder/AGENTS.md`](https://docs.qoder.com/zh/cli/using-cli)
- [Hooks, including SessionStart and Stop](https://docs.qoder.com/extensions/hooks)
- [User and project Skills](https://docs.qoder.com/extensions/skills)

The 0.3.0 package maps this official contract to TaskMem's managed `SessionStart` and `Stop` architecture. Repository and packed-artifact tests cover setup, drift, uninstall, controller, and adapter behavior; they do not mean a real Qoder client has been exercised.

### QoderWork

- [Hooks, including SessionStart and Stop](https://docs.qoder.com/qoderwork/hooks)
- [User-level Skills](https://docs.qoder.com/qoderwork/skills)

QoderWork documents `~/.qoderwork/settings.json`, `~/.qoderwork/skills/`, and exit code 2 as the blocking hook result. Its hook documentation does not promise the Qoder IDE `hookSpecificOutput.additionalContext` response, so TaskMem uses a Skill for recovery policy and installs only the documented Stop guard.

### TRAE

- [TRAE changelog](https://www.trae.ai/changelog) documents Hooks, nested rules, `AGENTS.md`, and Skills milestones.

Those capabilities are promising, but a changelog is not enough to freeze TaskMem's security-sensitive managed-file and hook contract.

### WorkBuddy

- [WorkBuddy overview](https://www.workbuddy.ai/docs/workbuddy/)
- [Skills marketplace and custom Skills](https://www.workbuddy.ai/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)
- [Creating a custom Skill](https://www.workbuddy.ai/docs/workbuddy/From-Beginner-to-Expert-Guide/Practice-Cases/Create-Skills)
- [WorkBuddy and CodeBuddy configuration separation](https://www.workbuddy.ai/docs/cli/release-notes/v2.48.0)
- [Acceptable use policy](https://www.workbuddy.ai/document/acceptable-use-policy)

TaskMem therefore provides a user-mediated Skill source and fixed adapter identity. It does not treat CodeBuddy CLI settings as WorkBuddy desktop settings, and it will not silently create an interoperability mechanism that WorkBuddy has not documented or authorized.

## Admission checklist for a new adapter

1. Official, versioned policy and lifecycle documentation.
2. User-level policy injection with bounded, reversible ownership.
3. Session-start recovery before the first model turn.
4. A stop or equivalent checkpoint guard.
5. Exact provider identity for controller writes and transfers.
6. Preview, confirmation, doctor, drift detection, and uninstall coverage.
7. Portable source tests, packed-artifact tests, and one real-client verification report.
