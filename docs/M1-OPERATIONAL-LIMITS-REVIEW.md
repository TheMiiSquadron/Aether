# M1 operational limits — proposal for review

**Subsequent approval, November 29, 2026:** the Founder approved the coordinated follow-up, refined the total allocation to 63.5 MiB ordinary + 256 KiB critical + 256 KiB enrollment, and approved portable owner-held-key encrypted exports. See [current implementation contract and qualification status](M1-B-OPERATIONS.md). The analysis below is preserved as the historical proposal; its “not implemented” statements describe that review date, not subsequent source work. At that proposal checkpoint, personal deployment and publication were held. The [later deployment and separate correction checkpoint](M1-B-OPERATIONS.md#independent-publication-corrections) supersede that historical status; publication remains held.

**Subsequent CPU finding:** the historical minimized-polling description below relied on renderer visibility. On NOVA, a minimized Electron window was measured with document.hidden=false. The qualified candidate now uses trusted window lifecycle signals and suspends nonessential display work while minimized, hidden or unfocused; its unchanged resource limits passed three repeat pairs. See [focused correction and retained failures](M1-B-OPERATIONS.md#focused-idle-cpu-correction).

November 29, 2026. Read-only analysis of the accepted M1-B implementation at `ef82e312e90cea467ec07fbe3b1c65ac8e6dd963`. **No limits, renewal, audit or revocation policy has been changed. M1-C remains held.** Estimates are calculations from the source and synthetic audit format, not a day-long usage observation.

## Current behavior and exhaustion

`homes/windows/src/renderer.tsx` polls every three seconds while `document.hidden` is false: about 1,200 status requests per visible hour. An unfocused but still visible Home normally continues polling; a minimized/hidden Home skips polls. Initial connection, manual refresh/renewal, rejected requests and other operations add traffic.

`core-service.ts` increments a counter in the TLS connection callback and closes that connection after 10,000 admitted requests. `session.renew` rotates the session token/lifetime but does **not** reset this counter. A new mutually authenticated connection does reset it. At the present polling rate the counter lasts about **8 hours 20 minutes of uninterrupted visible use**, slightly less with other operations. Long hidden periods may expire the ten-minute idle session; existing-credential reauthentication then starts a new connection. This does not replenish disk audit capacity.

Each current successful status row is **120 bytes**, including its newline. Roughly 8,739 such rows fill the 1 MiB audit: about **7 hours 17 minutes of visible polling**. Session/denial/manual events shorten that interval. The pre-append capacity check can exceed the nominal cap by one bounded record; it is not unlimited growth. The audit persists across Home reconnects and Core restarts and has no retention/maintenance mechanism.

| Visible use each day | Polls/day | Status-only audit/day | Approximate audit exhaustion |
| --- | ---: | ---: | ---: |
| 1 hour | 1,200 | 141 KiB | 7.3 such days |
| 2 hours | 2,400 | 281 KiB | 3.6 such days |
| 4 hours | 4,800 | 563 KiB | 1.8 such days |
| 8 hours | 9,600 | 1,125 KiB | Before the first full workday ends |

When audit append fails or capacity is reached, the Core returns `AUDIT_UNAVAILABLE` and ends the session. Reconnection cannot fix it. Credentials/permissions do not become permissive: normal operations fail closed. Auth/status audit failure also blocks the current UI revocation route, because `main.ts` requires `broker.view().state === 'connected'` before showing its revocation confirmation. **Already-revoked trust remains denied**, but the owner's ability to initiate revocation through that UI is unavailable in this failure state. This must be addressed before relying on later personal-data/execution capabilities.

The separately bounded lifecycle diagnostic file stops appending at its own capacity; it is not a substitute for the security audit.

## Recommended policy — not implemented

1. **Keep the 10,000-request limit; renew the transport before exhaustion.** Expose an authenticated remaining-budget signal to the broker and start a fresh mutually authenticated connection around 8,000 requests. Drain bounded in-flight requests without extending their existing five-second deadlines. Revalidate current credentials, revocation, installation/role/version and operation permissions. Preserve Pause/Stop, uncertain outcomes, idempotency keys and fresh approval requirements. Do not replay mutations merely because a new connection exists. Failed reauthentication leaves Home visibly disconnected; it does not fall back to weaker trust.

2. **Separate routine status observations from security decisions.** For future successful non-sensitive `home.status` polls, propose one explicitly identified aggregate per 60-second window, retaining count, first/last time and relevant boot/connection/profile identifiers without tokens or content. Continue checking trust and authorization on every request. Individually retain enrollment, authentication/session transitions, revocation, authorization denials, policy/credential changes, failures, integrity anomalies and later protected effects. No retrospective aggregation or deletion of existing raw records. Approving this changes future audit representation; it is not merely a storage optimization.

3. **Bound managed audit storage at 64 MiB, with 4 MiB segment targets.** Include a 256 KiB control reserve within that total, not in addition to it. Issue visible warnings at 48 MiB and an urgent maintenance warning at 60 MiB or earlier when append/rotation fails. Enforce projected append/segment size against the hard quota before admitting normal effects. Seal segments with sequence ranges, integrity hashes and verifiable ordering, using qualified publication/recovery primitives. Never overwrite an existing segment, silently drop security events or create an unbounded archive directory.

4. **Use owner-reviewed maintenance initially; no automatic deletion.** Offer a bounded, explicit local export with integrity verification and an auditable receipt, then separately confirm removal from managed storage. The user must be told what time/sequence range is being removed. No cloud export, external disclosure or automatic archive accumulation is implied. If maintenance is declined or cannot be verified, keep normal operations denied at capacity. A later automatic retention period would require its own explicit policy approval.

5. **Keep revocation and actual Pause/Stop independent of ordinary audit quota.** Qualify a separately verified local owner control path, with confirmation and a durable, idempotent restriction/control receipt using reserved capacity. It must remain usable when the normal connection is expired, disconnected or audit-blocked, without granting ordinary data/tool access. Repeated revocation should reuse its durable restriction rather than fill storage. A logical reserve does not guarantee physical disk availability: never acknowledge durable revocation without verified persistence. If storage prevents persistence, deny current effects, stop owned work where applicable and report the remaining uncertainty explicitly; do not claim restart-safe revocation that was not written. Existing M0 degraded-audit Stop behavior remains a requirement, not an exception to remove.

With 60-second status aggregates of roughly 180–256 bytes, eight visible hours would contribute approximately 84–120 KiB/day before security events, versus about 1.1 MiB today. The proposed 64 MiB budget therefore provides substantial headroom but is not a promised retention duration; real M1-C/D workloads must be measured.

## Qualification required after approval

Use synthetic fixtures and injected counters/clocks rather than multi-hour polling. Cover rollover with pending requests, expiring/revoked credentials, permission changes, interrupted/uncertain sends, forbidden automatic replay, duplicate/failed segment publication, sequence/hash validation, crash recovery, quota and actual write failures, control-reserve exhaustion, fresh-owner confirmation, verified export and declined maintenance. Confirm Stop/Pause/revocation remain authoritative and that a storage failure never produces a false durable-success acknowledgement. Retain existing M0 evidence and run only affected regression paths plus required final gates.

Recommended review decision: approve or revise these five policy items before implementation. The current limits remain unchanged pending that decision. Source review and calculation evidence are retained at `.evidence/m1-b-followup/limits-estimates.json`.
