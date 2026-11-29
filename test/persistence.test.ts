import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync, existsSync, symlinkSync, linkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createPersistenceHarness as createUnprivilegedHarness, type PersistenceHarness } from "../src/persistence/supervisor.js";
import { CONTRACT_VERSION } from "../src/contracts/types.js";
import { isManifest, isReply, isRequest, STORAGE_VERSION, StorageError, type Fault, type Manifest, type State } from "../src/persistence/protocol.js";
import { sha256 } from "../src/persistence/paths.js";
import { createCoreHarness } from "../src/transport/injection.js";

function fixture(): string {
  mkdirSync(resolve(".fixtures"), { recursive: true });
  return mkdtempSync(resolve(".fixtures/m0-c-"));
}
// M0-C storage regressions explicitly provision owner permissions; defaults stay Deny.
async function createPersistenceHarness(options: Parameters<typeof createUnprivilegedHarness>[0]): Promise<PersistenceHarness> {
  const app = await createUnprivilegedHarness({ ...options, publisher: "rename" });
  return Object.freeze({ ...app, get alive() { return app.alive; }, session: async (...args: Parameters<PersistenceHarness["session"]>) => {
    const session = await app.session(...args);
    await app.admin({ kind: "task.state", taskId: session.context.taskId, state: "active", resume: true });
    for (const operation of ["read", "write", "attach", "readFile"] as const) await app.admin({ kind: "rule.put", token: session.context.sessionId, operation, resourceId: "*", effect: "allow", expiresAt: session.expiresAt });
    return session;
  } });
}
function errorCode(code: string | string[]): (error: unknown) => boolean {
  return error => error instanceof StorageError && (Array.isArray(code) ? code.includes(error.code) : error.code === code);
}
async function using(root: string, run: (app: PersistenceHarness) => Promise<void>, fault: Fault = "none"): Promise<void> {
  const app = await createPersistenceHarness({ root, fault });
  try { await run(app); } finally { await app.close(); }
}
function seedV1(root: string): { installationId: string; ownerId: string; seleneId: string; recordId: string } {
  const ids = { installationId: randomUUID(), ownerId: randomUUID(), seleneId: randomUUID(), recordId: randomUUID() };
  const db = new Database(join(root, "store.sqlite"));
  try {
    db.exec(readFileSync(resolve("test/fixtures/schema-v1.sql"), "utf8"));
    for (const [slot, id] of [["installation", ids.installationId], ["owner.initial", ids.ownerId], ["assistant.selene", ids.seleneId]]) db.prepare("INSERT INTO identities VALUES (?,?)").run(slot, id);
    db.prepare("INSERT INTO records VALUES (?,?,?,?,?,NULL)").run(ids.recordId, ids.ownerId, ids.seleneId, 1, '{"synthetic":"v1 preserved"}');
  } finally { db.close(); }
  return ids;
}

test("stable identities, scoped records and driver-independent ports persist across process restart", async () => {
  const root = fixture(), recordId = randomUUID();
  let initial: State | undefined;
  let syntheticOwnerId = "", syntheticAssistantId = "";
  await using(root, async app => {
    assert.notEqual(app.state.pid, process.pid);
    assert.equal(app.state.journalMode, "wal"); assert.equal(app.state.synchronous, 2);
    assert.equal(app.state.sqliteVersion, "3.54.1");
    initial = app.state;
    const session = await app.session();
    const assistantB = await app.session("initial", "synthetic");
    const ownerB = await app.session("synthetic", "selene");
    assert.notEqual(session.context.assistantId, assistantB.context.assistantId);
    assert.notEqual(session.context.ownerId, ownerB.context.ownerId);
    syntheticOwnerId = ownerB.context.ownerId; syntheticAssistantId = assistantB.context.assistantId;
    const saved = await session.write(recordId, 0, { synthetic: "private fixture" });
    assert.equal(saved.revision, 1);
    assert.equal(await assistantB.read(recordId), null);
    assert.equal(await ownerB.read(recordId), null);
    await assert.rejects(assistantB.write(recordId, 0, { intrusion: true }), errorCode("CONFLICT"));
    await ownerB.write(randomUUID(), 0, { synthetic: "other owner" });
    const portReply = await session.port.read({ contractVersion: CONTRACT_VERSION, requestId: randomUUID(), context: session.context, payload: { recordId } });
    assert.deepEqual(portReply, { ok: true, value: saved });
    const update = await session.port.write({ contractVersion: CONTRACT_VERSION, requestId: randomUUID(), context: session.context, payload: { record: { id: recordId, revision: 1, data: saved.data } } });
    assert.equal(update.ok, true);
    await session.attach(recordId, 2, "private synthetic attachment");
    assert.equal(await assistantB.readFile(recordId), null);
    assert.equal(await ownerB.readFile(recordId), null);
    assert.deepEqual(await session.port.read({ contractVersion: CONTRACT_VERSION, requestId: randomUUID(), context: { ...session.context, ownerId: ownerB.context.ownerId }, payload: { recordId } }), { ok: false, code: "UNAUTHORIZED" });
  });
  await using(root, async app => {
    assert.equal(app.state.installationId, initial?.installationId);
    assert.equal(app.state.ownerId, initial?.ownerId);
    assert.equal(app.state.seleneId, initial?.seleneId);
    const session = await app.session();
    assert.deepEqual((await session.read(recordId))?.data, { synthetic: "private fixture" });
    assert.equal(await (await app.session("initial", "synthetic")).read(recordId), null);
    assert.equal((await app.session("initial", "synthetic")).context.assistantId, syntheticAssistantId);
    assert.equal((await app.session("synthetic", "selene")).context.ownerId, syntheticOwnerId);
    assert.deepEqual(await session.readFile(recordId), { content: "private synthetic attachment" });
  });
});

test("versioned migration preserves identities and data; interrupted migration rolls back to supported v1", async () => {
  const root = fixture(), ids = seedV1(root);
  await assert.rejects(createPersistenceHarness({ root, fault: "migration-before-commit" }), errorCode("UNCERTAIN"));
  const prior = new Database(join(root, "store.sqlite"));
  try {
    assert.equal(prior.pragma("user_version", { simple: true }), 1);
    assert.equal((prior.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='metadata'").get() as { n: number }).n, 0);
    assert.equal((prior.prepare("SELECT data FROM records WHERE id=?").get(ids.recordId) as { data: string }).data, '{"synthetic":"v1 preserved"}');
  } finally { prior.close(); }
  await using(root, async app => {
    assert.equal(app.state.schemaVersion, 3);
    assert.equal(app.state.installationId, ids.installationId);
    assert.equal(app.state.ownerId, ids.ownerId);
    assert.equal(app.state.seleneId, ids.seleneId);
    assert.deepEqual((await (await app.session()).read(ids.recordId))?.data, { synthetic: "v1 preserved" });
  });
});

test("future, malformed and nonempty unversioned stores are rejected without reset", async () => {
  for (const sql of ["CREATE TABLE future_data(value TEXT); INSERT INTO future_data VALUES ('preserve'); PRAGMA user_version=99", "CREATE TABLE unknown(value TEXT)", "CREATE TABLE sqliteXextra(value TEXT)", "CREATE TABLE identities(id TEXT); PRAGMA user_version=1", "CREATE TABLE wrong(value TEXT); PRAGMA user_version=2"]) {
    const root = fixture(), path = join(root, "store.sqlite"), db = new Database(path);
    db.exec(sql); db.close();
    const before = sha256(readFileSync(path));
    await assert.rejects(createPersistenceHarness({ root }), errorCode("INCOMPATIBLE"));
    assert.equal(sha256(readFileSync(path)), before);
  }
});

test("M0-C schema v2 upgrades to v3 without changing established identities or records", async () => {
  const root = fixture(), ids = seedV1(root);
  const db = new Database(join(root, "store.sqlite"));
  try {
    db.exec("CREATE TABLE metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT");
    db.prepare("INSERT INTO metadata VALUES (?,?)").run("format", "synthetic-records-v2");
    db.pragma("user_version = 2");
  } finally { db.close(); }
  await using(root, async app => {
    assert.equal(app.state.schemaVersion, 3);
    assert.equal(app.state.installationId, ids.installationId);
    assert.equal(app.state.ownerId, ids.ownerId);
    assert.equal(app.state.seleneId, ids.seleneId);
    assert.deepEqual((await (await app.session()).read(ids.recordId))?.data, { synthetic: "v1 preserved" });
  });
});

test("optimistic revisions reject stale writes and concurrent writers without losing a committed update", async () => {
  await using(fixture(), async app => {
    const session = await app.session(), id = randomUUID();
    await session.write(id, 0, { value: "first" });
    const attempts = await Promise.allSettled([session.write(id, 1, { value: "a" }), session.write(id, 1, { value: "b" })]);
    assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
    assert.equal(attempts.filter(attempt => attempt.status === "rejected" && errorCode("CONFLICT")(attempt.reason)).length, 1);
    assert.equal((await session.read(id))?.revision, 2);
    await assert.rejects(session.write(id, 0, { value: "stale" }), errorCode("CONFLICT"));
  });
});

test("transaction errors roll back while abrupt exits report uncertainty and recover actual commit state", async () => {
  const rolledBack = fixture(), rolledBackId = randomUUID();
  await using(rolledBack, async app => {
    const session = await app.session();
    await assert.rejects(session.write(rolledBackId, 0, { synthetic: "rollback" }), errorCode("FAILED"));
    assert.equal(await session.read(rolledBackId), null);
  }, "record-rollback");
  for (const fault of ["record-before-commit", "record-after-commit"] as const) {
    const root = fixture(), id = randomUUID();
    await using(root, async app => {
      const session = await app.session();
      await assert.rejects(session.write(id, 0, { synthetic: fault }), errorCode("UNCERTAIN"));
      await assert.rejects(session.write(randomUUID(), 0, {}), errorCode("UNAVAILABLE"));
    }, fault);
    await using(root, async app => {
      const saved = await (await app.session()).read(id);
      assert.equal(saved?.revision ?? null, fault === "record-after-commit" ? 1 : null);
    });
  }
});

test("managed references survive restart and file interruption preserves prior records or committed content", async () => {
  for (const fault of ["file-staged", "file-published", "record-before-commit", "record-after-commit"] as const) {
    const root = fixture(), id = randomUUID();
    await using(root, async app => { await (await app.session()).write(id, 0, { synthetic: "before file" }); });
    await using(root, async app => {
      await assert.rejects((await app.session()).attach(id, 1, "synthetic file version"), errorCode("UNCERTAIN"));
    }, fault);
    await using(root, async app => {
      const session = await app.session(), record = await session.read(id);
      assert.equal(app.state.recoveryRequired, false);
      assert.equal(record?.revision, fault === "record-after-commit" ? 2 : 1);
      assert.equal(app.state.quarantined, fault === "record-after-commit" ? 0 : 1);
      assert.deepEqual(await session.readFile(id), fault === "record-after-commit" ? { content: "synthetic file version" } : null);
      assert.equal(JSON.stringify(record).includes(root), false);
    });
  }
});

test("missing or corrupt committed managed content blocks reads, writes and backups rather than claiming success", async () => {
  for (const corrupt of [false, true]) {
    const root = fixture(), id = randomUUID();
    let fileId = "";
    await using(root, async app => {
      const session = await app.session();
      await session.write(id, 0, {});
      fileId = (await session.attach(id, 1, "synthetic committed content")).file?.id ?? "";
    });
    const path = join(root, "files", `${fileId}.bin`);
    if (corrupt) writeFileSync(path, "synthetic corruption"); else unlinkSync(path);
    await using(root, async app => {
      assert.equal(app.state.recoveryRequired, true);
      await assert.rejects(app.session(), errorCode("RECOVERY_REQUIRED"));
      await assert.rejects(app.backup(), errorCode("RECOVERY_REQUIRED"));
    });
  }
});

test("consistent backups restore to separate restricted review staging without replacing newer active data", async () => {
  const root = fixture(), id = randomUUID();
  await using(root, async app => {
    const session = await app.session();
    await session.write(id, 0, { synthetic: "snapshot version" });
    await session.attach(id, 1, "snapshot attachment");
    const snapshot = await app.backup();
    assert.equal(snapshot.records, 1); assert.equal(snapshot.files, 1);
    await session.write(id, 2, { synthetic: "newer active version" });
    const restored = await app.restore(snapshot.id);
    assert.equal(restored.digest, snapshot.digest);
    assert.equal(restored.installationId, snapshot.installationId);
    assert.equal(restored.activation, "restricted");
    assert.deepEqual((await session.read(id))?.data, { synthetic: "newer active version" });
    assert.ok(existsSync(join(root, "restores", `${restored.id}.review`, "store.sqlite")));
    const manifest: unknown = JSON.parse(readFileSync(join(root, "backups", `${snapshot.id}.complete`, "manifest.json"), "utf8"));
    assert.equal(isManifest(manifest), true);
    assert.equal((manifest as Manifest).scope, "synthetic-fixtures-only");
  });
});

test("backup corruption, missing content and incompatible manifests are rejected before restore publication", async () => {
  for (const damage of ["database", "missing-file", "file", "version", "path"] as const) {
    const root = fixture(), id = randomUUID();
    await using(root, async app => {
      const session = await app.session(); await session.write(id, 0, {});
      const record = await session.attach(id, 1, "backup synthetic file");
      const snapshot = await app.backup(), backup = join(root, "backups", `${snapshot.id}.complete`);
      const file = join(backup, "files", `${record.file?.id}.bin`);
      if (damage === "database") writeFileSync(join(backup, "store.sqlite"), "corrupt");
      if (damage === "missing-file") unlinkSync(file);
      if (damage === "file") writeFileSync(file, "corrupt");
      if (damage === "version" || damage === "path") {
        const manifest = JSON.parse(readFileSync(join(backup, "manifest.json"), "utf8")) as Manifest;
        const invalid = damage === "version" ? { ...manifest, formatVersion: "9.0.0" } : { ...manifest, database: { ...manifest.database, name: "../outside.sqlite" } };
        writeFileSync(join(backup, "manifest.json"), JSON.stringify(invalid));
      }
      await assert.rejects(app.restore(snapshot.id), errorCode(["FAILED", "RECOVERY_REQUIRED", "INCOMPATIBLE"]));
      assert.deepEqual(readdirSync(join(root, "restores")), []);
      assert.equal((await session.read(id))?.revision, 2);
    });
  }
});

test("interrupted backup and restore never publish a complete backup or active replacement", async () => {
  const backupRoot = fixture();
  await using(backupRoot, async app => {
    await (await app.session()).write(randomUUID(), 0, { synthetic: "capture" });
    await assert.rejects(app.backup(), errorCode("UNCERTAIN"));
  }, "backup-before-publish");
  assert.equal(readdirSync(join(backupRoot, "backups")).filter(name => name.endsWith(".complete")).length, 0);
  assert.equal(readdirSync(join(backupRoot, "backups")).filter(name => name.endsWith(".pending")).length, 1);
  const root = fixture(); let backupId = "";
  await using(root, async app => { await (await app.session()).write(randomUUID(), 0, {}); backupId = (await app.backup()).id; });
  await using(root, async app => { await assert.rejects(app.restore(backupId), errorCode("UNCERTAIN")); }, "restore-before-publish");
  assert.equal(readdirSync(join(root, "restores")).filter(name => name.endsWith(".review")).length, 0);
  assert.equal(readdirSync(join(root, "restores")).filter(name => name.endsWith(".pending")).length, 1);
  await using(root, async app => { assert.equal((await app.backup()).records, 1); });
});

test("bounded writes leave Core responsive and unauthenticated routes cannot reach the store", async t => {
  await using(fixture(), async app => {
    const session = await app.session(), core = createCoreHarness();
    try {
      const writes = Promise.all(Array.from({ length: 16 }, (_, i) => session.write(randomUUID(), 0, { synthetic: i })));
      const started = performance.now();
      const status = await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: "1.0.0", requestId: "control-probe", operation: "core.status", payload: {} } });
      const elapsed = performance.now() - started;
      assert.equal(status.statusCode, 200); assert.ok(elapsed < 1000, `control probe took ${elapsed}ms`);
      t.diagnostic(`control probe under 16 queued synthetic writes: ${elapsed.toFixed(3)}ms; deadline 1000ms`);
      await writes;
      await assert.rejects(session.write(randomUUID(), 0, {}), errorCode("UNAVAILABLE"));
      await assert.rejects(session.write(randomUUID(), 0, { tooLarge: "x".repeat(1025) }), errorCode("INVALID_REQUEST"));
      const protectedReply = await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: "1.0.0", requestId: "protected-probe", operation: "records.read", payload: { recordId: randomUUID() } } });
      assert.equal(protectedReply.statusCode, 401); assert.equal(core.listening, false);
    } finally { await core.close(); }
  });
});

test("exclusive fixture lease prevents a second persistence process; no automatic restart or replay", async () => {
  const root = fixture();
  await using(root, async app => {
    assert.equal(app.alive, true);
    await assert.rejects(createPersistenceHarness({ root }), errorCode("UNAVAILABLE"));
  });
  assert.equal(existsSync(join(root, ".persistence.lock")), false);
  await using(root, async app => { assert.equal(app.alive, true); });
});

test("supervisor confirms child exit when graceful shutdown hangs and rejects work during close", async t => {
  const root = fixture(), app = await createPersistenceHarness({ root, fault: "close-hang" });
  const session = await app.session();
  const started = performance.now();
  try {
    const closed = app.close();
    await assert.rejects(session.read(randomUUID()), errorCode("UNAVAILABLE"));
    await Promise.all([closed, app.close()]);
    const elapsed = performance.now() - started;
    assert.equal(app.alive, false);
    assert.equal(existsSync(join(root, ".persistence.lock")), false);
    assert.ok(elapsed < 2000, `shutdown took ${elapsed}ms`);
    t.diagnostic(`confirmed persistence process shutdown after graceful hang: ${elapsed.toFixed(3)}ms; deadline 2000ms`);
  } finally { await app.close(); }
});

test("fixture path redirections and hard-linked databases fail closed without modifying their targets", async () => {
  await assert.rejects(createPersistenceHarness({ root: resolve(".") }), errorCode("INVALID_REQUEST"));
  const root = fixture(), target = fixture();
  writeFileSync(join(target, "synthetic-sentinel"), "unchanged");
  symlinkSync(target, join(root, "files"), "junction");
  await assert.rejects(createPersistenceHarness({ root }), errorCode("INVALID_REQUEST"));
  assert.equal(readFileSync(join(target, "synthetic-sentinel"), "utf8"), "unchanged");
  const linked = fixture(), source = join(target, "synthetic-linked-database");
  writeFileSync(source, "preserve hard link target");
  linkSync(source, join(linked, "store.sqlite"));
  await assert.rejects(createPersistenceHarness({ root: linked }), errorCode("INVALID_REQUEST"));
  assert.equal(readFileSync(source, "utf8"), "preserve hard link target");
});

test("malformed IPC and incompatible versions never open storage; invalid worker replies fail closed", async () => {
  const root = fixture();
  const child = fork(fileURLToPath(new URL("../src/persistence/worker.js", import.meta.url)), [root, "none"], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  try {
    for (const input of ["not-an-envelope", {}, { contractVersion: "9.0.0", requestId: randomUUID(), operation: "initialize", payload: {} }, { contractVersion: STORAGE_VERSION, requestId: randomUUID(), operation: "sql", payload: { sql: "DROP TABLE records" } }, { contractVersion: STORAGE_VERSION, requestId: randomUUID(), operation: "initialize", payload: { root: "../private" } }]) {
      assert.equal(isRequest(input), false);
      const response = once(child, "message"); child.send(input);
      const [value] = await response;
      assert.ok(isReply(value)); assert.equal(value.ok, false);
      if (!value.ok) assert.equal(value.code, "INVALID_REQUEST");
      assert.equal(existsSync(join(root, "store.sqlite")), false);
    }
  } finally { const exit = once(child, "exit"); child.disconnect(); await exit; }
  await using(fixture(), async app => {
    const session = await app.session();
    await assert.rejects(session.read(randomUUID()), errorCode("UNAVAILABLE"));
  }, "invalid-reply");
});
