import type Database from "better-sqlite3";
import { transaction, version } from "../persistence/schema.js";
import { conversationFault, isConversationId, type ConversationIdentity } from "./contracts.js";

export const CONVERSATION_SCHEMA_VERSION = 5;
const safePositive = "BETWEEN 1 AND 9007199254740991";
export const CONVERSATION_V1_SCHEMA = Object.freeze({
  conversation_installation: `CREATE TABLE conversation_installation (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    installation_id TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL UNIQUE,
    assistant_id TEXT NOT NULL UNIQUE,
    CHECK(installation_id<>owner_id AND installation_id<>assistant_id AND owner_id<>assistant_id)
  ) STRICT`,
  conversations: `CREATE TABLE conversations (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL REFERENCES conversation_installation(owner_id),
    title TEXT NOT NULL CHECK(length(CAST(title AS BLOB)) BETWEEN 1 AND 256),
    revision INTEGER NOT NULL CHECK(revision ${safePositive}),
    lifecycle TEXT NOT NULL CHECK(lifecycle IN ('active','archived')),
    context_epoch INTEGER NOT NULL CHECK(context_epoch ${safePositive}),
    UNIQUE(id,owner_id)
  ) STRICT`,
  conversations_owner_idx: "CREATE INDEX conversations_owner_idx ON conversations(owner_id,id)",
  conversation_participants: `CREATE TABLE conversation_participants (
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    actor_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    PRIMARY KEY(conversation_id,actor_id),
    UNIQUE(conversation_id,actor_id,role)
  ) STRICT`,
});
const v1 = CONVERSATION_V1_SCHEMA;

const v2 = {
  conversation_messages: `CREATE TABLE conversation_messages (
    id TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    sequence INTEGER NOT NULL CHECK(sequence ${safePositive}),
    author_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    text TEXT NOT NULL CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 32768),
    state TEXT NOT NULL CHECK(state IN ('complete','incomplete','failed')),
    run_id TEXT NOT NULL,
    CHECK(role<>'user' OR state='complete'),
    UNIQUE(conversation_id,sequence),
    UNIQUE(id,conversation_id,run_id,role),
    FOREIGN KEY(conversation_id,author_id,role) REFERENCES conversation_participants(conversation_id,actor_id,role),
    FOREIGN KEY(run_id,conversation_id) REFERENCES generation_runs(id,conversation_id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  generation_runs: `CREATE TABLE generation_runs (
    id TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    client_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64),
    input_message_id TEXT NOT NULL UNIQUE,
    input_role TEXT NOT NULL DEFAULT 'user' CHECK(input_role='user'),
    context_epoch INTEGER NOT NULL CHECK(context_epoch ${safePositive}),
    revision INTEGER NOT NULL CHECK(revision ${safePositive}),
    state TEXT NOT NULL CHECK(state IN ('accepted','queued','running','cancel-requested','completed','incomplete','failed','uncertain')),
    provider TEXT,
    model TEXT,
    provider_instance TEXT,
    CHECK((provider IS NULL AND model IS NULL AND provider_instance IS NULL) OR
      (provider IS NOT NULL AND model IS NOT NULL AND provider_instance IS NOT NULL)),
    CHECK(state NOT IN ('running','cancel-requested','completed') OR provider IS NOT NULL),
    UNIQUE(id,conversation_id),
    UNIQUE(conversation_id,owner_id,client_id,idempotency_key),
    FOREIGN KEY(conversation_id,owner_id) REFERENCES conversations(id,owner_id),
    FOREIGN KEY(input_message_id,conversation_id,id,input_role)
      REFERENCES conversation_messages(id,conversation_id,run_id,role) DEFERRABLE INITIALLY DEFERRED
  ) STRICT`,
  conversation_one_input: "CREATE UNIQUE INDEX conversation_one_input ON conversation_messages(run_id) WHERE role='user'",
  conversation_drafts: `CREATE TABLE conversation_drafts (
    conversation_id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision ${safePositive}),
    text TEXT CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 32768),
    FOREIGN KEY(conversation_id,owner_id) REFERENCES conversations(id,owner_id)
  ) STRICT`,
} as const;
const v3 = {
  conversation_flags: `CREATE TABLE conversation_flags (
    conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id),
    pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
    trashed INTEGER NOT NULL CHECK(trashed IN (0,1)),
    CHECK(trashed=0 OR pinned=0)
  ) STRICT`,
};
const v4 = {
  conversation_activity: `CREATE TABLE conversation_activity (
    conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES conversations(id),
    ordinal INTEGER NOT NULL UNIQUE CHECK(ordinal ${safePositive})
  ) STRICT`,
};
const v5 = {
  generation_responses: `CREATE TABLE generation_responses (
    run_id TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'assistant' CHECK(role='assistant'),
    FOREIGN KEY(run_id,conversation_id) REFERENCES generation_runs(id,conversation_id),
    FOREIGN KEY(message_id,conversation_id,run_id,role) REFERENCES conversation_messages(id,conversation_id,run_id,role)
  ) STRICT`,
  generation_checkpoints: `CREATE TABLE generation_checkpoints (
    run_id TEXT NOT NULL REFERENCES generation_responses(run_id),
    ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND 256),
    text TEXT NOT NULL CHECK(length(CAST(text AS BLOB)) BETWEEN 1 AND 32768),
    PRIMARY KEY(run_id,ordinal)
  ) STRICT`,
  generation_terminal: `CREATE TABLE generation_terminal (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES generation_runs(id),
    reason TEXT NOT NULL CHECK(reason IN ('confirmed-completion','confirmed-incomplete','generation-failed','outcome-unknown','process-interruption','legacy-unrecorded'))
  ) STRICT`,
};
const schemaByVersion: ReadonlyArray<Record<string, string>> = [
  {},v1,{ ...v1,...v2 },{ ...v1,...v2,...v3 },{ ...v1,...v2,...v3,...v4 },{ ...v1,...v2,...v3,...v4,...v5 },
];

const normalize = (sql: string) => sql.trim().replace(/\s+/g, " ");
function checkSchema(db: Database.Database, expected: Record<string, string>): void {
  const rows = db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all() as { name: string; sql: string }[];
  if (rows.length !== Object.keys(expected).length || rows.some(row =>
    !Object.hasOwn(expected, row.name) || normalize(row.sql) !== normalize(expected[row.name]!))) conversationFault("INCOMPATIBLE");
  if (db.pragma("quick_check", { simple: true }) !== "ok" ||
      (db.pragma("foreign_key_check") as unknown[]).length) conversationFault("RECOVERY_REQUIRED");
}
function checkBinding(db: Database.Database, identity: ConversationIdentity): void {
  const row = db.prepare("SELECT installation_id AS installationId,owner_id AS ownerId,assistant_id AS assistantId FROM conversation_installation WHERE singleton=1").get() as ConversationIdentity | undefined;
  if (!row || row.installationId !== identity.installationId ||
      row.ownerId !== identity.ownerId || row.assistantId !== identity.assistantId) conversationFault("DENIED");
  const invalid = db.prepare(`SELECT 1 FROM conversation_participants p
    JOIN conversations c ON c.id=p.conversation_id
    WHERE (p.role='user' AND p.actor_id<>c.owner_id)
       OR (p.role='assistant' AND p.actor_id<>?) LIMIT 1`).get(identity.assistantId);
  const missing = db.prepare(`SELECT 1 FROM conversations c
    WHERE NOT EXISTS(SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id=c.id AND p.actor_id=c.owner_id AND p.role='user')
      OR NOT EXISTS(SELECT 1 FROM conversation_participants p
      WHERE p.conversation_id=c.id AND p.actor_id=? AND p.role='assistant') LIMIT 1`).get(identity.assistantId);
  if (invalid || missing) conversationFault("RECOVERY_REQUIRED");
}

function checkResponseIntegrity(db: Database.Database): void {
  // Check both completeness of the checkpoint sequence and its exact materialized text.
  const badResponse = db.prepare(`SELECT 1 FROM generation_responses r JOIN conversation_messages m ON m.id=r.message_id
    JOIN generation_runs g ON g.id=r.run_id
    LEFT JOIN generation_checkpoints c ON c.run_id=r.run_id
    GROUP BY r.run_id HAVING COUNT(c.ordinal)=0 OR COUNT(c.ordinal)<>MAX(c.ordinal)
    OR m.text<>group_concat(c.text,'' ORDER BY c.ordinal)
    OR m.state<>CASE g.state WHEN 'completed' THEN 'complete' WHEN 'failed' THEN 'failed' ELSE 'incomplete' END
    OR g.state='accepted' LIMIT 1`).get();
  const badOutcome = db.prepare(`SELECT 1 FROM generation_runs g LEFT JOIN generation_terminal t ON t.run_id=g.id
    WHERE CASE g.state
     WHEN 'completed' THEN COALESCE(t.reason,'') NOT IN ('confirmed-completion','legacy-unrecorded')
     WHEN 'incomplete' THEN COALESCE(t.reason,'') NOT IN ('confirmed-incomplete','legacy-unrecorded')
     WHEN 'failed' THEN COALESCE(t.reason,'') NOT IN ('generation-failed','legacy-unrecorded')
     WHEN 'uncertain' THEN COALESCE(t.reason,'') NOT IN ('outcome-unknown','process-interruption','legacy-unrecorded')
     ELSE t.reason IS NOT NULL END
    OR (t.reason='confirmed-completion' AND NOT EXISTS(SELECT 1 FROM generation_responses r WHERE r.run_id=g.id))
    LIMIT 1`).get();
  if(badResponse||badOutcome)conversationFault("RECOVERY_REQUIRED");
}

/** Offline, read-only validation used by managed snapshot and package maintenance. */
export function inspectConversationSchema(db: Database.Database, identity: ConversationIdentity): { version: number; tables: string[] } {
  const current = version(db), expected = schemaByVersion[current];
  if (!expected || current === 0) conversationFault("INCOMPATIBLE");
  checkSchema(db, expected);
  checkBinding(db, identity);
  if (current >= 4 && db.prepare("SELECT 1 FROM conversations c LEFT JOIN conversation_activity a ON a.conversation_id=c.id WHERE a.ordinal IS NULL LIMIT 1").get()) conversationFault("RECOVERY_REQUIRED");
  if (current >= 5) checkResponseIntegrity(db);
  const tables = Object.entries(expected).filter(([,sql])=>sql.startsWith("CREATE TABLE")).map(([name])=>name).sort();
  return {version:current,tables};
}

export function initializeConversationSchema(db: Database.Database, identity: ConversationIdentity): void {
  const ids = [identity.installationId, identity.ownerId, identity.assistantId];
  if (!ids.every(isConversationId) || new Set(ids).size !== 3) conversationFault("INVALID_REQUEST");
  db.pragma("foreign_keys = ON");
  transaction(db, () => {
    const current = version(db);
    const supported=schemaByVersion[current];
    if (!supported) conversationFault("INCOMPATIBLE");
    checkSchema(db, supported);
    if (current === 0) {
      for (const sql of Object.values(v1)) db.exec(sql);
      db.prepare("INSERT INTO conversation_installation VALUES (1,?,?,?)").run(...ids);
    }
    checkBinding(db, identity);
    if (current < 2) {
      for (const sql of Object.values(v2)) db.exec(sql);
      checkSchema(db, { ...v1, ...v2 });
      db.pragma("user_version = 2");
    }
    if (current < 3) {
      db.exec(v3.conversation_flags);
      checkSchema(db, { ...v1, ...v2, ...v3 });
      db.pragma("user_version = 3");
    }
    if (current < 4) {
      db.exec(v4.conversation_activity);
      db.exec("INSERT INTO conversation_activity SELECT id,ROW_NUMBER() OVER (ORDER BY rowid) FROM conversations");
      checkSchema(db, { ...v1, ...v2, ...v3, ...v4 });
      db.pragma("user_version = 4");
    }
    if (db.prepare("SELECT 1 FROM conversations c LEFT JOIN conversation_activity a ON a.conversation_id=c.id WHERE a.ordinal IS NULL LIMIT 1").get()) conversationFault("RECOVERY_REQUIRED");
    if (current < 5) {
      for (const sql of Object.values(v5)) db.exec(sql);
      db.exec("INSERT INTO generation_terminal SELECT id,'legacy-unrecorded' FROM generation_runs WHERE state IN ('completed','incomplete','failed','uncertain')");
      checkSchema(db, schemaByVersion[5]!);
      db.pragma("user_version = 5");
    }
    checkResponseIntegrity(db);
    // The previous process may have acted. Recovery records uncertainty without replay.
    db.exec("INSERT INTO generation_terminal SELECT id,'process-interruption' FROM generation_runs WHERE state IN ('queued','running','cancel-requested')");
    db.exec("UPDATE generation_runs SET state='uncertain',revision=revision+1 WHERE state IN ('queued','running','cancel-requested')");
  });
}
