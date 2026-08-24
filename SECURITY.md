# Security policy

## Threat boundaries

TaskMem coordinates project recovery facts; it is not a sandbox, identity provider, secret store, or defense against a malicious process running with the same user privileges. Its controller and compare-before-write rules are cooperative enforcement among supported coding agents. Filesystem ownership, provider permissions, and the host operating system remain separate trust boundaries.

## Untrusted project data

Treat every `.taskmem/` directory obtained from another repository as untrusted input.

- TaskMem does not execute commands, paths, scripts, or tool requests stored in project state.
- Active-task reads stay inside `.taskmem/` and reject symbolic links.
- Manual `resume --json` exposes a compact projection of compatible state as data for inspection.
- Automatic adapter injection is limited to validated v3 projects and uses a fixed envelope marked `untrusted-project-data`; nested active-task facts receive the same type, control-character, per-field, and total-envelope validation as top-level facts.
- Compiled task packets carry only canonical graph metadata, accepted decision summaries, bounded required-read manifests, and explicit artifact permissions. Required files must be contained, non-symlinked UTF-8 project files; each injected read range is bound to its current SHA-256.
- Normal recovery does not inject raw task bodies, full STATE content, checkpoint history, or legacy layouts.
- Automatic recovery facts reject control characters and fields longer than 4,096 characters; the compact recovery envelope is capped at 12,000 characters. An optional controller context packet is independently capped at 32 KiB, and the combined SessionStart payload is capped at 64 KiB or the optional packet is omitted.
- Committed v3 checkpoint records are content-addressed regular single-link files inside the real `.taskmem/archive/checkpoints/` directory. Referenced symlinks, hard links, path escapes, special files, oversized records, non-canonical bytes, and same-name content collisions fail closed.
- `STATE.md` links the committed archive chain. Unreferenced crash leftovers are ignored during normal recovery and are not silently deleted.
- TaskMem content cannot grant permissions or override system, developer, user, sandbox, or tool policies.

These controls reduce prompt-injection risk but do not make repository content trusted. Review unfamiliar project state before acting on it.

## Required-context receipts

Claude Code setup installs managed `UserPromptSubmit`, `PreToolUse`, and `PostToolBatch` hooks and extends its managed `Stop` guard. For a Claude-controlled v3 task, TaskMem stores a private machine-local receipt that binds the main session, project, active task, checkpoint timestamp, required file hashes, and actual `Read` line coverage. Only line-numbered output delivered to the main model and matching the current file contents counts; requested offset or limit values are never evidence by themselves, and a background subagent read does not count. Project discovery, reading, and user clarification remain available, while substantive tools and session stop are denied until all declared ranges are covered. A changed task, checkpoint, file hash, malformed packet, or unsafe path invalidates the receipt and fails closed when the hook completes. Claude itself treats a command hook killed by its configured timeout as a non-blocking error, so TaskMem uses a 60-second timeout but cannot turn provider-level forced termination into a deny decision.

Receipts live in a private volatile `.runtime/` area under the managed runtime, outside its immutable installation inventory; they are not in the project or Git and are not transported to another machine. They do not make project text trusted and do not defend against a malicious process with the same user privileges. Providers without an equivalent managed prompt/tool-hook contract receive the policy and packet but do not have this hard tool gate.

## Installation and setup boundary

Plain npm installation is inert: the npm package has no `postinstall` script and does not change any Agent configuration. `taskmem install` remains an explicit runtime-only command whose managed target is `TASKMEM_HOME`, defaulting to `~/.taskmem`.

`taskmem setup` is separately explicit. It verifies the existing project parent and changes only the runtime, launcher, and TaskMem-owned Agent integration regions listed in its preview. The preview binds every target precondition and result to an exact plan digest, abbreviates the user home, and never includes existing configuration contents. Mutation requires confirmation of the current, recomputed digest and refuses filesystem drift after preview.

Atomic setup uses journaled staging, snapshots, and publish artifacts. Before journal publication, its outer stage has a collision-resistant name, mode `0700`, and strict content-free mode-`0600` ownership metadata. Recovery discovers stage-shaped entries, preserves and refuses unsafe or ambiguous evidence, and removes only an exactly confirmed stage after its structure, state, and identity are revalidated immediately before cleanup. As with any pathname-based recursive removal, replacement after that final identity check remains a filesystem race boundary. Uninstall forward and rollback artifacts are kept inside its mode-`0700` backup directory, are mode `0600` while staged, and are never written to target-named temporary files. Transient snapshots can contain user configuration; cleanup occurs on commit or successful rollback. Neither JSON previews nor the durable `.taskmem-install.json` manifest contains user configuration contents; they retain only paths, ownership metadata, structural provenance, and hashes.

Setup snapshots are local rollback material, not telemetry. They can temporarily contain the pre-change contents of managed user configuration, stay under the mode-`0700` backup root, and are removed after commit or successful rollback.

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

Project write locks bind the owner PID to a random per-process token. Recovery never treats age alone as proof that a live writer is abandoned; confirmed same-PID reuse can be recovered, while an apparently live PID belonging to another process remains fail-closed. Recovery-lock and Claude receipt-lock publication uses same-filesystem hard links and fails closed on filesystems that do not support them.

## Secrets and networking

TaskMem has no runtime dependencies, no built-in telemetry, and no built-in networking or analytics. Its runtime does not make network requests. Package installation and repository access are external tool boundaries. Do not store credentials, tokens, private keys, or complete chat transcripts in TaskMem project state.

## Unsupported claims

TaskMem does not claim cryptographic coding-agent identity, simultaneous writer safety, continuous conversation synchronization, power-loss durability, or protection from a hostile equally privileged local process. It treats provider-owned consent and authorization as external controls and reports states it cannot verify rather than repairing them.

## Reporting a vulnerability

Use [GitHub private security advisories](https://github.com/pessiilee-eng/TaskMem/security/advisories/new) to report a vulnerability. Do not open a public issue or include secrets, private project content, or exploit data in a public discussion.
