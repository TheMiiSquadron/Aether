import { TextDecoder } from "node:util";
import { CONVERSATION_LIMITS, conversationFault, isConversationId, validateRevision, validateText,
  type ConversationPrincipal, type Message } from "./contracts.js";
import type { openBoundConversationDatabase } from "./store.js";

const operations = [
  "conversation.create", "conversation.open", "conversation.rename", "conversation.list", "conversation.search",
  "conversation.pin", "conversation.unpin", "conversation.archive", "conversation.unarchive", "conversation.delete",
  "conversation.draft.read", "conversation.draft.save", "conversation.draft.create", "conversation.history", "conversation.sidebar",
] as const;
export type ConversationOperation = typeof operations[number];
const supported = new Set<string>(operations);
export const isConversationOperation = (name: string): name is ConversationOperation => supported.has(name);

export function encodeConversationText(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}
function decode(text: unknown): string {
  if (typeof text !== "string" || text.length > 4 * Math.ceil(CONVERSATION_LIMITS.textBytes / 3) ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) conversationFault("INVALID_REQUEST");
  const bytes = Buffer.from(text, "base64");
  if (bytes.length > CONVERSATION_LIMITS.textBytes || bytes.toString("base64") !== text) conversationFault("INVALID_REQUEST");
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return conversationFault("INVALID_REQUEST"); }
}
function shape(payload: Record<string, unknown>, names: string[]): void {
  if (Object.keys(payload).length !== names.length || !names.every(name => Object.hasOwn(payload, name))) conversationFault("INVALID_REQUEST");
}
function uuid(value: unknown): string {
  return isConversationId(value) ? value : conversationFault("INVALID_REQUEST");
}
function revision(value: unknown, minimum = 1): number {
  if (typeof value !== "number") return conversationFault("INVALID_REQUEST");
  validateRevision(value, minimum);
  return value;
}
function searchParameters(p: Record<string, unknown>) {
  if (typeof p.includeArchived !== "boolean") return conversationFault("INVALID_REQUEST");
  return { after: p.after === null ? null : uuid(p.after), limit: revision(p.limit), includeArchived: p.includeArchived };
}
const wireDraft = (draft: { revision: number; text: string | null }) => ({
  revision: draft.revision, textBase64: draft.text === null ? null : encodeConversationText(draft.text),
});
const wireMessage = ({ text, ...metadata }: Message) => ({ ...metadata, textBase64: encodeConversationText(text) });

/** Exact encoded result budget. The remaining 4 KiB cover the enclosing Link frame and transport metadata. */
const resultBudget = 60 * 1024;
function history(store: ReturnType<typeof openBoundConversationDatabase>, principal: ConversationPrincipal,
  conversationId: string, after: number, limit: number) {
  const page = store.messages(principal, conversationId, after, limit);
  const items: ReturnType<typeof wireMessage>[] = [];
  let used = 64; // Covers the result object, field names, cursor, and delimiters.
  for (const message of page.items) {
    const row = wireMessage(message);
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (used + size > resultBudget) {
      if (items.length === 0) conversationFault("RECOVERY_REQUIRED");
      return { items, next: items.at(-1)!.sequence };
    }
    items.push(row);
    used += size;
  }
  return { items, next: page.next };
}

export function executeConversationOperation(store: ReturnType<typeof openBoundConversationDatabase>,
  principal: ConversationPrincipal, operation: ConversationOperation, p: Record<string, unknown>): object {
  switch (operation) {
    case "conversation.sidebar":
      shape(p, ["before", "limit"]); return store.sidebar(principal, p.before === null ? null : revision(p.before), revision(p.limit));
    case "conversation.draft.create": {
      shape(p, ["textBase64"]);
      const created = store.createDraft(principal, decode(p.textBase64));
      return { conversation: created.conversation, draft: wireDraft(created.draft) };
    }
    case "conversation.create":
      shape(p, ["title"]); validateText(p.title, CONVERSATION_LIMITS.titleBytes);
      return store.create(principal, p.title);
    case "conversation.open":
      shape(p, ["conversationId"]); return store.open(principal, uuid(p.conversationId));
    case "conversation.rename":
      shape(p, ["conversationId", "revision", "title"]); validateText(p.title, CONVERSATION_LIMITS.titleBytes);
      return store.rename(principal, uuid(p.conversationId), revision(p.revision), p.title);
    case "conversation.pin": case "conversation.unpin": case "conversation.archive":
    case "conversation.unarchive": case "conversation.delete": {
      shape(p, ["conversationId", "revision"]);
      const action = operation.split(".")[1] as "pin" | "unpin" | "archive" | "unarchive" | "delete";
      return store.organize(principal, uuid(p.conversationId), revision(p.revision), action);
    }
    case "conversation.list": case "conversation.search": {
      shape(p, operation === "conversation.search" ? ["after", "limit", "includeArchived", "query"] : ["after", "limit", "includeArchived"]);
      const { after, limit, includeArchived } = searchParameters(p);
      let query: string | null = null;
      if (operation === "conversation.search") { validateText(p.query, CONVERSATION_LIMITS.titleBytes); query = p.query; }
      return store.list(principal, after, limit, includeArchived, query);
    }
    case "conversation.draft.read":
      shape(p, ["conversationId"]); return wireDraft(store.readDraft(principal, uuid(p.conversationId)));
    case "conversation.draft.save":
      shape(p, ["conversationId", "revision", "textBase64"]);
      return wireDraft(store.saveDraft(principal, uuid(p.conversationId), revision(p.revision, 0),
        p.textBase64 === null ? null : decode(p.textBase64)));
    case "conversation.history":
      shape(p, ["conversationId", "after", "limit"]);
      return history(store, principal, uuid(p.conversationId), revision(p.after, 0), revision(p.limit));
  }
}
