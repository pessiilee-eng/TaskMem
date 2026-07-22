# Later releases: protected staged publishing

Source requirements checked: 2026-07-22 against the official npm trusted-publishing, staged-publishing, and GitHub Actions documentation.

These are release-job prerequisites, not runtime requirements:

- Trusted publishing requires GitHub-hosted runners, Node >= 22.14, and npm >= 11.5.1.
- Staged publishing requires Node >= 22.14 and npm >= 11.15.0; the package must already exist.
- Configure the exact repository/workflow as the npm trusted publisher and use the protected `npm-stage` environment.
- Configure package publishing to require maintainer two-factor authentication and token disallow for traditional write tokens.
- Keep workflow permissions at `contents: read` and `id-token: write`; do not provide an npm token.
- Preserve and verify provenance when npm's documented prerequisites are satisfied. Any provenance-enablement or provenance-affecting mutation requires separate authorization.

Every workflow dispatch requires both artifact bindings from the approved read-only evidence:

- `expected_commit`: the exact 40-character lowercase hexadecimal commit to stage. The workflow rejects a different `github.sha`.
- `expected_artifact_sha256`: the exact 64-character lowercase hexadecimal SHA-256 of the approved tarball. The workflow rebuilds the tarball and rejects different bytes before stage creation.

The operator sequence is deliberately split:

1. Complete the exact-artifact checks and review the proposed version, commit, checksum, trusted-publisher mapping, protected environment, and package settings read-only.
2. Stop for fresh explicit user authorization to dispatch `.github/workflows/publish-staged.yml`. The protected environment creates a stage with only `npm stage publish` and does not approve or promote it.
3. Inspect the staged artifact read-only. Compare its version, integrity, provenance, repository metadata, and contents with the approved artifact. Do not promote it.
4. Stop again for a distinct fresh explicit user authorization. The maintainer must complete maintainer 2FA before approving/promoting that exact staged artifact to public.
5. Verify the public version, bytes, repository metadata, rendered page, and provenance read-only before any release announcement.

This release toolchain does not raise TaskMem's Node 20 runtime floor. Stage creation and 2FA approval/promotion must never share one authorization.
