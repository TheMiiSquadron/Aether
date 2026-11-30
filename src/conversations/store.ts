import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { childPath, fixtureRoot, sha256 } from "../persistence/paths.js";
import { transaction } from "../persistence/schema.js";
import {
  CONVERSATION_LIMITS, conversationFault, isConversationId, validateRevision, validateText,
  type AcceptedSend, type Conversation, type ConversationIdentity, type ConversationListEntry, type ConversationPage,
  type ConversationPrincipal, type ConversationSummary, type Draft, type GenerationRun, type Message, type Participant, type SendAcceptance,
  type ProviderBinding, type ResponseProgress, type RunTerminalReason, type SendResolution, type SyntheticTerminalState,
} from "./contracts.js";
import { initializeConversationSchema } from "./schema.js";

const selectConversation = "SELECT id,owner_id AS ownerId,title,revision,CASE WHEN trashed=1 THEN 'trashed' ELSE lifecycle END AS lifecycle,context_epoch AS contextEpoch,COALESCE(pinned,0) AS pinned FROM conversations LEFT JOIN conversation_flags ON conversation_id=id";
type ConversationRow = Omit<Conversation,"pinned"> & { pinned: 0 | 1 };
const mapConversation = (row: ConversationRow): Conversation => ({ ...row, pinned: row.pinned === 1 });
type ListRow = ConversationRow & { hasDraft: 0 | 1; assistantId: string };
const selectMessage = "SELECT id,sequence,author_id AS authorId,role,state,text,run_id AS runId FROM conversation_messages";
const selectRun = "SELECT id,conversation_id AS conversationId,input_message_id AS inputMessageId,context_epoch AS contextEpoch,revision,state,provider,model,provider_instance AS instance,(SELECT reason FROM generation_terminal WHERE run_id=generation_runs.id) AS terminalReason FROM generation_runs";
type RunRow = Omit<GenerationRun, "provider"> & { provider: string | null; model: string | null; instance: string | null };

function page<T, Cursor>(rows: Iterable<T>, limit: number, cursor: (item: T) => Cursor): ConversationPage<T, Cursor> {
  const items: T[] = [];
  let bytes = 2;
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row)) + (items.length ? 1 : 0);
    if (items.length === limit || (items.length && bytes + size > CONVERSATION_LIMITS.pageBytes)) {
      return { items, next: cursor(items.at(-1)!) };
    }
    // JSON escaping can make a valid individual message exceed the provisional page budget.
    // Persisted content remains intact, and one internal page may contain that record alone.
    items.push(row);
    bytes += size;
  }
  return { items, next: null };
}
function pageLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > CONVERSATION_LIMITS.pageItems) conversationFault("INVALID_REQUEST");
}
function id(value: unknown): asserts value is string {
  if (!isConversationId(value)) conversationFault("INVALID_REQUEST");
}
function checkedFile(root: string, name: string): string {
  const path = childPath(root, name);
  try {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) conversationFault("INVALID_REQUEST");
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  return path;
}

export type ConversationBoundary = "accept-before-commit" | "accept-after-commit" |
  "checkpoint-before-commit" | "checkpoint-after-commit" | "finish-before-commit" | "finish-after-commit";
type FixtureOptions = { onBoundary?: (point: ConversationBoundary) => void };
const outcomeReasons: Record<SyntheticTerminalState,RunTerminalReason> = {
  completed:"confirmed-completion", incomplete:"confirmed-incomplete", failed:"generation-failed", uncertain:"outcome-unknown",
};

/** Private synchronous storage for a single dedicated persistence process.
 * The initial profile accepts only disposable M1-C roots and has no production routes. */
export function openConversationStore(inputRoot: string, binding: ConversationIdentity, fixture: FixtureOptions = {}) {
  return openDatabase(fixtureRoot(inputRoot, "m1-c"), binding, undefined, fixture);
}

/** Call only inside the trusted persistence process with a pre-validated managed data directory. */
export function openBoundConversationDatabase(root: string, binding: ConversationIdentity, nativeBinding?: string) {
  return openDatabase(root,binding,nativeBinding);
}
function openDatabase(root: string, binding: ConversationIdentity, nativeBinding?: string, fixture?: FixtureOptions) {
  const identity = { ...binding };
  const databaseFile = checkedFile(root, "conversations.sqlite");
  for (const suffix of ["-wal", "-shm", "-journal"]) checkedFile(root, "conversations.sqlite" + suffix);
  const db = new Database(databaseFile, { timeout: 1000, ...(nativeBinding ? { nativeBinding } : {}) });
  try {
    if (db.pragma("locking_mode = EXCLUSIVE", { simple: true }) !== "exclusive") conversationFault("INCOMPATIBLE");
    db.pragma("synchronous = FULL");
    initializeConversationSchema(db, identity);
    if (db.pragma("journal_mode = WAL", { simple: true }) !== "wal" ||
        db.pragma("synchronous", { simple: true }) !== 2 ||
        db.pragma("foreign_keys", { simple: true }) !== 1) conversationFault("INCOMPATIBLE");
  } catch (error) {
    db.close();
    throw error;
  }

  function owner(principal: ConversationPrincipal): void {
    if (principal?.role !== "user" || principal.installationId !== identity.installationId ||
        principal.id !== identity.ownerId) conversationFault("DENIED");
  }
  function conversation(principal: ConversationPrincipal, conversationId: string): Conversation {
    owner(principal);
    id(conversationId);
    const row = db.prepare(selectConversation + " WHERE id=? AND owner_id=? AND COALESCE(trashed,0)=0").get(conversationId, principal.id) as ConversationRow | undefined;
    return row ? mapConversation(row) : conversationFault("NOT_FOUND");
  }
  function writable(principal: ConversationPrincipal, conversationId: string): Conversation {
    const row = conversation(principal, conversationId);
    if (row.lifecycle !== "active") conversationFault("CONFLICT");
    return row;
  }
  function draft(ownerId: string, conversationId: string): Draft {
    return (db.prepare("SELECT revision,text FROM conversation_drafts WHERE conversation_id=? AND owner_id=?")
      .get(conversationId, ownerId) as Draft | undefined) ?? { revision: 0, text: null };
  }
  function accepted(conversationId: string, runId: string): AcceptedSend {
    const row = db.prepare(selectRun + " WHERE id=? AND conversation_id=?").get(runId, conversationId) as RunRow | undefined;
    if (!row) conversationFault("RECOVERY_REQUIRED");
    const message = db.prepare(selectMessage + " WHERE id=? AND conversation_id=? AND run_id=? AND role='user'")
      .get(row.inputMessageId, conversationId, runId) as Message | undefined;
    if (!message) conversationFault("RECOVERY_REQUIRED");
    const { provider, model, instance, ...run } = row;
    return { message, run: { ...run, provider: provider !== null && model !== null && instance !== null ? { provider, model, instance } : null } };
  }
  function lookup(principal: ConversationPrincipal, request: SendAcceptance): { row: Conversation; digest: string; previous: AcceptedSend | null } {
    owner(principal);
    id(request.clientId);
    id(request.idempotencyKey);
    validateText(request.text, CONVERSATION_LIMITS.textBytes);
    if (request.submittedDraftRevision !== undefined) validateRevision(request.submittedDraftRevision);
    const row = conversation(principal, request.conversationId);
    const digest = sha256(JSON.stringify([request.text, request.submittedDraftRevision ?? null]));
    const prior = db.prepare("SELECT id,payload_digest AS digest FROM generation_runs WHERE conversation_id=? AND owner_id=? AND client_id=? AND idempotency_key=?")
      .get(row.id, principal.id, request.clientId, request.idempotencyKey) as { id: string; digest: string } | undefined;
    if (prior && prior.digest!==digest) conversationFault("CONFLICT");
    return {row,digest,previous:prior?accepted(row.id,prior.id):null};
  }
  function scopedRun(principal: ConversationPrincipal, conversationId: string, runId: string): GenerationRun {
    conversation(principal, conversationId);
    id(runId);
    if (!db.prepare("SELECT 1 FROM generation_runs WHERE id=? AND conversation_id=?").get(runId, conversationId)) conversationFault("NOT_FOUND");
    return accepted(conversationId, runId).run;
  }
  function response(run: GenerationRun): ResponseProgress {
    const message = db.prepare(selectMessage+" WHERE conversation_id=? AND id=(SELECT message_id FROM generation_responses WHERE run_id=?)")
      .get(run.conversationId,run.id) as Message | undefined;
    const {count}=db.prepare("SELECT COUNT(*) AS count FROM generation_checkpoints WHERE run_id=?").get(run.id) as {count:number};
    return {run,message:message??null,checkpoints:count};
  }
  function currentContext(principal: ConversationPrincipal, run: GenerationRun, expectedRevision: number): void {
    validateRevision(expectedRevision);
    if(run.revision!==expectedRevision || writable(principal,run.conversationId).contextEpoch!==run.contextEpoch)conversationFault("CONFLICT");
  }
  function nextSequence(conversationId: string): number {
    const {sequence}=db.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS sequence FROM conversation_messages WHERE conversation_id=?")
      .get(conversationId) as {sequence:number};
    validateRevision(sequence);
    return sequence;
  }
  function fixtureOnly(): void { if(!fixture)conversationFault("DENIED"); }
  function boundary(point: ConversationBoundary): void { fixture?.onBoundary?.(point); }
  function recordActivity(conversationId: string): void {
    db.prepare("INSERT INTO conversation_activity VALUES (?,(SELECT COALESCE(MAX(ordinal),0)+1 FROM conversation_activity)) ON CONFLICT(conversation_id) DO UPDATE SET ordinal=excluded.ordinal").run(conversationId);
  }
  function insertConversation(principal: ConversationPrincipal, title: string): Conversation {
    const conversationId = randomUUID();
    db.prepare("INSERT INTO conversations VALUES (?,?,?,1,'active',1)").run(conversationId, principal.id, title);
    const insert = db.prepare("INSERT INTO conversation_participants VALUES (?,?,?)");
    insert.run(conversationId, principal.id, "user");
    insert.run(conversationId, identity.assistantId, "assistant");
    recordActivity(conversationId);
    return conversation(principal, conversationId);
  }

  return {
    close(): void { db.close(); },
    create(principal: ConversationPrincipal, title: string): Conversation {
      owner(principal);
      validateText(title, CONVERSATION_LIMITS.titleBytes);
      return transaction(db, () => insertConversation(principal, title));
    },
    createDraft(principal: ConversationPrincipal, text: string): { conversation: Conversation; draft: Draft } {
      owner(principal);
      validateText(text, CONVERSATION_LIMITS.textBytes);
      return transaction(db, () => {
        const row = insertConversation(principal, "New chat");
        // The initial flags row distinguishes a draft-created landing entry from an explicitly created conversation.
        db.prepare("INSERT INTO conversation_flags VALUES (?,0,0)").run(row.id);
        db.prepare("INSERT INTO conversation_drafts VALUES (?,?,1,?)").run(row.id, principal.id, text);
        return { conversation: row, draft: { revision: 1, text } };
      });
    },
    sidebar(principal: ConversationPrincipal, before: number | null, limit: number): ConversationPage<ConversationSummary, number> {
      owner(principal);
      if (before !== null) validateRevision(before);
      pageLimit(limit);
      const rows = db.prepare(`SELECT c.id,c.owner_id AS ownerId,c.title,c.revision,c.lifecycle,c.context_epoch AS contextEpoch,
        COALESCE(f.pinned,0) AS pinned,a.ordinal AS activity,d.text IS NOT NULL AS hasDraft,p.actor_id AS assistantId
        FROM conversation_activity a JOIN conversations c ON c.id=a.conversation_id
        JOIN conversation_participants p ON p.conversation_id=c.id AND p.role='assistant'
        LEFT JOIN conversation_flags f ON f.conversation_id=c.id
        LEFT JOIN conversation_drafts d ON d.conversation_id=c.id AND d.owner_id=c.owner_id
        WHERE c.owner_id=? AND c.lifecycle='active' AND COALESCE(f.trashed,0)=0
          AND NOT (c.title='New chat' AND c.revision=1 AND COALESCE(f.pinned,-1)=0
            AND d.conversation_id IS NOT NULL AND d.text IS NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_messages m WHERE m.conversation_id=c.id))
          AND a.ordinal<=? ORDER BY a.ordinal DESC LIMIT ?`)
        .all(principal.id, before === null ? Number.MAX_SAFE_INTEGER : before - 1, limit + 1) as (ConversationRow & { activity: number; hasDraft: 0 | 1; assistantId: string })[];
      return page(rows.map(row => ({ ...row, pinned: row.pinned === 1, hasDraft: row.hasDraft === 1 })), limit, row => row.activity);
    },
    open(principal: ConversationPrincipal, conversationId: string): { conversation: Conversation; participants: Participant[] } {
      const row = conversation(principal, conversationId);
      const participants = db.prepare("SELECT actor_id AS id,role FROM conversation_participants WHERE conversation_id=? ORDER BY role DESC,actor_id")
        .all(conversationId) as Participant[];
      return { conversation: row, participants };
    },
    list(principal: ConversationPrincipal, after: string | null, limit: number, includeArchived = false, query: string | null = null): ConversationPage<ConversationListEntry, string> {
      owner(principal);
      if (after !== null) id(after);
      pageLimit(limit);
      if (typeof includeArchived !== "boolean") conversationFault("INVALID_REQUEST");
      if (query !== null) validateText(query, CONVERSATION_LIMITS.titleBytes);
      const filtered = selectConversation + " WHERE owner_id=? AND id>? AND COALESCE(trashed,0)=0 AND (? OR conversations.lifecycle='active') AND (? IS NULL OR instr(lower(title),lower(?))>0) ORDER BY id LIMIT ?";
      const rows = db.prepare(`SELECT filtered.*,p.actor_id AS assistantId,d.text IS NOT NULL AS hasDraft FROM (${filtered}) filtered
        JOIN conversation_participants p ON p.conversation_id=filtered.id AND p.role='assistant'
        LEFT JOIN conversation_drafts d ON d.conversation_id=filtered.id AND d.owner_id=filtered.ownerId ORDER BY filtered.id`)
        .all(principal.id, after ?? "", Number(includeArchived), query, query, limit + 1) as ListRow[];
      return page(rows.map(row => ({ ...row, pinned: row.pinned === 1, hasDraft: row.hasDraft === 1 })), limit, row => row.id);
    },
    organize(principal: ConversationPrincipal, conversationId: string, expectedRevision: number,
      action: "pin" | "unpin" | "archive" | "unarchive" | "delete"): Conversation {
      owner(principal);
      validateRevision(expectedRevision);
      return transaction(db, () => {
        const row = conversation(principal, conversationId);
        if (row.revision !== expectedRevision) conversationFault("CONFLICT");
        const pinned = action === "pin" ? true : action === "unpin" || action === "delete" ? false : row.pinned;
        const lifecycle = action === "archive" ? "archived" : action === "unarchive" ? "active" : action === "delete" ? "trashed" : row.lifecycle;
        if (pinned === row.pinned && lifecycle === row.lifecycle) return row;
        db.prepare("INSERT INTO conversation_flags VALUES (?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET pinned=excluded.pinned,trashed=excluded.trashed")
          .run(row.id, Number(pinned), Number(lifecycle === "trashed"));
        db.prepare("UPDATE conversations SET lifecycle=?,revision=revision+1,context_epoch=context_epoch+? WHERE id=? AND owner_id=?")
          .run(lifecycle === "trashed" ? row.lifecycle : lifecycle, Number(lifecycle !== row.lifecycle), row.id, principal.id);
        return { ...row, pinned, lifecycle, revision: row.revision + 1, contextEpoch: row.contextEpoch + Number(lifecycle !== row.lifecycle) };
      });
    },
    rename(principal: ConversationPrincipal, conversationId: string, expectedRevision: number, title: string): Conversation {
      owner(principal);
      validateText(title, CONVERSATION_LIMITS.titleBytes);
      validateRevision(expectedRevision);
      return transaction(db, () => {
        const row = writable(principal, conversationId);
        if (row.revision !== expectedRevision) conversationFault("CONFLICT");
        db.prepare("UPDATE conversations SET title=?,revision=revision+1 WHERE id=? AND owner_id=?").run(title, row.id, principal.id);
        return conversation(principal, conversationId);
      });
    },
    messages(principal: ConversationPrincipal, conversationId: string, after: number, limit: number): ConversationPage<Message, number> {
      conversation(principal, conversationId);
      validateRevision(after, 0);
      pageLimit(limit);
      const rows = db.prepare(selectMessage + " WHERE conversation_id=? AND sequence>? ORDER BY sequence LIMIT ?")
        .iterate(conversationId, after, limit + 1) as Iterable<Message>;
      return page(rows, limit, row => row.sequence);
    },
    readDraft(principal: ConversationPrincipal, conversationId: string): Draft {
      conversation(principal, conversationId);
      return draft(principal.id, conversationId);
    },
    saveDraft(principal: ConversationPrincipal, conversationId: string, expectedRevision: number, text: string | null): Draft {
      owner(principal);
      validateRevision(expectedRevision, 0);
      if (text !== null) validateText(text, CONVERSATION_LIMITS.textBytes, true);
      return transaction(db, () => {
        writable(principal, conversationId);
        const previous = draft(principal.id, conversationId);
        if (previous.revision !== expectedRevision) conversationFault("CONFLICT");
        const content = text === "" ? null : text;
        if (content === previous.text) return previous;
        const next = previous.revision + 1;
        validateRevision(next);
        db.prepare("INSERT INTO conversation_drafts VALUES (?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET revision=excluded.revision,text=excluded.text")
          .run(conversationId, principal.id, next, content);
        recordActivity(conversationId);
        return { revision: next, text: content };
      });
    },
    /** Records a synthetic acceptance only. An accepted run cannot launch execution. */
    acceptSend(principal: ConversationPrincipal, request: SendAcceptance): AcceptedSend {
      owner(principal);
      let committed=false;
      const result=transaction(db, () => {
        const {row,digest,previous}=lookup(principal,request);
        if(previous)return previous;
        if (row.lifecycle !== "active") conversationFault("CONFLICT");
        const sequence=nextSequence(row.id);
        const messageId = randomUUID(), runId = randomUUID();
        db.prepare("INSERT INTO conversation_messages VALUES (?,?,?,?,'user',?,'complete',?)")
          .run(messageId, row.id, sequence, principal.id, request.text, runId);
        db.prepare("INSERT INTO generation_runs(id,conversation_id,owner_id,client_id,idempotency_key,payload_digest,input_message_id,context_epoch,revision,state) VALUES (?,?,?,?,?,?,?,?,1,'accepted')")
          .run(runId, row.id, principal.id, request.clientId, request.idempotencyKey, digest, messageId, row.contextEpoch);
        if (request.submittedDraftRevision !== undefined) {
          db.prepare("UPDATE conversation_drafts SET text=NULL,revision=revision+1 WHERE conversation_id=? AND owner_id=? AND revision=? AND text=?")
            .run(row.id, principal.id, request.submittedDraftRevision, request.text);
        }
        db.prepare("UPDATE conversations SET revision=revision+1 WHERE id=? AND owner_id=?").run(row.id, principal.id);
        recordActivity(row.id);
        boundary("accept-before-commit");
        committed=true;
        return accepted(row.id, runId);
      });
      if(committed)boundary("accept-after-commit");
      return result;
    },
    reconcileSend(principal: ConversationPrincipal, request: SendAcceptance): SendResolution {
      fixtureOnly();
      const {previous}=lookup(principal,request);
      return previous?{state:"accepted",acceptance:previous}:{state:"not-found"};
    },
    readRun(principal: ConversationPrincipal, conversationId: string, runId: string): GenerationRun {
      return scopedRun(principal,conversationId,runId);
    },
    readResponse(principal: ConversationPrincipal, conversationId: string, runId: string): ResponseProgress {
      fixtureOnly();
      return response(scopedRun(principal,conversationId,runId));
    },
    startSyntheticRun(principal: ConversationPrincipal, conversationId: string, runId: string,
      expectedRevision: number, provider: ProviderBinding): GenerationRun {
      fixtureOnly();
      owner(principal);
      return transaction(db,()=>{
        const run=scopedRun(principal,conversationId,runId);
        currentContext(principal,run,expectedRevision);
        if(run.state!=="accepted"||provider?.provider!=="synthetic")conversationFault("CONFLICT");
        validateText(provider.model,128);
        validateText(provider.instance,128);
        db.prepare("UPDATE generation_runs SET state='running',revision=revision+1,provider=?,model=?,provider_instance=? WHERE id=?")
          .run(provider.provider,provider.model,provider.instance,run.id);
        return scopedRun(principal,conversationId,runId);
      });
    },
    checkpointSyntheticResponse(principal: ConversationPrincipal, conversationId: string, runId: string,
      expectedRevision: number, ordinal: number, text: string): ResponseProgress {
      fixtureOnly();
      owner(principal);
      validateRevision(ordinal);
      validateRevision(expectedRevision);
      if(ordinal>CONVERSATION_LIMITS.responseCheckpoints)conversationFault("INVALID_REQUEST");
      validateText(text,CONVERSATION_LIMITS.textBytes,true);
      if(text.length===0)conversationFault("INVALID_REQUEST");
      let committed=false;
      const result=transaction(db,()=>{
        const run=scopedRun(principal,conversationId,runId);
        const prior=db.prepare("SELECT text FROM generation_checkpoints WHERE run_id=? AND ordinal=?").get(run.id,ordinal) as {text:string}|undefined;
        if(prior){
          if(prior.text!==text)conversationFault("CONFLICT");
          return response(run);
        }
        currentContext(principal,run,expectedRevision);
        if(run.state!=="running")conversationFault("CONFLICT");
        const progress=response(run);
        if(ordinal!==progress.checkpoints+1)conversationFault("CONFLICT");
        const combined=(progress.message?.text??"")+text;
        if(Buffer.byteLength(combined)>CONVERSATION_LIMITS.textBytes)conversationFault("INVALID_REQUEST");
        if(progress.message){
          db.prepare("UPDATE conversation_messages SET text=? WHERE id=?").run(combined,progress.message.id);
        }else{
          const messageId=randomUUID();
          db.prepare("INSERT INTO conversation_messages VALUES (?,?,?,?,'assistant',?,'incomplete',?)")
            .run(messageId,conversationId,nextSequence(conversationId),identity.assistantId,text,run.id);
          db.prepare("INSERT INTO generation_responses(run_id,conversation_id,message_id) VALUES (?,?,?)").run(run.id,conversationId,messageId);
        }
        db.prepare("INSERT INTO generation_checkpoints VALUES (?,?,?)").run(run.id,ordinal,text);
        db.prepare("UPDATE generation_runs SET revision=revision+1 WHERE id=?").run(run.id);
        db.prepare("UPDATE conversations SET revision=revision+1 WHERE id=?").run(conversationId);
        recordActivity(conversationId);
        boundary("checkpoint-before-commit");
        committed=true;
        return response(scopedRun(principal,conversationId,runId));
      });
      if(committed)boundary("checkpoint-after-commit");
      return result;
    },
    finishSyntheticRun(principal: ConversationPrincipal, conversationId: string, runId: string,
      expectedRevision: number, outcome: SyntheticTerminalState): ResponseProgress {
      fixtureOnly();
      owner(principal);
      validateRevision(expectedRevision);
      if(!Object.hasOwn(outcomeReasons,outcome))conversationFault("INVALID_REQUEST");
      const reason=outcomeReasons[outcome];
      let committed=false;
      const result=transaction(db,()=>{
        const run=scopedRun(principal,conversationId,runId);
        if(run.state===outcome&&run.terminalReason===reason)return response(run);
        currentContext(principal,run,expectedRevision);
        if(run.state!=="running")conversationFault("CONFLICT");
        const progress=response(run);
        if(outcome==="completed"&&!progress.message)conversationFault("CONFLICT");
        if(progress.message)db.prepare("UPDATE conversation_messages SET state=? WHERE id=?")
          .run(outcome==="completed"?"complete":outcome==="failed"?"failed":"incomplete",progress.message.id);
        db.prepare("UPDATE generation_runs SET state=?,revision=revision+1 WHERE id=?").run(outcome,run.id);
        db.prepare("INSERT INTO generation_terminal VALUES (?,?)").run(run.id,reason);
        boundary("finish-before-commit");
        committed=true;
        return response(scopedRun(principal,conversationId,runId));
      });
      if(committed)boundary("finish-after-commit");
      return result;
    },
  };
}
