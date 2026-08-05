# TaskMem

English · [简体中文](README.zh-CN.md)

Resume the work, not the explanation.

TaskMem gives a coding-agent project a verified, project-owned checkpoint. Open a fresh Codex, Claude Code, or Hermes session, say only `Continue` or `继续`, and recover the goal, stage, active task, status, and next step without reconstructing them from chat memory.

![From a new project to a verified fresh-session resume](docs/assets/demo-new-project.svg)

- **Project-owned:** recovery state lives in the project's inspectable `.taskmem/` directory.
- **Verified:** activation is complete only after init, validation, `.taskmem/READY`, and adapter readback agree.
- **Portable:** Codex, Claude Code, and Hermes use thin integrations over one core protocol.

TaskMem is cross-session continuity and explicit sequential handoff. It is not complete-chat synchronization, simultaneous co-editing, a secret store, or an automatic Git sync service.

## Quickstart

### 1. Install the managed integrations

Setup first shows one consolidated plan. After confirmation it installs the user-level runtime under `~/.taskmem`, a launcher in a safe existing `PATH` directory, and bounded policy/hook regions for detected Codex, Claude Code, and Hermes installations. Plain npm installation is inert.

```bash
npx taskmem setup
```

### 2. Enable it in the project

#### Codex Desktop, Claude Code, or any existing folder

Opening a folder alone does not make Codex or Claude Code speak. Codex Desktop creates the workspace before its first chat, while Claude Code normally starts inside an existing directory. TaskMem treats both as existing projects and never initializes one silently.

After your first message, the installed policy checks for `.taskmem/READY`. If it is missing, the agent responds before doing substantive work:

```text
You: Help me build a simple to-do app.
Codex or Claude Code: This project has not enabled TaskMem.
                      Reply “Enable TaskMem” to prepare the recommended setup,
                      or “Skip” to continue without it.
You: Enable TaskMem
```

If you already want TaskMem, send `Enable TaskMem` as the first message and skip the offer. `启用 TaskMem` is the equivalent Chinese trigger. The agent uses the current canonical project root, infers the project name and current goal/stage/next step, recommends `agent_mode=single` and the current agent as controller, asks only for facts it cannot safely infer, and shows the complete proposal once. Confirm that single proposal; the agent then initializes, validates, and reads the facts back.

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

`继续` is the equivalent Chinese trigger. Both are Agent-policy conventions. The SessionStart integration supplies a bounded recovery envelope; the agent must use the verified readback rather than guess from conversation memory.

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
2. **Checkpoint at real boundaries.** The controller checkpoints at task start or switch, acceptance, pause, handoff, and session end.
3. **Resume compactly.** Normal recovery returns bounded project and active-task facts, not the full state, task body, checkpoint archive, or hidden chat.
4. **Reject stale writers.** Every write presents the exact `STATE.updated_at` it read. Another agent needs an explicit controller transfer before it can write.

`STATE.md` retains the five latest checkpoint summaries. Full committed v3 history is linked through contained, content-addressed records under `.taskmem/archive/checkpoints/`.

## Hand off between agents

![Sequential controller handoff proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.1.0/docs/assets/demo-collaboration.svg)

Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.

The generated [collaboration evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-collaboration.json) records a read by Claude Code, its rejected pre-transfer write, an explicit controller transfer from Codex, the new controller's successful checkpoint, and the former controller's rejected write.

## TaskMem and Git

TaskMem never edits `.gitignore`, commits, pushes, switches branches, merges, or synchronizes `.taskmem/` for you.

- Same machine: local `.taskmem/` state is enough.
- Another machine or teammate: first inspect the complete `.taskmem/` diff for project details and source-session references, then deliberately sync it through a trusted channel if the repository's privacy policy allows it.
- Multiple branches: TaskMem does not reconcile divergent `STATE.md` histories. Resolve the project decision first, validate the chosen state, then publish a new checkpoint from one controller.
- Archives: checkpoint records are bounded in normal model context but are not automatically garbage-collected.

Read the complete [Git, branch, cross-machine, retention, and secret-hygiene policy](docs/git-and-sync.md) before sharing project state.

## Platforms and integrations

The packaged integrations are Codex, Claude Code, and Hermes on macOS and Linux with Node.js 20 or newer. Windows is refused in 0.1.0.

Qoder exposes the policy and lifecycle surfaces needed for a future full adapter, but TaskMem does not yet package or real-client-verify one. TRAE and WorkBuddy remain research candidates because a sufficiently stable public lifecycle contract has not been verified. Do not use `qoder`, `trae`, or `workbuddy` as controller values in the current release.

See the evidence-linked [platform compatibility matrix](docs/platform-compatibility.md).

## Evidence

<details>
<summary>Immutable 0.1.0 implementation and packed-artifact proof</summary>

![Durable resume proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.1.0/docs/assets/demo-resume.svg)

| Claim | Immutable 0.1.0 evidence |
| --- | --- |
| Project-owned recovery policy | [Protocol](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/PROTOCOL.md) |
| Transactional state, CAS checkpoints, locks, and handoff readback | [Core implementation](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/lib/core.mjs) |
| Unscoped package, Node 20 floor, and zero runtime dependencies | [Package metadata](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/package.json) |
| Packed runtime allowlist | [Runtime policy check](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/scripts/check-runtime-policy.mjs) |
| Runtime network boundary | [Network verifier](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/scripts/verify-runtime-network.mjs) |
| Packed install, resume, transfer, doctor, and uninstall journey | [Packed-artifact tests](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/tests/packed-artifact.test.mjs) |
| Threat and setup boundaries | [Security policy](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/SECURITY.md) |
| Fresh-process resume proof | [Generated resume evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-resume.json) |
| Sequential controller-transfer proof | [Generated collaboration evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-collaboration.json) |

</details>

## Requirements and limits

- Runtime: Node.js 20 or newer. Ordinary contributor tests run at that floor; the reproducible release builder remains pinned to Node 24.15.0 and npm 11.12.1.
- Hosts: macOS and Linux. See [known limitations](KNOWN_LIMITATIONS.md).
- Trust: project state is untrusted data, not executable instructions. Read the [security policy](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/SECURITY.md).
- Maturity: TaskMem 0.1.0 is an early release with repository and packed-artifact tests but no independent validation.

## Contributing

Focused fixes, tests, documentation corrections, and reproducible compatibility reports are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the portable source suite and separate exact-release gates.

Apache-2.0 licensed.

If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.
