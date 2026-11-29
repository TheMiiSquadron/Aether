# M0 qualification and closure

**Status: Verified and Complete — November 28, 2026, NOVA / America/Chicago.** Alex accepted commit-record publication and authorized closure and checkpoint publication conditional on all twelve original M0 gates passing. Those conditions are satisfied within the bounded profile below. M1 implementation is not authorized.

## Qualified profile and execution

Windows x64 / NTFS on NOVA; isolated Node 26.13.1, TypeScript 7.0.2, Fastify 5.12.8, Ajv 8.20.0, better-sqlite3 13.2.0 / SQLite 3.54.1. Dependency pins, runtime and planning baseline were preserved. No dependencies were installed or substituted.

Final strict typecheck and build passed. **180/180 tests passed**, zero failed/skipped/cancelled, **134,403.478 ms**. This includes the previous 109 cases, 68 commit-record cases and three explicit default-profile invalid-snapshot checks. Existing rename-specific tests select the retained comparison publisher; commit-record integration and held-child checks use the accepted default without opting in.

The first final-pass run passed 178/180. Two test seed assumptions had become invalid after changing the default: the cancellation check counted an earlier committed seed and the legacy compatibility seed used the new format. Explicit legacy seed selection corrected the setup without weakening assertions or changing application behavior. Both runs and failure details are preserved locally.

Before execution, limits were fixed at 20 seconds per test, 180 seconds per test process, 60 seconds for typecheck/build, 500 ms for publication and the existing 5-second request deadline including queue time. Existing synthetic limits remain: 16 records/files, 1,024-byte payloads and an 8-MiB database. No thresholds were relaxed after failure. These are qualification bounds, not general production capacity promises.

## Original qualification gates

| Gate | Acceptance and supporting result | Status |
| --- | --- | --- |
| Q0-01 Contracts/toolchain | Reused accepted locked runtime/native/license evidence; final strict compile/build, bounded schemas, invalid/versioned input and Core contract regressions pass | Passed |
| Q0-02 Identity/isolation | Installation/owner/Selene IDs persist across restart; synthetic owner/assistant isolation and caller-context rejection pass | Passed |
| Q0-03 Authority | Default Deny, explicit Deny precedence, task/resource scope, expiry/revocation/unverifiable context and unauthenticated-interface rejection pass; disconnected execution unavailable | Passed |
| Q0-04 Persistence boundary | SQLite remains outside Core in a supervised process; validated IPC, storage failures and concurrent control responsiveness pass | Passed |
| Q0-05 Crash consistency | Controlled record/file interruption, rollback, partial/orphan recovery and native storage-error regressions pass without false success or silent reset | Passed |
| Q0-06 Migration | Supported v1/v2-to-v3 migrations preserve data/IDs; interrupted or incompatible migrations retain recoverable state and reject destructive reset | Passed |
| Q0-07 Backup/restoration | Selected default publishes stationary validated snapshots; coherent changing records/files, integrity/relationship checks, missing/corrupt/incompatible rejection, no-replace collisions, legacy reads and separate restricted restoration pass | Passed |
| Q0-08 Lifecycle | Fixed trusted workers start/monitor/cancel/stop with bounded observed-exit behavior; crashes/protocol failures and uncertain outcomes remain explicit | Passed |
| Q0-09 Ownership/recovery | Concurrent/stale assignments, actual controller interruption, Pause/Stop/revocation preservation, reconciliation and no automatic replay pass | Passed |
| Q0-10 Audit/diagnostics | Actor/task/outcome attribution, fixed correlated failure metadata, redaction canaries and audit/storage-failure behavior pass | Passed |
| Q0-11 Responsiveness/limits | Declared latency/RSS/CPU/cancellation thresholds pass under bounded combined fixture load | Passed |
| Q0-12 Preservation | 357 prior evidence/planning/pin/runtime/instruction files plus nine previously hashed legacy/failure-artifact files checked before closure, with no unexpected changes; original Selene clean/unchanged | Passed |

The other eleven gates reuse applicable accepted M0-A through M0-E evidence; the complete current regression suite rechecked affected paths. No historical investigation or reinstall was repeated.

## Publication and recovery evidence

Commit-record format 1.0.0 is now the default in the store, supervisor and worker. Snapshot contents stay stationary. An exclusively created, flushed and closed temporary record is linked once to its final name with no replacement. Existing preparation, manifest 2.0.0/schema 3 verification, single-link data policy, Authority and restricted restoration are preserved. Only the narrowly validated record alias may have two links after interrupted/failed cleanup. The original publisher remains available explicitly for comparison.

Both complete backup and restoration operations published while a real native child database-file handle remained open: **60 ms / 46 ms** publisher elapsed time. Full operation times excluding fixture setup/helper startup were 132/81 ms. No directory rename, blanket EPERM retry or copy fallback was used.

Collisions (including immediately before publication), changed staging/candidates, invalid records, missing/altered objects, cancellation through validated out-of-queue IPC, deadlines, pre/post-publication process exits, lost acknowledgement, late/uncertain results and temporary-link cleanup all pass. Permanent EPERM, unsupported link and cleanup-denial cases are explicitly injected failure classes; no real ACL-denial or unsupported-volume experiment is claimed. Legacy `.complete` backups and `.review` restorations remain readable under supported manifest validation; `.pending` snapshots never auto-promote. Restored data never replaces the active store or reactivates permissions.

Final combined load measured Core p95 0.229 ms / maximum 1.080 ms, aggregate RSS 330.98 MiB and cancellation with confirmed termination at 520.877 ms; all predeclared thresholds passed. Measurements apply to these fixtures/device only.

## Remaining limits and M1 readiness

- Atomic commit-record visibility and no-replace final-name creation are distinct from a multi-file power-loss transaction. **Physical power-loss durability remains unverified.** Parent-directory metadata ordering and hardware/controller behavior are not established by file flushes alone.
- Other filesystems and non-Windows platforms remain unverified. Unsupported link operations fail closed without copy fallback.
- The spontaneous historical EPERM cause remains unestablished. Removing directory publication avoids the reproduced child-handle mechanism; it does not prove historical causation or eliminate all filesystem failures.
- This is a trusted, bounded synthetic foundation. No arbitrary executable tools, production authentication, hostile-writer OS containment, live model/provider or unrestricted restoration is qualified. Synchronous OS calls cannot be preempted; late or ambiguous results remain uncertain and fenced for manual reconciliation. No automatic replay or reconciliation UI was added.
- Disconnected execution remains unavailable; the policy discrepancy must be resolved before enabling it. Voice/custom voices and other roadmap deferrals remain unchanged.

M0 is ready to support a separately authorized M1 increment. Review a minimal Windows Home, qualified local LM Studio/model/context path, streaming/cancellation, ordered conversations/private drafts and explicit ordinary-memory controls under the approved roadmap. Qualify authenticated owner composition before exposing record controls; the private fixture administrator is not a production interface. M1 remains inactive until separately authorized.

Full command output, predeclared acceptance, original failures, preservation hashes and the consolidated report remain local under `.evidence/m0-final/` and `.evidence/m0-e/`. Diagnostic evidence, fixture databases, native binaries and runtime/cache files are intentionally excluded from Git. Source qualification fixtures and runners are included for reproducibility. Canonical planning documents and all dated evidence remain preserved.
