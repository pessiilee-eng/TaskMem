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

## Installation boundary

The npm package has no `postinstall` script. `taskmem install` is an explicit command whose managed target is `TASKMEM_HOME`, defaulting to `~/.taskmem`. Atomic install, replacement, rollback, and uninstall also use target-named staging and backup siblings in the same parent directory.

The installer:

- refuses unmanaged, changed, non-directory, and symbolic-link-containing targets;
- stages a complete replacement before publishing it;
- records file hashes in `.taskmem-install.json`;
- restores the previous managed installation if publication fails;
- does not edit Codex, Claude Code, or Hermes configuration.

`taskmem uninstall` verifies the installed manifest and hashes before moving the managed installation to a timestamped backup. It never scans for or deletes project-owned `.taskmem/` directories.

## Secrets and networking

TaskMem has no runtime dependencies, telemetry, analytics, or network requests. Do not store credentials, tokens, private keys, or complete chat transcripts in TaskMem project state.

## Reporting a vulnerability

Before the public repository is available, report security issues privately to the repository owner. Do not include secrets or exploit data in a public issue. A dedicated private vulnerability-reporting channel will be documented before the first public release.
