import { existsSync, closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { boundedRead, childPath, durableNew } from "./paths.js";
import { StorageError } from "./protocol.js";

const absent = (pid: number): boolean => {
  try { process.kill(pid, 0); return false; }
  catch (error) { return error !== null && typeof error === "object" && "code" in error && error.code === "ESRCH"; }
};
/** Structured private fixture lease; unknown/legacy/corrupt leases never auto-clear. */
export function acquireFixtureLease(root: string, recoverStale: boolean) {
  const path = childPath(root, ".persistence.lock");
  if (existsSync(path)) {
    if (!recoverStale) throw new StorageError("UNAVAILABLE");
    const old = boundedRead(path, 256).toString("utf8");
    let record: unknown;
    try { record = JSON.parse(old) as unknown; } catch { throw new StorageError("UNAVAILABLE"); }
    if (!record || typeof record !== "object" || Object.keys(record).sort().join(",") !== "childPid,format,nonce,parentPid" || !("format" in record) || record.format !== 1 || !("nonce" in record) || typeof record.nonce !== "string" || !/^[0-9a-f-]{36}$/.test(record.nonce) || !("parentPid" in record) || !Number.isSafeInteger(record.parentPid) || Number(record.parentPid) < 1 || !("childPid" in record) || (record.childPid !== null && (!Number.isSafeInteger(record.childPid) || Number(record.childPid) < 1))) throw new StorageError("UNAVAILABLE");
    if (!absent(Number(record.parentPid)) || (record.childPid !== null && !absent(Number(record.childPid)))) throw new StorageError("UNAVAILABLE");
    if (readFileSync(path, "utf8") !== old) throw new StorageError("UNAVAILABLE");
    // A null childPid cannot have received initialize: bind() is flushed first.
    unlinkSync(path);
  }
  const record = { format: 1, nonce: randomUUID(), parentPid: process.pid, childPid: null as number | null };
  let expected = JSON.stringify(record);
  try { durableNew(path, expected); } catch { throw new StorageError("UNAVAILABLE"); }
  return {
    bind(pid: number): void {
      if (boundedRead(childPath(root, ".persistence.lock"), 256).toString("utf8") !== expected) throw new StorageError("UNAVAILABLE");
      record.childPid = pid;
      const next = JSON.stringify(record), fd = openSync(path, "r+");
      try { ftruncateSync(fd, 0); writeSync(fd, next, 0, "utf8"); fsyncSync(fd); expected = next; } finally { closeSync(fd); }
    },
    release(): void {
      if (existsSync(path) && boundedRead(childPath(root, ".persistence.lock"), 256).toString("utf8") === expected) unlinkSync(path);
    },
  };
}
