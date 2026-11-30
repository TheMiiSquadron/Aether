import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { fail } from "./protocol.js";

export function fixtureRoot(input: string, profile: "m0-c" | "m1-c" = "m0-c"): string {
  const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const root = resolve(input);
  const allowed = join(workspace, ".fixtures");
  const suffix = relative(allowed, root);
  if (isAbsolute(suffix) || suffix.includes(sep) || !suffix.startsWith(profile + "-") ||
      !/^[A-Za-z0-9-]+$/.test(suffix.slice(profile.length + 1))) fail("INVALID_REQUEST");
  // Existing parents/root must be ordinary directories, never redirections.
  for (const part of [workspace, allowed, root]) {
    const stat = lstatSync(part);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(part).toLowerCase() !== part.toLowerCase()) fail("INVALID_REQUEST");
  }
  return root;
}
export function childPath(root: string, ...parts: string[]): string {
  let current = root;
  for (const part of parts) {
    if (!/^[A-Za-z0-9.-]+$/.test(part) || part === "." || part === "..") fail("INVALID_REQUEST");
    current = join(current, part);
    if (existsSync(current)) {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) fail("INVALID_REQUEST");
    }
  }
  return current;
}
export function directory(root: string, name: string): string {
  const path = childPath(root, name);
  if (!existsSync(path)) mkdirSync(path);
  if (!lstatSync(path).isDirectory()) fail("INVALID_REQUEST");
  return path;
}
export type FileWriteStep = "open" | "write" | "flush" | "close";
export function durableNew(path: string, content: string | Buffer, run: <T>(step: FileWriteStep, action: () => T) => T = (_step, action) => action()): void {
  const fd = run("open", () => openSync(path, "wx"));
  try { run("write", () => writeFileSync(fd, content)); run("flush", () => fsyncSync(fd)); }
  finally { run("close", () => closeSync(fd)); }
}
export const sha256 = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");
export function boundedRead(path: string, maxBytes: number): Buffer {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maxBytes) fail("RECOVERY_REQUIRED");
  return readFileSync(path);
}
/** Trusted single-publisher fixture guard. Never replace an existing entry,
 * including a file or dangling link; this is not hostile-race OS containment. */
export function assertPublicationTargetAbsent(path: string): void {
  try { lstatSync(path); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  fail("CONFLICT");
}
