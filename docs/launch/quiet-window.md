# Quiet-window operator checklist

This is an evidence record and pause gate, not authorization to perform any prerequisite or communication.

## Entry gate

The quiet window begins only after separately authorized private repository creation, private first push, private exact-artifact CI, immutable tag creation and push with passing authenticated private-visibility tag evidence, exact npm publication, passing rendered-page and registry evidence, and the repository visibility is later changed to public.

- [ ] private repository creation has separate authorization and private-visibility readback.
- [ ] private first push has separate authorization and commit readback.
- [ ] private exact-artifact CI has separate authorization and passing matrix readback.
- [ ] immutable tag creation and push has separate authorization and tag readback.
- [ ] authenticated private-visibility tag evidence is passing and recorded.
- [ ] exact npm publication has separate authorization and package/version readback.
- [ ] rendered-page and registry verification has separate network authorization and evidence readback.
- [ ] repository visibility change has separate authorization and public-visibility readback.

Wait at least 24 hours before Show HN. Observe the quiet window through hour 48. Whenever any gate is red, the quiet window extends beyond hour 48 and no later channel is opened.

## Verification during the window

- [ ] fresh HOME and cache registry setup from the exact public package.
- [ ] rendered npm README, package metadata, and rendered package page.
- [ ] all now-public repository links from the rendered surfaces.
- [ ] both demos from the published artifact against committed references.
- [ ] taskmem doctor --json with a recorded redacted result.
- [ ] uninstall with project history preserved.
- [ ] both issue forms checked without creating an issue.
- [ ] security reporting routed to SECURITY.md without sensitive public details.
- [ ] known limitations checked on rendered and repository surfaces.
- [ ] maintainer response capacity confirmed for the current and next channel.

## Stop conditions

Any checked stop condition halts all channel activity.

- [ ] untriaged credible security report
- [ ] reproducible setup/state-loss/resume P0
- [ ] published/verified artifact mismatch
- [ ] wrong command/rendered docs
- [ ] reply backlog beyond the promised window
- [ ] no capacity for the next channel

Resume only after classification, verified fix or visible limitation, zero open P0, and response capacity.

## Checkpoint log

| Time from public visibility | Evidence reviewed | Issues by severity | Backlog age | Capacity confirmed by | Decision |
| --- | --- | --- | --- | --- | --- |
| T+0 |  |  |  |  | hold |
| T+24h |  |  |  |  | hold / eligible for separate Show HN authorization |
| T+48h |  |  |  |  | continue hold / eligible for next-channel review |
| Beyond T+48h |  |  |  |  |  |

## Sign-off record

The pending values below are a template, not evidence. Change them only from the canonical evidence after human review.

<!-- quiet-window-signoff-v1 -->
```yaml
quiet_window_status: pending
signed_off_by: ""
public_visibility_at: ""
hour_24_checked_at: ""
hour_48_checked_at: ""
signed_off_at: ""
registry_evidence_path: ""
public_visibility_readback_path: ""
entry_evidence_path: ""
verification_evidence_path: ""
hour_24_checkpoint_evidence_path: ""
hour_48_checkpoint_evidence_path: ""
response_capacity_evidence_path: ""
```
<!-- /quiet-window-signoff-v1 -->
