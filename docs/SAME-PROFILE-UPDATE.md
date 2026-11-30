# Same-profile Home updates on NOVA

This procedure switches a qualified Windows Home package on an existing, enrolled profile-3 installation. Ordinary Home updates require identical Core, helper and runtime files. The qualified M1-C extension admits a reviewed Core and schema change under the narrower rules below.

## Prepare the deployment

Use the qualified portable Node runtime from the Aether workspace. Build tooling is used only to load the existing enrollment, safety and quiescence logic into a local diagnostic bundle. The production package is copied as released.

Prepare a private JSON configuration with absolute paths:

- `root`, `pointer`, `retention` and `evidence` identify the existing installation, current launch record, dedicated package retention directory and private evidence directory. The parent directories must already exist. For personal NOVA use the existing Aether data root and canonical personal launch record. Disposable qualification uses a workspace fixture and its own launch record.
- `previous` and `candidate` each describe a separately reviewed production package. A descriptor contains `directory`, `inventory`, `inventorySha256`, and `securityProfile`, with profile set to 3. Inventory JSON maps slash-separated package-relative paths to lowercase SHA-256 digests. Include the full contents of `Aether-win32-x64` and `core`. Use the approved inventory and pin the JSON file's SHA-256 after verifying every entry against the approval evidence. Do not construct an approval pin from an untrusted package's current bytes. The previous descriptor is needed to adopt a legacy launch record. Later operations use the verified descriptor carried in the active record.

Use a unique retained path for each installed package. Run one update at a time and leave the installation idle through verification. The updater uses an exclusive lock on the launch record. At this milestone, the production evidence establishes that the candidate uses hardened packaging, reports conversations and inference unavailable, and retains the disabled composer and independent safety controls.

## Update and rollback

From the Aether workspace, with the reviewed configuration path:

```powershell
& '.tools/node-v26.13.1-win-x64/node.exe' 'tools/same-profile-update.mjs' update '<private-config.json>'
& '.tools/node-v26.13.1-win-x64/node.exe' 'tools/same-profile-update.mjs' rollback '<private-config.json>'
```

Update verifies the active package, both complete inventories, all unchanged Core files and the existing managed profile. It copies the new package to a fresh retained path and verifies the copy before writing a transaction checkpoint. It closes only the verified old Home, uses the existing pinned Core quiescence helper, and checks the recorded state before starting the candidate against the existing root. Startup requires a visible Home within five seconds, verification of a new Core process and boot, and fresh integrity-verified authentication and status audit records. The updater rechecks the package and preservation before switching the launch record. The prior package and launch record are retained.

Rollback follows the same checks using the retained compatible package. It takes a fresh preservation baseline from the current installation. Newer data and durable restrictions stay in place. Both paths operate on launch metadata and packages, with read-only checks of managed state and normal application startup/shutdown activity. No enrollment, credential rotation, lifted restriction or assistant execution is authorized.

## Interrupted or failed updates

If a command fails, stop and retain the transaction, package copies and logs. An update that fails before the journal is published leaves the active record in place. An abandoned staging directory stays in retention for review.

If the journal exists, use the same configuration with the `recover` action. For a hard process exit, inspect the recorded PID in `<pointer>.update.lock` and confirm the original updater has exited before clearing that lock. An unreadable or ambiguous lock requires operator review. Never clear a live updater's lock. The recover action checks the retained manifest pair and preservation baseline, closes matching Home processes, quiesces Core, and relaunches the package selected by the current launch record. If the pointer was published, recovery verifies that package. If publication was interrupted earlier, recovery verifies the prior one. An unknown record or unexpected trust, data or audit discrepancy stops recovery for review. Recovery never restores a data or security snapshot.

```powershell
& '.tools/node-v26.13.1-win-x64/node.exe' 'tools/same-profile-update.mjs' recover '<private-config.json>'
```

The procedure compares application data, preferences, managed trust and enrollment files, durable safety state, snapshots, and retained audit prefixes. Chromium's live profile directory remains in place outside byte-for-byte comparison. The Core boot fence, audit append position, runtime files and caches can change during ordinary startup. The operator must review any preservation failure before retrying. Process interruption is the tested recovery model. Physical power-loss durability and other machines or filesystem profiles need separate qualification.

## Qualified M1-C Core and conversation schema extension

Use the same commands with the private configuration's `allowCoreUpgrade` set to true. Both pinned package descriptors must declare `conversationSchema` as 0 for the qualified legacy Home that leaves the conversation database alone, or 5 for the qualified reader and writer. The updater admits the reviewed Core entry point, audit worker, conversation worker, first SQLite binding addition and notices. It requires byte-identical helpers and runtime, and the same SQLite binding when both packages contain one. A package with a different conversation schema is outside this updater profile.

For an older launch record without a conversation schema declaration, supply the reviewed prior descriptor as `previous`. The updater accepts its declaration only when the directory and entire pinned inventory match the active package.

After quiescing the verified Home and Core, the updater records table digests and schema version. It makes a restricted backup before a nonempty database migration and verifies preserved rows after the forward migration. It witnesses an authenticated startup, quiesces again to check the database, and starts the selected package again before publishing the launch record. Leave Home idle until the updater reports success. An active or uncertain migration precondition, integrity mismatch or unreviewed component change stops the transaction without resetting the store.

Recovery and rollback keep the live database at its current version. A retained legacy Home can authenticate but has no conversation interface. Before launching it, the updater verifies and carries the latest signed audit witness into the legacy reader's format. It does not restore older security state or an older database. A deliberately interrupted snapshot leaves reviewable committed artifacts or inactive uncommitted files. An interrupted process's lock still requires exact process verification and manual reconciliation as above.
