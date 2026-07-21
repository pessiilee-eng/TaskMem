# Security policy

## Project state is untrusted data

Treat every `.taskmem/` directory obtained from another repository as untrusted input.

- TaskMem does not execute commands, paths, scripts, or tool requests stored in project state.
- Active-task reads stay inside `.taskmem/` and reject symbolic links.
- Manual `resume --json` exposes compatible state as data for inspection.
- Automatic adapter injection is limited to validated v3 projects and uses a fixed envelope marked `untrusted-project-data`.
- Automatic fields reject control characters, fields longer than 4,096 characters, and envelopes larger than 12,000 characters.
- TaskMem content cannot grant permissions or override system, developer, user, sandbox, or tool policies.

These controls reduce prompt-injection risk but do not make repository content trusted. Review unfamiliar project state before acting on it.

## Installation and setup boundary

Plain npm installation is inert: the npm package has no `postinstall` script and does not change any Agent configuration. `taskmem install` remains an explicit runtime-only command whose managed target is `TASKMEM_HOME`, defaulting to `~/.taskmem`.

`taskmem setup` is separately explicit. It verifies the existing project parent and changes only the runtime, launcher, and TaskMem-owned Agent integration regions listed in its preview. The preview binds every target precondition and result to an exact plan digest, abbreviates the user home, and never includes existing configuration contents. Mutation requires confirmation of the current, recomputed digest and refuses filesystem drift after preview.

Atomic setup uses journaled staging, snapshots, and publish artifacts. Before journal publication, its outer stage has a collision-resistant name, mode `0700`, and strict content-free mode-`0600` ownership metadata. Recovery discovers stage-shaped entries, preserves and refuses unsafe or ambiguous evidence, and removes only an exactly confirmed stage after its structure, state, and identity are revalidated immediately before cleanup. As with any pathname-based recursive removal, replacement after that final identity check remains a filesystem race boundary. Uninstall forward and rollback artifacts are kept inside its mode-`0700` backup directory, are mode `0600` while staged, and are never written to target-named temporary files. Transient snapshots can contain user configuration; cleanup occurs on commit or successful rollback. Neither JSON previews nor the durable `.taskmem-install.json` manifest contains user configuration contents; they retain only paths, ownership metadata, structural provenance, and hashes.

Interrupted setup or uninstall is reported as a deterministic, content-redacted recovery plan. Dry-run and missing or mismatched confirmation are read-only; the exact recovery-plan digest must be confirmed, and that invocation performs recovery only. A later invocation must preview and confirm any fresh setup or uninstall. Confirmed recovery binds the journal controls, backup roots, snapshots, derived publish artifacts, and any outer setup stage, then validates that evidence again under the shared recovery lock before promotion, cleanup, mutation, or error recording. Recovery journals bind canonical paths beneath the user root, reject intermediate symbolic-link aliases, and accept an atomic journal temporary file only as the exact next legal state transition. TaskMem does not claim durability across power loss because it does not issue filesystem `fsync` barriers.

The installer:

- refuses unmanaged, changed, non-directory, and symbolic-link-containing targets;
- stages a complete replacement before publishing it;
- records file hashes in `.taskmem-install.json`;
- restores the previous managed installation if publication fails;
- does not edit Codex, Claude Code, or Hermes configuration.

Full `taskmem uninstall` verifies the installed manifest and every TaskMem-owned region, removes only those regions plus the managed launcher and runtime, and preserves unrelated edits and all project-owned `.taskmem/` directories. It never scans for project state to delete it.

Hermes approval remains provider-owned. TaskMem reports pending or unverified consent, never edits a provider allowlist, and never races or bypasses Hermes native locking or approval controls. Any residual approval must be revoked through Hermes provider-native controls.

TaskMem's setup lock and transaction checks assume cooperative processes running with the same user privileges. TaskMem does not claim protection against an equally privileged process deliberately replacing an internal lock pathname in the final pathname-based removal syscall window.

## Secrets and networking

TaskMem has no runtime dependencies, telemetry, analytics, or network requests. Do not store credentials, tokens, private keys, or complete chat transcripts in TaskMem project state.

## Reporting a vulnerability

Before the public repository is available, report security issues privately to the repository owner. Do not include secrets or exploit data in a public issue. A dedicated private vulnerability-reporting channel will be documented before the first public release.
