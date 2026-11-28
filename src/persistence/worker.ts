import { randomUUID } from "node:crypto";
import { openFixtureStore } from "./store.js";
import { FAULTS, isReply, isRequest, STORAGE_VERSION, StorageError, type Fault, type Operation, type Reply, type WireRequest } from "./protocol.js";

// Child entry point only. No listener, SQL proxy, arbitrary path or executable API.
const root = process.argv[2];
const configuredFault = process.argv[3] ?? "none";
if (!process.send || !root || !FAULTS.includes(configuredFault as Fault)) process.exit(2);
const fault = configuredFault as Fault;
let store: ReturnType<typeof openFixtureStore> | undefined;
let queue = Promise.resolve();
let queued = 0;
function send(reply: Reply, close = false): void {
  if (!isReply(reply)) process.exit(3);
  process.send?.(reply, error => {
    if (error) process.exit(4);
    if (close) { process.disconnect?.(); }
  });
}
process.on("message", (input: unknown) => {
  if (++queued > 16) process.exit(5);
  queue = queue.then(async () => {
    try {
      if (!isRequest(input)) {
        // No unchecked input reflected in error envelope.
        send({ contractVersion: STORAGE_VERSION, requestId: randomUUID(), operation: "initialize", ok: false, code: "INVALID_REQUEST" });
        return;
      }
      const request: WireRequest = input;
      const base = { contractVersion: STORAGE_VERSION, requestId: request.requestId, operation: request.operation as Operation };
      try {
        if (!store) {
          if (request.operation !== "initialize") throw new StorageError("UNAVAILABLE");
          store = openFixtureStore(root, fault);
        }
        if (fault === "close-hang" && request.operation === "close") await new Promise<void>(() => undefined);
        const value = await store.handle(request);
        if (fault === "invalid-reply" && request.operation === "read") {
          process.send?.({ ...base, ok: true, value: { unchecked: "synthetic" } }); return;
        }
        send({ ...base, ok: true, value }, request.operation === "close");
      } catch (error) {
        if (!(error instanceof StorageError)) {
          const candidate: unknown = error && typeof error === "object" && "code" in error ? error.code : undefined;
          const code = typeof candidate === "string" && /^(E[A-Z_]{1,40}|SQLITE_[A-Z_]{1,40})$/.test(candidate) ? candidate : "UNCLASSIFIED";
          const name = error instanceof Error && ["Error", "SqliteError", "TypeError", "RangeError", "SyntaxError"].includes(error.name) ? error.name : "Unknown";
          // Bounded synthetic-fixture diagnostics, never raw errors/messages/paths/data.
          process.stderr.write(JSON.stringify({ at: new Date().toISOString(), operation: request.operation, name, code }) + "\n");
        }
        send({ ...base, ok: false, code: error instanceof StorageError ? error.code : "FAILED" });
      }
    } finally { queued--; }
  }).catch(() => { process.exit(6); });
});
process.on("disconnect", () => { store?.close(); process.exit(0); });
