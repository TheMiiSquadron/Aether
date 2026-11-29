# Fixture Authority, audit and worker lifecycle

**Final M0 status: Verified and Complete.** All twelve bounded gates and 180/180 final regressions passed; [qualification and limits](M0-QUALIFICATION.md) records the selected commit-record publication profile. Authority/worker gates reuse accepted evidence with current regression checks. Disconnected execution remains unavailable, and M1 implementation remains unauthorized.

This design was introduced in authorized M0-D after checkpoint `41d8739bbdbe45ab415b922544869a4c524647f8`. It does not qualify production enrollment, the full Authority/approval system, arbitrary tools, OS containment, remote execution or later capabilities. Dated increment-only scope notes at the end are historical and superseded for milestone status by final M0 qualification.

## Private fixture trust boundary

`createPersistenceHarness()` is privileged local test composition. Its inherited Node IPC channel is private to the qualified parent and its fixed persistence child. The owner fixture controller alone receives `admin()`; a bound session receives only contextual record methods/ports. No unauthenticated HTTP operation can obtain a session, mint rules, change task controls or launch a worker. Existing Core injection routes remain default-denied and expose no listener.

These are generated synthetic principals in explicitly selected `.fixtures/m0-c-*` roots, not production credentials or device authentication. A local process already running as the owner is trusted; protecting against hostile same-user code or native/OS compromise needs later containment and credential qualification. Workers receive task/assignment/epoch only, never record-session credentials, grants or private payloads.

## Deterministic authorization at the effect

The dedicated persistence process owns `src/control/store.ts`. Each read/write/attach/readFile request must satisfy:

1. Fixed runtime-validated IPC shape/version and a currently registered, bound fixture identity context. Public port requests additionally validate the whole context and match installation, owner, assistant, session and task with their bound session.
2. Valid session/identity/task relationships, bounded lifetime, no revocation/expiry and verifiable current time. Known wall-clock rollback or freshness uncertainty denies execution; no system clock is changed to repair it.
3. An active current task and matching record resource and operation. Tasks start paused, sessions have no grants, and a task instruction alone grants nothing.
4. No matching current explicit Deny. Deny wins regardless of Allow order or specificity.
5. At least one current Allow. Otherwise Default Deny; unsupported capabilities have no permissive fallback.

Rules bind a session, its task, one operation and an exact record UUID or an explicitly administered `*` sentinel. That sentinel covers only the session's owner/assistant record namespace, not arbitrary files, other owners, global authority or other capabilities. Parameterized SQL independently enforces owner AND assistant isolation. Optimistic revisions still bind updates to the committed record revision.

Admission is recorded durably, then current facts are checked again in the transaction that performs the record effect. Successful mutation and completion audit commit together. Failure rolls the effect back; interruption leaves an admitted attempt uncertain rather than reusable success. Previously used record request IDs are denied as replay. There is no positive authorization cache. All prior sessions are revoked at persistence restart, even if their original expiry has not elapsed. No saved/disconnected grant policy is introduced.

Policy revisions advance on rule changes and session revocation. Private administration is attributed to the fixture owner, never presented as an assistant granting itself permission. Corrupt/malformed sessions, rules, task state, policy metadata or audit state fail closed rather than receiving defaults. Explicit owner `resume:true` is necessary to make a paused/stopped/recoverable task active, and a held assignment prevents activation. Resume makes work eligible; it does not start or replay it. Completed tasks are not reopened.

## Auditable state without content logging

SQLite schema 3 adds strict `tasks`, `sessions`, `rules` and `audit` tables. Session credentials are represented by SHA-256 digests in the private session table; raw tokens and those digests are both excluded from audit. Fixed audit fields contain sequence, timestamp, generated request ID, validated owner/assistant/task attribution, bounded operation/resource identity, outcome/reason, policy revision and worker assignment/epoch where applicable. No payloads, contents, parser details, credentials, SQL or raw exceptions are recorded in audit.

Audit distinguishes accepted, completed, denied, failed, uncertain and lifecycle requested/confirmed/cancelled/stopped outcomes. Invalid unverified context receives null actor attribution rather than echoing caller-supplied identity. On restart, admitted record attempts without a final result receive an uncertainty event; no request is automatically replayed. Audit queries are private owner-fixture controls and return bounded pages. No assistant-facing audit/history API is introduced.

The fixture limits are 16 durable sessions/tasks, 64 rules, 512 audit events, 16 events per audit page and a maximum 60-second session lifetime. Audit exhaustion or persistence failure blocks record effects. Safety restrictions are distinct: Pause/Stop can persist with an explicit `restricted`/`AUDIT_UNAVAILABLE` result when audit capacity is full. Owned-child termination proceeds even when intent or final audit cannot persist. The returned result distinguishes confirmed exit from uncertain durable finalization; the assignment remains fenced, and restart never resumes it automatically. There is no automatic pruning, retention policy or hidden successful audit fallback. These are engineering fixture bounds, not product defaults. Production audit access, retention, encryption/authenticity and adversarial tamper resistance remain unqualified.

## Supervised trusted fixture workers

`src/workers/supervisor.ts` launches only `src/workers/fixture.ts` with the qualified portable Node and a minimal local environment. The fixture executes timers/counters only. Profiles are a fixed reviewed enum for completion, waiting and specific negative tests; no executable path, shell, code, model, provider or arbitrary tool can be supplied.

Before spawning, the parent durably claims an active task with a unique assignment and monotonically increasing epoch. The durable assignment begins `starting`, not `running`; Running is confirmed only after the bound child acknowledgment and registry update. Only one claim can exist. The child starts idle; its actual PID is committed before any RUN command. Both peers validate fixed versioned messages, sequence and task/assignment/epoch binding; the supervisor additionally checks actual child PID. Stale/duplicate/foreign/malformed/incompatible messages fail closed and terminate only the owned child. Exit before durable startup confirmation rejects startup without hanging, and late asynchronous callbacks cannot overwrite a confirmed terminal result.

Startup is bounded at 1 second. A running worker emits progress; loss of heartbeat after 300 ms causes a failure/termination attempt, not a claim that it has already stopped. Graceful termination gets 400 ms before killing the owned process, with confirmed-exit deadline 1.5 seconds. The fixture has a separate 3-second hard lifetime. These test parameters are fixed before qualification, not guaranteed product responsiveness or hardware measurements.

`requestCancel()` / `requestStop()` report `cancel_requested` / `stop_requested`, with `exitConfirmed:false`. Acknowledgments do not change that. Terminal status requires an observed process exit and the assignment result to be persisted. A child reporting completion while still running is not complete. Naturally confirmed completion is distinguished from a concurrent cancellation request. Unconfirmable exit/ledger state remains uncertain and keeps reassignment blocked. The snapshot's process state/outcome is separate from persisted task control intent: a stored user Stop is not proof of termination.

Pause/Stop is persisted before asking the child to terminate. A confirmed cancellation leaves the task paused; Stop remains stopped. Closing fixture management does not clear a prior Stop. Running another worker requires both explicit eligibility/resume where applicable and a separate explicit start, which gets a new assignment/epoch. No automatic restart or retry exists.

## Recovery and stale assignment reconciliation

Startup preserves paused/stopped controls and marks interrupted active work recoverable. Existing assignments remain held. Reconciliation checks the recorded process: a live, reused or unverifiable PID blocks release; timeout or missing heartbeat alone never establishes absence. No unrelated process is killed. An unbound launch can be reconciled as nonexecution because RUN cannot precede durable PID binding. A confirmed absent old process permits clearing its slot but does not mark interrupted effects complete or make the task runnable.

The structured persistence lease records owner PID, child PID and nonce. Explicit `recoverStaleLease:true` can reclaim it only when the recorded processes are confirmed absent and the unchanged lease is still the one inspected. Unknown, corrupt, legacy or unverifiable leases do not auto-clear. PID reuse conservatively blocks recovery. Null-PID launch recovery is safe only under the enforced initialize-after-bind/RUN-after-bind protocols. This is a single-device trusted fixture mechanism, not distributed fencing or OS containment.

Core-crash tests run an actual separate fixture controller, abruptly terminate it, observe inherited children disconnect, reopen storage through verified stale-lease recovery, reconcile the held assignment, and confirm no automatic execution. Both recoverable work and persisted user Stop are tested. A later explicit resume/start creates a fresh assignment; stale completion cannot overwrite it.

## Versions, regressions and legacy reuse

Public Core/port contracts remain `1.0.0`. Private persistence IPC is `3.0.0`, including key-bound publication cancellation/acknowledgement and submission deadlines; incompatible versions are rejected. Worker IPC is `1.0.0`. SQLite schema 3 safely migrates validated v1/v2 synthetic records/identities and adds the control tables. Current backup manifests are `2.0.0` / schema 3; older manifests are rejected for staged review rather than silently imported or activated. Original M0-C schema-2 failure artifacts remain untouched and unqualified.

M0-C regression tests now explicitly administer paused tasks and record grants in a test-only helper; application defaults remain Deny. New Authority tests use the raw factory without that helper. Existing negative cases and strict compiler settings remain enforced.

Selected read-only legacy sources at sibling Selene revision `95377586d7b614b806cd795e7cabb22a88b1f423`:

| Component | Disposition and use |
| --- | --- |
| `core/src/authority.js`, `authority.test.js` (C02/Q01) | Rebuild per approved inventory; retain expiry, unknown-effect/denial and malformed-input scenarios. Reject global levels, JSON fallback Level 4 and permissive state repair. |
| `core/src/localAdminChannel.js`, `localAdminProtocol.test.js` (C12/C13/Q01) | Adapt fixed version/message validation, bounded handshake/lifecycle and replay-failure test patterns. No legacy custom HMAC, bearer protocol or cross-device authorization proof adopted. |
| `core/src/logger.js` (C30) | Rebuild whitelist audit responsibility; raw event spreading/append logging is not an audit/privacy design and was excluded. |
| `pebble/src/coreLifecycle.cjs`, paired tests (P01/Q01) | Adapt owned-child versus external-process distinction, bounded stop and actual observed-exit invariants; add durable assignment, binding, recovery and negative tests. No HTTP availability poll, Pebble product behavior or arbitrary executable configuration retained. |

Only source/tests were read; none were executed or changed. No private runtime data or unrelated component audit was needed. Attribution and selected-file hashes are recorded in local M0-D evidence. This is private development under Alex's authorization; no new publication/redistribution or dependency incorporation is performed.

## Remaining qualification boundaries

Historical M0-D scope (before final qualification): M0-D supplies scoped Q0-03/08/09/10 evidence and relevant regressions, not full M0 acceptance. The unexplained M0-C backup failure stays open for M0-E/Q0-07; passing regressions do not resolve its historical cause. The disconnected-authorization discrepancy remains deferred until before affected execution. Advanced Authority/elevation/one-action approvals, production enrollment, actual providers, containment, multi-device ownership, audit protection, power/OS/storage-failure guarantees and general load/cancellation qualification remain gated. M0-E is the next separately authorized evidence-review increment.
