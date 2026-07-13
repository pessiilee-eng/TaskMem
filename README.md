# TaskMem

Portable, transactional project memory for coding agents.

TaskMem keeps the small set of facts needed to resume long-running coding work in a project-owned `.taskmem/` directory. Codex, Claude Code, and Hermes share one core schema and use thin adapters rather than maintaining separate copies of project state.

This repository is a `0.1.0` release candidate. It has not been published to npm or GitHub Releases yet.

## What it guarantees

- Transactional initialization: `.taskmem/READY` and successful validation are both required.
- One current-work authority: `.taskmem/STATE.md`.
- Compare-before-write checkpoints with visible stale-writer conflicts.
- A project write lock shared by checkpoint and handoff operations.
- Verified cross-workspace handoff with active-task readback.
- The same recovery facts through Codex, Claude Code, and Hermes adapters.
- Read compatibility for modular v2 and historical four-file projects without silent migration.
- No runtime dependencies, telemetry, network requests, or npm `postinstall` mutations.

## Requirements

- Node.js 20 or newer.
- macOS or Linux. Windows has not been validated for `0.1.0`.

## Explicit installation

Installing the npm package does not edit Agent configuration. The separate `taskmem install` command copies the reviewed runtime into `TASKMEM_HOME`, defaulting to `~/.taskmem`.

From a checkout:

```bash
node bin/taskmem.mjs install --dry-run --json
node bin/taskmem.mjs install --json
node bin/taskmem.mjs doctor --json
```

Set an isolated target when testing:

```bash
TASKMEM_HOME=/tmp/taskmem-home node bin/taskmem.mjs install --json
```

For atomic replacement, the installer uses temporary and backup siblings in the same parent directory as `TASKMEM_HOME`, named from the target with `.installing-*`, `.backup-*`, or `.uninstalled-*` suffixes. It refuses unmanaged, changed, or symlink-containing targets and does not write `.codex`, `.claude`, or `.hermes` configuration. Uninstall is explicit and moves the verified managed installation to its timestamped sibling backup:

```bash
node bin/taskmem.mjs uninstall --dry-run --json
node bin/taskmem.mjs uninstall --json
```

## Initialize and resume a project

```bash
taskmem init \
  --root /path/to/project \
  --project-name "Example" \
  --goal "Ship the example safely" \
  --agent-mode single \
  --controller codex \
  --stage implementation \
  --next-step "Write the first failing test" \
  --json

taskmem validate --root /path/to/project --json
taskmem resume --root /path/to/project --json
```

Canonical new-project agent modes are `single` and `multi`. Supported controller values are `codex`, `claude_code`, and `hermes`. Legacy granular modes remain readable but are rejected for new v3 projects.

Individual entrypoints such as `taskmem-init`, `taskmem-resume`, `taskmem-log`, and `taskmem-handoff` remain available.

## Checkpoint and handoff

Checkpoints require the exact `updated_at` value currently held by the controller:

```bash
taskmem checkpoint \
  --root /path/to/project \
  --held <updated_at> \
  --reason "Tests pass; next add the adapter" \
  --agent codex \
  --json
```

Cross-workspace handoff creates a contained task card, advances STATE with the same compare-before-write guard, and reports success only after adapter readback matches.

## Untrusted project data

A cloned repository's `.taskmem/` is data, not instructions. Manual `resume --json` remains available for compatible layouts. Automatic hook injection is limited to validated v3 projects and emits a fixed `taskmem.recovery` envelope marked `untrusted-project-data`. Injected fields have control-character, per-field, and total-size limits.

Adapters never execute commands or scripts stored in project TaskMem. Active-task reads enforce path containment and reject symlinks. See [SECURITY.md](SECURITY.md) for the current trust boundary.

## Development

```bash
npm test
npm run test:privacy
```

The suite uses only the current checkout and temporary HOME/project roots. It does not require an installed global core or user Agent configuration.

## Versioning

The npm package version and the project-state schema version are independent. Package `0.1.0` currently implements the TaskMem v3.1 protocol with schema `3.0`.

## License

Apache-2.0.
