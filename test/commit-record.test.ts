import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { appendFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPersistenceHarness } from "../src/persistence/supervisor.js";
import { openFixtureStore } from "../src/persistence/store.js";
import { commitNames, publishedSnapshot, publishCommit, readCommit, type CommitOptions } from "../src/persistence/commit-record.js";
import { monotonicMs, STORAGE_VERSION, type Manifest, type Snapshot, type WireRequest } from "../src/persistence/protocol.js";
import { safeFailure } from "../src/persistence/diagnostics.js";

const evidence = resolve(process.env.AETHER_EVIDENCE_DIRECTORY ?? (process.env.AETHER_QUALIFY_M1 === "1" ? ".evidence/m1-b/m0-regression" : process.env.AETHER_QUALIFY_FINAL === "1" ? ".evidence/m0-final" : ".evidence/m0-e-commit-record"));
mkdirSync(evidence, { recursive: true }); mkdirSync(resolve(".fixtures"), { recursive: true });
const root = (): string => mkdtempSync(resolve(".fixtures/m0-c-commit-"));
const log = (value: unknown): void => appendFileSync(join(evidence, "commit-checks.jsonl"), JSON.stringify({ at: new Date().toISOString(), value }) + "\n");
const errorCode = (expected: string) => (error: unknown): boolean => safeFailure(error).code === expected;
const request = (operation: "backup" | "restore", payload: Record<string, unknown> = {}): WireRequest => ({ contractVersion: STORAGE_VERSION, requestId: randomUUID(), deadlineAt: monotonicMs() + 5000, operation, payload });
async function holder() {
  const child = spawn(join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-File", resolve("tools/q0-07-native-holder.ps1")], { windowsHide: true, env: { ...process.env, TEMP: resolve(".cache/tmp"), TMP: resolve(".cache/tmp") }, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout }), iterator = lines[Symbol.asyncIterator]();
  async function next() { const row = await iterator.next(); assert.equal(row.done, false); return JSON.parse(row.value!) as Record<string, unknown>; }
  assert.equal((await next()).ready, true);
  return { async command(value: Record<string, unknown>) { child.stdin.write(JSON.stringify(value) + "\n"); const result = await next(); assert.notEqual(result.failed, true); return result; }, async close() { const exit = once(child, "exit"), timer = setTimeout(() => child.kill(), 2000); child.stdin.end('{"action":"exit"}\n'); try { await exit; assert.equal(child.exitCode, 0); } finally { clearTimeout(timer); lines.close(); } } };
}
async function stage(kind: "backup" | "restore") {
  const path = root(), app = await createPersistenceHarness({ root: path, publisher: "rename" });
  let id: string, source: string;
  try { id = (await app.backup()).id; source = join(path, "backups", `${id}.complete`); if (kind === "restore") source = join(path, "restores", `${(await app.restore(id)).id}.review`); }
  finally { await app.close(); }
  const publicationId = kind === "backup" ? id : randomUUID(), folder = join(path, kind === "backup" ? "backups" : "restores"), names = commitNames(folder, publicationId);
  cpSync(source, names.object, { recursive: true, errorOnExist: true });
  // Remove ONLY this freshly generated legacy comparison name to avoid dual-format ambiguity.
  if (kind === "backup") rmSync(source, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(names.object, "manifest.json"), "utf8")) as Manifest;
  const options: CommitOptions = { requestId: randomUUID(), deadlineAt: monotonicMs() + 5000 };
  return { path, id: publicationId, folder, names, manifest, options };
}

for (const kind of ["backup", "restore"] as const) {
  test(`${kind}: native held child stays open through complete operation publication`, async () => {
    const path = root(), owner = await holder(); let held = false, objectPath = "";
    const seed = await createPersistenceHarness({ root: path }); let backupId;
    try { backupId = (await seed.backup()).id; } finally { await seed.close(); }
    const store = openFixtureStore(path, "none", undefined, async (object, prefix) => { assert.equal(prefix, kind); objectPath = object; await owner.command({ action: "hold-file", path: join(object, "store.sqlite") }); held = true; });
    const started = monotonicMs();
    try {
      const req = request(kind, kind === "restore" ? { backupId } : {});
      const result = await store.handle(req) as Snapshot;
      const folder = join(path, kind === "backup" ? "backups" : "restores");
      assert.ok(held); assert.ok(existsSync(objectPath));
      const record = readCommit(folder, result.id, kind);
      assert.equal(record.activation, "restricted");
      publishedSnapshot(folder, result.id, kind);
      assert.equal(existsSync(join(folder, `${result.id}.${kind === "backup" ? "complete" : "review"}`)), false);
      store.acknowledgePublication(req.requestId);
      log({ kind, scenario: "native held child", injected: false, elapsedMs: monotonicMs() - started, events: store.publicationEvents(), retainedObject: objectPath, publishedWhileHeld: true });
    } finally { store.close(); await owner.close(); }
  });
  for (const scenario of ["normal", "collision", "collision-race", "temporary-collision", "changed-object", "changed-record", "missing-object", "cancel", "deadline", "budget", "permanent-denial", "unsupported", "cleanup", "ambiguous", "late", "cancel-after-commit"] as const) test(`${kind}: commit record ${scenario}`, async () => {
    const f = await stage(kind), controller = new AbortController(); let calls = 0;
    const options: CommitOptions = { ...f.options, signal: controller.signal, link: (source, target) => { calls++; if (scenario === "permanent-denial" || scenario === "unsupported") throw Object.assign(new Error("fixture fault"), { code: scenario === "unsupported" ? "ENOTSUP" : "EPERM", syscall: "link" }); linkSync(source, target); if (scenario === "ambiguous") throw Object.assign(new Error("uncertain"), { code: "EIO" }); }, beforeLink: async () => {
      if (scenario === "collision-race") writeFileSync(f.names.final, "sentinel", { flag: "wx" });
      if (scenario === "changed-object") writeFileSync(join(f.names.object, "manifest.json"), "changed");
      if (scenario === "changed-record") writeFileSync(f.names.temporary, "changed");
      if (scenario === "missing-object") unlinkSync(join(f.names.object, "store.sqlite"));
      if (scenario === "cancel") controller.abort();
      if (scenario === "deadline" || scenario === "budget") await new Promise<void>(resolve => setTimeout(resolve, scenario === "budget" ? 505 : 30));
    }, afterLink: () => { if (scenario === "cancel-after-commit") controller.abort(); if (scenario === "late") { const until = monotonicMs() + 505; while (monotonicMs() < until) { /* bounded delayed-return fixture */ } } } };
    if (scenario === "collision") writeFileSync(f.names.final, "sentinel", { flag: "wx" });
    if (scenario === "temporary-collision") writeFileSync(f.names.temporary, "sentinel", { flag: "wx" });
    if (scenario === "deadline") options.deadlineAt = monotonicMs() + 20;
    if (scenario === "cleanup") options.cleanup = () => { throw Object.assign(new Error("cleanup busy"), { code: "EPERM" }); };
    const expected = ({ collision: "CONFLICT", "collision-race": "CONFLICT", "temporary-collision": "EEXIST", "changed-object": "RECOVERY_REQUIRED", "changed-record": "RECOVERY_REQUIRED", "missing-object": "RECOVERY_REQUIRED", cancel: "CANCELLED", deadline: "DEADLINE_EXCEEDED", budget: "DEADLINE_EXCEEDED", "permanent-denial": "EPERM", unsupported: "ENOTSUP", ambiguous: "UNCERTAIN", late: "UNCERTAIN" } as Partial<Record<typeof scenario, string>>)[scenario];
    const started = monotonicMs(), operation = publishCommit(f.names.object, f.id, f.manifest, kind, options);
    if (expected) await assert.rejects(operation, errorCode(expected)); else { await operation; publishedSnapshot(f.folder, f.id, kind); }
    assert.ok(existsSync(f.names.object));
    if (scenario === "permanent-denial" || scenario === "unsupported") assert.equal(calls, 1);
    if (scenario === "cancel" || scenario === "deadline" || scenario === "budget" || scenario.startsWith("changed") || scenario === "missing-object" || scenario === "temporary-collision") assert.equal(calls, 0);
    if (scenario.startsWith("collision")) assert.equal(readFileSync(f.names.final, "utf8"), "sentinel");
    if (scenario === "cleanup") { assert.equal(lstatSync(f.names.final).nlink, 2); assert.equal(readCommit(f.folder, f.id, kind).activation, "restricted"); }
    if (scenario === "ambiguous" || scenario === "late") assert.ok(existsSync(f.names.final));
    log({ kind, scenario, injected: expected !== undefined || scenario === "cleanup", expected: expected ?? "published", calls, elapsedMs: monotonicMs() - started });
  });
  for (const invalid of ["truncated", "version", "path", "kind", "digest", "installation", "extra", "missing-object", "altered-object", "extra-link"] as const) test(`${kind}: reject ${invalid} committed input`, async () => {
    const f = await stage(kind); await publishCommit(f.names.object, f.id, f.manifest, kind, f.options);
    const record = JSON.parse(readFileSync(f.names.final, "utf8")) as Record<string, unknown>;
    if (invalid === "truncated") writeFileSync(f.names.final, "{");
    else if (invalid === "missing-object") rmSync(f.names.object, { recursive: true });
    else if (invalid === "altered-object") writeFileSync(join(f.names.object, "store.sqlite"), "altered");
    else if (invalid === "extra-link") linkSync(f.names.final, join(f.folder, "unexpected.link"));
    else { record[invalid === "version" ? "formatVersion" : invalid === "path" ? "object" : invalid === "digest" ? "manifestHash" : invalid === "installation" ? "installationId" : invalid] = invalid === "kind" ? (kind === "backup" ? "restore" : "backup") : invalid === "digest" ? "0".repeat(64) : invalid === "installation" ? randomUUID() : "invalid"; writeFileSync(f.names.final, JSON.stringify(record)); }
    assert.throws(() => publishedSnapshot(f.folder, f.id, kind));
  });
  for (const fault of ["backup-before-publish", "restore-before-publish", "commit-before-link-exit", "publication-after-rename", "publication-before-ack"] as const) {
    if ((kind === "backup" && fault === "restore-before-publish") || (kind === "restore" && fault === "backup-before-publish")) continue;
    test(`${kind}: supervised interruption ${fault} preserves objects and reconciliation`, async () => {
      const path = root(); let app = await createPersistenceHarness({ root: path }), id;
      try { id = (await app.backup()).id; } finally { await app.close(); }
      app = await createPersistenceHarness({ root: path, fault });
      try { await assert.rejects(kind === "backup" ? app.backup() : app.restore(id), errorCode("UNCERTAIN")); } finally { await app.close(); }
      const folder = join(path, kind === "backup" ? "backups" : "restores"), before = readdirSync(folder);
      const committed = fault === "publication-after-rename" || fault === "publication-before-ack";
      assert.equal(before.filter(name => name.endsWith(".commit.json")).length, (kind === "backup" ? 1 : 0) + (committed ? 1 : 0));
      for (const name of before.filter(name => name.endsWith(".commit.json"))) publishedSnapshot(folder, name.replace(".commit.json", ""), kind);
      const fresh = await createPersistenceHarness({ root: path });
      const fenced = committed || fault === "commit-before-link-exit";
      try { assert.deepEqual(readdirSync(folder), before); assert.equal(fresh.state.recoveryRequired, fenced); if (fenced) await assert.rejects(fresh.backup(), errorCode("RECOVERY_REQUIRED")); } finally { await fresh.close(); }
      log({ kind, fault, committed, retained: before });
    });
  }
  test(`${kind}: validated cancellation delivered outside serialized queue`, async () => {
    const path = root(); let id = ""; const seed = await createPersistenceHarness({ root: path, publisher: "rename" }); try { id = (await seed.backup()).id; } finally { await seed.close(); }
    const controller = new AbortController(), app = await createPersistenceHarness({ root: path, fault: "commit-before-link-wait" });
    const operation = kind === "backup" ? app.backup({ signal: controller.signal }) : app.restore(id, { signal: controller.signal });
    const folder = join(path, kind === "backup" ? "backups" : "restores");
    // Wait until the child's completed temporary record proves it entered the
    // publication window, then cancel through the existing key-validated IPC.
    const stop = monotonicMs() + 1000;
    while (!readdirSync(folder).some(name => name.endsWith(".commit.tmp")) && monotonicMs() < stop) await new Promise<void>(resolve => setTimeout(resolve, 2));
    controller.abort();
    try { await assert.rejects(operation, errorCode("CANCELLED")); assert.equal(app.alive, true); assert.equal(readdirSync(folder).some(name => name.endsWith(".commit.json")), false); assert.ok(readdirSync(folder).some(name => name.endsWith(".object"))); } finally { await app.close(); }
  });
  test(`${kind}: original five-second queue deadline remains authoritative`, async () => {
    const path = root(); const seed = await createPersistenceHarness({ root: path }); let id; try { id = (await seed.backup()).id; } finally { await seed.close(); }
    const app = await createPersistenceHarness({ root: path, fault: "publication-queue-deadline" }), started = monotonicMs();
    try { const results = await Promise.allSettled([kind === "backup" ? app.backup() : app.restore(id), app.session()]); assert.ok(results.every(row => row.status === "rejected" && errorCode("UNCERTAIN")(row.reason))); assert.ok(monotonicMs() - started < 6000); } finally { await app.close(); }
    log({ kind, scenario: "queue-deadline", elapsedMs: monotonicMs() - started });
  });
}
test("legacy complete/review reads and incomplete objects never auto-promote", async () => {
  const path = root(), app = await createPersistenceHarness({ root: path, publisher: "rename" }); let id, restored;
  try { id = (await app.backup()).id; restored = (await app.restore(id)).id; } finally { await app.close(); }
  assert.ok(publishedSnapshot(join(path, "backups"), id, "backup"));
  assert.ok(publishedSnapshot(join(path, "restores"), restored, "restore"));
  const next = await createPersistenceHarness({ root: path });
  try { assert.equal((await next.restore(id)).activation, "restricted"); } finally { await next.close(); }
  const abandoned = randomUUID(), folder = join(path, "backups");
  cpSync(join(folder, `${id}.complete`), join(folder, `${abandoned}.pending`), { recursive: true });
  const before = readdirSync(folder), fresh = await createPersistenceHarness({ root: path });
  try { assert.deepEqual(readdirSync(folder), before); await assert.rejects(fresh.restore(abandoned)); } finally { await fresh.close(); }
});
test("commit snapshots preserve changing records and restricted restores across restarts", async () => {
  const path = root(); let app = await createPersistenceHarness({ root: path }); let first, second, lastData;
  try {
    const s = await app.session();
    await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true });
    for (const operation of ["read", "write", "attach"] as const) await app.admin({ kind: "rule.put", token: s.context.sessionId, operation, resourceId: "*", effect: "allow", expiresAt: s.expiresAt });
    const id = randomUUID(); await s.write(id, 0, { synthetic: "first" }); const attached = await s.attach(id, 1, "synthetic file");
    first = await app.backup(); await s.write(id, attached.revision, { synthetic: "second" }); second = await app.backup(); lastData = (await s.read(id))?.data;
    assert.notEqual(first.digest, second.digest);
    const restored = await app.restore(first.id); assert.equal(restored.digest, first.digest); assert.equal(restored.activation, "restricted");
    assert.deepEqual((await s.read(id))?.data, lastData);
  } finally { await app.close(); }
  app = await createPersistenceHarness({ root: path });
  try { assert.equal((await app.restore(second.id)).digest, second.digest); } finally { await app.close(); }
  log({ scenario: "changing fixtures and restart", first, second, lastData });
});

for (const corruption of ["missing-file", "corrupt-database", "incompatible-manifest"] as const) test(`Q0-07 accepted default rejects ${corruption} without changing active data`, async () => {
  const path = root(), app = await createPersistenceHarness({ root: path });
  try {
    const s = await app.session(), id = randomUUID();
    await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true });
    for (const operation of ["read", "write", "attach"] as const) await app.admin({ kind: "rule.put", token: s.context.sessionId, operation, resourceId: "*", effect: "allow", expiresAt: s.expiresAt });
    await s.write(id, 0, { synthetic: "snapshot" }); await s.attach(id, 1, "qualified synthetic attachment");
    const snapshot = await app.backup(), paths = commitNames(join(path, "backups"), snapshot.id);
    assert.ok(existsSync(paths.final)); assert.equal(existsSync(join(path, "backups", `${snapshot.id}.complete`)), false);
    const { source, manifest } = publishedSnapshot(join(path, "backups"), snapshot.id, "backup");
    await s.write(id, 2, { synthetic: "newer active" });
    if (corruption === "missing-file") unlinkSync(join(source, "files", `${manifest.files[0]!.id}.bin`));
    else if (corruption === "corrupt-database") writeFileSync(join(source, "store.sqlite"), "corrupt synthetic fixture");
    else writeFileSync(join(source, "manifest.json"), JSON.stringify({ ...manifest, formatVersion: "999.0.0" }));
    const before = readdirSync(join(path, "restores"));
    await assert.rejects(app.restore(snapshot.id), error => ["RECOVERY_REQUIRED", "INCOMPATIBLE"].includes(safeFailure(error).code));
    assert.deepEqual(readdirSync(join(path, "restores")), before);
    assert.deepEqual((await s.read(id))?.data, { synthetic: "newer active" });
    log({ scenario: "accepted default invalid snapshot", corruption, rejected: true, activeUnchanged: true });
  } finally { await app.close(); }
});
