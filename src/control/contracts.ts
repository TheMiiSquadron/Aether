import { Ajv } from "ajv";
import { isBoundedJson } from "../contracts/validation.js";

export const CONTROL_LIMITS = Object.freeze({ sessions: 16, tasks: 16, rules: 64, audit: 512, ttlMs: 60_000 });
export const CONTROL_TABLES = Object.freeze({
  tasks: "CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, owner_id TEXT NOT NULL REFERENCES identities(id), assistant_id TEXT NOT NULL REFERENCES identities(id), state TEXT NOT NULL CHECK(state IN ('paused','active','stopped','recoverable','completed')), epoch INTEGER NOT NULL CHECK(epoch>=0), assignment_id TEXT, pid INTEGER, outcome TEXT NOT NULL CHECK(outcome IN ('none','starting','running','completed','cancelled','stopped','failed','uncertain'))) STRICT",
  sessions: "CREATE TABLE sessions (token_hash TEXT PRIMARY KEY NOT NULL CHECK(length(token_hash)=64), owner_id TEXT NOT NULL REFERENCES identities(id), assistant_id TEXT NOT NULL REFERENCES identities(id), task_id TEXT NOT NULL REFERENCES tasks(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL CHECK(revoked IN (0,1))) STRICT",
  rules: "CREATE TABLE rules (id TEXT PRIMARY KEY NOT NULL, session_hash TEXT NOT NULL REFERENCES sessions(token_hash), task_id TEXT NOT NULL REFERENCES tasks(id), operation TEXT NOT NULL CHECK(operation IN ('read','write','attach','readFile')), resource_id TEXT NOT NULL, effect TEXT NOT NULL CHECK(effect IN ('allow','deny')), expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL CHECK(revoked IN (0,1))) STRICT",
  audit: "CREATE TABLE audit (sequence INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, owner_id TEXT, assistant_id TEXT, task_id TEXT, operation TEXT NOT NULL, resource_id TEXT, outcome TEXT NOT NULL, reason TEXT NOT NULL, policy_version INTEGER NOT NULL CHECK(policy_version>=0), assignment_id TEXT, epoch INTEGER, at INTEGER NOT NULL) STRICT",
});
export type RecordOperation = "read" | "write" | "attach" | "readFile";
export type TaskState = "paused" | "active" | "stopped" | "recoverable" | "completed";
export type WorkerOutcome = "none" | "starting" | "running" | "completed" | "cancelled" | "stopped" | "failed" | "uncertain";
export interface TaskView {
  id: string; ownerId: string; assistantId: string; state: TaskState; epoch: number;
  assignmentId: string | null; pid: number | null; outcome: WorkerOutcome;
}
export const REASONS = ["ALLOW", "DEFAULT_DENY", "EXPLICIT_DENY", "INVALID_CONTEXT", "MALFORMED", "EXPIRED", "REVOKED", "UNVERIFIABLE", "TASK_INACTIVE", "WRONG_SCOPE", "REPLAY", "STORAGE_FAILURE", "RECOVERY", "ADMIN", "WORKER", "PAUSE", "STOP"] as const;
export type Reason = typeof REASONS[number];
export const AUDIT_OUTCOMES = ["accepted", "completed", "denied", "failed", "uncertain", "changed", "requested", "confirmed", "cancelled", "stopped"] as const;
export interface AuditEvent {
  sequence: number; requestId: string; ownerId: string | null; assistantId: string | null; taskId: string | null;
  operation: string; resourceId: string | null; outcome: typeof AUDIT_OUTCOMES[number]; reason: Reason; policyVersion: number;
  assignmentId: string | null; epoch: number | null; at: number;
}
export type ControlCommand =
  | { kind: "rule.put"; token: string; operation: RecordOperation; resourceId: string; effect: "allow" | "deny"; expiresAt: number }
  | { kind: "rule.revoke"; ruleId: string }
  | { kind: "session.revoke"; token: string }
  | { kind: "task.state"; taskId: string; state: "active" | "paused" | "stopped"; resume: boolean }
  | { kind: "task.get"; taskId: string }
  | { kind: "tasks.list" }
  | { kind: "assignment.claim"; taskId: string }
  | { kind: "assignment.bind"; taskId: string; assignmentId: string; epoch: number; pid: number }
  | { kind: "assignment.running"; taskId: string; assignmentId: string; epoch: number }
  | { kind: "assignment.finish"; taskId: string; assignmentId: string; epoch: number; outcome: "completed" | "cancelled" | "stopped" | "failed" | "uncertain" }
  | { kind: "assignment.reconcile"; taskId: string }
  | { kind: "audit.list"; after: number }
  | { kind: "audit.invalid"; operation: "read" | "write" };
export type ControlResult = { kind: "rule"; ruleId: string } | { kind: "task"; task: TaskView }
  | { kind: "tasks"; tasks: TaskView[] } | { kind: "ok" } | { kind: "audit"; events: AuditEvent[]; next: number }
  | { kind: "restricted"; task: TaskView; reason: "AUDIT_UNAVAILABLE" };
export const uuidSchema = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$" } as const;
export const integerSchema = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const;
export const enumSchema = (values: readonly string[]) => ({ type: "string", enum: values });
export const objectSchema = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const nullable = (schema: unknown) => ({ anyOf: [schema, { type: "null" }] });
const tagged = (kind: string, properties: Record<string, unknown> = {}) => objectSchema({ kind: { const: kind, type: "string" }, ...properties });
const taskId = { taskId: uuidSchema };
const assigned = { ...taskId, assignmentId: uuidSchema, epoch: { ...integerSchema, minimum: 1 } };
export const controlCommandSchema = { oneOf: [
  tagged("rule.put", { token: uuidSchema, operation: enumSchema(["read", "write", "attach", "readFile"]), resourceId: { anyOf: [uuidSchema, { const: "*", type: "string" }] }, effect: enumSchema(["allow", "deny"]), expiresAt: integerSchema }),
  tagged("rule.revoke", { ruleId: uuidSchema }), tagged("session.revoke", { token: uuidSchema }),
  tagged("task.state", { ...taskId, state: enumSchema(["active", "paused", "stopped"]), resume: { type: "boolean" } }),
  tagged("task.get", taskId), tagged("tasks.list"), tagged("assignment.claim", taskId),
  tagged("assignment.bind", { ...assigned, pid: { ...integerSchema, minimum: 1 } }),
  tagged("assignment.running", assigned),
  tagged("assignment.finish", { ...assigned, outcome: enumSchema(["completed", "cancelled", "stopped", "failed", "uncertain"]) }),
  tagged("assignment.reconcile", taskId), tagged("audit.list", { after: integerSchema }),
  tagged("audit.invalid", { operation: enumSchema(["read", "write"]) }),
] };
export const taskSchema = objectSchema({
  id: uuidSchema, ownerId: uuidSchema, assistantId: uuidSchema, state: enumSchema(["paused", "active", "stopped", "recoverable", "completed"]), epoch: integerSchema,
  assignmentId: nullable(uuidSchema), pid: nullable({ ...integerSchema, minimum: 1 }), outcome: enumSchema(["none", "starting", "running", "completed", "cancelled", "stopped", "failed", "uncertain"]),
});
export const auditSchema = objectSchema({ sequence: { ...integerSchema, minimum: 1 }, requestId: uuidSchema, ownerId: nullable(uuidSchema), assistantId: nullable(uuidSchema), taskId: nullable(uuidSchema), operation: enumSchema(["read", "write", "attach", "readFile", "control", "invalid", "worker"]), resourceId: nullable(uuidSchema), outcome: enumSchema(AUDIT_OUTCOMES), reason: enumSchema(REASONS), policyVersion: integerSchema, assignmentId: nullable(uuidSchema), epoch: nullable(integerSchema), at: integerSchema });
export const controlResultSchema = { oneOf: [tagged("rule", { ruleId: uuidSchema }), tagged("task", { task: taskSchema }), tagged("tasks", { tasks: { type: "array", items: taskSchema, maxItems: CONTROL_LIMITS.tasks } }), tagged("ok"), tagged("audit", { events: { type: "array", items: auditSchema, maxItems: 16 }, next: integerSchema }), tagged("restricted", { task: taskSchema, reason: { type: "string", const: "AUDIT_UNAVAILABLE" } })] };
export function freezeSchema(value: unknown): void { if (value && typeof value === "object") { Object.values(value).forEach(freezeSchema); Object.freeze(value); } }
for (const schema of [controlCommandSchema, controlResultSchema, auditSchema, taskSchema]) freezeSchema(schema);
const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false, ownProperties: true });
const command = ajv.compile<ControlCommand>(controlCommandSchema), result = ajv.compile<ControlResult>(controlResultSchema), task = ajv.compile<TaskView>(taskSchema), audit = ajv.compile<AuditEvent>(auditSchema);
export const isControlCommand = (input: unknown): input is ControlCommand => isBoundedJson(input) && command(input);
export const isControlResult = (input: unknown): input is ControlResult => isBoundedJson(input) && result(input);
export const isTask = (input: unknown): input is TaskView => isBoundedJson(input) && task(input);
export const isAudit = (input: unknown): input is AuditEvent => isBoundedJson(input) && audit(input);
