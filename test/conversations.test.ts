import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import Database from "better-sqlite3";
import { CONVERSATION_LIMITS, type ConversationPrincipal } from "../src/conversations/contracts.js";
import { CONVERSATION_SCHEMA_VERSION, CONVERSATION_V1_SCHEMA } from "../src/conversations/schema.js";
import { openConversationStore } from "../src/conversations/store.js";

const identity = { installationId: randomUUID(), ownerId: randomUUID(), assistantId: randomUUID() };
const owner: ConversationPrincipal = { installationId: identity.installationId, id: identity.ownerId, role: "user" };
const clientId = randomUUID();
const fixture = () => mkdtempSync(resolve(".fixtures/m1-c-"));
const file = (root: string) => join(root, "conversations.sqlite");
const send = (conversationId: string, text = "Synthetic message") => ({ conversationId, clientId, idempotencyKey: randomUUID(), text });
function processExit(input: string): void {
  const result = spawnSync(process.execPath, ["--input-type=module", "-"], { input, encoding: "utf8", timeout: 8000 });
  assert.equal(result.status, 86, result.stderr || String(result.error));
}

test("stable participants, owner-scoped keyset pages and revision conflicts survive reopen", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  const first = store.create(owner, "First");
  const second = store.create(owner, "Second");
  const page = store.list(owner, null, 1);
  assert.equal(page.items.length, 1);
  assert.ok(page.next);
  assert.deepEqual([...page.items, ...store.list(owner, page.next, 1).items].map(row => row.id), [first.id, second.id].sort());
  assert.deepEqual(store.open(owner, first.id).participants, [
    { id: identity.ownerId, role: "user" }, { id: identity.assistantId, role: "assistant" },
  ]);
  const renamed = store.rename(owner, first.id, 1, "Renamed");
  assert.equal(renamed.revision, 2);
  assert.throws(() => store.rename(owner, first.id, 1, "stale"), { code: "CONFLICT" });
  assert.equal(renamed.contextEpoch, 1);
  store.close();
  const reopened = openConversationStore(root, identity);
  try { assert.deepEqual(reopened.open(owner, first.id).conversation, renamed); }
  finally { reopened.close(); }
});

test("draft isolation and cleared-draft revision fences across conversations and restart", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  const a = store.create(owner, "A"), b = store.create(owner, "B");
  const saved = store.saveDraft(owner, a.id, 0, "private canary");
  assert.deepEqual(saved, { revision: 1, text: "private canary" });
  assert.deepEqual(store.readDraft(owner, b.id), { revision: 0, text: null });
  assert.deepEqual(store.messages(owner, a.id, 0, 100), { items: [], next: null });
  assert.ok(!JSON.stringify(store.open(owner, a.id)).includes("private canary"));
  const assistant = { ...owner, id: identity.assistantId, role: "assistant" } as const;
  const foreign = { ...owner, id: randomUUID() };
  const foreignInstallation = { ...owner, installationId: randomUUID() };
  for (const principal of [assistant, foreign, foreignInstallation, { ...assistant, role: "user" } as const]) {
    assert.throws(() => store.readDraft(principal, a.id), { code: "DENIED" });
    assert.throws(() => store.saveDraft(principal, a.id, 1, "no"), { code: "DENIED" });
    assert.throws(() => store.messages(principal, a.id, 0, 10), { code: "DENIED" });
    assert.throws(() => store.acceptSend(principal, send(a.id)), { code: "DENIED" });
  }
  assert.throws(() => store.readDraft(owner, randomUUID()), { code: "NOT_FOUND" });
  store.close();
  const reopened = openConversationStore(root, identity);
  try {
    assert.deepEqual(reopened.readDraft(owner, a.id), saved);
    assert.deepEqual(reopened.saveDraft(owner, a.id, 1, null), { revision: 2, text: null });
    assert.throws(() => reopened.saveDraft(owner, a.id, 0, "stale"), { code: "CONFLICT" });
  } finally { reopened.close(); }
});

test("send acceptance is atomic, idempotent, owner/client/conversation scoped and never overwrites newer drafts", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  try {
    const a = store.create(owner, "A"), b = store.create(owner, "B");
    store.saveDraft(owner, a.id, 0, "first");
    const request = { ...send(a.id, "first"), submittedDraftRevision: 1 };
    const initial = store.acceptSend(owner, request);
    assert.deepEqual(store.readDraft(owner, a.id), { revision: 2, text: null });
    assert.equal(initial.message.sequence, 1);
    assert.equal(initial.run.inputMessageId, initial.message.id);
    assert.equal(initial.run.state, "accepted");
    assert.equal(initial.run.provider, null);
    store.saveDraft(owner, a.id, 2, "newer");
    assert.deepEqual(store.acceptSend(owner, request), initial);
    assert.throws(() => store.acceptSend(owner, { ...request, text: "changed" }), { code: "CONFLICT" });
    const next = store.acceptSend(owner, { ...request, clientId: randomUUID() });
    assert.equal(next.message.sequence, 2);
    const other = store.acceptSend(owner, { ...request, conversationId: b.id });
    assert.equal(other.message.sequence, 1);
    assert.deepEqual(store.readDraft(owner, a.id), { revision: 3, text: "newer" });
    assert.throws(() => store.readRun(owner, b.id, initial.run.id), { code: "NOT_FOUND" });
    assert.equal(store.open(owner, a.id).conversation.revision, 3);
    assert.deepEqual(store.messages(owner, a.id, 1, 100).items, [next.message]);
  } finally { store.close(); }
});

test("bounded UTF-8 inputs and ordered pagination over 50 conversations and 1000 messages", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  try {
    const conversations = Array.from({ length: 50 }, (_, n) => store.create(owner, "Conversation " + n));
    const first = conversations[0]!;
    // Include a long thread to exercise paging past the old 200-message ceiling.
    for (let n = 0; n < 1000; n++) store.acceptSend(owner, send(n < 300 ? first.id : conversations[1 + n % 49]!.id));
    const sequences: number[] = [];
    let after = 0;
    while (true) {
      const result = store.messages(owner, first.id, after, CONVERSATION_LIMITS.pageItems);
      sequences.push(...result.items.map(row => row.sequence));
      if (result.next === null) break;
      after = result.next;
    }
    assert.deepEqual(sequences, Array.from({ length: 300 }, (_, n) => n + 1));
    assert.equal(store.list(owner, null, 100).items.length, 50);
    assert.throws(() => store.messages(owner, first.id, 0, 101), { code: "INVALID_REQUEST" });
    assert.throws(() => store.saveDraft(owner, first.id, 0, "🌙".repeat(8193)), { code: "INVALID_REQUEST" });
    assert.throws(() => store.acceptSend(owner, send(first.id, "\ud800")), { code: "INVALID_REQUEST" });
    const exact = "🌙".repeat(8192);
    store.acceptSend(owner, send(first.id, exact));
    store.acceptSend(owner, send(first.id, exact));
    const bounded = store.messages(owner, first.id, 300, 100);
    assert.equal(bounded.items.length, 1);
    assert.equal(bounded.items[0]?.text, exact);
    assert.equal(bounded.next, 301);
  } finally { store.close(); }
});

test("ordered migration upgrades an existing version 1 database and rejects a different binding", () => {
  const root = fixture();
  const prior = new Database(file(root));
  const conversationId = randomUUID();
  for (const sql of Object.values(CONVERSATION_V1_SCHEMA)) prior.exec(sql);
  prior.prepare("INSERT INTO conversation_installation VALUES (1,?,?,?)").run(identity.installationId, identity.ownerId, identity.assistantId);
  prior.prepare("INSERT INTO conversations VALUES (?,?,?,2,'active',1)").run(conversationId, identity.ownerId, "Existing conversation");
  prior.prepare("INSERT INTO conversation_participants VALUES (?,?,'user'),(?,?,'assistant')")
    .run(conversationId, identity.ownerId, conversationId, identity.assistantId);
  prior.pragma("user_version = 1");
  prior.close();
  assert.throws(() => openConversationStore(root, { ...identity, ownerId: randomUUID() }), { code: "DENIED" });
  const before = new Database(file(root), { readonly: true });
  assert.equal(before.pragma("user_version", { simple: true }), 1);
  assert.equal(before.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversation_drafts'").get(), undefined);
  before.close();
  const upgraded = openConversationStore(root, identity);
  assert.equal(upgraded.open(owner, conversationId).conversation.revision, 2);
  assert.deepEqual(upgraded.readDraft(owner, conversationId), { revision: 0, text: null });
  upgraded.close();
  const verified = new Database(file(root), { readonly: true });
  assert.equal(verified.pragma("user_version", { simple: true }), CONVERSATION_SCHEMA_VERSION);
  verified.close();
});

test("wrong root, unexpected schema, future version and broken references fail closed", () => {
  assert.throws(() => openConversationStore(resolve(".fixtures"), identity), { code: "INVALID_REQUEST" });
  for (const [sql, code] of [
    ["CREATE TABLE extra (id INTEGER)", "INCOMPATIBLE"],
    ["PRAGMA user_version=99", "INCOMPATIBLE"],
    ["PRAGMA foreign_keys=OFF; DELETE FROM conversations", "RECOVERY_REQUIRED"],
  ] as const) {
    const root = fixture();
    const store = openConversationStore(root, identity);
    store.create(owner, "Synthetic");
    store.close();
    const db = new Database(file(root));
    db.exec(sql);
    db.close();
    const before = readFileSync(file(root));
    assert.throws(() => openConversationStore(root, identity), { code });
    assert.deepEqual(readFileSync(file(root)), before);
  }
});

test("a second store cannot run recovery against an active SQLite owner", () => {
  const root = fixture();
  const active = openConversationStore(root, identity);
  try {
    const conversation = active.create(owner, "Single owner");
    assert.throws(() => openConversationStore(root, identity), { code: "SQLITE_BUSY" });
    assert.equal(active.open(owner, conversation.id).conversation.title, "Single owner");
  } finally { active.close(); }
  openConversationStore(root, identity).close();
});

test("clearing the only draft hides an unnamed empty Recents entry without dropping a named conversation", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  const landing = store.createDraft(owner, "Only draft").conversation;
  const named = store.createDraft(owner, "Named draft").conversation;
  store.rename(owner, named.id, named.revision, "Kept title");
  const explicit = store.create(owner, "New chat");
  store.saveDraft(owner, explicit.id, 0, "Explicit conversation");
  for (const row of [landing,named,explicit]) store.saveDraft(owner,row.id,1,null);
  store.close();
  const reopened = openConversationStore(root, identity);
  try {
    const items = reopened.sidebar(owner,null,100).items.map(row=>row.id);
    assert.ok(!items.includes(landing.id));
    assert.ok(items.includes(named.id));
    assert.ok(items.includes(explicit.id));
    assert.deepEqual(reopened.readDraft(owner,landing.id),{revision:2,text:null});
    reopened.saveDraft(owner,landing.id,2,"Typed again");
    assert.equal(reopened.sidebar(owner,null,100).items.filter(row=>row.id===landing.id).length,1);
  } finally { reopened.close(); }
});

test("process exit after commit retains one message and run; interrupted work is never replayed", () => {
  const root = fixture();
  const store = openConversationStore(root, identity);
  const conversation = store.create(owner, "Restart");
  const request = { ...send(conversation.id, "synthetic draft"), submittedDraftRevision: 1 };
  store.saveDraft(owner, conversation.id, 0, request.text);
  store.close();
  const module = new URL("../src/conversations/store.js", import.meta.url).href;
  processExit("import {openConversationStore} from " + JSON.stringify(module) + ";\n" +
    "const store=openConversationStore(" + JSON.stringify(root) + "," + JSON.stringify(identity) + ");\n" +
    "store.acceptSend(" + JSON.stringify(owner) + "," + JSON.stringify(request) + ");process.exit(86);");
  const resumed = openConversationStore(root, identity);
  const accepted = resumed.acceptSend(owner, request);
  assert.equal(resumed.messages(owner, conversation.id, 0, 100).items.length, 1);
  assert.deepEqual(resumed.readDraft(owner, conversation.id), { revision: 2, text: null });
  assert.equal(accepted.run.state, "accepted");
  resumed.close();
  processExit("import Database from 'better-sqlite3';const db=new Database(" + JSON.stringify(file(root)) + ");" +
    "db.exec(\"BEGIN IMMEDIATE;UPDATE generation_runs SET state='failed';UPDATE conversation_drafts SET text='uncommitted';\");process.exit(86);");
  const afterAborted = openConversationStore(root, identity);
  assert.equal(afterAborted.readRun(owner, conversation.id, accepted.run.id).state, "accepted");
  assert.deepEqual(afterAborted.readDraft(owner, conversation.id), { revision: 2, text: null });
  afterAborted.close();
  const prior = new Database(file(root));
  prior.exec("UPDATE generation_runs SET state='running',provider='fixture',model='synthetic',provider_instance='fixture-1'");
  prior.close();
  for (let restart = 0; restart < 2; restart++) {
    const recovered = openConversationStore(root, identity);
    try {
      assert.deepEqual(recovered.readRun(owner, conversation.id, accepted.run.id), {
        ...accepted.run, state: "uncertain", revision: 2, terminalReason: "process-interruption",
        provider: { provider: "fixture", model: "synthetic", instance: "fixture-1" },
      });
      assert.equal(recovered.messages(owner, conversation.id, 0, 100).items.length, 1);
    } finally { recovered.close(); }
  }
});
