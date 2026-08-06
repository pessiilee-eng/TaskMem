# Known limitations

TaskMem 0.1.1 is an early release. It has extensive repository and packed-artifact tests, but it has not received independent validation. Treat the boundaries below as part of the product contract.

## Platforms and installation

- Windows is refused before TaskMem plans an operation in 0.1.1. The supported platforms are macOS and Linux with Node.js 20 or newer.
- Setup selects an existing, user-owned, writable, non-symlinked directory already on `PATH`. If no safe launcher directory exists, setup refuses before mutation. Add a directory such as `~/.local/bin` to `PATH` manually and retry; TaskMem does not edit shell profiles.

## Checkpoints and collaboration

- TaskMem is not a continuous live stream. Facts become available to another supported adapter after the current controller publishes a checkpoint.
- Simultaneous writers are not supported. One recorded controller owns writes at a time, and another coding agent needs an explicit compare-before-write controller transfer.
- TaskMem does not perform hidden-chat synchronization. Full conversations remain in provider session stores; project state contains only bounded recovery facts, decisions, task status, verification, and session references.
- Controller names are policy values, not cryptographic Agent identity. TaskMem cannot prove which human, process, or model is operating under a configured controller name.
- A project without `.taskmem/READY` is intentionally not initialized by a SessionStart hook. The installed policy offers one concise opt-in before substantive work, but activation still requires an explicit complete proposal and confirmation; provider policy compliance is not a cryptographic guarantee.

## Git, branches, and retention

- TaskMem does not edit `.gitignore`, commit, push, synchronize across machines, switch branches, merge divergent state, or classify secrets. Teams must choose and review their own transport policy.
- `STATE.md` bounds normal context to five recent checkpoint summaries, but referenced records under `.taskmem/archive/checkpoints/` are not automatically garbage-collected in 0.1.1.

## Hermes integration

- Strict Hermes YAML handling supports only the documented block-style `hooks.pre_llm_call` structure in `config.yaml`. Tabs, duplicate keys, flow collections, anchors, aliases, directives, tags, conflicting TaskMem hooks, and ambiguous indentation are refused with manual guidance rather than rewritten.
- Hermes hook consent is provider-native. TaskMem never writes Hermes's approval allowlist or lock. The exact hook command may require first-use approval in an interactive Hermes session; in non-TTY use, missing approval remains pending and the hook is skipped until Hermes records consent.
- Hermes keys approval by command string rather than script hash. TaskMem hashes and verifies its installed adapter, reports drift through doctor, and leaves approval or revocation to Hermes.

## Other Agent platforms

- Qoder, TRAE, and WorkBuddy are not supported controller values in 0.1.1. Qoder has the strongest documented fit for a future adapter; TRAE and WorkBuddy still lack a fully verified public lifecycle contract for TaskMem's guarantees. See `docs/platform-compatibility.md`.

## Security and validation

- TaskMem is not a sandbox or secret store. Project TaskMem is untrusted data, and a hostile process with the same user privileges remains outside its protection boundary.
- Checkpoints use filesystem locks and compare-before-write timestamps, but TaskMem does not issue `fsync` barriers and does not claim durability across power loss.
- Early-release status and the lack of independent validation mean the generated evidence demonstrates the shipped test journeys, not every possible host, provider version, or failure mode.
