import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Conversation, ConversationListEntry, ConversationPage, ConversationSummary, Message, Participant } from '../../../src/conversations/contracts.js';
import type { ConversationOperation } from '../../../src/conversations/link.js';

type WireDraft = {revision:number;textBase64:string|null};
type WireMessage = Omit<Message,'text'> & {textBase64:string};
type Action = 'pin'|'unpin'|'rename'|'archive'|'unarchive'|'delete';
const bytes=(text:string)=>new TextEncoder().encode(text);
const encode=(text:string)=>btoa(String.fromCharCode(...bytes(text)));
const decode=(text:string)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(atob(text),ch=>ch.charCodeAt(0)));
const draftText=(draft:WireDraft)=>draft.textBase64===null?'':decode(draft.textBase64);
const label=(c:Conversation)=>c.title;

export function useConversationHome(enabled:boolean) {
 const [rows,setRows]=useState<ConversationSummary[]>([]);
 const [sidebarNext,setSidebarNext]=useState<number|null>(null);
 const [selected,setSelected]=useState<Conversation|null>(null);
 const [participants,setParticipants]=useState<Participant[]>([]);
 const [history,setHistory]=useState<Message[]>([]);
 const [next,setNext]=useState<number|null>(null);
 const [text,setText]=useState('');
 const [status,setStatus]=useState('');
 const [error,setError]=useState('');
 const [changing,setChanging]=useState(false);
 const [query,setQuery]=useState('');
 const queryNow=useRef(query);
 queryNow.current=query;
 const [matches,setMatches]=useState<ConversationListEntry[]>([]);
 const [searchNext,setSearchNext]=useState<string|null>(null);
 const [searched,setSearched]=useState(false);
 const [rename,setRename]=useState<Conversation|null>(null);
 const [newTitle,setNewTitle]=useState('');
 const draft=useRef({conversation:null as Conversation|null,text:'',saved:'',revision:0,blocked:false});
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const saving=useRef<Promise<boolean>|null>(null);
 const queue=useRef<Promise<unknown>>(Promise.resolve());
 const enabledNow=useRef(enabled);
 enabledNow.current=enabled;
 const navigationEpoch=useRef(0);
 const changingNow=useRef(false);
 const call=useCallback(<T,>(operation:ConversationOperation,payload:Record<string,unknown>)=>{
  const next=queue.current.then(()=>{
   if(!enabledNow.current)throw Error('CONVERSATION_UNAVAILABLE');
   return window.aether.conversation(operation,payload) as Promise<T>;
  });
  queue.current=next.catch(()=>{});
  return next;
 },[]);
 const refresh=useCallback(async(before:number|null=null)=>{
  const result=await call<ConversationPage<ConversationSummary,number>>('conversation.sidebar',{before,limit:100});
  if(!enabledNow.current)return;
  setRows(old=>before===null?result.items:[...old,...result.items.filter(item=>!old.some(c=>c.id===item.id))]);
  setSidebarNext(result.next);
 },[call]);
 useEffect(()=>{
  if(enabled)void refresh().catch(()=>setError('Conversations could not be loaded.'));
  else {navigationEpoch.current++;setRows([]);setMatches([]);setSearched(false);}
 },[enabled,refresh]);

 const flush=useCallback(async():Promise<boolean>=>{
  clearTimeout(timer.current);
  if(saving.current){await saving.current;return draft.current.text!==draft.current.saved&&!draft.current.blocked?flush():!draft.current.blocked;}
  const pending=draft.current;
  const value=pending.text;
  if(pending.blocked)return false;
  if(value===pending.saved||(!pending.conversation&&!value.trim()))return true;
  if(!enabledNow.current){setStatus('Draft not saved. Reconnect to save it.');return false;}
  if(bytes(value).byteLength>32*1024){setStatus('Draft not saved. Keep it within 32 KiB.');return false;}
  setStatus('Saving draft…');
  const task=(async()=>{
   try{
    if(pending.conversation){
     const result=await call<WireDraft>('conversation.draft.save',{conversationId:pending.conversation.id,revision:pending.revision,textBase64:value?encode(value):null});
     pending.revision=result.revision;pending.saved=draftText(result);
    }else{
     const result=await call<{conversation:Conversation;draft:WireDraft}>('conversation.draft.create',{textBase64:encode(value)});
     pending.conversation=result.conversation;pending.revision=result.draft.revision;pending.saved=draftText(result.draft);
     setSelected(result.conversation);setParticipants([]);setHistory([]);setNext(null);
    }
    setStatus(pending.text===pending.saved?(pending.saved?'Draft saved':'Draft cleared'):'Draft not yet saved');
    void refresh().catch(()=>setError('Draft saved. The sidebar could not be refreshed.'));
    return true;
   }catch{
    pending.blocked=true;
    setStatus('Save could not be confirmed. Copy your draft before reopening the conversation. Aether will not retry automatically.');
    return false;
   }
  })();
  saving.current=task;
  const saved=await task;
  if(saving.current===task)saving.current=null;
  return saved;
 },[call,refresh]);
 function edit(value:string){
  draft.current.text=value;setText(value);
  clearTimeout(timer.current);
  if(draft.current.blocked)return;
  setStatus('Draft not yet saved');
  timer.current=setTimeout(()=>void flush(),350);
 }
 function discard(){
  if(saving.current)return;
  const d=draft.current;
  d.text=d.saved;d.blocked=false;
  setText(d.saved);setStatus(d.saved?'Saved draft shown':'Unsaved edits discarded');
 }
 useEffect(()=>{
  const close=(event:BeforeUnloadEvent)=>{
   const d=draft.current;
   if(d.text===d.saved||(!d.conversation&&!d.text.trim()&&!saving.current))return;
   event.preventDefault();event.returnValue='';
   void flush();
  };
  window.addEventListener('beforeunload',close);
  return()=>window.removeEventListener('beforeunload',close);
 },[flush]);

 async function select(id:string|null):Promise<boolean>{
  if(changingNow.current)return false;
  changingNow.current=true;setChanging(true);
  const epoch=++navigationEpoch.current;
  try{
   if(!await flush()||!enabledNow.current||epoch!==navigationEpoch.current)return false;
   if(id===null){
    draft.current={conversation:null,text:'',saved:'',revision:0,blocked:false};
    setSelected(null);setParticipants([]);setHistory([]);setNext(null);setText('');setStatus('');setError('');
    return true;
   }
   const opened=await call<{conversation:Conversation;participants:Participant[]}>('conversation.open',{conversationId:id});
   const saved=await call<WireDraft>('conversation.draft.read',{conversationId:id});
   const page=await call<ConversationPage<WireMessage,number>>('conversation.history',{conversationId:id,after:0,limit:100});
   if(!enabledNow.current||epoch!==navigationEpoch.current)return false;
   const value=draftText(saved);
   draft.current={conversation:opened.conversation,text:value,saved:value,revision:saved.revision,blocked:false};
   setSelected(opened.conversation);setParticipants(opened.participants);
   setHistory(page.items.map(({textBase64,...m})=>({...m,text:decode(textBase64)})));setNext(page.next);
   setText(value);setStatus(value?'Draft saved':'');setError('');
   return true;
  }catch{setError('This conversation could not be opened.');return false;}
  finally{changingNow.current=false;setChanging(false);}
 }
 const search=useCallback(async(value:string,after:string|null=null)=>{
  const result=await call<ConversationPage<ConversationListEntry,string>>('conversation.search',{after,limit:100,includeArchived:true,query:value});
  return result;
 },[call]);
 useEffect(()=>{
  setMatches([]);setSearchNext(null);setSearched(false);
  if(!enabled||!query.trim())return;
  let live=true;
  const timeout=setTimeout(()=>{
   void search(query.trim()).then(result=>{if(live){setMatches(result.items);setSearchNext(result.next);setSearched(true);}})
    .catch(()=>{if(live)setError('Search could not be completed.');});
  },220);
  return()=>{live=false;clearTimeout(timeout);};
 },[enabled,query,search]);
 async function moreSearch(){
  if(searchNext===null)return;
  const value=query.trim(),cursor=searchNext;
  try{const result=await search(value,cursor);if(!enabledNow.current||queryNow.current.trim()!==value)return;setMatches(old=>[...old,...result.items.filter(c=>!old.some(x=>x.id===c.id))]);setSearchNext(result.next);}
  catch{setError('More search results could not be loaded.');}
 }
 async function moreHistory(){
  const row=selected,after=next,epoch=navigationEpoch.current;
  if(row===null||after===null||changingNow.current)return;
  changingNow.current=true;setChanging(true);
  try{
   const page=await call<ConversationPage<WireMessage,number>>('conversation.history',{conversationId:row.id,after,limit:100});
   if(epoch!==navigationEpoch.current||!enabledNow.current)return;
   setHistory(old=>[...old,...page.items.map(({textBase64,...m})=>({...m,text:decode(textBase64)}))]);setNext(page.next);
  }catch{setError('More history could not be loaded.');}
  finally{changingNow.current=false;setChanging(false);}
 }
 async function manage(action:Action,row:Conversation,title?:string):Promise<void>{
  if(changingNow.current)return;
  if(action==='rename'&&title===undefined){setRename(row);setNewTitle(row.title);return;}
  changingNow.current=true;setChanging(true);
  try{
   if(!await flush())return;
   const updated=await call<Conversation&{cancelled?:true}>(('conversation.'+action) as ConversationOperation,
    {conversationId:row.id,revision:row.revision,...(action==='rename'?{title}: {})});
   if(updated.cancelled)return;
   if(draft.current.conversation?.id===row.id){
    if(action==='delete'){
     draft.current={conversation:null,text:'',saved:'',revision:0,blocked:false};
     setSelected(null);setText('');setParticipants([]);setHistory([]);setNext(null);setStatus('');
    }else{draft.current.conversation=updated;setSelected(updated);}
   }
   setRename(null);setError('');
   await refresh();
   if(query.trim()){
    const result=await search(query.trim());setMatches(result.items);setSearchNext(result.next);setSearched(true);
   }
  }catch{setError('Conversation change could not be confirmed. Refresh before trying again.');void refresh().catch(()=>{});}
  finally{changingNow.current=false;setChanging(false);}
 }
 return {
  rows,sidebarNext,refresh,selected,participants,history,next,moreHistory,
  text,status,error,changing,edit,flush,discard,canDiscard:draft.current.text!==draft.current.saved,
  select,query,setQuery,matches,searchNext,searched,moreSearch,manage,rename,newTitle,setNewTitle,
  cancelRename:()=>setRename(null),
 };
}
export type ConversationHome = ReturnType<typeof useConversationHome>;

export function ConversationRow({row,selected,assistantColor,onOpen,onAction}:{
 row:Conversation|ConversationListEntry;selected:boolean;assistantColor?:string|undefined;
 onOpen:()=>void;onAction:(action:Action)=>void;
}){
 const actions: [Action,string][]=row.lifecycle==='archived'?[['unarchive','Unarchive'],['delete','Delete']]:
  [row.pinned?['unpin','Unpin']:['pin','Pin'],['rename','Rename'],['archive','Archive'],['delete','Delete']];
 return <div className="conversation-entry">
  <button type="button" className="conversation-select" aria-current={selected?'page':undefined} onClick={onOpen}>
   <span className="conversation-title">{label(row)}</span>
   {'hasDraft' in row&&row.hasDraft&&<span className="draft-indicator">Draft</span>}
   {row.lifecycle==='archived'&&<span className="draft-indicator">Archived</span>}
   {assistantColor&&<span className="assistant-dot" aria-label="Selene" role="img" title="Selene" style={{backgroundColor:assistantColor}}/>}
  </button>
  <details className="conversation-actions">
   <summary aria-label={'Actions for '+label(row)} title={'Actions for '+label(row)}>⋯</summary>
   <div>{actions.map(([action,text])=><button key={action} type="button" onClick={event=>{
    const details=event.currentTarget.closest('details');if(details){details.open=false;details.querySelector('summary')?.focus();}
    onAction(action);
   }}>{text}</button>)}</div>
  </details>
 </div>;
}

export function RenameConversation({home}:{home:ConversationHome}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{if(home.rename&&!dialog.current?.open)dialog.current?.showModal();else if(!home.rename&&dialog.current?.open)dialog.current.close();},[home.rename]);
 return <dialog ref={dialog} className="conversation-dialog" aria-labelledby="rename-conversation-title"
  onCancel={event=>{event.preventDefault();home.cancelRename();}}>
  <form onSubmit={event=>{event.preventDefault();if(home.rename)void home.manage('rename',home.rename,home.newTitle);}}>
   <h2 id="rename-conversation-title">Rename conversation</h2>
   <label>Title<input autoFocus required value={home.newTitle} maxLength={256} onChange={e=>home.setNewTitle(e.target.value)}/></label>
   {home.error&&<p role="alert">{home.error}</p>}
   <div><button type="button" onClick={home.cancelRename}>Cancel</button><button disabled={home.changing||!home.newTitle.trim()||bytes(home.newTitle).byteLength>256}>Save title</button></div>
  </form>
 </dialog>;
}
