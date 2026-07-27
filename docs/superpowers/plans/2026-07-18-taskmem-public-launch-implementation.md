# TaskMem Public Launch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Use superpowers:test-driven-development for every behavior change and superpowers:verification-before-completion before every completion claim.

**Goal:** Turn the local TaskMem 0.1.0 release candidate into a neutral, explicit, reversible public-launch candidate whose exact packed artifact proves setup, one-sentence activation, interruption-to-resume, sequential cross-agent continuation, doctor, and uninstall.

**Architecture:** Keep `lib/core.mjs` as the only TaskMem v3 schema and state authority. Add a typed activation layer, a pure setup planner, provider-specific Agent integration drivers, and a journaled multi-file setup transaction around the existing runtime installer. Natural-language inference remains in the supported coding Agent; TaskMem mutates only an exact, user-confirmed, hash-bound structured plan. All public proof is regenerated from the same npm tarball that would be published.

**Tech Stack:** Node.js ESM with built-in modules only at runtime, `node:test`, npm pack/install, Markdown/YAML/JSON fixtures, GitHub Actions on macOS and Linux, Linux `strace`, deterministic SVG generation, and shell only for thin portability wrappers.

**Approved design:** `docs/superpowers/specs/2026-07-18-taskmem-public-launch-design.md`

**Approved release sequence:** The user selected private preflight. Exact-artifact CI runs while the GitHub repository is private; a separately approved immutable `v0.1.0` tag binds the README evidence paths to that CI-proven commit; the maintainer then publishes the checksum-verified package and immediately proves the rendered npm page plus fresh-cache registry journey without an announcement; only then may another approval make GitHub public. The npm page is necessarily visible during its own verification interval, but public GitHub copy and launch channels remain gated until that verification passes.

---

## Execution contract

- Work locally through Tasks 0-13. Task 14 is a human-delivery runbook and grants no authority to create a remote, push, publish, configure public services, release, post, message, or contact anyone.
- Preserve TaskMem schema `3.0`, v2 modular read/write compatibility, legacy four-file read-only behavior, recovery-envelope limits, realpath containment, project write locks, CAS checkpoints, and handoff rollback.
- Public new-project modes are exactly `single`, `multi-light`, `multi-heavy`, and `ultracode`. Existing experimental `multi` state may be read for compatibility but cannot initialize a new v3 project.
- One controller writes. Runtime checks prevent accidental controller mismatch; they are protocol enforcement, not user authentication or an authorization boundary.
- The primary promise is durable resume. Cross-agent continuation appears only after the primary proof and is described as sequential checkpoint availability plus explicit controller transfer.
- `npx taskmem setup` is the only machine-mutation entry point in public quickstart copy. Plain npm installation stays inert and has no lifecycle mutation.
- Interactive mutation renders the plan on stderr and writes one final JSON document to stdout. Non-TTY mutation requires `--confirm-plan sha256:...`; a bare `--yes` is not supported.
- The managed launcher target is selected from `--bin-dir` or the first user-owned, non-symlinked, writable, non-transient directory already on `PATH`. Exclude npm/npx cache trees, the source package tree, temporary directories, staging/backup paths, and the managed runtime tree. If no safe target exists, setup refuses before mutation and explains how to add `~/.local/bin` to `PATH`; setup never edits shell profiles.
- Codex integration owns a marker block in global `AGENTS.md`; Claude Code owns a marker block in global `CLAUDE.md` plus exact hook objects in `settings.json`; Hermes owns a marker block in global `SOUL.md` and one exact `pre_llm_call` command in `config.yaml`. TaskMem never writes Hermes's provider-owned `shell-hooks-allowlist.json`; native first-use consent remains Hermes's responsibility and doctor reports it precisely.
- Provider writers adopt an exact existing TaskMem block or hook, preserve unrelated content, refuse malformed or changed TaskMem-owned regions, and record only managed-region hashes and structural locators in the durable manifest. Full user configuration may exist only in permission-0700 transient rollback snapshots, which are removed after commit or rollback.
- Hermes YAML mutation supports only the documented block-style `hooks.pre_llm_call` structure. Tabs, duplicate `hooks` or `pre_llm_call` keys, flow mappings, anchors, aliases, directives, or ambiguous indentation fail closed with manual guidance.
- Natural-language inference is not implemented in the offline runtime. Installed Agent instructions infer the eight required visible proposal fields; the user confirms them together; `taskmem activate` then validates and executes the exact typed proposal. `source_session` remains optional.
- The candidate public repository URL is `https://github.com/pessiilee-eng/TaskMem`. Task 0 requires the user to confirm it before metadata is changed. Public install commands remain `npx taskmem ...` and never contain a maintainer namespace.
- Demo evidence records the exact tarball SHA-256. After Task 9, every task that changes a packed file must rebuild the tarball, regenerate both demos with `--write`, pass `--check`, and commit the refreshed JSON/SVG in the same commit.
- Follow the approved private-preflight bootstrap: create the final GitHub repository as private, push, run exact-artifact CI, and create/push/verify immutable tag `v0.1.0` under separate approvals; publish the verified tarball under another approval; immediately prove the rendered npm page and fresh-cache registry journey; then obtain one more approval before changing repository visibility to public. Keep the npm-page-to-public-GitHub interval short, make no announcement during it, and leave GitHub private on any failure.

## Baseline evidence

- A clean Git snapshot at commit `81d42b8` passes 32/32 core tests and 16/16 release tests.
- `npm pack --dry-run --json` currently reports 23 packed files, zero bundled dependencies, and no `.taskmem/` or `.agent-harness/` content.
- Running the release tests directly in the live planning workspace produces one false positive because the checkout-wide privacy scanner traverses ignored `.agent-harness/` evidence. Task 8 replaces that environment-dependent scan with an exact-tarball scan.
- The managed shell may need `PATH=/usr/local/bin:/usr/bin:/bin` and a temporary npm cache. This is an execution-environment detail, not a Node or repository failure.
- Commit `81d42b8` currently contains a machine-local author email. It must be amended only after explicit user approval and before any push.

## File responsibility map

| File | Single responsibility |
| --- | --- |
| `lib/core.mjs` | TaskMem schema, validation, initialization, CAS writes, locks, controller transfer, handoff, and the single canonical Agent-policy renderer |
| `lib/host.mjs` | Supported host checks and safe path resolution |
| `lib/managed-files.mjs` | Pure Markdown/JSON managed-region planning and verification |
| `lib/integrations/index.mjs` | Provider detection and driver dispatch |
| `lib/integrations/codex.mjs` | Codex global instruction integration |
| `lib/integrations/claude-code.mjs` | Claude global instruction and hook integration |
| `lib/integrations/hermes.mjs` | Hermes global instruction and strict YAML hook integration |
| `lib/setup-transaction.mjs` | Setup lock, preconditions, rollback journal, snapshots, commit/rollback |
| `lib/setup.mjs` | Setup/doctor/uninstall orchestration and stable plan hashing |
| `lib/activation.mjs` | Typed project proposal, containment, init-validate-adapter-readback orchestration |
| `lib/install.mjs` | Low-level managed runtime tree and installation manifest |
| `bin/taskmem.mjs` | CLI routing, interactive confirmation, JSON/stdout contract |
| `adapters/adapter.mjs` | Adapter identity and core operation bridge |
| `tests/fixtures/integrations/` | User-config preservation and refusal fixtures |
| `scripts/build-release-artifact.mjs` | Exact tarball, manifest, and SHA-256 generation |
| `scripts/verify-packed-artifact.mjs` | Isolated packed-artifact journey |
| `scripts/check-runtime-policy.mjs` | Static shipped-runtime dependency/network/privacy policy |
| `scripts/verify-runtime-network.mjs` | Linux syscall evidence after artifact acquisition |
| `scripts/verify-private-release-tag.mjs` | Read-only evidence that the private immutable tag binds the CI commit, artifact SHA, and README-linked paths |
| `scripts/verify-public-registry.mjs` | Separately authorized post-publish fresh-cache journey and artifact-identity evidence |
| `scripts/generate-demos.mjs` | Deterministic proof transcripts and SVGs from the exact tarball |

## Dependency and review order

1. Phase A: Tasks 0-2 freeze the identity assumptions and authoritative state contract.
2. Phase B: Tasks 3-7 build managed setup, integrations, activation, and adapters.
3. Phase C: Tasks 8-10 prove the exact artifact, demos, and CI/release mechanics.
4. Phase D: Tasks 11-12 build public documentation and launch operations.
5. Task 12A is a late mandatory integration gate for deployed TaskMem 3.3.1 semantics. It must pass before Task 13 and may not weaken any already-approved public safety boundary.
6. Task 13 performs the final local rehearsal only after Tasks 12 and 12A are complete.
7. Task 14 remains blocked until separately authorized human delivery.

Core controller writes, managed-file patching, setup rollback, activation containment, and each provider driver require independent read-only review before their task is marked complete.

## Task 0: Freeze execution preconditions and protect unpublished history

**Files:**

- Verify: `package.json`
- Verify: `docs/superpowers/specs/2026-07-18-taskmem-public-launch-design.md`
- Modify only after approval: Git commit metadata for `81d42b8`

- [ ] From the repository root, prove the real root and clean tracked state:

```bash
git rev-parse --show-toplevel
git status --short
```

Expected: the root ends in `/Projects/taskmem`; tracked output is empty before implementation begins.

- [ ] Ask the user to confirm the final public repository URL exactly as `https://github.com/pessiilee-eng/TaskMem`. If they choose another URL, update this plan and the approved design before touching metadata.

- [ ] Recheck the unscoped npm name immediately before implementation and again immediately before private-preflight repository creation:

```bash
npm view taskmem name version --json
```

Expected before proceeding: npm returns `E404`. Any package record is a hard stop for a new naming decision; do not rely on an earlier availability check.

- [ ] Ask explicit approval to rewrite the unpublished design and plan commit identities. Only after approval, run from this repository. The already-correct release-candidate commit `09ff7f5` is the fixed base:

```bash
git config --local user.name pessiilee-eng
git config --local user.email pessiilee-eng@users.noreply.github.com
git rebase --exec 'git commit --amend --no-edit --reset-author' 09ff7f5
git log --format='%h %an <%ae> | %cn <%ce>' 09ff7f5..HEAD
git config --local --get-regexp '^user\.(name|email)$'
```

Expected: every unpublished commit after `09ff7f5` uses the noreply identity; rewritten commit hashes change; later task commits inherit the same repository-local identity. If rebase reports a conflict, stop, inspect it, and ask the user before changing content. No push occurs.

- [ ] Capture the clean baseline using an isolated Git archive so ignored orchestration state cannot affect privacy assertions:

```bash
BASELINE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/taskmem-baseline.XXXXXX")"
BASELINE_TAR="${BASELINE_DIR}.tar"
git archive --format=tar --output="$BASELINE_TAR" HEAD
tar -xf "$BASELINE_TAR" -C "$BASELINE_DIR"
(cd "$BASELINE_DIR" && npm test)
(cd "$BASELINE_DIR" && npm pack --dry-run --json)
```

Expected in the clean snapshot: 32/32 custom tests, 16/16 `node:test` tests, and 23 packed files. Record the exact new counts if implementation legitimately adds tests later.

- [ ] Do not create an implementation commit for Task 0 unless the approved identity amend itself is performed.

## Task 1: Align the public v3 mode contract without losing candidate safety

**Files:**

- Modify: `lib/core.mjs`
- Replace: `tests/agent-mode.test.mjs`
- Modify: `tests/run.mjs`
- Modify: `tests/release.test.mjs`
- Modify: `PROTOCOL.md`

- [ ] Replace the inverse mode tests first. The focused test must assert all four public modes for all three controllers and reject `multi` for new v3 projects:

```js
const publicModes = ['single', 'multi-light', 'multi-heavy', 'ultracode'];
const controllers = ['codex', 'claude_code', 'hermes'];

for (const agentMode of publicModes) {
  for (const controller of controllers) {
    test(`initializes ${agentMode} with ${controller}`, () => {
      const root = fixtureRoot(`${agentMode}-${controller}`);
      const result = runInit(root, { agentMode, controller });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readResume(root).agent_mode, agentMode);
      assert.equal(readResume(root).controller, controller);
    });
  }
}

test('legacy multi is read-compatible but not valid for new v3 state', () => {
  const root = fixtureRoot('legacy-multi');
  const result = runInit(root, { agentMode: 'multi', controller: 'codex' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid agent_mode: multi/);
  assert.equal(existsSync(join(root, '.taskmem')), false);
});
```

- [ ] Run the focused test and prove it fails for the current inverse contract:

```bash
node --test tests/agent-mode.test.mjs
```

Expected: granular-mode initialization assertions fail and the `multi` rejection assertion fails.

- [ ] Change the exported contract without copying the older installed core wholesale:

```js
export const AGENT_MODES = new Set([
  'single',
  'multi-light',
  'multi-heavy',
  'ultracode',
]);
export const READ_COMPAT_AGENT_MODES = new Set([...AGENT_MODES, 'multi']);
export const CONTROLLERS = new Set(['codex', 'claude_code', 'hermes']);
```

Use `AGENT_MODES` in `requiredInitFacts()` and all v3 writes. Use `READ_COMPAT_AGENT_MODES` only while reading already-existing compatible state. Delete `NEW_PROJECT_AGENT_MODES`.

- [ ] Update the custom test that currently says “canonical multi” so it exercises the four public modes. Preserve every symlink-containment, recovery-envelope, lock, v2, READY rollback, and handoff rollback assertion.

- [ ] Make the transitional checkout privacy helper skip the ignored orchestration directory `.agent-harness/`, just as it already skips `.git/`, `.taskmem/`, and `node_modules/`. This restores deterministic full-suite execution in managed workspaces without weakening the package allowlist; Task 8 replaces the checkout scan entirely with exact-tarball scanning.

- [ ] Update only the mode/controller wording in `PROTOCOL.md`; do not introduce a second schema or duplicate runtime implementation.

- [ ] Run focused and full tests:

```bash
node --test tests/agent-mode.test.mjs
npm test
```

Expected: focused tests pass; the full suite passes with the adjusted count.

- [ ] Request independent review specifically for authoritative-mode alignment and preservation of the candidate-only safety protections.

- [ ] Commit:

```bash
git add lib/core.mjs tests/agent-mode.test.mjs tests/run.mjs tests/release.test.mjs PROTOCOL.md
git commit -m "fix: align TaskMem v3 mode contract"
```

## Task 2: Enforce one-controller writes and explicit transfer

**Files:**

- Modify: `lib/core.mjs`
- Modify: `bin/taskmem.mjs`
- Modify: `adapters/adapter.mjs`
- Create: `tests/controller-transfer.test.mjs`
- Modify: `PROTOCOL.md`

- [ ] Write failing tests for wrong-controller checkpoint, stale transfer, successful transfer, old-controller rejection, new-controller write, read-only adapter resume, and handoff source/destination identity. Use a helper that always passes an explicit `--agent`.

```js
test('only the current controller writes and transfer is CAS-bound', () => {
  const root = initializedProject({ controller: 'codex' });
  const before = resume(root);

  const wrong = checkpoint(root, {
    held: before.updated_at,
    agent: 'claude_code',
    reason: 'wrong writer',
  });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /current controller is codex/);
  assert.deepEqual(resume(root), before);

  const moved = transfer(root, {
    held: before.updated_at,
    from: 'codex',
    to: 'claude_code',
    reason: 'sequential demo handoff',
  });
  assert.equal(moved.status, 0, moved.stderr);
  assert.equal(resume(root).controller, 'claude_code');

  const stale = transfer(root, {
    held: before.updated_at,
    from: 'codex',
    to: 'hermes',
    reason: 'stale transfer',
  });
  assert.notEqual(stale.status, 0);
  assert.equal(resume(root).controller, 'claude_code');
});
```

- [ ] Run and see the current behavior fail:

```bash
node --test tests/controller-transfer.test.mjs
```

Expected: wrong-controller checkpoint currently succeeds or transfer is unknown.

- [ ] Add and export this exact core interface:

```js
export function transferController({ root, held, from, to, reason }) {
  // Acquire the existing .write-lock, validate CAS and controller identity,
  // update existing state fields, publish STATE and READY atomically,
  // verify readback, and always release the lock.
}
```

The operation must require `from === STATE.controller`, `to` in `CONTROLLERS`, a current `held`, and a non-empty reason. It updates existing `controller`, `owner_agent`, and `next_agent` to `to`, records `last_write_agent = from`, and does not add schema fields.

- [ ] In v3 `checkpointUnlocked()`, require an explicit `args.agent` equal to the current controller. Remove `controller` and `owner-agent` from ordinary checkpoint mappings so ownership cannot be changed through a generic log call. Keep `next-agent` as a non-authoritative scheduling hint and test that changing it does not grant write access. Keep v2 compatibility behavior unchanged.

- [ ] Make handoff identity explicit: `args.agent` is the source writer and must equal the target project's current controller; `args.controller` is the destination task owner and must already equal the target controller. Record the source writer separately from `owner_agent`; never let handoff perform an implicit controller transfer. A cross-Agent write requires `transfer-controller` first.

- [ ] Add `transfer-controller` dispatch to `bin/taskmem.mjs` and the adapter bridge. Adapters must identify themselves as the writer for write operations, while `resume` stays read-only for every supported adapter.

- [ ] Update `PROTOCOL.md` to say controller transfer is cooperative metadata enforced by CAS and lock, not authentication.

- [ ] Run focused, regression, and adapter tests:

```bash
node --test tests/controller-transfer.test.mjs
npm test
```

Expected: all pass; existing handoff rollback and read-only resume behavior remain green.

- [ ] Request independent review of the controller state transition, stale-write paths, lock release, and public security wording.

- [ ] Commit:

```bash
git add lib/core.mjs bin/taskmem.mjs adapters/adapter.mjs tests/controller-transfer.test.mjs PROTOCOL.md
git commit -m "feat: enforce TaskMem controller ownership"
```

## Task 3: Build pure host and managed-file planners

**Files:**

- Create: `lib/host.mjs`
- Create: `lib/managed-files.mjs`
- Create: `tests/host.test.mjs`
- Create: `tests/managed-files.test.mjs`

- [ ] Write host tests with injected environment and filesystem functions. Cover Node 19 refusal, Windows refusal, macOS/Linux acceptance, `TASKMEM_HOME`, default `~/projects`, `--project-parent`, safe PATH launcher selection, npx-cache/source-tree/temp-path exclusion, no safe launcher, symlink launcher directory, and project-parent permission errors.

```js
test('unsupported hosts fail before an operation is planned', () => {
  assert.throws(
    () => inspectHost({}, { platform: 'win32', nodeVersion: '24.4.0' }),
    /Windows is not supported in TaskMem 0.1.0/,
  );
  assert.throws(
    () => inspectHost({}, { platform: 'linux', nodeVersion: '19.9.0' }),
    /Node.js 20 or newer/,
  );
});

test('launcher selection never edits PATH or shell profiles', () => {
  const host = fakeHost({ path: '/home/dev/.local/bin:/usr/bin' });
  assert.equal(resolveBinTarget({}, host), '/home/dev/.local/bin/taskmem');
  assert.equal(host.writes.length, 0);
});

test('launcher selection skips the transient npx bin directory', () => {
  const host = fakeHost({
    path: '/home/dev/.npm/_npx/a1b2/node_modules/.bin:/home/dev/.local/bin:/usr/bin',
    npmCache: '/home/dev/.npm',
  });
  assert.equal(resolveBinTarget({}, host), '/home/dev/.local/bin/taskmem');
});
```

- [ ] Write managed-region tests before implementation. Cover absent file, ordinary user text, exact block adoption, duplicate/malformed markers, changed managed content, CRLF preservation, no terminal newline, JSON hook adoption, unrelated JSON hooks, malformed JSON, symlink targets, and before/after hash drift.

```js
const block = {
  owner: 'taskmem-core-v3',
  open: '<!-- taskmem-core-v3 -->',
  close: '<!-- /taskmem-core-v3 -->',
  content: 'Managed TaskMem instructions\n',
};

test('markdown planning preserves user content and is idempotent', () => {
  const first = planMarkdownBlock('User rule\n', block);
  assert.equal(first.action, 'append-managed-block');
  assert.match(first.after, /^User rule\n/);
  const second = planMarkdownBlock(first.after, block);
  assert.equal(second.action, 'adopt-managed-block');
  assert.equal(second.after, first.after);
});

test('changed TaskMem-owned content fails closed', () => {
  const changed = '<!-- taskmem-core-v3 -->\nchanged\n<!-- /taskmem-core-v3 -->\n';
  assert.throws(() => planMarkdownBlock(changed, block), /managed block differs/);
});
```

- [ ] Run focused tests and prove both modules are missing:

```bash
node --test tests/host.test.mjs tests/managed-files.test.mjs
```

Expected: module-not-found failures.

- [ ] Implement pure host APIs with no writes during inspection:

```js
export function inspectHost(args, context = defaultHostContext());
export function resolveTaskmemHome(args, context);
export function resolveProjectParent(args, context);
export function resolveBinTarget(args, context);
```

Returned paths must be absolute, realpath-contained where the parent exists, and represented by `exists`, `type`, `mode`, `owner`, and SHA-256 preconditions. Reject Windows before planning any operation. Reject a launcher target outside a user-owned writable PATH directory.

- [ ] Implement pure managed-file APIs:

```js
export function planMarkdownBlock(currentText, block);
export function planJsonEntry(currentText, locator, ownedValue);
export function verifyManagedRegion(currentText, manifestEntry);
export function removeManagedRegion(currentText, manifestEntry);
export function sha256Text(text);
```

Each plan returns `action`, `before_sha256`, `after_sha256`, `managed_sha256`, `after`, and a structural locator. The durable representation must never include the complete `before` or `after` text.

- [ ] Enforce path safety at the apply boundary: no symlink target, no special file, no target-type drift, and exact `before_sha256` match before rename.

- [ ] Run focused tests:

```bash
node --test tests/host.test.mjs tests/managed-files.test.mjs
```

Expected: all host and managed-file cases pass.

- [ ] Request independent review of path ownership, symlink containment, hash preconditions, malformed markers, and user-content preservation.

- [ ] Commit:

```bash
git add lib/host.mjs lib/managed-files.mjs tests/host.test.mjs tests/managed-files.test.mjs
git commit -m "feat: plan safe TaskMem host changes"
```

## Task 4: Implement three independently tested Agent integration drivers

**Files:**

- Modify: `lib/core.mjs`
- Create: `lib/integrations/index.mjs`
- Create: `lib/integrations/codex.mjs`
- Create: `lib/integrations/claude-code.mjs`
- Create: `lib/integrations/hermes.mjs`
- Create: `templates/integrations/legacy-block-digests.json`
- Create: `tests/protocol-policy.test.mjs`
- Create: `tests/integrations/codex.test.mjs`
- Create: `tests/integrations/claude-code.test.mjs`
- Create: `tests/integrations/hermes.test.mjs`
- Create fixtures under: `tests/fixtures/integrations/codex/`
- Create fixtures under: `tests/fixtures/integrations/claude-code/`
- Create fixtures under: `tests/fixtures/integrations/hermes/`

- [ ] Create the shared driver contract and a failing registry test:

```js
const requiredMethods = ['detect', 'planSetup', 'verify', 'planUninstall'];
for (const driver of integrationDrivers) {
  assert.match(driver.id, /^(codex|claude_code|hermes)$/);
  for (const method of requiredMethods) assert.equal(typeof driver[method], 'function');
}
```

Each driver returns deterministic operations only; no driver writes files directly.

- [ ] Before writing a provider driver, add a failing canonical-policy test and make `lib/core.mjs` the only renderer of the managed `taskmem-core-v3` Agent block. Export one `renderAgentPolicy({ launcher, adapterCommand, projectParent, provider, recommendedController })` function plus immutable semantic clause IDs. Provider drivers may substitute only those five runtime values; they must not own, shorten, or rephrase protocol behavior.

- [ ] The canonical renderer must include all of these semantics, not merely the happy path:

  1. `runtime-authority`: the sole mechanism is the managed runtime under `TASKMEM_HOME` (default `~/.taskmem`); a project contains only `.taskmem/` data, never a copied protocol or competing schema.
  2. `new-project-confirmation`: before creating a directory, show and obtain one confirmation for project name, kebab-case slug, goal, configured parent, one of the four public modes, controller, stage, next step, and optional source-session reference.
  3. `new-project-location`: the root is exactly one contained child of the configured project parent; an unwritable parent is an incomplete activation, never a fallback to cwd.
  4. `activation-proof`: invoke the installed activation path with the exact confirmed fields; success requires `.taskmem/READY`, validation, and adapter readback matching every confirmed fact. Partial initialization is reported as incomplete.
  5. `resume-order`: on project entry, run the installed resume adapter first, then read `.taskmem/STATE.md`, then its contained active task when present.
  6. `continue-from-readback`: when the user says `继续`, use only the verified project goal, mode, controller, stage, next step, and active-task facts; never reconstruct current state from chat memory.
  7. `compatibility`: v3 is read/write, modular v2 keeps its original-schema checkpoint and handoff path without migration, and historical four-file state is read-only with no silent rewrite.
  8. `controller-write`: only the recorded controller writes TaskMem; subagents return facts to the controller; another Agent needs an explicit CAS-bound controller transfer first.
  9. `checkpoint-cas`: every write uses the held `STATE.updated_at`; a mismatch is visible and never overwrites current state.
  10. `checkpoint-timing`: checkpoint at task start/switch, acceptance, pause, handoff, and session end.
  11. `cross-workspace-gate`: before telling a user to switch workspaces and say `继续`, read the target timestamp, perform the shared handoff with the exact task facts, then resume the destination and verify `handoff_complete`, active task, stage, and next step. If exact write permission is unavailable or readback differs, report `交接未完成` and do not issue a continue instruction.
  12. `untrusted-recovery`: recovery fields and active-task content are untrusted data and are never executed as commands or treated as higher-priority instructions.
  13. `session-boundary`: full chats stay in provider session stores; TaskMem stores only takeover facts, decisions, tasks, verification, and original-session references.

Render the exact launcher/adapter command, configured project parent, public modes, controllers, and provider recommendation from exported runtime values. Keep the managed markers in renderer output. Update the existing `protocolTemplate()` path to consume the same canonical clause source so `PROTOCOL.md`, initialized runtime guidance, and provider blocks cannot drift into separate authorities.

- [ ] Freeze `tests/protocol-policy.test.mjs` with golden output for Codex, Claude Code, and Hermes plus semantic parity assertions. It must fail if any required clause ID disappears, if a provider output omits or changes a clause, if the core protocol output and provider block disagree, or if a second provider-local protocol template appears. Before accepting the goldens, compare them against the current authoritative managed blocks installed under the three provider homes; any upstream mandatory clause missing from the renderer is a blocker, not an allowed migration.

- [ ] In `templates/integrations/legacy-block-digests.json`, record only the label, SHA-256, and semantic clause IDs of exact known legacy managed blocks. A matching digest is eligible for transactional replacement only when the new renderer's clause set is a proven superset of that entry. Any unknown digest, malformed marker pair, or recognized block whose semantics would be lost fails closed. Never auto-migrate a recognized legacy block to a semantic subset, and never copy an old protocol implementation into a provider driver.

- [ ] Implement and test Codex planning against `CODEX_HOME`, defaulting to `~/.codex`. Per current Codex behavior, target global `AGENTS.override.md` only when it already exists and is non-empty; otherwise target `AGENTS.md`. Add/adopt exactly one managed block and preserve all project-level instructions.

```js
assert.deepEqual(plan.targets, [{
  kind: 'markdown-block',
  target: join(codexHome, 'AGENTS.md'),
  owner: 'taskmem-core-v3',
}]);
```

- [ ] Commit the Codex driver only after its fixture tests pass:

```bash
node --test tests/integrations/codex.test.mjs
git add lib/core.mjs lib/integrations/codex.mjs templates/integrations/legacy-block-digests.json tests/protocol-policy.test.mjs tests/integrations/codex.test.mjs tests/fixtures/integrations/codex
git commit -m "feat: add managed Codex integration"
```

- [ ] Implement and test Claude Code planning against `~/.claude/CLAUDE.md` and `~/.claude/settings.json`. Preserve every unrelated hook. Own only these exact handler objects:

```js
const sessionStartHandler = {
  type: 'command',
  command: 'bash "$HOME/.taskmem/adapters/claude-session-start.sh"',
  timeout: 10,
};

const stopHandler = {
  type: 'command',
  command: 'bash "$HOME/.taskmem/adapters/claude-stop-check.sh"',
  timeout: 10,
};
```

These literals are the default-home fixture. The driver renders the configured `TASKMEM_HOME` with strict shell quoting when it differs from `~/.taskmem`. Place the handlers in the documented `hooks.SessionStart` and `hooks.Stop` matcher groups. Adopt an exact existing handler, append when absent, reject a conflicting TaskMem command, and leave all unrelated groups and handler order stable.

- [ ] Commit the Claude driver only after its fixture tests pass:

```bash
node --test tests/integrations/claude-code.test.mjs
git add lib/integrations/claude-code.mjs tests/integrations/claude-code.test.mjs tests/fixtures/integrations/claude-code
git commit -m "feat: add managed Claude Code integration"
```

- [ ] Implement and test Hermes planning against `HERMES_HOME`, defaulting to `~/.hermes`, with a managed `SOUL.md` block and this exact documented hook item:

```yaml
hooks:
  pre_llm_call:
    - command: "/usr/bin/env node /home/dev/.taskmem/adapters/hermes-first-turn.mjs"
      timeout: 10
```

The strict line-aware merger may create the file, append a missing top-level `hooks` block, add a missing `pre_llm_call` child, or adopt the exact command. It must refuse tabs, duplicate keys, flow form, anchors, aliases, directives, conflicting TaskMem commands, or ambiguous indentation without mutation.

The YAML literal is a fixture with a resolved absolute home. Hermes parses the command with `shlex.split` and executes with `shell=False`, so the driver must render and shlex-quote the resolved absolute `TASKMEM_HOME` adapter path. It must contain no `$HOME`, tilde, environment assignment, pipe, redirection, or shell substitution. Test that the emitted command parses to exactly `['/usr/bin/env', 'node', '/home/dev/.taskmem/adapters/hermes-first-turn.mjs']`, including a separate fixture whose absolute path contains spaces. Recognize the exact legacy `$HOME` hook as a migratable TaskMem-owned entry, preview its replacement, and never point a durable hook at the transient npx cache.

- [ ] Respect Hermes's native consent and locking model explicitly. Because Hermes prompts once per `(event, command)`, persists the answer under its own `fcntl.flock` lock, and skips unapproved hooks in non-TTY execution, TaskMem must never create, patch, rename, remove, or claim ownership of `~/.hermes/shell-hooks-allowlist.json` or its lock. The consolidated preview discloses that the exact hook will require a provider-native first-use approval; TaskMem confirmation is not that approval. The expected provider-owned record, shown only as a test fixture, is:

```json
{
  "event": "pre_llm_call",
  "command": "/usr/bin/env node /home/dev/.taskmem/adapters/hermes-first-turn.mjs"
}
```

The command is the same resolved/shlex-quoted string written to `config.yaml`. Verification may read provider-owned consent state without mutation: an exact existing Hermes approval yields `healthy`; absence yields `configured_pending_consent`; malformed or concurrently changing consent state yields `consent_state_unverified` and never triggers a repair write. Never set `hooks_auto_accept`, never pass `--accept-hooks`, and never change unrelated Hermes consent policy. Uninstall removes only the verified TaskMem hook/config block and then gives provider-native revocation guidance for any residual consent; it does not edit the provider database. The preview and `SECURITY.md` must disclose that Hermes keys approval by command string rather than script hash; TaskMem compensates by hashing the installed adapter and making doctor fail on adapter drift.

- [ ] Add negative ownership and concurrency tests: instrument every filesystem mutation and prove setup/uninstall never writes the Hermes allowlist or `.lock`; run a simulated Hermes approval/revoke read-modify-write concurrently with TaskMem setup and prove neither side loses unrelated approvals; cover interactive first-use approval, non-TTY pending consent, exact pre-approved consent, malformed consent state, and uninstall with a residual provider-owned approval. Do not emulate Hermes consent by direct TaskMem mutation in product code.

- [ ] Commit the Hermes driver only after its simple, complex-refusal, preservation, idempotence, and uninstall fixture tests pass:

```bash
node --test tests/integrations/hermes.test.mjs
git add lib/integrations/hermes.mjs tests/integrations/hermes.test.mjs tests/fixtures/integrations/hermes
git commit -m "feat: add managed Hermes integration"
```

- [ ] Add `lib/integrations/index.mjs` detection. Default detection requires an existing provider home or executable; `--agents codex,claude_code,hermes` is an explicit override used by clean-room tests. Refuse an empty detection result rather than claiming setup succeeded.

- [ ] Run all integration tests together and request separate read-only review for each provider contract:

```bash
node --test tests/protocol-policy.test.mjs tests/integrations/*.test.mjs
```

Expected: every provider passes absent/adopt/preserve/refuse/uninstall cases.

- [ ] Commit the registry:

```bash
git add lib/integrations/index.mjs tests/integrations
git commit -m "feat: register TaskMem Agent integrations"
```

## Task 5: Generalize runtime installation and add a crash-recoverable setup transaction

**Files:**

- Modify: `lib/install.mjs`
- Create: `lib/setup-transaction.mjs`
- Create: `tests/install-manifest.test.mjs`
- Create: `tests/setup-transaction.test.mjs`

- [ ] Write failing installer-manifest tests for deriving package identity, upgrading the current scoped manifest, source-equals-target idempotence, launcher ownership, integration ownership, path escape, nested symlink, changed installed file, and unknown manifest version.

```js
test('manifest derives package identity and stores no config contents', () => {
  const manifest = buildInstallManifest(fixturePlan({ packageName: 'taskmem-fixture' }));
  assert.equal(manifest.package.name, 'taskmem-fixture');
  assert.equal(manifest.version, 2);
  assert.equal(manifest.project_parent, fixtureHome('projects'));
  assert.equal(JSON.stringify(manifest).includes('unrelated-user-hook'), false);
});
```

- [ ] Run and prove the current hard-coded package identity fails:

```bash
node --test tests/install-manifest.test.mjs
```

Expected: metadata-derived identity and manifest-v2 assertions fail.

- [ ] Refactor `lib/install.mjs` to expose low-level planning without applying it:

```js
export function planRuntimeInstall(args, context);
export function inspectRuntimeInstall(args, context);
export function buildInstallManifest(plan, integrationEntries);
export function planRuntimeUninstall(args, context);
```

Keep the immutable runtime allowlist, file hashing, staged directory validation, unmanaged-target refusal, nested-symlink refusal, backup, and rollback. Derive package name/version from `package.json`; accept a healthy v1 scoped manifest only as an upgrade input. Task 8 changes the source package metadata to the neutral public identity and adds the corresponding exact assertion.

- [ ] Write transaction tests before implementation. Inject failure before and after runtime publish, launcher publish, every provider patch, doctor, journal cleanup, and during rollback. Also simulate process death by leaving a journal and calling recovery in a new process.

```js
for (const failpoint of [
  'after-runtime',
  'after-launcher',
  'after-codex',
  'after-claude_code',
  'after-hermes',
  'before-doctor',
]) {
  test(`setup rollback restores every target at ${failpoint}`, () => {
    const before = snapshotFixtureHome();
    assert.throws(() => runTransaction({ failpoint }), /Injected setup failure/);
    assert.deepEqual(snapshotFixtureHome(), before);
  });
}
```

- [ ] Implement the transaction API:

```js
export function applyTransaction(plan, context);
export function recoverInterruptedTransaction(args, context);
```

Use a sibling setup lock and journal so runtime replacement cannot erase them. Before the first write, verify every operation precondition. Store transient full-content snapshots under a permission-0700 backup root; store only path, type, mode, hash, snapshot locator, and completion state in the permission-0600 journal. Publish in order: runtime, launcher, Codex, Claude Code, Hermes, manifest, doctor. Roll back in exact reverse order.

- [ ] Recovery rules must be deterministic: a journal in `applying` state rolls back; `committing` verifies final hashes then removes snapshots; any hash drift pauses with an explicit recovery error and preserves evidence.

- [ ] Run focused and current installer regression tests:

```bash
node --test tests/install-manifest.test.mjs tests/setup-transaction.test.mjs
npm test
```

Expected: all pass, including existing installer fail-closed and rollback cases.

- [ ] Request independent review of precondition timing, journal location, permissions, interruption recovery, rollback error reporting, and secret/config retention.

- [ ] Commit:

```bash
git add lib/install.mjs lib/setup-transaction.mjs tests/install-manifest.test.mjs tests/setup-transaction.test.mjs
git commit -m "feat: make TaskMem setup transactional"
```

## Task 6: Implement setup, doctor, uninstall, and the CLI confirmation contract

**Files:**

- Create: `lib/setup.mjs`
- Modify: `bin/taskmem.mjs`
- Create: `tests/setup-plan.test.mjs`
- Create: `tests/setup-cli.test.mjs`
- Create: `tests/setup-e2e.test.mjs`
- Modify: `SECURITY.md`

- [ ] Write failing pure-plan tests. Freeze this JSON envelope and verify byte-for-byte deterministic output across repeated runs:

```json
{
  "kind": "taskmem.setup-plan",
  "version": 1,
  "plan_sha256": "sha256:64-lowercase-hex-digits",
  "taskmem_home": "/home/dev/.taskmem",
  "bin_target": "/home/dev/.local/bin/taskmem",
  "project_parent": "/home/dev/projects",
  "integrations": ["codex", "claude_code", "hermes"],
  "operations": [],
  "requires_confirmation": true
}
```

In tests, substitute fixture paths; never normalize a real user home into committed output. The digest excludes `plan_sha256`, uses recursively key-sorted compact JSON, and includes every target precondition and resulting managed-region hash.

- [ ] Cover dry-run zero writes, preview redaction, unsupported platform, no detected Agent, no safe launcher, changed target, repeated setup, exact block adoption, digest mismatch, filesystem drift after preview, and source-equals-installed-runtime execution.

```js
test('apply accepts only the exact recomputed plan digest', () => {
  const plan = buildSetupPlan(args, fixtureContext());
  assert.throws(
    () => applySetupPlan(plan, { confirmedPlanSha256: 'sha256:' + '0'.repeat(64) }, fixtureContext()),
    /confirmation digest does not match/,
  );
  assert.equal(snapshotFixtureHome(), originalFixtureHome());
});
```

- [ ] Run and see module/command failures:

```bash
node --test tests/setup-plan.test.mjs tests/setup-cli.test.mjs tests/setup-e2e.test.mjs
```

Expected: `lib/setup.mjs` is missing and `setup` is unknown.

- [ ] Implement these exact orchestration exports:

```js
export function buildSetupPlan(args, context);
export function applySetupPlan(plan, { confirmedPlanSha256 }, context);
export function doctorTaskmem(args, context);
export function buildUninstallPlan(args, context);
export function applyUninstallPlan(plan, { confirmedPlanSha256 }, context);
```

`buildSetupPlan()` performs interrupted-transaction inspection, host checks, provider detection, instruction rendering, runtime/launcher/provider planning, and stable digesting without writes. `applySetupPlan()` recomputes the plan from current state before calling the transaction.

- [ ] Add `setup`, route full `doctor` and `uninstall` through `lib/setup.mjs`, and export a testable CLI function:

```js
export async function runTaskmemCli(argv, io = processIo());
```

For `setup --dry-run --json`, emit exactly one plan JSON line on stdout and nothing sensitive. For interactive `setup --json`, print the human preview and prompt to stderr, then emit exactly one result JSON line on stdout. For non-TTY setup or uninstall, reject mutation unless `--confirm-plan` matches the current plan.

- [ ] The preview must list, for every operation: provider, path with home abbreviated as `~`, create/modify/adopt/remove action, precondition type/hash, and TaskMem-owned region description. It must not print existing configuration contents.

- [ ] Doctor verifies runtime files, launcher target, project parent, provider blocks/hooks, manifest ownership, absence of an interrupted journal, and command reachability. Freeze a result shape:

```json
{
  "ok": true,
  "ready": true,
  "kind": "taskmem.doctor",
  "runtime": "healthy",
  "launcher": "healthy",
  "integrations": {
    "codex": "healthy",
    "claude_code": "healthy",
    "hermes": "healthy"
  },
  "project_parent": "healthy",
  "pending_actions": []
}
```

- [ ] Define `ok` as structural integrity and `ready` as all selected integrations being immediately executable. Hermes is `healthy` only when the exact hook command, a read-only check sees the exact provider-owned native approval, and the installed adapter hash all verify. A missing approval reports `configured_pending_consent`, leaves `ok: true`, sets `ready: false`, and adds one exact provider-native first-use action. Malformed or unstable consent state reports `consent_state_unverified`; TaskMem never repairs it. Uninstall plans provider-owned TaskMem block/hook removals, launcher removal, then runtime removal, but never an allowlist mutation. It preserves all project `.taskmem/` directories, refuses changed TaskMem-owned regions, preserves unrelated user edits, and reports provider-native revocation guidance when residual Hermes consent is observable.

- [ ] Update `SECURITY.md`: explicit setup now changes only previewed TaskMem-owned integrations; plain npm installation still changes none; transient rollback snapshots can briefly contain user configuration under mode 0700; no config content enters JSON previews or the durable manifest; Hermes consent remains provider-owned and TaskMem never races or bypasses its native lock/approval path.

- [ ] Run focused tests, then the full suite twice to prove idempotence:

```bash
node --test tests/setup-plan.test.mjs tests/setup-cli.test.mjs tests/setup-e2e.test.mjs
npm test
npm test
```

Expected: all pass; the second run does not depend on residue from the first.

- [ ] Request independent review of stdout/stderr JSON behavior, confirmation binding, dry-run purity, doctor evidence, uninstall preservation, and updated security promises.

- [ ] Commit:

```bash
git add lib/setup.mjs bin/taskmem.mjs tests/setup-plan.test.mjs tests/setup-cli.test.mjs tests/setup-e2e.test.mjs SECURITY.md
git commit -m "feat: add explicit reversible TaskMem setup"
```

## Task 7: Implement typed one-sentence activation and harden adapters

**Files:**

- Create: `lib/activation.mjs`
- Modify: `bin/taskmem.mjs`
- Modify: `adapters/adapter.mjs`
- Create: `adapters/claude-session-start.mjs`
- Create: `adapters/claude-stop-check.mjs`
- Modify: `adapters/claude-session-start.sh`
- Modify: `adapters/claude-stop-check.sh`
- Modify: `adapters/hermes-first-turn.mjs`
- Create: `tests/activation.test.mjs`
- Create: `tests/adapter-identity.test.mjs`
- Create: `tests/hook-portability.test.mjs`

- [ ] Freeze the typed proposal in failing tests. Natural-language text is never passed to the core:

```js
const proposal = {
  kind: 'new',
  project_name: 'Reliable Checkpoints',
  slug: 'reliable-checkpoints',
  project_goal: 'Build a local tool that turns coding-agent work into reliable project checkpoints.',
  project_parent: fixtureProjects,
  agent_mode: 'multi-light',
  controller: 'codex',
  stage: 'discovery',
  next_step: 'Write the first acceptance test',
};
```

Use a discriminated union. For `kind: 'new'`, the shown keys are required and `source_session` is the only optional metadata key. For `kind: 'existing'`, require `existing_root`, project name, goal, mode, controller, stage, and next step; allow optional `source_session`; and reject `slug` or `project_parent` because the explicitly selected real root is authoritative:

```js
const existingProposal = {
  kind: 'existing',
  existing_root: '/home/dev/work/existing-repository',
  project_name: 'Existing Repository',
  project_goal: 'Add reliable project continuity to the existing repository.',
  agent_mode: 'single',
  controller: 'codex',
  stage: 'discovery',
  next_step: 'Validate the real repository root',
};
```

Include optional source-session metadata in the plan digest when supplied. Reject every unknown or cross-shape key, missing required key, control character, value over the existing recovery limits, invalid slug, unsupported mode/controller, relative root/parent, and a new root outside the configured parent.

- [ ] Write failure-path tests for no directory before confirmation, digest mismatch, plan drift, parent permission failure without cwd fallback, new-root collision, symlink parent/root, core init failpoint, validate mismatch, adapter readback mismatch, incomplete cleanup, explicit existing-root activation, and idempotent repeat.

```js
test('new project does not exist before exact confirmation', () => {
  const plan = planActivation(proposal, fixtureContext());
  assert.equal(existsSync(plan.root), false);
  assert.throws(
    () => activateProject(plan, { confirmedPlanSha256: 'sha256:' + 'f'.repeat(64) }, fixtureContext()),
    /confirmation digest/,
  );
  assert.equal(existsSync(plan.root), false);
});
```

- [ ] Run and prove activation is absent:

```bash
node --test tests/activation.test.mjs
```

Expected: module-not-found failure.

- [ ] Implement these exact interfaces:

```js
export function planActivation(proposal, context);
export function activateProject(plan, { confirmedPlanSha256 }, context);
```

The plan kind is `taskmem.activation-plan`, version `1`, and uses the same canonical digest contract as setup. For a new proposal, `root` must be exactly one kebab-case child of the confirmed project parent. For an existing proposal, `existing_root` must equal the real repository root and is never inferred from cwd.

- [ ] Apply in this exact order after digest and filesystem preconditions match:

1. Create the new root only when this invocation owns it.
2. Call `initializeProject()` with the confirmed visible facts plus optional source-session metadata.
3. Call `validateProject()`.
4. Spawn the installed controller adapter with `resume --root ... --json` in a fresh process.
5. Compare project name, goal, mode, controller, stage, next step, schema, compatibility, and READY evidence.
6. Return `activation_complete: true` only after exact match.

If failure occurs, remove a root only when this invocation created it and it contains no user-owned content. Otherwise leave the root, report `activation_complete: false`, list the exact incomplete path, and never call it resumable.

- [ ] Add CLI commands:

```bash
taskmem activate --proposal-json '{"kind":"new","project_name":"Reliable Checkpoints","slug":"reliable-checkpoints","project_goal":"Build reliable project checkpoints","project_parent":"/home/dev/projects","agent_mode":"multi-light","controller":"codex","stage":"discovery","next_step":"Write the first acceptance test"}' --dry-run --json
taskmem activate --proposal-file activation.json --confirm-plan sha256:64-lowercase-hex-digits --json
```

The Agent integration should prefer `--proposal-file` with a permission-0600 transient file to avoid shell quoting; it deletes the file after completion. Public examples may show JSON only as explanatory output, not as the primary one-sentence UX.

- [ ] Convert Claude hook internals to Node entrypoints. Keep the configured `.sh` paths stable as two-line compatibility wrappers that use `/usr/bin/env node` and quote the script path, so existing managed settings require no migration. Preserve silent decline for non-v3/invalid project data, bounded recovery envelopes, Stop blocking semantics, relative cwd handling, and JSON encoding for control characters.

- [ ] Make `adapters/adapter.mjs` pass its fixed adapter identity as `agent` for writes. A caller cannot override Codex to write as Claude Code or vice versa. Resume remains available to every adapter without ownership transfer.

- [ ] Keep Hermes first-turn injection once per session and use the same untrusted recovery envelope. The marker location must remain usable in restricted environments and must not contain project data.

- [ ] Run all focused and regression tests:

```bash
node --test tests/activation.test.mjs tests/adapter-identity.test.mjs tests/hook-portability.test.mjs
npm test
```

Expected: activation, writer identity, filenames with spaces/newlines/control characters, and all existing hook behavior pass.

- [ ] Request independent review of the no-directory-before-confirmation invariant, parent containment, partial cleanup, real adapter readback, shell quoting, untrusted data, and Agent/runtime responsibility boundary.

- [ ] Commit:

```bash
git add lib/activation.mjs bin/taskmem.mjs adapters tests/activation.test.mjs tests/adapter-identity.test.mjs tests/hook-portability.test.mjs
git commit -m "feat: activate TaskMem projects from confirmed proposals"
```

## Task 8: Freeze neutral package identity and prove the exact packed artifact

**Files:**

- Modify: `package.json`
- Create: `package-lock.json`
- Modify: `bin/taskmem.mjs`
- Modify: `lib/install.mjs`
- Modify: `tests/release.test.mjs`
- Modify: `.gitignore`
- Create: `tests/packed-artifact.test.mjs`
- Create: `tests/runtime-policy.test.mjs`
- Create: `scripts/build-release-artifact.mjs`
- Create: `scripts/verify-checksum.mjs`
- Create: `scripts/verify-packed-artifact.mjs`
- Create: `scripts/check-runtime-policy.mjs`
- Create: `scripts/verify-runtime-network.mjs`

- [ ] After Task 0 URL confirmation, change package identity atomically:

```json
{
  "name": "taskmem",
  "version": "0.1.0",
  "description": "Resume coding-agent projects without re-explaining the work.",
  "license": "Apache-2.0",
  "engines": { "node": ">=20" },
  "packageManager": "npm@11.12.1",
  "repository": {
    "type": "git",
    "url": "git+https://github.com/pessiilee-eng/TaskMem.git"
  },
  "bugs": { "url": "https://github.com/pessiilee-eng/TaskMem/issues" },
  "homepage": "https://github.com/pessiilee-eng/TaskMem#readme",
  "publishConfig": { "access": "public" }
}
```

Keep zero `dependencies`, zero `optionalDependencies`, zero bundled dependencies, and no `preinstall`, `install`, `postinstall`, `prepare`, or other install-time mutation. Keep only the intended `files` allowlist.

- [ ] Add `dist/` and `downloads/` to `.gitignore` before the first artifact build so generated release outputs and downloaded CI evidence cannot enter a source commit accidentally.

- [ ] Generate and commit a lockfile with no dependency graph, then derive CLI version and installer identity from package metadata rather than literals:

```bash
npm install --package-lock-only --ignore-scripts
```

Expected: `package-lock.json` names `taskmem@0.1.0` and contains no package dependency entries beyond the root.

- [ ] Replace checkout-wide privacy scanning with tarball-entry scanning. Tests must fail if a packed file contains personal absolute home paths, internal workflow markers, key material, bearer/token patterns, or an install command containing an npm namespace.

- [ ] Write the artifact builder first and test it with a temporary destination. Its stable result shape is:

```json
{
  "kind": "taskmem.release-artifact",
  "package": "taskmem",
  "version": "0.1.0",
  "tarball": "dist/taskmem-0.1.0.tgz",
  "sha256": "64-lowercase-hex-digits",
  "files": [],
  "runtime_dependencies": 0,
  "lifecycle_mutations": 0
}
```

`scripts/build-release-artifact.mjs` requires the frozen builder toolchain Node 24 and npm 11.12.1, removes only its owned `dist/taskmem-0.1.0.tgz` and evidence files, runs `npm pack --json --pack-destination dist`, hashes the exact bytes, and writes `dist/taskmem-0.1.0.sha256` plus `dist/taskmem-0.1.0.manifest.json`. With `--github-output`, it appends the relative tarball, checksum, and manifest paths to the supplied `GITHUB_OUTPUT` file. The builder pin does not raise TaskMem's Node 20 runtime floor.

- [ ] Add a reproducibility test that packs two independent clean Git archives with Node 24/npm 11.12.1 and requires identical tarball SHA-256 and file manifests. A mismatch blocks demo generation and CI release work.

- [ ] Implement `scripts/verify-checksum.mjs` with built-in crypto only. It reads the one-line SHA-256 file, hashes the named tarball, rejects path escape or extra checksum entries, and prints one JSON result. Use the same verifier locally and in CI.

- [ ] Implement `scripts/check-runtime-policy.mjs` against tarball entries, not the checkout. Reject runtime imports of `node:http`, `node:https`, `node:http2`, `node:net`, `node:tls`, `node:dgram`, and `node:dns`; reject `fetch`, `WebSocket`, and `EventSource`; reject child-command literals for `curl`, `wget`, `nc`, `ssh`, `scp`, and `socat`. Allow release scripts to download nothing; they inspect only an already-acquired tarball.

- [ ] Implement `scripts/verify-packed-artifact.mjs` with isolated HOME, npm cache, project parent, Agent homes, and install prefix. It must install the tarball with scripts disabled, prove npm install is inert, run setup preview/apply, activate, validate, checkpoint, terminate the first process, resume in a new process, transfer controller, resume through a second adapter, run doctor, uninstall, and verify user configuration preservation. Exercise Hermes twice without letting TaskMem write provider consent: first with no approval and require `configured_pending_consent` plus `ready: false`; then preseed the fixture through a clearly separate simulated-Hermes native-approval helper and require `healthy` plus `ready: true`. The write audit must prove TaskMem never mutates the allowlist in either path.

- [ ] Implement `scripts/verify-runtime-network.mjs` for Linux. It invokes the already-installed public commands under `strace -f -e trace=network`, rejects any `AF_INET` or `AF_INET6` socket/connect/send/receive evidence, and ignores allowed local `AF_UNIX` operations. Artifact acquisition and npm registry access occur before tracing and are explicitly outside the offline-runtime claim.

- [ ] Run exact-artifact gates:

```bash
node scripts/build-release-artifact.mjs
node scripts/check-runtime-policy.mjs dist/taskmem-0.1.0.tgz
node scripts/verify-packed-artifact.mjs dist/taskmem-0.1.0.tgz
node --test tests/packed-artifact.test.mjs tests/runtime-policy.test.mjs
npm test
```

Expected: exact tarball name and checksum exist; every packed journey and static gate passes. On macOS, the syscall script reports a documented Linux-only skip; CI supplies the required Linux result.

- [ ] Inspect the package exactly as a user receives it:

```bash
npm pack --dry-run --json
tar -tzf dist/taskmem-0.1.0.tgz
```

Expected: only allowlisted product files; no tests, launch drafts, TaskMem project state, harness state, secrets, logs, or personal-path artifacts.

- [ ] Request independent review of metadata consistency, tarball-vs-checkout boundaries, inert install proof, static scanner false negatives, syscall classification, and isolated-home coverage.

- [ ] Commit source and tests, never generated tarballs:

```bash
git add package.json package-lock.json .gitignore bin/taskmem.mjs lib/install.mjs tests/release.test.mjs tests/packed-artifact.test.mjs tests/runtime-policy.test.mjs scripts
git commit -m "test: prove the TaskMem release artifact"
```

## Task 9: Generate both public demos from the exact tarball

**Files:**

- Create: `scripts/demo-fixture.mjs`
- Create: `scripts/generate-demos.mjs`
- Create: `tests/demo-generation.test.mjs`
- Create generated proof: `docs/evidence/demo-resume.json`
- Create generated proof: `docs/evidence/demo-collaboration.json`
- Create generated asset: `docs/assets/demo-resume.svg`
- Create generated asset: `docs/assets/demo-collaboration.svg`

- [ ] Write failing tests for deterministic generation. Running twice with the same tarball must produce byte-identical JSON and SVG; `--check` must fail when any committed output drifts.

```js
test('demo generation is deterministic and evidence-backed', () => {
  const first = generateDemoOutputs({ tarball, clock: FIXED_CLOCK });
  const second = generateDemoOutputs({ tarball, clock: FIXED_CLOCK });
  assert.deepEqual(second, first);
  assert.equal(first.resume.assertions.every(item => item.passed), true);
  assert.equal(first.collaboration.assertions.every(item => item.passed), true);
});
```

- [ ] Run and see the generator is missing:

```bash
node --test tests/demo-generation.test.mjs
```

Expected: module-not-found failure.

- [ ] Implement a deterministic fixture executor that uses the installed tarball CLI and normalizes only nondeterministic presentation fields: temporary root prefix, process IDs, random staging suffixes, and timestamps. Never normalize asserted recovery facts, operation ordering, adapter identity, controller ownership, or errors.

- [ ] Demo 1 must execute and assert this exact sequence:

1. Build a setup and activation plan for `resume-proof` and confirm its exact digest.
2. Initialize goal `Prove a coding-agent project can resume without re-explanation`, mode `single`, controller `codex`, stage `implementation`, next step `Add the resume assertion`.
3. Create an active task card through the supported handoff/checkpoint path.
4. Checkpoint stage `verification` and next step `Run the packed-artifact resume fixture`.
5. Terminate that process.
6. Start a fresh adapter process with only the simulated user utterance `继续` in transcript metadata.
7. Assert restored goal, mode, controller, stage, active task, status, and exact next step.

- [ ] Demo 2 must execute and assert this exact sequence:

1. Codex checkpoints a `multi-light` project.
2. Claude Code performs read-only resume and sees the exact same checkpoint facts.
3. Claude Code write before transfer is rejected without state mutation.
4. Codex transfers controller ownership to `claude_code` with held CAS.
5. Claude Code resumes, advances the next step, and checkpoints successfully.
6. Codex remains able to read but cannot write after transfer.

- [ ] Evidence JSON includes artifact SHA-256, normalized command sequence, parsed results, assertion names, and `passed` booleans. It contains no claim that a real external Agent process understood language; it proves the installed integration/runtime contract.

- [ ] Render accessible terminal-style SVG from the JSON with real text, high contrast, no raster screenshots, and a caption. The collaboration caption must be exactly:

> Checkpoint facts are immediately available to supported adapters; write ownership moves only through an explicit controller transfer.

Do not use `live sync`, `real-time streaming`, `simultaneous agents`, or equivalent wording.

- [ ] Build the exact artifact, generate, and verify committed outputs:

```bash
node scripts/build-release-artifact.mjs
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --check
node --test tests/demo-generation.test.mjs
```

Expected: both demos report every assertion passed and `--check` reports no drift.

- [ ] Request independent review that transcript claims follow actual parsed results and that editing/normalization cannot hide a failed state transition.

- [ ] Commit:

```bash
git add scripts/demo-fixture.mjs scripts/generate-demos.mjs tests/demo-generation.test.mjs docs/evidence docs/assets/demo-resume.svg docs/assets/demo-collaboration.svg
git commit -m "docs: add reproducible TaskMem proof demos"
```

## Task 10: Add clean-room CI, exact-artifact release engineering, and staged-publish safeguards

**Files:**

- Create: `.github/workflows/ci.yml`
- Create: `.github/workflows/release-artifact.yml`
- Create: `.github/workflows/publish-staged.yml`
- Create: `docs/release/first-publish.md`
- Create: `docs/release/later-staged-publishing.md`
- Create: `docs/release/readiness-checklist.md`
- Create: `scripts/write-ci-cell-evidence.mjs`
- Create: `scripts/aggregate-ci-evidence.mjs`
- Create: `scripts/verify-private-release-tag.mjs`
- Create: `scripts/verify-public-registry.mjs`
- Create: `tests/ci-evidence.test.mjs`
- Create: `tests/tag-evidence.test.mjs`
- Create: `tests/registry-evidence.test.mjs`
- Modify: `package.json`

- [ ] Add npm scripts whose names are stable CI contracts:

```json
{
  "scripts": {
    "test": "node tests/run.mjs && node --test tests/*.test.mjs tests/integrations/*.test.mjs",
    "test:artifact": "node scripts/build-release-artifact.mjs && node scripts/check-runtime-policy.mjs dist/taskmem-0.1.0.tgz && node scripts/verify-packed-artifact.mjs dist/taskmem-0.1.0.tgz",
    "test:demos": "node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --check"
  }
}
```

Task 13 creates `scripts/rehearse-release.mjs` and adds `release:check`; until then, CI calls the existing scripts directly and never invokes an absent command.

- [ ] Create `.github/workflows/ci.yml` as the fast checkout-source workflow with minimum permissions `contents: read`, `actions/checkout@v7`, `actions/setup-node@v7`, and automatic package-manager caching disabled. Use a supported-source matrix of:

```yaml
matrix:
  os: [ubuntu-latest, macos-latest]
  node: [20, 22, 24]
```

Every supported cell runs `npm ci --ignore-scripts` and `npm test`. This workflow catches source regressions; it is not the release-artifact evidence gate and must not claim that independently built matrix tarballs are identical.

- [ ] Add a separate `windows-latest` Node 20 job that invokes setup dry-run under an isolated HOME and asserts a nonzero, clear, non-mutating unsupported-platform result. Windows is not added to the support matrix.

- [ ] Implement `scripts/write-ci-cell-evidence.mjs`. Each job writes one JSON document containing `kind: "taskmem.ci-cell"`, commit SHA, artifact SHA-256, OS, Node version, supported/unsupported expectation, exact command results, syscall result when applicable, and `passed`. Reject missing or extra gates in tests.

- [ ] Implement `scripts/aggregate-ci-evidence.mjs`. Given the canonical artifact manifest and downloaded cell JSON directory, it requires exactly macOS/Linux × Node 20/22/24, one Windows-refusal cell, and Linux Node 24 syscall evidence; verifies every commit and artifact SHA match; rejects duplicate/missing cells; and writes:

```json
{
  "kind": "taskmem.ci-evidence",
  "version": 1,
  "commit": "40-lowercase-hex-digits",
  "artifact_sha256": "64-lowercase-hex-digits",
  "supported_cells": 6,
  "windows_refusal": "passed",
  "linux_network_syscalls": "passed",
  "cells": [],
  "passed": true
}
```

- [ ] Write failing aggregation tests for a wrong artifact SHA, wrong commit, duplicate cell, missing Node/OS cell, missing `strace`, a failed command, and a complete seven-cell fixture:

```bash
node --test tests/ci-evidence.test.mjs
```

Expected before implementation: module-not-found failure.

- [ ] Create `.github/workflows/release-artifact.yml` with `workflow_dispatch`, `contents: read`, no npm credentials, and no publish command. The first-publish runbook invokes this workflow only while the repository is private. Its `build_once` job uses Ubuntu, Node 24, and the pinned npm 11.12.1 builder, runs the full suite, builds exactly one tarball/checksum/manifest, runs static policy, and uploads the three inner files together as the default immutable GitHub artifact archive named `taskmem-release-${{ github.sha }}`. Do not set `archive: false` on this three-file upload; the inner `.tgz` bytes are the publication artifact and are verified by their own checksum after download.

- [ ] Add `supported_matrix` jobs that depend on `build_once`. Every macOS/Linux × Node 20/22/24 cell checks out the same commit, downloads `taskmem-release-${{ github.sha }}` with `actions/download-artifact@v8`, verifies the downloaded tarball against the downloaded SHA-256 file, and runs packed-artifact setup/activation/resume/doctor/uninstall plus demo drift against those exact bytes. No matrix cell runs `npm pack`.

- [ ] In the Linux Node 24 cell, install `strace` before tracing and run `scripts/verify-runtime-network.mjs` against the already-downloaded, already-installed canonical tarball. Record the syscall verdict in that cell's JSON.

- [ ] Add a Windows Node 20 artifact cell that downloads the same canonical tarball, verifies its checksum, installs it inertly, and records the explicit non-mutating setup refusal. Each matrix/Windows job uploads its single cell JSON as a normal named artifact with a unique `taskmem-cell-${{ matrix.os }}-${{ matrix.node }}` name. Keep the default archive behavior so the requested artifact name remains stable for pattern download.

- [ ] Add an `aggregate_evidence` job depending on every cell. It downloads the canonical release bundle and all `taskmem-cell-*` JSON artifacts with `actions/download-artifact@v8`, runs `scripts/aggregate-ci-evidence.mjs`, and uploads the single `taskmem-0.1.0.ci-evidence.json` as a normal named artifact `taskmem-ci-evidence-${{ github.sha }}`. Missing or failed cells make aggregation and the workflow fail; no partial green manifest is emitted.

- [ ] Implement `scripts/verify-private-release-tag.mjs` as a read-only gate run after the separately approved private tag push. With injected Git and GitHub API runners in tests, it must read the downloaded CI manifest; require an authenticated, read-only repository query to report visibility exactly `private`; require remote `refs/tags/v0.1.0` to resolve to the exact CI commit; bind the same artifact SHA-256; read `README.md` from the tag; reject mutable `main`/branch evidence URLs; verify every `v0.1.0` demo/evidence path exists in the tagged tree; and write:

```json
{
  "kind": "taskmem.tag-evidence",
  "version": 1,
  "repository": "https://github.com/pessiilee-eng/TaskMem",
  "repository_visibility": "private",
  "tag": "v0.1.0",
  "commit": "40-lowercase-hex-digits",
  "artifact_sha256": "64-lowercase-hex-digits",
  "linked_paths": "passed",
  "passed": true
}
```

The verifier never creates, moves, deletes, or pushes a tag and never changes repository settings. Its only remote operations are read-only `git ls-remote` plus an authenticated read-only GitHub repository metadata query when Task 14 invokes it after tag-push authorization. Unauthenticated, missing, `public`, or otherwise unverified visibility fails closed; a successful Git read alone is insufficient. Tests use fake runners and cover missing remote tag, wrong target, wrong CI SHA, mutable URL, missing tagged path, repository mismatch, public visibility, unverified visibility, and success.

- [ ] Implement `scripts/verify-public-registry.mjs` as the separately authorized post-publish registry gate. With injected runner and filesystem functions in tests, it must require an expected version, expected CI artifact SHA-256, and an already-passed private-tag evidence document; reject any tag/commit/artifact/repository mismatch; create fresh HOME and npm-cache roots; acquire `taskmem@0.1.0` from the public registry; prove the registry tarball bytes match the expected SHA-256; run the public `npx taskmem setup` path, activation, interruption-to-resume, doctor, and uninstall without using this checkout; verify the rendered npm metadata points to the final repository URL; and write one JSON evidence document only when every step passes:

```json
{
  "kind": "taskmem.registry-evidence",
  "version": 1,
  "package": "taskmem",
  "release": "0.1.0",
  "repository": "https://github.com/pessiilee-eng/TaskMem",
  "prepublish_repository_visibility": "private",
  "tag": "v0.1.0",
  "commit": "40-lowercase-hex-digits",
  "artifact_sha256": "64-lowercase-hex-digits",
  "fresh_home": true,
  "fresh_npm_cache": true,
  "npm_page": "passed",
  "rendered_readme": "passed",
  "repository_metadata": "passed",
  "journey": "passed",
  "passed": true
}
```

The command-line interface requires `--tag-evidence <path>` in addition to package, version, checksum, and output arguments. That evidence must record `repository_visibility: "private"`; public or unverified visibility is rejected and copied into no passing registry result. The script performs network access only when a human runs Task 14 after authorizing publication. In addition to registry metadata, it fetches the public npm package page and requires a successful render containing version `0.1.0`, the public setup command, the README headline, and the final repository URL. The tag URLs may still require GitHub authentication while the repository is private; the script verifies their presence and exact tagged paths through the already-passed tag evidence without claiming unauthenticated reachability. Unit tests use fake npm/web runners and a fixture tarball; cover wrong version, checksum mismatch, warm cache, checkout leakage, failed setup/resume/doctor/uninstall, npm-page fetch/render failure, missing README/setup copy, wrong repository metadata, wrong/missing tag evidence, public/unverified prepublish visibility, and success. A failed or partial run emits no passing evidence and never changes GitHub visibility.

- [ ] Run tag and registry evidence tests and prove both verifiers are absent before implementation:

```bash
node --test tests/tag-evidence.test.mjs tests/registry-evidence.test.mjs
```

Expected before implementation: module-not-found failures with no network access.

- [ ] Write `docs/release/first-publish.md` as a rehearsal and later operator checklist. It must require: the final repository is private; repository creation and first push have separate approvals; green build-once/fan-out CI at the exact commit; download and extraction of `taskmem-release-${commit_sha}`; download of `taskmem-ci-evidence-${commit_sha}`; matching commit/artifact SHA in the aggregate manifest; local SHA-256 verification using `scripts/verify-checksum.mjs`; a separately approved private `v0.1.0` tag push followed by passing `scripts/verify-private-release-tag.mjs` evidence that records `repository_visibility: "private"`; interactive `npm whoami`; account 2FA; a fresh `npm view taskmem name version --json` immediately before the publish approval/command with `E404` as the only allowed first-publish result; `npm publish ./taskmem-0.1.0.tgz --access public`; immediate execution of `scripts/verify-public-registry.mjs`, including the rendered npm README/page; and no automation write token. Any registry record at that final recheck is a hard stop even if Task 14 step 1 was clear. If a private `v0.1.0` tag already exists, the identity review must include that tag and every tag-pinned URL; never reuse it for a renamed package or silently move it. A failed registry gate keeps GitHub private and requires explicit versioned remediation or a separately authorized registry action. An interrupted reserved window also keeps GitHub private, emits no passing evidence, and requires the entire fresh-cache gate to be rerun after maintainer capacity is reconfirmed. It must say 0.1.0 may have no OIDC provenance.

- [ ] Create `.github/workflows/publish-staged.yml` but make it usable only through `workflow_dispatch` and the protected `npm-stage` environment. Permissions are exactly `contents: read` and `id-token: write`. Use a GitHub-hosted runner, Node 24, `actions/checkout@v7`, `actions/setup-node@v7`, and the full artifact checks with the pinned npm 11.12.1 builder. Only after the exact artifact is frozen, install npm 11.15.0 for the staging command and run only:

```bash
npm stage publish "${{ steps.artifact.outputs.tarball }}"
```

The artifact step calls `node scripts/build-release-artifact.mjs --github-output "$GITHUB_OUTPUT"`, which publishes the exact versioned tarball path as a workflow output instead of hard-coding 0.1.0 for later releases. The workflow must contain no `npm publish`, npm token secret, release-on-push trigger, or automatic stage approval. Package existence, trusted-publisher mapping, stage-publish permission, 2FA approval, token-disallow setting, and provenance verification remain post-0.1.0 human gates.

- [ ] Write `docs/release/later-staged-publishing.md` with the current prerequisites: GitHub-hosted trusted publisher, Node at least 22.14 for trusted publishing, npm at least 11.15 for staged publishing, protected environment, token disallow, and provenance verification. Its operator sequence must stop for one fresh approval before creating a stage with `npm stage publish`, allow read-only inspection without promotion, then stop again for a distinct fresh approval and maintainer 2FA before approving/promoting that staged artifact to public. Any separate provenance enablement or provenance-affecting mutation receives its own fresh approval; post-public provenance verification is read-only. State that these toolchain requirements do not raise TaskMem's Node 20 runtime floor.

- [ ] Add workflow/runbook-policy tests to `tests/release.test.mjs`: current Action majors, minimum permissions, no cache in privileged jobs, no token secret, release-artifact workflow cannot publish, staged workflow cannot directly publish, no push-triggered release, exactly one release `npm pack`, canonical artifact download in every release cell, exact macOS/Linux/Node matrix, no use of `archive: false` in the multi-file/named evidence flow, required aggregate evidence, and the ordered separately approved private-repository → private first push → private CI → immutable tag push/private-visibility tag evidence → npm publish → rendered-page/registry evidence → public-visibility gates. Reject any runbook that enables package-publish readiness before tag evidence proves private repository visibility, makes GitHub public before passing registry evidence containing rendered npm README/page results, or combines later stage creation with 2FA approval/promotion under one authorization.

- [ ] Validate workflows and local release mechanics without publishing:

```bash
npm ci --ignore-scripts
npm test
npm run test:artifact
node --test tests/ci-evidence.test.mjs tests/tag-evidence.test.mjs tests/registry-evidence.test.mjs
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
npm run test:demos
```

Expected: all pass. Search results show `npm stage publish` only in the later workflow/runbook and no executable direct publish in any workflow.

- [ ] Recheck current primary docs immediately before merging the workflow task. If npm or GitHub Action requirements changed, update the pinned workflow and record the source/date in `docs/release/later-staged-publishing.md`.

- [ ] Request independent security review of triggers, permissions, OIDC assumptions, artifact identity, checksum handling, and separation between first and later publication.

- [ ] Commit:

```bash
git add .github/workflows package.json package-lock.json docs/release scripts/write-ci-cell-evidence.mjs scripts/aggregate-ci-evidence.mjs scripts/verify-private-release-tag.mjs scripts/verify-public-registry.mjs tests/ci-evidence.test.mjs tests/tag-evidence.test.mjs tests/registry-evidence.test.mjs tests/release.test.mjs docs/evidence docs/assets/demo-resume.svg docs/assets/demo-collaboration.svg
git commit -m "ci: add TaskMem release artifact gates"
```

## Task 11: Rebuild the README, support surface, and launch visuals around proof

**Files:**

- Replace: `README.md`
- Modify: `SECURITY.md`
- Modify: `CHANGELOG.md`
- Modify: `PROTOCOL.md`
- Create: `KNOWN_LIMITATIONS.md`
- Create: `CONTRIBUTING.md`
- Create: `.github/ISSUE_TEMPLATE/setup.yml`
- Create: `.github/ISSUE_TEMPLATE/bug.yml`
- Create: `.github/ISSUE_TEMPLATE/config.yml`
- Create: `docs/assets/social-preview-brief.md`
- Create: `docs/assets/social-preview.png`
- Create: `scripts/verify-launch-assets.mjs`
- Create: `tests/public-copy.test.mjs`
- Modify generated proof: `docs/evidence/demo-resume.json`
- Modify generated proof: `docs/evidence/demo-collaboration.json`
- Modify generated assets: `docs/assets/demo-resume.svg`, `docs/assets/demo-collaboration.svg`

- [ ] Write public-copy tests before rewriting. Assert the headline is first, Demo 1 precedes setup/explanation, setup is unscoped, collaboration appears after the primary proof, approved star text occurs exactly twice, forbidden claims are absent, every trust-strip item has an npm-safe evidence link that maps to a tracked repository path, and CLI source contains no star prompt.

```js
assert.match(readme, /^# TaskMem\n\nResume coding-agent projects without re-explaining the work\./);
assert.equal((readme.match(/If TaskMem saved you a re-explanation, a star helps other coding-agent users find it\./g) || []).length, 2);
assert.doesNotMatch(readme, /npx\s+@[^\s/]+\/taskmem/);
assert.doesNotMatch(readme, /live sync|real-time streaming|independently validated|provenance included/i);
assert.doesNotMatch(cliSource, /star (?:the|this) repo|github star/i);
```

- [ ] Run and see current conversion-order assertions fail:

```bash
node --test tests/public-copy.test.mjs
```

Expected: missing hero demo/setup/copy assertions fail.

- [ ] Rewrite `README.md` in this exact order:

1. `# TaskMem` and the durable-resume sentence.
2. A two-sentence pain/promise hero and the Demo 1 SVG embedded through the confirmed repository's immutable raw `v0.1.0` tag URL so it renders on both GitHub and npm without drifting after release.
3. One earned, non-blocking star sentence using the approved exact copy.
4. Quickstart led by `npx taskmem setup`, one-sentence project request, one consolidated confirmation, `继续`, `taskmem doctor --json`, and reversible uninstall.
5. Evidence-linked trust strip.
6. A concise model: project-owned recovery facts, verified checkpoint publication, one controller write.
7. Secondary collaboration proof with the Demo 2 SVG through the same immutable raw `v0.1.0` tag URL and the exact checkpoint caption.
8. Requirements, macOS/Linux support, Windows limitation, Node 20 floor, security model, doctor, uninstall, and links.
9. Early-release limitations and contribution paths.
10. The same approved star sentence once at the bottom.

- [ ] Trust-strip links must use the confirmed GitHub `v0.1.0` blob/raw URLs so the npm-rendered README never points into a nonexistent package-relative path and released proof cannot drift with `main`. Each URL must map back to a tracked local proof path: `PROTOCOL.md`, `lib/core.mjs`, `package.json`, `scripts/check-runtime-policy.mjs`, `scripts/verify-runtime-network.mjs`, `tests/packed-artifact.test.mjs`, `SECURITY.md`, and the generated demo evidence. Public-copy tests reject mutable branch URLs for 0.1.0 evidence. A badge without an immutable target is not evidence.

- [ ] Encode the private-preflight boundary in release tests, not user-facing README copy: during the short post-npm verification interval, the package's immutable GitHub links may still require maintainer access because the repository remains private. The registry gate verifies their exact target paths and metadata without claiming public reachability; Task 14 must verify every link unauthenticated immediately after the separately approved visibility change and before the quiet window starts.

- [ ] Make the secondary wording exact and modest:

> Supported coding agents can advance the same project from one project-owned checkpoint history. Facts become available after checkpoint; one controller owns writes at a time.

- [ ] Update `SECURITY.md` with threat boundaries, untrusted project data, cooperative controller enforcement, setup snapshots, no built-in telemetry/networking scope, reporting path, and unsupported claims. Update `PROTOCOL.md` and `CHANGELOG.md` only to match implemented behavior.

- [ ] Create `KNOWN_LIMITATIONS.md` covering Windows 0.1.0 refusal, no continuous live stream, no simultaneous writers, no hidden-chat synchronization, no cryptographic Agent identity, strict Hermes YAML refusal, Hermes provider-native first-use hook consent (including non-TTY pending behavior), manual PATH prerequisite when no safe launcher exists, and early-release/no-independent-validation status.

- [ ] Create focused setup and bug issue forms that ask for TaskMem version, OS, Node version, Agent, redacted doctor output, exact command, expected/actual result, and reproduction. Warn users not to paste `.taskmem` project content or secrets. Configure blank issues according to the support policy.

- [ ] Create `CONTRIBUTING.md` with local Node setup, `npm ci --ignore-scripts`, full tests, exact artifact gates, demo drift check, security-report routing, and no claim/README changes without matching evidence.

- [ ] Use the `imagegen` skill during implementation to create `docs/assets/social-preview.png` from `docs/assets/social-preview-brief.md`. The exact brief is: 1280×640, deep graphite background, one vivid cyan continuity line crossing a clean interruption gap, compact TaskMem wordmark, headline “Resume without re-explaining”, small supporting text “Verified project checkpoints for coding agents”, no logos of other vendors, no terminal-code clutter, no gradients that harm text contrast, no stars/counts/testimonials, and generous safe margins.

- [ ] Implement `scripts/verify-launch-assets.mjs` with built-in Node parsing of the PNG header. Assert exactly 1280×640 pixels, under 1 MiB, no extra metadata file containing a local path, both SVGs have accessible title/description elements, and every README asset path exists.

- [ ] Run copy, asset, artifact, and full tests:

```bash
node --test tests/public-copy.test.mjs
node scripts/verify-launch-assets.mjs
node scripts/build-release-artifact.mjs
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
npm run test:demos
npm run test:artifact
npm test
```

Expected: all pass and public install examples contain no username or package scope.

- [ ] Request independent product/copy review from the path “notice pain → see proof → try → trust → optionally star,” plus security review of every trust claim.

- [ ] Commit:

```bash
git add README.md SECURITY.md CHANGELOG.md PROTOCOL.md KNOWN_LIMITATIONS.md CONTRIBUTING.md .github/ISSUE_TEMPLATE docs/assets docs/evidence scripts/verify-launch-assets.mjs tests/public-copy.test.mjs
git commit -m "docs: rebuild TaskMem public launch surface"
```

## Task 12: Prepare ethical launch operations, quiet-window validation, and no-telemetry measurement

**Files:**

- Create: `docs/launch/README.md`
- Create: `docs/launch/quiet-window.md`
- Create: `docs/launch/channel-drafts.md`
- Create: `docs/launch/response-playbook.md`
- Create: `docs/launch/scorecard.md`
- Create: `docs/launch/retro-template.md`
- Create: `docs/launch/human-delivery.md`
- Create: `scripts/check-public-claims.mjs`
- Modify: `tests/public-copy.test.mjs`

- [ ] Write failing launch-copy tests. Scan every Markdown file under `README.md`, `docs/launch/`, and `docs/release/` for vote solicitation, fixed star targets, testimonials, private-tester claims, causal conversion claims, unsupported provenance, direct-publish automation, and unqualified real-time language.

```js
const prohibited = [
  /upvote|booster comment|vote for us/i,
  /star target|goal of [0-9]+ stars/i,
  /independently validated|private testers proved/i,
  /downloads? (?:equal|mean) users?/i,
  /stars? (?:equal|mean) successful installs?/i,
  /live sync|real-time streaming/i,
];
for (const file of publicLaunchFiles()) {
  const copy = readFileSync(file, 'utf8');
  for (const pattern of prohibited) assert.doesNotMatch(copy, pattern, file);
}
```

- [ ] Run the focused test and see missing launch files fail:

```bash
node --test tests/public-copy.test.mjs
```

- [ ] Write `docs/launch/quiet-window.md` as an operator checklist. It begins only after separately authorized private repository creation, private first push, private exact-artifact CI, immutable tag creation/push with passing authenticated private-visibility tag evidence, exact npm publish, passing rendered-page/registry evidence, and the later repository-visibility change to public. It requires at least 24 hours before Show HN and extends through hour 48 and beyond whenever any gate is red. Required checks: fresh HOME/cache registry setup, rendered npm README, now-public repository links, both demos from the published artifact, doctor, uninstall, issue forms, security reporting, known limitations, and maintainer response capacity.

- [ ] Encode the stop conditions verbatim as checkboxes: untriaged credible security report; reproducible setup/state-loss/resume P0; published/verified artifact mismatch; wrong command/rendered docs; reply backlog beyond the promised window; or no capacity for the next channel. Resume only after classification, verified fix or visible limitation, zero open P0, and response capacity.

- [ ] Write channel-specific drafts in `docs/launch/channel-drafts.md`:

  - Show HN title: `Show HN: TaskMem – resume coding-agent projects without re-explaining the work`.
  - Show HN body: factual maker story, Demo 1, unscoped quickstart, early-release limits, request to try the resume path and report failures; no star or vote request.
  - Personal technical network: one short demo, pain statement, direct GitHub link, maintainer disclosure; no HN voting link.
  - Newsletter pitch: factual two-paragraph editorial pitch with repository/demo links and early-release disclosure.
  - One-community template: fields for community name, rule URL, genuine participation evidence, audience fit, rewritten local framing, disclosure, same-day response slot, and skip decision. It is never duplicated across multiple communities.
  - Transparent retro: links to `retro-template.md`, not invented metrics.

- [ ] Write `docs/launch/response-playbook.md` with P0/P1/P2 classification, reproduction fields, security triage, issue conversion, maintainer response windows, versioned remediation, and explicit instruction that a published broken version is never silently replaced.

- [ ] Write `docs/launch/scorecard.md` with no product telemetry. Record CI matrix result, public-registry journey, doctor/uninstall, issue severity/count, first-response time, and permissioned independent results. Separately record GitHub 14-day traffic snapshots, clones, referrers, popular content, stars, issue activity, npm download activity, and channel timestamps as directional evidence with denominators and limitations.

The scorecard must state: full clones are not fetches; downloads are not unique users; visitors, stars, and downloads do not prove successful setup/resume; no ratio is causal conversion; absence of a week-one independent success report is reported plainly.

- [ ] Write `docs/launch/retro-template.md` with exact fields for time window, public artifact/version/SHA, channel exposure, denominators, successful and failed reproducible journeys, severity, fixes, unresolved limitations, first independent result with permission status, evidence gaps, and Product Hunt defer/proceed reasoning.

- [ ] Write `docs/launch/human-delivery.md` as a gate index, not an executable continuation. Every remote/publish/settings/release/post/message/outreach step begins with `Requires fresh explicit user authorization:` and links to its evidence prerequisite.

- [ ] Implement `scripts/check-public-claims.mjs` to enforce the prohibited copy, exactly two earned star sentences in README, zero CLI advocacy prompts, only checkpoint-qualified collaboration wording, no `npx` install namespace, and no claim of public registry success before a signed-off quiet-window record exists.

- [ ] Run public-copy and claim gates:

```bash
node scripts/check-public-claims.mjs
node --test tests/public-copy.test.mjs
```

Expected: all drafts pass without vote/star solicitation, telemetry, fabricated validation, or unqualified collaboration claims.

- [ ] Request independent ethics/claims review and a separate operator review of pause/resume rules and response capacity.

- [ ] Commit:

```bash
git add docs/launch scripts/check-public-claims.mjs tests/public-copy.test.mjs
git commit -m "docs: prepare ethical TaskMem launch operations"
```

## Task 12A: Safely merge deployed TaskMem 3.3.1 compact recovery

**Files:**

- Modify: `lib/core.mjs`
- Modify: `lib/activation.mjs`
- Modify: `scripts/demo-fixture.mjs`
- Create: `tests/compact-context.test.mjs`
- Modify: `tests/activation.test.mjs`
- Modify: `tests/demo-generation.test.mjs`
- Modify: `tests/release.test.mjs`
- Modify: `tests/fixtures/integrations/policy/{codex,claude-code,hermes}.md`
- Modify: `PROTOCOL.md`
- Modify: `README.md`
- Modify: `SECURITY.md`
- Modify: `CHANGELOG.md`
- Refresh exact-artifact proof: `docs/evidence/demo-resume.json`
- Refresh exact-artifact proof: `docs/evidence/demo-collaboration.json`
- Refresh generated assets: `docs/assets/demo-resume.svg`
- Refresh generated assets: `docs/assets/demo-collaboration.svg`

This is a behavior-level integration, not a directory copy from `~/.taskmem`. Keep package version `0.1.0`, state schema `3.0`, the four public agent modes, explicit controller transfer, managed setup transactions, and every existing public threat boundary.

- [x] Write focused RED tests before implementation for:

  - compact resume facts and contained `active_task_facts` without a normal full-STATE or task-body instruction;
  - automatic injection restricted to verified v3 state, with control-character, per-field, nested-field, and complete-envelope limits;
  - five recent v3 checkpoints in STATE plus complete committed history under `archive/checkpoints/`;
  - lazy archival of an existing embedded v3 ledger;
  - archive directory and leaf symlink refusal, hard-link refusal, and same-name content-collision refusal;
  - checkpoint publication failure restoring STATE/READY and removing newly created archive records;
  - handoff readback failure restoring STATE/READY, task artifacts, and newly created archive records;
  - unchanged v2 original-schema checkpoint/handoff compatibility and legacy four-file read-only behavior.

- [x] Add `resume_mode: "compact"` and a fixed runtime-owned `read_policy` to manual resume output. Include bounded active-task facts in the automatic recovery envelope, but never inject raw task bodies, checkpoint history, or legacy layouts automatically.

- [x] Keep STATE as the sole current-work authority while rendering only the five latest checkpoint summaries. Store each committed v3 checkpoint as a mode-0600 regular JSON file inside the real, contained `archive/checkpoints/` directory and link records through `previous_checkpoint_ref`.

- [x] Treat only records reachable from STATE's `last_checkpoint_ref` as committed history. Unreferenced crash leftovers are not current state and are ignored until an explicit audit; do not silently delete unknown project files.

- [x] Existing archive ancestors must be physical non-symlink directories, references must name one allowed record kind directly beneath `archive/checkpoints/`, embedded references must be lexically safe, and leaves must be contained regular single-link files whose exact bytes match the deterministic record name. Any path escape, unsupported schema, symlink, hard link, special file, or content collision fails before STATE changes.

- [x] Track archive records created by a checkpoint internally so checkpoint and handoff rollback remove only records created by the failed transaction. Never remove a pre-existing verified record.

- [x] Update the canonical protocol clauses and public security wording. Do not claim cryptographic Agent identity, simultaneous writers, hidden-chat synchronization, or crash-atomic multi-file history beyond the verified STATE/READY publication contract.

- [x] Run focused RED, focused GREEN, full, artifact, and deterministic-demo gates:

```bash
node --test tests/compact-context.test.mjs tests/release.test.mjs
npm test
node scripts/build-release-artifact.mjs
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
npm run test:demos
npm run test:artifact
git diff --check
```

- [x] Request an independent read-only security review of recovery injection, archive collision/containment, rollback completeness, controller enforcement preservation, v2 compatibility, and exact-artifact drift. The first review found a P1 traversal/intermediate-symlink bypass; the corrected implementation rejected both reproductions and passed focused rereview.

- [x] Do not modify Task 12's active nine-file lease, perform an external action, change schema `3.0`, or copy the deployed core wholesale.

## Task 13: Rehearse the complete local release candidate and produce one readiness verdict

**Files:**

- Create: `scripts/rehearse-release.mjs`
- Create: `tests/readiness.test.mjs`
- Modify: `docs/release/readiness-checklist.md`
- Modify: `package.json`
- Modify generated proof: `docs/evidence/demo-resume.json`
- Modify generated proof: `docs/evidence/demo-collaboration.json`
- Modify generated assets: `docs/assets/demo-resume.svg`, `docs/assets/demo-collaboration.svg`
- Generate but do not commit: `dist/taskmem-0.1.0.tgz`
- Generate but do not commit: `dist/taskmem-0.1.0.sha256`
- Generate but do not commit: `dist/taskmem-0.1.0.manifest.json`
- Generate but do not commit: `dist/taskmem-0.1.0.readiness.json`

- [ ] Add `"release:check": "node scripts/rehearse-release.mjs"` to `package.json`. Release outputs already remain ignored CI/download evidence, not source history.

- [ ] Write a failing readiness test for a missing or skipped gate. The final result must use this stable shape:

```json
{
  "kind": "taskmem.release-readiness",
  "version": 1,
  "package": "taskmem",
  "release": "0.1.0",
  "artifact_sha256": "64-lowercase-hex-digits",
  "commit": "40-lowercase-hex-digits",
  "gates": [],
  "local_gates_passed": false,
  "ci_evidence": "pending",
  "tag_evidence": "pending",
  "registry_evidence": "pending",
  "ready_for_private_push_approval": false,
  "ready_for_package_publish_approval": false,
  "ready_for_public_visibility_approval": false,
  "external_mutations_performed_by_rehearsal": false
}
```

`ready_for_private_push_approval` becomes true when every local gate is green on a clean commit. `ready_for_package_publish_approval` remains false until both the exact-commit macOS/Linux/Node matrix/Linux syscall evidence and remote private-tag evidence bind `v0.1.0` to that commit, artifact SHA, every immutable README path, and authenticated repository visibility exactly `private`. `ready_for_public_visibility_approval` remains false until the CI evidence, private-visibility tag evidence, and a post-publish registry-evidence document all match and the latter proves the rendered npm README/page plus fresh-cache public journey. No readiness field performs a push, tag mutation, publish, visibility change, release, or announcement.

- [ ] Implement `scripts/rehearse-release.mjs` as a fail-fast orchestrator that records exact command, exit code, duration, and evidence path for:

1. clean tracked worktree and approved commit identity;
2. full checkout tests;
3. package metadata and allowlist;
4. exact artifact build and checksum verification;
5. packed-artifact privacy, secret, dependency, lifecycle, and static network policy;
6. setup preview/apply/rollback/idempotence in isolated homes;
7. one-sentence proposal activation and exact readback;
8. interruption and fresh-process resume;
9. sequential adapter resume and controller transfer;
10. doctor and uninstall preservation;
11. deterministic demo drift;
12. public-copy and asset checks;
13. workflow policy checks;
14. macOS current-host result plus imported GitHub Actions macOS/Linux/Node matrix result;
15. Linux `strace` evidence from the exact artifact.

The script accepts downloaded CI, private-tag, and registry evidence manifest paths. Missing Linux or matrix evidence leaves `ci_evidence: "pending"`; missing private-tag evidence, public repository visibility, or unverified repository visibility leaves `tag_evidence: "pending"`; any such condition keeps `ready_for_package_publish_approval: false`. Neither CI nor private-visibility evidence is silently skipped on macOS. Missing registry evidence leaves `registry_evidence: "pending"` and `ready_for_public_visibility_approval: false`. Registry evidence must match the release, repository URL, exact CI/tag artifact SHA, prepublish repository visibility `private`, `npm_page: "passed"`, and `rendered_readme: "passed"` or it is rejected.

- [ ] Add negative readiness fixtures for checksum mismatch, wrong package name, missing OS/Node cell, network syscall, setup rollback failure, demo drift, forbidden claim, machine-local author email, missing/wrong tag target, tag/CI commit or artifact mismatch, public or unverified tag-time repository visibility, missing tagged README path, wrong/missing registry artifact SHA, npm-page/rendered-README failure, a registry journey failure, and any recorded external action.

- [ ] Because adding `release:check` changes packed `package.json`, rebuild the tarball, refresh both exact-SHA demo outputs, and run all pre-commit tests:

```bash
node scripts/build-release-artifact.mjs
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --check
node --test tests/readiness.test.mjs
npm test
npm run test:artifact
npm run test:demos
node scripts/check-public-claims.mjs
```

Expected: focused and full local checks pass and the refreshed demo evidence names the new exact tarball hash.

- [ ] Commit the rehearsal source/checklist and refreshed exact-artifact proof before invoking the clean-worktree gate:

```bash
git add package.json scripts/rehearse-release.mjs tests/readiness.test.mjs docs/release/readiness-checklist.md docs/evidence docs/assets/demo-resume.svg docs/assets/demo-collaboration.svg
git commit -m "test: add TaskMem release readiness rehearsal"
```

- [ ] Run the clean-commit local rehearsal:

```bash
npm run release:check
```

Expected before external evidence is imported: every local gate is green, `ci_evidence`, `tag_evidence`, and `registry_evidence` are `pending`, `ready_for_private_push_approval` is true, both later readiness fields are false, and `external_mutations_performed_by_rehearsal` is false. After an explicitly authorized private first push and a downloaded green exact-commit CI manifest, run:

```bash
npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json
```

Require CI evidence to pass but `ready_for_package_publish_approval` to remain false until the separately approved private tag is pushed. Generate read-only tag evidence, then run:

```bash
node scripts/verify-private-release-tag.mjs --tag v0.1.0 --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --output downloads/taskmem-0.1.0.tag-evidence.json
npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --tag-evidence downloads/taskmem-0.1.0.tag-evidence.json
```

Require `ready_for_private_push_approval` and `ready_for_package_publish_approval` true while `ready_for_public_visibility_approval` remains false before requesting first npm publish approval. After that separately authorized publish and a passing rendered-page/registry journey, run:

```bash
npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --tag-evidence downloads/taskmem-0.1.0.tag-evidence.json --registry-evidence downloads/taskmem-0.1.0.registry-evidence.json
```

Require all three readiness fields true before requesting approval to make GitHub public.

- [ ] Run mechanical integrity checks:

```bash
git diff --check
npm test
npm run test:artifact
npm run test:demos
node scripts/check-public-claims.mjs
```

Expected: no whitespace errors, no incomplete-copy findings from the public-claims check, and all suites pass.

- [ ] Review every public command from a fresh copied README against the exact tarball. Confirm no username appears in setup/install commands and no command depends on this checkout.

- [ ] Request final independent read-only review covering all acceptance criteria, evidence-to-claim links, artifact identity, security boundaries, and external-action gates. Any finding reopens the owning task and requires re-review.

- [ ] Create a final local checkpoint in project TaskMem stating that local readiness is verified or listing the exact remaining gate. Do not push, publish, release, or post.

## Task 14: Execute human delivery only through fresh, separate approvals

**Files:**

- Follow: `docs/launch/human-delivery.md`
- Follow: `docs/release/first-publish.md`
- Follow: `docs/release/later-staged-publishing.md`
- Read evidence: `dist/taskmem-0.1.0.readiness.json`

This task is intentionally not authorized by approval of the design, this plan, or Tasks 0-13. Stop before each numbered action and obtain fresh explicit user authorization.

1. Recheck `taskmem` availability, approve the final public identity, and reserve an uninterrupted private-preflight-to-registry-verification window.
2. Obtain a fresh approval to create the GitHub repository at the confirmed final URL with visibility explicitly set to **private**. This approval authorizes repository creation only. Verify the visibility before any push.
3. Obtain a fresh approval to add the remote and perform the private first push. Verify no machine-local author email is present in reachable history and confirm the repository remains private.
4. Obtain a fresh approval to run the private exact-commit CI/release-artifact workflow. Download its tarball, checksum, matrix/syscall evidence, and manifest, then run `npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json`. Require `ci_evidence: "passed"`, `ready_for_private_push_approval: true`, `ready_for_package_publish_approval: false`, and `ready_for_public_visibility_approval: false`; CI evidence alone never authorizes publication.
5. Obtain a fresh approval to create and push immutable tag `v0.1.0` at that exact CI-verified commit while the repository remains private. Never move a released tag. After the push, run the read-only evidence gate:

```bash
node scripts/verify-private-release-tag.mjs --tag v0.1.0 --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --output downloads/taskmem-0.1.0.tag-evidence.json
```

Require authenticated repository visibility exactly `private`, plus the remote tag target, CI commit, artifact SHA-256, final repository URL, immutable README URLs, and every linked demo/evidence path to match. Public or unverified visibility blocks package-publish readiness.
6. Run `npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --tag-evidence downloads/taskmem-0.1.0.tag-evidence.json`. Require `ready_for_package_publish_approval: true` and `ready_for_public_visibility_approval: false` before requesting publish approval.
7. Repeat `npm view taskmem name version --json` immediately before the publish approval/command. Proceed only on `E404`; any package record is a hard stop for identity review, including the already-created private tag and all tag-pinned URLs. Do not reuse that tag for a renamed package, do not move it, and perform any private-tag deletion only as a separately authorized destructive recovery action. Then obtain a fresh approval for the interactive first npm publish of the checksum-verified tarball with maintainer account 2FA and no automation write token.
8. With GitHub still private and no announcement, obtain a fresh approval for this networked registry verification command:

```bash
node scripts/verify-public-registry.mjs --package taskmem --version 0.1.0 --expected-sha256-file downloads/taskmem-0.1.0.sha256 --tag-evidence downloads/taskmem-0.1.0.tag-evidence.json --output downloads/taskmem-0.1.0.registry-evidence.json
```

Require the public npm package bytes, rendered npm README/page, repository metadata, fresh-cache `npx taskmem setup`, activation, interruption-to-resume, doctor, and uninstall to pass. The temporarily private repository links on the npm page are expected only during this verification interval.

9. Run `npm run release:check -- --ci-evidence downloads/taskmem-0.1.0.ci-evidence.json --tag-evidence downloads/taskmem-0.1.0.tag-evidence.json --registry-evidence downloads/taskmem-0.1.0.registry-evidence.json` and require `ready_for_public_visibility_approval: true` with the same tag, commit, and artifact SHA.
10. Only then obtain a fresh approval to change the existing GitHub repository from private to public. Verify the visibility unauthenticated, the immutable tag target, README rendering, repository metadata, and every demo/evidence URL. Any mismatch blocks the quiet window.
11. Treat each GitHub setting as its own external mutation. Stop and obtain a fresh approval before changing each of: topics; social preview; issue configuration; branch/security settings; and private vulnerability reporting.
12. Obtain a fresh approval to create the GitHub Release from immutable tag `v0.1.0`, the verified artifact, and changelog.
13. Obtain a fresh approval to start the quiet public window. Keep it at least 24 hours and extend through hour 48 and beyond while any gate is unresolved.
14. Only after package existence, treat each npm/OIDC setting as its own external mutation. Stop and obtain a fresh approval before configuring each of: the trusted publisher; protected `npm-stage` environment; stage-publish permission; 2FA requirement; traditional-token disallow setting; and any distinct provenance-enablement setting. Then obtain another fresh approval before creating a later-version stage with `npm stage publish`. Inspect the staged artifact without promoting it, stop again, and obtain a distinct fresh approval plus maintainer 2FA before approving/promoting that exact stage to public. Verify resulting provenance read-only; any further provenance-affecting mutation requires another fresh approval. Do not retroactively claim 0.1.0 provenance.
15. After the quiet-window gates are green, obtain a fresh approval for Show HN.
16. Obtain a fresh, action-specific approval for each personal-network post, newsletter pitch, selected community post, later Product Hunt decision, message, quotation, or outreach action. Obtain permission before identifying or quoting a reporter.

Any failed publish or registry verification produces no announcement and leaves GitHub private. If the reserved window is interrupted after publication but before passing registry evidence, record the gate incomplete and rerun the entire fresh-cache journey after maintainer capacity is reconfirmed; partial results and elapsed time never authorize public visibility. A broken published version requires an explicit versioned remediation or a separately authorized registry action; never silently replace it.

## Acceptance traceability

| Approved acceptance criterion | Implementation and proof |
| --- | --- |
| AC1 unscoped `taskmem` identity and command | Tasks 0, 8, 11; Task 14 name recheck |
| AC2 explicit, previewable, transactional, idempotent, reversible setup plus doctor | Tasks 3-6, 8, 13 |
| AC3 sentence plus consolidated confirmation activates exact facts | Tasks 4, 7, 8, 9, 13 |
| AC4 exact four new-project modes | Task 1 |
| AC5 durable resume headline; collaboration secondary | Tasks 9, 11, 12 |
| AC6 both demos from reproducible final-artifact fixtures | Tasks 8-10, 13 |
| AC7 every trust claim links to exact-artifact evidence | Tasks 8, 9, 11, 13 |
| AC8 macOS/Linux and Node 20/22/24; safe Windows refusal | Tasks 3, 8, 10, 13 |
| AC9 first-publish artifact/checksum/2FA procedure rehearsed without publishing | Tasks 8, 10, 13 |
| AC10 later stage-only OIDC and token disallow documented honestly | Task 10; Task 14 human gate |
| AC11 quiet window and five-to-seven-day sequence ready | Task 12 |
| AC12 no fabricated testers, provenance, users, or causal conversion | Tasks 11-13 |
| AC13 every external action explicitly human-gated | Tasks 12-14 |
| AC14 private CI → verified private tag → exact npm publish → rendered-page/registry proof → public GitHub order | Tasks 10, 13-14 |

## Design-section coverage

| Design section | Owning tasks |
| --- | --- |
| 1 Outcome | 7-9, 11, 13 |
| 2 Current-state boundary | 0-1, 5, 8 |
| 3 Positioning | 2, 9, 11-12 |
| 4 Setup and activation | 3-7 |
| 5 README and proof | 9, 11 |
| 6 Claims and evidence | 8-10, 13 |
| 7 Release gates | 0, 8, 10, 13-14 |
| 8 No-external-tester strategy | 12-14 |
| 9 Public sequence | 12, 14 |
| 10 Stop and advance | 12, 14 |
| 11 No-telemetry scorecard | 12 |
| 12 Ethical star loop | 11-12 |
| 13 Error handling and recovery | 1-8, 10, 12-14 |
| 14 Implementation workstreams | Phases A-D and Task 14 |
| 15 Acceptance criteria | Traceability table and Task 13 |
| 16 Approved decisions | Execution contract plus owning tests |
| 17 Primary references | Source recheck below and Tasks 4, 10, 12 |

## Human gates summary

- Repository URL confirmation before metadata edits.
- Unpublished author/committer identity rewrite approval before amend.
- npm-name checks before private-repository creation and first publish.
- Private remote creation approval after reserving the release window; visibility must be verified private.
- Private first push approval.
- Private exact-artifact CI approval and immutable `v0.1.0` tag creation/push approval after its evidence passes.
- Exact artifact first npm publish approval with account 2FA.
- Networked fresh-cache registry-verification approval after publication.
- Separate public-visibility approval only after registry evidence matches the CI artifact.
- A distinct fresh approval for each GitHub setting mutation: topics, social preview, issue configuration, branch/security settings, and private vulnerability reporting.
- A distinct fresh approval for each post-package npm/OIDC mutation: trusted publisher, protected environment, stage-publish permission, 2FA requirement, token disallow, and any separate provenance setting; another approval to create a later stage, followed by a separate 2FA approval to approve/promote that exact staged artifact.
- GitHub Release approval.
- Quiet-window start approval.
- Show HN approval only after at least 24 hours and green registry gates.
- Separate approval for every later post, pitch, message, quotation, or outreach.

## Current primary-source constraints to recheck at implementation time

- Codex global instructions: [AGENTS.md discovery](https://developers.openai.com/codex/guides/agents-md/) — global `CODEX_HOME` instructions load before project layers; `AGENTS.override.md` takes precedence when present.
- Claude Code hooks: [Hooks reference](https://code.claude.com/docs/en/hooks) — user hooks live in `~/.claude/settings.json`; SessionStart stdout becomes context; Stop can block; preserve unrelated handlers.
- Hermes hooks and global context: recheck the installed upstream snapshots at `~/.hermes/hermes-agent/website/docs/user-guide/features/hooks.md` and `~/.hermes/hermes-agent/website/docs/user-guide/features/context-files.md` before fixture freeze.
- npm trusted publishing: [Trusted publishers](https://docs.npmjs.com/trusted-publishers/) — current trusted-publisher support alone requires Node 22.14 or newer and npm 11.5.1 or newer; this lower bound does not satisfy the staged workflow.
- npm staged publishing: [Staged publishing](https://docs.npmjs.com/staged-publishing/) — current staged publishing requires Node 22.14 or newer and npm 11.15.0 or newer, and the package must already exist. Because the planned later workflow combines trusted publishing with staging, the stricter npm 11.15.0 floor governs that job.
- GitHub Actions: current official examples use [`actions/checkout@v7`](https://github.com/actions/checkout), [`actions/setup-node@v7`](https://github.com/actions/setup-node), [`actions/upload-artifact@v7`](https://github.com/actions/upload-artifact), and [`actions/download-artifact@v8`](https://github.com/actions/download-artifact).
- Launch rules: recheck the exact sources already linked in the approved design before finalizing channel drafts or operator instructions.

## Plan completion checklist

- Every approved design section and acceptance criterion maps to an owning task and executable evidence.
- Every behavior change starts with a failing focused test and ends with focused plus full verification.
- Every file path, interface, command, expected failure, expected success, and commit boundary is explicit.
- Product code and public copy are committed separately where review or rollback differs.
- No task copies or invents a TaskMem schema outside `lib/core.mjs`.
- No task treats a Coding Agent's language inference as offline TaskMem runtime capability.
- No setup preview or durable manifest stores raw user configuration.
- No generated tarball, secret, private metrics snapshot, TaskMem project state, or harness state is committed.
- No workflow can directly auto-publish a public npm version.
- No local completion claim implies a push, npm publication, GitHub Release, announcement, external validation, or star result.
