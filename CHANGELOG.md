# Changelog

## 0.3.0 — 2026-08-21

- Add a deterministic project map that indexes task dependencies, artifacts, decisions, and current task facts without injecting the full project history.
- Make checkpoint and handoff publication transactional across the active task card, project map, `STATE.md`, `READY`, archive records, and newly created module/task cards, with bounded crash recovery.
- Add bounded controller and worker context compilation plus provider hooks that fail closed around TaskMem reads and writes while preserving controller repair paths.
- Preserve authoritative task frontmatter when a hand-edited task body is ambiguous, and make repeated body synchronization safe for heading-shaped values, CRLF files, and JavaScript replacement-token text.
- Expand privacy, setup, lifecycle, runtime-policy, packed-artifact, demo, and cross-provider regression coverage; complete independent Claude Opus and K3 reviews with no remaining P0–P3 findings.

## 0.2.0 — 2026-08-11

- Make cross-session continuity and cross-Agent, cross-session handoff the two primary product outcomes in separate English and Simplified Chinese entry pages.
- Add fixed `qoder`, `qoder_work`, and `workbuddy` controller and adapter identities across initialization, resume, checkpoint, and explicit controller transfer.
- Add managed Qoder `SessionStart` recovery and `Stop` checkpoint hooks using the documented provider contract.
- Add a transactionally owned QoderWork TaskMem Skill directory and documented `Stop` guard without claiming unsupported SessionStart context injection.
- Add a user-mediated WorkBuddy custom-Skill template while deliberately avoiding undocumented automatic settings or lifecycle mutation.
- Expand setup, drift, rollback, doctor, uninstall, public-copy, packed-artifact, and cross-controller regression coverage for the new integrations.

## 0.1.1 — 2026-08-06

- Add a one-time first-use activation offer for existing Codex and Claude Code workspaces that do not yet contain `.taskmem/READY`, while keeping initialization explicit and confirmation-gated.
- Add separate English and Simplified Chinese onboarding paths, with `README.zh-CN.md` included in the npm package.
- Replace the dense onboarding graphic with a mobile-readable chat walkthrough covering first activation, verified readiness, and fresh-session resume.
- Clarify checkpoint timing, Git and multi-machine boundaries, sequential controller ownership, and current Qoder, TRAE, and WorkBuddy compatibility limits.
- Expand deterministic demo, localization, public-copy, and release-regression coverage for the new onboarding flow.

## 0.1.0 — 2026-08-05

- Extract the TaskMem v3.1 core into a clean public-package candidate.
- Publish the canonical `single` and `multi` modes with Codex, Claude Code, and Hermes controller support.
- Add public Apache-2.0 package metadata and an umbrella `taskmem` CLI.
- Add explicit, manifest-verified install, doctor, and uninstall commands with no npm `postinstall` mutation.
- Make the complete public test suite checkout-relative and temporary-HOME safe.
- Bound compact automatic recovery, including active-task facts, in a fixed untrusted-data envelope and decline automatic injection for legacy layouts.
- Keep five recent checkpoint summaries in `STATE.md` and link complete committed v3 history through contained, content-addressed records under `archive/checkpoints/`.
- Fail closed on checkpoint-archive path escapes, symlinks, hard links, special files, oversized records, non-canonical bytes, and content collisions; roll back records created by failed checkpoint or handoff publication.
- Add generated packed-artifact checkpoint and controller-transfer proofs with immutable release evidence links.
- Document supported security boundaries and early-release limitations, and add focused setup and bug report forms.

## 3.1.0 — 2026-07-11

- Add `taskmem-handoff` for explicit target-root task cards, CAS STATE advancement, cleanup, and verified readback.
- Add contained active-task facts to resume results for all three adapters.
- Correct the v2 contract: modular projects keep safe checkpoint/handoff writes without schema migration; four-file layouts remain read-only.
- Add the cross-workspace pre-switch gate and portable Hermes hook path.
- Add idempotent handoff retry, legacy-first hybrid-layout detection, symlink containment, and hostile-string regression coverage.
- Add a shared checkpoint/handoff write lock with conservative stale-owner recovery.
- Roll back v3 STATE when READY publish fails, preserving the last valid checksum pair.
- Make the core installer checkable, content-idempotent, staged, and rollback-safe in failure injection.

## 3.0.0 — 2026-07-11

- Establish `~/.taskmem/` as the tool-neutral mechanism authority.
- Add transactional initialization with READY checksum and failpoint cleanup.
- Add validation, resume, and compare-before-write checkpoint commands.
- Add Codex, Claude Code, and Hermes thin adapters.
- Add compatibility readers for v2 modular and legacy four-file projects, plus original-schema CAS checkpoints for v2 modular projects.
