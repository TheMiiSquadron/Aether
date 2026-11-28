# Aether Core — M0-C

M0-B established the strict TypeScript Core and contract skeleton on NOVA. Alex accepted M0-B and explicitly authorized M0-C, including selected read-only legacy inspection. M0-C adds supervised persistence and stable identities in isolated synthetic fixtures. M0-D is pending separate authorization; M0 as a whole is not Verified. The accepted [planning baseline](../Aether%20Planning/README.md), [bounded M0 plan](../Aether%20Planning/PHASE-7-READINESS-AND-M0-PLAN.md) and [AGENTS.md](AGENTS.md) continue to govern. Dated authorization statements in those preserved handoff documents precede the subsequent chat authorizations.

## Structure

| Path | Responsibility |
| --- | --- |
| `src/contracts/` | Versioned types, six fixed JSON Schemas, bounded validation and sanitized errors |
| `src/core/core.ts` | Pure request dispatch; static status and protected-operation denial |
| `src/ports.ts` | Asynchronous persistence and capability-provider interfaces; no adapters |
| `src/persistence/` | Private fixture supervisor, validated IPC, SQLite schema/store and controlled paths |
| `src/transport/injection.ts` | Private Fastify instance exposed through injection/close only |
| `src/index.ts` | Public skeleton exports |
| `test/` | Synthetic contract, Core and transport tests |
| `tools/project.mjs` | Isolated build/typecheck/test runner |
| `.evidence/m0-b/`, `.evidence/m0-c/` | Increment baselines, command output and qualification/preservation evidence |

## Commands and isolation

Run from this workspace in PowerShell:

```powershell
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' typecheck
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' build
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' test
& '.\.tools\node-v26.13.1-win-x64\node.exe' '.\tools\project.mjs' verify
```

The corresponding npm scripts are `typecheck`, `build`, `test` and `verify`. Use the portable runtime/bundled npm and local npm configuration for npm invocation; the direct commands above avoid global npm configuration. The runner always launches qualified Node 26.13.1 and the installed TypeScript 7.0.2 compiler. It rejects missing tools rather than installing them, removes inherited Node injection options, and directs temporary files and caches under `.cache/`. Build output is `dist/`; tests use generated `.fixtures/` directories. Current commands append output to `.evidence/m0-c/commands.jsonl`, preserving M0-B evidence. No command installs packages or starts a listener. Existing dependency versions, lockfile and license evidence remain unchanged.

Typechecking enables strict mode, checked indexed access, exact optional properties, unused checks, complete returns and library checking. Builds emit JavaScript, declarations and source maps. Test runs build first, execute serially, and impose a 10-second per-test deadline and 60-second subprocess deadline. These are test limits, not measured capacity guarantees.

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

No production authentication mechanism, policy evaluator, task worker, audit store, model or provider is implemented here. All unauthenticated Core protected operations fail closed; caller IDs, bearer tokens and spoofed headers cannot enable them. The wrapper exposes injection and close, with read-only listener state for tests; it exposes neither `listen()` nor a server handle. No network service was started. Fixture session acquisition is privileged test composition, not production authentication or an assistant-accessible capability.

## Trusted fixture persistence

[Persistence design and limitations](docs/persistence.md) describe the schema, IPC, interfaces and crash/backup boundaries. A manually created `.fixtures/m0-c-*` directory is required. No production data directory is selected or opened. The private supervisor creates a dedicated process using the qualified runtime and a minimal environment, limits outstanding requests, confirms exit, and prevents a second supervisor from opening the same fixture root. It never automatically restarts a crashed child or replays requests.

Installation, primary owner and Selene identities are generated once as separate UUIDs and persist in SQLite. Optional synthetic owner/assistant identities exist only in fixtures. Records and managed content are scoped by both owner and assistant. SQLite is WAL/FULL; current schema version 2 supports a validated transactional v1-to-v2 migration. Updates use optimistic revisions. Files use generated IDs, byte/hash metadata and staged publication; unreferenced interrupted files are quarantined and missing/corrupt committed content restricts the store.

Manual synthetic backups coordinate SQLite's backup API with immutable managed files and a versioned manifest. Restore validates into a separate `.review` directory and remains restricted: it cannot activate identities, permissions or data, overwrite active storage, or resume work. These local plaintext synthetic fixtures do not qualify production backup encryption/authenticity, lifecycle reconciliation, automatic backup policies, selective activation or power-loss guarantees.

## Qualification and next boundary

Strict compilation/build and the current 30-test suite pass, including all 15 M0-B regressions. [M0-C qualification evidence](.evidence/m0-c/qualification.json) and [actual command output](.evidence/m0-c/commands.jsonl) retain failures as well as passing runs. [Prior M0-B evidence](.evidence/m0-b/qualification.json) remains unchanged. Q0-01/02 and bounded portions of Q0-03 through Q0-08/11/12 now have fixture evidence; full M0 qualification remains pending.

One intermediate backup test returned `FAILED` after producing a valid pending set; its original error code was unavailable and its cause remains undetermined. The set never became complete and remains preserved. The subsequent full suite and 12 bounded additional backup/restore pairs passed. Passing reruns do not close this intermittent failure; future unexpected worker errors now record bounded operation/name/code diagnostics without raw messages or payloads. See [follow-up evidence](.evidence/m0-c/backup-follow-up.json).

The subsequent [bounded investigation](.evidence/m0-c/backup-investigation/REPORT.md) found no persistent artifact corruption and could not establish the original failing call. No speculative code change was made. The issue is carried into M0-E under Q0-07; it does not demonstrate a blocker to separately authorized M0-D work, but backup reliability and full M0 verification remain open.

The original Selene repository was verified at its sibling path, revision `95377586d7b614b806cd795e7cabb22a88b1f423`. Only relevant conversation-store source/tests and package metadata were read; the two donor source blobs match the inventory's older reference revision. Transaction/schema/isolation/test patterns were selectively adapted; production paths, schemas, runtime data and permissive policy assumptions were excluded. No original Selene file was changed or executed. [Reuse provenance](docs/persistence.md#legacy-adaptation) records exact sources and limits.

M0-C is ready for review with the intermittent backup limitation explicitly open. M0-D requires separate authorization and will add actual scoped policy/audit and task-worker lifecycle qualification. The disconnected-authorization discrepancy remains deferred until before disconnected execution is enabled; this increment introduces no disconnected execution or grants. All roadmap deferrals remain unchanged.
