# Release readiness evidence checklist

This local checklist records evidence; it performs no external mutation.

```json
{
  "ready_for_private_push_approval": false,
  "ready_for_package_publish_approval": false,
  "ready_for_public_visibility_approval": false,
  "external_mutations_performed": false
}
```

`ready_for_private_push_approval` may become true only on a clean reviewed commit after the frozen Node 24 suite, artifact verification, demo drift check, workflow-policy tests, and diff/scope checks pass.

`ready_for_package_publish_approval` remains false until private CI binds the exact commit and artifact SHA across seven cells and `taskmem.tag-evidence` proves the immutable tag, all tagged proof paths, and `repository_visibility: "private"`.

`ready_for_public_visibility_approval` remains false until `taskmem.registry-evidence` binds the public tarball bytes to the same commit/artifact and proves a fresh public journey, final repository metadata, and the rendered npm README and rendered npm page.

Keep `external_mutations_performed: false` throughout local rehearsal. Repository creation, push, workflow dispatch, tag push, package publication, stage creation, promotion, visibility changes, releases, and announcements each require the separate approvals in the operator runbooks.
