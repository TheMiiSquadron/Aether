import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createFailureTracker, safeFailure } from "../src/persistence/diagnostics.js";
import { publishSnapshot } from "../src/persistence/publication.js";
import { createPersistenceHarness as createComparisonHarness, type PersistenceHarness } from "../src/persistence/supervisor.js";
import { monotonicMs, StorageError, type Fault, type Snapshot } from "../src/persistence/protocol.js";

const createPersistenceHarness = (options: Parameters<typeof createComparisonHarness>[0]) => createComparisonHarness({ ...options, publisher: "rename" });
const evidence = resolve(process.env.AETHER_EVIDENCE_DIRECTORY ?? (process.env.AETHER_QUALIFY_M1 === "1" ? ".evidence/m1-b/m0-regression" : process.env.AETHER_QUALIFY_FINAL === "1" ? ".evidence/m0-final" : process.env.AETHER_QUALIFY_COMMIT === "1" ? ".evidence/m0-e-commit-record" : process.env.AETHER_QUALIFY_PUBLICATION === "1" ? ".evidence/m0-e-publisher-recovery" : ".evidence/m0-e/q0-07-follow-up"));
mkdirSync(evidence, { recursive: true });
mkdirSync(resolve(".fixtures"), { recursive: true });
const record = (value: unknown): void => appendFileSync(join(evidence, "observations.jsonl"), JSON.stringify({ at: new Date().toISOString(), value }) + "\n");
const root = (): string => mkdtempSync(resolve(".fixtures/m0-c-q007-"));
async function session(app: PersistenceHarness) {
  const s = await app.session();
  await app.admin({ kind: "task.state", taskId: s.context.taskId, state: "active", resume: true });
  for (const operation of ["read", "write", "attach"] as const) await app.admin({ kind: "rule.put", token: s.context.sessionId, operation, resourceId: "*", effect: "allow", expiresAt: s.expiresAt });
  return s;
}
async function helper() {
  const child = spawn(join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-File", resolve("tools/q0-07-handles.ps1")], { windowsHide: true, env: { ...process.env, TEMP: resolve(".cache/tmp"), TMP: resolve(".cache/tmp") }, stdio: ["pipe", "pipe", "pipe"] });
  const lines = createInterface({ input: child.stdout }), iterator = lines[Symbol.asyncIterator]();
  let stderr = ""; child.stderr.on("data", chunk => { stderr += String(chunk); });
  async function next(): Promise<Record<string, unknown>> {
    const result = await Promise.race([iterator.next(), new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("helper deadline")), 10000); timer.unref(); })]);
    assert.equal(result.done, false, stderr); return JSON.parse(result.value!) as Record<string, unknown>;
  }
  try { const ready = await next(); assert.equal(ready.ready, true, stderr); }
  catch (error) { child.kill(); throw error; }
  return {
    pid: child.pid!,
    async command(command: Record<string, unknown>) { child.stdin.write(JSON.stringify(command) + "\n"); const response = await next(); assert.notEqual(response.failed, true); return response; },
    async close() { const exited = once(child, "exit"); child.stdin.end('{"action":"exit"}\n'); const timer = setTimeout(() => child.kill(), 2000); try { await exited; assert.equal(child.exitCode, 0, stderr); } finally { clearTimeout(timer); lines.close(); } },
  };
}

test("Q0-07 exact Windows rename failures correlate with an owned open handle; no implicit retry", async () => {
  const observer = await helper();
  try {
    for (const sharing of ["no-delete", "delete", "closed"] as const) {
      const path = root(), pending = join(path, "pending"), destination = join(path, "complete"); mkdirSync(pending);
      const file = join(pending, "store.sqlite"); writeFileSync(file, "synthetic owned handle fixture");
      if (sharing !== "closed") await observer.command({ action: "hold", path: file, deleteSharing: sharing === "delete" });
      const handles = await observer.command({ action: "inspect", path: pending });
      const trace = createFailureTracker(); let result: unknown = { ok: true };
      try { await publishSnapshot(pending, destination, trace, "backup", { deadlineAt: monotonicMs() + 5000, validate: () => readFileSync(file, "utf8") }); } catch (error) { result = safeFailure(error); }
      record({ case: "controlled-handle", sharing, helperPid: observer.pid, handles, result, diagnostics: trace.snapshot() });
      if (sharing !== "closed") {
        const ownership = handles.result as { code: number; pids: number[] }; assert.equal(ownership.code, 0); assert.ok(ownership.pids.includes(observer.pid));
      }
      if (sharing !== "closed") {
        const failure = trace.snapshot()[0]; assert.ok(failure); assert.equal(failure.phase, "backup.publish.rename"); assert.equal(failure.syscall, "rename");
        assert.equal(failure.code, "EPERM"); assert.equal(failure.publication?.before.destination, "absent");
        assert.ok(existsSync(pending)); assert.equal(existsSync(destination), false);
      } else { assert.deepEqual(result, { ok: true }); assert.ok(existsSync(destination)); }
      await observer.command({ action: "release" });
      // Failed pending artifact remains untouched even after the handle closes.
      if (sharing !== "closed") assert.equal(readFileSync(file, "utf8"), "synthetic owned handle fixture");
    }
  } finally { await observer.close(); }
});

for (let group = 0; group < 3; group++) test(`Q0-07 eight independent coherent publications and restricted restores group ${group}`, async () => {
  const observer = await helper(), path = root(); let app: PersistenceHarness | undefined;
  try {
    app = await createPersistenceHarness({ root: path }); const s = await session(app), id = randomUUID();
    let row = await s.write(id, 0, { revision: 0 }); row = await s.attach(id, row.revision, "file-0");
    for (let n = 0; n < 8; n++) {
      const start = performance.now(), prior = row;
      const snapshotPromise = app.backup(); const newer = s.write(id, row.revision, { revision: n + 1 });
      let snapshot: Snapshot;
      try { snapshot = await snapshotPromise; }
      catch (error) {
        const pending = readdirSync(join(path, "backups")).filter(name => name.endsWith(".pending"));
        const handles = [];
        for (const name of pending) handles.push(await observer.command({ action: "inspect", path: join(path, "backups", name) }));
        record({ case: "normal-failure", group, n, path, elapsedMs: performance.now() - start, code: safeFailure(error), pending, handles });
        await newer.catch(() => undefined); throw error;
      }
      row = await newer; row = await s.attach(id, row.revision, `file-${n + 1}`);
      const restored: Snapshot = await app.restore(snapshot.id); assert.equal(restored.activation, "restricted"); assert.equal(restored.digest, snapshot.digest);
      const manifest = JSON.parse(readFileSync(join(path, "restores", `${restored.id}.review`, "manifest.json"), "utf8")) as { files: { id: string; sha256: string }[] };
      assert.equal(manifest.files.find(file => file.id === prior.file?.id)?.sha256, prior.file?.sha256);
      assert.deepEqual((await s.read(id))?.data, { revision: n + 1 });
      record({ case: "normal-success", group, n, root: path, backupId: snapshot.id, restoreId: restored.id, digest: snapshot.digest, restricted: true, activeNewerPreserved: true, elapsedMs: performance.now() - start });
    }
  } finally { await app?.close(); await observer.close(); }
});

test("Q0-07 fault regressions preserve collision entries and prior verified sets", async () => {
  for (const fault of ["backup-flush-error", "backup-close-error", "backup-verify-error", "backup-publish-blocked", "restore-publish-blocked"] as const satisfies readonly Fault[]) {
    const path = root(); let app = await createPersistenceHarness({ root: path }); let backupId;
    try { backupId = (await app.backup()).id; } finally { await app.close(); }
    const prior = readFileSync(join(path, "backups", `${backupId}.complete`, "store.sqlite"));
    app = await createPersistenceHarness({ root: path, fault });
    try {
      await assert.rejects(fault === "restore-publish-blocked" ? app.restore(backupId) : app.backup(), (error: unknown) => error instanceof StorageError && error.code === (fault.includes("publish-blocked") ? "CONFLICT" : "FAILED"));
      assert.deepEqual(readFileSync(join(path, "backups", `${backupId}.complete`, "store.sqlite")), prior);
      const directory = join(path, fault.startsWith("restore") ? "restores" : "backups");
      assert.equal(readdirSync(directory).filter(name => name.endsWith(".pending")).length, 1);
      if (fault.includes("publish-blocked")) {
        const extension = fault.startsWith("restore") ? ".review" : ".complete";
        const collision = readdirSync(directory, { withFileTypes: true }).find(entry => entry.isFile() && entry.name.endsWith(extension)); assert.ok(collision);
        assert.equal(readFileSync(join(directory, collision.name), "utf8"), "synthetic collision sentinel");
      }
      if (!fault.startsWith("restore")) assert.equal((await app.restore(backupId)).activation, "restricted");
      record({ case: "fault-regression", fault, root: path, preserved: true });
    } finally { await app.close(); }
  }
});

test("Q0-07 native diagnostic metadata is fixed and excludes exception content and arbitrary syscalls", () => {
  const error = Object.assign(new Error("private canary"), { code: "EPERM", syscall: "rename", errno: -4048, path: "private path", dest: "private destination" });
  assert.deepEqual(safeFailure(error), { name: "Error", code: "EPERM", syscall: "rename", errno: -4048 });
  assert.deepEqual(safeFailure({ code: "private", syscall: "private canary", errno: Infinity }), { name: "Unknown", code: "UNCLASSIFIED" });
});
