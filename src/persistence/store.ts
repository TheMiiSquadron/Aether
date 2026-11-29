import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { isBoundedJson } from "../contracts/validation.js";
import type { DomainRecord, ManagedFileReference } from "../ports.js";
import { boundedRead, childPath, directory, durableNew, fixtureRoot, sha256 } from "./paths.js";
import { fail, isManifest, isStoredFile, isStoredRecord, SCHEMA_VERSION, STORAGE_LIMITS, type Fault, type Manifest, type Scope, type Snapshot, type State, type Value, type WireRequest } from "./protocol.js";
import { faultAt, identities, initializeSchema, transaction, verifySchema, version } from "./schema.js";
import { createControlStore } from "../control/store.js";
import type { ControlCommand } from "../control/contracts.js";
import { createFailureTracker } from "./diagnostics.js";
import { publishSnapshot, sealSnapshot, type PublicationControl, type PublicationEvent } from "./publication.js";
import { commitNames, flushSnapshotDatabase, publishedSnapshot, publishCommit, type CommitOptions } from "./commit-record.js";

interface Row { id: string; owner_id: string; assistant_id: string; revision: number; data: string; file_id: string | null }
const dbName = "store.sqlite";
const fileName = (id: string): string => `${id}.bin`;
function dataText(data: unknown): string {
  if (!isBoundedJson(data) || data === null || typeof data !== "object" || Array.isArray(data)) fail("INVALID_REQUEST");
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text) > STORAGE_LIMITS.dataBytes) fail("INVALID_REQUEST");
  return text;
}
function filesOf(db: Database.Database): ManagedFileReference[] {
  const files = db.prepare("SELECT id,sha256,size FROM managed_files ORDER BY id").all();
  if (files.length > STORAGE_LIMITS.files || !files.every(isStoredFile)) fail("RECOVERY_REQUIRED");
  return files;
}
function mapped(db: Database.Database, row: Row): DomainRecord {
  let data: unknown;
  try { data = JSON.parse(row.data) as unknown; } catch { fail("RECOVERY_REQUIRED"); }
  dataText(data);
  const file = row.file_id === null ? null : db.prepare("SELECT id,sha256,size FROM managed_files WHERE id=?").get(row.file_id);
  const record = { id: row.id, revision: row.revision, data, file };
  if (!isStoredRecord(record)) fail("RECOVERY_REQUIRED");
  return record;
}
function databaseSummary(db: Database.Database): { records: number; files: ManagedFileReference[]; digest: string; installationId: string } {
  if (version(db) !== SCHEMA_VERSION) fail("INCOMPATIBLE");
  verifySchema(db, 3);
  const ids = identities(db);
  const rows = db.prepare("SELECT * FROM records ORDER BY id").all() as Row[];
  if (rows.length > STORAGE_LIMITS.records) fail("RECOVERY_REQUIRED");
  for (const row of rows) {
    mapped(db, row);
    const owner = db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'owner.%'").get(row.owner_id);
    const assistant = db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'assistant.%'").get(row.assistant_id);
    if (!owner || !assistant) fail("RECOVERY_REQUIRED");
  }
  const files = filesOf(db);
  const identityRows = db.prepare("SELECT slot,id FROM identities ORDER BY slot").all();
  return { records: rows.length, files, digest: sha256(JSON.stringify({ identityRows, rows, files })), installationId: ids.installationId };
}
function checkFile(root: string, file: ManagedFileReference): void {
  const content = boundedRead(childPath(root, fileName(file.id)), STORAGE_LIMITS.fileBytes);
  if (content.length !== file.size || sha256(content) !== file.sha256) fail("RECOVERY_REQUIRED");
}
function inspectSnapshot(root: string, manifest: Manifest, trace: ReturnType<typeof createFailureTracker>, prefix: "backup.verify" | "restore.verify-source" | "restore.verify-stage", fault: Fault): Snapshot {
  trace.run(`${prefix}.read`, () => {
    const content = boundedRead(childPath(root, dbName), STORAGE_LIMITS.databaseBytes);
    if (content.length !== manifest.database.size || sha256(content) !== manifest.database.sha256) fail("RECOVERY_REQUIRED");
  });
  const db = trace.run(`${prefix}.open`, () => {
    if (fault === "backup-verify-error" && prefix === "backup.verify") throw Object.assign(new Error("synthetic fixture diagnostic canary; never log messages"), { code: "EIO" });
    return new Database(childPath(root, dbName), { readonly: true, fileMustExist: true });
  });
  try {
    const summary = trace.run(`${prefix}.check`, () => {
      const value = databaseSummary(db);
      if (value.installationId !== manifest.installationId || JSON.stringify(value.files) !== JSON.stringify(manifest.files)) fail("RECOVERY_REQUIRED");
      return value;
    });
    const files = childPath(root, "files");
    trace.run(`${prefix}.files`, () => {
      const entries = readdirSync(files).sort();
      if (JSON.stringify(entries) !== JSON.stringify(manifest.files.map(file => fileName(file.id)).sort())) fail("RECOVERY_REQUIRED");
      for (const file of manifest.files) checkFile(files, file);
    });
    return { id: manifest.backupId, installationId: summary.installationId, records: summary.records, files: summary.files.length, digest: summary.digest, activation: "restricted" };
  } finally { trace.run(`${prefix}.close`, () => db.close()); }
}

/** Trusted synthetic fixture store only. Never composed with an unauthenticated Core route. */
export function openFixtureStore(inputRoot: string, fault: Fault, publisher: "rename" | "commit-record" = "commit-record", commitHook?: (object: string, kind: "backup" | "restore") => Promise<void>) {
  const trace = createFailureTracker();
  let publicationEvents: PublicationEvent[] = [];
  const root = fixtureRoot(inputRoot);
  const intentPath = childPath(root, ".publication-intent.json");
  let publicationBlocked = existsSync(intentPath);
  let awaitingAck: { requestId: string; text: string } | undefined;
  const dbPath = childPath(root, dbName);
  if (existsSync(dbPath) && statSync(dbPath).size > STORAGE_LIMITS.databaseBytes) fail("RECOVERY_REQUIRED");
  // Reject redirection of SQLite's generated companions as well as the main file.
  for (const suffix of ["-wal", "-shm", "-journal"]) childPath(root, dbName + suffix);
  const db = new Database(dbPath, { timeout: 1000 });
  try {
    initializeSchema(db, fault);
    identities(db);
    db.pragma("journal_mode = WAL"); db.pragma("synchronous = FULL");
    const pageSize = Number(db.pragma("page_size", { simple: true }));
    db.pragma(`max_page_count = ${Math.floor(STORAGE_LIMITS.databaseBytes / pageSize)}`); db.pragma("wal_autocheckpoint = 32");
    if (db.pragma("journal_mode", { simple: true }) !== "wal" || db.pragma("synchronous", { simple: true }) !== 2) fail("INCOMPATIBLE");
    const sqliteVersion = (db.prepare("SELECT sqlite_version() AS version").get() as { version: string }).version;
    const control = createControlStore(db);
    control.recover();
    if (fault === "database-full") db.pragma(`max_page_count = ${Number(db.pragma("page_count", { simple: true }))}`);
    const managed = directory(root, "files"), staging = directory(root, "staging"), quarantine = directory(root, "quarantine");
    const backups = directory(root, "backups"), restores = directory(root, "restores");
    let recoveryRequired = false, quarantined = 0, closed = false;
    const scopes = new Map<string, Scope>();
    const summary = databaseSummary(db);
    for (const file of summary.files) {
      try { checkFile(managed, file); } catch { recoveryRequired = true; }
    }
    for (const folder of [managed, staging]) {
      const names = readdirSync(folder);
      if (names.length > 64) fail("RECOVERY_REQUIRED");
      for (const name of names) {
        if (folder === managed && summary.files.some(file => fileName(file.id) === name)) continue;
        const source = childPath(folder, name);
        boundedRead(source, STORAGE_LIMITS.fileBytes);
        if (readdirSync(quarantine).length >= 64) fail("RECOVERY_REQUIRED");
        renameSync(source, childPath(quarantine, `${randomUUID()}.orphan`));
        quarantined++;
      }
    }
    const state = (): State => ({ ...identities(db), schemaVersion: 3, recoveryRequired: recoveryRequired || publicationBlocked, quarantined, pid: process.pid, journalMode: "wal", synchronous: 2, sqliteVersion });
    const read = (scope: Scope, id: string): DomainRecord | null => {
      const row = db.prepare("SELECT * FROM records WHERE id=? AND owner_id=? AND assistant_id=?").get(id, scope.ownerId, scope.assistantId) as Row | undefined;
      if (!row) return null;
      const record = mapped(db, row);
      if (record.file) { try { checkFile(managed, record.file); } catch { recoveryRequired = true; fail("RECOVERY_REQUIRED"); } }
      return record;
    };
    function scopeFor(payload: Record<string, unknown>): Scope {
      const scope = scopes.get(payload.token as string);
      if (!scope) fail("UNAUTHORIZED");
      return scope;
    }
    function publicationOptions(pending: string, manifest: Manifest, context: PublicationControl) {
      let attempts = 0;
      return { ...context, validate: () => sealSnapshot(pending, manifest), observe: (event: PublicationEvent) => { if (publicationEvents.length < 12) publicationEvents.push(event); },
        rename: (source: string, destination: string) => {
          attempts++;
          if (fault === "publication-permission-denied") throw Object.assign(new Error("fixture only"), { code: "EPERM", syscall: "rename" });
          if (fault === "publication-busy-persistent" || (fault === "publication-busy-twice" && attempts <= 2) || (fault === "publication-changed" && attempts === 1)) {
            if (fault === "publication-changed") durableNew(childPath(pending, "unexpected.fixture"), "synthetic changed inventory");
            throw Object.assign(new Error("fixture only"), { code: "EBUSY", syscall: "rename" });
          }
          renameSync(source, destination);
        }, afterRename: () => faultAt(fault, "publication-after-rename") };
    }
    async function publish(pending: string, destination: string, manifest: Manifest, prefix: "backup" | "restore", context: PublicationControl & { requestId: string }): Promise<void> {
      if (publicationBlocked || existsSync(intentPath)) fail("RECOVERY_REQUIRED");
      const text = JSON.stringify({ format: 1, requestId: context.requestId, publicationId: randomUUID(), kind: prefix, manifestHash: sha256(JSON.stringify(manifest)), source: pending.slice(root.length + 1), destination: destination.slice(root.length + 1) });
      // Intent is outside the sealed snapshot. Retain it across interruption or
      // lost acknowledgement; neither restart nor another request may clear it.
      publicationBlocked = true;
      durableNew(intentPath, text);
      try {
        if (publisher === "commit-record") {
          const id = basename(destination).replace(/\.commit\.json$/, "");
          const options: CommitOptions = { ...context,
            ...((commitHook || fault === "commit-before-link-wait" || fault === "commit-before-link-exit") ? { beforeLink: async () => { faultAt(fault, "commit-before-link-exit"); if (fault === "commit-before-link-wait") await new Promise<void>(resolve => setTimeout(resolve, 100)); await commitHook?.(pending, prefix); } } : {}),
            afterLink: () => faultAt(fault, "publication-after-rename"),
            observe: (event, elapsedMs) => { if (publicationEvents.length < 12) publicationEvents.push({ attempt: 1, event: event === "published" ? "published" : "terminal", elapsedMs, ...(event === "cleanup-retained" ? { code: "CLEANUP_RETAINED" } : {}) }); }
          };
          if (fault === "publication-permission-denied") options.link = () => { throw Object.assign(new Error("fixture denial"), { code: "EPERM", syscall: "link" }); };
          await trace.runAsync(`${prefix}.publish.commit`, () => publishCommit(pending, id, manifest, prefix, options));
        } else await publishSnapshot(pending, destination, trace, prefix, publicationOptions(pending, manifest, context));
        awaitingAck = { requestId: context.requestId, text };
      } catch (error) {
        if (!existsSync(pending) || (publisher === "commit-record" && existsSync(destination) && !(error instanceof Error && "code" in error && error.code === "CONFLICT")) || (error instanceof Error && "code" in error && error.code === "UNCERTAIN")) fail("UNCERTAIN");
        // Known failure before commit: retain the pending set, clear only our
        // byte-identical intent. Any intent anomaly stays fenced for review.
        if (boundedRead(intentPath, 4096).toString("utf8") === text) { unlinkSync(intentPath); publicationBlocked = false; }
        throw error;
      }
    }
    async function backup(context: PublicationControl & { requestId: string }): Promise<Snapshot> {
      if (publicationBlocked) fail("RECOVERY_REQUIRED");
      if (readdirSync(backups).length >= 16) fail("UNAVAILABLE");
      const id = randomUUID();
      const pending = directory(backups, `${id}.${publisher === "commit-record" ? "object" : "pending"}`);
      const fileDir = directory(pending, "files");
      await trace.runAsync("backup.capture", () => db.backup(childPath(pending, dbName)));
      // Capture is serialized with all writes. Normalize the captured standalone DB,
      // rather than copying an active main database without its WAL.
      const capture = trace.run("backup.normalize", () => {
        const copy = new Database(childPath(pending, dbName));
        try { copy.pragma("journal_mode = DELETE"); return databaseSummary(copy); } finally { copy.close(); }
      });
      trace.run("backup.files", () => {
        for (const file of capture.files) {
          checkFile(managed, file);
          durableNew(childPath(fileDir, fileName(file.id)), boundedRead(childPath(managed, fileName(file.id)), STORAGE_LIMITS.fileBytes));
        }
      });
      const database = trace.run("backup.database-read", () => boundedRead(childPath(pending, dbName), STORAGE_LIMITS.databaseBytes));
      const manifest: Manifest = { formatVersion: "2.0.0", schemaVersion: 3, backupId: id, installationId: capture.installationId, status: "complete", scope: "synthetic-fixtures-only", activation: "restricted", database: { name: dbName, sha256: sha256(database), size: database.length }, files: capture.files };
      if (!isManifest(manifest)) fail("FAILED");
      durableNew(childPath(pending, "manifest.json"), JSON.stringify(manifest), (step, action) => trace.run(`backup.manifest.${step}`, () => {
        if (fault === "backup-flush-error" && step === "flush") throw Object.assign(new Error("synthetic private-content-canary"), { code: "ENOSPC" });
        const result = action();
        if (fault === "backup-close-error" && step === "close") throw Object.assign(new Error("synthetic private-content-canary"), { code: "EIO" });
        return result;
      }));
      const result = inspectSnapshot(pending, manifest, trace, "backup.verify", fault);
      if (publisher === "commit-record") flushSnapshotDatabase(childPath(pending, dbName));
      faultAt(fault, "backup-before-publish");
      await trace.runAsync("backup.publish", async () => {
        const destination = publisher === "commit-record" ? commitNames(backups, id).final : childPath(backups, `${id}.complete`);
        if (fault === "backup-publish-blocked") durableNew(destination, "synthetic collision sentinel");
        await publish(pending, destination, manifest, "backup", context);
      });
      return result;
    }
    async function restore(id: string, context: PublicationControl & { requestId: string }): Promise<Snapshot> {
      if (publicationBlocked) fail("RECOVERY_REQUIRED");
      if (readdirSync(restores).length >= 16) fail("UNAVAILABLE");
      const { source, manifest } = trace.run("restore.manifest-read", () => publishedSnapshot(backups, id, "backup"));
      inspectSnapshot(source, manifest, trace, "restore.verify-source", fault);
      const restoreId = randomUUID(), pending = directory(restores, `${restoreId}.${publisher === "commit-record" ? "object" : "pending"}`);
      const files = directory(pending, "files");
      trace.run("restore.stage", () => {
        durableNew(childPath(pending, dbName), boundedRead(childPath(source, dbName), STORAGE_LIMITS.databaseBytes));
        for (const file of manifest.files) durableNew(childPath(files, fileName(file.id)), boundedRead(childPath(source, "files", fileName(file.id)), STORAGE_LIMITS.fileBytes));
        durableNew(childPath(pending, "manifest.json"), JSON.stringify(manifest));
      });
      const result = inspectSnapshot(pending, manifest, trace, "restore.verify-stage", fault);
      faultAt(fault, "restore-before-publish");
      await trace.runAsync("restore.publish", async () => {
        const destination = publisher === "commit-record" ? commitNames(restores, restoreId).final : childPath(restores, `${restoreId}.review`);
        if (fault === "restore-publish-blocked") durableNew(destination, "synthetic collision sentinel");
        await publish(pending, destination, manifest, "restore", context);
      });
      // Never activate snapshots or their identity/permissions: current security and
      // lifecycle reconciliation are not yet implemented or qualified.
      return { ...result, id: restoreId };
    }
    return {
      async handle(request: WireRequest, signal?: AbortSignal): Promise<Value> {
        trace.reset();
        publicationEvents = [];
        if (closed) fail("UNAVAILABLE");
        const p = request.payload;
        if (request.operation === "initialize") return state();
        if (request.operation === "close") { db.close(); closed = true; return null; }
        if (request.operation === "control") return control.admin(p as unknown as ControlCommand);
        if (recoveryRequired) fail("RECOVERY_REQUIRED");
        if (request.operation === "scope") {
          if (scopes.size >= 16) fail("UNAVAILABLE");
          const ownerSlot = `owner.${p.owner as string}`, assistantSlot = `assistant.${p.assistant as string}`;
          transaction(db, () => {
            for (const slot of [ownerSlot, assistantSlot]) db.prepare("INSERT OR IGNORE INTO identities(slot,id) VALUES (?,?)").run(slot, randomUUID());
          });
          const rowId = (slot: string): string => (db.prepare("SELECT id FROM identities WHERE slot=?").get(slot) as { id: string }).id;
          const token = randomUUID(), ownerId = rowId(ownerSlot), assistantId = rowId(assistantSlot);
          const details = control.createSession(ownerId, assistantId, token, p.ttlMs as number);
          const scope = { token, installationId: identities(db).installationId, ownerId, assistantId, ...details };
          scopes.set(scope.token, scope); return scope;
        }
        const context = { deadlineAt: request.deadlineAt, requestId: request.requestId, ...(signal ? { signal } : {}) };
        if (request.operation === "backup") return backup(context);
        if (request.operation === "restore") return restore(p.backupId as string, context);
        const result = control.authorize(request, () => {
        const scope = scopeFor(p);
        if (request.operation === "read") return read(scope, p.recordId as string);
        if (request.operation === "readFile") {
          const record = read(scope, p.recordId as string);
          if (!record?.file) return null;
          return { content: boundedRead(childPath(managed, fileName(record.file.id)), STORAGE_LIMITS.fileBytes).toString("utf8") };
        }
        if (request.operation === "write") {
          const record = p.record as { id: string; revision: number; data: Record<string, unknown> };
          const text = dataText(record.data);
          const result = (() => {
            const previous = read(scope, record.id);
            if (previous ? record.revision !== previous.revision : record.revision !== 0) fail("CONFLICT");
            if (previous) db.prepare("UPDATE records SET revision=revision+1,data=? WHERE id=? AND owner_id=? AND assistant_id=? AND revision=?").run(text, record.id, scope.ownerId, scope.assistantId, record.revision);
            else {
              if ((db.prepare("SELECT count(*) AS count FROM records").get() as { count: number }).count >= STORAGE_LIMITS.records) fail("UNAVAILABLE");
              if (db.prepare("SELECT id FROM records WHERE id=?").get(record.id)) fail("CONFLICT");
              db.prepare("INSERT INTO records VALUES (?,?,?,?,?,NULL)").run(record.id, scope.ownerId, scope.assistantId, 1, text);
            }
            if (fault === "record-rollback") fail("FAILED");
            faultAt(fault, "record-before-commit");
            const result = read(scope, record.id);
            if (!result) fail("FAILED");
            return result;
          })();
          return result;
        }
        if (request.operation === "attach") {
          const record = read(scope, p.recordId as string);
          if (!record || record.revision !== p.revision) fail("CONFLICT");
          const content = Buffer.from(p.content as string, "utf8");
          if (content.length > STORAGE_LIMITS.fileBytes || filesOf(db).length >= STORAGE_LIMITS.files) fail("INVALID_REQUEST");
          const file = { id: randomUUID(), sha256: sha256(content), size: content.length };
          const stage = childPath(staging, `${file.id}.stage`);
          if (fault === "file-partial-write") {
            durableNew(stage, content.subarray(0, Math.max(1, Math.floor(content.length / 2))));
            faultAt(fault, "file-partial-write");
          }
          durableNew(stage, content);
          faultAt(fault, "file-staged");
          renameSync(stage, childPath(managed, fileName(file.id)));
          faultAt(fault, "file-published");
          const result = (() => {
            db.prepare("INSERT INTO managed_files VALUES (?,?,?)").run(file.id, file.sha256, file.size);
            db.prepare("UPDATE records SET file_id=?,revision=revision+1 WHERE id=? AND owner_id=? AND assistant_id=? AND revision=?").run(file.id, record.id, scope.ownerId, scope.assistantId, record.revision);
            faultAt(fault, "record-before-commit");
            return read(scope, record.id);
          })();
          return result;
        }
        fail("INVALID_REQUEST");
        });
        if (request.operation === "write" || request.operation === "attach") faultAt(fault, "record-after-commit");
        return result;
      },
      auditInvalid: control.auditInvalid,
      diagnosticFailures: trace.snapshot,
      publicationEvents: () => publicationEvents.map(event => ({ ...event })),
      acknowledgePublication(requestId: string): void {
        if (!awaitingAck || awaitingAck.requestId !== requestId) return;
        if (boundedRead(childPath(root, ".publication-intent.json"), 4096).toString("utf8") !== awaitingAck.text) fail("RECOVERY_REQUIRED");
        unlinkSync(intentPath); publicationBlocked = false; awaitingAck = undefined;
      },
      close(): void { if (!closed) { db.close(); closed = true; } },
    };
  } catch (error) { if (db.open) db.close(); throw error; }
}
