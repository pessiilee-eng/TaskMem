# No-product-telemetry launch scorecard

TaskMem has no product telemetry. This scorecard is completed manually from reproducible evidence, permissioned reports, public aggregate counters, and channel records. Leave unknown values blank and state the evidence gap.

## Reproducible operational evidence

| Measure | Time window | Denominator | Result or status | Evidence path | Limitation |
| --- | --- | --- | --- | --- | --- |
| CI matrix result |  | all required platform/Node cells | pending |  |  |
| Public-registry journey |  | attempted fresh journeys | pending |  |  |
| Doctor |  | fresh journeys attempted | pending |  |  |
| Uninstall |  | fresh journeys attempted | pending |  |  |
| Issue severity and issue count |  | all in-window issues | pending |  | duplicate and withdrawn reports noted separately |
| First-response time |  | issues receiving a maintainer response | pending |  | availability window recorded |
| Permissioned independent results |  | reporters granting quotation permission | none recorded |  | permission scope recorded per result |

For each journey, record the public version, artifact SHA-256, operating system, Node version, exact command, success/failure status, and evidence location. Do not combine a partial setup with a complete setup-and-resume journey.

## Directional evidence

Record these as directional evidence, never as product outcomes.

| Signal | Snapshot or channel timestamp | Denominator/context | Value | Source | Limitation |
| --- | --- | --- | --- | --- | --- |
| GitHub 14-day traffic snapshot: visitors/views |  | repository visibility period |  | GitHub traffic | rolling retention and repeat visits |
| Clones |  | unique cloners and total clones shown |  | GitHub traffic | full clones are not fetches |
| Referrers |  | referrers shown in snapshot |  | GitHub traffic | incomplete attribution |
| Popular content |  | pages shown in snapshot |  | GitHub traffic | views do not show task completion |
| Stars |  | total at snapshot time |  | repository | discovery signal only |
| Issue activity |  | opened/closed/duplicate issues |  | repository | self-selection and maintainer activity |
| npm download activity |  | package/version/time range |  | npm aggregate | caches, CI, retries, and repeated clients |
| Channel timestamps |  | channel, audience context, and exposure duration |  | operator log | exposure is not outcome attribution |

## Interpretation limits

- Full clones are not fetches.
- Downloads are not unique users.
- Visitors, stars, and downloads do not prove successful setup or resume.
- No ratio is causal conversion.
- Absence of a week-one independent success report is reported plainly.

Every published summary includes its denominator, time window, missing data, collection limitation, and whether an independent result may be quoted.
