import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { sha256 } from "../persistence/paths.js";
import { fail, type WireRequest } from "../persistence/protocol.js";
import { identities, transaction } from "../persistence/schema.js";
import { CONTROL_LIMITS, isAudit, isTask, type AuditEvent, type ControlCommand, type ControlResult, type Reason, type RecordOperation, type TaskView } from "./contracts.js";

interface Session { token_hash: string; owner_id: string; assistant_id: string; task_id: string; created_at: number; expires_at: number; revoked: number }
interface TaskRow { id: string; owner_id: string; assistant_id: string; state: TaskView["state"]; epoch: number; assignment_id: string | null; pid: number | null; outcome: TaskView["outcome"] }
interface AuditActor { owner_id: string | null; assistant_id: string | null; task_id: string | null }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const processAbsent = (pid: number): boolean => {
  try { process.kill(pid, 0); return false; }
  catch (error) { return error !== null && typeof error === "object" && "code" in error && error.code === "ESRCH"; }
};
export function createControlStore(db: Database.Database) {
  const getMeta = (key: string): number => {
    const row = db.prepare("SELECT value FROM metadata WHERE key=?").get(key) as { value: string } | undefined;
    if (!row || !/^(0|[1-9][0-9]{0,15})$/.test(row.value) || !Number.isSafeInteger(Number(row.value))) fail("UNAUTHORIZED");
    return Number(row.value);
  };
  const count = (table: "tasks" | "rules" | "sessions" | "audit"): number => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  function task(id: string): TaskView {
    const row = db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as TaskRow | undefined;
    if (!row) fail("UNAUTHORIZED");
    const value = { id: row.id, ownerId: row.owner_id, assistantId: row.assistant_id, state: row.state, epoch: row.epoch, assignmentId: row.assignment_id, pid: row.pid, outcome: row.outcome };
    if (!isTask(value)) fail("UNAUTHORIZED");
    if ((value.pid !== null && value.assignmentId === null) || (["starting", "running"].includes(value.outcome) && value.assignmentId === null) || (value.assignmentId !== null && !["starting", "running", "uncertain"].includes(value.outcome)) || (value.state === "completed" && value.assignmentId !== null)) fail("UNAUTHORIZED");
    if (!db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'owner.%'").get(value.ownerId) || !db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'assistant.%'").get(value.assistantId)) fail("UNAUTHORIZED");
    return value;
  }
  const session = (token: string): Session | undefined => db.prepare("SELECT * FROM sessions WHERE token_hash=?").get(sha256(token)) as Session | undefined;
  function validSession(s: Session): boolean {
    if (!/^[0-9a-f]{64}$/.test(s.token_hash) || ![s.owner_id, s.assistant_id, s.task_id].every(id => typeof id === "string" && uuid.test(id)) || !Number.isSafeInteger(s.created_at) || s.created_at < 0 || !Number.isSafeInteger(s.expires_at) || s.expires_at <= s.created_at || s.expires_at - s.created_at > CONTROL_LIMITS.ttlMs || ![0, 1].includes(s.revoked)) return false;
    const t = task(s.task_id); return t.ownerId === s.owner_id && t.assistantId === s.assistant_id;
  }
  function validateRules(): void {
    const rules = db.prepare("SELECT * FROM rules").all() as { id: string; session_hash: string; task_id: string; operation: string; resource_id: string; effect: string; expires_at: number; revoked: number }[];
    for (const rule of rules) {
      const s = db.prepare("SELECT * FROM sessions WHERE token_hash=?").get(rule.session_hash) as Session | undefined;
      if (!s || !validSession(s) || !uuid.test(rule.id) || s.task_id !== rule.task_id || !["read", "write", "attach", "readFile"].includes(rule.operation) || (rule.resource_id !== "*" && !uuid.test(rule.resource_id)) || !["allow", "deny"].includes(rule.effect) || !Number.isSafeInteger(rule.expires_at) || rule.expires_at < 0 || rule.expires_at > s.expires_at || ![0, 1].includes(rule.revoked)) fail("UNAUTHORIZED");
    }
  }
  function audit(requestId: string, operation: AuditEvent["operation"], outcome: AuditEvent["outcome"], reason: Reason, actor?: AuditActor, resourceId: string | null = null, assignment?: { assignmentId: string | null; epoch: number }): void {
    if (count("audit") >= CONTROL_LIMITS.audit) fail("UNAVAILABLE");
    const event: AuditEvent = { sequence: 1, requestId, ownerId: actor?.owner_id ?? null, assistantId: actor?.assistant_id ?? null, taskId: actor?.task_id ?? null, operation, resourceId, outcome, reason, policyVersion: getMeta("policy_revision"), assignmentId: assignment?.assignmentId ?? null, epoch: assignment?.epoch ?? null, at: Date.now() };
    if (!isAudit(event)) fail("UNAUTHORIZED");
    db.prepare("INSERT INTO audit(request_id,owner_id,assistant_id,task_id,operation,resource_id,outcome,reason,policy_version,assignment_id,epoch,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(event.requestId, event.ownerId, event.assistantId, event.taskId, event.operation, event.resourceId, event.outcome, event.reason, event.policyVersion, event.assignmentId, event.epoch, event.at);
  }
  function current(s: Session | undefined, resourceId: string, operation: RecordOperation): Reason {
    if (!s) return "UNVERIFIABLE";
    if (!validSession(s)) return "UNVERIFIABLE";
    validateRules();
    const now = Date.now();
    if (!Number.isSafeInteger(s.expires_at) || !Number.isSafeInteger(s.created_at) || now < s.created_at || now < getMeta("last_auth_time")) return "UNVERIFIABLE";
    db.prepare("UPDATE metadata SET value=? WHERE key='last_auth_time'").run(String(now));
    if (s.revoked !== 0) return "REVOKED";
    if (s.expires_at <= now) return "EXPIRED";
    const t = task(s.task_id);
    if (t.ownerId !== s.owner_id || t.assistantId !== s.assistant_id) return "WRONG_SCOPE";
    if (t.state !== "active") return "TASK_INACTIVE";
    const owner = db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'owner.%'").get(s.owner_id);
    const assistant = db.prepare("SELECT slot FROM identities WHERE id=? AND slot LIKE 'assistant.%'").get(s.assistant_id);
    if (!owner || !assistant) return "UNVERIFIABLE";
    const rules = db.prepare("SELECT effect FROM rules WHERE session_hash=? AND task_id=? AND operation=? AND resource_id IN (?, '*') AND revoked=0 AND expires_at>?").all(s.token_hash, s.task_id, operation, resourceId, now) as { effect: string }[];
    if (rules.some(rule => rule.effect !== "allow" && rule.effect !== "deny")) return "UNVERIFIABLE";
    if (rules.some(rule => rule.effect === "deny")) return "EXPLICIT_DENY";
    return rules.some(rule => rule.effect === "allow") ? "ALLOW" : "DEFAULT_DENY";
  }
  function checked(request: WireRequest): { actor: Session | undefined; resourceId: string; reason: Reason } {
    const actor = session(request.payload.token as string);
    const record = request.payload.record as { id: string } | undefined;
    const resourceId = request.operation === "write" ? record?.id : request.payload.recordId;
    if (typeof resourceId !== "string") fail("INVALID_REQUEST");
    return { actor, resourceId, reason: current(actor, resourceId, request.operation as RecordOperation) };
  }
  function authorize<T>(request: WireRequest, action: () => T): T {
    // Durable admission is distinct from completion. Never cache an Allow.
    const admission = transaction(db, () => {
      const check = checked(request);
      if (db.prepare("SELECT 1 FROM audit WHERE request_id=? LIMIT 1").get(request.requestId)) check.reason = "REPLAY";
      audit(request.requestId, request.operation, check.reason === "ALLOW" ? "accepted" : "denied", check.reason, check.actor, check.resourceId);
      return check.reason;
    });
    if (admission !== "ALLOW") fail("UNAUTHORIZED");
    let result: { denied: true } | { denied: false; value: T };
    try {
      result = transaction(db, () => {
        const check = checked(request);
        if (check.reason !== "ALLOW") { audit(request.requestId, request.operation, "denied", check.reason, check.actor, check.resourceId); return { denied: true as const }; }
        const value = action();
        audit(request.requestId, request.operation, "completed", "ALLOW", check.actor, check.resourceId);
        return { denied: false as const, value };
      });
    } catch (error) {
      transaction(db, () => { const check = checked(request); audit(request.requestId, request.operation, "failed", "STORAGE_FAILURE", check.actor, check.resourceId); });
      throw error;
    }
    if (result.denied) fail("UNAUTHORIZED");
    return result.value;
  }
  function recover(): void {
    if (count("tasks") > CONTROL_LIMITS.tasks || count("rules") > CONTROL_LIMITS.rules || count("sessions") > CONTROL_LIMITS.sessions || count("audit") > CONTROL_LIMITS.audit) fail("UNAUTHORIZED");
    const history = db.prepare("SELECT sequence,request_id AS requestId,owner_id AS ownerId,assistant_id AS assistantId,task_id AS taskId,operation,resource_id AS resourceId,outcome,reason,policy_version AS policyVersion,assignment_id AS assignmentId,epoch,at FROM audit").all();
    if (!history.every(isAudit) || history.some(event => event.policyVersion > getMeta("policy_revision"))) fail("UNAUTHORIZED");
    for (const row of db.prepare("SELECT id FROM tasks").all() as { id: string }[]) task(row.id);
    for (const s of db.prepare("SELECT * FROM sessions").all() as Session[]) if (!validSession(s)) fail("UNAUTHORIZED");
    validateRules();
    transaction(db, () => {
      db.prepare("UPDATE sessions SET revoked=1").run();
      const pending = db.prepare("SELECT * FROM audit a WHERE outcome='accepted' AND operation IN ('read','write','attach','readFile') AND NOT EXISTS(SELECT 1 FROM audit b WHERE b.request_id=a.request_id AND b.outcome IN ('completed','failed','denied','uncertain'))").all() as { request_id: string; operation: string; owner_id: string | null; assistant_id: string | null; task_id: string | null; resource_id: string | null }[];
      for (const p of pending) {
        const actor = p.owner_id && p.assistant_id && p.task_id ? { owner_id: p.owner_id, assistant_id: p.assistant_id, task_id: p.task_id } as Session : undefined;
        audit(p.request_id, p.operation, "uncertain", "RECOVERY", actor, p.resource_id);
      }
      db.prepare("UPDATE tasks SET state=CASE WHEN state IN ('paused','stopped','completed') THEN state ELSE 'recoverable' END,outcome=CASE WHEN assignment_id IS NOT NULL THEN 'uncertain' ELSE outcome END WHERE state='active' OR assignment_id IS NOT NULL").run();
    });
  }
  function createSession(ownerId: string, assistantId: string, token: string, ttlMs: number): { taskId: string; expiresAt: number } {
    return transaction(db, () => {
      if (count("sessions") >= CONTROL_LIMITS.sessions || count("tasks") >= CONTROL_LIMITS.tasks) fail("UNAVAILABLE");
      const taskId = randomUUID(), now = Date.now(), expiresAt = now + ttlMs;
      db.prepare("INSERT INTO tasks VALUES (?,?,?,'paused',0,NULL,NULL,'none')").run(taskId, ownerId, assistantId);
      db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,0)").run(sha256(token), ownerId, assistantId, taskId, now, expiresAt);
      return { taskId, expiresAt };
    });
  }
  function admin(command: ControlCommand): ControlResult {
    if (command.kind === "audit.list") {
      const events = db.prepare("SELECT sequence,request_id AS requestId,owner_id AS ownerId,assistant_id AS assistantId,task_id AS taskId,operation,resource_id AS resourceId,outcome,reason,policy_version AS policyVersion,assignment_id AS assignmentId,epoch,at FROM audit WHERE sequence>? ORDER BY sequence LIMIT 16").all(command.after) as AuditEvent[];
      return { kind: "audit", events, next: events.at(-1)?.sequence ?? command.after };
    }
    if (command.kind === "task.get") return { kind: "task", task: task(command.taskId) };
    if (command.kind === "tasks.list") return { kind: "tasks", tasks: (db.prepare("SELECT id FROM tasks ORDER BY id").all() as { id: string }[]).map(row => task(row.id)) };
    if (command.kind === "task.state" && command.state !== "active") {
      return transaction(db, () => {
        const t = task(command.taskId);
        if (t.state === "completed" || (t.state === "stopped" && command.state === "paused")) fail("UNAUTHORIZED");
        db.prepare("UPDATE tasks SET state=? WHERE id=?").run(command.state, t.id);
        // Lack of audit capacity blocks positive effects, never a safety restriction.
        if (count("audit") >= CONTROL_LIMITS.audit) return { kind: "restricted", task: task(t.id), reason: "AUDIT_UNAVAILABLE" };
        audit(randomUUID(), "worker", "requested", command.state === "stopped" ? "STOP" : "PAUSE", { owner_id: t.ownerId, assistant_id: t.assistantId, task_id: t.id }, null, { assignmentId: t.assignmentId, epoch: t.epoch });
        return { kind: "task", task: task(t.id) };
      });
    }
    return transaction(db, () => {
      const requestId = randomUUID();
      const ownerAdmin = (taskId: string | null = null): AuditActor => ({ owner_id: identities(db).ownerId, assistant_id: null, task_id: taskId });
      if (command.kind === "audit.invalid") { audit(requestId, command.operation, "denied", "INVALID_CONTEXT"); return { kind: "ok" }; }
      if (command.kind === "rule.put") {
        const s = session(command.token);
        if (!s || s.revoked || count("rules") >= CONTROL_LIMITS.rules || command.expiresAt > s.expires_at) fail("UNAUTHORIZED");
        const ruleId = randomUUID();
        db.prepare("INSERT INTO rules VALUES (?,?,?,?,?,?,?,0)").run(ruleId, s.token_hash, s.task_id, command.operation, command.resourceId, command.effect, command.expiresAt);
        db.prepare("UPDATE metadata SET value=? WHERE key='policy_revision'").run(String(getMeta("policy_revision") + 1));
        audit(requestId, "control", "changed", "ADMIN", ownerAdmin(s.task_id), ruleId);
        return { kind: "rule", ruleId };
      }
      if (command.kind === "rule.revoke") {
        if (db.prepare("UPDATE rules SET revoked=1 WHERE id=?").run(command.ruleId).changes !== 1) fail("UNAUTHORIZED");
        db.prepare("UPDATE metadata SET value=? WHERE key='policy_revision'").run(String(getMeta("policy_revision") + 1));
        audit(requestId, "control", "changed", "ADMIN", ownerAdmin(), command.ruleId); return { kind: "ok" };
      }
      if (command.kind === "session.revoke") {
        const s = session(command.token); if (!s) fail("UNAUTHORIZED");
        db.prepare("UPDATE sessions SET revoked=1 WHERE token_hash=?").run(s.token_hash);
        db.prepare("UPDATE metadata SET value=? WHERE key='policy_revision'").run(String(getMeta("policy_revision") + 1));
        audit(requestId, "control", "changed", "ADMIN", ownerAdmin(s.task_id)); return { kind: "ok" };
      }
      let t = task(command.taskId);
      const previousAssignment = { assignmentId: t.assignmentId, epoch: t.epoch };
      if (command.kind === "task.state") {
        if (t.state === "completed" || (t.state === "stopped" && command.state === "paused")) fail("UNAUTHORIZED");
        if (command.state === "active" && (t.assignmentId || (t.state !== "active" && !command.resume))) fail("UNAUTHORIZED");
        db.prepare("UPDATE tasks SET state=? WHERE id=?").run(command.state, t.id);
      } else if (command.kind === "assignment.claim") {
        if (t.state !== "active" || t.assignmentId) fail("CONFLICT");
        db.prepare("UPDATE tasks SET assignment_id=?,pid=NULL,epoch=epoch+1,outcome='starting' WHERE id=?").run(randomUUID(), t.id);
      } else if (command.kind === "assignment.reconcile") {
        if (!t.assignmentId || (t.pid !== null && !processAbsent(t.pid))) fail("UNAUTHORIZED");
        db.prepare("UPDATE tasks SET assignment_id=NULL,pid=NULL,state=CASE WHEN state IN ('paused','stopped') THEN state ELSE 'recoverable' END,outcome='uncertain' WHERE id=?").run(t.id);
      } else {
        if (t.assignmentId !== command.assignmentId || t.epoch !== command.epoch) fail("CONFLICT");
        if (command.kind === "assignment.bind") {
          if (t.state !== "active" || t.pid !== null) fail("UNAUTHORIZED");
          db.prepare("UPDATE tasks SET pid=? WHERE id=?").run(command.pid, t.id);
        } else if (command.kind === "assignment.running") {
          if (t.state !== "active" || t.pid === null || t.outcome !== "starting") fail("UNAUTHORIZED");
          db.prepare("UPDATE tasks SET outcome='running' WHERE id=?").run(t.id);
        } else {
          if (command.outcome === "completed" && t.pid === null) fail("UNAUTHORIZED");
          if (command.outcome !== "uncertain" && t.pid !== null && !processAbsent(t.pid)) fail("UNAUTHORIZED");
          const nextState = t.state === "stopped" || t.state === "paused" ? t.state : command.outcome === "completed" ? "completed" : command.outcome === "cancelled" ? "paused" : command.outcome === "stopped" ? "stopped" : "recoverable";
          db.prepare("UPDATE tasks SET state=?,outcome=?,assignment_id=?,pid=? WHERE id=?").run(nextState, command.outcome, command.outcome === "uncertain" ? t.assignmentId : null, command.outcome === "uncertain" ? t.pid : null, t.id);
        }
      }
      t = task(t.id);
      const outcome = command.kind === "assignment.finish" ? command.outcome : command.kind === "task.state" ? "requested" : command.kind === "assignment.claim" || command.kind === "assignment.bind" ? "accepted" : "confirmed";
      const reason = command.kind === "task.state" && command.state !== "active" ? command.state === "stopped" ? "STOP" : "PAUSE" : "WORKER";
      audit(requestId, "worker", outcome, reason, { owner_id: t.ownerId, assistant_id: t.assistantId, task_id: t.id } as Session, null, t.assignmentId ? { assignmentId: t.assignmentId, epoch: t.epoch } : previousAssignment);
      return { kind: "task", task: t };
    });
  }
  return { authorize, admin, createSession, recover, auditInvalid: (): void => transaction(db, () => audit(randomUUID(), "invalid", "denied", "MALFORMED")) };
}
