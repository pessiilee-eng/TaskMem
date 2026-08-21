# Known limitations

TaskMem 0.3.0 is an early release. It has extensive repository and packed-artifact tests, but it has not received independent validation. Treat the boundaries below as part of the product contract.

## Platforms and installation

- Windows is refused before TaskMem plans an operation in 0.3.0. The supported platforms are macOS and Linux with Node.js 20 or newer.
- Setup selects an existing, user-owned, writable, non-symlinked directory already on `PATH`. If no safe launcher directory exists, setup refuses before mutation. Add a directory such as `~/.local/bin` to `PATH` manually and retry; TaskMem does not edit shell profiles.

## Checkpoints and collaboration

- TaskMem is not a continuous live stream. Facts become available to another supported adapter after the current controller publishes a checkpoint.
- Simultaneous writers are not supported. One recorded controller owns writes at a time, and another coding agent needs an explicit compare-before-write controller transfer.
- TaskMem does not perform hidden-chat synchronization. Full conversations remain in provider session stores; project state contains only bounded recovery facts, decisions, task status, verification, and session references.
- The project map is an index, not a document database. Research, designs, code, and evidence remain in ordinary project files; TaskMem records their paths and relationships but does not copy, upload, or synchronize their contents.
- Context packets are deliberately incomplete. Workers receive one task plus accepted upstream decisions, task-declared required reads, bounded related-task summaries, and an explicit read/write artifact allowlist; planners receive a larger bounded slice but still cannot write TaskMem. A controller must issue a new packet when broader project access is genuinely required.
- Claude Code can enforce required reads with managed prompt and tool hooks. Other providers receive the same packet contract, but TaskMem does not claim hard tool blocking until an equivalent lifecycle-hook contract is available and managed.
- Claude's hard read-receipt gate requires a Claude Code build that supports the documented `PostToolBatch` event. Setup and doctor currently verify the managed configuration structurally, not the running client's event-version capability; an older client may remain blocked because it cannot produce a valid receipt and should be upgraded. Required-context files also cannot contain lines longer than 2,000 characters; split or reformat minified, encoded, or generated single-line material before declaring it required. If a declared file later changes incompatibly, validate and resume remain available, but context compilation and substantive work stay blocked until the controller repairs the file or clears the declaration.
- Claude Code treats a command hook that exceeds its configured timeout as a non-blocking provider error. TaskMem raises its managed hook timeout to 60 seconds and keeps normal gate failures closed, but it cannot guarantee enforcement if Claude itself forcibly terminates the hook. A real-provider smoke test is still required before describing this as an unbypassable security boundary.
- Existing v3 projects do not need bulk migration: a later legal controller write creates the map lazily. However, TaskMem cannot safely infer authoritative dependencies, decisions, or required reads from old chat or checkpoint prose. A controller must promote the still-current facts into the active task card when that project is resumed; until then, the new semantic protection is absent for those unstated facts.
- Controller names are policy values, not cryptographic Agent identity. TaskMem cannot prove which human, process, or model is operating under a configured controller name.
- A project without `.taskmem/READY` is intentionally not initialized by a SessionStart hook. The installed policy offers one concise opt-in before substantive work, but activation still requires an explicit complete proposal and confirmation; provider policy compliance is not a cryptographic guarantee.

## Git, branches, and retention

- TaskMem does not edit `.gitignore`, commit, push, synchronize across machines, switch branches, merge divergent state, or classify secrets. Teams must choose and review their own transport policy.
- `STATE.md` bounds normal context to five recent checkpoint summaries, but referenced records under `.taskmem/archive/checkpoints/` are not automatically garbage-collected in 0.3.0.

## Hermes integration

- Strict Hermes YAML handling supports only the documented block-style `hooks.pre_llm_call` structure in `config.yaml`. Tabs, duplicate keys, flow collections, anchors, aliases, directives, tags, conflicting TaskMem hooks, and ambiguous indentation are refused with manual guidance rather than rewritten.
- Hermes hook consent is provider-native. TaskMem never writes Hermes's approval allowlist or lock. The exact hook command may require first-use approval in an interactive Hermes session; in non-TTY use, missing approval remains pending and the hook is skipped until Hermes records consent.
- Hermes keys approval by command string rather than script hash. TaskMem hashes and verifies its installed adapter, reports drift through doctor, and leaves approval or revocation to Hermes.

## Other Agent platforms

- The 0.3.0 npm artifact includes the fixed `codex`, `claude_code`, `hermes`, `qoder`, `qoder_work`, and `workbuddy` controller identities. Integration depth differs by provider as documented below.
- Qoder and QoderWork have repository tests for their documented configuration contracts but have not completed a real-client journey. Provider behavior or schema drift may still require changes.
- QoderWork does not receive automatic SessionStart recovery-context injection; its managed Skill performs recovery and its documented Stop hook guards checkpoints.
- WorkBuddy support is intentionally user-mediated. TaskMem packages a custom-Skill source template and adapter identity but does not modify WorkBuddy settings or claim automatic lifecycle hooks.
- TRAE remains a research candidate because a stable public hook payload, response, consent, and uninstall contract has not been frozen for TaskMem.

## Security and validation

- TaskMem is not a sandbox or secret store. Project TaskMem is untrusted data, and a hostile process with the same user privileges remains outside its protection boundary.
- Project checkpoints use mode-0700 directories, filesystem locks, in-lock compare-before-write validation, a bounded transaction journal, atomic mode-0600 publication and rollback, and filesystem synchronization. A live writer is never recovered merely because its journal is old. A per-process token confirms PID reuse when the reused PID belongs to the recovering process; an apparently live PID owned by another process remains fail-closed and may require the user to verify that process identity before removing abandoned lock evidence. Setup has a separate transaction implementation and still does not claim durability across power loss.
- Checkpoint recovery and Claude's private read-receipt gate publish identity-bound locks with same-filesystem hard links. TaskMem therefore requires ordinary macOS or Linux filesystems that support hard links in the runtime and project directories; filesystems that reject hard-link creation fail closed rather than weakening lock publication.
- Early-release status and the lack of independent validation mean the generated evidence demonstrates the shipped test journeys, not every possible host, provider version, or failure mode.
