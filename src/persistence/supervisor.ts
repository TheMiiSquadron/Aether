import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { closeSync, openSync } from "node:fs";
import { fixtureRoot } from "./paths.js";
import { acquireFixtureLease } from "./lease.js";
import { CONTRACT_VERSION } from "../contracts/types.js";
import { isControlCommand, type ControlCommand, type ControlResult } from "../control/contracts.js";
import { FAULTS, isPortRequest, isReply, isRequest, monotonicMs, STORAGE_LIMITS, STORAGE_VERSION, StorageError, type Fault, type Operation, type Reply, type Scope, type Snapshot, type State, type Value, type WireRequest } from "./protocol.js";
import type { AuthenticatedCallerContext, DomainRecord, PersistencePort, PortResult } from "../ports.js";

export interface FixtureSession {
  readonly expiresAt: number;
  readonly context: AuthenticatedCallerContext;
  readonly port: PersistencePort;
  read(id: string): Promise<DomainRecord | null>;
  write(id: string, revision: number, data: Record<string, unknown>): Promise<DomainRecord>;
  attach(id: string, revision: number, content: string): Promise<DomainRecord>;
  readFile(id: string): Promise<{ content: string } | null>;
}
export interface PersistenceHarness {
  readonly state: State;
  readonly alive: boolean;
  session(owner?: "initial" | "synthetic", assistant?: "selene" | "synthetic", ttlMs?: number): Promise<FixtureSession>;
  admin(command: ControlCommand): Promise<ControlResult>;
  backup(options?: { signal?: AbortSignal }): Promise<Snapshot>;
  restore(backupId: string, options?: { signal?: AbortSignal }): Promise<Snapshot>;
  close(): Promise<void>;
}
const mutates = (op: Operation): boolean => ["initialize", "scope", "write", "attach", "backup", "restore", "control"].includes(op);

/** Explicit private synthetic-fixture composition. Never accepts an HTTP caller.
 * Session acquisition is privileged fixture control, not a production auth mechanism. */
export async function createPersistenceHarness(options: { root: string; fault?: Fault; recoverStaleLease?: boolean; publisher?: "rename" | "commit-record" }): Promise<PersistenceHarness> {
  const root = fixtureRoot(options.root), fault = options.fault ?? "none";
  if (!FAULTS.includes(fault)) throw new StorageError("INVALID_REQUEST");
  if (options.publisher !== undefined && !["rename", "commit-record"].includes(options.publisher)) throw new StorageError("INVALID_REQUEST");
  const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const runtime = join(workspace, ".tools/node-v26.13.1-win-x64/node.exe");
  if (process.version !== "v26.13.1" || process.execPath.toLowerCase() !== runtime.toLowerCase()) throw new StorageError("INCOMPATIBLE");
  const env = { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PATH: dirname(runtime), TEMP: join(workspace, ".cache/tmp"), TMP: join(workspace, ".cache/tmp"), NODE_COMPILE_CACHE: join(workspace, ".cache/node-compile") };
  const lease = acquireFixtureLease(root, options.recoverStaleLease === true);
  const releaseLease = (): void => lease.release();
  const diagnosticFd = openSync(resolve(workspace, process.env.AETHER_EVIDENCE_DIRECTORY ? join(process.env.AETHER_EVIDENCE_DIRECTORY,"worker-diagnostics.jsonl") : process.env.AETHER_QUALIFY_M1 === "1" ? ".evidence/m1-b/m0-regression/worker-diagnostics.jsonl" : process.env.AETHER_QUALIFY_FINAL === "1" ? ".evidence/m0-final/worker-diagnostics.jsonl" : process.env.AETHER_QUALIFY_COMMIT === "1" ? ".evidence/m0-e-commit-record/worker-diagnostics.jsonl" : process.env.AETHER_QUALIFY_PUBLICATION === "1" ? ".evidence/m0-e-publisher-recovery/worker-diagnostics.jsonl" : ".evidence/m0-e/worker-diagnostics.jsonl"), "a");
  let child: ReturnType<typeof fork>;
  try {
    child = fork(fileURLToPath(new URL("./worker.js", import.meta.url)), [root, fault, options.publisher ?? "commit-record"], { execPath: runtime, execArgv: [], env, windowsHide: true, stdio: ["ignore", "ignore", diagnosticFd, "ipc"], serialization: "json" });
  } catch { releaseLease(); throw new StorageError("UNAVAILABLE"); }
  finally { closeSync(diagnosticFd); }
  let alive = true, stopping = false;
  let closing: Promise<void> | undefined;
  interface Pending { operation: Operation; resolve: (reply: Reply) => void; reject: (error: StorageError) => void; timer: ReturnType<typeof setTimeout>; cleanup: () => void; cancel?: () => void; acknowledge?: () => void }
  const pending = new Map<string, Pending>();
  let didExit: () => void = () => undefined;
  const exited = new Promise<void>(resolve => { didExit = resolve; });
  const rejectPending = (): void => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.cleanup(); p.reject(new StorageError(mutates(p.operation) ? "UNCERTAIN" : "UNAVAILABLE")); }
    pending.clear();
  };
  child.once("exit", () => { alive = false; rejectPending(); releaseLease(); didExit(); });
  child.once("error", () => {
    alive = false; rejectPending();
    if (child.pid === undefined) { releaseLease(); didExit(); }
    else child.kill();
  });
  try { if (child.pid === undefined) throw new StorageError("UNAVAILABLE"); lease.bind(child.pid); }
  catch (error) { child.kill(); await exited; throw error; }
  child.on("message", (value: unknown) => {
    if (!isReply(value)) { rejectPending(); child.kill(); return; }
    const p = pending.get(value.requestId);
    if (!p || value.operation !== p.operation) { rejectPending(); child.kill(); return; }
    clearTimeout(p.timer); p.cleanup(); pending.delete(value.requestId);
    if (value.ok) p.acknowledge?.();
    p.resolve(value);
  });
  async function request(operation: Operation, payload: Record<string, unknown>, signal?: AbortSignal): Promise<Value> {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new StorageError("INVALID_REQUEST");
    if (signal?.aborted) throw new StorageError("CANCELLED");
    if (!alive || (stopping && operation !== "close") || !child.connected) throw new StorageError("UNAVAILABLE");
    if (pending.size >= STORAGE_LIMITS.pending) throw new StorageError("UNAVAILABLE");
    const message: WireRequest = { contractVersion: STORAGE_VERSION, requestId: randomUUID(), operation, payload, deadlineAt: monotonicMs() + STORAGE_LIMITS.ipcMs, ...(["backup", "restore"].includes(operation) ? { cancellationKey: randomUUID() } : {}) };
    if (!isRequest(message)) throw new StorageError("INVALID_REQUEST");
    const reply = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => { rejectPending(); child.kill(); }, STORAGE_LIMITS.ipcMs);
      const cancel = (): void => {
        if (message.cancellationKey && alive && child.connected) child.send({ contractVersion: STORAGE_VERSION, kind: "publication.cancel", targetRequestId: message.requestId, cancellationKey: message.cancellationKey }, error => { if (error) { rejectPending(); child.kill(); } });
      };
      const cleanup = (): void => signal?.removeEventListener("abort", cancel);
      const acknowledge = (): void => { child.send({ contractVersion: STORAGE_VERSION, kind: "publication.ack", targetRequestId: message.requestId, cancellationKey: message.cancellationKey }, error => { if (error) { rejectPending(); child.kill(); } }); };
      pending.set(message.requestId, { operation, resolve, reject, timer, cleanup, ...(message.cancellationKey ? { cancel, acknowledge } : {}) });
      signal?.addEventListener("abort", cancel, { once: true });
      child.send(message, error => { if (error) { rejectPending(); child.kill(); } });
      if (signal?.aborted) cancel();
    });
    if (!reply.ok) throw new StorageError(reply.code);
    return reply.value;
  }
  async function stop(): Promise<void> {
    if (closing) return closing;
    closing = (async () => {
      stopping = true;
      for (const p of pending.values()) p.cancel?.();
      const timer = setTimeout(() => { child.kill(); }, 1000);
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        const shutdown = async (): Promise<void> => {
          if (alive) { try { await request("close", {}); } catch { child.kill(); } }
          await exited;
        };
        await Promise.race([shutdown(), new Promise<never>((_resolve, reject) => { deadline = setTimeout(() => reject(new StorageError("UNCERTAIN")), 2000); })]);
      } finally { clearTimeout(timer); if (deadline) clearTimeout(deadline); }
    })();
    return closing;
  }
  let state: State;
  try { state = await request("initialize", {}) as State; }
  catch (error) { await stop(); throw error; }
  async function admin(command: ControlCommand): Promise<ControlResult> {
    if (!isControlCommand(command)) throw new StorageError("INVALID_REQUEST");
    return await request("control", command as unknown as Record<string, unknown>) as ControlResult;
  }
  async function session(owner: "initial" | "synthetic" = "initial", assistant: "selene" | "synthetic" = "selene", ttlMs = 60_000): Promise<FixtureSession> {
    const scope = await request("scope", { owner, assistant, ttlMs }) as Scope;
    const context: AuthenticatedCallerContext = Object.freeze({ installationId: scope.installationId, ownerId: scope.ownerId, assistantId: scope.assistantId, sessionId: scope.token, taskId: scope.taskId });
    const read = async (id: string): Promise<DomainRecord | null> => await request("read", { token: scope.token, recordId: id }) as DomainRecord | null;
    const write = async (id: string, revision: number, data: Record<string, unknown>): Promise<DomainRecord> => await request("write", { token: scope.token, record: { id, revision, data } }) as DomainRecord;
    const matchingContext = (candidate: AuthenticatedCallerContext): boolean => candidate !== null && typeof candidate === "object" && Object.keys(context).every(key => candidate[key as keyof AuthenticatedCallerContext] === context[key as keyof AuthenticatedCallerContext]) && Object.keys(candidate).length === 5;
    const portResult = async (run: () => Promise<DomainRecord | null>): Promise<PortResult<DomainRecord>> => {
      try { const value = await run(); return value === null ? { ok: false, code: "UNAVAILABLE" } : { ok: true, value }; }
      catch (error) {
        const code = error instanceof StorageError && ["UNAUTHORIZED", "CONFLICT", "UNCERTAIN", "UNAVAILABLE"].includes(error.code) ? error.code as "UNAUTHORIZED" | "CONFLICT" | "UNCERTAIN" | "UNAVAILABLE" : "FAILED";
        return { ok: false, code };
      }
    };
    const port: PersistencePort = Object.freeze({
      contractVersion: CONTRACT_VERSION,
      read: async (input: Parameters<PersistencePort["read"]>[0]): Promise<PortResult<DomainRecord>> => {
        if (!isPortRequest(input, "read") || !matchingContext(input.context)) { await admin({ kind: "audit.invalid", operation: "read" }); return { ok: false, code: "UNAUTHORIZED" }; }
        return portResult(() => read(input.payload.recordId));
      },
      write: async (input: Parameters<PersistencePort["write"]>[0]): Promise<PortResult<DomainRecord>> => {
        if (!isPortRequest(input, "write") || !matchingContext(input.context)) { await admin({ kind: "audit.invalid", operation: "write" }); return { ok: false, code: "UNAUTHORIZED" }; }
        if (input.payload.record.file !== undefined) return { ok: false, code: "FAILED" };
        return portResult(() => write(input.payload.record.id, input.payload.record.revision, { ...input.payload.record.data }));
      },
    });
    return Object.freeze({ context, expiresAt: scope.expiresAt, port, read, write,
      attach: async (id: string, revision: number, content: string): Promise<DomainRecord> => await request("attach", { token: scope.token, recordId: id, revision, content }) as DomainRecord,
      readFile: async (id: string): Promise<{ content: string } | null> => await request("readFile", { token: scope.token, recordId: id }) as { content: string } | null,
    });
  }
  return Object.freeze({ state: Object.freeze(state), get alive() { return alive; }, session, admin,
    backup: async (options?: { signal?: AbortSignal }): Promise<Snapshot> => await request("backup", {}, options?.signal) as Snapshot,
    restore: async (backupId: string, options?: { signal?: AbortSignal }): Promise<Snapshot> => await request("restore", { backupId }, options?.signal) as Snapshot,
    close: stop,
  });
}
