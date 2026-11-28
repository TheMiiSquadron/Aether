import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, renameSync, statSync } from "node:fs";
import { isBoundedJson } from "../contracts/validation.js";
import type { DomainRecord, ManagedFileReference } from "../ports.js";
import { boundedRead, childPath, directory, durableNew, fixtureRoot, sha256 } from "./paths.js";
import { fail, isManifest, isStoredFile, isStoredRecord, SCHEMA_VERSION, STORAGE_LIMITS, type Fault, type Manifest, type Scope, type Snapshot, type State, type Value, type WireRequest } from "./protocol.js";
import { faultAt, identities, initializeSchema, transaction, verifySchema, version } from "./schema.js";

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
  verifySchema(db, 2);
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
function inspectSnapshot(root: string, manifest: Manifest): Snapshot {
  const content = boundedRead(childPath(root, dbName), STORAGE_LIMITS.databaseBytes);
  if (content.length !== manifest.database.size || sha256(content) !== manifest.database.sha256) fail("RECOVERY_REQUIRED");
  const db = new Database(childPath(root, dbName), { readonly: true, fileMustExist: true });
  try {
    const summary = databaseSummary(db);
    if (summary.installationId !== manifest.installationId || JSON.stringify(summary.files) !== JSON.stringify(manifest.files)) fail("RECOVERY_REQUIRED");
    const files = childPath(root, "files");
    const entries = readdirSync(files).sort();
    if (JSON.stringify(entries) !== JSON.stringify(manifest.files.map(file => fileName(file.id)).sort())) fail("RECOVERY_REQUIRED");
    for (const file of manifest.files) checkFile(files, file);
    return { id: manifest.backupId, installationId: summary.installationId, records: summary.records, files: summary.files.length, digest: summary.digest, activation: "restricted" };
  } finally { db.close(); }
}

/** Trusted synthetic fixture store only. Never composed with an unauthenticated Core route. */
export function openFixtureStore(inputRoot: string, fault: Fault) {
  const root = fixtureRoot(inputRoot);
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
    const state = (): State => ({ ...identities(db), schemaVersion: 2, recoveryRequired, quarantined, pid: process.pid, journalMode: "wal", synchronous: 2, sqliteVersion });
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
    async function backup(): Promise<Snapshot> {
      if (readdirSync(backups).length >= 16) fail("UNAVAILABLE");
      const id = randomUUID();
      const pending = directory(backups, `${id}.pending`);
      const fileDir = directory(pending, "files");
      await db.backup(childPath(pending, dbName));
      // Capture is serialized with all writes. Normalize the captured standalone DB,
      // rather than copying an active main database without its WAL.
      const copy = new Database(childPath(pending, dbName));
      let capture;
      try { copy.pragma("journal_mode = DELETE"); capture = databaseSummary(copy); } finally { copy.close(); }
      for (const file of capture.files) {
        checkFile(managed, file);
        durableNew(childPath(fileDir, fileName(file.id)), boundedRead(childPath(managed, fileName(file.id)), STORAGE_LIMITS.fileBytes));
      }
      const database = boundedRead(childPath(pending, dbName), STORAGE_LIMITS.databaseBytes);
      const manifest: Manifest = { formatVersion: "1.0.0", schemaVersion: 2, backupId: id, installationId: capture.installationId, status: "complete", scope: "synthetic-fixtures-only", activation: "restricted", database: { name: dbName, sha256: sha256(database), size: database.length }, files: capture.files };
      if (!isManifest(manifest)) fail("FAILED");
      durableNew(childPath(pending, "manifest.json"), JSON.stringify(manifest));
      const result = inspectSnapshot(pending, manifest);
      faultAt(fault, "backup-before-publish");
      renameSync(pending, childPath(backups, `${id}.complete`));
      return result;
    }
    function restore(id: string): Snapshot {
      if (readdirSync(restores).length >= 16) fail("UNAVAILABLE");
      const source = childPath(backups, `${id}.complete`);
      const manifest: unknown = JSON.parse(boundedRead(childPath(source, "manifest.json"), 16_384).toString("utf8"));
      if (!isManifest(manifest) || manifest.backupId !== id) fail("INCOMPATIBLE");
      inspectSnapshot(source, manifest);
      const restoreId = randomUUID(), pending = directory(restores, `${restoreId}.pending`);
      const files = directory(pending, "files");
      durableNew(childPath(pending, dbName), boundedRead(childPath(source, dbName), STORAGE_LIMITS.databaseBytes));
      for (const file of manifest.files) durableNew(childPath(files, fileName(file.id)), boundedRead(childPath(source, "files", fileName(file.id)), STORAGE_LIMITS.fileBytes));
      durableNew(childPath(pending, "manifest.json"), JSON.stringify(manifest));
      const result = inspectSnapshot(pending, manifest);
      faultAt(fault, "restore-before-publish");
      renameSync(pending, childPath(restores, `${restoreId}.review`));
      // Never activate snapshots or their identity/permissions: current security and
      // lifecycle reconciliation are not yet implemented or qualified.
      return { ...result, id: restoreId };
    }
    return {
      async handle(request: WireRequest): Promise<Value> {
        if (closed) fail("UNAVAILABLE");
        const p = request.payload;
        if (request.operation === "initialize") return state();
        if (request.operation === "close") { db.close(); closed = true; return null; }
        if (recoveryRequired) fail("RECOVERY_REQUIRED");
        if (request.operation === "scope") {
          if (scopes.size >= 16) fail("UNAVAILABLE");
          const ownerSlot = `owner.${p.owner as string}`, assistantSlot = `assistant.${p.assistant as string}`;
          transaction(db, () => {
            for (const slot of [ownerSlot, assistantSlot]) db.prepare("INSERT OR IGNORE INTO identities(slot,id) VALUES (?,?)").run(slot, randomUUID());
          });
          const rowId = (slot: string): string => (db.prepare("SELECT id FROM identities WHERE slot=?").get(slot) as { id: string }).id;
          const scope = { token: randomUUID(), installationId: identities(db).installationId, ownerId: rowId(ownerSlot), assistantId: rowId(assistantSlot) };
          scopes.set(scope.token, scope); return scope;
        }
        if (request.operation === "backup") return backup();
        if (request.operation === "restore") return restore(p.backupId as string);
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
          const result = transaction(db, () => {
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
          });
          faultAt(fault, "record-after-commit");
          return result;
        }
        if (request.operation === "attach") {
          const record = read(scope, p.recordId as string);
          if (!record || record.revision !== p.revision) fail("CONFLICT");
          const content = Buffer.from(p.content as string, "utf8");
          if (content.length > STORAGE_LIMITS.fileBytes || filesOf(db).length >= STORAGE_LIMITS.files) fail("INVALID_REQUEST");
          const file = { id: randomUUID(), sha256: sha256(content), size: content.length };
          const stage = childPath(staging, `${file.id}.stage`);
          durableNew(stage, content);
          faultAt(fault, "file-staged");
          renameSync(stage, childPath(managed, fileName(file.id)));
          faultAt(fault, "file-published");
          const result = transaction(db, () => {
            db.prepare("INSERT INTO managed_files VALUES (?,?,?)").run(file.id, file.sha256, file.size);
            db.prepare("UPDATE records SET file_id=?,revision=revision+1 WHERE id=? AND owner_id=? AND assistant_id=? AND revision=?").run(file.id, record.id, scope.ownerId, scope.assistantId, record.revision);
            faultAt(fault, "record-before-commit");
            return read(scope, record.id);
          });
          faultAt(fault, "record-after-commit");
          return result;
        }
        fail("INVALID_REQUEST");
      },
      close(): void { if (!closed) { db.close(); closed = true; } },
    };
  } catch (error) { if (db.open) db.close(); throw error; }
}
