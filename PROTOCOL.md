# TaskMem Protocol v3.1

1. Validate the project TaskMem at session start.
2. Read `STATE.md`, then its `active_task` when present.
3. Treat STATE as the only current-work authority.
4. Collect project name, goal, agent mode, controller, stage, and next step exactly once during transactional initialization.
5. Write checkpoints at task start/switch, acceptance, pause, handoff, and session end.
6. Use compare-before-write. A stale held timestamp records a conflict and never overwrites STATE.
7. Only the controller writes TaskMem. Subagents, when authorized, return summaries. This is governance, not enforced caller identity: the core cannot verify who is writing, so agents must self-enforce it. Checkpoints refuse controller changes unless `--allow-controller-change true` is passed explicitly; ownership transfer belongs in handoff.
8. Do not copy complete chats; store source-session references.
9. Do not bulk migrate v2 or four-file projects.
10. An empty directory or partial `.taskmem` is not initialized and must not be handed off as resumable.
11. Before directing a user to switch workspaces and say “continue”, write a target-root handoff and verify adapter readback. Permission failure means the handoff is incomplete.
12. v2 modular projects may use the shared core for original-schema CAS checkpoints and handoffs without migration. Legacy four-file projects remain read-only.
13. Checkpoint and handoff writers share one project write lock. A live lock blocks competing writers; an abandoned lock is reclaimed only when its owner PID is gone and its age exceeds the stale threshold.
14. v3 checkpoint failure must restore the previous valid STATE/READY pair.
