# TaskMem Public Launch Design

Date: 2026-07-18

Status: User-approved design, including the private-preflight release-sequence amendment; implementation and publication have not started

Controller: Codex

TaskMem mode: single

## 1. Outcome

TaskMem's public launch must convert a developer through five steps:

1. Recognize the pain: coding-agent sessions end and the project has to be explained again.
2. Understand the promise: TaskMem restores the exact verified stage and next step from project-owned recovery data.
3. Complete first use: one explicit machine setup, then one natural-language sentence plus one consolidated confirmation for each new project.
4. Trust the mechanism: the package, runtime boundaries, checkpoint semantics, and release artifact are independently inspectable.
5. Earn advocacy: after TaskMem demonstrably saves a re-explanation, the user may choose to star the repository.

The launch is not complete when npm accepts a package. It is complete only when the public install path, first project activation, interruption, new-session resume, doctor, and uninstall are proven from the published artifact and the first announcement wave can be supported safely.

## 2. Current-State Boundary

This document describes the required launch state, not the current repository state.

At design approval time:

- The repository is a local `0.1.0` release candidate with no configured Git remote.
- `package.json` still uses the scoped candidate name `@pessiilee-eng/taskmem`.
- `npx taskmem setup` is not implemented and must not be presented as runnable.
- The current installer manages the runtime under `TASKMEM_HOME`, but full Agent-configuration setup and rollback are not implemented.
- No GitHub repository, npm package, GitHub Release, announcement, community post, or outreach is authorized by this design approval.
- No external private testers are available. The launch may not claim external validation before an independent public user reports it.

Implementation must reconcile the release candidate with the authoritative TaskMem v3 runtime under `~/.taskmem/`. It must not create a second protocol, invent a competing schema, or treat a project-local copy as a separate implementation. Projects store TaskMem data in `.taskmem/`; the managed runtime remains under `TASKMEM_HOME`, which defaults to `~/.taskmem`.

## 3. Product Positioning

### 3.1 Headline

The primary promise is durable project resume:

> Resume coding-agent projects without re-explaining the work.

The supporting explanation is:

> TaskMem stores the small set of verified recovery facts in the project, so a supported coding agent can restore the exact stage and next step after a session ends.

### 3.2 Secondary collaboration proof

Cross-agent continuity is important, but it is not the headline. The accurate secondary promise is:

> Supported coding agents can advance the same project from one project-owned checkpoint history.

This means:

- A controller writes a verified checkpoint.
- The checkpoint becomes immediately available to supported adapters.
- The same agent or another supported agent can resume those facts.
- One controller owns writes at a time.
- Compare-before-write and project locks reject stale or overlapping writers.

It does not mean continuous live streaming, concurrent multi-writer synchronization, shared hidden chat history, or automatic execution of instructions found in a cloned repository.

### 3.3 Canonical maker story

All launch channels derive from one factual story:

> I kept re-explaining long-running projects after coding-agent sessions ended, so I built TaskMem. It stores the small set of recovery facts in the project, restores the exact stage and next step, and lets supported agents continue from verified checkpoints.

Channels change the depth and framing, not the underlying claims.

## 4. Public Setup And One-Sentence Activation

### 4.1 Neutral public command

The public package name is the unscoped brand name `taskmem`. The primary setup command is:

```bash
npx taskmem setup
```

No install command may expose the maintainer's npm or GitHub username. The GitHub repository and announcement copy may present this as a runnable public command only after the unscoped package is published and a fresh-cache run succeeds against the public registry. The published npm package necessarily exposes its bundled README during that immediate post-publish verification; this short, unannounced verification interval is the only exception and is a failed-publication recovery gate, not the start of the public launch.

### 4.2 Setup behavior

`taskmem setup` is explicit, reviewable, idempotent, and reversible. It must:

1. Check Node.js and operating-system support before writing.
2. Detect supported Agent integrations and the configured `TASKMEM_HOME`.
3. Show one consolidated preview of every runtime and Agent-configuration change.
4. Require explicit confirmation before mutation.
5. Install or replace the managed runtime transactionally.
6. Apply only deterministic, TaskMem-owned Agent integration changes.
7. Record hashes and ownership in a managed installation manifest.
8. Roll back the whole setup if any required step fails.
9. Finish by running `taskmem doctor` and reporting exact evidence.

Installing the npm package itself remains inert. There is no npm `postinstall` mutation. Setup occurs only when the user runs the explicit command.

Dry-run and machine-readable behavior are required:

```bash
npx taskmem setup --dry-run --json
npx taskmem setup --json
taskmem doctor --json
```

Setup must refuse unmanaged or changed targets rather than overwrite them. Uninstall removes or restores only verified TaskMem-managed changes and preserves user-owned configuration.

### 4.3 One-sentence new-project flow

After machine setup, a user can start a project with a natural-language sentence such as:

> Build a local tool that turns coding-agent work into reliable project checkpoints.

The Agent integration infers a proposal, then shows one consolidated confirmation containing:

- project name and kebab-case directory slug;
- project goal;
- project parent directory;
- `agent_mode`: `single`, `multi-light`, `multi-heavy`, or `ultracode`;
- controller: `codex`, `claude_code`, or `hermes`;
- initial stage;
- exact next step.

Codex is the recommended controller, but the confirmed value is authoritative. Safe defaults may be inferred, but no project directory is created until all fields are visible and confirmed together.

For this maintainer workflow, new projects use a kebab-case slug directory under `~/projects`. Public setup records a configurable project parent, with `~/projects` as the default. It must never silently fall back to the current directory after a permission failure. Existing projects can be activated in place when the user explicitly selects their real repository root.

After confirmation, the integration must invoke the authoritative core in order:

1. initialize;
2. validate;
3. adapter resume and readback.

The flow reports success only when `.taskmem/READY` exists, validation succeeds, and readback matches every confirmed fact. Partial initialization is reported as incomplete and is never handed off as resumable.

## 5. README And Proof Sequence

The README is a conversion path, not a feature inventory.

### 5.1 Required order

1. Headline and one-sentence durable-resume promise.
2. Primary interruption-to-resume demo embedded near the hero.
3. Reproducible quickstart using the verified public command.
4. Evidence-linked trust strip.
5. Explanation of project-owned recovery data, checkpoint publication, and one-controller writes.
6. Secondary supported-agent collaboration demo.
7. Requirements, boundaries, security model, doctor, and uninstall.
8. Earned star request after the primary proof and once at the bottom.

The first screen must answer: what fails today, what TaskMem changes, and what the user can try now.

### 5.2 Demo 1: durable resume

The hero demo uses a deterministic fixture and shows:

1. A project initialized from one sentence and one confirmation.
2. A concrete task advanced to a named stage and next step.
3. A verified checkpoint.
4. The original session ending.
5. A new session receiving only the user instruction `继续`.
6. TaskMem restoring the project goal, mode, controller, stage, active task, and exact next step.

The demo must be reproducible from a script or documented fixture. Editing a terminal recording to imply behavior that the script does not prove is prohibited.

### 5.3 Demo 2: checkpoint-based collaboration

The secondary demo shows two supported Agents sequentially using one project:

1. Agent A advances work and publishes a checkpoint.
2. Agent B resumes the same project and reads the same verified facts.
3. Agent B advances the next step only after an explicit controller handoff; a read-only resume does not transfer write ownership.

The caption must say that facts become available after checkpoint. It must not use `live sync`, `real-time streaming`, or wording that implies simultaneous writers.

### 5.4 Trust strip

Each trust claim links to proof:

- Project recovery facts live in the project's `.taskmem/` directory.
- The managed runtime lives under `TASKMEM_HOME`, not inside each project.
- The packed runtime has zero third-party runtime dependencies.
- npm installation has no `postinstall` mutation.
- The audited runtime has no built-in telemetry or runtime network requests.
- Project data is treated as untrusted and is never executed as commands or treated as trusted instructions.
- Checkpoints use compare-before-write, locking, and verified readback.

The trust strip links to source, tests, package contents, and security documentation. A one-off grep is supporting evidence, not the proof.

## 6. Claims And Evidence Gate

No claim appears publicly until its matching evidence passes against the exact packed artifact.

| Claim | Required evidence |
| --- | --- |
| `npx taskmem setup` works | Fresh public-registry run with isolated HOME and npm cache on supported platforms |
| setup is reviewable | Dry-run output lists every target and configuration change before confirmation |
| setup is reversible | Failure-injection and uninstall tests restore only verified managed changes |
| one sentence starts a project | End-to-end sentence, consolidated confirmation, init, validate, and resume fixture |
| resume restores exact work | New-process or new-session readback matches goal, mode, controller, stage, active task, and next step |
| agents share project progress | Sequential adapter fixture reads one verified checkpoint and preserves one-controller semantics |
| zero third-party runtime dependencies | Packed `package.json` and tarball inspection show no runtime dependency fields or bundled third-party runtime |
| no npm install mutation | Packed package has no lifecycle mutation script and install leaves Agent configuration untouched |
| no telemetry or runtime networking | Static policy plus runtime network-syscall evidence on the installed packed artifact |
| supported on macOS and Linux | Clean-HOME matrix across both operating systems and supported Node versions |
| Windows unsupported for 0.1.0 | Setup exits early with a clear non-destructive message |

The runtime-network gate must inspect the final tarball, reject network-capable imports, global network APIs, and network shell commands in shipped runtime paths, and run the unpacked public commands under a Linux network-syscall tracer after the package has already been obtained. The npm download itself is outside the offline-runtime claim.

## 7. Release Gates

### 7.1 Identity freeze

Before creating the public release surface:

- package name is exactly `taskmem`;
- CLI name and documentation agree;
- final public repository URL is selected;
- package `repository`, `bugs`, and `homepage` fields all point to that same repository;
- license, supported platforms, Node requirement, version, and description are exact;
- all runnable examples use the unscoped command and contain no personal install namespace.
- npm name availability is rechecked immediately before private-preflight repository creation and again immediately before first publication.

The final public repository URL must be an explicit release decision. Current package metadata does not prove that a remote repository exists.

### 7.2 Clean-room matrix

Private-preflight CI must test macOS and Linux across Node.js 20, 22, and 24 using isolated HOME directories. Release-critical jobs use one exact packed artifact rather than independently packed matrix outputs. The repository remains private throughout this evidence run.

The matrix covers:

- metadata and package allowlist;
- privacy and secret scanning;
- zero third-party runtime dependencies;
- inert npm installation;
- setup dry run and confirmation boundary;
- setup rollback and idempotence;
- one-sentence activation;
- initialize, validate, checkpoint, terminate, and new-process resume;
- supported-adapter readback;
- doctor and uninstall;
- unsupported-platform failure;
- runtime network boundary after installation.

### 7.3 First npm publication

The first package cannot use staged publishing because npm requires the package to already exist. A package-specific token also cannot select a package that does not yet exist. The first publish therefore uses this private-preflight bootstrap, with a separate human approval before every external mutation:

1. Under one approval, create the final GitHub repository with visibility set to private and verify that visibility; do not push in this action.
2. Under a separate approval, add the remote and push the final commit while keeping the repository private.
3. Under another approval, run private GitHub CI. It builds one exact tarball and checksum from that commit, fans the same artifact out through the clean-room matrix, and aggregates commit- and artifact-bound evidence.
4. The maintainer downloads that artifact and verifies its checksum and aggregate evidence locally.
5. Under a separate approval, create and push immutable tag `v0.1.0` while the repository is private. Through read-only evidence, verify that authenticated repository metadata still reports visibility `private`, the remote tag targets the CI-proven commit, and every tag-pinned README/demo/evidence path exists at that tagged tree. Public or unverified visibility blocks publication readiness.
6. Immediately before publication, recheck that the unscoped npm name still has no package record; any record is a hard stop that reopens identity and private-tag review.
7. Under a separate approval, the maintainer publishes that exact tarball interactively with npm account 2FA and no automation write token.
8. With GitHub still private and no announcement, verify the public package bytes, rendered npm README/page, final repository metadata, and fresh-cache setup, activation, interruption-to-resume, doctor, and uninstall.
9. Only after every registry and rendered-page check passes, make the same GitHub repository public under a separate approval and verify the repository, immutable tag, README, demos, and evidence links without authentication.

The npm page and its temporarily private repository links become visible after step 7 and remain so during step 8. Keep that interval short, make no announcement, and treat any failure as a blocker that keeps GitHub private and requires explicit versioned remediation or a separately authorized registry action.

If the reserved delivery window is interrupted before registry verification completes, stop the sequence, keep GitHub private, make no announcement, and record the gate as incomplete. Resume only by rerunning the full fresh-cache registry verification with confirmed maintainer capacity; elapsed time or an earlier partial result never counts as evidence.

Version `0.1.0` may not have OIDC provenance. The release copy must not imply otherwise.

After the package exists, treat every item below as its own external mutation and obtain a fresh, action-specific approval before changing it. Creating a later stage and approving/promoting that stage are two different mutations and require two different approvals:

1. Configure a GitHub-hosted trusted publisher using OIDC.
2. Allow `npm stage publish`, not direct automatic public publication.
3. Under its own approval, create the staged artifact; inspect it read-only without promotion.
4. Under a distinct later approval, require the maintainer to approve/promote that exact staged artifact with 2FA.
5. Set package publishing access to require 2FA and disallow traditional tokens.
6. Use automatic provenance for later public versions when npm's documented prerequisites are satisfied. Any separate provenance-enablement or provenance-affecting mutation receives its own fresh approval; verification after publication is read-only.

The later trusted/staged publishing job uses a GitHub-hosted runner, Node.js 24, and an npm CLI version that satisfies the current trusted- and staged-publishing requirements. This release-job toolchain does not raise TaskMem's Node.js 20 runtime floor.

The unscoped package name remains first-come until publication, so the final name check and publish must occur in one reserved window. After publication, keep the npm-page-to-public-GitHub interval as short as the mandatory fresh-cache gates allow.

### 7.4 Publication, public-visibility, and announcement blockers

Package publication requires the code, package, identity, and security gates; separately approved creation of the final private repository; a separately approved private first push; private-preflight CI; exact-artifact gates; and authenticated private-visibility tag evidence binding the immutable tag to the CI commit and artifact. Making GitHub public retains every one of those requirements and additionally requires the matching fresh-cache registry journey and rendered npm page to pass. The first announcement additionally requires:

- rendered npm README and now-public repository link verified;
- primary and secondary demos reproduced from final artifacts;
- social preview and GitHub topics configured;
- private security reporting and setup/bug issue forms available;
- known limitations visible;
- maintainer response windows reserved.

Broader contribution governance may follow package publication if it does not affect install safety or first-week support.

## 8. No-External-Tester Validation Strategy

External private testing is unavailable and is not a release prerequisite.

The replacement is staged public validation:

### 8.1 Before publication

- The complete clean-room matrix passes on the exact tarball.
- Failure-injection, privacy, security, and network-boundary evidence passes.
- Every public claim has an evidence link.
- The maintainer reproduces the user journey from an isolated environment that has never seen the repository.

### 8.2 Quiet public window

After the user separately authorizes the private repository, first push, private CI run, private immutable tag, first npm publish, post-publish verification, and GitHub public visibility:

1. Start the quiet window only when both npm and GitHub are public and the fresh-cache registry journey is green; do not start an announcement wave.
2. Keep the project quiet for at least 24 hours before Show HN. At hour 24, proceed only if every required public-registry and public-repository check is green; otherwise continue the quiet window through the 48-hour review point and beyond until the blocking condition is resolved.
3. Re-run the public journey from fresh HOME directories and fresh npm caches using the registry command.
4. Verify the npm page, repository links, install timing, demos, doctor, and uninstall.
5. Label `0.1.0` honestly as an early release.
6. Do not claim independent user validation unless it is actually reported.

The quiet window is not a claim that silence proves reliability. Its purpose is to catch registry, metadata, cache, documentation, and packaged-artifact failures before concentrated attention.

### 8.3 First external evidence

The first independently reported successful resume is a post-launch outcome, not a prelaunch gate. When a user reports success or failure:

- obtain permission before quoting or identifying them;
- preserve the denominator and context;
- do not generalize one report into a success rate;
- prioritize reproducible installation, state-safety, and security failures over feature requests.

## 9. Five-To-Seven-Day Public Sequence

The sequence begins only after the quiet public window passes its self-verification gates.

### Day 1: Show HN

- Publish the factual maker story and direct repository link.
- Lead with the primary resume demo and reproducible quickstart.
- Be present for technical discussion.
- Ask users to try the resume path and report failures.
- Do not ask friends or users for votes, booster comments, or stars.

Show HN requires something people can actually try and says not to ask friends to upvote or comment.

### Day 2: triage-only buffer

- Open no new channel.
- Reproduce and classify every substantive report.
- Ship verified P0 fixes and high-leverage P1 documentation corrections.
- Answer all substantive Day 1 threads.

### Day 3: personal technical network

- Publish a short demo and one-sentence problem statement.
- Link directly to GitHub, not to an HN voting surface.
- Submit factual pitches to selected developer newsletters; editorial delivery may occur later.

### Day 4: triage-only buffer

- Resolve the response backlog.
- Save the rolling GitHub traffic snapshot.
- Review feedback quality and the public install path, not headline counts.

### Day 5: one matched technical community

- Choose either one relevant subreddit or one Chinese technical community based on genuine participation, rules, audience fit, and same-day response capacity.
- Disclose that the maintainer built the tool.
- Rewrite the post for that community; do not repeat identical promotional copy across communities.
- Skip the channel if its rules are ambiguous or do not permit the post.

Reddit prohibits repeated or unsolicited mass engagement and directs users to check community-specific rules.

### Days 6-7: repair and transparent retro

- Publish verified fixes and a concise feedback-driven changelog.
- Share a real user result only with permission.
- Report counts with their denominators and limitations.
- Decide whether the current evidence justifies a Product Hunt launch in week three or later.

Product Hunt is deferred strategically, not because a CLI is ineligible. It currently features available digital products and lets makers post their own products. A later launch requires a stronger gallery, demo, first comment, and sustained response window.

## 10. Stop And Advance Rules

A public wave pauses when:

- a credible security report has not been triaged;
- a reproducible install, setup, state-loss, or resume P0 remains unresolved;
- the published artifact differs from the verified artifact;
- the public command or rendered documentation is wrong;
- substantive replies are backlogged beyond the promised response window;
- the maintainer cannot support the next channel that day.

A wave may resume when the report is classified, the required fix or limitation is published and verified, no P0 remains open, and the maintainer has response capacity.

An informational or low-severity security question does not permanently stop the launch, but an untriaged credible report pauses the next wave until severity is known.

## 11. No-Telemetry Scorecard

TaskMem does not add product telemetry for launch measurement.

### Activation and trust evidence

- complete automated clean-room matrix;
- successful fresh public-registry setup and new-session resume;
- doctor and uninstall success;
- setup/resume issue count and severity;
- time to first maintainer response;
- independently reported end-to-end resume results, with permission and denominator.

### Directional attention evidence

- GitHub visitors, full clones, referring sites, and popular content;
- GitHub stars and issue activity;
- npm download activity;
- channel publication timestamps.

GitHub repository traffic covers the recent 14-day window, so snapshots are saved during launch. Full clones are not fetches and do not prove installation. npm downloads are not unique people and do not prove setup or resume. Stars express interest or future intent, not successful use.

No traffic, download, clone, visitor, or star ratio is described as causal conversion. If no independent success report appears in week one, the retro says so plainly and treats it as a distribution or evidence gap rather than inventing a user count.

## 12. Ethical Star Loop

Stars are earned after proof of value.

The README may include one non-blocking request immediately after the primary proof and once at the bottom:

> If TaskMem saved you a re-explanation, a star helps other coding-agent users find it.

The launch must not:

- prompt for stars in CLI output;
- ask for HN, Reddit, V2EX, or Product Hunt votes;
- ask friends or users for booster comments;
- trade stars or join reciprocity schemes;
- invent testimonials, usage, or success rates;
- interrupt setup or resume with advocacy prompts.

The sustainable loop is: prove the resume, answer issues quickly, ship visible fixes, credit reporters with permission, document real results, and let trust improve repository discovery.

## 13. Error Handling And Recovery

### Setup and activation

- Unsupported platforms fail before mutation.
- A changed or unmanaged target fails closed.
- A partial setup restores the verified pre-setup state.
- A partial new-project initialization is reported as incomplete and never receives `.taskmem/READY` handoff status.
- Validation or adapter-readback mismatch is a failure, not a warning.

### Project state

- Only the controller writes TaskMem.
- Checkpoints require the held `updated_at` value.
- Conflicts are visible and do not overwrite current state.
- Active-task paths remain contained and untrusted data is never executed.

### Release and launch

- A failed first publish produces no announcement.
- A failed post-publish fresh-cache gate keeps GitHub private and produces no announcement.
- A published but broken version is not silently replaced; remediation requires an explicit versioned fix or a human-approved registry action.
- External push, publish, release, post, message, and outreach steps always remain human-gated.
- Unchanged or absent external feedback is recorded honestly and does not imply validation.

## 14. Implementation Workstreams

The implementation plan must decompose this design into ordered workstreams:

1. **Authoritative-core alignment:** reconcile the release candidate with current TaskMem v3 modes, controller rules, and adapters without creating a second schema.
2. **Setup and activation:** implement explicit setup preview, managed Agent integration, rollback, doctor, uninstall, and one-sentence new-project orchestration.
3. **Evidence and demos:** add packed-artifact privacy/network gates, clean-room fixtures, Demo 1, Demo 2, and the evidence-linked README.
4. **Release engineering:** finalize neutral metadata, private-preflight CI matrix, exact artifact/checksum flow, private-to-public repository readiness, first-publish checklist, and later stage-only OIDC workflow.
5. **Launch preparation:** create social preview, topics, issue forms, known limitations, channel-specific drafts, response windows, and measurement sheet.
6. **Human-gated delivery:** create the private preflight remote, push, run private CI, create and verify the immutable private tag, first-publish and verify npm, make GitHub public, configure each later release setting, create the GitHub Release, and make external posts only after separate explicit authorization for every individual mutation.

Workstreams 1-5 may be implemented and verified locally. Workstream 6 is never implied by approval of this design or its implementation plan.

## 15. Acceptance Criteria

The launch candidate is ready for human delivery approval only when all of the following are true:

- `taskmem` is the exact unscoped package and `npx taskmem setup` contains no personal namespace.
- Setup is explicit, previewable, transactional, idempotent, reversible, and followed by doctor readback.
- A natural-language sentence plus one consolidated confirmation initializes, validates, and resumes a project with the confirmed facts.
- The public new-project mode set is `single`, `multi-light`, `multi-heavy`, and `ultracode`.
- The README leads with durable resume and uses cross-agent continuation only as secondary checkpoint-based proof.
- Both demos are generated from reproducible final-artifact fixtures.
- Every public trust claim links to final packed-artifact evidence.
- macOS/Linux and Node 20/22/24 clean-room gates pass; unsupported Windows fails clearly and safely.
- The first-publish artifact, checksum, interactive 2FA procedure, and post-publish verification are rehearsed without publishing.
- The private-preflight CI → verified private immutable tag → exact npm publish → rendered-page and fresh-cache registry verification → GitHub public-visibility order is explicit, and every external mutation remains separately human-gated.
- Later stage-only OIDC and token-disallow configuration is documented without pretending it is available before the package exists.
- The quiet public validation checklist and 5-7 day channel sequence are ready.
- No copy claims private testers, independent validation, provenance, successful users, or causal conversion without evidence.
- All external actions remain explicitly human-gated.

## 16. Approved Decisions

- Durable resume is the headline.
- Supported coding agents advancing one checkpointed project is secondary proof.
- Shared facts are available after checkpoint; there is no continuous live stream.
- One controller writes.
- One explicit machine setup enables later one-sentence project activation.
- New-project creation uses one consolidated confirmation before directory creation.
- The public package and setup command do not expose the maintainer username.
- README proof precedes explanation and star requests.
- The first npm publish uses the checksum-verified private-preflight CI artifact and maintainer 2FA without a write token; a private immutable tag first binds the README evidence paths to that CI commit, and GitHub becomes public only after rendered-page plus fresh-cache registry verification passes.
- Later releases use stage-only OIDC, maintainer approval, token disallow, and provenance when supported.
- No external private testers are required or claimed.
- Clean-room proof plus a minimum-24-hour quiet public window, extended whenever a gate remains unresolved, replaces private testing.
- Announcement channels are spaced by triage-only buffer days.
- Product Hunt is a later second-launch decision.
- Stars are outcomes earned after value, not a fixed target or voting campaign.

## 17. Primary References

- [npm access tokens](https://docs.npmjs.com/creating-and-viewing-access-tokens/)
- [npm 2FA publishing requirements](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/)
- [npm staged publishing](https://docs.npmjs.com/staged-publishing/)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
- [GitHub repository traffic](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository)
- [GitHub repository topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics)
- [Show HN guidelines](https://news.ycombinator.com/showhn.html)
- [Reddit spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam)
- [Product Hunt featuring guidelines](https://help.producthunt.com/en/articles/9883485-product-hunt-featuring-guidelines)
- [Product Hunt posting guidance](https://help.producthunt.com/en/articles/479557-how-to-post-a-product)
