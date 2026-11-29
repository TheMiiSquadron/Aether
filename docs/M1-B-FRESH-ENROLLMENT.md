# Fresh local enrollment — approved implementation and qualification contract

November 29, 2026. Accepted M1-B follow-up. Synthetic qualification and the subsequent personal production migration are complete and accepted; see [deployment outcome](M1-B-PERSONAL-DEPLOYMENT.md). Alex has authorized publication of this checkpoint. M1-C and broader operational-limit changes remain held. The criteria and evidence below retain their original qualification-stage context.

Approved: Windows Hello through the trusted desktop helper; no PIN access, weak fallback or renderer-supplied verification. Fresh single-use proof binds the Founder Windows SID, installation/owner IDs, operation, candidate pair, nonce and current trust revision. Both transport pairs rotate. Authentication grants no operation permissions, work replay, Resume, or restoration of revoked Authority.

Managed trust is outside ordinary data backup. The ledger retains retired fingerprints and a high-water witness. Legacy credentials and manual-recovery history remain evidence; a permanent legacy revocation guard prevents supported use by the old service. Missing/invalid managed state must fail closed. Complete same-user replacement of application **and all security state** is outside this software profile; hardware-backed rollback resistance is deferred.

Independent control journal: 256 KiB, bounded records, warnings at 75% and 90%, explicit owner-verified maintenance, no automatic history deletion. Required persistence failure prevents activation. Ordinary 1 MiB audit and 10,000-request limits remain unchanged. Enrollment success does not imply ordinary services can operate with an exhausted audit.

## Acceptance criteria established before execution

- All automated scenarios use unique `.fixtures/m1-b-enrollment-*` roots; no personal-root migration, model execution, elevation, dependency changes, commits or pushes.
- Verification prompt deadline 120 seconds; proof lifetime 60 seconds; exact binding and single consumption. Native cancellation must not grant after cancellation or parent disconnect. Unavailable/wrong-owner/timeout cases deny without fallback. Actual Hello verification and cancellation on NOVA must be separately observed; doubles are not equivalent evidence.
- At most one enrollment per root; revision and candidate checks immediately before commit. Restart only reconciles durable commits; pending candidates never become active automatically.
- Journal projected allocation never exceeds 262,144 bytes; record limit 4 KiB and bounded pending credential storage. Capacity/persistence errors fail closed. Explicit maintenance retains the complete retired set and current state before deleting any exported history.
- Old pairs remain rejected after enrollment, restart, legacy-file replacement and supported data restoration. Both original revoked and manually recovered pairs enter migration retirement. Stable IDs, ordinary data and preference bytes must remain unchanged.
- Exercise interruption before/after publication, cancellation, substitution, concurrency, normal audit full, control journal full, persistence failures, maintenance and unsupported rollback. Each test has a bounded deadline (normally 10 seconds; native UI 120 seconds).
- Re-run strict Home typecheck, native build, applicable M1-B/sidebar/security tests and all 180 M0 regressions. Report failures and unexecuted checks explicitly. Preserve baseline evidence.

The results and migration procedure below record the original qualification checkpoint. Passing synthetic tests did not itself authorize personal migration; Alex subsequently provided explicit deployment authorization.

## Implemented boundaries and contracts

The trusted main-process controller in `homes/windows/src/enrollment.ts` owns candidate generation, the per-installation native mutex, Hello invocation, cancellation and commit. The renderer can invoke only four additional fixed, zero-argument recovery methods: status, begin, cancel and maintenance. It cannot supply an owner, verification result, certificate, PIN, export path or arbitrary operation. Main still validates the exact primary window/frame/origin. The existing seven Home methods and all unavailable capability boundaries remain intact.

`native/windows/owner-verifier.cpp` uses desktop `IUserConsentVerifierInterop::RequestVerificationForWindowAsync`. It checks the current Windows account against the bound Founder SID, and checks that the active HWND belongs to its parent Home process. The request digest includes purpose, installation/Founder IDs, SID, operation UUID, fresh nonce, both candidate credentials and current trust revision. PIN entry belongs exclusively to Windows. Cancellation/parent disconnect and a 120-second deadline deny; no password, DPAPI-only or renderer-confirmation fallback exists. Proofs are consumed in the trusted controller and journal before activation, checked for a 60-second lifetime (including a monotonic publication check), and never exposed as reusable renderer tokens.

V1 did not store a Founder Windows SID. The reviewed one-time migration maps the intact user-DPAPI-protected legacy Founder identity to the current Windows account, confirmed personally through Hello. It does not claim to recover a previously stored SID. Subsequent generations persist and enforce that binding. The existing intact NOVA profile is the supported initial migration target; corrupt or expired legacy profiles fail closed and require separate recovery review.

`homes/windows/src/enrollment-store.ts` stores version-2 security state under `security/enrollment/`, independent of ordinary data snapshots:

- DPAPI-protected, content-hashed credential objects hold both transport pairs.
- Immutable bounded commit records hold sequence, parent hash, stable IDs, Founder SID, generation, active-object hash, cumulative retired fingerprints, revocation and operation metadata.
- Atomic no-replace hard links publish records. The protected `security/managed-required` witness anchors the current sequence/head. A committed successor may reconcile forward after interruption; pending records/objects never activate themselves.
- A permanent legacy `security/revoked` sentinel prevents the accepted old Core from opening a managed installation. The legacy envelope and original manual-recovery archive remain preserved. Normal loading has no v1 fallback when managed state is missing, invalid or unsupported.
- Store invariants require rotation of both pairs and retirement of both previous fingerprints at every enrollment. Checkpoints cannot change transport identities or clear revocation. The Core checks current managed trust before exposed operations. Transport authentication remains distinct from Authority; this introduces no data/tool grants.

Fresh enrollment stops the exactly matched local Core before committing. The fixed, checksum-bound `stop-enrollment-core.ps1` validates executable path, exact launch arguments/root, Windows owner SID and process creation time, retains the process handle, then confirms termination. Discovery-file PIDs are not trusted. It uses no elevation or general renderer execution API. The enrollment mutex likewise waits for confirmed helper exit before the next operation; a bounded owned-helper termination handles an unresponsive release.

## Journal capacity and maintenance

The 262,144-byte budget counts credential objects, control records/events, pending records/witnesses and the active witness, including temporary publication allocation. Records are limited to 4 KiB; events to 1 KiB. Warnings begin at 75% and 90%. Enrollment admission stops conservatively before the reserve; 16 KiB remains reserved for maintenance/restriction publication. Required write/flush/capacity failures cannot acknowledge activation. No ordinary security audit is pruned or reset.

Maintenance is an explicit trusted Home action: select a new local fixed-disk export, verify the exact metadata snapshot/revision through fresh Hello, create it without replacing an existing file, flush and verify its bytes, then publish a new checkpoint containing the entire cumulative retirement set before removing exported journal history and inactive envelopes. The export contains metadata and hashes, not private keys or transport tokens. UNC, non-fixed/unknown drives, redirected paths, export collisions and changed state deny. Native fixed-disk acceptance and UNC/invalid-drive rejection were directly checked; no remote drive was mounted or accessed. Interrupted cleanup preserves the checkpoint and retirement protections; reconciliation does not blindly delete evidence or replay approval. Original manual-recovery evidence is outside this cleanup scope.

The cumulative retirement set is never pruned. If its bounded record cannot accommodate another retirement, enrollment fails closed and needs a separately reviewed format/capacity change; maintenance cannot erase retirements to make room. Unverifiable control records require review, not speculative repair. Logical removal is not a promise of physical erasure.

The ordinary 1 MiB authentication/status audit and 10,000-request connection limit remain unchanged. Enrollment can succeed independently when normal service is audit-blocked, but must report that service remains unavailable. This does not authorize broader audit retention, reset, aggregation or automatic transport-budget policy. The existing ordinary revocation UI still depends on a connected service; broader audit-degraded owner-control availability remains part of the separate operational-limits review before later personal-data capabilities.

## Preservation and limits at the qualification checkpoint

No personal migration, dependency installation, elevated operation, live model/inference, data import, commit or push was performed. The functioning personal release is not replaced. Enrollment is enabled only in separately packaged synthetic qualification builds; production enablement/deployment remains behind the personal-migration review boundary. Qualification inspector support is confined to the test profile; the previously qualified hardened release remains unchanged. The new native helper uses the approved MSVC/SDK and static runtime, with no added npm dependencies.

The initial software profile cannot resist a complete same-user replacement of both application code and all security state. DPAPI is not hardware-backed antirollback or fresh presence. The observed guarantees are atomic commit-record visibility and process-interruption/restart recovery. Physical power-loss durability, Windows reboot at every write boundary, other filesystem profiles and hardware-backed rollback resistance are unverified. Existing M0 historical publication-failure causation remains unresolved; this follow-up makes no new claim about it.

Package directories are part of the current native peer-image boundary. A running Core in a previous package directory will reject a helper from a different directory; duplicate prevention also blocks a replacement Core. Qualification observed this fail-closed behavior. Deployment must stop the verified old Core before switching package directories, using its approved deployment manifest, rather than relaxing peer checks or killing an unverified PID.

## Personal-installation migration procedure — subsequently authorized and completed

1. Review this report and authorize production-profile activation/deployment and the exact migration procedure. Confirm the displayed Windows account is the enrolled Founder. Preserve opaque before-migration hashes and the existing encrypted recovery archive.
2. Close the old Home. Use the trusted deployment manifest to verify the existing Core path/binary/root/Windows owner and retained process identity; stop only that Core and confirm termination. Abort on mismatch or uncertainty. This deployment handoff is separate from normal same-package re-enrollment.
3. Open the reviewed new Home against the existing managed application root. Preserve every stable identity, ordinary data file, appearance setting and prior evidence. Do not initialize a replacement installation or import personal data.
4. Select fresh enrollment and personally verify with Windows Hello. Cancel/unavailability must leave candidate credentials inactive. The migration retires both the original revoked and manually recovered fingerprints, rotates both pairs, durably publishes the managed generation and keeps the permanent legacy guard.
5. Reconcile any lost acknowledgement from the durable state. An interruption after installing the guard can leave Home blocked pending reconciliation or new Hello verification; do not clear the guard or restore old keys to regain availability. Never replay approvals, work or Resume.
6. Verify stable UUIDs and data/preference hashes, new-pair mTLS, old-pair rejection and truthful normal-audit availability. Enrollment does not clear audit exhaustion or restore Authority. Keep all old recovery evidence. Stop for review on any mismatch.

No personal migration occurred during synthetic qualification. The subsequently authorized procedure was completed as recorded in the deployment report. M1-C remains held.

## Qualification results and evidence

**Synthetic qualification passed; the later personal production migration is complete and accepted.** Local ignored evidence lives in `.evidence/m1-b-enrollment/` and the versioned M1-B UI/security/resource evidence directories referenced by its consolidated summary. Original accepted evidence is retained; latest-run files are navigation pointers.

| Area | Result and evidence |
| --- | --- |
| Native build | Passed with approved MSVC 14.44.35207 / SDK 10.0.26100.0; C++20, static CRT, warnings-as-errors and existing Windows hardening flags. Commands/output in `native-build.jsonl` |
| Actual Hello on NOVA | Actual cancellation denied enrollment; actual successful verification rotated both pairs and connected the synthetic Home. A restart reconciled durable state. `latest-hello-cancel.json`, `latest-hello-verify.json`, retained per-attempt result files. PIN never entered Aether's channels |
| Focused security/storage suite | **35/35 passed**; each completed within the established ten-second scenario limit and the suite's 120-second budget. Includes immutable binding/substitution, expired/future proof, ordinary-audit separation, missing/corrupt state, write/flush failures, capacity denial, maintenance cancellation/collision, retirement invariants, final publication guard and near-capacity maintenance |
| Process interruption | **5/5 passed**: before link, after link, after witness, after commit-return/ack boundary, and checkpoint-before-cleanup. Actual owned worker processes were terminated; pending state stayed inactive and published state reconciled without replay. Physical power loss was not tested |
| Integration | **6/6 passed**: native SID/HWND rejection, malformed recovery bridge input, secondary-renderer denial, actual new-pair mTLS/retired-peer denial, actual ordinary-audit exhaustion with enrollment/service separation, and the accepted old Core refusing managed trust |
| Recovery interface | **4/4 passed**: managed revocation, unauthenticated recovery controls, accessibility and revoked restart reconciliation. Revocation confirmation was controlled by the privileged synthetic inspector; this is separate from actual Hello evidence |
| M0 regression | **180/180 passed**, zero failures/skips, 138.18 seconds. Strict M0 typecheck/build passed. Root behavior changed only to route diagnostics into a new evidence directory; no Authority/persistence acceptance criteria changed |
| Existing M1-B/sidebar | Home 9 groups; Core/session/security 9; sidebar 5; renderer isolation 3; legacy revocation 4 passed. Automated accessibility had zero violations. New recovery channels remain narrow and unavailable capabilities stay unavailable |
| Responsiveness | Managed Home: 200 actual status operations, p95 approximately 21–26 ms and maximum approximately 42 ms across retained runs, below 100/250 ms. Shell ready approximately 1.2 seconds, below five seconds |
| Resources | Two approximately 61-second measured idle windows: visible CPU/wall 0.0172, steady RSS 463.7 MiB, peak 585.2 MiB; minimized CPU/wall 0.0174, steady RSS 467.9 MiB. Below approved 0.05 CPU, 1.5 GiB steady and 2 GiB peak limits. Metrics sum only the candidate Home/Core/helper process paths; no inference. Unchanged steady-shell evidence was reused after commit-only repairs |
| Preservation | All 11 personal security/preferences/release files in the task's opaque inventory unchanged; all nine original failed M0 artifacts unchanged. Historical 387-file pre-M1 inventory: 381 unchanged, six planning files differ with timestamps predating this follow-up. Those are pre-existing refinements, not new task edits. Seven original mockup files/SVGs unchanged. Original Selene remains clean at `95377586d7b614b806cd795e7cabb22a88b1f423`; Aether HEAD remains `6f3ad8caac8d498a9c6881ac8d00330caf88d4d0` |

Near-capacity maintenance initially exposed a real release-timing defect: the controller ended helper stdin without confirming that the native mutex holder had exited. The repair waits for confirmed helper termination, with a bounded stop of only that owned helper if needed. The repeated near-capacity scenario then passed in approximately 4.7 seconds while retaining every retirement. Both failed and successful evidence remain preserved.

Other retained qualification failures include the initial evidence-path composition error (corrected absolute-path resolution), an async polling helper treating page-side promises as readiness, a process-crash test barrier scheduled too late, persisted synthetic panel state affecting a sidebar test, and a negative test isolating the wrong rejection priority. These harness problems were corrected without weakening expected denials. An actual initial Hello timeout was preserved and is not counted as user cancellation; later actual cancellation and success were separately observed. The package-path transition denial was retained and became an explicit deployment prerequisite.

Controlled tests cover platform unavailability, verification failure, proof expiry, storage faults and substitutions. Deliberately disabling Windows Hello, modifying another Windows account, filling the real disk, changing permissions or rebooting NOVA was not performed. These are fault-injection/contract evidence, not claims that those OS-wide failures were reproduced. Actual Hello success/cancellation and native SID/HWND rejection were observed directly.

The final UI fixture was seeded through an explicitly controlled test verifier, separately labelled `actualWindowsHello: false`; it is not substituted for the retained actual Windows Hello qualification. Final recovery tests deliberately revoke only synthetic trust. Qualified temporary Core/helper processes are stopped through the scoped verified cleanup path; the personal release is excluded.

## Changed files and reproducible checks

Implementation: `homes/windows/src/enrollment.ts`, `enrollment-store.ts`, `stop-enrollment-core.ps1`, and `native/windows/owner-verifier.cpp`; narrow integration edits in trust, broker, Core service, main, preload, renderer and styles. Build/preparation: `tools/build-owner-verifier.ps1`, scoped qualification support in `build-home-m1.mjs`. New enrollment, process-crash, native/IPC, recovery-UI and regression qualification tools plus a scoped fixture cleanup tool are retained as source. Existing Home/sidebar/security harness edits select isolated build records, await actual status, and establish their own synthetic preference preconditions. M0 supervisor/four test files only gain an explicit evidence-directory override.

Canonical records updated: Planning `M1-A-PREFLIGHT-AND-CONTRACTS.md`, `M1-IMPLEMENTATION-PLAN.md`, new `technical/LOCAL-FRESH-ENROLLMENT-CONTRACT.md`; application milestone/qualification documentation links this follow-up. Root AGENTS.md, dependency manifests/locks, qualified runtime, original Selene and mockup are unchanged. No historical manifest was regenerated.

Executed commands (using Aether's pinned standalone Node):

- `tools/build-owner-verifier.ps1`
- `node tools/build-home-m1.mjs --enrollment-qualification` (plus validated synthetic-root reuse during package-transition checks)
- `node homes/windows/node_modules/typescript/bin/tsc --project homes/windows/tsconfig.json --pretty false`
- `node tools/qualify-enrollment-m1.mjs`, `qualify-enrollment-crashes-m1.mjs`, `qualify-enrollment-integration-m1.mjs`, `qualify-enrollment-recovery-ui-m1.mjs`
- `node tools/qualify-enrollment-hello-m1.mjs cancel`, `verify`, `reconcile`
- `node tools/qualify-enrollment-regression-m1.mjs` (records exact strict typecheck/build/180-test commands)
- Existing `qualify-home-m1.mjs`, `qualify-core-home-m1.mjs`, `qualify-sidebar-m1.mjs`, `qualify-renderer-security-m1.mjs`, `qualify-revocation-m1.mjs`, `measure-home-m1.mjs`, with `AETHER_HOME_BUILD` selecting the synthetic candidate manifest
- `node tools/cleanup-enrollment-fixtures-m1.mjs`; read-only hashes/Git checks; no commit/push

The qualification checkpoint was accepted and followed by separately authorized production migration. Broader operational limits and M1-C remain separate decisions.


## Personal production deployment — November 29, 2026

Alex subsequently authorized deployment and personal migration. Following a cancelled verification and explicit resumption, Alex personally completed Windows Hello. The hardened enrollment-production Home is deployed and left connected; managed generation 1 rotates both pairs and retires all four prior fingerprints. All stable IDs and original data/preference/recovery hashes were preserved; 25 post-migration checks passed. The original audit and permanent guard remain intact. See [actual deployment outcome](M1-B-PERSONAL-DEPLOYMENT.md) for the distinction between live connection and in-memory retired-certificate tests, evidence, changed files and remaining limits. This supersedes the earlier personal-migration hold only. M1-C, commits and pushes remain held.


## Accepted checkpoint publication — November 29, 2026

Alex accepted the fresh-enrollment implementation, qualification and completed personal production deployment, including their stated limitations, and authorized the GitHub checkpoint on main. Earlier hold/no-publication statements above describe previous review boundaries. Current scope includes security/enrollment implementation, isolated qualification tooling, hardened production activation and public-safe documentation. Private evidence, installation identifiers, credentials, generated artifacts and runtime stores remain local. Canonical Planning remains outside this Git repository; accepted decisions are reflected in these application contracts/reports. Broader operational-limit work remains the next separate objective; M1-C is held.
