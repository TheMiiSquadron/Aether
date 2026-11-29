# Aether persistence architecture

## Accepted commit-record publication (November 28, 2026)

Commit-record publication is the default in the private fixture store, supervisor and worker. The original `rename` publisher is retained only as an explicitly selected comparison/reference; neither mode is exposed as an unauthenticated route. No dependency, public Core contract, private IPC version, database schema or manifest version changed.

New snapshots stay at `backups/<UUID>.object` or `restores/<UUID>.object`. Existing preparation, SQLite relationship checks and exact inventory/hash/identity sealing apply. The backup database is explicitly flushed after normalization and verification; managed files, restoration copies, manifests and commit candidates use exclusive creation, file flush and close. A manifest alone is not publication. The publisher writes `<UUID>.commit.tmp`, flushes/closes it, yields for validated cancellation, revalidates the sealed object and record identity/bytes, then calls `linkSync` exactly once to create `<UUID>.commit.json` without replacement. Generic EPERM is never retried and there is no copy fallback. Both names are outside the sealed object directory.

Commit-record format `1.0.0` binds kind, publication/request IDs, generated object name, installation ID, manifest digest and restricted activation. Only this separately validated record format permits two hard links, and only when the expected temporary name references the same file and bytes. All snapshot data retains the single-link rule. Temporary-link deletion is post-publication cleanup: failure retains a readable committed record and its temporary link, not a false rollback. No code subsequently writes through either link. This is logical immutability within the trusted fixture profile, not OS containment against another writer.

`publishedSnapshot` reads new records and legacy `.complete`/`.review` directories. An invalid record fails closed; an uncommitted object or temporary record cannot fall back to a legacy interpretation. Conflicting new/legacy names are rejected. Legacy `.pending` directories are never promoted. New restoration objects remain separate restricted review snapshots and never activate data or permissions.

The original five-second submission deadline, validated out-of-queue cancellation and durable intent/acknowledgement fence remain in effect. The publication phase retains a 500-ms budget; no new retry class is assumed. Late or ambiguous commits return `UNCERTAIN` and require reconciliation; a committed snapshot is never replayed or deleted to simulate cancellation. Process death after intent creation leaves the fence, including before the final record exists. An abandoned object before intent creation remains unpublished; startup neither promotes nor deletes it. Existing directory-entry capacity bounds remain conservative (records and retained temporary entries also consume the bound).

The hard-link operation provides no-replace namespace publication on the qualified filesystem, not a multi-file physical power-loss transaction. File flushes do not establish parent-directory metadata ordering on every platform/device. Physical power-loss durability, other filesystems and non-Windows platforms remain unverified; unsupported link errors are terminal. No native helper, elevated process or additional dependency was introduced. Evidence, measured results, initial failures and disposition are recorded in [the prototype report](../.evidence/m0-e-commit-record/REPORT.md).

## Earlier shared-publisher implementation

The following retained comparison design and dated increment observations are historical. Partial/inactive recommendations below are superseded by the accepted default above and [final M0 qualification](M0-QUALIFICATION.md). The rename comparison itself remains unqualified for held-child EPERM; it is not the selected publication profile.

**Current M0-E shared-publisher prototype:** Private persistence IPC is now **3.0.0**; database schema 3, manifest 2.0.0 and public Core contract 1.0.0 are unchanged. The dated increment descriptions below are historical. [Prototype evidence](../.evidence/m0-e-publisher-recovery/REPORT.md) and the consolidated report record the actual qualification and unresolved EPERM limitation.

Both backup and restoration use `publication.ts`: up to three Windows rename attempts, delayed by 25 ms and then 100 ms, with a 500 ms monotonic recovery budget and the original five-second submission-to-reply IPC deadline. Only `EBUSY` from `rename` is eligible; generic `EPERM`, validation errors and permission denial are terminal. Retries revalidate exact manifest/DB/managed-file bytes, directory/file identities, ownership paths and inventory; semantic SQLite checks are reused only for identical data. The destination guard is repeated immediately before each rename. It remains a trusted single-publisher check, not atomic no-replace protection against another local actor.

The five-second deadline is carried on the versioned request using the qualified same-machine Windows monotonic clock, checked at receipt/execution/publication and never reset for retries. Cancellation uses a separate fixed schema, exact operation ID and opaque per-operation key; it updates only an AbortController outside the serialized database queue. Closing the harness requests cancellation before shutdown. A cancellation request is not proof of cancellation: the original reply reports cancelled-before-commit, completed, or uncertain. Individual synchronous OS/validation calls cannot be preempted by this JavaScript budget; an overrun prevents another attempt. A rename that commits late is logged as `published-late`, returns `UNCERTAIN` and stays fenced for reconciliation, while the supervisor retains its five-second timeout/termination behavior.

Before publication, a flushed `.publication-intent.json` outside the snapshot records a pending operation. Only the matching supervisor acknowledgement can remove it after successful publication. Unknown/wrong keys cannot clear it. Crash, acknowledgement loss or an ambiguous rename leaves the intent across restart and blocks new publications with `RECOVERY_REQUIRED`; existing records remain independently scoped. There is deliberately no automatic replay, promotion, restore activation or automatic intent-clear API. Resolving a retained intent requires explicit manual reconciliation under review. Request deduplication is bounded to a worker lifetime; this is not a general distributed exactly-once protocol.

Deterministic tests use fresh synthetic fixtures, nonprivileged owned Windows handles and separately labelled injected failures. `tools/qualify-publisher-recovery.mjs --full` runs strict compilation and the affected full regression suite using the pinned portable Node runtime. Set up output remains under `.cache`, `dist`, `.fixtures/m0-c-*` and `.evidence/m0-e-publisher-recovery`; earlier evidence is preserved. **The reproduced child-file EPERM condition is not automatically recovered; Q0-07 remains Partial.**

**M0-E qualification update:** [Consolidated report](../.evidence/m0-e/QUALIFICATION-REPORT.md) records eleven passed bounded gates and partial Q0-07. New request/phase/native-code diagnostics localized a normal failure to backup publication (`EPERM`) without identifying its underlying cause. A separately demonstrated existing-target overwrite defect was repaired with an explicit publication-entry guard; no retry or speculative `EPERM` fix was introduced. Original failure evidence is unchanged, and M0 is not recommended Verified/closed.

**M0-D extension, November 28, 2026:** The storage foundation below now includes schema 3, exact private IPC `2.0.0`, current record authorization and durable audit/task state. [Authority and worker design](authority-and-workers.md) describes the added trust boundary, structured lease recovery and updated qualification limits. Original M0-C evidence is historical and unchanged. The backup failure and disconnected-authorization discrepancy remain open.

This implementation is a private **synthetic-fixture harness**, not a production storage or authentication endpoint. It is not wired to an unauthenticated Core operation. Existing `core.status` truthfully reports Core backends unavailable, and protected requests still return 401. No new dependency, global runtime change, installation, listener, autostart or legacy data import is involved.

## Components and trust boundary

- `src/persistence/supervisor.ts`: qualified-runtime child launch with a minimal environment, correlated requests, 16-request admission bound, 5-second request deadlines, validated replies, graceful close with kill at 1 second and confirmed-exit deadline at 2 seconds. Pending mutations become uncertain on timeout/death; pending reads become unavailable. No automatic restart/replay. Concurrent close calls share one shutdown.
- `protocol.ts`: fixed frozen schemas for every request/result/error, contextual port read/write, records, files and backup manifest. IPC version `1.0.0` is exact. Both peers validate bounded data without coercion, defaults, removal or untrusted schema compilation. Payloads contain neither SQL nor arbitrary filesystem paths. Wrong/corrupt/uncorrelated replies terminate the child.
- `worker.ts`: private inherited IPC channel, serialized operation queue and generic errors. Unexpected failures log bounded operation/error-name/error-code metadata to `.evidence/m0-c/worker-diagnostics.jsonl`; raw messages, payloads, SQL and paths are excluded. This is scoped diagnostic evidence, not the protected audit system required in M0-D.
- `store.ts` / `schema.ts`: the child owns better-sqlite3. No driver import or synchronous SQL occurs in Core/supervisor. The integration test imports the driver separately to construct/inspect its own synthetic malformed/historical fixtures.
- `paths.ts`: existing canonical `.fixtures/m0-c-*` roots only, fixed/generated children, exclusive file creation, byte-bounded reads and file fsync. Root/component junctions/symlinks and hard-linked files are rejected. This is path hygiene for a trusted local process, not race-proof OS containment against a hostile local user.

An exclusive nonce lease at `.persistence.lock` prevents two harness supervisors from opening the same root. The parent removes only its exact lease after observed child exit. If the parent itself crashes, a stale lease can remain and blocks reopening for review; it is never silently stolen or removed. M0-D adds explicit structured stale-lease recovery only after the recorded processes are proven absent; unknown or unverifiable leases stay blocked. The lease is not distributed fencing or a production security boundary. Startup state is a snapshot, not live telemetry.

## Stable identities and interfaces

Schema version 1 creates three distinct UUIDs in `identities`: `installation`, `owner.initial`, `assistant.selene`. They are local identifiers, not device keys or authenticated grants. Named `owner.synthetic` / `assistant.synthetic` slots can be provisioned only through the explicitly invoked private fixture control channel. Names map to durable IDs; scope tokens are per-process and revoked at restart, while fixture task/control records are now durable under M0-D.

The privileged fixture controller can acquire one of four synthetic owner/assistant combinations. A session captures its scope in the child and starts paused with no grants. Record input cannot supply or change owner/assistant IDs. `PersistencePort` validates the full versioned input and compares every context field with the bound session before issuing IPC. Every record method also enforces current policy inside persistence; convenience methods do not bypass it. Provider interfaces have no implementation.

```typescript
// Compiled test/composition code; root must already be a new .fixtures/m0-c-* directory.
const persistence = await createPersistenceHarness({ root });
try {
  const session = await persistence.session();
  const recordId = randomUUID();
  // Explicit trusted owner-fixture setup; no default permission is inferred.
  await persistence.admin({ kind: "task.state", taskId: session.context.taskId, state: "active", resume: true });
  for (const operation of ["read", "write"] as const) {
    await persistence.admin({ kind: "rule.put", token: session.context.sessionId,
      operation, resourceId: recordId, effect: "allow", expiresAt: session.expiresAt });
  }
  const record = await session.write(recordId, 0, { synthetic: "fixture" });
  const reply = await session.port.read({
    contractVersion: "1.0.0", requestId: randomUUID(),
    context: session.context, payload: { recordId: record.id },
  });
} finally { await persistence.close(); }
```

`read` returns a record or null in the fixture API. The existing port maps missing records to `UNAVAILABLE`; write returns the incremented revision. Expected revision zero creates a record, while updates require the exact committed revision. Stale/global-ID collisions fail without changing another scope. Data is scoped by both owner and assistant in parameterized SQL predicates. This narrow fixture isolation does not qualify expiry/revocation, explicit-Deny precedence, record lifecycle, projects, delegation or production authorization.

## Schema and transactions

Strict tables hold identity slots, managed-file metadata, scoped records and format metadata. Foreign keys and a scope index are mandatory. Records have UUID identity, owner/assistant IDs, positive revision, bounded JSON and optional managed-file ID. File metadata records UUID, SHA-256 and byte size. The record/file relationship commits transactionally.

Startup rejects unsupported versions, nonempty unversioned databases, extra/malformed schema objects, unexpected format metadata, invalid identity/record data and integrity failures. Expected SQL definitions, keys/indexes/constraints, foreign-key relationships and `quick_check` are checked before use. The reserved SQLite object filter uses literal `GLOB 'sqlite_*'`, avoiding LIKE's underscore wildcard. Corruption never resets into an empty store.

Fresh creation commits v1 atomically; v1-to-v2 creates verified format metadata in an explicit `BEGIN IMMEDIATE` transaction and advances `user_version`. It preserves identity IDs and records. An interrupted migration leaves supported v1; a later explicitly started process can complete it. This is a synthetic Aether migration, not automatic migration of a Selene database. The test's independent SQL fixture is `test/fixtures/schema-v1.sql`.

WAL and `synchronous=FULL` are set and checked on the live connection. Startup returns measured SQLite version and actual profile checks. Database busy timeout is 1 second; page limits bound the file to 8 MiB using its actual page size, and automatic checkpoints occur at 32 WAL pages. There are at most 16 records, 16 retained managed file versions, 1,024 UTF-8 bytes of record JSON and 1,024 bytes per managed file. Existing M0-B JSON/IPC tree limits also apply. These are fixture parameters, not user policy defaults or capacity promises.

## Managed files and interruption

Files are immutable, generated UUID `.bin` objects, never caller paths. A write stages an exclusively created file, flushes its bytes, renames it into managed storage, then transactionally commits file metadata and record revision. Only a confirmed commit yields success. The externally visible reference is `{id,sha256,size}` with no absolute path. Reads verify content size/hash; there is no unrestricted filesystem read operation.

After an interruption, a stage or published file without metadata is quarantined, preserving the previous record. If metadata committed, the new record/reference is recovered and checked. Referenced missing/corrupt content restricts the store; it is not reported as a successful record. Unreferenced content is retained as quarantined evidence rather than silently deleted. Previous managed versions stay in the metadata set and count against the quota; no retention/purge policy is invented. Quarantine is capped at 64 entries and excess state requires review.

Tests deliberately exit the child before/after record commit, after staging/publication and before migration/backup/restore publication. Results distinguish rollback, committed-but-unacknowledged writes and uncertain outcomes. This demonstrates process-interruption behavior, **not** loss of power, directory-entry flush guarantees on Windows, failed hardware, full-disk handling or universal zero data loss. No transaction can claim to atomically commit an unrelated external action.

## Backup and restore boundary

All child operations are serialized. Backup uses SQLite's supported backup API while subsequent fixture writes wait, copies/flushes the immutable managed files in the snapshot, normalizes the captured standalone database to DELETE journaling, then validates the set. Current manifest `2.0.0` records schema version 3, installation lineage, database hash/size, exact managed-file inventory, synthetic-only scope and restricted activation. A `.pending` directory is published as `.complete` only after validation. Prior complete sets are preserved on failure. Each root permits at most 16 backup sets and 16 restore stages; nothing is automatically purged or scheduled.

Restore accepts a generated backup ID from that fixture root, validates versions/hashes/schema/identities/file inventory and relationships, copies into a new `.pending` restore directory using exclusive flushed writes, revalidates, then publishes `.review`. It never replaces active storage or enables restored retrieval. Active newer records remain intact. Identity values in the snapshot identify lineage only; they confer no recovered device trust. If publication is interrupted, the pending set remains inactive and is not automatically resumed or published.

These plaintext local synthetic sets use checksums for accidental integrity, not authenticated protection against an attacker who can replace the manifest too. Production encryption, keys/ACLs, current correction/forgetting/revocation reconciliation, selective restore/activation, schedules/retention, other devices and credentials are unimplemented and gated. Schema versions other than the supported snapshot format are rejected. No private user records are eligible for this harness.

One intermediate backup returned a generic failure after a valid pending manifest/database had been created. That incomplete artifact remains preserved. A read-only follow-up verified its schema/hash/size; 12 additional backup/restore pairs passed. The original error code was not captured, so the cause remains undetermined and the intermittent failure remains open. Diagnostic code capture was added for future unexpected failures; no automatic retry or success substitution was introduced.

## Legacy adaptation

Verified sibling original: `A:\OneDrive\Desktop\VS Code\Personal\Selene`, HEAD `95377586d7b614b806cd795e7cabb22a88b1f423`, initially clean. Read-only sources:

| Source | Selective use |
| --- | --- |
| `core/src/conversationStore.js` | Adapt explicit transaction/rollback, strict schema verification, version rejection, parameterized scope predicates and internally generated UUID invariants |
| `core/src/conversationStore.test.js` | Adapt scenarios for reopen persistence, owner isolation, rollback, malformed/future/unversioned schema rejection and data-preserving migration |
| `core/package.json` | Verify private package/runtime context; no setup/build scripts executed |

The source/test Git blob IDs are `64585a099693e8e1c317e5aeb30a48e2cff86a8b` and `3e6d09f9ccc247cb6b577abf11ed92de14aa5be2`, identical at the inventory's reference revision `1356f439daf663cbf7d165c56fabfa4896c69074` and verified HEAD. Exact file SHA-256 and before/after Git state are retained in M0-C evidence. This was selected source inspection, not a repository-wide audit or execution of old tests.

No whole module, old database, owner-only architecture, production path, conversation/message schema, arbitrary SQL access, JSON memory fallback or global Authority evaluator was carried over. The small transaction and verification mechanisms were adapted to the selected driver and current boundaries; this was not a wholesale replacement of useful tested invariants. Backup/file coordination and supervised IPC are new because the reviewed component did not supply those accepted behaviors. Source attribution is retained here. No general application-source redistribution license was identified in the scoped legacy inspection; no MIT license is inferred from asset notices. This is Alex-authorized private adaptation of the original source, with no publication or external redistribution authorized.

## Qualification limits

Focused M0-E Q0-07 follow-up: guarded publication now diagnoses target checks separately from the exact rename, with fixed syscall/errno, process ID, elapsed time and source/destination entry kinds; sensitive exception text/paths are excluded. A controlled owned open descendant reproduced Windows directory-rename `EPERM`, while a separate closed-handle control succeeded. This does not establish the intermittent spontaneous cause. Strict compile/build and 10 focused tests (including 24 fresh backup/restricted-restore pairs) pass; Q0-07 remains Partial and M0 is not Verified. See the consolidated local `.evidence/m0-e/QUALIFICATION-REPORT.md` and preserved follow-up evidence. No retry/delay or speculative publication repair was added. Earlier qualification notes below remain historical increment context.

Q0-02 and scoped portions of Q0-03 through Q0-08 have fixture evidence. Q0-01 retains strict checks and prior locked-install qualification. M0-D adds bounded Q0-03/08/09/10 evidence, including actual Core/worker crashes, current policy and privacy-aware audit; this does not complete all M0/M3 gates. Full Q0-11 capacity/resource tests, production security guarantees, backup reliability and the disconnected-policy resolution remain pending as applicable. M0-E requires separate authorization.
