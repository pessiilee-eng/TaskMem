# Release readiness evidence checklist

`npm run release:check` is a fail-closed, local-only rehearsal. It reads
optional evidence files, exercises the checkout and exact packed artifact, and
writes `dist/taskmem-0.1.1.readiness.json`. It never creates a repository,
pushes, dispatches a workflow, creates or pushes a tag, publishes a package,
changes visibility, creates a release, or announces anything.

The verdict contract is stable:

```json
{
  "kind": "taskmem.release-readiness",
  "version": 1,
  "package": "taskmem",
  "release": "0.1.1",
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

Every local gate records its exact command, exit code, duration, status, and
checkout-relative evidence path. The required set covers:

1. an initially clean tracked worktree with no non-ignored untracked files,
   the exact HEAD commit, a non-machine-local author email, and a second
   same-HEAD clean revalidation immediately before verdict emission;
2. the full checkout test suite and package metadata/allowlist;
3. deterministic artifact construction followed by an independent canonical
   checksum verification against the actual tarball bytes, plus independent
   derivation of the complete release path set from that same HEAD commit;
   the commit-derived set, manifest, and regular tar entries must match
   bidirectionally with no omission or extra path, and every entry must bind
   the Git tree mode (`100644` to `0644`, `100755` to `0755`), blob size, and
   exact blob bytes;
4. packed-artifact runtime policy plus five separately executed test commands
   for setup preview/apply/rollback/idempotence, proposal activation,
   interruption/fresh resume, sequential adapter/controller transfer, and
   doctor/uninstall;
5. deterministic demo drift, public claims plus complete launch-asset
   verification, workflow policy, and the supported current macOS host.

A missing, duplicate, extra, skipped, malformed, or failed gate cannot pass.
Generated ignored `dist/` outputs are rehearsal evidence only and remain
uncommitted. They do not make the clean gate dirty; every tracked modification
and every non-ignored untracked path does. The initial and final checks must
resolve to the same HEAD. The packed snapshot verifier rejects unsafe or
duplicate archive paths, untracked or missing commit paths, non-regular
entries, metadata drift, and any packed byte that differs from the exact
commit blob. A transient worktree mutation cannot become acceptable merely by
being restored before the final clean check.

The output path is checked before any gate runs and again before writing. Every
existing output component must remain physically inside the checkout without
symbolic links; an existing leaf must be one direct regular file with one hard
link. The default ignored `dist/taskmem-0.1.1.readiness.json` remains the safe
re-runnable destination. A symlink leaf, symlink ancestor, hard-linked leaf,
non-directory ancestor, or lexical/physical escape fails without touching its
target.

## Local readiness and legacy first-publish evidence

For v0.1.1 and later releases from the already-public repository, use the local gates as pre-release evidence and independently bind the exact green commit, immutable tag, registry bytes, and GitHub Release. The optional remote evidence schema below is retained for the historical v0.1.0 private-first-publish flow; it must not be presented as later-release authorization.

`ready_for_private_push_approval` may become `true` only when every local gate
passes for the clean exact commit. Missing remote evidence is represented as
`pending`; it is not mislabeled as a local failure.

`ready_for_package_publish_approval` remains `false` until imported
`taskmem.ci-evidence` binds that same commit and artifact SHA across the exact
Linux/macOS/Windows matrix, including Linux Node 24 syscall proof, and imported
The legacy `taskmem.tag-evidence` proves the immutable `v0.1.0` tag, private repository
visibility (`repository_visibility: "private"`), and all immutable tagged
README proof paths.

`ready_for_public_visibility_approval` remains `false` until imported
`taskmem.registry-evidence` binds the exact public tarball, package/version,
repository metadata, rendered npm page/README, fresh HOME/cache, and complete
downloaded-artifact journey to the same commit, tag, and SHA.

Optional evidence is imported only from direct regular files inside the
checkout:

```sh
npm run release:check -- \
  --ci-evidence dist/private/ci-evidence.json \
  --tag-evidence dist/private/tag-evidence.json \
  --registry-evidence dist/private/registry-evidence.json
```

The three evidence layers are strictly ordered: tag proof requires CI proof,
and registry proof requires both CI and tag proof. A commit, artifact, package,
repository, tag, visibility, matrix, syscall, tagged-path, page, metadata, or
journey mismatch fails closed. Recording any external mutation also invalidates
the rehearsal.

This verdict only says whether the next separate approval may be requested.
It is never an approval and never performs the approved action.
