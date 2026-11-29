import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fork, execFile } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { createPersistenceHarness as createComparisonHarness, type FixtureSession, type PersistenceHarness } from "../src/persistence/supervisor.js";
import { StorageError } from "../src/persistence/protocol.js";
import { sha256 } from "../src/persistence/paths.js";
import { BACKUP_STAGES, PUBLICATION_STAGES } from "../src/persistence/diagnostics.js";
import { createFixtureWorkerManager } from "../src/workers/supervisor.js";
import { createCoreHarness } from "../src/transport/injection.js";

const createPersistenceHarness = (options: Parameters<typeof createComparisonHarness>[0]) => createComparisonHarness({ ...options, publisher: "rename" });
const evidence = resolve(process.env.AETHER_EVIDENCE_DIRECTORY ?? (process.env.AETHER_QUALIFY_M1 === "1" ? ".evidence/m1-b/m0-regression" : process.env.AETHER_QUALIFY_FINAL === "1" ? ".evidence/m0-final" : process.env.AETHER_QUALIFY_COMMIT === "1" ? ".evidence/m0-e-commit-record" : process.env.AETHER_QUALIFY_PUBLICATION === "1" ? ".evidence/m0-e-publisher-recovery" : ".evidence/m0-e"));
const diagnosticPath = join(evidence, "worker-diagnostics.jsonl");
function root(): string { mkdirSync(resolve(".fixtures"), { recursive: true }); return mkdtempSync(resolve(".fixtures/m0-c-m0-e-")); }
async function session(app: PersistenceHarness): Promise<FixtureSession> {
  const s = await app.session(); await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true });
  for (const operation of ["read", "write", "attach", "readFile"] as const) await app.admin({ kind: "rule.put", token: s.context.sessionId, operation, resourceId: "*", effect: "allow", expiresAt: s.expiresAt });
  return s;
}
function tree(rootPath: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(rootPath, { withFileTypes: true })) {
    const path = join(rootPath, entry.name);
    if (entry.isDirectory()) for (const [name, hash] of Object.entries(tree(path))) result[`${entry.name}/${name}`] = hash;
    else { assert.ok(entry.isFile()); result[entry.name] = sha256(readFileSync(path)); }
  }
  return result;
}
const failed = (error: unknown): boolean => error instanceof StorageError && error.code === "FAILED";
const publicationConflict = (error: unknown): boolean => error instanceof StorageError && error.code === "CONFLICT";
function diagnosticsSince(offset: number): { requestId: string; operation: string; code: string; failures: { phase: string; code: string }[] }[] {
  return readFileSync(diagnosticPath, "utf8").slice(offset).trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { requestId: string; operation: string; code: string; failures: { phase: string; code: string }[] });
}

test("Q0-07 backup manifest/verification/publication failures retain prior sets and produce correlated redacted diagnostics", async () => {
  const results = [];
  for (const [fault, phase, injection] of [
    ["backup-flush-error", "backup.manifest.flush", true], ["backup-close-error", "backup.manifest.close", true],
    ["backup-verify-error", "backup.verify.open", true], ["backup-publish-blocked", "backup.publish", false],
  ] as const) {
    const path = root(), id = randomUUID(), canary = "synthetic-private-backup-payload-canary";
    let app = await createPersistenceHarness({ root: path }), priorId = "", token = "";
    try { const s = await session(app); token = s.context.sessionId; await s.write(id, 0, { canary }); await s.attach(id, 1, canary); priorId = (await app.backup()).id; }
    finally { await app.close(); }
    const prior = join(path, "backups", `${priorId}.complete`), priorHashes = tree(prior);
    const offset = readFileSync(diagnosticPath, "utf8").length;
    app = await createPersistenceHarness({ root: path, fault });
    try {
      await assert.rejects(app.backup(), fault === "backup-publish-blocked" ? publicationConflict : failed);
      assert.deepEqual(tree(prior), priorHashes);
      const pending = readdirSync(join(path, "backups")).filter(name => name.endsWith(".pending")); assert.equal(pending.length, 1);
      const validCompleteDirs = readdirSync(join(path, "backups"), { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.endsWith(".complete"));
      assert.deepEqual(validCompleteDirs.map(entry => entry.name), [`${priorId}.complete`]);
      if (fault === "backup-publish-blocked") {
        const collision = readdirSync(join(path, "backups"), { withFileTypes: true }).find(entry => entry.isFile() && entry.name.endsWith(".complete")); assert.ok(collision);
        assert.equal(readFileSync(join(path, "backups", collision.name), "utf8"), "synthetic collision sentinel");
      }
      const restored = await app.restore(priorId); assert.equal(restored.activation, "restricted");
      assert.equal((await (await session(app)).read(id))?.revision, 2);
    } finally { await app.close(); }
    const rows = diagnosticsSince(offset), row = rows.find(item => item.operation === "backup" && item.failures.some(item => item.phase === phase)); assert.ok(row);
    assert.match(row.requestId, /^[0-9a-f-]{36}$/); assert.ok(fault === "backup-publish-blocked" ? row.code === "CONFLICT" : row.code.startsWith("E"));
    const text = JSON.stringify(rows);
    for (const secret of [canary, token, sha256(token), "synthetic private-content-canary", "synthetic fixture diagnostic canary"]) assert.equal(text.includes(secret), false);
    assert.ok(rows.every(item => item.failures.every(item => ([...BACKUP_STAGES, ...PUBLICATION_STAGES] as readonly string[]).includes(item.phase))));
    results.push({ fault, phase, injected: injection, failureKind: injection ? "injected IO" : "guarded existing target", observedCode: row.code, requestId: row.requestId, priorSetUnchanged: true, noNewCompleteDirectory: true });
  }
  writeFileSync(join(evidence, "backup-failure-checks.json"), JSON.stringify(results, null, 2));
});

test("Q0-07 restricted restore publication failure preserves active data and earlier review stages", async () => {
  const path = root(), id = randomUUID(); let app = await createPersistenceHarness({ root: path }), backupId = "", reviewId = "";
  try {
    const s = await session(app); await s.write(id, 0, { version: "snapshot" }); await s.attach(id, 1, "snapshot file");
    backupId = (await app.backup()).id; reviewId = (await app.restore(backupId)).id;
    await s.write(id, 2, { version: "new active" });
  } finally { await app.close(); }
  const review = join(path, "restores", `${reviewId}.review`), previous = tree(review), offset = readFileSync(diagnosticPath, "utf8").length;
  app = await createPersistenceHarness({ root: path, fault: "restore-publish-blocked" });
  try {
    await assert.rejects(app.restore(backupId), publicationConflict);
    assert.deepEqual(tree(review), previous);
    assert.deepEqual((await (await session(app)).read(id))?.data, { version: "new active" });
    const entries = readdirSync(join(path, "restores"), { withFileTypes: true });
    assert.equal(entries.filter(entry => entry.isDirectory() && entry.name.endsWith(".pending")).length, 1);
    assert.equal(entries.filter(entry => entry.isDirectory() && entry.name.endsWith(".review")).length, 1);
    const collision = entries.find(entry => entry.isFile() && entry.name.endsWith(".review")); assert.ok(collision);
    assert.equal(readFileSync(join(path, "restores", collision.name), "utf8"), "synthetic collision sentinel");
  } finally { await app.close(); }
  assert.ok(diagnosticsSince(offset).some(row => row.failures.some(item => item.phase === "restore.publish")));
});

test("Q0-07 queued changing records/files produce coherent snapshots and restricted restores without replacing newer data", async () => {
  const path = root(), app = await createPersistenceHarness({ root: path }), id = randomUUID(), captures = [];
  try {
    const s = await session(app); await s.write(id, 0, { version: 0 }); let current = await s.attach(id, 1, "file-0");
    for (let i = 0; i < 3; i++) {
      const expected = current, snapshotPromise = app.backup();
      const changed = s.write(id, current.revision, { version: i + 1 });
      const snapshot = await snapshotPromise; current = await changed; current = await s.attach(id, current.revision, `file-${i + 1}`);
      const restored = await app.restore(snapshot.id); assert.equal(restored.digest, snapshot.digest); assert.equal(restored.activation, "restricted");
      const review = join(path, "restores", `${restored.id}.review`), db = new Database(join(review, "store.sqlite"), { readonly: true });
      try {
        const row = db.prepare("SELECT revision,data,file_id FROM records WHERE id=?").get(id) as { revision: number; data: string; file_id: string };
        assert.equal(row.revision, expected.revision); assert.deepEqual(JSON.parse(row.data), expected.data); assert.equal(row.file_id, expected.file?.id);
        assert.equal(sha256(readFileSync(join(review, "files", `${row.file_id}.bin`))), expected.file?.sha256);
      } finally { db.close(); }
      assert.deepEqual((await s.read(id))?.data, { version: i + 1 });
      captures.push({ round: i, snapshotDigest: snapshot.digest, restoredDigest: restored.digest, capturedRevision: expected.revision, activeRevision: current.revision, activation: restored.activation });
    }
  } finally { await app.close(); }
  writeFileSync(join(evidence, "changing-backup-checks.json"), JSON.stringify(captures, null, 2));
});

test("Q0-04/05 native SQLite full and corrupt-input failures never return false success or reset data", async () => {
  const path = root(), offset = existsSync(diagnosticPath) ? readFileSync(diagnosticPath, "utf8").length : 0;
  let app = await createPersistenceHarness({ root: path, fault: "database-full" }), rejectedId = "";
  const committed: string[] = [];
  try {
    const s = await session(app);
    for (let i = 0; i < 16; i++) {
      const id = randomUUID();
      try { await s.write(id, 0, { synthetic: "x".repeat(900) }); committed.push(id); }
      catch (error) { assert.ok(failed(error)); rejectedId = id; break; }
    }
    assert.ok(rejectedId, "native page quota must reject a write within the fixture record bound");
  } finally { await app.close(); }
  assert.ok(diagnosticsSince(offset).some(row => row.code === "SQLITE_FULL"));
  app = await createPersistenceHarness({ root: path });
  try { const s = await session(app); assert.equal(await s.read(rejectedId), null); for (const id of committed) assert.equal((await s.read(id))?.revision, 1); }
  finally { await app.close(); }
  const corrupt = root(), database = join(corrupt, "store.sqlite"); writeFileSync(database, "synthetic corrupt SQLite input");
  const before = sha256(readFileSync(database)); await assert.rejects(createPersistenceHarness({ root: corrupt }), failed); assert.equal(sha256(readFileSync(database)), before);
  writeFileSync(join(evidence, "native-storage-failures.json"), JSON.stringify({ nativeCode: "SQLITE_FULL", acknowledgedRecords: committed.length, rejectedRecordAbsentAfterRestart: true, corruptInputUnchanged: true }));
});

test("Q0-06 interruption of v2-to-v3 migration preserves prior schema, identities and records", async () => {
  const path = root(), db = new Database(join(path, "store.sqlite")), owner = randomUUID(), assistant = randomUUID(), installation = randomUUID(), record = randomUUID();
  try {
    db.exec(readFileSync(resolve("test/fixtures/schema-v1.sql"), "utf8"));
    db.exec("CREATE TABLE metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT");
    db.prepare("INSERT INTO metadata VALUES ('format','synthetic-records-v2')").run();
    for (const [slot, id] of [["installation", installation], ["owner.initial", owner], ["assistant.selene", assistant]]) db.prepare("INSERT INTO identities VALUES (?,?)").run(slot, id);
    db.prepare("INSERT INTO records VALUES (?,?,?,?,?,NULL)").run(record, owner, assistant, 1, '{"preserve":"synthetic v2"}'); db.pragma("user_version=2");
  } finally { db.close(); }
  await assert.rejects(createPersistenceHarness({ root: path, fault: "migration-v3-before-commit" }), error => error instanceof StorageError && error.code === "UNCERTAIN");
  const prior = new Database(join(path, "store.sqlite"), { readonly: true });
  try { assert.equal(prior.pragma("user_version", { simple: true }), 2); assert.equal((prior.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='tasks'").get() as { n: number }).n, 0); assert.equal((prior.prepare("SELECT revision FROM records").get() as { revision: number }).revision, 1); }
  finally { prior.close(); }
  const app = await createPersistenceHarness({ root: path });
  try { assert.equal(app.state.ownerId, owner); assert.equal(app.state.seleneId, assistant); assert.equal(app.state.installationId, installation); assert.deepEqual((await (await session(app)).read(record))?.data, { preserve: "synthetic v2" }); }
  finally { await app.close(); }
});

test("Q0-05 partial logical managed-file write is quarantined without replacing committed content", async () => {
  const path = root(), id = randomUUID(), content = "synthetic partial new attachment version"; let app = await createPersistenceHarness({ root: path });
  try { const s = await session(app); await s.write(id, 0, { version: "prior" }); await s.attach(id, 1, "prior complete attachment"); }
  finally { await app.close(); }
  app = await createPersistenceHarness({ root: path, fault: "file-partial-write" });
  try { const s = await session(app); await assert.rejects(s.attach(id, 2, content), error => error instanceof StorageError && error.code === "UNCERTAIN"); }
  finally { await app.close(); }
  app = await createPersistenceHarness({ root: path });
  try {
    const s = await session(app); assert.equal(app.state.quarantined, 1); assert.equal(app.state.recoveryRequired, false);
    assert.equal((await s.read(id))?.revision, 2); assert.deepEqual(await s.readFile(id), { content: "prior complete attachment" });
    const orphan = readdirSync(join(path, "quarantine")); assert.equal(orphan.length, 1);
    assert.equal(readFileSync(join(path, "quarantine", orphan[0]!), "utf8"), content.slice(0, Math.floor(Buffer.byteLength(content) / 2)));
  } finally { await app.close(); }
});

test("Q0-08/09 actual Core crashes retain Pause and uncertain ownership without automatic execution", async () => {
  for (const mode of ["paused", "uncertain"] as const) {
    const path = root(), driver = fork(fileURLToPath(new URL("./fixtures/core-crash.js", import.meta.url)), [path, mode], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const [input] = await once(driver, "message"), old = input as { taskId: string; assignmentId: string; epoch: number };
    const exit = once(driver, "exit"); driver.send("crash"); await exit;
    let app: PersistenceHarness | undefined;
    for (let i = 0; i < 20 && !app; i++) {
      try { app = await createPersistenceHarness({ root: path, recoverStaleLease: true }); }
      catch (error) { if (!(error instanceof StorageError) || error.code !== "UNAVAILABLE") throw error; await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    assert.ok(app); const manager = createFixtureWorkerManager(app);
    try {
      const held = await manager.getTask(old.taskId); assert.equal(held.state, mode === "paused" ? "paused" : "recoverable"); assert.equal(held.assignmentId, old.assignmentId); assert.equal(held.outcome, "uncertain");
      await assert.rejects(manager.start(old.taskId));
      const reconciled = await manager.reconcile(old.taskId); assert.equal(reconciled.assignmentId, null); assert.equal(reconciled.state, mode === "paused" ? "paused" : "recoverable");
      await assert.rejects(manager.start(old.taskId));
    } finally { await manager.close(); await app.close(); }
  }
});

test("Q0-03 revoked authorization survives restart and disconnected execution has no available interface", async () => {
  const path = root(), app = await createPersistenceHarness({ root: path }), id = randomUUID(); let token = "", ruleId = "";
  try {
    const s = await app.session(); token = s.context.sessionId;
    await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true });
    const rule = await app.admin({ kind: "rule.put", token, operation: "write", resourceId: id, effect: "allow", expiresAt: s.expiresAt }); assert.ok(rule.kind === "rule"); ruleId = rule.ruleId;
    await s.write(id, 0, { version: "allowed prior" }); await app.admin({ kind: "rule.revoke", ruleId });
  } finally { await app.close(); }
  const next = await createPersistenceHarness({ root: path });
  try {
    const fresh = await next.session(); await assert.rejects(fresh.write(id, 1, {}), error => error instanceof StorageError && error.code === "UNAUTHORIZED");
    const db = new Database(join(path, "store.sqlite"), { readonly: true });
    try { assert.equal((db.prepare("SELECT revoked FROM rules WHERE id=?").get(ruleId) as { revoked: number }).revoked, 1); assert.equal((db.prepare("SELECT revoked FROM sessions WHERE token_hash=?").get(sha256(token)) as { revoked: number }).revoked, 1); assert.equal((db.prepare("SELECT revision FROM records WHERE id=?").get(id) as { revision: number }).revision, 1); }
    finally { db.close(); }
  } finally { await next.close(); }
  const core = createCoreHarness();
  try {
    const denied = await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: "1.0.0", requestId: "disconnected-qualification", operation: "capability.invoke", payload: { capabilityId: "disconnected.execute", input: { savedGrant: "synthetic-unverifiable" } } } });
    assert.equal(denied.statusCode, 401); assert.equal(core.listening, false);
  } finally { await core.close(); }
});

interface Sample { pid: number; rss: number; peakRss: number; cpuMs: number }
async function resources(pids: number[]): Promise<Sample[]> {
  assert.ok(pids.every(pid => Number.isSafeInteger(pid) && pid > 0));
  const command = `Get-Process -Id ${pids.join(",")} | ForEach-Object { [pscustomobject]@{pid=$_.Id;rss=$_.WorkingSet64;peakRss=$_.PeakWorkingSet64;cpuMs=$_.TotalProcessorTime.TotalMilliseconds} } | ConvertTo-Json -Compress`;
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const { stdout } = await promisify(execFile)(executable, ["-NoProfile", "-NonInteractive", "-Command", command], { timeout: 3000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", TEMP: resolve(".cache/tmp"), TMP: resolve(".cache/tmp") } });
  const parsed: unknown = JSON.parse(stdout); assert.ok(Array.isArray(parsed));
  const result = parsed as Sample[]; assert.equal(result.length, pids.length);
  assert.ok(result.every(row => pids.includes(row.pid) && Number.isFinite(row.rss) && Number.isFinite(row.cpuMs) && Number.isFinite(row.peakRss)));
  return result;
}

test("Q0-04/08/11 measured Core/DB/worker load stays bounded and cancellation controls actual processes", async t => {
  const app = await createPersistenceHarness({ root: root() }), manager = createFixtureWorkerManager(app), core = createCoreHarness();
  const delay = monitorEventLoopDelay({ resolution: 10 });
  try {
    const s = await session(app), ids = Array.from({ length: 4 }, () => randomUUID());
    for (const id of ids) await s.write(id, 0, { round: -1 });
    const before = await resources([process.pid, app.state.pid]), started = performance.now(); delay.enable();
    const tasks = [];
    for (let i = 0; i < 2; i++) { const scope = await app.session(); await app.admin({ kind: "task.state", taskId: scope.context.taskId, state: "active", resume: true }); tasks.push(scope.context.taskId); }
    const workers = [await manager.start(tasks[0]!, "ignore-stop"), await manager.start(tasks[1]!, "wait")];
    const load = async (firstRevision: number, rounds: number): Promise<void> => {
      for (let round = 0; round < rounds; round++) await Promise.all(ids.map(async id => { await s.write(id, firstRevision + round, { round }); assert.equal((await s.read(id))?.revision, firstRevision + round + 1); }));
    };
    let finished = false; const loading = load(1, 6).finally(() => { finished = true; });
    const latencies: number[] = []; let overlapped = 0;
    for (let i = 0; i < 32; i++) {
      if (!finished) overlapped++;
      const start = performance.now(), result = await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: "1.0.0", requestId: `qualification-${i}`, operation: "core.status", payload: {} } });
      latencies.push(performance.now() - start); assert.equal(result.statusCode, 200);
    }
    await loading; assert.ok(overlapped > 0);
    const pids = [process.pid, app.state.pid, ...workers.map(worker => worker.snapshot().pid!)], after = await resources(pids), wallMs = performance.now() - started;
    delay.disable();
    const sorted = [...latencies].sort((a, b) => a - b), p95 = sorted[Math.ceil(0.95 * sorted.length) - 1]!, max = sorted.at(-1)!;
    const rssMiB = after.reduce((sum, row) => sum + row.rss, 0) / 1024 / 1024;
    const cpuMs = after.reduce((sum, row) => sum + row.cpuMs, 0) - before.reduce((sum, row) => sum + row.cpuMs, 0);
    const loopP99 = delay.percentile(99) / 1e6;
    assert.ok(p95 <= 250); assert.ok(max <= 1000); assert.ok(loopP99 <= 250); assert.ok(rssMiB <= 1024); assert.ok(cpuMs >= 0 && cpuMs <= wallMs * 4);
    const cancellationStart = performance.now(), cancellationLoad = load(7, 2);
    const stopped = await Promise.all([workers[0]!.cancel(), workers[1]!.stop()]);
    await cancellationLoad; const cancellationMs = performance.now() - cancellationStart;
    assert.ok(cancellationMs < 1500); assert.ok(stopped.every(row => row.exitConfirmed && row.state !== "uncertain"));
    const failureScope = await app.session(); await app.admin({ kind: "task.state", taskId: failureScope.context.taskId, state: "active", resume: true });
    try { const crashed = await manager.start(failureScope.context.taskId, "crash"); assert.equal((await crashed.wait()).state, "failed"); }
    catch (error) { assert.ok(error instanceof StorageError && error.code === "UNAVAILABLE"); assert.equal((await manager.getTask(failureScope.context.taskId)).state, "recoverable"); }
    assert.equal((await core.inject({ method: "POST", url: "/v1/requests", payload: { contractVersion: "1.0.0", requestId: "post-failure", operation: "core.status", payload: {} } })).statusCode, 200);
    const metrics = { sampledPids: pids, source: "Get-Process specific known fixture PIDs only; no names, command lines or unrelated processes inspected", before, after, wallMs, aggregateCpuMs: cpuMs, aggregateRssMiB: rssMiB, sumPerProcessPeakMiB: after.reduce((sum, row) => sum + row.peakRss, 0) / 1024 / 1024, CoreStatusSamples: latencies.length, samplesWhileDbRequestsPending: overlapped, CoreP95Ms: p95, CoreMaxMs: max, eventLoopP99Ms: loopP99, cancellationUnderPendingWritesMs: cancellationMs, terminationConfirmed: true, thresholds: { CoreP95Ms: 250, CoreMaxMs: 1000, eventLoopP99Ms: 250, aggregateRssMiB: 1024, aggregateCpuMs: wallMs * 4, cancellationMs: 1500 } };
    writeFileSync(join(evidence, "load-metrics.json"), JSON.stringify(metrics, null, 2));
    t.diagnostic(`Core p95 ${p95.toFixed(3)}ms/max ${max.toFixed(3)}ms; RSS ${rssMiB.toFixed(2)}MiB; CPU ${cpuMs.toFixed(2)}ms/${wallMs.toFixed(2)}ms wall; cancellation ${cancellationMs.toFixed(3)}ms`);
  } finally { delay.disable(); await manager.close(); await app.close(); await core.close(); }
});
