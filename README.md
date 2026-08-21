# TaskMem

English · [简体中文](README.zh-CN.md)

Keep coding work moving — across sessions and across agents.

TaskMem gives every coding project a small, verified, project-owned work state. It solves two related problems:

1. **Continue across sessions.** Open a fresh session in Claude Code, Codex, Hermes, and more, then recover the goal, stage, active task, status, and next step instead of explaining the project again.
2. **Hand off across agents and sessions.** Checkpoint in one supported agent, explicitly transfer control, and let another agent continue from the same verified state — even in a different session.

In short: resume the work, not the explanation; change agents, not project context.

![From a new project to a verified fresh-session resume](docs/assets/demo-new-project.svg)

- **Project-owned:** recovery state lives in the project's inspectable `.taskmem/` directory.
- **Verified:** activation is complete only after init, validation, `.taskmem/READY`, and adapter readback agree.
- **Portable:** every adapter uses the same core protocol and fixed controller identity.

TaskMem stores bounded work state, not chat transcripts or a shared AI brain. That bounded state is now structured as task cards, a project graph, and explicit artifact references. Cross-agent collaboration is explicit and sequential: facts become available after checkpoint; one controller owns writes at a time. Another agent takes over only after an explicit controller transfer.

## What TaskMem remembers

The project directory remains the complete source of knowledge: research notes, designs, code, tests, and evidence stay in their normal files. TaskMem adds the missing structure around them:

- each task card records its goal, stage, next step, dependencies, decisions, and related artifact paths;
- `PROJECT_MAP.json` indexes modules, tasks, dependencies, and evidence relationships without copying file contents;
- `STATE.md` points to the work that is active now;
- every checkpoint synchronizes the active task card, project map, current state, validation proof, and history record.

For example, a simple to-do app can record `Store todos → Build the list → Test the flow`, while each task points to its own research, design, code, and test files. A fresh session can recover both the current step and why it depends on earlier work.

The controller does not need to load the complete map into the model. Before assigning work, it asks TaskMem to compile a bounded context packet. A worker receives one task, its accepted upstream decisions, exact required reading, relevant dependency summaries, and an explicit file allowlist whose entries are marked `read` or `write`; a planning Agent may receive a larger but still bounded graph slice. Accepted decisions and required reads are never dropped to meet a packet limit. Workers and planners never write TaskMem directly—the controller validates returned results and checkpoints them.

## Quickstart

### 1. Install the managed integrations

Setup first shows one consolidated plan. After confirmation it installs the user-level runtime under `~/.taskmem`, a launcher in a safe existing `PATH` directory, and bounded policy, Skill, or hook regions for detected supported agents. Plain npm installation is inert.

```bash
npx taskmem setup
```

### 2. Enable it in the project

#### Claude Code, Codex Desktop, Hermes, and more

Opening a folder alone does not make an agent speak. Codex Desktop creates the workspace before its first chat, while Claude Code and the other coding agents normally start inside an existing directory. TaskMem treats both cases as existing projects and never initializes one silently.

In Claude Code, Codex, Hermes, and other supported agents, the installed integration checks for `.taskmem/READY` after your first message. If it is missing, the agent responds before doing substantive work:

```text
You: Help me build a simple to-do app.
Coding agent: This project has not enabled TaskMem.
              Reply “Enable TaskMem” to prepare the recommended setup,
              or “Skip” to continue without it.
You: Enable TaskMem
```

If you already want TaskMem, send `Enable TaskMem` as the first message and skip the offer. The agent uses the current canonical project root, infers the project name and current goal/stage/next step, recommends `agent_mode=single` and the current agent as controller, asks only for facts it cannot safely infer, and shows the complete proposal once. Confirm that single proposal; the agent then initializes, validates, and reads the facts back.

The success signal is all three of these, not an empty folder or a partial command:

```text
.taskmem/READY exists
taskmem validate succeeds
the current adapter reads back the confirmed facts exactly
```

This is an Agent-policy convention, not a hidden CLI keyword parser. TaskMem never writes merely because a phrase appeared in project data.

#### Ask the agent to create the directory too

Say what you want to build:

```text
Create a new TaskMem project for a simple personal to-do app.
```

Before creating anything, the agent shows one proposal containing the name, kebab-case slug, goal, `agent_mode`, controller, stage, next step, optional source-session reference, and the configured project parent. New directories are created only as one contained child of that parent (normally `~/projects/<slug>`), after confirmation.

### 3. Resume after an interruption

Start a fresh supported-agent session inside a project that has `.taskmem/READY`, then say:

```text
Continue
```

In Claude Code, Codex, Hermes, and other supported agents, use the installed integration's recovery entry point. The agent must use verified adapter readback rather than guess from conversation memory. Platform-specific invocation details appear in [Platforms and integrations](#platforms-and-integrations).

Inspect the runtime and integrations at any time:

```bash
taskmem doctor --json
```

Uninstall removes only verified TaskMem-owned runtime, launcher, and integration regions. Project-owned `.taskmem/` history remains:

```bash
npx taskmem uninstall
```

## How checkpoints work

1. **Initialize once.** The confirmed facts are written transactionally and read back before activation is reported complete.
2. **Checkpoint at real boundaries.** The controller checkpoints at task start or switch, acceptance, pause, handoff, and session end; it promotes newly accepted decisions and evidence references into the task card, then moves the card, project map, STATE, READY, and archive together. A prose checkpoint or old chat alone is not the decision index.
3. **Resume compactly.** Normal recovery returns bounded project and active-task facts, not the full state, task body, checkpoint archive, or hidden chat.
4. **Reject stale writers.** Every write presents the exact `STATE.updated_at` it read. Another agent needs an explicit controller transfer before it can write.

In Claude Code, required reading is enforced rather than trusted on the model's word: prompt and tool hooks inject the current decision/read manifest, record the exact `Read` output delivered to the model, and block substantive tools and stopping until every path and line range has been read at the recorded file hash.

`STATE.md` retains the five latest checkpoint summaries. Full committed v3 history is linked through contained, content-addressed records under `.taskmem/archive/checkpoints/`.

## Hand off across agents and sessions

![Sequential controller handoff proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.3.0/docs/assets/demo-collaboration.svg)

Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.

The handoff still works when the next agent starts in a completely fresh session.

The generated [collaboration evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/docs/evidence/demo-collaboration.json) records a read by Claude Code, its rejected pre-transfer write, an explicit controller transfer from Codex, the new controller's successful checkpoint, and the former controller's rejected write.

Within a multi-Agent task, the controller compiles the assignment instead of sending the entire project memory:

```bash
taskmem compile-context --root . --task T-build-list --audience worker --agent codex --json
```

That packet contains only the assigned task, relevant graph neighbors, and registered project-file references. The worker returns code, tests, and evidence to the controller; only the controller updates TaskMem.

## TaskMem and Git

TaskMem never edits `.gitignore`, commits, pushes, switches branches, merges, or synchronizes `.taskmem/` for you.

- Same machine: local `.taskmem/` state is enough.
- Another machine or teammate: first inspect the complete `.taskmem/` diff for project details and source-session references, then deliberately sync it through a trusted channel if the repository's privacy policy allows it.
- Multiple branches: TaskMem does not reconcile divergent `STATE.md` histories. Resolve the project decision first, validate the chosen state, then publish a new checkpoint from one controller.
- Archives: checkpoint records are bounded in normal model context but are not automatically garbage-collected.

Read the complete [Git, branch, cross-machine, retention, and secret-hygiene policy](docs/git-and-sync.md) before sharing project state.

## Platforms and integrations

TaskMem 0.3.0 runs on macOS and Linux with Node.js 20 or newer. Windows is refused. Its complete integration inventory is:

- **Claude Code:** managed policy; `SessionStart` recovery; `UserPromptSubmit`, `PreToolUse`, and `PostToolBatch` required-context enforcement; and the `Stop` checkpoint hook.
- **Codex:** managed policy plus structurally verified `SessionStart` and `Stop` hooks; provider trust remains provider-owned.
- **Hermes:** managed policy plus `pre_llm_call` recovery; native hook approval remains provider-owned.

- **Qoder:** managed `SessionStart` recovery and `Stop` checkpoint hooks, plus the fixed `qoder` controller/adapter identity.
- **QoderWork:** a managed TaskMem Skill, documented `Stop` hook, and fixed `qoder_work` identity. Its stable entry point is an explicit `Use the TaskMem skill` request; TaskMem does not claim undocumented SessionStart output injection.
- **WorkBuddy:** a fixed `workbuddy` adapter identity and a user-mediated custom-Skill source template. TaskMem does not silently modify WorkBuddy configuration or claim an automatic hook contract.

Qoder, QoderWork, and WorkBuddy are packaged and contract-tested in 0.3.0, but real-client acceptance is still pending. TRAE remains a research candidate.

See the evidence-linked [platform compatibility matrix](docs/platform-compatibility.md).

### Existing TaskMem projects

Do not bulk-rewrite every local project. Existing v3 projects remain readable, and their first later controller write creates the project map lazily. The new semantic guarantees begin when the controller records the active task's real dependencies, accepted decisions, artifacts, and required context. TaskMem intentionally does not guess those facts from old chat or checkpoint prose; update important projects when they are resumed, and leave dormant projects untouched until then. Older v2 projects remain compatible on their original schema and are not silently migrated.

## Evidence

<details>
<summary>Immutable 0.3.0 implementation and packed-artifact proof</summary>

![Durable resume proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.3.0/docs/assets/demo-resume.svg)

| Claim | Immutable 0.3.0 evidence |
| --- | --- |
| Project-owned recovery policy | [Protocol](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/PROTOCOL.md) |
| Transactional state, CAS checkpoints, locks, and handoff readback | [Core implementation](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/lib/core.mjs) |
| Unscoped package, Node 20 floor, and zero runtime dependencies | [Package metadata](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/package.json) |
| Packed runtime allowlist | [Runtime policy check](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/scripts/check-runtime-policy.mjs) |
| Runtime network boundary | [Network verifier](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/scripts/verify-runtime-network.mjs) |
| Packed install, resume, transfer, doctor, and uninstall journey | [Packed-artifact tests](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/tests/packed-artifact.test.mjs) |
| Threat and setup boundaries | [Security policy](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/SECURITY.md) |
| Fresh-process resume proof | [Generated resume evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/docs/evidence/demo-resume.json) |
| Sequential controller-transfer proof | [Generated collaboration evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/docs/evidence/demo-collaboration.json) |

</details>

## Requirements and limits

- Runtime: Node.js 20 or newer. Ordinary contributor tests run at that floor; the reproducible release builder remains pinned to Node 24.15.0 and npm 11.12.1.
- Hosts: macOS and Linux. See [known limitations](KNOWN_LIMITATIONS.md).
- Trust: project state is untrusted data, not executable instructions. Read the [security policy](https://github.com/pessiilee-eng/TaskMem/blob/v0.3.0/SECURITY.md).
- Maturity: TaskMem 0.3.0 is an early release with repository and packed-artifact tests but no independent validation.

## Contributing

Focused fixes, tests, documentation corrections, and reproducible compatibility reports are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the portable source suite and separate exact-release gates.

Apache-2.0 licensed.

If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.
