# Contributing to TaskMem

TaskMem accepts focused fixes, tests, documentation corrections, and reproducible compatibility reports. Keep changes narrow and preserve the security and installation boundaries documented in `SECURITY.md`.

## Local setup

Use macOS or Linux with Node.js 20 or newer. From a clean checkout:

```bash
npm ci --ignore-scripts
npm test
```

`npm test` runs the portable source suite on the declared Node.js 20+ runtime floor. It does not build the frozen release artifact.

The suite must use the checkout and temporary HOME/project roots. Do not make tests depend on a globally installed TaskMem runtime or personal coding-agent configuration.

## Artifact and demo gates

The reproducible release path is intentionally stricter: use Node.js 24.15.0 and npm 11.12.1 for artifact construction and `npm run release:check`. This pin is a release-builder requirement, not the runtime or ordinary contributor floor.

Build and verify the exact local release artifact without publishing it:

```bash
node scripts/build-release-artifact.mjs
node scripts/check-runtime-policy.mjs dist/taskmem-0.1.0.tgz
node scripts/verify-packed-artifact.mjs dist/taskmem-0.1.0.tgz
```

Check that generated demo evidence still matches that exact tarball:

```bash
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --check
npm run test:demos
npm run test:artifact
```

If an artifact change intentionally changes the proofs, regenerate all five demo outputs only with:

```bash
node scripts/generate-demos.mjs --tarball dist/taskmem-0.1.0.tgz --write
```

Do not edit generated demo JSON or SVG by hand. The fifth output is the first-use/new-project walkthrough, derived from the same packed activation and fresh-resume evidence.

## Claims and documentation

README or public claim changes need matching evidence from tracked source, tests, or deterministic generated proof. Use immutable release-tag URLs for evidence intended to render outside GitHub, and never replace a limitation with broader wording than the implementation supports.

## Issues and security

Use the setup or bug issue form and redact doctor output before submitting it. Do not paste `.taskmem` project content, secrets, provider configuration, or complete chats.

Report vulnerabilities through [GitHub private security advisories](https://github.com/pessiilee-eng/TaskMem/security/advisories/new), not a public issue.
