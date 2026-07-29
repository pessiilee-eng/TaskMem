# Maintainer response playbook

Use this playbook only while a named maintainer owns an active response window. Preserve sensitive reports in the private security route and redact project content from public diagnostics.

## Classification

| Severity | Definition | Maintainer response window | Channel decision |
| --- | --- | --- | --- |
| P0 | Reproducible state loss, resume corruption, unsafe overwrite, artifact mismatch, or credible security impact. | Acknowledge within 2 hours during the reserved window; classify or route privately immediately. | Stop all new channel activity. |
| P1 | Reproducible setup, doctor, uninstall, rendered-command, or supported-platform failure without state loss. | Acknowledge the same calendar day during the reserved window. | Hold the next channel until triaged. |
| P2 | Bounded documentation, ergonomics, unsupported-environment, or feature request with a safe workaround. | Acknowledge within 2 business days. | Continue only if the backlog remains within the stated window. |

If response capacity cannot meet these windows, mark the quiet-window stop condition instead of opening another channel.

## Reproduction fields

- TaskMem version:
- Operating system:
- Node version:
- Coding agent:
- Exact command:
- Expected result:
- Actual result:
- Reproduction steps from a fresh directory:
- Redacted doctor output:
- Package integrity or artifact SHA-256, when relevant:
- Whether any `.taskmem/` state was lost or unexpectedly changed:

Never request secrets, hidden conversation content, or unredacted project data.

## Security triage

1. Move a plausible vulnerability report to the private route in `SECURITY.md`; do not ask the reporter to add exploit details to a public issue.
2. Record receipt time, affected version, reproduction status, data/state impact, and the named triage owner.
3. Treat uncertain state-loss or unsafe-write reports as P0 until reproduced or safely downgraded with evidence.
4. Keep channel activity paused while a credible report is untriaged.

## Issue conversion

Convert a public conversation into a repository issue only with the reporter's consent and after removing sensitive data. Preserve the reproduction fields, severity, first-response timestamp, evidence links, and any visible limitation. Link duplicate reports to one canonical issue instead of inflating counts.

## Versioned remediation

1. Reproduce against the reported public version and record the failing journey.
2. Add a regression test and verify the fix against a new candidate artifact.
3. Record the affected and fixed versions, commit, artifact SHA-256, and workaround or limitation.
4. Use the release runbook and a separately authorized versioned release for distribution.
5. Re-run the public journey before changing the issue state.

A published broken version is never silently replaced. Corrections use a new version or a visible limitation and preserve the original record.
