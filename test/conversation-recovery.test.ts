import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import Database from "better-sqlite3";
import { CONVERSATION_LIMITS, type ConversationPrincipal, type GenerationRun, type ResponseProgress } from "../src/conversations/contracts.js";
import { openBoundConversationDatabase, openConversationStore, type ConversationBoundary } from "../src/conversations/store.js";

const binding = { installationId: randomUUID(), ownerId: randomUUID(), assistantId: randomUUID() };
const owner: ConversationPrincipal = { installationId: binding.installationId, id: binding.ownerId, role: "user" };
const synthetic = { provider: "synthetic", model: "literal-fixture", instance: "one" };
const storeUrl = new URL("../src/conversations/store.js", import.meta.url).href;

function fixture() {
  const root = mkdtempSync(resolve(".fixtures/m1-c-run-"));
  const store = openConversationStore(root, binding);
  const conversation = store.create(owner, "Synthetic recovery");
  const request = { conversationId: conversation.id, clientId: randomUUID(), idempotencyKey: randomUUID(), text: "Draft to accept", submittedDraftRevision: 1 };
  store.saveDraft(owner, conversation.id, 0, request.text);
  return { root, store, conversation, request };
}
function crashChild(root: string, boundary: ConversationBoundary, body: string): string {
  const input = "import {writeSync} from 'node:fs';import {openConversationStore} from "+JSON.stringify(storeUrl)+";\n"+
    "let armed=false;\n"+
    "const s=openConversationStore("+JSON.stringify(root)+","+JSON.stringify(binding)+
    ",{onBoundary(point){if(armed&&point==="+JSON.stringify(boundary)+")process.exit(86);}});\n"+
    body+"\nprocess.exit(87);";
  const child = spawnSync(process.execPath, ["--input-type=module", "-"], { input, encoding: "utf8", timeout: 8000 });
  assert.equal(child.status, 86, child.stderr || child.error?.message);
  return child.stdout;
}
function crashAccept(root: string, boundary: ConversationBoundary, request: unknown): void {
  crashChild(root,boundary,"armed=true;s.acceptSend("+JSON.stringify(owner)+","+JSON.stringify(request)+");");
}
function crashRun(root: string, boundary: ConversationBoundary, run: GenerationRun, first: string, effect: string): ResponseProgress {
  const args=[owner,run.conversationId,run.id].map(value=>JSON.stringify(value)).join(",");
  const body="const started=s.startSyntheticRun("+args+","+run.revision+","+JSON.stringify(synthetic)+");\n"+
    "const partial=s.checkpointSyntheticResponse("+args+",started.revision,1,"+JSON.stringify(first)+");\n"+
    "writeSync(1,JSON.stringify(partial));armed=true;\n"+
    "s."+effect.replace("ARGS",args)+";";
  return JSON.parse(crashChild(root,boundary,body)) as ResponseProgress;
}

test("acceptance interruption before commit leaves no record; reconciliation is read-only", () => {
  const { root, store, conversation, request } = fixture();
  const before=store.open(owner,conversation.id).conversation;
  const order=store.sidebar(owner,null,100);
  store.close();
  crashAccept(root,"accept-before-commit",request);
  const recovered=openConversationStore(root,binding);
  try {
    assert.deepEqual(recovered.reconcileSend(owner,request),{state:"not-found"});
    assert.deepEqual(recovered.reconcileSend(owner,request),{state:"not-found"});
    assert.deepEqual(recovered.readDraft(owner,conversation.id),{revision:1,text:request.text});
    assert.deepEqual(recovered.messages(owner,conversation.id,0,100).items,[]);
    assert.deepEqual(recovered.open(owner,conversation.id).conversation,before);
    assert.deepEqual(recovered.sidebar(owner,null,100),order);
  } finally { recovered.close(); }
});

test("commit without an acknowledgement resolves the same message/run exactly once and preserves newer edits", () => {
  const {root,store,conversation,request}=fixture();
  store.saveDraft(owner,conversation.id,1,"Newer private text");
  store.close();
  crashAccept(root,"accept-after-commit",request);
  const recovered=openConversationStore(root,binding);
  try{
    const result=recovered.reconcileSend(owner,request);
    assert.equal(result.state,"accepted");
    assert.equal(result.acceptance.run.state,"accepted");
    assert.equal(result.acceptance.run.provider,null);
    assert.equal(result.acceptance.run.terminalReason,null);
    assert.equal(result.acceptance.run.inputMessageId,result.acceptance.message.id);
    assert.deepEqual(recovered.acceptSend(owner,request),result.acceptance);
    assert.deepEqual(recovered.messages(owner,conversation.id,0,100).items,[result.acceptance.message]);
    assert.deepEqual(recovered.readDraft(owner,conversation.id),{revision:2,text:"Newer private text"});
    assert.throws(()=>recovered.reconcileSend(owner,{...request,submittedDraftRevision:2}),{code:"CONFLICT"});
    assert.throws(()=>recovered.acceptSend(owner,{...request,text:"Different text"}),{code:"CONFLICT"});
    assert.deepEqual(recovered.reconcileSend(owner,{...request,clientId:randomUUID()}),{state:"not-found"});
    assert.throws(()=>recovered.reconcileSend({...owner,id:binding.assistantId,role:"assistant"},request),{code:"DENIED"});
  }finally{recovered.close();}
});

test("checkpoints preserve one stable response and reject out-of-order, conflicting and over-limit writes", () => {
  const {store,conversation,request}=fixture();
  try{
    const {run}=store.acceptSend(owner,request);
    const running=store.startSyntheticRun(owner,conversation.id,run.id,run.revision,synthetic);
    const write=(revision:number,ordinal:number,text:string)=>store.checkpointSyntheticResponse(owner,conversation.id,run.id,revision,ordinal,text);
    assert.throws(()=>store.finishSyntheticRun(owner,conversation.id,run.id,running.revision,"completed"),{code:"CONFLICT"});
    const a=write(running.revision,1,"Moon ");
    assert.equal(a.message?.state,"incomplete");
    assert.equal(a.message?.sequence,2);
    assert.equal(a.message?.authorId,binding.assistantId);
    assert.deepEqual(write(running.revision,1,"Moon "),a);
    assert.throws(()=>write(a.run.revision,1,"Other "),{code:"CONFLICT"});
    assert.throws(()=>write(a.run.revision,3,"Gap"),{code:"CONFLICT"});
    assert.throws(()=>write(running.revision,2,"Stale"),{code:"CONFLICT"});
    assert.throws(()=>write(a.run.revision,CONVERSATION_LIMITS.responseCheckpoints+1,"Outside"),{code:"INVALID_REQUEST"});
    assert.throws(()=>write(a.run.revision,2,"x".repeat(CONVERSATION_LIMITS.textBytes)),{code:"INVALID_REQUEST"});
    assert.deepEqual(store.readResponse(owner,conversation.id,run.id),a);
    const b=write(a.run.revision,2,"🌙");
    assert.equal(b.message?.id,a.message?.id);
    assert.equal(b.message?.text,"Moon 🌙");
    assert.equal(b.checkpoints,2);
    assert.deepEqual(store.readDraft(owner,conversation.id),{revision:2,text:null});
    const completed=store.finishSyntheticRun(owner,conversation.id,run.id,b.run.revision,"completed");
    assert.equal(completed.run.state,"completed");
    assert.equal(completed.run.terminalReason,"confirmed-completion");
    assert.equal(completed.message?.state,"complete");
    assert.deepEqual(store.finishSyntheticRun(owner,conversation.id,run.id,b.run.revision,"completed"),completed);
    assert.throws(()=>write(completed.run.revision,3,"Late"),{code:"CONFLICT"});
    assert.deepEqual(store.messages(owner,conversation.id,0,100).items.map(m=>m.sequence),[1,2]);
  }finally{store.close();}
});

test("explicit failure, known incomplete, and unknown outcome are distinct and retain only durable text", () => {
  for(const [state,reason,messageState] of [
    ["failed","generation-failed","failed"],["incomplete","confirmed-incomplete","incomplete"],["uncertain","outcome-unknown","incomplete"],
  ] as const){
    const {root,store,conversation,request}=fixture();
    const {run}=store.acceptSend(owner,request);
    const running=store.startSyntheticRun(owner,conversation.id,run.id,run.revision,synthetic);
    const partial=store.checkpointSyntheticResponse(owner,conversation.id,run.id,running.revision,1,"Known prefix");
    const final=store.finishSyntheticRun(owner,conversation.id,run.id,partial.run.revision,state);
    assert.equal(final.run.terminalReason,reason);
    assert.equal(final.message?.state,messageState);
    assert.equal(final.message?.text,"Known prefix");
    store.close();
    const reopened=openConversationStore(root,binding);
    try{assert.deepEqual(reopened.readResponse(owner,conversation.id,run.id),final);}
    finally{reopened.close();}
  }
});

test("interruption before and after a checkpoint commit retains exactly the acknowledged-or-durable prefix", () => {
  for(const committed of [false,true]){
    const {root,store,conversation,request}=fixture();
    const {run}=store.acceptSend(owner,request);
    store.close();
    const first=crashRun(root,committed?"checkpoint-after-commit":"checkpoint-before-commit",run,"Known ",
      'checkpointSyntheticResponse(ARGS,partial.run.revision,2,"tail")');
    for(let retry=0;retry<2;retry++){
      const recovered=openConversationStore(root,binding);
      try{
        const saved=recovered.readResponse(owner,conversation.id,run.id);
        assert.equal(saved.run.state,"uncertain");
        assert.equal(saved.run.terminalReason,"process-interruption");
        assert.equal(saved.run.revision,first.run.revision+(committed?2:1));
        assert.equal(saved.message?.id,first.message?.id);
        assert.equal(saved.message?.state,"incomplete");
        assert.equal(saved.message?.text,committed?"Known tail":"Known ");
        assert.equal(saved.checkpoints,committed?2:1);
        assert.throws(()=>recovered.startSyntheticRun(owner,conversation.id,run.id,saved.run.revision,synthetic),{code:"CONFLICT"});
        assert.throws(()=>recovered.checkpointSyntheticResponse(owner,conversation.id,run.id,saved.run.revision,saved.checkpoints+1,"no replay"),{code:"CONFLICT"});
        assert.equal(recovered.messages(owner,conversation.id,0,100).items.length,2);
      }finally{recovered.close();}
    }
  }
});

test("a lost completion acknowledgment is recoverable only after the terminal commit", () => {
  for(const committed of [false,true]){
    const {root,store,conversation,request}=fixture();
    const {run}=store.acceptSend(owner,request);
    store.close();
    const partial=crashRun(root,committed?"finish-after-commit":"finish-before-commit",run,"Durable output",
      'finishSyntheticRun(ARGS,partial.run.revision,"completed")');
    const recovered=openConversationStore(root,binding);
    try{
      const result=recovered.readResponse(owner,conversation.id,run.id);
      assert.equal(result.run.state,committed?"completed":"uncertain");
      assert.equal(result.run.terminalReason,committed?"confirmed-completion":"process-interruption");
      assert.equal(result.message?.state,committed?"complete":"incomplete");
      assert.equal(result.message?.text,partial.message?.text);
      assert.equal(result.checkpoints,1);
    }finally{recovered.close();}
  }
});

test("fixture generation is unavailable on the managed store and stale context cannot accept output", () => {
  const {root,store,conversation,request}=fixture();
  const {run}=store.acceptSend(owner,request);
  assert.throws(()=>store.startSyntheticRun(owner,conversation.id,run.id,run.revision,{...synthetic,provider:"live"}),{code:"CONFLICT"});
  const other=store.create(owner,"Other scope");
  assert.throws(()=>store.startSyntheticRun(owner,other.id,run.id,run.revision,synthetic),{code:"NOT_FOUND"});
  const running=store.startSyntheticRun(owner,conversation.id,run.id,run.revision,synthetic);
  const row=store.open(owner,conversation.id).conversation;
  const archived=store.organize(owner,row.id,row.revision,"archive");
  store.organize(owner,row.id,archived.revision,"unarchive");
  assert.throws(()=>store.checkpointSyntheticResponse(owner,conversation.id,run.id,running.revision,1,"old context"),{code:"CONFLICT"});
  store.close();
  const managed=openBoundConversationDatabase(root,binding);
  try{
    assert.throws(()=>managed.reconcileSend(owner,request),{code:"DENIED"});
    assert.throws(()=>managed.startSyntheticRun(owner,conversation.id,run.id,run.revision,synthetic),{code:"DENIED"});
    assert.throws(()=>managed.checkpointSyntheticResponse(owner,conversation.id,run.id,run.revision,1,"payload"),{code:"DENIED"});
    assert.throws(()=>managed.finishSyntheticRun(owner,conversation.id,run.id,run.revision,"completed"),{code:"DENIED"});
    assert.equal(managed.messages(owner,conversation.id,0,100).items.length,1);
  }finally{managed.close();}
});

test("schema 4 migration preserves accepted records and detects missing or altered checkpoints", () => {
  const {root,store,conversation,request}=fixture();
  const accepted=store.acceptSend(owner,request);
  store.close();
  const file=join(root,"conversations.sqlite");
  const old=new Database(file);
  old.exec("DROP TABLE generation_checkpoints; DROP TABLE generation_responses; DROP TABLE generation_terminal; PRAGMA user_version=4;");
  old.close();
  const migrated=openConversationStore(root,binding);
  assert.deepEqual(migrated.reconcileSend(owner,request),{state:"accepted",acceptance:accepted});
  const run=migrated.startSyntheticRun(owner,conversation.id,accepted.run.id,accepted.run.revision,synthetic);
  migrated.checkpointSyntheticResponse(owner,conversation.id,run.id,run.revision,1,"Stored");
  migrated.close();
  const corrupt=new Database(file);
  corrupt.exec("UPDATE generation_checkpoints SET text='Altered'");
  corrupt.close();
  assert.throws(()=>openConversationStore(root,binding),{code:"RECOVERY_REQUIRED"});
  const missing=new Database(file);
  missing.exec("DELETE FROM generation_checkpoints");
  missing.close();
  assert.throws(()=>openConversationStore(root,binding),{code:"RECOVERY_REQUIRED"});
});
