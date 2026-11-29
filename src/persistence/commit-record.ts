import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setImmediate as yieldControl } from "node:timers/promises";
import { boundedRead, childPath, durableNew, sha256 } from "./paths.js";
import { fail, isManifest, monotonicMs, type Manifest } from "./protocol.js";
import { PUBLICATION_LIMITS, sealSnapshot, type PublicationControl } from "./publication.js";

export interface CommitRecord {
  formatVersion: "1.0.0"; kind: "backup" | "restore"; publicationId: string;
  requestId: string; object: string; installationId: string; manifestHash: string;
  activation: "restricted";
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function commitNames(folder: string, id: string) {
  if (!uuid.test(id)) fail("INVALID_REQUEST");
  // Validate ancestors; final record is the ONLY permitted two-link file.
  childPath(dirname(folder), basename(folder));
  return { final: join(folder, `${id}.commit.json`), temporary: join(folder, `${id}.commit.tmp`), object: childPath(folder, `${id}.object`) };
}
function recordBytes(path: string): { bytes: Buffer; identity: string; links: number } {
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.size > 4096n || before.nlink < 1n || before.nlink > 2n) fail("RECOVERY_REQUIRED");
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (before.dev !== stat.dev || before.ino !== stat.ino || stat.size > 4096n || stat.nlink < 1n || stat.nlink > 2n) fail("RECOVERY_REQUIRED");
    const bytes = readFileSync(fd);
    if (bytes.length > 4096) fail("RECOVERY_REQUIRED");
    return { bytes, identity: `${stat.dev}:${stat.ino}`, links: Number(stat.nlink) };
  } finally { closeSync(fd); }
}
export function readCommit(folder: string, id: string, kind: CommitRecord["kind"], manifest?: Manifest): CommitRecord {
  const paths = commitNames(folder, id), file = recordBytes(paths.final);
  if (file.links === 2) {
    const temp = recordBytes(paths.temporary);
    if (temp.identity !== file.identity || !temp.bytes.equals(file.bytes)) fail("RECOVERY_REQUIRED");
  }
  let record: CommitRecord;
  try { record = JSON.parse(file.bytes.toString("utf8")) as CommitRecord; } catch { fail("RECOVERY_REQUIRED"); }
  if (!record || typeof record !== "object" || Array.isArray(record) ||
      Object.keys(record).sort().join() !== "activation,formatVersion,installationId,kind,manifestHash,object,publicationId,requestId" ||
      record.formatVersion !== "1.0.0" || record.kind !== kind || record.publicationId !== id ||
      record.object !== `${id}.object` || !uuid.test(record.requestId) || !uuid.test(record.installationId) ||
      !/^[0-9a-f]{64}$/.test(record.manifestHash) || record.activation !== "restricted") fail("RECOVERY_REQUIRED");
  if (manifest && (record.manifestHash !== sha256(JSON.stringify(manifest)) || record.installationId !== manifest.installationId || (kind === "backup" && manifest.backupId !== id))) fail("RECOVERY_REQUIRED");
  return record;
}
export function publishedSnapshot(folder: string, id: string, kind: CommitRecord["kind"]): { source: string; manifest: Manifest } {
  const paths = commitNames(folder, id);
  let committed = false;
  try { lstatSync(paths.final); committed = true; }
  catch (error) { if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error; }
  if (committed) readCommit(folder, id, kind);
  // Never downgrade an incomplete/new-format object to a legacy interpretation.
  else if (existsSync(paths.object) || existsSync(paths.temporary)) fail("RECOVERY_REQUIRED");
  const legacy = childPath(folder, `${id}.${kind === "backup" ? "complete" : "review"}`);
  if (committed && existsSync(legacy)) fail("CONFLICT");
  const source = committed ? paths.object : legacy;
  let manifest: unknown;
  try { manifest = JSON.parse(boundedRead(childPath(source, "manifest.json"), 16384).toString("utf8")) as unknown; }
  catch { fail("RECOVERY_REQUIRED"); }
  if (!isManifest(manifest) || (kind === "backup" && manifest.backupId !== id)) fail("INCOMPATIBLE");
  if (committed) readCommit(folder, id, kind, manifest);
  sealSnapshot(source, manifest);
  return { source, manifest };
}
/** Flush file contents. This does NOT claim parent-directory/power-loss durability. */
export function flushSnapshotDatabase(path: string): void {
  const fd = openSync(path, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export interface CommitOptions extends PublicationControl {
  requestId: string;
  beforeLink?: () => Promise<void>;
  link?: (source: string, destination: string) => void;
  afterLink?: () => void;
  cleanup?: (path: string) => void;
  observe?: (event: "published" | "cleanup-retained", elapsedMs: number) => void;
}
/** One no-replace link attempt; no inferred transient EPERM or copy fallback.
 * Filesystem metadata durability remains a separately unqualified property. */
export async function publishCommit(object: string, id: string, manifest: Manifest, kind: CommitRecord["kind"], options: CommitOptions): Promise<void> {
  const started = monotonicMs(), end = Math.min(options.deadlineAt, started + PUBLICATION_LIMITS.budgetMs);
  const check = (): void => { if (options.signal?.aborted) fail("CANCELLED"); if (monotonicMs() >= end) fail("DEADLINE_EXCEEDED"); };
  const paths = commitNames(dirname(object), id);
  if (object !== paths.object || !uuid.test(options.requestId)) fail("INVALID_REQUEST");
  check(); const sealed = sealSnapshot(object, manifest); check();
  const record: CommitRecord = { formatVersion: "1.0.0", kind, publicationId: id, requestId: options.requestId, object: `${id}.object`, installationId: manifest.installationId, manifestHash: sha256(JSON.stringify(manifest)), activation: "restricted" };
  const text = JSON.stringify(record);
  durableNew(paths.temporary, text);
  const prepared = recordBytes(paths.temporary);
  await yieldControl();
  await options.beforeLink?.();
  check();
  if (sealSnapshot(object, manifest) !== sealed || recordBytes(paths.temporary).identity !== prepared.identity || recordBytes(paths.temporary).bytes.toString("utf8") !== text) fail("RECOVERY_REQUIRED");
  check();
  try { (options.link ?? linkSync)(paths.temporary, paths.final); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") fail("CONFLICT");
    // A final entry after an unsuccessful call cannot safely be treated as an abort.
    try { lstatSync(paths.final); } catch (inspection) {
      if (inspection && typeof inspection === "object" && "code" in inspection && inspection.code === "ENOENT") throw error;
    }
    fail("UNCERTAIN");
  }
  try {
    options.afterLink?.();
    const final = recordBytes(paths.final);
    if (final.identity !== prepared.identity || final.bytes.toString("utf8") !== text) fail("UNCERTAIN");
    readCommit(dirname(object), id, kind, manifest);
    if (monotonicMs() >= end) fail("UNCERTAIN");
    options.observe?.("published", monotonicMs() - started);
  } catch { fail("UNCERTAIN"); }
  // Publication already happened. A cleanup failure cannot turn success into rollback.
  try {
    if (!existsSync(paths.temporary) || recordBytes(paths.temporary).identity !== prepared.identity) fail("RECOVERY_REQUIRED");
    (options.cleanup ?? unlinkSync)(paths.temporary);
  } catch { options.observe?.("cleanup-retained", monotonicMs() - started); }
  if (monotonicMs() >= end) fail("UNCERTAIN");
}
