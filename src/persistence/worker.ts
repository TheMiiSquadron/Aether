import { randomUUID } from "node:crypto";
import { openFixtureStore } from "./store.js";
import { FAULTS, isReply, isRequest, isPublicationCancellation, isPublicationAcknowledgement, monotonicMs, STORAGE_LIMITS, STORAGE_VERSION, StorageError, type Fault, type Operation, type Reply, type WireRequest } from "./protocol.js";
import { safeFailure } from "./diagnostics.js";

// Child entry point only. No listener, SQL proxy, arbitrary path or executable API.
const root = process.argv[2];
const configuredFault = process.argv[3] ?? "none";
const publisher = process.argv[4] ?? "commit-record";
if (publisher !== "rename" && publisher !== "commit-record") process.exit(2);
if (!process.send || !root || !FAULTS.includes(configuredFault as Fault)) process.exit(2);
const fault = configuredFault as Fault;
let store: ReturnType<typeof openFixtureStore> | undefined;
let queue = Promise.resolve();
let queued = 0;
const publications = new Map<string, { key: string; controller: AbortController }>();
const publicationIds = new Set<string>();
const acknowledgements = new Map<string, string>();
function send(reply: Reply, close = false): void {
  if (!isReply(reply)) process.exit(3);
  process.send?.(reply, error => {
    if (error) process.exit(4);
    if (close) { process.disconnect?.(); }
  });
}
process.on("message", (input: unknown) => {
  // No SQLite access here: validated cancellation must reach a waiting publisher
  // without joining (or interleaving database work with) its serialized queue.
  if (input && typeof input === "object" && "kind" in input) {
    if (isPublicationAcknowledgement(input)) {
      if (acknowledgements.get(input.targetRequestId) === input.cancellationKey) {
        try { store?.acknowledgePublication(input.targetRequestId); acknowledgements.delete(input.targetRequestId); }
        catch { process.stderr.write('{"operation":"publication.ack","code":"RECOVERY_REQUIRED"}\n'); }
      }
    } else if (isPublicationCancellation(input)) {
      const target = publications.get(input.targetRequestId);
      if (target?.key === input.cancellationKey) target.controller.abort();
    } else process.stderr.write('{"operation":"publication.cancel","code":"INVALID_REQUEST"}\n');
    return;
  }
  if (++queued > 16) process.exit(5);
  const admitted = isRequest(input) ? input : undefined;
  const invalidDeadline = admitted !== undefined && admitted.deadlineAt > monotonicMs() + STORAGE_LIMITS.ipcMs;
  const repeatedPublication = admitted?.cancellationKey !== undefined && publicationIds.has(admitted.requestId);
  const publicationCapacity = admitted?.cancellationKey !== undefined && publicationIds.size >= 512;
  if (admitted?.cancellationKey && !repeatedPublication && !publicationCapacity && !invalidDeadline) {
    publicationIds.add(admitted.requestId);
    publications.set(admitted.requestId, { key: admitted.cancellationKey, controller: new AbortController() });
  }
  queue = queue.then(async () => {
    try {
      if (!isRequest(input)) {
        store?.auditInvalid();
        // No unchecked input reflected in error envelope.
        send({ contractVersion: STORAGE_VERSION, requestId: randomUUID(), operation: "initialize", ok: false, code: "INVALID_REQUEST" });
        return;
      }
      const request: WireRequest = input;
      const base = { contractVersion: STORAGE_VERSION, requestId: request.requestId, operation: request.operation as Operation };
      try {
        if (invalidDeadline) throw new StorageError("INVALID_REQUEST");
        if (repeatedPublication) throw new StorageError("CONFLICT");
        if (publicationCapacity) throw new StorageError("UNAVAILABLE");
        if (monotonicMs() >= request.deadlineAt) throw new StorageError("DEADLINE_EXCEEDED");
        const signal = publications.get(request.requestId)?.controller.signal;
        if (signal?.aborted) throw new StorageError("CANCELLED");
        if (!store) {
          if (request.operation !== "initialize") throw new StorageError("UNAVAILABLE");
          store = openFixtureStore(root, fault, publisher);
        }
        if (fault === "close-hang" && request.operation === "close") await new Promise<void>(() => undefined);
        if (fault === "publication-queue-deadline" && ["backup", "restore"].includes(request.operation)) await new Promise<void>(resolve => setTimeout(resolve, 5100));
        if (monotonicMs() >= request.deadlineAt) throw new StorageError("DEADLINE_EXCEEDED");
        const value = await store.handle(request, signal);
        if (request.cancellationKey) acknowledgements.set(request.requestId, request.cancellationKey);
        if (fault === "publication-before-ack" && ["backup", "restore"].includes(request.operation)) process.exit(87);
        const publication = store.publicationEvents();
        if (publication.length) process.stderr.write(JSON.stringify({ at: new Date().toISOString(), requestId: request.requestId, operation: request.operation, outcome: "completed", failures: store.diagnosticFailures(), publication }) + "\n");
        if (fault === "invalid-reply" && request.operation === "read") {
          process.send?.({ ...base, ok: true, value: { unchecked: "synthetic" } }); return;
        }
        send({ ...base, ok: true, value }, request.operation === "close");
      } catch (error) {
        const failures = store?.diagnosticFailures() ?? [];
        if (!(error instanceof StorageError) || failures.length > 0) {
          // Correlation is generated/validated. Failure phases/codes have fixed
          // source vocabulary; no raw messages, paths, payloads or credentials.
          process.stderr.write(JSON.stringify({ at: new Date().toISOString(), requestId: request.requestId, operation: request.operation, ...safeFailure(error), failures, publication: store?.publicationEvents() ?? [] }) + "\n");
        }
        send({ ...base, ok: false, code: error instanceof StorageError ? error.code : "FAILED" });
      }
    } finally { if (admitted && !repeatedPublication) publications.delete(admitted.requestId); queued--; }
  }).catch(() => { process.exit(6); });
});
process.on("disconnect", () => { store?.close(); process.exit(0); });
