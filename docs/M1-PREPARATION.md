# M1 accepted decisions and preparation outcome

November 29, 2026 — NOVA, Windows x64. **Current: preparation passed under accepted SDK deferral; M1-B implemented and qualified for review.** Earlier blocked findings below remain historical evidence. M0 remains Verified and Complete at checkpoint `7b6ac51693177ef0a3c541223a900687a9bc8a3f`.

Canonical accepted decisions are recorded in [the M1 plan](../../Aether%20Planning/M1-IMPLEMENTATION-PLAN.md), [contracts](../../Aether%20Planning/M1-A-PREFLIGHT-AND-CONTRACTS.md), [dependency manifest](../../Aether%20Planning/M1-A-DEPENDENCY-MANIFEST.json) and [source reuse inventory](../../Aether%20Planning/technical/M1-SELENE-REUSE-INVENTORY.md). Existing roadmap, architecture, Homes and reuse indexes link these records. The decisions include authenticated local Windows IPC, separate Home/Core runtimes, DPAPI software credentials with the accepted same-user limitation, transparent revocation-aware renewal, explicit limits, privacy-first forgetting, selected Mistral profile for M1-D, canonical activity tuples and future activity treatments as candidates only.

## Actual preparation

- Separate Home and optional provider package boundaries and npm lockfiles created. Qualified Core Node 26.13.1, root dependency manifest/lock and native SQLite boundary preserved.
- Home: 332 resolved entries; 288 applicable packages installed using `npm ci --ignore-scripts --strict-peer-deps --no-audit --no-fund`. No lifecycle scripts, global installs, native compilation or automatic rebuilds executed. Provider: 12 resolved entries, lockfile only; not installed.
- All 344 entries use official npm registry URLs and SHA-512 lock integrity. Registry ECDSA signatures verified against signed name/version/integrity, with no gaps. npm installation additionally verifies downloaded Home tarball integrity. This is package provenance, not a security guarantee or signature verification of an Electron runtime binary.
- Home npm audit: no reported advisories at execution. Provider: two high affected-package entries representing one underlying advisory, not two independent vulnerabilities.
- Installed-package license declarations reviewed; available package notice files retained locally with source and hash index. Six published Home packages have no license/notice file in their contents, including nested inspection: `@esbuild/win32-x64@0.28.2`, `err-code@2.0.3`, `node-api-version@0.2.1`, `read-binary-file-arch@1.0.6`, `saxes@6.0.0`, `yoga-layout@3.2.1`. SPDX metadata alone does not complete notice obligations. Exact-version upstream notice recovery remains outstanding before distribution/incorporation qualification. Electron binary/Chromium notices have not yet been retrieved or qualified.
- Five final dependency-only synthetic checks passed under standalone Node 26.13.1: React/React DOM rendering, jsdom/Testing Library DOM, prebuilt esbuild version, TSX bundling, strict TypeScript TSX compilation. Initial compilation fixture failed because its cache-directory location could not resolve the isolated React JSX types. Explicit declaration-path mapping repaired this harness issue; both failed results remain preserved. This does not qualify Electron runtime, application behavior or renderer security.

## Material blocker and recommendation

`@lmstudio/sdk@2.1.0` resolves `zod@3.25.76`. [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) reports high-severity memory exhaustion for Zod versions below 4.6.6. The SDK declares Zod `^3.22.4`; substituting Zod 4 would violate that declared major-version range and needs separate compatibility qualification. npm proposes downgrading SDK to 0.3.0; this was not applied. Actual exploitability in Aether is unestablished, because no provider integration or inference has been implemented in this increment. The advisory remains unresolved, not waived.

Recommended review decision: explicitly defer the optional SDK dependency until M1-D, keeping its package uninstalled and unused, so the isolated Home/native preparation can continue after notice completion. Alternatively approve a separately reviewed patched provider stack. Neither SDK deferral, a forced override, a downgrade nor an alternative provider has been adopted automatically. Conditional M1-B entry remains blocked pending that decision and remaining preparation checks.

## Unexecuted and preserved

Electron binary retrieval/runtime verification, native helper build/DPAPI/pipe/mTLS checks, Home implementation, M1-B security/lifecycle tests, resource measurements, visual evidence and M0 regression rerun were not executed after the preparation blocker. Existing 180-test M0 evidence is retained; there is no new 180-test result. No claim of M1-B readiness or qualification is made.

Preparation writes are confined to isolated `homes/windows` and `providers/lmstudio` manifests/lockfiles, Home `node_modules`, task tools, `.cache/m1`, `.evidence/m1-a-preparation`, application status documentation and authorized canonical planning additions. Network retrieval used the official npm registry and authoritative advisory/documentation sources; no local provider calls, model loading, live inference, imports, privileged tools or remote application access occurred. `%LOCALAPPDATA%\Aether` was not created. No commits or pushes.

Local evidence: `.evidence/m1-a-preparation/commands.jsonl`, both `*-audit.json` files, `resolved-review.json`, `resolved-review-summary.json`, `notices/index.json`, final and initial `home-smoke*.json`, `preserved-before.json` and `preservation-after.json`. Caches, dependencies, synthetic files and evidence remain excluded by existing `.gitignore` rules. Original Selene, visual mockup, prior evidence, failed artifacts, runtime, root lock and AGENTS.md are preserved; see the final preservation result for exact checks.


## Accepted SDK deferral — November 29, 2026

Alex explicitly defers @lmstudio/sdk@2.1.0 and its affected Zod chain until M1-D. They are absent from installed runtime and active M1-B locks. Original manifests/lock and advisory evidence remain retained locally, without suppression, override or downgrade. M1-D must reassess patched SDKs and compatible documented LM Studio HTTP APIs; this is not eventual approval of the affected SDK. Provider-independent interfaces and the selected Mistral profile remain unchanged. Bounded Home/native preparation resumes; M1-B remains conditional on successful preparation and stops at its review boundary.

The earlier preparation-blocked outcome remains historical evidence; this amendment removes the SDK from the active preparation gate, not its advisory from future review.


## Resumed preparation result — November 29, 2026

The accepted SDK deferral is applied: active provider lock has zero dependencies and the vulnerable graph remains evidence only. All six notice requirements are resolved: exact upstream files for esbuild, saxes and Yoga; published metadata/README attribution plus standard MIT terms for the three upstreams without a separate license/copyright-year notice. No missing copyright year was invented. All prior installed notices and Electron/Chromium notices are retained.

Official Electron 45.5.0 ZIP SHA-256 matched the signed npm package embedded checksum. The upstream executable is NotSigned; this does not claim Authenticode publisher authentication. Its measured Node/Chromium match the proposal. A hardened ASAR packaged synthetic fixture passed release-fuse, sandbox, context-isolation and no-renderer-Node checks. MSVC 14.44.35207/SDK 10.0.26100.0 built the static-runtime helper; DPAPI, duplicate mutex, endpoint rejection, TLS 1.3 over secured pipe and unknown certificate tests passed. Initial full-duplex synchronous-pipe stall was repaired using overlapped IO; failed evidence preserved. File-protocol rejection with hardened fuses was addressed by custom protocol, without relaxing fuses.

Preparation passes for this bounded local profile; M1-B may proceed under existing conditional authorization. Cross-logon experiments, production code signing and provider qualification remain outside this evidence. Exact results: `.evidence/m1-b-preparation/preparation-result.json`. M1-B must still independently qualify composed application security, lifecycle, resources and visual behavior.


## M1-B review boundary — November 29, 2026

Preparation and scoped M1-B qualification passed. See [M1-B implementation and qualification](M1-B-QUALIFICATION.md) for actual architecture, measurements, preservation, fixes and remaining limits. No provider chain was reintroduced, and M1-C remains separately authorized.
