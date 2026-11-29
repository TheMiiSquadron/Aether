import { Ajv } from "ajv";
import { isBoundedJson } from "../contracts/validation.js";
import type { DomainRecord, ManagedFileReference } from "../ports.js";
import { CONTRACT_VERSION } from "../contracts/types.js";
import { controlCommandSchema, controlResultSchema, type ControlResult } from "../control/contracts.js";

export const STORAGE_VERSION = "3.0.0" as const;
export const SCHEMA_VERSION = 3;
export const STORAGE_LIMITS = Object.freeze({ records: 16, files: 16, dataBytes: 1024, fileBytes: 1024, databaseBytes: 8_388_608, pending: 16, ipcMs: 5000 });
export const FAULTS = ["none", "record-before-commit", "record-after-commit", "record-rollback", "file-staged", "file-partial-write", "file-published", "migration-before-commit", "migration-v3-before-commit", "backup-before-publish", "restore-before-publish", "invalid-reply", "close-hang", "backup-flush-error", "backup-close-error", "backup-verify-error", "backup-publish-blocked", "restore-publish-blocked", "database-full", "publication-busy-twice", "publication-busy-persistent", "publication-permission-denied", "publication-changed", "publication-after-rename", "publication-before-ack", "publication-queue-deadline", "commit-before-link-wait", "commit-before-link-exit"] as const;
export type Fault = typeof FAULTS[number];
export interface Identities { installationId: string; ownerId: string; seleneId: string }
export interface Scope { token: string; installationId: string; ownerId: string; assistantId: string; taskId: string; expiresAt: number }
export interface State extends Identities { schemaVersion: 3; recoveryRequired: boolean; quarantined: number; pid: number; journalMode: "wal"; synchronous: 2; sqliteVersion: string }
export interface Snapshot { id: string; installationId: string; records: number; files: number; digest: string; activation: "restricted" }
export type Operation = "initialize" | "scope" | "read" | "write" | "attach" | "readFile" | "backup" | "restore" | "close" | "control";
export type StorageCode = "INVALID_REQUEST" | "INCOMPATIBLE" | "UNAUTHORIZED" | "CONFLICT" | "FAILED" | "UNCERTAIN" | "UNAVAILABLE" | "RECOVERY_REQUIRED" | "CANCELLED" | "DEADLINE_EXCEEDED";
export interface WireRequest { contractVersion: typeof STORAGE_VERSION; requestId: string; operation: Operation; payload: Record<string, unknown>; deadlineAt: number; cancellationKey?: string }
export interface PublicationCancellation { contractVersion: typeof STORAGE_VERSION; kind: "publication.cancel"; targetRequestId: string; cancellationKey: string }
export interface PublicationAcknowledgement { contractVersion: typeof STORAGE_VERSION; kind: "publication.ack"; targetRequestId: string; cancellationKey: string }
// Qualified same-machine Windows monotonic clock; never extended by wall-clock changes.
export const monotonicMs = (): number => Number(process.hrtime.bigint() / 1_000_000n);
export type Value = State | Scope | DomainRecord | { content: string } | Snapshot | ControlResult | null;
export type Reply = { contractVersion: typeof STORAGE_VERSION; requestId: string; operation: Operation; ok: true; value: Value }
  | { contractVersion: typeof STORAGE_VERSION; requestId: string; operation: Operation; ok: false; code: StorageCode };
export interface Manifest {
  formatVersion: "2.0.0"; schemaVersion: 3; backupId: string; installationId: string;
  status: "complete"; scope: "synthetic-fixtures-only"; activation: "restricted";
  database: { name: "store.sqlite"; sha256: string; size: number }; files: ManagedFileReference[];
}

export const uuid = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" } as const;
const hash = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
const integer = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const empty = object({});
export const fileSchema = object({ id: uuid, sha256: hash, size: { ...integer, maximum: STORAGE_LIMITS.fileBytes } });
export const recordSchema = object({ id: uuid, revision: { ...integer, minimum: 1 }, data: { type: "object", additionalProperties: true }, file: { anyOf: [fileSchema, { type: "null" }] } });
const scoped = { token: uuid };
const payloads: Record<Operation, unknown> = {
  initialize: empty,
  scope: object({ owner: { enum: ["initial", "synthetic"], type: "string" }, assistant: { enum: ["selene", "synthetic"], type: "string" }, ttlMs: { type: "integer", minimum: 1, maximum: 60000 } }),
  read: object({ ...scoped, recordId: uuid }),
  write: object({ ...scoped, record: object({ id: uuid, revision: integer, data: { type: "object", additionalProperties: true } }) }),
  attach: object({ ...scoped, recordId: uuid, revision: { ...integer, minimum: 1 }, content: { type: "string", maxLength: STORAGE_LIMITS.fileBytes } }),
  readFile: object({ ...scoped, recordId: uuid }),
  backup: empty, restore: object({ backupId: uuid }), close: empty, control: controlCommandSchema,
};
const identities = { installationId: uuid, ownerId: uuid, seleneId: uuid };
const snapshot = object({ id: uuid, installationId: uuid, records: { ...integer, maximum: STORAGE_LIMITS.records }, files: { ...integer, maximum: STORAGE_LIMITS.files }, digest: hash, activation: { const: "restricted", type: "string" } });
const results: Record<Operation, unknown> = {
  initialize: object({ ...identities, schemaVersion: { const: 3, type: "integer" }, recoveryRequired: { type: "boolean" }, quarantined: { ...integer, maximum: 64 }, pid: { ...integer, minimum: 1 }, journalMode: { const: "wal", type: "string" }, synchronous: { const: 2, type: "integer" }, sqliteVersion: { type: "string", maxLength: 32 } }),
  scope: object({ token: uuid, installationId: uuid, ownerId: uuid, assistantId: uuid, taskId: uuid, expiresAt: integer }),
  read: { anyOf: [recordSchema, { type: "null" }] }, write: recordSchema, attach: recordSchema,
  readFile: { anyOf: [object({ content: { type: "string", maxLength: STORAGE_LIMITS.fileBytes } }), { type: "null" }] },
  backup: snapshot, restore: snapshot, close: { type: "null" }, control: controlResultSchema,
};
function freeze(value: unknown): void { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } }
const requestSchema = { oneOf: Object.entries(payloads).map(([operation, payload]) => object({ contractVersion: { const: STORAGE_VERSION, type: "string" }, requestId: uuid, operation: { const: operation, type: "string" }, payload, deadlineAt: integer, ...(["backup", "restore"].includes(operation) ? { cancellationKey: uuid } : {}) })) };
const cancellationSchema = object({ contractVersion: { const: STORAGE_VERSION, type: "string" }, kind: { const: "publication.cancel", type: "string" }, targetRequestId: uuid, cancellationKey: uuid });
const acknowledgementSchema = object({ contractVersion: { const: STORAGE_VERSION, type: "string" }, kind: { const: "publication.ack", type: "string" }, targetRequestId: uuid, cancellationKey: uuid });
const replySchema = { oneOf: Object.entries(results).map(([operation, value]) => ({ oneOf: [
  object({ contractVersion: { const: STORAGE_VERSION, type: "string" }, requestId: uuid, operation: { const: operation, type: "string" }, ok: { const: true, type: "boolean" }, value }),
  object({ contractVersion: { const: STORAGE_VERSION, type: "string" }, requestId: uuid, operation: { const: operation, type: "string" }, ok: { const: false, type: "boolean" }, code: { type: "string", enum: ["INVALID_REQUEST", "INCOMPATIBLE", "UNAUTHORIZED", "CONFLICT", "FAILED", "UNCERTAIN", "UNAVAILABLE", "RECOVERY_REQUIRED", "CANCELLED", "DEADLINE_EXCEEDED"] } }),
] })) };
export const manifestSchema = object({
  formatVersion: { const: "2.0.0", type: "string" }, schemaVersion: { const: 3, type: "integer" }, backupId: uuid, installationId: uuid,
  status: { const: "complete", type: "string" }, scope: { const: "synthetic-fixtures-only", type: "string" }, activation: { const: "restricted", type: "string" },
  database: object({ name: { const: "store.sqlite", type: "string" }, sha256: hash, size: { ...integer, minimum: 1, maximum: STORAGE_LIMITS.databaseBytes } }),
  files: { type: "array", maxItems: STORAGE_LIMITS.files, items: fileSchema },
});
for (const schema of [requestSchema, replySchema, manifestSchema, cancellationSchema, acknowledgementSchema]) freeze(schema);
const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true });
const request = ajv.compile<WireRequest>(requestSchema);
const reply = ajv.compile<Reply>(replySchema);
const manifest = ajv.compile<Manifest>(manifestSchema);
const cancellation = ajv.compile<PublicationCancellation>(cancellationSchema);
const acknowledgement = ajv.compile<PublicationAcknowledgement>(acknowledgementSchema);
const storedRecord = ajv.compile<DomainRecord>(recordSchema);
const storedFile = ajv.compile<ManagedFileReference>(fileSchema);
const portContext = object({ installationId: uuid, ownerId: uuid, assistantId: uuid, sessionId: uuid, taskId: uuid });
const portSchema = (payload: unknown) => object({ contractVersion: { const: CONTRACT_VERSION, type: "string" }, requestId: uuid, context: portContext, payload });
const portReadSchema = portSchema(object({ recordId: uuid }));
const portWriteSchema = portSchema(object({ record: object({ id: uuid, revision: integer, data: { type: "object", additionalProperties: true } }) }));
freeze(portReadSchema); freeze(portWriteSchema);
const portRead = ajv.compile(portReadSchema), portWrite = ajv.compile(portWriteSchema);
export function isRequest(input: unknown): input is WireRequest { return isBoundedJson(input) && request(input); }
export function isPublicationCancellation(input: unknown): input is PublicationCancellation { return isBoundedJson(input) && cancellation(input); }
export function isPublicationAcknowledgement(input: unknown): input is PublicationAcknowledgement { return isBoundedJson(input) && acknowledgement(input); }
export function isReply(input: unknown): input is Reply { return isBoundedJson(input) && reply(input); }
export function isManifest(input: unknown): input is Manifest { return isBoundedJson(input) && manifest(input); }
export function isStoredRecord(input: unknown): input is DomainRecord { return isBoundedJson(input) && storedRecord(input); }
export function isStoredFile(input: unknown): input is ManagedFileReference { return isBoundedJson(input) && storedFile(input); }
export function isPortRequest(input: unknown, operation: "read" | "write"): boolean { return isBoundedJson(input) && (operation === "read" ? portRead(input) : portWrite(input)); }
export class StorageError extends Error {
  constructor(readonly code: StorageCode) { super(code); this.name = "StorageError"; }
}
export function fail(code: StorageCode): never { throw new StorageError(code); }
