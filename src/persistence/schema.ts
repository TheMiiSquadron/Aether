import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { fail, type Fault, type Identities } from "./protocol.js";
import { CONTROL_TABLES } from "../control/contracts.js";

// Adapted from Selene conversationStore: explicit transactions, strict tables,
// pre-migration shape checks, version rejection and no rebuilding unknown stores.
export const TABLES = Object.freeze({
  identities: `CREATE TABLE identities (slot TEXT PRIMARY KEY NOT NULL, id TEXT UNIQUE NOT NULL CHECK(length(id)=36)) STRICT`,
  managed_files: `CREATE TABLE managed_files (id TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL CHECK(length(sha256)=64), size INTEGER NOT NULL CHECK(size>=0 AND size<=1024)) STRICT`,
  records: `CREATE TABLE records (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES identities(id), assistant_id TEXT NOT NULL REFERENCES identities(id), revision INTEGER NOT NULL CHECK(revision>=1), data TEXT NOT NULL, file_id TEXT REFERENCES managed_files(id), UNIQUE(owner_id,assistant_id,id)) STRICT`,
  metadata: `CREATE TABLE metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT`,
});
export const INDEX_SQL = "CREATE INDEX records_scope_idx ON records(owner_id,assistant_id,id)";
export function transaction<T>(db: Database.Database, operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = operation(); db.exec("COMMIT"); return result; }
  catch (error) { if (db.inTransaction) db.exec("ROLLBACK"); throw error; }
}
export function faultAt(configured: Fault, point: Fault): void { if (configured === point) process.exit(86); }
const normalized = (sql: string): string => sql.replace(/\s+/g, " ").trim();
export function version(db: Database.Database): number { return Number(db.pragma("user_version", { simple: true })); }
export function verifySchema(db: Database.Database, expectedVersion: 1 | 2 | 3): void {
  const expected: Record<string, string> = { identities: TABLES.identities, managed_files: TABLES.managed_files, records: TABLES.records, records_scope_idx: INDEX_SQL };
  if (expectedVersion >= 2) expected.metadata = TABLES.metadata;
  if (expectedVersion === 3) Object.assign(expected, CONTROL_TABLES);
  const actual = db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all() as { name: string; sql: string }[];
  if (actual.length !== Object.keys(expected).length || actual.some(row => !expected[row.name] || normalized(row.sql) !== normalized(expected[row.name] ?? ""))) fail("INCOMPATIBLE");
  const foreignKeys: unknown = db.pragma("foreign_key_check");
  if (!Array.isArray(foreignKeys) || foreignKeys.length !== 0 || db.pragma("quick_check", { simple: true }) !== "ok") fail("RECOVERY_REQUIRED");
  if (expectedVersion >= 2) {
    const meta = db.prepare("SELECT key,value FROM metadata ORDER BY key").all() as { key: string; value: string }[];
    if (expectedVersion === 2 && JSON.stringify(meta) !== JSON.stringify([{ key: "format", value: "synthetic-records-v2" }])) fail("INCOMPATIBLE");
    if (expectedVersion === 3 && (meta.length !== 3 || meta[0]?.key !== "format" || meta[0].value !== "synthetic-records-v3" || meta[1]?.key !== "last_auth_time" || meta[2]?.key !== "policy_revision" || !meta.slice(1).every(row => /^(0|[1-9][0-9]{0,15})$/.test(row.value) && Number.isSafeInteger(Number(row.value))))) fail("INCOMPATIBLE");
  }
}
export function initializeSchema(db: Database.Database, fault: Fault): void {
  const current = version(db);
  if (![0, 1, 2, 3].includes(current)) fail("INCOMPATIBLE");
  db.pragma("foreign_keys = ON");
  if (current === 0) {
    if ((db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all()).length) fail("INCOMPATIBLE");
    transaction(db, () => {
      db.exec(TABLES.identities); db.exec(TABLES.managed_files); db.exec(TABLES.records); db.exec(INDEX_SQL);
      const insert = db.prepare("INSERT INTO identities(slot,id) VALUES (?,?)");
      for (const slot of ["installation", "owner.initial", "assistant.selene"]) insert.run(slot, randomUUID());
      db.pragma("user_version = 1");
    });
  }
  if (version(db) === 1) {
    verifySchema(db, 1);
    transaction(db, () => {
      db.exec(TABLES.metadata);
      db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run("format", "synthetic-records-v2");
      db.pragma("user_version = 2");
      faultAt(fault, "migration-before-commit");
    });
  }
  if (version(db) === 2) {
    verifySchema(db, 2);
    transaction(db, () => {
      for (const sql of Object.values(CONTROL_TABLES)) db.exec(sql);
      db.prepare("UPDATE metadata SET value=? WHERE key='format'").run("synthetic-records-v3");
      db.prepare("INSERT INTO metadata VALUES (?,?)").run("last_auth_time", "0");
      db.prepare("INSERT INTO metadata VALUES (?,?)").run("policy_revision", "0");
      db.pragma("user_version = 3");
      faultAt(fault, "migration-v3-before-commit");
    });
  }
  verifySchema(db, 3);
}
export function identities(db: Database.Database): Identities {
  const rows = db.prepare("SELECT slot,id FROM identities ORDER BY slot").all() as { slot: string; id: string }[];
  const validSlots = ["installation", "owner.initial", "assistant.selene", "owner.synthetic", "assistant.synthetic"];
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (rows.length < 3 || rows.length > 5 || rows.some(row => !validSlots.includes(row.slot) || !uuidPattern.test(row.id))) fail("RECOVERY_REQUIRED");
  const map = Object.fromEntries(rows.map(row => [row.slot, row.id]));
  const installationId = map.installation, ownerId = map["owner.initial"], seleneId = map["assistant.selene"];
  if (!installationId || !ownerId || !seleneId) fail("RECOVERY_REQUIRED");
  return { installationId, ownerId, seleneId };
}
