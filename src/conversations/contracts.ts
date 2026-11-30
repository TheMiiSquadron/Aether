export const CONVERSATION_CONTRACT_VERSION = "1.0.0";
export const CONVERSATION_LIMITS = Object.freeze({
  titleBytes: 256, textBytes: 32 * 1024, pageItems: 100, pageBytes: 48 * 1024, responseCheckpoints: 256,
});

export type ParticipantRole = "user" | "assistant";
export type ConversationLifecycle = "active" | "archived" | "trashed";
export type MessageState = "complete" | "incomplete" | "failed";
export type RunState = "accepted" | "queued" | "running" | "cancel-requested" |
  "completed" | "incomplete" | "failed" | "uncertain";
export type SyntheticTerminalState = "completed" | "incomplete" | "failed" | "uncertain";
export type RunTerminalReason = "confirmed-completion" | "confirmed-incomplete" | "generation-failed" |
  "outcome-unknown" | "process-interruption" | "legacy-unrecorded";

export interface ConversationIdentity {
  installationId: string;
  ownerId: string;
  assistantId: string;
}
export interface Participant {
  id: string;
  role: ParticipantRole;
}
export interface Conversation {
  id: string;
  ownerId: string;
  title: string;
  revision: number;
  lifecycle: ConversationLifecycle;
  pinned: boolean;
  contextEpoch: number;
}
export interface ConversationListEntry extends Conversation {
  hasDraft: boolean;
  assistantId: string;
}
export interface ConversationSummary extends ConversationListEntry {
  activity: number;
}
export interface Message {
  id: string;
  sequence: number;
  authorId: string;
  role: ParticipantRole;
  state: MessageState;
  text: string;
  runId: string;
}
export interface Draft {
  revision: number;
  /** Null is a cleared draft. Its revision remains as a stale-write fence. */
  text: string | null;
}
export interface ProviderBinding {
  provider: string;
  model: string;
  instance: string;
}
export interface GenerationRun {
  id: string;
  conversationId: string;
  inputMessageId: string;
  contextEpoch: number;
  revision: number;
  state: RunState;
  provider: ProviderBinding | null;
  terminalReason: RunTerminalReason | null;
}

/** Derived by a trusted boundary, never accepted from renderer or wire input.
 * This storage stage grants no assistant or background transcript access. */
export interface ConversationPrincipal {
  installationId: string;
  id: string;
  role: ParticipantRole;
}
export interface SendAcceptance {
  conversationId: string;
  /** Client identity must be bound by the trusted caller before transport exposure. */
  clientId: string;
  idempotencyKey: string;
  text: string;
  submittedDraftRevision?: number;
}
export interface AcceptedSend {
  message: Message;
  run: GenerationRun;
}
export type SendResolution = { state: "not-found" } | { state: "accepted"; acceptance: AcceptedSend };
export interface ResponseProgress {
  run: GenerationRun;
  message: Message | null;
  checkpoints: number;
}
export interface ConversationPage<T, Cursor> {
  items: T[];
  next: Cursor | null;
}
export type ConversationFault = "INVALID_REQUEST" | "DENIED" | "NOT_FOUND" | "CONFLICT" |
  "INCOMPATIBLE" | "RECOVERY_REQUIRED";
export function conversationFault(code: ConversationFault): never {
  throw Object.assign(new Error(code), { code });
}
export const isConversationId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function validateText(value: unknown, bytes: number, allowEmpty = false): asserts value is string {
  if (typeof value !== "string" || value.includes("\0") ||
      (!allowEmpty && !value.trim()) || Buffer.byteLength(value) > bytes ||
      Buffer.from(value, "utf8").toString("utf8") !== value) conversationFault("INVALID_REQUEST");
}
export function validateRevision(value: number, minimum = 1): void {
  if (!Number.isSafeInteger(value) || value < minimum) conversationFault("INVALID_REQUEST");
}
