# M1-B operational reliability — implementation checkpoint

**Latest status - November 30, 2026 UTC:** the [final follow-up qualification](#final-independent-review-follow-up) concerns a separate corrected candidate. The earlier [personal deployment](#personal-production-upgrade) was not replaced or restarted, and Paused was not lifted. Source publication and M1-C remain held.

**Historical initial authorization - November 29, 2026:** implementation and synthetic qualification only at that stage. Personal deployment, commits, pushes and M1-C were held. Baseline: `4b07c71`.

## Accepted contract

Transport rollover starts at 8,000 requests, drains pending requests within their original five-second deadlines, then establishes a new mutually authenticated connection. Submitted operations are never replayed. Transport identity, restriction revision and journal bookkeeping are independent.

The combined allocation is 64 MiB: 63.5 MiB ordinary audit, 256 KiB critical controls and 256 KiB enrollment journal. Ordinary storage cannot borrow protected allocations. Four MiB segment targets include projected publication overhead; warnings are at 48 and 60 MiB. Existing raw history is preserved. Only independently authenticated and authorized successful nonsensitive status observations can be aggregated into 60-second windows. A durable open marker precedes acknowledgement; interrupted windows are explicitly incomplete.

Pause, Stop and Lockdown require a validated local Home caller but no delayed Windows Hello. Permanent revocation and removal of exported audit history require exact, fresh, single-use Windows Hello authorization. Restrictions survive reconnection, enrollment, maintenance and supported restart. No fixture administration or arbitrary termination is exposed. Requested action, durable restriction, cancellation delivery and confirmed termination are separate facts. Storage failure cannot be described as durable success.

## Portable export protection — approved before implementation

Each export uses a fresh random 256-bit owner-held recovery key and AES-256-GCM authenticated encryption. A versioned header, ordered bounded chunks and authenticated final manifest bind the archive, sequence range and integrity hashes. Nonces must never repeat under a key; truncation, substitution and reordering must fail verification before plaintext is presented. Keys never enter the renderer, logs, command line or ordinary audit. There is no automatic key retention or cloud escrow. A trusted read-only reader uses the archive and separately supplied recovery key on NOVA or replacement hardware. DPAPI alone is unsuitable for portable recovery. Loss of the key makes the archive unreadable. Reading history never restores credentials, grants or restrictions. Export verification and subsequent Hello-authorized removal are separate actions.

References: [Node authenticated encryption](https://nodejs.org/api/crypto.html#class-cipheriv), [Microsoft DPAPI portability limits](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata). Same-user complete application/security-state rollback resistance remains outside the software-key profile.

## Qualification conditions, fixed before execution

Use unique `.fixtures/m1-b-operations-*` installations and `.evidence/m1-b-operations/` evidence. No personal Root writes. Deterministic cases have a ten-second deadline; an aggregate automated run has a 180-second deadline except the separately bounded M0 suite. Inject clocks and reduced test capacities explicitly; production constants must remain unchanged. Test interrupted publication, integrity/collision denial, quota isolation, interrupted windows, concurrent controls, pending verification, revocation, retirement preservation, cancellation, downgrade rejection, rollover draining and no replay. Preserve all 180 M0 regressions.

Control acknowledgement: at least 200 declared-load samples, p95 ≤100 ms and maximum ≤250 ms. Home cold start ≤5 seconds; 60-second idle Aether CPU/wall ≤0.05, steady RSS ≤1.5 GiB and peak ≤2 GiB. Actual model-provider cancellation remains M1-D; no current fixture result proves it. Failed measurements must be reported, never relaxed.

Additional capacity-codec fixture, defined before its execution: one synthetic 63 MiB legacy file plus bounded operational records; export and full verification must finish within 60 seconds. This exercises the approved allocation without pretending the real legacy audit has that size. It does not authorize importing personal data. Ordinary component cases retain the original ten-second limit; process-interruption cases require confirmed child exit and ten-second completion. At most 16 oldest sealed segments and 16 abandoned audit staging files are selected per owner export; the exact record range is displayed before separate removal approval.

## Concrete implementation contract

The trusted Home broker provides separate Pause, Stop and Lockdown buttons. Requested acknowledgement is separate from asynchronous durable recording and independent Core delivery. These controls do not queue behind an owner verification or an export. A newer restriction aborts pending owner authorization. No executable or model provider is enabled; cancellation delivery and confirmed provider termination are not invented.

An authenticated priority pipe carries only fixed restriction, recovery-challenge, exact Resume-acknowledgement and verified-Core quiescence messages. It has no general command, process-ID or fixture-administration surface. Resume binds Hello to Core's current single-use policy challenge, exact policy state and consumed approval operation. A newer restriction invalidates the challenge. A durable Resume record alone does not enable execution: Core must acknowledge that exact still-current approval within its lease. A running execution fence precedes availability; unexpected exit requires explicit recovery. Clean quiescence requires confirmed trusted-worker closure and preserves any unresolved restriction. Journal checkpoints cannot clear this fence.

Critical history reserves internal maintenance/register headroom inside its 256 KiB allocation. When detailed receipts no longer fit, restrictions can use bounded current-state updates with an explicit incomplete-history flag. Physical write failure never becomes a claim of durable success. Immutable control receipts and exact maintenance plans reconcile committed transactions without repeating authorizations or application work. Credential retirement remains in its separate journal.

Audit I/O, encryption and streaming run in bounded trusted workers. The ordinary writer and maintenance writer use the same installation mutex. Maintenance temporarily quiesces only the verified Core, leaves independent safety controls available, and does not need an ordinary authenticated session. Maintenance can export unfinalized windows without first consuming exhausted logging space. Corrupted/unverifiable history fails closed and is preserved for review; it is not silently repaired or reset. Exact exported files, including selected abandoned staging evidence, are the only deletion targets. A signed continuity checkpoint precedes deletion. Operational-history and critical-history cleanup have separate durable checkpoints with a shared approval ID/export digest; incomplete cross-journal cleanup requires review after restart.

Quotas count managed file bytes and conservative temporary-publication charges, including existing raw audit history; filesystem allocation-unit and metadata overhead are not a physical 64 MiB disk guarantee. Credential storage and historical recovery evidence are not retroactively classified as ordinary audit. Legacy raw history is preserved byte-for-byte until explicitly exported and removed; export hashes do not invent retrospective authenticity for the old unsealed log.

## Reading portable exports

Retain the encrypted `.aether-audit` file, its separately kept 64-character recovery key, and the bundled `audit-reader.cjs`. A compatible Node runtime can run the reader on replacement hardware. The reader requests the key directly in a hidden terminal input, authenticates the complete archive, then displays the selected records. No key belongs in chat, command-line arguments, logs or an application preference. No DPAPI identity or old Aether credentials are required to read the portable archive. The reader never restores security state or imports application data. Actual qualification on another computer/filesystem remains separate.

Exports verified before a Home restart remain readable with the retained key. Unapproved removal is not replayed after restart; a new verified selection/owner approval is required. Committed exact cleanup reconciles idempotently. A partial multi-journal cleanup is reported independently of current restrictions. Export and removal do not claim irreversible erasure of every historical copy.

## Historical pre-deployment qualification status

**Qualified operational and supported-activation checkpoint; personal deployment and publication held for the Founder’s review.** The focused idle-CPU correction and repeat qualification passed without changing acceptance limits. All five coordinated improvements remain in the candidate. Earlier failed resource and owner-interaction evidence is preserved below. The accepted 4b07c71 personal deployment remains untouched; no commit or push was made. M1-C remains held.

## Preserved first final pass — November 29, 2026

| Area | Acceptance / actual result | Disposition |
| --- | --- | --- |
| M0 preservation | Strict Core typecheck/build; all 180 tests passed, no skips. No M0 implementation or dependency changes followed that run. | Passed |
| Existing enrollment / retirements | 35/35 regression cases passed against the current enrollment implementation, including cancellation, failure, retirement, maintenance and supported restoration boundaries. | Passed |
| Operational components | 29/29 cases passed: exact quota/warning boundaries, status-window semantics, independent controls, expiry, export integrity, portable reading, staging failure, incomplete evidence, pending verification and journal exhaustion. | Passed |
| Real Home/Core integration | 12/12 cases passed: authenticated budget, drained rollover, unknown-operation denial, bookkeeping independence, stale/replayed Resume rejection, combined exhaustion, background maintenance, split-checkpoint reconciliation and worker contract/deadline rejection. | Passed |
| Process interruption | 5/5 actual child-process kills passed, with confirmed exit: control publication, control witness, audit tail, operational removal and critical maintenance. Committed cleanup reconciled without repeating authorization or application work. | Passed |
| Security profile / downgrade | 4/4 cases passed. Activation publishes a version-3 trust record as well as witness; old-witness restoration reconciles forward without reactivating retired keys. Accepted old binaries and newly built incompatible legacy profiles fail closed. Identities and transport fingerprints stay unchanged by profile activation. | Passed |
| Home / sidebar / renderer | 9 Home, 5 sidebar and 3 renderer-security checks passed; exact identity assets, accessibility, argument rejection, sandbox/CSP, keyboard controls and independent Core continuity retained. Automated accessibility found zero violations. | Passed |
| Control acknowledgements | 200 visible Home status requests: p95 80.5 ms, maximum 150 ms. Separate 200 idempotent safety requests under concurrent authenticated status load: p95 9.39 ms, maximum 10.77 ms. Approved limits remain 100 ms p95 / 250 ms maximum. | Passed in declared conditions |
| Shell start | 1,525 ms to visible heading, debugger overhead included; limit 5,000 ms. | Passed |
| Capacity codec | Synthetic 63 MiB input exported and fully authenticated in 785 ms; measured peak RSS 183,353,344 bytes. Original selected history stayed intact until separately authorized removal. | Passed |
| Final visible idle | CPU/wall **0.054372**, above **0.05**. Steady RSS 792,670,208 bytes; peak 797,405,184 bytes, both within limits. | **CPU failed; memory passed** |
| Final minimized idle | CPU/wall **0.058194**, above **0.05**. Steady RSS 794,447,872 bytes; peak 795,791,360 bytes, both within limits. | **CPU failed; memory passed** |
| Native owner UI | Earlier isolated NOVA Hello cancellation/success evidence is retained. A later attempt reached its 120-second deadline without proof acceptance, and an automated retry failed before proof consumption. On the next isolated run, the owner directly clicked the normal verification control, completed Hello, and cancelled the native recovery-key dialog. Challenge-bound recovery passed; cancellation returned `EXPORT_CANCELLED`, created no archive and removed no history. Native safeguards were not weakened. | Passed; earlier failures preserved |
| Production package | Current hardened candidate built and passed five static inspections: existing-installation-only, no qualification inspector, restrictive fuses/ASAR integrity, pinned artifact hashes and dependency isolation. The executable was **not run** against the personal installation. | Static checks passed; deployment held |

The table above preserves the original failed final run. The focused investigation and repeat qualification below supersede its CPU disposition for the current candidate; neither the failures nor the preliminary pass have been deleted. Those historical runs used different builds and synthetic roots, so the preliminary pass was insufficient qualification evidence for the later candidate.

One earlier component scenario exceeded its ten-second test deadline (10,190 ms) while preparing 400 durably written fixture rows. Its evidence remains preserved. The fixture was replaced with a 150,000-byte synthetic file and eight audit rows to exercise the same mid-export cancellation. The original ten-second criterion was retained; subsequent component runs passed.

## Focused idle-CPU correction

November 29, 2026, NOVA. **Passed at the synthetic qualification checkpoint.** Personal deployment, committing/pushing and M1-C remain held.

### Demonstrated causes and historical comparison

Bounded in-process V8 sampling covered Home main, its safety worker, standalone Core and Core’s audit worker. No elevated/system-wide trace or new dependency was used. The 25-second profiles identify synchronous filesystem metadata validation on the repeated status paths: EnrollmentController.view/read/capacity, Core credentialRevision/trustRevoked and safety validation, safety-worker receipt/fence validation and audit capacity accounting. These are sampled execution/wait stacks, not exclusive CPU-time measurements; separate OS process CPU counters establish utilization. Renderer/GPU CPU was a small part of the observed total. In corrected pair 1, Home main used 0.640625 CPU seconds, Core including its worker 0.750000 seconds, and renderer 0.015625 seconds over 61.348 wall seconds; native pipe/lock helpers used no measured CPU delta.

The shared [path guard](../homes/windows/src/trust.ts) performed both existsSync and lstatSync for every ancestor, repeatedly, across those paths. It now makes one lstatSync call per ancestor with missing-entry handling. Every ancestor is still checked on every invocation; there is no TTL cache, skipped integrity check or cached authorization decision. Other filesystem errors propagate fail closed. A new junction regression confirms that a redirect inserted after a previous successful check is rejected, including when the leaf is missing. An alternating, warmed, same-path diagnostic measured 1,000 prior guards at 938.6–986.0 ms versus corrected guards at 357.3–380.5 ms across three repetitions. This diagnostic was separate from idle qualification.

A second defect was directly reproduced: BrowserWindow reported minimized=true/visible=false while renderer document.hidden remained false and visibilityState remained visible. Over ten minimized seconds, the old candidate still made ten safety-status polls and three each of enrollment and ordinary Core status. Enrollment polling was also unconditional. The renderer’s visibility test therefore did not enforce the intended lifecycle behavior.

[Main](../homes/windows/src/main.ts) now publishes a trusted boolean activity observation, with an initial query and focus/blur/minimize/restore/show/hide notifications. [Preload](../homes/windows/src/preload.ts) exposes only the fixed observeActivity callback/unsubscribe operation: no raw Electron event, arbitrary channel or authority-bearing payload. Sender/frame/origin validation remains mandatory. The bridge now has 20 fixed methods. [Renderer](../homes/windows/src/renderer.tsx) clears display timers while minimized, hidden or unfocused, prevents overlapping polls, refreshes on return and pauses unnecessary animations. Submitted read-only requests may finish; no mutation is replayed. Direct safety actions, exact owner actions, Core validation, execution fences and necessary audit flushing remain independent of display polling.

The preliminary 0.042578/0.046520 pass used a different archived build and fixture from the failed 0.054372/0.058194 run. The latter added maintenance-receipt verification and stronger security-profile handling to paths already paying redundant filesystem costs. Both builds retained the defective renderer-visibility assumption. Archived build hashes and differences are recorded in .evidence/m1-b-cpu/historical-comparison.json. The records do not isolate every contributor to the exact historical increase; no attribution to synchronization, antivirus or unrelated software is established. The repair retains the later safeguards and removes demonstrated unnecessary work.

### Unchanged criteria and repeatable measurements

Criteria were recorded before execution: CPU/wall <=0.05 for each state; steady summed RSS <=1.5 GiB and peak <=2 GiB; shell <=5 seconds; 200 control samples with p95 <=100 ms and maximum <=250 ms. Three pairs must pass individually, without averaging away a failure.

All pairs used the same corrected package and mature managed synthetic root used in the failed final run, Adaptive/Amethyst appearance, expanded activity panel and 1360×900 window. Each pair launched a fresh Home; the independent Core persisted across the pairs, matching its intended lifecycle. Each state had ten seconds to settle and 60 one-second sampling intervals (actual wall duration approximately 61 seconds). Window and renderer activity states were recorded at the sample boundaries. Profiling was disabled. Other qualification suites did not run concurrently. No inference/model workload was started and unrelated Windows applications/settings were left alone.

The metric remains total scoped Home/Core/helper CPU-time delta divided by actual wall time, without per-core normalization. Stable process IDs and their roles are retained; summed working sets conservatively include shared pages. Harness and unrelated processes are excluded, as before. The longer explicit settling period and new role/visibility metadata are disclosed rather than treated as identical historical measurement conditions.

| Corrected pair | Visible CPU/wall | Minimized CPU/wall | Highest peak RSS, MiB | Result |
| --- | --- | --- | --- | --- |
| 1 | 0.022923 | 0.000510 | 639.0 | Passed |
| 2 | 0.018831 | 0.000510 | 640.5 | Passed |
| 3 | 0.025438 | 0.000000 | 766.7 | Passed |

Every steady and peak memory sample passed. Highest steady RSS was 802,242,560 bytes and highest peak 803,905,536 bytes. Recorded zero CPU in one minimized interval means below the process timer’s observed resolution, not proof of literally zero activity. The separate lifecycle test observed no display polls for 6.5 minimized seconds or 3.5 hidden/unfocused seconds; Stop remained available and durable, and restoring/focusing refreshed status without lifting Stop. Accessibility found zero violations in all three resource runs; screenshots at both window sizes are retained.

### Affected qualification and justified evidence reuse

- Strict Home and Core typechecks/builds passed; all **180 M0 tests** passed again with zero skips/failures (143,488 ms).
- **35 enrollment**, **30 operational component** (including the new live-junction check), **13 real integration**, **5 process-interruption**, **4 security-profile/downgrade**, **9 Home**, **5 sidebar**, **3 renderer-security**, **6 lifecycle** and **6 production-package inspections** passed. Coverage includes combined exhaustion, current-request trust revalidation, revocation rejection on an established session/reconnect, pending approvals, deadlines, independent restrictions and committed maintenance reconciliation.
- Home’s 200 actual status acknowledgements: **30.5 ms p95 / 67.6 ms maximum**. Independent safety’s 200 acknowledgements under concurrent authenticated status load: **4.15 ms p95 / 4.58 ms maximum**. Shell heading: **1,483 ms**, qualification/debugger overhead included. Approved thresholds were not relaxed.
- Hardened production candidate built and passed static inspections, including a new check that Home/Core/workers contain no diagnostic CPU sampler. Its executable was **not run** against the personal installation.
- Prior actual NOVA Hello cancellation/direct-owner success and recovery-key-dialog cancellation evidence is reused: the pinned native helper, proof consumption, foreground/SID binding, enrollment/maintenance authorization and key codec were not changed by this repair. The current synthetic lifecycle, pending-verification and enrollment regressions recheck the affected display/control boundaries. No new PIN verification was requested.
- The prior 63 MiB authenticated-export throughput result is reused because the export codec, format, chunking, key handling and runtime are unchanged. Current export/removal, corruption/collision, quota and interruption tests requalify the affected filesystem/control paths. Physical power-loss durability, other filesystem/computer profiles, hardware-backed rollback resistance and actual provider termination remain outside the evidence.

One diagnostic harness attempt failed parsing its PowerShell role metadata before collecting samples (.evidence/m1-b/resources-1795992352422/failure.json; orchestration final-1795992319910). The harness was corrected; that aborted run is preserved and is not counted as an application resource measurement. The original application CPU failures remain preserved.

Evidence: .evidence/m1-b-cpu/final-1795992380972/ contains the exact corrected build, command arrays and pointers to all three resource runs; .evidence/m1-b-cpu/affected-1795992870250/ records affected checks and production inspection. Additional evidence is .evidence/m1-b-cpu/profile-1795992093532/ (four profiles, poll counts, analysis), guard-1795993082452/ (isolated guard comparison), repeated-results.json, preservation.json and cleanup.json. Refreshed suites are .evidence/m1-b-operations/regression-1795992890677/, automated-1795992245115/, integration-1795993065926/, crashes-1795993061625/, profile-1795993063821/, package-1795993084800/ and .evidence/m1-b-enrollment/automated-1795993035671/. Lifecycle’s six-case run is recorded by latest-lifecycle.json. Original evidence directories are untouched.

### Disposition and limits

The focused CPU blocker is resolved in this NOVA synthetic profile, with all six resource phases and affected checks passed. This is repeatability evidence over bounded idle windows, not a day-long soak, a different hardware/filesystem qualification or live-provider cancellation evidence. The precise historical CPU delta remains partly unattributed as described above. No remaining material blocker was found for reviewing the proposed deployment procedure; **personal activation/deployment and Git publication still require the Founder’s approval**. The six-step deployment procedure below remains the next proposed action, not an executed migration. M1-C remains held.

## Evidence and commands

All qualification uses the pinned `.tools/node-v26.13.1-win-x64/node.exe`; no packages were installed and no model/provider was loaded. Local evidence is deliberately ignored by Git:

- `.evidence/m1-b-operations/regression-1795974618848/` — strict Core checks and 180-test TAP output.
- `.evidence/m1-b-enrollment/automated-1795980029465/` — 35 enrollment regressions.
- `.evidence/m1-b-operations/automated-1795980089607/` — 29 operational component checks.
- `.evidence/m1-b-operations/integration-1795978603999/` — 12 real IPC/worker scenarios and 200-sample safety measurement.
- `.evidence/m1-b-operations/crashes-1795978153253/` — five actual interruption boundaries.
- `.evidence/m1-b-operations/profile-1795978738791/` — four profile/downgrade checks.
- `.evidence/m1-b-operations/capacity-1795978338896/` — large synthetic archive result.
- `.evidence/m1-b-operations/final-1795979235171/` — final command sequence, strict build and UI checks; orchestration stopped on failed resources.
- `.evidence/m1-b/resources-1795979261393/` — final 60-second visible/minimized samples, accessibility and screenshots.
- `.evidence/m1-b-operations/owner-1795975671004/` — earlier actual Hello cancellation/success. Subsequent owner-attempt directories preserve the deadline failure; there was no accepted proof for that final attempt.
- `.evidence/m1-b-operations/owner-1795991514735/` — successful direct owner-click Hello verification and actual native recovery-key-dialog cancellation. This supersedes the pending-interaction disposition, not the retained failure evidence. Only disposable synthetic identities were used.
- `.evidence/m1-b-operations/package-1795979978426/` — previous static production-package checks; no execution.

Exact command arrays, timestamps, output and exit codes are recorded by the final/regression harnesses. Principal entry points are `tools/build-operations-native-m1.ps1`, `tools/qualify-operations-{m1,integration-m1,crashes-m1,profile-m1,capacity-m1,owner-m1,package-m1,final-m1}.mjs`, plus the existing Home/sidebar/renderer/enrollment regression tools. Original failure records remain authoritative for their builds/runs; the focused correction results above govern the current recommendation.

## Preservation and changed scope

All 16 recorded personal-installation/data/preference/security/package hashes still match the before snapshot. Twelve selected runtime/dependency/mockup baseline files and all nine recorded historical failed-publication/restoration artifacts also match. Original Selene remains tracked-clean at 95377586d7b614b806cd795e7cabb22a88b1f423. No personal package was launched or migrated in this CPU investigation. Exact artifact-path process checks confirm no remaining processes from the diagnostic, corrected final or new integration builds. Qualification data and evidence remain local.

Changes are limited to Home/broker/Core integration, versioned trust-profile guards, dedicated audit/safety/export/fence modules, the additive native owner-helper interface, build/qualification tools and these approved planning/contract records. Existing package manifests/locks, qualified Core runtime, AGENTS.md, personal deployment pointer, original Selene and visual-reference assets are preserved. Source changes are unstaged and uncommitted; local/accepted checkpoint remains `4b07c71`.

## Review disposition and proposed personal deployment

**Hold at the qualified synthetic checkpoint for the Founder’s review.** Focused CPU requalification and the earlier direct native-owner/key-dialog check have passed. A terminal read-only archive reader is provided; an integrated Home archive-viewing interface is not claimed. Unverifiable/corrupted history may require separate operator review and is never automatically discarded/reset. Physical power-loss durability, other filesystem/computer profiles, complete same-user security-state rollback resistance and actual model-provider termination remain unverified/deferred.

After the Founder’s separate deployment approval:

1. Freeze the reviewed package/manifest and capture fresh stable-identity, personal-data, preference, raw-history and recovery-evidence hashes.
2. Close/drain the existing Home and verify/quiesce only its exact Core with the trusted current deployment manifest; preserve other processes and the old package.
3. Stage the hardened candidate and an exact, owner-reviewed security-profile activation operation. Do not launch a replacement installation or infer activation from reconnect/enrollment. Activation must have its own truthful operation-bound Windows Hello authorization.
4. Initialize the bounded independent control/fence metadata with the existing identities and restrictions; publish the version-3 trust checkpoint/witness while retaining credential retirements and permanent legacy guard. Do not rotate transport keys merely for bookkeeping or clear restrictions/audit history.
5. Open the new Home on the existing managed root. Verify current mutual authentication, explicit recovery state, downgrade/retired-key rejection and data/preference hashes. Lifting a recovery restriction remains a separate exact Hello action; no interrupted work is replayed.
6. Record actual outcome and discrepancies, leave the functioning Home open, and hold for review. Personal deployment, commits/pushes and M1-C require their separate authorization.


## Authorized upgrade preflight — blocked before personal changes

The Founder accepted the operational reliability/corrected qualification checkpoint and authorized the documented personal upgrade. Preflight then identified a missing production integration: the qualified package has no exact Windows Hello-bound security-profile activation action. EnrollmentStore.enableOperationsProfile is invoked directly only by synthetic qualification setup; neither the trusted broker/Home interface nor the native helper purpose/label allowlist implements the promised production activation workflow. Existing enroll, Resume, maintenance, revoke or audit-removal proofs must not be repurposed as activation approval. Synthetic component/profile tests remain valid, but they did not qualify this missing production migration entry point. The earlier statement that no material deployment blocker remained was too broad.

The attempt stopped before closing Home, stopping personal Core, launching the candidate or modifying personal data/security/launch records. No Hello prompt was requested and no new personal migration hash inventory was taken. Six pinned candidate Core/runtime/helper artifacts matched their manifest; candidate executable/ASAR hashes, frozen build manifest and previous launch record were retained locally under .evidence/m1-b-operations-deployment/ (latest.json points to the exact attempt). No evidence or previous package was removed.

Recommended next action: implement and synthetically qualify a narrow, truthful, single-use owner-verified profile-activation transaction, including interruption/reconciliation and restriction/identity/credential preservation, then review the hardened package before resuming personal upgrade. This attempt makes no production migration or post-upgrade availability/resource claim. No workaround, application repair, commit or push was performed; M1-C remains held.


## Supported security-profile activation qualification

November 29, 2026 — NOVA. **Passed focused synthetic qualification.** This supersedes the missing-production-activation blocker above. Personal upgrade, committing/pushing and M1-C remain held. No personal upgrade was retried.

### Implemented transaction

The [activation controller](../homes/windows/src/profile-activation.ts), [trusted broker](../homes/windows/src/main.ts), [preload](../homes/windows/src/preload.ts), [Home interface](../homes/windows/src/renderer.tsx) and [native verifier](../native/windows/owner-verifier.cpp) provide one fixed profile 2 → 3 operation. The dedicated profile-activation purpose and truthful Windows Hello prompt do not reuse enrollment, Resume, revocation, maintenance or audit-removal approval. The 21-method bridge accepts no renderer-supplied profile, installation, proof, credential or path; normal sender/frame/origin validation applies.

Fresh single-use verification binds installation/Founder/assistant identities, Windows Founder SID, current/target profile, trust revision, encrypted active credential-object hash, generation, retirement digest, restriction revision, random operation and nonce. Native HWND/account checks, the 120-second verification deadline and 60-second proof freshness remain. Effect publication including quiescence, and committed reconciliation, each have a bounded five-second budget. Core request deadlines are unchanged. Aether never receives the PIN.

After verification, a versioned DPAPI activation commit is durably staged and atomically hard-linked without replacement under security/enrollment/profile-activation/commit.dpapi. Missing safety state is sealed before atomic publication and starts conservatively Paused. Existing restrictions are preserved. The version-3 trust checkpoint/witness preserves the encrypted active credential object itself, transport keys, generation, stable IDs and complete retirements. A complete.dpapi receipt identifies the commit. Data, preferences, raw audit, legacy guard, permissions and interrupted work are not reset, imported, granted or replayed.

Uncommitted staging is never promoted. On restart, only a validated committed metadata transaction can reconcile without fresh verification; no proof or application work is replayed. Corrupt/conflicting state, capacity/persistence failure and uncertain completion fail closed or require review. Activation files count against the existing independent 256 KiB enrollment allocation and survive enrollment maintenance. Abandoned activation evidence may require capacity review rather than an automatic purge. Activation success is distinguished from ordinary Core availability and never implies Resume.

### Actual supported hardened upgrade

A disposable installation was created with the exact accepted 4b07c71 trust/enrollment source and synthetic data/credentials. Its accepted older production Core actually authenticated, then was quiesced through the pinned old deployment boundary. Initial state was managed profile 2 with two retired credential generations; profile 3 was not initialized directly.

The hardened production Home used an isolated LOCALAPPDATA root, existing-installation-only behavior, production fuses and no inspector/injected verifier. The Founder cancelled the dedicated prompt: profile 2, no activation commit and no initialized safety state were verified. The Founder then completed a fresh dedicated activation prompt. Durable profile 3/commit/completion and unchanged identities, encrypted active credentials, generation, retirements, data, preferences and original raw audit were verified.

Actual authenticated Home/Core operation was confirmed through HMAC/chain-verified production Core records: accepted session.open, completed successful status windows and observations tied to its current boot, plus exact live Home/Core image checks. No extra client, listener or proof injection was used for this observation. Paused remained durable. After the Founder closed that disposable Home, only its pinned Core was quiesced; Paused was verified again.

The rebuilt main/preload/renderer/CSS, Core, worker and verifier match the owner-tested artifacts byte-for-byte. Aether.exe and app.asar also match exactly. The real native cancellation/activation evidence therefore applies to the frozen final package without another Hello prompt. Six hardened-package checks plus dedicated workflow inspection confirm the production route/UI, dedicated native purpose/truthful prompt, no inspector/CPU sampler, pinned artifacts, restrictive fuses/ASAR integrity and dependency isolation.

### Results and measured limits

- 28 activation cases passed: successful scope/preservation, cancellation, injected timeout/unavailability, stale/future/substituted/replayed/wrong-purpose/profile/installation proofs, wrong Founder, concurrency, changed trust/restrictions, capacity/storage denial, deadlines and reconciliation.
- 12 actual process-interruption cases passed with confirmed child exit, covering activation staging/commit, safety staging/publication, trust record/witness staging/publication and completion staging/publication. Only committed metadata reconciled; preservation and Paused remained intact.
- Six additional security checks passed: malformed activation payloads, secondary-renderer denial, idempotence, current TLS positive and both retired generations rejected in both roles, accepted older Core rejection and activation/retirement preservation through trusted maintenance fixtures. Retired keys were tested only in private in-memory TLS with no listener.
- Strict checks/builds and all 180 M0 tests passed again with no skips/failures. Affected regressions passed: 35 enrollment, 30 operational components, 13 real IPC/worker integration, four profile/downgrade, nine Home, five sidebar, three renderer-security and six lifecycle checks.
- 200 actual Home status acknowledgements: 48.6 ms p95 / 86.7 ms maximum. 200 independent safety requests under concurrent authenticated status load: 4.32 ms p95 / 4.88 ms maximum. Limits remain 100/250 ms. Shell startup was 1682 ms against 5,000 ms, including qualification/debugger overhead.

Two fresh resource pairs used the migrated state, same package/settings/window, ten-second settling and 60 one-second intervals per state, with no concurrent qualification suite. CPU remains scoped Home/Core/helper CPU divided by actual wall time, without per-core normalization; shared working-set pages are conservatively counted. Each phase passed individually. The harness records stable PID roles and window events, and rejects active-visible focus/visibility changes or interrupted minimization.

| Fresh pair | Visible CPU/wall | Minimized CPU/wall | Highest peak RSS, MiB | Result |
| --- | --- | --- | --- | --- |
| 1 | 0.028717 | 0.000509 | 794.5 | Passed |
| 2 | 0.025201 | 0.000255 | 749.9 | Passed |

Unchanged limits are CPU/wall <=0.05, steady RSS <=1.5 GiB and peak RSS <=2 GiB. All four phases passed, with zero accessibility violations. Earlier samples interrupted by owner focus changes are retained but excluded from stable-window acceptance despite their raw metric pass. The original three-pair idle-correction evidence is also retained.

Real native cancellation/success is distinguished from verifier-seam timeout/unavailability injection. No Windows Hello settings were changed to manufacture unavailability. Unchanged native timeout handling/prior platform deadline evidence is reused; physical platform unavailability was not induced on NOVA. The prior 63 MiB export codec result and unaffected continuing-operation interruption evidence are reused because their algorithms/formats are unchanged; affected integration and new initialization/publication paths were requalified.

Failed harness assertions remain preserved: an incorrect expected sequence, omission of the initial credential file outside the objects folder, and an assumption that an optimized native purpose comparison must retain a contiguous executable string. The corrected checks retained the security requirements; actual native acceptance and the truthful prompt were verified. No safeguard or resource threshold was weakened.

Evidence is local/ignored under .evidence/m1-b-profile-activation/: automated-1795994619980 (28 cases); owner-1795994701986 (before, cancellation, activation, authenticated activity, cleanup); crashes-1795995867242 (12 current reproducible interruptions); security-1795995864802 (six checks); final-1795995226716 (builds/regressions/artifact comparison); verified-1795996041433 (strict-window resource pointers and hardened workflow checks); qualification-checkpoint.json; preservation-final.json. Earlier failed/successful attempts and blocked-deployment evidence were not deleted. Exact command arrays, timings and exit codes are retained by the harnesses.

All 16 recorded personal-installation hashes, 12 runtime/dependency/mockup hashes and nine historical failure-artifact hashes match. Original Selene remains tracked-clean at 95377586d7b614b806cd795e7cabb22a88b1f423. The personal installation, accepted package/active launch record, AGENTS.md, pinned dependencies/runtime and Git checkpoint 4b07c71 are unchanged. Candidate metadata now points to the activation-capable qualified build; the superseded candidate record was preserved separately. This is not a personal deployment or launch-record update.

### Verified procedure for later authorized personal upgrade

1. Freeze the reviewed package/manifest in .evidence/m1-b-profile-activation/production-build.json and recheck executable/ASAR/Core/worker/helper pins. Capture fresh personal identity/key/retirement, data/preference, raw-audit, recovery-evidence and old-package hashes; preserve the old package/launch record.
2. Close personal Home and verify/quiesce only its existing Core with the accepted active deployment manifest, exact executable/arguments, owner and start-time checks. Never use a candidate path to identify an old Core.
3. Open the frozen hardened Home on the existing root, without replacement initialization. The Founder clicks **Activate security profile 3 with Windows Hello** and personally verifies that dedicated operation; Fresh enrollment and Lift restrictions are separate actions.
4. Verify durable activation commit, safety state, version-3 trust record/witness and completion receipt. Confirm unchanged encrypted credentials/keys, generation, retirements and stable IDs. Preserve restrictions; missing controls start Paused. Cancellation before commit leaves profile 2. Reconcile a committed interruption by reopening the same supported package, never by downgrading/restoring old security state.
5. Confirm authenticated operation or report a separate service restriction; verify rollover/capacity, safety/maintenance controls, preservation, downgrade/retired-key rejection, hardening and applicable resource checks. Any lifting of restrictions needs separate exact owner authorization. Never reset audit, implicitly Resume or replay work. Stop/report unexpected discrepancies.
6. After verification, update the private active launch record/deployment outcome to the frozen package, retaining the previous record and evidence. Leave the personal Home open and hold for review. Commits/pushes and M1-C remain separate decisions.

At that pre-deployment checkpoint, the production migration entry point was qualified for review. Remaining limits include bounded idle observations rather than a long soak; physical power loss; other filesystem/computer profiles; complete same-user application/all-security-state rollback; and actual live-provider termination. No live inference was started. Personal deployment does not resume automatically under the earlier authorization.


## Personal production upgrade

November 29, 2026 — NOVA. **Upgraded and verified; awaiting the Founder’s review.** This records the separately authorized personal deployment. No commit or push was made. M1-C remains held until this checkpoint is accepted and published.

The exact frozen owner-tested production package was used. Executable/ASAR and all Core/runtime/helper pins were verified; previous package, launch record and historical evidence were retained. Fresh preservation hashes captured 14 pre-existing data/security/preference files, old audit/log history and nine historical failure artifacts. Stable IDs matched the earlier accepted deployment. Home was already closed; only its verified existing Core was quiesced using the original deployment manifest. The new hardened Home opened the existing root with replacement initialization disabled.

The Founder personally completed Activate security profile 3 with Windows Hello. The activation commit, profile-3 record/witness, safety state and completion receipt were verified. All stable identities, original encrypted active credential object, transport keys, generation and complete retirement set remained unchanged. Data/preferences and pre-existing security/history files were preserved except the intentionally upgraded managed witness. Raw audit was not reset; lifecycle history retained its unchanged prefix. No permission restoration, credential rotation, data import, implicit Resume or work replay occurred.

Forty-two post-activation checks passed. Actual authenticated Home/Core operation was confirmed from integrity-checked production audit records and exact live images. Current TLS succeeded and both historical transport pairs remained retired and rejected in both roles, tested only in private in-memory TLS without a listener or endpoint replacement. The accepted incompatible trust reader rejected current state; executable downgrade rejection reuses exact-package synthetic qualification. Expanded ordinary/critical/enrollment allocation usage is within 63.5 MiB / 256 KiB / 256 KiB bounds.

Automatic budget reporting/rollover, independent safety controls and audit maintenance/encrypted export are available in the exact qualified implementation and live authenticated service. Functional, exhaustion, responsiveness and renderer qualification is reused; no artificial 8,000-request storm, restriction mutation, audit export or history removal was imposed on personal data.

Production startup to an externally observed visible main window was 363 ms, against 5,000 ms. Read-only production resources used ten-second settling and 60 one-second intervals, valid observed window conditions, scoped Home/Core/helpers and no inspector/profiling/GUI automation. Visible CPU/wall: 0.009180, steady/peak RSS 505.8/507.8 MiB. Minimized CPU/wall: 0.000000, steady/peak RSS 506.9/507.3 MiB. Both passed unchanged limits of 0.05 CPU/wall, 1.5 GiB steady and 2 GiB peak. A recorded zero CPU delta means below the process timer resolution, not proof of literally zero background activity. The initial minimized-state wait expired without observing minimization; it collected no resource sample and is not a CPU failure. The Founder then explicitly confirmed minimization and the completed sample passed.

Acknowledgement performance reuses same-package qualified 200-sample evidence: Home p95/maximum 48.6/86.7 ms and independent safety under load 4.32/4.88 ms, against unchanged 100/250 ms limits. No unnecessary personal control stress was repeated.

The private active launch record now points to the verified frozen package and actual deployment outcome. The previous record/package/evidence remain. Home is left open. **Paused remains durable; lifting it was unnecessary and no Resume was performed.** Remaining limits are unchanged: full same-user application/security-state rollback, physical power loss/other filesystem profiles, bounded idle observations rather than a long soak, and actual model-provider termination deferred to M1-D. Native timeout/unavailability fault injection remains distinguished from actual platform conditions.

Private evidence is under .evidence/m1-b-personal-operations/; latest.json identifies the timestamped attempt. It includes frozen-artifacts.json, before.json, quiesced.json, launch.json, shell.json, verification-checks.json, post-activation.json, resources-visible.json, resources-minimized.json and deployment-outcome.json. These installation records remain local and ignored.


## Independent publication corrections

The original personal run recorded 42/42 checks and was preserved. The exact historical verifier omitted the leading hyphen on the PowerShell `-NonInteractive` flag. A benign multistatement probe on the pinned runtime returned the expected stdout and exit 0 with the malformed flag, but also emitted a diagnostic on stderr that the old gate ignored. The corrected verifier requires the proper flag, no spawn error, exit 0, exact stdout and empty stderr. Independent read-only checks corroborated the live Home and Core images, expected Core arguments and four frozen package pins. The personal verifier was not rerun. No upgrade, restart or installed-state change was performed.

The portable reader captures a private ciphertext snapshot (128 MiB maximum) and authenticates every chunk, final manifest and reconstructed file hash before output. Display uses that same snapshot and never reopens the archive. Plaintext is yielded in bounded chunks and cleared after consumption; the CLI waits for stdout writes before advancing. The archive format, AES-GCM, key handling and export/removal authorization are unchanged. No persistent plaintext or new dependencies were introduced. The result represents the captured archive, not later changes to its path.

Separate Windows qualification on pinned Node 26.13.1: strict Home typecheck, 19 reader tests, 30 operations component cases on repeat, 63 MiB export/verification and exact readback, and six production-package inspections passed. The first corrected operations run recorded an EPERM during an existing execution-fence fixture's control-file rename. The suite passed on an unchanged repeat. A first packaged-worker smoke run timed out due to an incorrectly shaped harness request; the corrected harness passed. All attempts are retained locally. The exact candidate reader matched the exercised standalone CLI. The packaged worker produced an encrypted synthetic archive with exact authenticated readback. The corrected production Home executable was not launched.

Earlier migration/Hello, M0, IPC/control, runtime-resource and downgrade results remain historical or reused for unchanged behavior; they are not new end-to-end qualification of the rebuilt package. The candidate reader, worker, Core, ASAR and Home executable differ from the installed package. Native helper, Windows Hello verifier, runtime and quiesce script matched byte-for-byte. No second computer, second OS or physical terminal was qualified in this correction. Publication, corrected-package installation and M1-C remain separately held.


## Final independent-review follow-up

The final follow-up adds privately owned, scoped recovery-key copies for synchronous and asynchronous audit display, with deterministic cleanup on successful output, verification failure, early stop, callback failure and broken stdout. It does not return a prepared iterator. The reader still authenticates the complete bounded ciphertext snapshot before display, with no persistent plaintext, format change or added dependency. The focused suite preserves its original checks and adds exact multi-file order/attribution, corruption of a later file and of the manifest, key independence and cleanup.

The retained synthetic EPERM fixture shows an unacknowledged Resume revision: the receipt was durable but the execution fence did not acknowledge it, so execution stayed denied. Three targeted synthetic faults also failed closed. The original filesystem denial cause remains unknown; no filesystem behavior was changed.

The exact hardened production candidate was launched against a separate existing-profile synthetic root on NOVA. It started in 1,146 ms and 415 ms (5,000 ms limit), authenticated to the packaged Core, denied unsupported fixture administration, and preserved durable Paused, trust generation, retirement state and selected fixture bytes across an isolated restart. Eligible 60-second idle CPU/wall ratios were 0.01296 visible and 0.00076 minimized; peak summed working sets were approximately 591 MiB and 492 MiB (limits 0.05 CPU/wall, 1.5 GiB steady, 2 GiB peak). Two 200-request endpoint samples passed the 100/250 ms p95/maximum limits: authenticated Core status 14.87/19.81 ms, and exact packaged safety-worker Pause under concurrent authenticated status load 0.98/22.82 ms. These samples measure transport and worker acknowledgement, not renderer paint time. Earlier full UI, native Hello migration, M0 and broader IPC evidence is retained for unchanged behavior; it was not repeated against the personal installation.

Earlier integrated attempts are retained: a competing diagnostic handshake while Home held the ordinary channel timed out, and a visible resource sample lost foreground and was discarded. The final test stages those measurements separately. Qualification is Windows/NOVA and synthetic; the exact final binaries are pinned in local evidence. The personal package was not replaced, restarted or resumed. No publication or M1-C work is authorized.

Final reader qualification passed 30/30 cases; the operational component suite passed 30/30 and hardened-package inspection passed 6/6. The 63 MiB fixture exported and verified in approximately 821 ms, and read back exactly in approximately 403 ms. The exercised standalone reader matched the packaged reader by SHA-256; the exact packaged audit worker exported and closed successfully. Byte comparison accounted for all changed runtime artifacts: the shared audit-codec change altered the worker, whose pin changed Core and Home main; ASAR integrity then updated the executable digest. No other Core or desktop executable logic difference was found.

Publication review excludes the four personal upgrade tools, portable archives, private evidence, generated outputs and canonical Planning. The tracked archive ignore rule is approved. Live GitHub main was verified read-only at 4b07c71. Final publication and any personal package rollout are separate owner decisions.


## Controlled final-candidate deployment (NOVA)

The independently accepted corrected M1-B production package was deployed to the existing NOVA installation, without rebuilding, enrollment, credential rotation, profile activation or Resume. Eleven accepted artifact pins and all 82 package files were verified before and after transition; the previous package and launch record were retained locally. Profile 3 remains active and durably Paused. The Home reports an authenticated connection, and the new Core boot produced successful status activity. Data, preferences, identities, trust and retirement records, and encrypted credential files were unchanged. Prior audit journal bytes were preserved; the audit tail advanced with logged activity and the per-boot fence rotated on clean shutdown and startup without changing the durable restriction. The private active launch record was updated after successful verification. No personal recovery keys or private archive contents were used. No stage, commit, push or M1-C work occurred.

New personal checks: startup 1365 ms (limit 5,000 ms). Window-eligible 60-second measurements: visible CPU/wall 0.017130, steady/peak working set 504.0/601.0 MiB; minimized 0.000256, 505.4/505.4 MiB. Both pass the 0.05 CPU/wall, 1.5 GiB steady and 2 GiB peak limits. Exact-package synthetic control-response evidence was reused: Core status p95/max 14.87/19.81 ms; packaged safety-worker Pause under authenticated load 0.98/22.82 ms, each over 200 samples (limits 100/250 ms). These are endpoint times, not renderer paint times. Exact-package 30/30 reader, packaged audit-worker and 6/6 hardening results were reused without stressing personal data or rechecking native Hello. No long soak, power-loss or new platform qualification was performed.
