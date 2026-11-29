import { lstatSync, readdirSync, renameSync } from "node:fs";
import { basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertPublicationTargetAbsent, boundedRead, childPath, fixtureRoot, sha256 } from "./paths.js";
import { fail, isManifest, monotonicMs, STORAGE_LIMITS, type Manifest } from "./protocol.js";
import { safeFailure, type createFailureTracker } from "./diagnostics.js";

export const PUBLICATION_LIMITS = Object.freeze({ attempts: 3, delays: Object.freeze([25, 100]), budgetMs: 500 });
export interface PublicationControl { deadlineAt: number; signal?: AbortSignal }
export interface PublicationEvent { attempt: number; event: "attempt" | "busy" | "published" | "published-late" | "terminal"; elapsedMs: number; code?: string }
export interface PublicationOptions extends PublicationControl {
  validate: () => string;
  // Trusted composition/testing seams, never accepted from IPC/request payloads.
  rename?: (source: string, destination: string) => void;
  afterRename?: () => void;
  observe?: (event: PublicationEvent) => void;
}

function entry(path: string): string {
  try { const stat = lstatSync(path); return stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : stat.isFile() ? "file" : "other"; }
  catch (error) { return error && typeof error === "object" && "code" in error && error.code === "ENOENT" ? "absent" : "unreadable"; }
}
function identity(path: string, directory: boolean): string {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) fail("RECOVERY_REQUIRED");
  return `${stat.dev}:${stat.ino}`;
}
/** Reuse prior SQLite validation only for identical bytes/inventory/identities.
 * All synchronous reads close before returning. */
export function sealSnapshot(root: string, manifest: Manifest): string {
  if (!isManifest(manifest)) fail("RECOVERY_REQUIRED");
  const namespace = basename(dirname(root)), owner = fixtureRoot(dirname(dirname(root)));
  if (!["backups", "restores"].includes(namespace) || childPath(owner, namespace, basename(root)) !== root) fail("RECOVERY_REQUIRED");
  const rootId = identity(root, true);
  if (JSON.stringify(readdirSync(root).sort()) !== JSON.stringify(["files", "manifest.json", "store.sqlite"])) fail("RECOVERY_REQUIRED");
  const manifestPath = childPath(root, "manifest.json"), databasePath = childPath(root, "store.sqlite"), files = childPath(root, "files");
  const manifestBytes = boundedRead(manifestPath, 16384), database = boundedRead(databasePath, STORAGE_LIMITS.databaseBytes);
  if (manifestBytes.toString("utf8") !== JSON.stringify(manifest) || database.length !== manifest.database.size || sha256(database) !== manifest.database.sha256) fail("RECOVERY_REQUIRED");
  if (JSON.stringify(readdirSync(files).sort()) !== JSON.stringify(manifest.files.map(file => `${file.id}.bin`).sort())) fail("RECOVERY_REQUIRED");
  const inventory = manifest.files.map(file => {
    const path = childPath(files, `${file.id}.bin`), bytes = boundedRead(path, STORAGE_LIMITS.fileBytes);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256) fail("RECOVERY_REQUIRED");
    return identity(path, false);
  });
  return JSON.stringify({ rootId, filesId: identity(files, true), manifestId: identity(manifestPath, false), databaseId: identity(databasePath, false), manifestHash: sha256(manifestBytes), inventory });
}
/** Trusted single-publisher guard, NOT atomic no-replace containment.
 * Only Windows rename EBUSY is eligible. EPERM is never inferred transient. */
export async function publishSnapshot(source: string, destination: string, trace: ReturnType<typeof createFailureTracker>, prefix: "backup" | "restore", options: PublicationOptions): Promise<void> {
  const started = monotonicMs(), end = Math.min(started + PUBLICATION_LIMITS.budgetMs, options.deadlineAt);
  let attempt = 0;
  const observe = (event: PublicationEvent["event"], code?: string): void => options.observe?.({ attempt, event, elapsedMs: monotonicMs() - started, ...(code ? { code } : {}) });
  const check = (): void => { if (options.signal?.aborted) fail("CANCELLED"); if (monotonicMs() >= end) fail("DEADLINE_EXCEEDED"); };
  try {
    if (dirname(source) !== dirname(destination)) fail("INVALID_REQUEST");
    check(); const sealed = options.validate(); check();
    for (attempt = 1; attempt <= PUBLICATION_LIMITS.attempts; attempt++) {
      check();
      if (attempt > 1) {
        if (entry(source) !== "directory" || entry(destination) === "unreadable") fail("UNCERTAIN");
        if (entry(destination) !== "absent") fail("CONFLICT");
        if (options.validate() !== sealed) fail("RECOVERY_REQUIRED");
      }
      check(); observe("attempt");
      const before = { source: entry(source), destination: entry(destination) };
      const diagnostic = () => ({ workerPid: process.pid, elapsedMs: monotonicMs() - started, before, after: { source: entry(source), destination: entry(destination) } });
      trace.run(`${prefix}.publish.guard`, () => assertPublicationTargetAbsent(destination), diagnostic);
      check();
      try { trace.run(`${prefix}.publish.rename`, () => (options.rename ?? renameSync)(source, destination), diagnostic); }
      catch (error) {
        if (entry(source) !== "directory" || entry(destination) === "unreadable") fail("UNCERTAIN");
        if (entry(destination) !== "absent") fail("CONFLICT");
        const failure = safeFailure(error);
        if (process.platform !== "win32" || failure.code !== "EBUSY" || failure.syscall !== "rename") throw error;
        observe("busy", failure.code);
        if (attempt === PUBLICATION_LIMITS.attempts) throw error;
        const wait = PUBLICATION_LIMITS.delays[attempt - 1]!;
        check(); if (monotonicMs() + wait >= end) fail("DEADLINE_EXCEEDED");
        try { await delay(wait, undefined, options.signal ? { signal: options.signal } : {}); }
        catch { check(); throw error; }
        continue;
      }
      options.afterRename?.();
      // A synchronous OS call cannot be interrupted by the JS deadline. If it
      // commits late, never report ordinary in-budget success or retry it.
      if (monotonicMs() >= end) { observe("published-late"); fail("UNCERTAIN"); }
      observe("published"); return;
    }
  } catch (error) { observe("terminal", safeFailure(error).code); throw error; }
}
