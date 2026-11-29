# M1-B — Secure Windows Home and Core integration

November 29, 2026, NOVA / Windows x64. Implemented; scoped qualification results below. M1 remains active at the M1-B review boundary. M1-C, model loading/inference, personal-data imports, remote Home access, commits and pushes remain unauthorized.

## Delivered architecture

The three-column React/TypeScript Home follows the supplied mockup's layout, hierarchy and collapsible activity panel. The five SVGs are exact authorized copies. Four assistant identities appear in Pantheon navigation; Alex is the founder. Only Selene's Home is enabled. Future destinations/assistants are visibly unavailable, the composer is disabled, and activity/connection labels reflect actual state. No conversations, drafts, models, memory or fixture administration are exposed.

Global Adaptive/Classic/Messaging selection, three initial gemstone presets and panel visibility persist independently of identity/activity colors. Full conversation presentation, reactions, broader appearance and delivery qualification remain in their approved later stages. New CSS uses no copied legacy Pebble animations. Reduced-motion behavior is explicit; there are no continuous Home animations to keep running while inactive.

The renderer uses a frozen seven-method preload bridge. Main checks the exact primary WebContents, main frame, packaged custom-protocol origin and operation-specific payload. Sandboxing/context isolation are enabled; renderer Node, webviews, navigation, new windows, permissions, downloads, inline script and network fetch are denied. The custom protocol serves only a fixed asset whitelist under restrictive CSP. No renderer credential, raw IPC, filesystem, SQL, executable or generic request API exists.

The trusted broker uses mutually authenticated TLS 1.3 over a local native named pipe. The helper sets a protected current-logon-SID/SYSTEM DACL, rejects remote clients, reserves the first pipe instance and verifies the peer helper's logon and executable path. Role-specific certificates are independently pinned. Keys are generated through ephemeral CNG keys and stored in an Aether-purpose-bound, user-scoped DPAPI envelope. No certificate-store enrollment, privileged process, service installation or system setting is involved. The accepted same-user limitation still applies.

The independent standalone Node Core host composes M0's validated Core status contract. The qualified root runtime and SQLite boundary remain intact; SQLite/fixture administration are not bundled into Home or opened by this stage. Stable installation/owner/Selene identifiers are created only by explicit bootstrap and remain separate from synthetic fixture identities. Incomplete or unverifiable bootstrap fails closed instead of resetting trust.

Authentication does not confer record/tool Authority: only session opening/renewal and bounded Home status are available; other operations default to Deny. Sessions are connection/installation/boot bound, rotate on renewal, and enforce 30-minute absolute / 10-minute idle limits. Active sessions renew transparently; idle-expired sessions may reauthenticate existing credentials without bootstrap. Revocation, changed/unverifiable credentials and authorization denial never trigger that recovery. Fresh enrollment/approval is not synthesized.

The native launcher starts only the fixed sibling standalone Core, with an explicit executable path, no command shell, no elevation and Windows handle inheritance disabled. A secured ownership mutex prevents duplicate Core instances within the qualified interactive-logon profile; the pipe also reserves its first instance. Cross-logon ownership expansion remains unqualified. Discovery PID data is not an authentication or process-killing authority. Home closure preserves Core; reconnect verifies current trust and never replays interrupted operations. The no-inheritance launch uses the documented [Win32 CreateProcessW contract](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw). Core restarts invalidate old boot-bound sessions.

Frames are bounded to 64 KiB, outstanding broker operations to 16, and commands to five seconds including pending time. Oversized/invalid requests are rejected, never truncated. Lost confirmations are reported as uncertain. No inference occupies this path. Credential-profile changes and the durable revocation marker are checked before every exposed Core operation. Audit records contain bounded operation/outcome metadata, never tokens, credentials or supplied content; unavailable audit capacity fails closed. Lifecycle diagnostics are bounded and sanitized.

## Qualification results

| Area | Actual evidence / disposition |
| --- | --- |
| Dependencies | Home lock: 332 resolved / 288 installed applicable packages, lifecycle scripts disabled. Registry signatures/integrity verified. Home and unchanged Core audits: zero reported advisories at execution. Deferred SDK/Zod absent from active locks/runtime; archived findings retained |
| Notices | Six outstanding requirements resolved using three exact upstream notices and three published-MIT attribution/README supplements with standard MIT terms; no invented copyright years. Installed dependency, Electron/Chromium, Core-bundle dependency and standalone Node notices retained/included |
| Native/runtime | Approved MSVC 14.44.35207 / SDK 10.0.26100.0, static runtime, unprivileged helper. DPAPI/tamper checks, mutex, endpoint validation, TLS positive, unknown-client/server and expired-client/server negatives passed (nine check groups) |
| Home | Nine groups passed: shell/identity layout, renderer isolation/bridge, bootstrap, 200 actual control requests, invalid appearance, global settings/panel, renewal, permissions and restart continuity with the same Core PID |
| Core trust/recovery | Nine groups passed: missing/incorrect/expired session, clock rollback, renewal/revocation distinction, version/installation scope, denied protected/fixture operations, secret-free audit, duplicate Core, malformed/oversized frames, credential alteration, crash boot fencing and durable revocation |
| Foreground revocation | Declined confirmation leaves trust unchanged; confirmed restriction persists; renewal fails; restart/connect cannot reset it. Confirmation results are controlled by the privileged inspector in the synthetic qualification build, not a production test hook |
| M0 regression | Strict root typecheck and build passed; 180/180 tests passed, zero failed/skipped/cancelled. New evidence routing is the only change to M0 runtime/test sources; historical evidence is not overwritten |
| Packaging | esbuild + Forge, ASAR-only Home, separate standalone Core; no provider/Zod/native SQLite bundle. Release fuses disable RunAsNode, Node options, CLI inspector and extra file privileges; enable cookie encryption, ASAR integrity and ASAR-only loading. A deliberately altered synthetic ASAR was rejected |
| Accessibility/visual | Zero automated WCAG 2 A/AA and 2.1 AA violations in the present single-frame shell; normal and 980-pixel outer-width screenshots inspected, no horizontal overflow. Axe uses its single-frame mode because Electron does not support the default temporary-page operation. This is not complete M1-F accessibility certification |

| Measurement | Result | Approved limit |
| --- | --- | --- |
| Fresh Home process, OS file cache warm, visible shell | 1.28 s | <=5 s |
| Connected control acknowledgements (200 sequential actual requests, renderer/broker/TLS/Core validation included) | p95 3.3 ms; max 3.7 ms | p95 <=100 ms; max <=250 ms |
| idle-visible, 61.0 s | CPU/wall 0.18%; final RSS 698.6 MiB; sampled peak 701.4 MiB | CPU/wall <=5%; steady <=1536 MiB; peak <=2048 MiB |
| idle-minimized, 60.9 s | CPU/wall 0.15%; final RSS 701.2 MiB; sampled peak 702.1 MiB | CPU/wall <=5%; steady <=1536 MiB; peak <=2048 MiB |

CPU is summed Aether process CPU time divided by wall time, not normalized across processor count. RSS sums working sets, including shared pages; one-second samples cover the two idle windows, not an exhaustive trace of transient allocations. Process IDs and raw samples are retained. LM Studio and the test driver are excluded; ordinary Codex development activity was present. The same final Core bundle hash is used in qualification and release. Idle-resource evidence is reused across the final temporary-path and failure-explanation-only amendments: Core and steady-state renderer paths are unchanged; the final Home/control/restart suite and release package were requalified. The instrumented Home enables CLI inspection/DevTools solely for tests and uses a synthetic root; release disables both and uses the approved managed root.


Tests use isolated synthetic roots beneath `.fixtures`, task caches beneath `.cache/m1`, and qualified artifacts beneath `.tools` or `.cache/m1/distribution-*`. The production default is `%LOCALAPPDATA%\Aether`, including application-owned temporary/cache paths; no personal-data import or automatic legacy/fixture promotion occurs. Five-second request deadlines remain independent of later inference deadlines. Provider Stop/TTFT/context performance is not claimed before M1-D.

Additional renderer checks passed: extra arguments/oversized values rejected before privileged IPC; CSP inline-script/network denial and popup denial; same-origin secondary WebContents rejected by the broker.

## Repairs and diagnostic limitations

Preserved failures led to focused repairs: synchronous duplex pipe I/O stalled and was replaced with overlapped I/O; readiness parsing now accepts Windows CRLF; failed handshakes retain error listeners through secondary stream errors; detached Core launch now explicitly forbids inherited Windows handles. A controlled synthetic-Core termination released the earlier launcher close wait; the corrected launcher passes Home-close/same-Core restart tests. Added sanitized lifecycle diagnostics distinguish startup/pipe/exit state.

Harness corrections are recorded separately: fuse wire values are ASCII states, hardened file-protocol rejection required the accepted custom protocol, stale fixture paths/settings were corrected, and unsupported Electron permission/axe APIs were replaced with actual renderer permission queries and axe single-frame mode. Original failed outputs/artifacts remain local.

Expired-server testing retained `CERT_HAS_EXPIRED`. The expired-client fixture was rejected without reaching the application, but the proxy exposed generic stream-abort/closure codes instead of retaining a specific PKIX code. The earlier over-specific diagnostic assertion failed and remains preserved. The functional acceptance criterion remains unchanged: a validly signed, explicitly trusted but expired fixture must receive no application response. Its matching fresh-client counterpart succeeds; expiry/signature facts and observed error codes are retained separately. No permissive TLS fallback was added.

## Preservation, limits and review boundary

The SDK amendment is recorded in canonical Planning and [preparation documentation](M1-PREPARATION.md). M1-D must reassess patched SDKs and documented local HTTP APIs; the deferred affected SDK is not eventually approved. The selected Mistral Small 3.2 24B Instruct Q4_K_M / 8192 context profile is unchanged, with no model loading or inference in this stage.

Same-user software-key limitations, cross-logon/other-device experiments, code signing/SmartScreen reputation, installation/update lifecycle and full accessibility/delivery qualification remain outside this bounded evidence. The official Electron binary and locally built artifacts are unsigned; archive provenance/integrity is verified, not Authenticode publisher identity. Native `/MT` runtime redistribution remains subject to the existing MSVC license; no additional runtime installer was used. No hardware-backed protection or containment claim is made. Platform references: [Microsoft DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata), [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses), [Electron ASAR integrity](https://www.electronjs.org/docs/latest/tutorial/asar-integrity).

M0's recorded power-loss/filesystem/historical-causation limitations and the deferred disconnected-authorization discrepancy remain unchanged. Disconnected execution remains unavailable. This bounded initial profile caps each connection at 10,000 requests and local auth/status audit capacity at 1 MiB; exhaustion fails closed with an explanation, rather than silently deleting audit history. Sustained-use retention and maintenance must be reviewed before relying on later personal-data capabilities. Current revocation is a monotonic restriction: a fresh-enrollment recovery UI is deliberately unavailable rather than silently resetting credentials.

Original Selene, mockup, prior evidence and failed backup/restoration artifacts are checked against preserved hashes; Git checkpoint, root lock/runtime and AGENTS.md are preserved. Synthetic processes are stopped after qualification. No unrelated software/settings changes, privilege elevation, commits or pushes were performed. See `.evidence/m1-b/preservation.json` and qualification indexes for exact scope/results.

Recommended next action: review M1-B's implementation, screenshots and bounded limitations; authorize M1-C separately if accepted. M1 itself is not complete or finally qualified.

## Changed files and reproduction

- `homes/windows`: isolated manifests/lock, five exact assets, supplemental notices, TypeScript Home/preload/broker/Core-host/trust/session sources, CSS/HTML and strict configuration.
- `native/windows/aether-local.cpp`: fixed-purpose local transport/credentials/Core launcher.
- `providers/lmstudio`: empty active dependency boundary; affected original manifests/lock archived as evidence.
- `tools/*-m1*`: reviewed dependency/native preparation, esbuild/Forge packaging and scoped security/UI/resource qualification commands.
- `src/persistence/supervisor.ts` and four M0 test files: only a new `AETHER_QUALIFY_M1` evidence destination before existing destinations.
- `docs/MILESTONES.md`, this report and preparation documentation; authorized canonical Planning plan/contracts/manifest/reuse and status links.

Use standalone `.tools/node-v26.13.1-win-x64/node.exe` for `tools/build-home-m1.mjs` (release) or `--qualification` (instrumented synthetic root), and the `tools/qualify-*-m1.mjs` / `tools/measure-home-m1.mjs` checks. Native build is `tools/build-native-m1.ps1`. Root and Home strict typechecks use their existing pinned compiler/configuration. Exact executed commands, criteria, versions and outputs are indexed under `.evidence/m1-a-preparation`, `.evidence/m1-b-preparation` and `.evidence/m1-b`; caches/evidence/builds remain ignored. Reproduction should use a new qualification root, never a preserved failure artifact or production store.


## Subsequent secure fresh-enrollment follow-up

The seven-method bridge and v1 trust profile above describe the accepted original M1-B checkpoint. The authorized follow-up adds four fixed recovery methods and managed trust generations in a separate synthetic qualification build. See [fresh enrollment](M1-B-FRESH-ENROLLMENT.md) for current contracts, exact evidence, retirement/rollback boundaries and the personal-migration hold. The original qualification evidence and working personal release remain preserved.


## Personal production deployment — November 29, 2026

Alex subsequently authorized deployment and personal migration. Following a cancelled verification and explicit resumption, Alex personally completed Windows Hello. The hardened enrollment-production Home is deployed and left connected; managed generation 1 rotates both pairs and retires all four prior fingerprints. All stable IDs and original data/preference/recovery hashes were preserved; 25 post-migration checks passed. The original audit and permanent guard remain intact. See [actual deployment outcome](M1-B-PERSONAL-DEPLOYMENT.md) for the distinction between live connection and in-memory retired-certificate tests, evidence, changed files and remaining limits. This supersedes the earlier personal-migration hold only. M1-C, commits and pushes remain held.


## Accepted checkpoint publication — November 29, 2026

Alex accepted the fresh-enrollment implementation, qualification and completed personal production deployment, including their stated limitations, and authorized the GitHub checkpoint on main. Earlier hold/no-publication statements above describe previous review boundaries. Current scope includes security/enrollment implementation, isolated qualification tooling, hardened production activation and public-safe documentation. Private evidence, installation identifiers, credentials, generated artifacts and runtime stores remain local. Canonical Planning remains outside this Git repository; accepted decisions are reflected in these application contracts/reports. Broader operational-limit work remains the next separate objective; M1-C is held.
