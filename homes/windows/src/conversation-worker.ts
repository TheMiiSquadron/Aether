import { join } from "node:path";
import { lstatSync } from "node:fs";
import { openBoundConversationDatabase } from "../../../src/conversations/store.js";
import { executeConversationOperation, isConversationOperation } from "../../../src/conversations/link.js";
import { checkHelper, credentialRevision, guardedRoot, loadCredentials, plain } from "./trust.js";
import { SafetyStore } from "./safety-store.js";

declare const __HELPER_SHA__: string;
declare const __SQLITE_SHA__: string;
const root = guardedRoot(process.argv[2] ?? "");
const helper = join(__dirname, "aether-local.exe");
const native = join(__dirname, "conversation-sqlite.node");
if (!process.send || !process.argv[2]) process.exit(2);
checkHelper(helper, __HELPER_SHA__);
checkHelper(native, __SQLITE_SHA__);
const data = guardedRoot(join(root, "data"));
if (!lstatSync(data).isDirectory()) process.exit(2);
const credentials = loadCredentials(root, helper);
const safety = new SafetyStore(root, helper, undefined, false);
let store: ReturnType<typeof openBoundConversationDatabase> | undefined;
function current(trust: string) {
  if (credentialRevision(root, helper) !== trust || loadCredentials(root, helper).revoked) throw Error("AUTHORIZATION_DENIED");
  const { state } = safety.read();
  if (state.ownerId !== credentials.ownerId || state.installationId !== credentials.installationId ||
      state.locked || state.stopped) throw Error("AUTHORIZATION_DENIED");
}
function exit() {
  try { store?.close(); } catch { process.exit(2); }
  process.exit(0);
}
process.once("disconnect", exit);
process.on("message", (value: unknown) => {
  if (!plain(value)) return;
  if (value.close === true) exit();
  const { operation, payload, deadline, trust } = value;
  try {
    if (typeof operation !== "string" || !isConversationOperation(operation) ||
        !plain(payload) || typeof deadline !== "number" || !Number.isSafeInteger(deadline) ||
        typeof trust !== "string" || !/^[a-f0-9]{64}$/.test(trust)) throw Error("INVALID_REQUEST");
    if (Date.now() >= deadline) throw Error("COMMAND_DEADLINE_NOT_SUBMITTED");
    current(trust);
    store ??= openBoundConversationDatabase(data, {
      installationId: credentials.installationId, ownerId: credentials.ownerId, assistantId: credentials.assistantId,
    }, native);
    current(trust);
    if (Date.now() >= deadline) throw Error("COMMAND_DEADLINE_NOT_SUBMITTED");
    const result = executeConversationOperation(store, {
      installationId: credentials.installationId, id: credentials.ownerId, role: "user",
    }, operation, payload);
    process.send!({ ok: true, result });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.send!({ ok: false, error: /^[A-Z_]{3,64}$/.test(code) ? code : "CONVERSATION_STORAGE_UNAVAILABLE" });
  }
});
