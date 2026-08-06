# TaskMem, Git, branches, and cross-machine use

TaskMem owns project continuity files; Git remains a separate user-controlled transport. TaskMem never edits `.gitignore`, stages files, commits, pushes, switches branches, merges, resolves conflicts, or deletes history.

## Choose the storage policy deliberately

### Local-only continuity

Keep `.taskmem/` local when recovery is needed only on the same machine, or when checkpoint facts and source-session references must not enter the repository. Add an ignore rule yourself if that matches the project policy; TaskMem does not add one.

### Repository-synchronized continuity

Use version control only when every collaborator and repository destination is allowed to receive the project state.

Before staging anything:

1. Finish the current TaskMem write and ensure no `.taskmem/.write-lock` remains.
2. Run `taskmem validate --root <project> --json` and the current adapter's `resume` command.
3. Inspect the complete `.taskmem/` diff, including `STATE.md`, active task files, `conflicts.log` when present, and referenced archive records.
4. Check project goals, decisions, verification notes, filenames, and source-session references for confidential information. Do not place secrets in TaskMem in the first place.
5. Stage the intended `.taskmem/` state as one reviewed unit. Never sync only `READY` or only `STATE.md` and call the result valid.

Do not hand-edit integrity-bound state merely to redact it. If the current checkpoint cannot be shared safely, keep it local and create a new non-sensitive handoff through the normal TaskMem commands or another approved channel.

## Cross-machine recovery

After the reviewed state reaches the other machine:

1. Install TaskMem there with `npx taskmem setup`.
2. Check out the exact project state.
3. Run `taskmem validate --root <project> --json`.
4. Run the receiving agent's resume adapter and compare the project goal, controller, stage, active task, and next step.
5. Continue only after the readback matches. Installation alone does not make an uninitialized project resumable.

## Branches and merges

TaskMem does not merge divergent checkpoint histories. Ordinary Git can surface conflicts in `STATE.md`, task files, or archive references, but syntactically resolving those lines does not prove the resulting state is coherent.

Choose the authoritative project state first. Then validate it and let one controller publish a fresh checkpoint. If neither branch can be discarded, record the product decision in a new task or handoff rather than splicing two current-state authorities together.

## Retention

Normal resume exposes bounded facts. `STATE.md` retains five recent checkpoint summaries, while committed v3 checkpoint records remain in `.taskmem/archive/checkpoints/`. TaskMem 0.1.1 does not automatically garbage-collect that archive. Keep or remove historical project state only through a separately reviewed retention process; never delete a record still referenced by `STATE.md` or another archive record.

## Public repositories and secrets

Treat all `.taskmem/` content as publishable if it is committed to a public repository. Do not store credentials, tokens, private customer data, complete chats, private local paths, or sensitive session identifiers. TaskMem validates structure and integrity; it is not a secret scanner or a privacy classifier.

See [SECURITY.md](../SECURITY.md) for the threat boundary and [KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md) for current durability and collaboration limits.
