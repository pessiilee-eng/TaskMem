# Project map and bounded context compiler

Status: implementation contract for TaskMem v3.

## Authority model

TaskMem separates three concerns instead of treating one file as a shared brain:

1. Project files hold the complete research, design, code, tests, and evidence.
2. Task cards under `.taskmem/modules/*/tasks/*.md` are authoritative for task-local structure and references.
3. `PROJECT_MAP.json` is a deterministic, generated graph index. `STATE.md` remains the current-work pointer.

Only the recorded controller writes TaskMem. The context compiler may traverse the map internally, but callers receive only a bounded projection.

## Task-card metadata

New graph metadata is stored as JSON text in scalar frontmatter fields so existing v3 parsing remains compatible:

- `dependencies_json`: canonical task references such as `modules/M1-app/tasks/T-api.md`.
- `artifacts_json`: objects with `path`, `kind`, `description`, `status`, and optional `access` (`read` or `write`). Existing four-field records default planned artifacts to `write` and all other artifacts to `read`.
- `decisions_json`: objects with `id`, `summary`, `status`, and `artifacts`.
- `required_context_json`: UTF-8 project-file references that must be read before substantive work, either as a complete file (`mode: full`) or an exact inclusive line range (`mode: lines`, `start_line`, `end_line`). A required file may not contain a line longer than 2,000 characters, because a provider-rendered line must remain fully visible and exactly attestable rather than silently truncated.

Required-file readability is checked when the declaration is written and again when context is compiled, not during ordinary project validation or resume. If a declared project file is later deleted, shortened, or reformatted incompatibly, the project remains resumable and the controller can repair or clear the declaration; substantive work remains blocked until context compilation succeeds again.

Artifact paths are normalized project-relative paths outside `.taskmem/`. Artifact kinds are `research`, `design`, `code`, `test`, `evidence`, `document`, or `other`; statuses are `planned`, `produced`, or `verified`. Decision statuses are `proposed`, `accepted`, or `superseded`.

Missing new fields mean empty arrays. A declared malformed value is an error, not an empty value.

Task-card frontmatter is authoritative. Checkpoints mirror stage, next-step, and verification values into the standard human-readable body only when the prior sections can be located exactly from the previous frontmatter; a hand-edited or non-canonical body that cannot be matched safely is preserved unchanged rather than guessed, while the authoritative frontmatter and generated map still advance.

## Project map

`PROJECT_MAP.json` version 1 has these top-level keys:

```text
version, kind, project_id, state_updated_at, active_task, modules, tasks
```

Each task index contains its reference, identity, execution facts, dependencies, artifacts, and decisions. Modules and tasks are sorted by canonical reference; nested arrays are sorted by stable keys. Generation rejects duplicate task references or IDs, missing dependencies, self-dependencies, dependency cycles, path traversal, unexpected object keys, invalid enums, and count or string-limit violations.

The map contains references and concise metadata, never artifact contents or chat transcripts. Decision IDs are unique across the project so a downstream packet cannot silently combine two different meanings for the same decision.

## Transaction boundary

For a writable v3 project, every legal checkpoint runs under the existing controller lock and CAS timestamp:

1. Compute the next STATE fields.
2. Synchronize the active task card from those fields and optional graph-metadata arguments.
3. Derive and validate the next project map from all task cards, using the pending active-card version.
4. Plan the checkpoint archive record without publishing it yet.
5. Atomically publish a bounded, fsynced journal, then publish any new archive or handoff module card, the active task card, project map, STATE, and READY, with READY last.
6. Verify exact readback; on any error, restore every pre-write byte sequence in reverse publication order.

READY continues to bind STATE and additionally binds the map once it exists. Validation also regenerates the map from the authoritative task cards and requires an exact match. Handoff uses the same checkpoint transaction. Controller transfer regenerates the map so the active task and graph reflect the new controller.

Before publication, TaskMem atomically renames a bounded, mode-0600, fsynced transaction journal containing the exact pre-write bytes and before/after hashes. Archive records and a new handoff module card are journal publications rather than pre-transaction side effects. It publishes READY last, verifies exact readback and all bindings, then removes the journal.

After a controller crash, recovery first validates the journal's fixed schema, project/root/inode and dead-lock provenance, coherent pre-transaction STATE/READY/map snapshot, and every current target. A target must equal either its recorded before image or after hash, and the after targets must form a legal publication prefix. Any third-state drift fails closed with zero mutation. A complete valid after-state is committed by removing only the journal and stale lock; a legal partial prefix is rolled back with fsynced restoration. Readers encountering a live writer wait for the bounded recovery window and retry instead of reporting corruption; a journal older than five minutes is treated as abandoned even if its PID has been reused. Recovery and write-lock release share the recovery lock, and release removes a lock only when its directory and owner-file identities still match the acquiring writer, so an old writer cannot delete a replacement owner's lock. This prevents a stale journal from overwriting later repairs, prevents PID reuse from wedging recovery indefinitely, and prevents a crash after READY publication from undoing an already complete checkpoint.

Existing v3 projects without a map remain readable. Their next legal controller write derives the first map from compatible task cards. Resume and validate never create or rewrite it.

This compatibility is deliberately lazy rather than a bulk migration. Existing v3 task cards that omit graph fields mean empty arrays. TaskMem does not infer accepted decisions or required reads from old conversations or checkpoint prose: when an old project becomes active again, the controller promotes only the still-authoritative dependencies, decisions, artifacts, and required context into its current task card at a normal task boundary.

The same rule applies to new work. A checkpoint reason is an audit summary, not an authoritative decision record. At every task boundary the controller passes the complete current graph metadata, including newly accepted decisions and their evidence references, through the checkpoint or handoff operation so the active task card and generated map receive it transactionally.

## Context packets

`compile-context` requires the recorded controller identity and resolves either an explicit task reference/id or the current active task.

- `worker`: the assigned task, transitive dependency summaries, every accepted decision on that task and its transitive dependencies, task-declared required reads, and a deduplicated artifact allowlist.
- `controller`: the worker projection plus immediate dependents.
- `planner`: a wider dependency/dependent slice, still bounded.

Default ceilings are:

| audience | related tasks | artifacts | encoded packet |
|---|---:|---:|---:|
| worker | 8 | 32 | 24 KiB |
| controller | 24 | 64 | 32 KiB |
| planner | 64 | 128 | 48 KiB |

Caller limits may only reduce those ceilings. Selection is deterministic and reports truncation and omissions. Accepted decisions and required reads belong to the fixed task envelope and are never truncated. Each required read binds a canonical project-relative path, inclusive line range, current file size, and SHA-256. Required context must be a regular, non-symlinked UTF-8 text file no larger than 1 MiB. If the fixed envelope cannot fit, compilation fails instead of silently dropping identity, decisions, required reads, or constraints.

Packets are marked `untrusted-project-data`. They exclude full `STATE.md`, full `PROJECT_MAP.json`, checkpoint archives, task-card bodies, and artifact contents.

## Provider read gate

The Claude Code integration enforces required reads with three managed lifecycle hooks:

1. `UserPromptSubmit` recompiles the current controller packet and injects the accepted decisions and required-read manifest.
2. `PostToolBatch` inspects the exact line-numbered `Read` output delivered to the main model and records only lines whose contents match the current hash-bound file. Requested `offset` or `limit` values are never evidence by themselves; matching rendered lines count regardless of how the read was requested, while background-subagent reads never count as controller coverage. The project-level gate applies only to the main controller; after it is satisfied, subagents receive bounded task packets and are not independently forced through the controller's project read gate. Per-session receipt updates are serialized with a private lock and merge against the latest packet digest, so concurrent main-session batches do not overwrite prior coverage.
3. `PreToolUse` permits only project discovery, reading, and user clarification but blocks editing, execution, search, and other substantive tools until all required ranges are covered. If compilation itself fails, the denial includes one exact managed TaskMem checkpoint command, and the hook accepts either that runtime entrypoint or the verified installed `taskmem` shim. The command is bound to the current root, timestamp, controller identity, and a replacement `required_context_json`; after it succeeds, the next tool check refreshes the previously failed receipt in-session. Compound shell syntax and non-managed launchers remain denied. The existing `Stop` hook also blocks the model from ending its turn early and honors the provider recursion guard on every fallback path. A checkpoint change, active-task change, file-content change, malformed packet, or unsafe path invalidates the receipt and fails closed.

The receipt is runtime evidence, not project knowledge: it does not enter `.taskmem/`, Git, or cross-machine state. It lives below `TASKMEM_HOME/.runtime/`, a real private-state directory intentionally excluded from the immutable installed-file inventory, so ordinary hook activity cannot make doctor or uninstall report package drift. It prevents a model's unsupported statement such as “I read the handoff” from counting as proof. Providers without equivalent prompt/tool lifecycle hooks still receive the same compiled decision and required-read contract, but TaskMem does not claim hard tool blocking on those platforms.

## Worker contract

A worker or planner receives the compiled packet, not TaskMem internals. Neither may read `STATE.md`, `PROJECT_MAP.json`, archives, unrelated task cards, or write any `.taskmem` file. Claude's `PreToolUse` hook rejects direct subagent paths and commands that target those TaskMem internals; the provider packet contract remains the boundary on platforms without an equivalent tool hook. Before substantive work the worker must absorb the packet's accepted decisions and read every required range. Each may otherwise access only explicitly listed project artifacts and only with the entry's `read` or `write` mode. Dependency artifacts and decision evidence are always read-only; only the assigned task can explicitly grant write access. Physical path validation rejects symbolic-link traversal outside the project. The subagent returns status, changed files, tests, results, and evidence references. The controller validates those claims and paths before incorporating them in a checkpoint.
