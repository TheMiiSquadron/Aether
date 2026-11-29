import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn, fork } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync, cpSync, renameSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPersistenceHarness as createComparisonHarness } from "../src/persistence/supervisor.js";
import { createFailureTracker, safeFailure } from "../src/persistence/diagnostics.js";
import { publishSnapshot, sealSnapshot, type PublicationEvent, type PublicationOptions } from "../src/persistence/publication.js";
import { isReply, isPublicationCancellation, monotonicMs, STORAGE_VERSION, StorageError, type Fault, type Manifest } from "../src/persistence/protocol.js";

const createPersistenceHarness = (options: Parameters<typeof createComparisonHarness>[0]) => createComparisonHarness({ ...options, publisher: "rename" });
const evidence = resolve(process.env.AETHER_EVIDENCE_DIRECTORY ?? (process.env.AETHER_QUALIFY_M1 === "1" ? ".evidence/m1-b/m0-regression" : process.env.AETHER_QUALIFY_FINAL === "1" ? ".evidence/m0-final" : process.env.AETHER_QUALIFY_COMMIT === "1" ? ".evidence/m0-e-commit-record" : ".evidence/m0-e-publisher-recovery")); mkdirSync(evidence, { recursive: true }); mkdirSync(resolve(".fixtures"), { recursive: true });
const log = (value: unknown): void => appendFileSync(join(evidence, "checks.jsonl"), JSON.stringify({ at: new Date().toISOString(), value }) + "\n");
const root = (): string => mkdtempSync(resolve(".fixtures/m0-c-pub-recovery-"));
const code = (expected: string) => (error: unknown): boolean => error instanceof StorageError && error.code === expected;
const busy = (): Error => Object.assign(new Error("synthetic busy"), { code: "EBUSY", syscall: "rename" });
async function stage(prefix: "backup" | "restore") {
  const path = root(), app = await createPersistenceHarness({ root: path }); let id;
  try { id = (await app.backup()).id; } finally { await app.close(); }
  const pending = join(path, prefix === "backup" ? "backups" : "restores", "controlled.pending"), destination = pending.replace(".pending", prefix === "backup" ? ".complete" : ".review");
  cpSync(join(path, "backups", `${id}.complete`), pending, { recursive: true, errorOnExist: true });
  const manifest = JSON.parse(readFileSync(join(pending, "manifest.json"), "utf8")) as Manifest;
  return { path, pending, destination, manifest, options: { deadlineAt: monotonicMs() + 5000, validate: () => sealSnapshot(pending, manifest) } satisfies PublicationOptions };
}
async function holder() {
  const child = spawn(join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-File", resolve("tools/q0-07-native-holder.ps1")], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout }), iterator = lines[Symbol.asyncIterator](); let stderr = ""; child.stderr.on("data", value => { stderr += String(value); });
  async function next(): Promise<Record<string, unknown>> { const row = await iterator.next(); assert.equal(row.done, false, stderr); return JSON.parse(row.value!) as Record<string, unknown>; }
  assert.equal((await next()).ready, true);
  return { pid: child.pid!, async command(command: Record<string, unknown>) { child.stdin.write(JSON.stringify(command) + "\n"); const response = await next(); assert.notEqual(response.failed, true); return response; }, async close() { const exited = once(child, "exit"); child.stdin.end('{"action":"exit"}\n'); const timer = setTimeout(() => child.kill(), 2000); try { await exited; assert.equal(child.exitCode, 0, stderr); } finally { clearTimeout(timer); lines.close(); } } };
}
for (const prefix of ["backup", "restore"] as const) {
  for (const condition of ["temporary-directory", "persistent-directory", "temporary-child-file"] as const) test(`${prefix}: native ${condition} sharing contention`, async () => {
    const fixture = await stage(prefix), owner = await holder(), events: PublicationEvent[] = []; let released: Promise<unknown> | undefined;
    try {
      await owner.command({ action: condition === "temporary-child-file" ? "hold-file" : "hold-directory", path: condition === "temporary-child-file" ? join(fixture.pending, "store.sqlite") : fixture.pending });
      const trace = createFailureTracker(); let outcome = "success";
      const run = publishSnapshot(fixture.pending, fixture.destination, trace, prefix, { ...fixture.options, deadlineAt: monotonicMs() + 5000, observe: event => { events.push(event); if (condition === "temporary-directory" && event.event === "busy" && !released) released = owner.command({ action: "release" }); } });
      if (condition === "temporary-directory") { await run; await released; assert.ok(events.filter(e => e.event === "attempt").length >= 2); assert.ok(existsSync(fixture.destination)); }
      else { await assert.rejects(run, error => { outcome = safeFailure(error).code; return condition === "temporary-child-file" ? outcome === "EPERM" : outcome === "EBUSY"; }); assert.ok(existsSync(fixture.pending)); assert.equal(existsSync(fixture.destination), false); assert.equal(events.filter(e => e.event === "attempt").length, condition === "temporary-child-file" ? 1 : 3); }
      log({ prefix, condition, injected: false, ownerPid: owner.pid, outcome, events, failures: trace.snapshot(), childEpermRecovery: condition === "temporary-child-file" ? "not eligible; preserved without retry" : undefined });
    } finally { await owner.close(); }
  });
  for (const scenario of ["collision-between-attempts", "changed-stage", "cancel", "deadline", "recovery-budget", "ambiguous-commit", "late-commit", "permission"] as const) test(`${prefix}: ${scenario} preserves recovery boundaries`, async () => {
    const fixture = await stage(prefix), events: PublicationEvent[] = [], controller = new AbortController(); let attempts = 0;
    const opts: PublicationOptions = { ...fixture.options, deadlineAt: monotonicMs() + (scenario === "deadline" ? 10 : 5000), signal: controller.signal, observe: event => events.push(event), rename: (source, destination) => {
      attempts++;
      if (scenario === "permission") throw Object.assign(new Error("permanent synthetic denial"), { code: "EPERM", syscall: "rename" });
      if (scenario === "ambiguous-commit") { renameSync(source, destination); throw busy(); }
      if (scenario === "late-commit") { const until = monotonicMs() + 505; while (monotonicMs() < until) { /* controlled in-flight OS-call overrun stand-in */ } renameSync(source, destination); return; }
      if (scenario === "collision-between-attempts") queueMicrotask(() => writeFileSync(destination, "preserve collision sentinel", { flag: "wx" }));
      if (scenario === "changed-stage") writeFileSync(join(source, "manifest.json"), "changed staging canary");
      if (scenario === "cancel") queueMicrotask(() => controller.abort());
      throw busy();
    } };
    if (scenario === "recovery-budget") opts.validate = () => { const until = monotonicMs() + 505; while (monotonicMs() < until) { /* deterministic trusted validation-overrun fixture */ } return "fixed"; };
    const expected = scenario === "ambiguous-commit" || scenario === "late-commit" ? "UNCERTAIN" : scenario === "collision-between-attempts" ? "CONFLICT" : scenario === "changed-stage" ? "RECOVERY_REQUIRED" : scenario === "cancel" ? "CANCELLED" : scenario === "permission" ? "EPERM" : "DEADLINE_EXCEEDED";
    await assert.rejects(publishSnapshot(fixture.pending, fixture.destination, createFailureTracker(), prefix, opts), error => safeFailure(error).code === expected);
    assert.equal(attempts, scenario === "recovery-budget" ? 0 : 1);
    if (scenario !== "ambiguous-commit" && scenario !== "late-commit") assert.ok(existsSync(fixture.pending));
    if (scenario === "late-commit") { assert.ok(existsSync(fixture.destination)); assert.ok(events.some(event => event.event === "published-late")); }
    if (scenario === "collision-between-attempts") assert.equal(readFileSync(fixture.destination, "utf8"), "preserve collision sentinel");
    log({ prefix, scenario, injected: true, expected, attempts, events });
  });
  test(`${prefix}: cancellation after confirmed commit does not falsely claim rollback`, async () => {
    const fixture = await stage(prefix), controller = new AbortController();
    await publishSnapshot(fixture.pending, fixture.destination, createFailureTracker(), prefix, { ...fixture.options, signal: controller.signal, afterRename: () => controller.abort() });
    assert.ok(controller.signal.aborted); assert.ok(existsSync(fixture.destination)); assert.equal(existsSync(fixture.pending), false);
  });
  for (const fault of ["publication-busy-twice", "publication-busy-persistent", "publication-permission-denied", "publication-changed", "publication-after-rename", "publication-before-ack"] as const satisfies readonly Fault[]) test(`${prefix}: supervised ${fault}`, async () => {
    const path = root(); let app = await createPersistenceHarness({ root: path }), backupId = "";
    try { backupId = (await app.backup()).id; } finally { await app.close(); }
    app = await createPersistenceHarness({ root: path, fault });
    const operation = prefix === "backup" ? app.backup() : app.restore(backupId);
    const uncertainty = fault === "publication-after-rename" || fault === "publication-before-ack";
    try {
      if (fault === "publication-busy-twice") { const snapshot = await operation; assert.equal(snapshot.activation, "restricted"); }
      else await assert.rejects(operation, code(uncertainty ? "UNCERTAIN" : fault === "publication-changed" ? "RECOVERY_REQUIRED" : "FAILED"));
    } finally { await app.close(); }
    const directory = join(path, prefix === "backup" ? "backups" : "restores");
    assert.equal(readdirSync(directory).filter(name => name.endsWith(".pending")).length, fault === "publication-busy-twice" || uncertainty ? 0 : 1);
    if (uncertainty) { const before = readdirSync(directory); const fresh = await createPersistenceHarness({ root: path }); try { assert.deepEqual(readdirSync(directory), before); assert.equal(fresh.state.recoveryRequired, true); await assert.rejects(prefix === "backup" ? fresh.backup() : fresh.restore(backupId), code("RECOVERY_REQUIRED")); assert.ok(existsSync(join(path, ".publication-intent.json"))); } finally { await fresh.close(); } }
    log({ prefix, fault, injected: true, uncertainty, root: path, retainedEntries: readdirSync(directory) });
  });
  test(`${prefix}: cancellation reaches retrying child outside queue`, async () => {
    const path = root(); let app = await createPersistenceHarness({ root: path }), id;
    try { id = (await app.backup()).id; } finally { await app.close(); }
    app = await createPersistenceHarness({ root: path, fault: "publication-busy-persistent" });
    const controller = new AbortController(), run = prefix === "backup" ? app.backup({ signal: controller.signal }) : app.restore(id, { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), 10);
    try { await assert.rejects(run, code("CANCELLED")); assert.equal(app.alive, true); assert.ok(readdirSync(join(path, prefix === "backup" ? "backups" : "restores")).some(name => name.endsWith(".pending"))); }
    finally { clearTimeout(timer); await app.close(); }
  });
  test(`${prefix}: original five-second IPC deadline includes queued work`, async () => {
    const path = root(); let app = await createPersistenceHarness({ root: path }), id;
    try { id = (await app.backup()).id; } finally { await app.close(); }
    app = await createPersistenceHarness({ root: path, fault: "publication-queue-deadline" });
    const started = monotonicMs(); const run = prefix === "backup" ? app.backup() : app.restore(id); const queued = app.session();
    try { const results = await Promise.allSettled([run, queued]); assert.ok(results.every(row => row.status === "rejected" && code("UNCERTAIN")(row.reason))); assert.ok(monotonicMs() - started < 6000); }
    finally { await app.close(); }
    log({ prefix, scenario: "queue-deadline", elapsedMs: monotonicMs() - started });
  });
}
test("cancellation schema rejects incompatible/malformed messages and wrong key cannot cancel another operation", async () => {
  const path = root(), child = fork(fileURLToPath(new URL("../src/persistence/worker.js", import.meta.url)), [path, "publication-busy-twice", "rename"], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const uuid = "11111111-1111-4111-8111-111111111111", key = "22222222-2222-4222-8222-222222222222";
  try {
    let response = once(child, "message"); child.send({ contractVersion: STORAGE_VERSION, requestId: key, operation: "initialize", payload: {}, deadlineAt: monotonicMs() + 5000 }); await response;
    const cancel = { contractVersion: STORAGE_VERSION, kind: "publication.cancel", targetRequestId: uuid, cancellationKey: key };
    assert.ok(isPublicationCancellation(cancel)); assert.equal(isPublicationCancellation({ ...cancel, contractVersion: "2.0.0" }), false); assert.equal(isPublicationCancellation({ ...cancel, cancellationKey: "malformed" }), false);
    response = once(child, "message"); child.send({ contractVersion: STORAGE_VERSION, requestId: uuid, cancellationKey: key, operation: "backup", payload: {}, deadlineAt: monotonicMs() + 5000 });
    child.send({ ...cancel, cancellationKey: uuid }); child.send({ ...cancel, extra: "invalid" }); child.send({ ...cancel, contractVersion: "2.0.0" });
    const [reply] = await response; assert.ok(isReply(reply)); assert.equal(reply.ok, true);
  } finally { const exit = once(child, "exit"); child.disconnect(); await exit; }
});
test("deadlines are validated before storage opens; acknowledgement requires the exact key and request ID", async () => {
  const path = root(), child = fork(fileURLToPath(new URL("../src/persistence/worker.js", import.meta.url)), [path, "none", "rename"], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const id = "33333333-3333-4333-8333-333333333333", key = "44444444-4444-4444-8444-444444444444";
  async function rpc(operation: string, requestId: string, deadlineAt: number, cancellationKey?: string) {
    const response = once(child, "message"); child.send({ contractVersion: STORAGE_VERSION, requestId, operation, payload: {}, deadlineAt, ...(cancellationKey ? { cancellationKey } : {}) }); const [reply] = await response; assert.ok(isReply(reply)); return reply;
  }
  try {
    const late = await rpc("initialize", id, monotonicMs() - 1); assert.equal(late.ok, false); if (!late.ok) assert.equal(late.code, "DEADLINE_EXCEEDED"); assert.equal(existsSync(join(path, "store.sqlite")), false);
    const future = await rpc("initialize", id, monotonicMs() + 60000); assert.equal(future.ok, false); if (!future.ok) assert.equal(future.code, "INVALID_REQUEST"); assert.equal(existsSync(join(path, "store.sqlite")), false);
    assert.equal((await rpc("initialize", id, monotonicMs() + 5000)).ok, true);
    assert.equal((await rpc("backup", id, monotonicMs() + 5000, key)).ok, true); assert.ok(existsSync(join(path, ".publication-intent.json")));
    child.send({ contractVersion: STORAGE_VERSION, kind: "publication.ack", targetRequestId: id, cancellationKey: id });
    const blocked = await rpc("backup", key, monotonicMs() + 5000, key); assert.equal(blocked.ok, false); if (!blocked.ok) assert.equal(blocked.code, "RECOVERY_REQUIRED");
    assert.ok(existsSync(join(path, ".publication-intent.json")));
    child.send({ contractVersion: STORAGE_VERSION, kind: "publication.ack", targetRequestId: id, cancellationKey: key });
    const repeated = await rpc("backup", id, monotonicMs() + 5000, key); assert.equal(repeated.ok, false); if (!repeated.ok) assert.equal(repeated.code, "CONFLICT");
    assert.equal(existsSync(join(path, ".publication-intent.json")), false); assert.equal(readdirSync(join(path, "backups")).filter(name => name.endsWith(".complete")).length, 1);
  } finally { const exited = once(child, "exit"); child.disconnect(); await exited; }
});
