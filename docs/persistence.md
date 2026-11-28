# M0-C persistence design

This implementation is a private **synthetic-fixture harness**, not a production storage or authentication endpoint. It is not wired to an unauthenticated Core operation. Existing `core.status` truthfully reports Core backends unavailable, and protected requests still return 401. No new dependency, global runtime change, installation, listener, autostart or legacy data import is involved.

## Components and trust boundary

- `src/persistence/supervisor.ts`: qualified-runtime child launch with a minimal environment, correlated requests, 16-request admission bound, 5-second request deadlines, validated replies, graceful close with kill at 1 second and confirmed-exit deadline at 2 seconds. Pending mutations become uncertain on timeout/death; pending reads become unavailable. No automatic restart/replay. Concurrent close calls share one shutdown.
- `protocol.ts`: fixed frozen schemas for every request/result/error, contextual port read/write, records, files and backup manifest. IPC version `1.0.0` is exact. Both peers validate bounded data without coercion, defaults, removal or untrusted schema compilation. Payloads contain neither SQL nor arbitrary filesystem paths. Wrong/corrupt/uncorrelated replies terminate the child.
- `worker.ts`: private inherited IPC channel, serialized operation queue and generic errors. Unexpected failures log bounded operation/error-name/error-code metadata to `.evidence/m0-c/worker-diagnostics.jsonl`; raw messages, payloads, SQL and paths are excluded. This is scoped diagnostic evidence, not the protected audit system required in M0-D.
- `store.ts` / `schema.ts`: the child owns better-sqlite3. No driver import or synchronous SQL occurs in Core/supervisor. The integration test imports the driver separately to construct/inspect its own synthetic malformed/historical fixtures.
- `paths.ts`: existing canonical `.fixtures/m0-c-*` roots only, fixed/generated children, exclusive file creation, byte-bounded reads and file fsync. Root/component junctions/symlinks and hard-linked files are rejected. This is path hygiene for a trusted local process, not race-proof OS containment against a hostile local user.

An exclusive nonce lease at `.persistence.lock` prevents two harness supervisors from opening the same root. The parent removes only its exact lease after observed child exit. If the parent itself crashes, a stale lease can remain and blocks reopening for review; it is never silently stolen or removed. The lease is not distributed fencing or a production security boundary. Startup state is a snapshot, not live telemetry.

## Stable identities and interfaces

Schema version 1 creates three distinct UUIDs in `identities`: `installation`, `owner.initial`, `assistant.selene`. They are local identifiers, not device keys or authenticated grants. Named `owner.synthetic` / `assistant.synthetic` slots can be provisioned only through the explicitly invoked private fixture control channel. Names map to durable IDs; per-process scope tokens and fixture task/session context are ephemeral.

The privileged fixture controller can acquire one of four synthetic owner/assistant combinations. A session captures its scope in the child. Record input cannot supply or change owner/assistant IDs. `PersistencePort` validates the full versioned input and compares every context field with the bound session before issuing IPC. Raw fixture convenience methods are available to trusted test composition only; they are not an alternative unauthenticated product API. Provider interfaces have no implementation.

```typescript
// Compiled test/composition code; root must already be a new .fixtures/m0-c-* directory.
const persistence = await createPersistenceHarness({ root });
try {
  const session = await persistence.session();
  const record = await session.write(randomUUID(), 0, { synthetic: "fixture" });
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

All child operations are serialized. Backup uses SQLite's supported backup API while subsequent fixture writes wait, copies/flushes the immutable managed files in the snapshot, normalizes the captured standalone database to DELETE journaling, then validates the set. Manifest `1.0.0` records schema version 2, installation lineage, database hash/size, exact managed-file inventory, synthetic-only scope and restricted activation. A `.pending` directory is published as `.complete` only after validation. Prior complete sets are preserved on failure. Each root permits at most 16 backup sets and 16 restore stages; nothing is automatically purged or scheduled.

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

Q0-02 and scoped portions of Q0-03 through Q0-08 have actual fixture evidence. Q0-01 retains strict checks and prior locked-install qualification. Q0-09 execution ownership/recovery, Q0-10 protected audit, full Q0-11 load/cancellation/resource qualification and the broader M0/M3 security gates are pending. The disconnected-authorization discrepancy and all roadmap deferrals are unchanged. M0-D is a separate authorization boundary.
