# TaskMem product context

## Product

TaskMem keeps coding work moving across sessions and across agents through a verified, project-owned task graph and checkpoint.

## Primary users

- Developers running long or interruption-prone coding-agent projects.
- Developers who move sequentially between supported agents instead of staying inside one provider and one conversation.
- Maintainers who need recovery state to be inspectable, bounded, and separate from provider chat history.

## Two primary jobs

1. **Cross-session continuity:** after an interruption, let a fresh session recover the project goal, current stage, active task, status, and next step without a new explanation.
2. **Cross-Agent, cross-session handoff:** let another supported agent take over the same verified state after an explicit checkpoint and controller transfer.

## Product promise

Resume the work, not the explanation. Change agents, not project context.

## Product boundaries

- TaskMem is cross-session continuity and explicit sequential handoff, not live synchronization or a shared agent brain.
- It stores bounded recovery facts, not complete chats, credentials, or hidden provider memory.
- One controller writes at a time. A stale or wrong-controller write is rejected.
- Project files hold complete knowledge. Task cards hold task-local structure, accepted decisions, required reading, and artifact references; the generated project map connects tasks and dependencies; STATE points to current work.
- The context compiler traverses the graph internally and gives each Agent only the bounded slice needed for its role. Accepted decisions propagate through transitive dependencies, required reads are path/range/hash-bound and non-truncatable, and workers never write TaskMem directly.
- Setup manages a user-level TaskMem runtime, launcher, and bounded integration regions only after a consolidated preview and confirmation.
- TaskMem never commits, pushes, publishes, or synchronizes project state automatically.

## Voice and personality

Exact, calm, proof-first, and useful. Explain the human outcome before the mechanism. Prefer concrete commands and visible state transitions over slogans. State limitations early without turning the page into a defensive audit report.

## Experience principles

1. Show the interruption-and-resume moment before the evidence table.
2. Give one copyable path to first success, including the new-project trigger and completion proof.
3. Keep every public claim linked to source, tests, or deterministic evidence.
4. Disclose setup, privacy, Git, and single-writer boundaries before they can surprise a user.
5. Use one earned call to action after value has been demonstrated.
6. Maintain one canonical English security contract and a synchronized Simplified Chinese entry path.
7. Explain the task graph with an ordinary project example before introducing schema or transaction details.

## Visual direction

Use recognizable developer work: a first Codex or Claude Code conversation, a visibly fresh chat, a single `继续` message, and recovered goal/stage/task/next-step facts. The visual should feel like a trustworthy technical field manual, not a generic AI dashboard. Avoid fabricated testimonials, decorative activity feeds, private paths, session identifiers, and project secrets.

## Accessibility

- Keep text readable at GitHub README widths and do not encode meaning by color alone.
- Give every SVG a useful title and description and keep all important copy as SVG text.
- Preserve a complete text explanation beside each visual.
- Do not require motion; every scenario must make sense as a static sequence.

## Anti-references

- Generic AI dashboards and glowing “shared brain” imagery.
- Fake terminal screenshots, testimonials, benchmark numbers, or community activity.
- Real-time collaboration language.
- A hero dominated by implementation events, checksums, or audit tables.
