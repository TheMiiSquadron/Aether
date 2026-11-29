# Aether Core — M0 Verified and Complete

All twelve original qualification gates passed on the bounded NOVA Windows/NTFS profile. Final strict typecheck/build and **180/180 regressions** passed. Commit-record publication is the accepted default for stationary backups and restricted restorations; supported legacy snapshots remain readable. See [qualification, evidence summary and limits](docs/M0-QUALIFICATION.md), [milestone status](docs/MILESTONES.md) and [persistence design](docs/persistence.md).

M0 closure and checkpoint publication are authorized following successful qualification. **M1 implementation remains unauthorized.** Physical power-loss durability and other filesystem profiles remain unverified; historical spontaneous failure causation remains unknown. The accepted sibling planning baseline and AGENTS.md remain preserved. Full diagnostic/failure evidence stays local and is excluded from Git.

Final qualification: `.\.tools\node-v26.13.1-win-x64\node.exe tools/qualify-m0.mjs`. The original rename publisher and its explicit comparison tests are retained.

## Structure

| Path | Responsibility |
| --- | --- |
| `src/contracts/` | Versioned types, six fixed JSON Schemas, bounded validation and sanitized errors |
| `src/core/core.ts` | Pure request dispatch; static status and protected-operation denial |
| `src/ports.ts` | Asynchronous persistence and capability-provider interfaces; no adapters |
| `src/persistence/` | Private fixture supervisor, validated IPC, SQLite schema/store and controlled paths |
| `src/control/` | Deterministic record policy, durable private audit and task/assignment controls |
| `src/workers/` | Fixed trusted timer/counter worker, validated IPC and owned-child supervision |
| `src/transport/injection.ts` | Private Fastify instance exposed through injection/close only |
| `src/index.ts` | Public skeleton exports |
| `test/` | Synthetic contract, storage, Authority, audit, worker, recovery and transport tests |
| `tools/project.mjs` | Isolated build/typecheck/test runner |
| `.evidence/m0-b/`, `.evidence/m0-c/`, `.evidence/m0-d/`, `.evidence/m0-e/` | Local ignored increment baselines, commands, qualification and failure evidence |

## Commands and isolation

Run from this workspace in PowerShell:

```powershell
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' typecheck
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' build
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' test
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' verify
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' qualify
```

The corresponding npm scripts are `typecheck`, `build`, `test` and `verify`. Use the portable runtime/bundled npm and local npm configuration for npm invocation; the direct commands above avoid global npm configuration. The runner always launches qualified Node 26.13.1 and the installed TypeScript 7.0.2 compiler. It rejects missing tools rather than installing them, removes inherited Node injection options, and directs temporary files and caches under `.cache/`. Build output is `dist/`; tests use generated `.fixtures/` directories. Current commands append output to `.evidence/m0-e/commands.jsonl`, preserving all earlier evidence. No command installs packages or starts a listener. Existing dependency versions, lockfile and license evidence remain unchanged.

Typechecking enables strict mode, checked indexed access, exact optional properties, unused checks, complete returns and library checking. Builds emit JavaScript, declarations and source maps. Test runs build first, execute serially, and impose a 10-second per-test deadline and 90-second test-process deadline; compiler subprocesses remain bounded at 60 seconds. These are test limits, not measured capacity guarantees.

## Contract 1.0.0

The in-process route is `POST /v1/requests`. It accepts uncompressed JSON with the exact shape:

```json
{"contractVersion":"1.0.0","requestId":"synthetic-1","operation":"core.status","payload":{}}
```

| Operation | Exact payload | Current outcome |
| --- | --- | --- |
| `core.status` | `{}` | Static `{state:"skeleton", persistence:"unavailable", capabilities:"unavailable"}` |
| `records.read` | `{recordId:string}` | `UNAUTHENTICATED`; no backend call |
| `capability.invoke` | `{capabilityId:string, input:object}` | `UNAUTHENTICATED`; no provider call |

Success has `{contractVersion, requestId, ok:true, result}`. Failure has `{contractVersion, requestId, ok:false, error:{code,message}}`. Error codes map to HTTP status: `INVALID_REQUEST` 400, `UNSUPPORTED_CONTRACT_VERSION` 409, `UNAUTHENTICATED` 401, `PAYLOAD_TOO_LARGE` 413, `UNSUPPORTED_MEDIA_TYPE` 415, `NOT_FOUND` 404, `INTERNAL_ERROR` 500. Messages are fixed; raw payloads, parser details and stacks are not returned or logged. Valid envelope IDs are echoed; otherwise a fresh UUID is used. IDs are correlation data, never identity/authentication proof. Unknown fields/operations are rejected. No coercion, defaults or removal of properties occurs. All versions other than the exact supported version are rejected; malformed version strings receive `INVALID_REQUEST`.

Limits: 16,384 UTF-8 body/serialized JSON bytes; depth 8 with the root at zero; 256 value nodes; 32 entries per collection; 2,048 UTF-8 bytes per string value; 64 UTF-8 bytes per key. IDs contain 1–64 ASCII letters/digits/`.`/`_`/`:`/`-`, starting with a letter or digit. Direct Core calls also reject non-JSON values, cycles/shared object references, accessors, sparse arrays, exotic objects, symbol keys and prototype-pollution keys. The Fastify parser enforces body size before the parsed tree is validated.

Only the six checked-in, frozen Draft-07 schemas are compiled, once during module initialization. Ajv has no remote schema loader, caller schema admission, custom keywords, coercion or mutation. Schema-shaped content inside `input` remains data. This JSON boundary is not a sandbox for executing hostile JavaScript objects or Proxy traps in the same process.

## Interfaces and safeguards

Persistence reads/writes and provider execution are Promise-based interfaces with versioned contextual requests and success/failure/uncertain results. Context names installation, owner, assistant, session and task; the type alone proves no authentication. M0-C implements a private synthetic-fixture persistence adapter with validated port and IPC messages. Driver details and synchronous SQLite work remain in the child process. Capability providers remain interfaces only.

M0-D adds a narrow fixture policy evaluator, audit store and supervised trusted workers; [Authority and worker design](docs/authority-and-workers.md) records their boundaries. Production enrollment/authentication, arbitrary executable tools, live models and providers remain unavailable. All unauthenticated Core protected operations still fail closed; caller IDs, bearer tokens and spoofed headers cannot enable them. The wrapper exposes injection/close with read-only listener state, neither `listen()` nor a server handle. No network service was started. Fixture session acquisition and policy administration are privileged local owner-test composition, not assistant-accessible capabilities.

## Trusted fixture persistence

[Persistence design and limitations](docs/persistence.md) describe the schema, IPC, interfaces and crash/backup boundaries. A manually created `.fixtures/m0-c-*` directory is required. No production data directory is selected or opened. The private supervisor creates a dedicated process using the qualified runtime and a minimal environment, limits outstanding requests, confirms exit, and prevents a second supervisor from opening the same fixture root. It never automatically restarts a crashed child or replays requests.

Installation, primary owner and Selene identities are generated once as separate UUIDs and persist in SQLite. Optional synthetic owner/assistant identities exist only in fixtures. Records and managed content are scoped by owner and assistant, with current task/resource authorization at the effect boundary. SQLite is WAL/FULL; current schema 3 validates/migrates v1/v2 without changing established identities or records. Public Core contracts remain `1.0.0`; private persistence IPC is `3.0.0` and backup manifests remain `2.0.0`. Updates use optimistic revisions. Files use generated IDs, byte/hash metadata and staged publication; interrupted or corrupt content is reconciled or restricted.

Manual synthetic backups coordinate SQLite's backup API with immutable managed files and a versioned manifest. The accepted default keeps snapshot contents stationary in generated object directories and publishes a separate versioned commit record with one no-replace hard-link operation. Restoration validates into a separate restricted object; supported legacy `.complete` backups and `.review` restorations remain readable. Legacy `.pending` snapshots never auto-promote. No restore activates permissions/data or replaces the active store.

Publication retains the 500-ms budget and original five-second IPC deadline including queue time. Validated cancellation bypasses the serialized request queue. Unacknowledged or uncertain outcomes leave a durable intent blocking further publications pending manual reconciliation. Generic EPERM receives no retry and unsupported linking has no copy fallback. The original directory-rename publisher remains an explicit comparison, with its non-atomic destination guard documented separately.

## Qualification and next boundary

M0 is **Verified and Complete** within the bounded trusted Windows/NTFS synthetic-fixture profile: all twelve original gates and the final **180/180** regression suite passed, alongside strict typecheck/build. The [qualification report](docs/M0-QUALIFICATION.md) records measured results, retained failed attempts, reuse, acceptance limits and remaining unverified properties. Full commands, diagnostics, hashes and failure artifacts remain local under `.evidence/`; no diagnostic artifacts or temporary capture utilities are published. The two small PowerShell handle helpers are reproducible source test fixtures, not installed/elevated diagnostic utilities.

Original Selene remains separate and unchanged at revision `95377586d7b614b806cd795e7cabb22a88b1f423`; selected compatible storage/validation/test and owned-worker patterns were adapted under the approved reuse inventory. No private runtime data was imported. Historical intermittent failure evidence is preserved and causation remains unknown; the accepted architecture avoids the reproduced populated-directory rename condition.

M1 is ready for a bounded planning/kickoff review, with no implementation authorized. Local provider/model/context qualification and authenticated owner composition remain prerequisites for the operations M1 exposes. Physical power-loss durability, other filesystem profiles, production backup encryption/authenticity, arbitrary executable tools and OS containment remain unqualified. Disconnected execution remains unavailable pending its deferred policy decision.
