import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createPersistenceHarness, type FixtureSession, type PersistenceHarness } from "../src/persistence/supervisor.js";
import { isReply, monotonicMs, STORAGE_VERSION, StorageError } from "../src/persistence/protocol.js";
import { CONTRACT_VERSION } from "../src/contracts/types.js";
import type { AuditEvent, RecordOperation } from "../src/control/contracts.js";
import { createCoreHarness } from "../src/transport/injection.js";
import { sha256 } from "../src/persistence/paths.js";

const denied = (error: unknown): boolean => error instanceof StorageError && error.code === "UNAUTHORIZED";
function root(): string { mkdirSync(resolve(".fixtures"), { recursive: true }); return mkdtempSync(resolve(".fixtures/m0-c-m0-d-authority-")); }
async function using(run: (app: PersistenceHarness, path: string) => Promise<void>): Promise<void> {
  const path = root(), app = await createPersistenceHarness({ root: path });
  try { await run(app, path); } finally { await app.close(); }
}
async function allow(app: PersistenceHarness, session: FixtureSession, operation: RecordOperation, resourceId: string, effect: "allow" | "deny" = "allow", expiresAt = session.expiresAt): Promise<string> {
  const result = await app.admin({ kind: "rule.put", token: session.context.sessionId, operation, resourceId, effect, expiresAt });
  assert.equal(result.kind, "rule"); if (result.kind !== "rule") throw new Error("unreachable"); return result.ruleId;
}
async function active(app: PersistenceHarness, s: FixtureSession): Promise<void> { await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true }); }
async function audit(app: PersistenceHarness): Promise<AuditEvent[]> {
  const events: AuditEvent[] = []; let after = 0;
  for (;;) {
    const page = await app.admin({ kind: "audit.list", after }); assert.equal(page.kind, "audit");
    if (page.kind !== "audit") throw new Error("unreachable");
    events.push(...page.events); if (page.events.length === 0) return events; after = page.next;
  }
}

test("record effects require current explicit Allow, exact task/resource scope and valid identities", async () => {
  await using(async app => {
    const s = await app.session(), id = randomUUID(), other = randomUUID();
    await assert.rejects(s.write(id, 0, { secret: "synthetic-canary" }), denied);
    await active(app, s);
    await assert.rejects(s.write(id, 0, {}), denied);
    await allow(app, s, "write", id); await allow(app, s, "read", id);
    assert.equal((await s.write(id, 0, { value: "authorized synthetic" })).revision, 1);
    assert.deepEqual((await s.read(id))?.data, { value: "authorized synthetic" });
    await assert.rejects(s.write(other, 0, {}), denied);
    await assert.rejects(s.read(other), denied);
    const stranger = await app.session("synthetic", "synthetic"); await active(app, stranger);
    await allow(app, stranger, "read", "*"); await allow(app, stranger, "write", "*");
    assert.equal(await stranger.read(id), null);
    const forged = await s.port.read({ contractVersion: CONTRACT_VERSION, requestId: randomUUID(), context: { ...s.context, taskId: stranger.context.taskId }, payload: { recordId: id } });
    assert.deepEqual(forged, { ok: false, code: "UNAUTHORIZED" });
    const history = await audit(app);
    assert.ok(history.some(event => event.reason === "TASK_INACTIVE"));
    assert.ok(history.some(event => event.reason === "DEFAULT_DENY"));
    assert.ok(history.some(event => event.reason === "INVALID_CONTEXT" && event.ownerId === null));
  });
});

test("explicit Deny overrides narrow or wildcard Allow in either installation order", async () => {
  await using(async app => {
    const s = await app.session(), id = randomUUID(); await active(app, s);
    await allow(app, s, "write", "*", "deny"); await allow(app, s, "write", id);
    await assert.rejects(s.write(id, 0, {}), denied);
    const another = await app.session(); await active(app, another);
    await allow(app, another, "write", "*"); await allow(app, another, "write", id, "deny");
    await assert.rejects(another.write(id, 0, {}), denied);
    assert.equal((await audit(app)).filter(event => event.reason === "EXPLICIT_DENY").length, 2);
  });
});

test("expiry, revocation, Pause and Stop take effect without a positive authorization cache", async () => {
  await using(async app => {
    const s = await app.session(), id = randomUUID(); await active(app, s);
    const grant = await allow(app, s, "write", id);
    await s.write(id, 0, {});
    await app.admin({ kind: "rule.revoke", ruleId: grant });
    await assert.rejects(s.write(id, 1, {}), denied);
    await allow(app, s, "write", id, "allow", Date.now() - 1);
    await assert.rejects(s.write(id, 1, {}), denied);
    await allow(app, s, "write", id);
    await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "paused", resume: false });
    await assert.rejects(s.write(id, 1, {}), denied);
    await active(app, s);
    await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "stopped", resume: false });
    await assert.rejects(s.write(id, 1, {}), denied);
    await assert.rejects(app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: false }), denied);
    await assert.rejects(app.admin({ kind: "task.state", taskId: s.context.taskId, state: "paused", resume: false }), denied);
    await active(app, s);
    await app.admin({ kind: "session.revoke", token: s.context.sessionId });
    await assert.rejects(s.write(id, 1, {}), denied);
    assert.ok((await audit(app)).some(event => event.reason === "REVOKED"));
    const expired = await app.session("initial", "selene", 1); await active(app, expired);
    await allow(app, expired, "read", id);
    await new Promise(resolve => setTimeout(resolve, 20));
    await assert.rejects(expired.read(id), denied);
    assert.ok((await audit(app)).some(event => event.reason === "EXPIRED"));
  });
});

test("audits persist allow/deny/failure outcomes with actor/task/version but no tokens or payloads", async () => {
  const path = root(), id = randomUUID(), secret = "synthetic-credential-and-private-content-canary";
  let token = "", oldTask = "";
  let app = await createPersistenceHarness({ root: path });
  try {
    const s = await app.session(); token = s.context.sessionId; oldTask = s.context.taskId;
    await active(app, s); await allow(app, s, "write", id); await allow(app, s, "read", id);
    await s.write(id, 0, { private: secret });
    await assert.rejects(s.write(id, 0, { credentials: secret }), error => error instanceof StorageError && error.code === "CONFLICT");
    await app.admin({ kind: "session.revoke", token }); await assert.rejects(s.read(id), denied);
    const history = await audit(app), text = JSON.stringify(history);
    assert.equal(text.includes(token), false); assert.equal(text.includes(secret), false);
    assert.equal(text.includes(sha256(token)), false);
    assert.ok(history.every(event => Number.isSafeInteger(event.at) && event.at > 0));
    assert.ok(history.some(event => event.operation === "control" && event.reason === "ADMIN" && event.ownerId === app.state.ownerId && event.assistantId === null));
    assert.ok(history.some(event => event.taskId === oldTask && event.ownerId === s.context.ownerId && event.outcome === "completed" && event.policyVersion > 0));
    assert.ok(history.some(event => event.outcome === "failed"));
  } finally { await app.close(); }
  app = await createPersistenceHarness({ root: path });
  try {
    assert.ok((await audit(app)).some(event => event.taskId === oldTask && event.outcome === "completed"));
    const fresh = await app.session(); await assert.rejects(fresh.read(id), denied);
  } finally { await app.close(); }
});

test("unverifiable policy/audit state and unavailable audit capacity fail closed", async () => {
  const path = root(); let app = await createPersistenceHarness({ root: path });
  try {
    const s = await app.session(), id = randomUUID(); await active(app, s); await allow(app, s, "write", id);
    const db = new Database(join(path, "store.sqlite"));
    try {
      const n = (db.prepare("SELECT count(*) AS n FROM audit").get() as { n: number }).n;
      const insert = db.prepare("INSERT INTO audit(request_id,operation,outcome,reason,policy_version,at) VALUES (?,'invalid','denied','MALFORMED',0,?)");
      db.transaction(() => { for (let i = n; i < 512; i++) insert.run(randomUUID(), Date.now()); })();
    } finally { db.close(); }
    await assert.rejects(s.write(id, 0, {}), error => error instanceof StorageError && error.code === "UNAVAILABLE");
  } finally { await app.close(); }
  const db = new Database(join(path, "store.sqlite"));
  try {
    assert.equal((db.prepare("SELECT count(*) AS n FROM records").get() as { n: number }).n, 0);
    db.prepare("UPDATE metadata SET value='unverifiable' WHERE key='policy_revision'").run();
  } finally { db.close(); }
  await assert.rejects(createPersistenceHarness({ root: path }), error => error instanceof StorageError && error.code === "INCOMPATIBLE");
});

test("unauthenticated Core and unsupported capabilities cannot acquire policy administration", async () => {
  const core = createCoreHarness();
  try {
    const result = await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: CONTRACT_VERSION, requestId: "fixture", operation: "capability.invoke", payload: { capabilityId: "authority.admin", input: { allow: true } } } });
    assert.equal(result.statusCode, 401);
  } finally { await core.close(); }
});

test("corrupted persisted sessions or rules cannot be activated through permissive recovery", async () => {
  for (const damage of ["session", "rule"] as const) {
    const path = root(), app = await createPersistenceHarness({ root: path });
    try { const s = await app.session(); await active(app, s); await allow(app, s, "write", randomUUID()); }
    finally { await app.close(); }
    const db = new Database(join(path, "store.sqlite"));
    try {
      if (damage === "session") db.prepare("UPDATE sessions SET expires_at=created_at+60001").run();
      else db.prepare("UPDATE rules SET resource_id='../../unverifiable'").run();
    } finally { db.close(); }
    await assert.rejects(createPersistenceHarness({ root: path }), denied);
  }
});

test("clock freshness uncertainty blocks effects without changing system time or extending grants", async () => {
  await using(async (app, path) => {
    const s = await app.session(), id = randomUUID(); await active(app, s); await allow(app, s, "write", id);
    await s.write(id, 0, { version: "prior" });
    const db = new Database(join(path, "store.sqlite"));
    try { db.prepare("UPDATE metadata SET value=? WHERE key='last_auth_time'").run(String(Date.now() + 60_000)); } finally { db.close(); }
    await assert.rejects(s.write(id, 1, { version: "must not commit" }), denied);
    assert.ok((await audit(app)).some(event => event.reason === "UNVERIFIABLE"));
  });
});

test("interrupted admitted mutation becomes auditable uncertainty and is never blindly replayed", async () => {
  const path = root(), id = randomUUID();
  let app = await createPersistenceHarness({ root: path, fault: "record-before-commit" });
  let oldTask = "";
  try {
    const s = await app.session(); oldTask = s.context.taskId; await active(app, s); await allow(app, s, "write", id);
    await assert.rejects(s.write(id, 0, { synthetic: "uncommitted" }), error => error instanceof StorageError && error.code === "UNCERTAIN");
  } finally { await app.close(); }
  app = await createPersistenceHarness({ root: path });
  try {
    const history = await audit(app), admitted = history.find(event => event.taskId === oldTask && event.operation === "write" && event.outcome === "accepted");
    assert.ok(admitted);
    assert.ok(history.some(event => event.requestId === admitted.requestId && event.outcome === "uncertain" && event.reason === "RECOVERY"));
    assert.equal(history.some(event => event.requestId === admitted.requestId && event.outcome === "completed"), false);
    const prior = await app.admin({ kind: "task.get", taskId: oldTask }); assert.ok(prior.kind === "task" && prior.task.state === "recoverable");
    const fresh = await app.session(); await active(app, fresh); await allow(app, fresh, "read", id);
    assert.equal(await fresh.read(id), null);
  } finally { await app.close(); }
});

test("storage IPC rejects replay, missing authentication, malformed and incompatible requests", async () => {
  const path = root();
  const child = fork(fileURLToPath(new URL("../src/persistence/worker.js", import.meta.url)), [path, "none"], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  async function rpc(operation: string, payload: object, requestId = randomUUID(), version = STORAGE_VERSION) {
    const response = once(child, "message"); child.send({ contractVersion: version, requestId, operation, payload, deadlineAt: monotonicMs() + 5000 });
    const [reply] = await response; assert.ok(isReply(reply)); return reply;
  }
  try {
    await rpc("initialize", {});
    const scope = await rpc("scope", { owner: "initial", assistant: "selene", ttlMs: 60000 });
    assert.ok(scope.ok && scope.value && typeof scope.value === "object" && "token" in scope.value && "taskId" in scope.value && "expiresAt" in scope.value);
    if (!scope.ok || !scope.value || !("token" in scope.value) || !("taskId" in scope.value) || !("expiresAt" in scope.value)) throw new Error("unreachable");
    const token = scope.value.token, taskId = scope.value.taskId, id = randomUUID();
    await rpc("control", { kind: "task.state", taskId, state: "active", resume: true });
    await rpc("control", { kind: "rule.put", token, operation: "write", resourceId: id, effect: "allow", expiresAt: scope.value.expiresAt });
    const requestId = randomUUID(), payload = { token, record: { id, revision: 0, data: { synthetic: "once" } } };
    assert.equal((await rpc("write", payload, requestId)).ok, true);
    const repeated = await rpc("write", payload, requestId); assert.equal(repeated.ok, false);
    if (!repeated.ok) assert.equal(repeated.code, "UNAUTHORIZED");
    for (const p of [{ recordId: id }, { token: randomUUID(), recordId: id }, { token, recordId: id, ownerId: randomUUID() }]) assert.equal((await rpc("read", p)).ok, false);
    const incompatible = await rpc("read", { token, recordId: id }, randomUUID(), "1.0.0" as typeof STORAGE_VERSION);
    assert.equal(incompatible.ok, false);
  } finally { const exit = once(child, "exit"); child.disconnect(); await exit; }
  const db = new Database(join(path, "store.sqlite"), { readonly: true });
  try { assert.equal((db.prepare("SELECT revision FROM records").get() as { revision: number }).revision, 1); } finally { db.close(); }
});
