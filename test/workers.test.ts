import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createPersistenceHarness, type PersistenceHarness } from "../src/persistence/supervisor.js";
import { StorageError } from "../src/persistence/protocol.js";
import { createFixtureWorkerManager, type FixtureWorker } from "../src/workers/supervisor.js";
import { isWorkerCommand, isWorkerEvent, type FixtureProfile } from "../src/workers/protocol.js";

function root(): string { mkdirSync(resolve(".fixtures"), { recursive: true }); return mkdtempSync(resolve(".fixtures/m0-c-m0-d-worker-")); }
async function task(app: PersistenceHarness): Promise<string> {
  const session = await app.session();
  await app.admin({ kind: "task.state", taskId: session.context.taskId, state: "active", resume: true });
  return session.context.taskId;
}
async function using(run: (app: PersistenceHarness, manager: ReturnType<typeof createFixtureWorkerManager>) => Promise<void>): Promise<void> {
  const app = await createPersistenceHarness({ root: root() }), manager = createFixtureWorkerManager(app);
  try { await run(app, manager); } finally { await manager.close(); await app.close(); }
}

test("trusted worker start/monitor/completion is bound to a durable exclusive assignment and actual exit", async () => {
  await using(async (app, manager) => {
    const id = await task(app), worker = await manager.start(id, "complete");
    assert.equal(worker.snapshot().state, "running"); assert.equal(worker.snapshot().exitConfirmed, false);
    assert.equal((await manager.getTask(id)).outcome, "running");
    assert.notEqual(worker.monitor().pid, process.pid);
    const done = await worker.wait(); assert.equal(done.state, "completed"); assert.equal(done.exitConfirmed, true);
    const stored = await manager.getTask(id); assert.equal(stored.state, "completed"); assert.equal(stored.assignmentId, null);
    await assert.rejects(manager.start(id));
    const history = await app.admin({ kind: "audit.list", after: 0 });
    assert.ok(history.kind === "audit" && history.events.some(event => event.operation === "worker" && event.outcome === "completed" && event.assignmentId === done.assignmentId && event.epoch === done.epoch));
  });
});

test("cancellation and Stop requests/acknowledgments remain nonterminal until confirmed termination", async t => {
  await using(async (app, manager) => {
    for (const operation of ["cancel", "stop"] as const) {
      const id = await task(app), worker = await manager.start(id, "ignore-stop");
      const before = performance.now();
      const requested = operation === "cancel" ? await worker.requestCancel() : await worker.requestStop();
      assert.equal(requested.state, operation === "cancel" ? "cancel_requested" : "stop_requested");
      assert.equal(requested.exitConfirmed, false);
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(worker.snapshot().exitConfirmed, false);
      const done = await worker.wait();
      assert.equal(done.exitConfirmed, true); assert.equal(done.state, operation === "cancel" ? "cancelled" : "stopped");
      const elapsed = performance.now() - before; assert.ok(elapsed < 1500);
      t.diagnostic(`${operation} with ignored graceful command: confirmed exit in ${elapsed.toFixed(3)}ms (deadline 1500ms)`);
      assert.equal((await manager.getTask(id)).state, operation === "cancel" ? "paused" : "stopped");
      await assert.rejects(manager.start(id));
    }
  });
});

test("Pause/Stop persist, resume is explicit, and a resumed worker gets a fresh assignment epoch", async () => {
  await using(async (app, manager) => {
    const id = await task(app), worker = await manager.start(id, "wait"), prior = worker.snapshot();
    await manager.pause(id); assert.equal((await manager.getTask(id)).state, "paused");
    assert.equal((await worker.wait()).exitConfirmed, true);
    await assert.rejects(manager.start(id));
    await manager.resume(id);
    const next = await manager.start(id, "wait");
    assert.notEqual(next.snapshot().assignmentId, prior.assignmentId); assert.ok(next.snapshot().epoch > prior.epoch);
    await manager.stop(id); assert.equal((await manager.getTask(id)).state, "stopped");
    await assert.rejects(manager.pause(id));
    await assert.rejects(manager.start(id));
  });
});

test("crash, malformed/incompatible events, missing readiness/heartbeat and false completion fail safely", async () => {
  await using(async (app, manager) => {
    for (const profile of ["crash", "malformed", "wrong-version", "wrong-binding", "replayed-event", "no-heartbeat", "false-complete"] as const) {
      const id = await task(app);
      let worker: FixtureWorker;
      try { worker = await manager.start(id, profile); }
      catch (error) {
        assert.ok(error instanceof StorageError && error.code === "UNAVAILABLE", profile);
        const failed = await manager.getTask(id);
        assert.equal(failed.state, "recoverable", profile); assert.equal(failed.outcome, "failed", profile);
        assert.equal(failed.assignmentId, null, profile); assert.equal(failed.pid, null, profile);
        continue;
      }
      const done = await worker.wait();
      assert.equal(done.state, "failed", profile); assert.equal(done.exitConfirmed, true, profile);
      assert.equal((await manager.getTask(id)).state, "recoverable");
      await assert.rejects(manager.start(id));
    }
    const id = await task(app); await assert.rejects(manager.start(id, "no-ready"));
    assert.equal((await manager.getTask(id)).state, "recoverable");
  });
});

test("concurrent and stale claims cannot create duplicate workers or overwrite a newer assignment", async () => {
  await using(async (app, manager) => {
    const id = await task(app);
    const attempts = await Promise.allSettled([manager.start(id, "wait"), manager.start(id, "wait")]);
    assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
    const result = attempts.find(attempt => attempt.status === "fulfilled");
    assert.ok(result?.status === "fulfilled"); const worker = result.value;
    const prior = worker.snapshot(); await worker.cancel(); await manager.resume(id);
    const next = await manager.start(id, "wait");
    await assert.rejects(app.admin({ kind: "assignment.finish", taskId: id, assignmentId: prior.assignmentId, epoch: prior.epoch, outcome: "completed" }), error => error instanceof StorageError && error.code === "CONFLICT");
    assert.equal((await manager.getTask(id)).assignmentId, next.snapshot().assignmentId);
    await next.stop();
  });
});

test("reconciliation cannot clear a live or unverifiable PID and never changes Stop to runnable", async () => {
  await using(async (app, manager) => {
    const id = await task(app), claimed = await app.admin({ kind: "assignment.claim", taskId: id });
    assert.ok(claimed.kind === "task" && claimed.task.assignmentId);
    assert.equal(claimed.task.outcome, "starting");
    await app.admin({ kind: "assignment.bind", taskId: id, assignmentId: claimed.task.assignmentId, epoch: claimed.task.epoch, pid: process.pid });
    await manager.stop(id);
    await assert.rejects(manager.reconcile(id), error => error instanceof StorageError && error.code === "UNAUTHORIZED");
    await assert.rejects(manager.resume(id));
    assert.equal((await manager.getTask(id)).state, "stopped");
  });
});

test("Core process crash leaves recoverable assignments, kills inherited workers, and preserves user Stop", async () => {
  for (const state of ["active", "stopped"] as const) {
    const path = root(), driver = fork(fileURLToPath(new URL("./fixtures/core-crash.js", import.meta.url)), [path, state], { execPath: process.execPath, execArgv: [], windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const status = once(driver, "message");
    const [input] = await status;
    const old = input as { taskId: string; assignmentId: string; epoch: number; pid: number };
    assert.ok(typeof old.taskId === "string" && old.pid > 0);
    const exited = once(driver, "exit"); driver.send("crash"); await exited;
    let app: PersistenceHarness | undefined;
    for (let attempt = 0; attempt < 20 && !app; attempt++) {
      try { app = await createPersistenceHarness({ root: path, recoverStaleLease: true }); }
      catch (error) { if (!(error instanceof StorageError) || error.code !== "UNAVAILABLE") throw error; await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    assert.ok(app);
    const manager = createFixtureWorkerManager(app);
    try {
      const recovered = await manager.getTask(old.taskId);
      assert.equal(recovered.state, state === "stopped" ? "stopped" : "recoverable");
      assert.equal(recovered.assignmentId, old.assignmentId);
      await assert.rejects(manager.start(old.taskId));
      const reconciled = await manager.reconcile(old.taskId);
      assert.equal(reconciled.assignmentId, null);
      assert.equal(reconciled.state, state === "stopped" ? "stopped" : "recoverable");
      await assert.rejects(manager.start(old.taskId));
      await manager.resume(old.taskId);
      const fresh = await manager.start(old.taskId, "complete");
      assert.ok(fresh.snapshot().epoch > old.epoch); assert.notEqual(fresh.snapshot().assignmentId, old.assignmentId);
      assert.equal((await fresh.wait()).state, "completed");
    } finally { await manager.close(); await app.close(); }
  }
});

test("worker protocol schemas reject forged binding/version/sequence and arbitrary executable profiles", async () => {
  const binding = { taskId: randomUUID(), assignmentId: randomUUID(), epoch: 1 };
  assert.equal(isWorkerCommand({ ...binding, version: "1.0.0", sequence: 1, command: "run" }), true);
  for (const input of [{ ...binding, version: "2.0.0", sequence: 1, command: "run" }, { ...binding, version: "1.0.0", sequence: 0, command: "run" }, { ...binding, version: "1.0.0", sequence: 1, command: "shell", executable: "unreviewed" }]) assert.equal(isWorkerCommand(input), false);
  assert.equal(isWorkerEvent({ ...binding, version: "1.0.0", sequence: 1, pid: 1, event: "completed", progress: "100" }), false);
  await using(async (app, manager) => { await assert.rejects(manager.start(await task(app), "arbitrary-shell" as FixtureProfile)); });
});

test("worker exit before durable readiness confirmation cannot hang start or be overwritten by late callbacks", async () => {
  const app = await createPersistenceHarness({ root: root() });
  const delayed: PersistenceHarness = { ...app, get alive() { return app.alive; }, admin: async command => {
    if (command.kind === "assignment.running") await new Promise(resolve => setTimeout(resolve, 200));
    return app.admin(command);
  } };
  const manager = createFixtureWorkerManager(delayed);
  try {
    const id = await task(app);
    await assert.rejects(manager.start(id, "complete"));
    assert.equal((await manager.getTask(id)).state, "completed");
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal((await manager.getTask(id)).state, "completed");
    assert.equal((await manager.getTask(id)).assignmentId, null);
    await assert.rejects(manager.start(id));
  } finally { await manager.close(); await app.close(); }
});

test("audit exhaustion cannot block actual Stop; degraded finalization remains explicit and fenced", async () => {
  const path = root(), app = await createPersistenceHarness({ root: path }), manager = createFixtureWorkerManager(app);
  try {
    const id = await task(app); await manager.start(id, "ignore-stop");
    const db = new Database(join(path, "store.sqlite"));
    try {
      const n = (db.prepare("SELECT count(*) AS n FROM audit").get() as { n: number }).n;
      const insert = db.prepare("INSERT INTO audit(request_id,operation,outcome,reason,policy_version,at) VALUES (?,'invalid','denied','MALFORMED',0,?)");
      db.transaction(() => { for (let i = n; i < 512; i++) insert.run(randomUUID(), Date.now()); })();
    } finally { db.close(); }
    const done = await manager.stop(id);
    assert.ok("exitConfirmed" in done);
    assert.equal(done.exitConfirmed, true); assert.equal(done.state, "uncertain"); assert.equal(done.reason, "AUDIT_UNAVAILABLE");
    const stored = await manager.getTask(id);
    assert.equal(stored.state, "stopped"); assert.equal(stored.assignmentId, done.assignmentId);
    await assert.rejects(manager.start(id));
  } finally { await manager.close(); await app.close(); }
});

test("storage failure cannot block owned-worker termination or permit automatic recovery execution", async () => {
  const path = root(), app = await createPersistenceHarness({ root: path }), manager = createFixtureWorkerManager(app);
  let id = "";
  try {
    id = await task(app); await manager.start(id, "ignore-stop");
    await app.close();
    const done = await manager.stop(id);
    assert.ok("exitConfirmed" in done);
    assert.equal(done.exitConfirmed, true); assert.equal(done.state, "uncertain"); assert.equal(done.reason, "UNVERIFIABLE");
  } finally { await manager.close(); await app.close(); }
  const reopened = await createPersistenceHarness({ root: path });
  try {
    const next = createFixtureWorkerManager(reopened), recovered = await next.getTask(id);
    assert.equal(recovered.state, "recoverable"); assert.ok(recovered.assignmentId);
    await assert.rejects(next.start(id)); await next.close();
  } finally { await reopened.close(); }
});
