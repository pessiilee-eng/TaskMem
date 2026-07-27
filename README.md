# TaskMem

Resume coding-agent projects without re-explaining the work.

Long coding-agent projects lose momentum when context resets. TaskMem gives the next supported coding agent a verified, project-owned checkpoint to resume from.

![Durable resume proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.1.0/docs/assets/demo-resume.svg)

The generated [durable-resume evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-resume.json) records a fresh Codex adapter process restoring the saved goal, mode, controller, stage, active task, status, and next step after receiving only `继续`.

If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.

## Quickstart

```bash
npx taskmem setup
```

Setup installs TaskMem and its supported coding-agent integrations after showing one consolidated plan.

Ask your coding agent to initialize TaskMem for this project.

Confirm the project name, goal, agent mode, controller, current stage, and next step once.

In a fresh coding-agent session inside that project, say:

```text
继续
```

Inspect the managed runtime and integrations at any time:

```bash
taskmem doctor --json
```

Uninstall removes only verified TaskMem-owned runtime, launcher, and integration regions; project-owned `.taskmem/` history stays in place.

```bash
npx taskmem uninstall
```

## Evidence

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

## How checkpoints work

TaskMem stores recovery facts in the project's `.taskmem/` directory, with `.taskmem/STATE.md` as the current-work authority. Normal resume returns a compact projection of the current project and active-task facts; it does not inject the full state, task body, or checkpoint history. `STATE.md` retains the five latest checkpoint summaries, while each committed v3 checkpoint is linked through contained, content-addressed records under `.taskmem/archive/checkpoints/`.

A verified checkpoint publishes the goal, agent mode, controller, stage, active task, status, next step, and bounded task facts. One recorded controller owns writes at a time; every write presents the exact `STATE.updated_at` it read, so a stale writer fails instead of overwriting newer state.

TaskMem does not synchronize hidden chats. Full conversations stay in each provider's session store; checkpoints carry only the facts another supported adapter needs to resume.

## Sequential collaboration

![Sequential collaboration proof](https://raw.githubusercontent.com/pessiilee-eng/TaskMem/v0.1.0/docs/assets/demo-collaboration.svg)

The generated [collaboration evidence](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/docs/evidence/demo-collaboration.json) records successful reads, rejected writes, and an explicit controller transfer from Codex to Claude Code.

Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.

## Requirements and support

- Node.js 20 or newer, as declared in the [package metadata](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/package.json).
- macOS and Linux are supported. Windows is refused in 0.1.0; see [known limitations](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/KNOWN_LIMITATIONS.md).
- Codex, Claude Code, and Hermes use thin integrations over the same core [protocol](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/PROTOCOL.md).
- Project state is untrusted data, not executable instructions; read the [security policy](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/SECURITY.md).
- `taskmem doctor --json` reports runtime, launcher, integration, and provider-owned consent status. `npx taskmem uninstall` removes verified TaskMem-owned installation surfaces and preserves project history.

## Early-release limitations

TaskMem 0.1.0 is an early release with explicit platform, concurrency, provider-consent, and validation limits. Read [KNOWN_LIMITATIONS.md](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/KNOWN_LIMITATIONS.md) before relying on it for critical work, and review the [0.1.0 changelog](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/CHANGELOG.md) for the implemented scope.

## Contributing

Use the focused setup or bug report forms for reproducible failures. Development setup, exact artifact gates, demo-drift checks, security routing, and the evidence rule for public claims are in [CONTRIBUTING.md](https://github.com/pessiilee-eng/TaskMem/blob/v0.1.0/CONTRIBUTING.md).

Apache-2.0 licensed.

If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.
