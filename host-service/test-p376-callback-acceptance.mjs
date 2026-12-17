// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  decorateMatrixEventsWithCompletedTurnProjection,
  MATRIX_COMPLETED_TURN_PROJECTION_KEY,
  readCompletedTurnFromSQLite,
} from "./completed-turn-service.mjs";
import {
  CALLBACK_SQLITE_SCHEMA_VERSION,
  openDurableCallbackStore,
} from "./callback-durable-store.mjs";
import { createCallbackRequest } from "./callback-foundation.mjs";
import { createCallbackHostIntegration } from "./callback-host-integration.mjs";
import { openRouteCMatrixSQLiteStore } from "./routec-matrix-sqlite-store.mjs";

const roomId = "!p238-target:oysterun.local";
const sourceRoomId = "!p238-source:oysterun.local";
const targetSession = { id: "p238-target", sessionName: "P238 Target", alive: true };
const sourceSession = {
  id: "p238-source",
  sessionName: "P238 Source",
  alive: true,
  runtimeCapabilityGrant: { token_hash: "p238-grant" },
};
const auth = {
  mode: "runtime_capability",
  scope: "session:send",
  grant: { grant_kind: "live_session", token_hash: "p238-grant" },
  actorSession: sourceSession,
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p238-"));
  const jsonStoragePath = join(root, "matrix", "homeserver.db");
  mkdirSync(dirname(jsonStoragePath), { recursive: true });
  const db = openRouteCMatrixSQLiteStore({ jsonStoragePath });
  const insertRoom = db.prepare(
    `INSERT INTO matrix_rooms(
       room_id, host_session_id, host_agent_id, matrix_user_id,
       actor_registry_version, actor_registry_source_of_truth,
       committed_sender_truth, semantic_role_is_sender, created_at, created_at_ms
     ) VALUES (?, ?, ?, ?, 'routec.v1', 'p238_fixture', 'matrix_sender', 1, ?, 0)`
  );
  insertRoom.run(roomId, targetSession.id, "p238-target-agent", "@target:oysterun.local", new Date(0).toISOString());
  insertRoom.run(sourceRoomId, sourceSession.id, "p238-source-agent", "@source:oysterun.local", new Date(0).toISOString());
  return { root, jsonStoragePath, db };
}

function insertEvent(db, {
  eventId,
  turnId,
  seq,
  semanticType = "message.assistant",
  body = "",
  completion = false,
  status = "completed",
  sessionId = targetSession.id,
  targetRoomId = roomId,
  delta = false,
}) {
  const successful = status === "completed";
  const semantic = completion
    ? {
        semantic_type: "status",
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_turn_id: turnId,
        provider_completion_state: successful ? "turn_completed" : "turn_failed",
        provider_completion_success: successful,
        provider_completion_status: status,
        host_session_id: sessionId,
        matrix_room_id: targetRoomId,
      }
    : {
        semantic_type: semanticType,
        provider_turn_id: turnId,
        provider_completion_marker: "oysterun_provider_complete_message_notification_v1",
        provider_completion_state: "pending_turn_completion",
        host_session_id: sessionId,
        matrix_room_id: targetRoomId,
      };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@assistant:oysterun.local', ?, NULL, 0,
               ?, ?, '', ?, '{}')`
  ).run(
    eventId,
    targetRoomId,
    seq,
    1_790_000_000_000 + seq,
    completion ? "status" : semanticType,
    JSON.stringify({
      msgtype: "m.text",
      body,
      ...(delta ? { delta: true } : {}),
      "org.oysterun.semantic.v1": semantic,
    })
  );
}

function callbackRecord(index) {
  return {
    ...createCallbackRequest({
      auth,
      targetSession,
      messageId: `p238-message-${index}`,
      originalRequestMatrixEventId: `$p238-request-${index}`,
      deliveryKind: "cross_session",
    }, { idFactory: () => `p238-callback-${String(index).padStart(3, "0")}` }),
    source_matrix_room_id: sourceRoomId,
    target_matrix_room_id: roomId,
  };
}

function insertOriginalRequest(db, index) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: targetSession.id,
    matrix_room_id: roomId,
    delivery_kind: "cross_session",
    callback_requested: true,
    callback_id: `p238-callback-${String(index).padStart(3, "0")}`,
    source_session_id: sourceSession.id,
    target_session_id: targetSession.id,
  };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
               ?, 'message.user', '', ?, '{}')`
  ).run(
    `$p238-request-${index}`,
    roomId,
    10_000 + index,
    1_790_000_010_000 + index,
    JSON.stringify({
      msgtype: "m.text",
      body: `request ${index}`,
      "org.oysterun.semantic.v1": semantic,
    })
  );
}

function insertCallbackResult(db, record, { eventId, messageId, seq }) {
  const semantic = {
    semantic_type: "message.user",
    host_session_id: sourceSession.id,
    matrix_room_id: sourceRoomId,
    delivery_kind: "callback_result",
    callback_requested: false,
    callback_id: record.callback_id,
    callback_result_message_id: messageId,
    reply_to_message_id: record.reply_to_message_id,
    original_request_matrix_event_id: record.original_request_matrix_event_id,
    source_session_id: targetSession.id,
    target_session_id: sourceSession.id,
    target_provider_turn_id: record.target_provider_turn_id || "delivery_failed_before_start",
    target_completion_event_id: record.target_completion_event_id,
    target_result_event_id: record.target_result_event_id,
    target_delivery_failure_receipt_id: record.target_delivery_failure_receipt_id,
    callback_state: "source_queued",
    target_outcome: record.target_outcome,
  };
  db.prepare(
    `INSERT INTO matrix_events(
       event_id, room_id, type, sender, stream_seq, state_key, is_state,
       origin_server_ts, semantic_type, search_text, content_json, unsigned_json
     ) VALUES (?, ?, 'm.room.message', '@host:oysterun.local', ?, NULL, 0,
               ?, 'message.user', '', ?, '{}')`
  ).run(
    eventId,
    sourceRoomId,
    seq,
    1_790_000_020_000 + seq,
    JSON.stringify({ msgtype: "m.text", body: "callback", "org.oysterun.semantic.v1": semantic })
  );
}


import { CALLBACK_RESTART_PREFIX, classifyClaudeCallbackReplay, GrokCallbackReplay } from './callback-provider-replay.mjs';
import { CodexAppServerSession } from './adapters/codex-app-server-adapter.mjs';
import { formatCallbackResultMessage } from './callback-host-integration.mjs';

const callback = formatCallbackResultMessage({replyToMessageId:'original',targetSessionName:'target',callbackId:'callback-1',outcome:'completed',body:'answer'});
function claudeRows(text, state) {
 const user = {type:'user',uuid:'user-1',session_id:'provider',parent_tool_use_id:null,message:{role:'user',content:[{type:'text',text}]}};
 const assistant={type:'assistant',uuid:'assistant-1',session_id:'provider',parent_tool_use_id:null,message:{content:[{type:'text',text:'answer'}],stop_reason:state==='completed'?'end_turn':null}};
 return [user,assistant];
}
function grokReplay(text, state) {
 const replay=new GrokCallbackReplay('provider');
 const push=(method,update)=>replay.consume({method,params:{sessionId:'provider',update}});
 push('session/update',{sessionUpdate:'user_message_chunk',content:{type:'text',text},_meta:{promptIndex:0}});
 push('session/update',{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'partial or final text'}});
 if(state==='completed')push('_x.ai/session/update',{sessionUpdate:'turn_completed',prompt_id:'turn',stop_reason:'end_turn'});
 replay.finish();return replay;
}
async function verdict(provider,text,state) {
 const actual=state==='absent'?'unrelated':text;
 if(provider==='claude')return classifyClaudeCallbackReplay(claudeRows(actual,state),text,{sessionId:'provider',complete:true});
 if(provider==='xai')return grokReplay(actual,state).classify(text);
 return CodexAppServerSession.prototype.reconcileCallbackAcceptance.call({_ready:true,resumeSessionId:'provider',threadId:'provider',request:async()=>({data:[{id:'turn',status:state==='completed'?'completed':'interrupted',items:[{type:'userMessage',content:[{type:'text',text:actual}]},{type:'agentMessage',text:'answer',phase:'final_answer'}]}],nextCursor:null})},text);
}

function recoveryFixture(started=false, invoked=true) {
 const value=fixture();const store=openDurableCallbackStore(value.db);
 insertOriginalRequest(value.db,1);const created=store.create(callbackRecord(1)).record;
 insertEvent(value.db,{eventId:'$answer',turnId:'target-turn',seq:1,body:'answer'});
 insertEvent(value.db,{eventId:'$done',turnId:'target-turn',seq:2,completion:true});
 store.bindTargetTurn(created.callback_id,'target-turn');store.recover(created.callback_id);
 insertCallbackResult(value.db,store.getInternal(created.callback_id),{eventId:'$result',messageId:'result-message',seq:20001});
 store.queueSource(created.callback_id,{callbackResultMessageId:'result-message',callbackResultMatrixEventId:'$result'});
 if(invoked) {
  store.reserveSourceDispatch(created.callback_id,{dispatchToken:'dispatch'});
  store.markSourceDispatchInvoked(created.callback_id,{dispatchToken:'dispatch'});
 }
 if(started)store.markDelivered(created.callback_id,{sourceProviderTurnId:'old-source-turn'});
 return {...value,store,id:created.callback_id};
}
function integration(value,provider,state,deliver) {
 return createCallbackHostIntegration({store:value.store,getSession:()=>sourceSession,getRoomId:()=>sourceRoomId,
 commitMatrixMessage:async()=>{throw Error('recovery must reuse original Matrix callback');},
 reconcileProviderAcceptance:({providerText})=>verdict(provider,providerText,state),deliverProvider:deliver});
}
for(const provider of ['claude','xai','codex']) {
 for(const state of ['absent','unanswered','completed'])test(`${provider}: uncertain dispatch -> ${state}`,async()=>{
  const f=recoveryFixture();const deliveries=[];
  try {
   const run=integration(f,provider,state,async d=>{deliveries.push(d);return {delivered:true};});
   await run.reconcileSourceReady(sourceSession.id);
   const record=f.store.getInternal(f.id);
   assert.equal(deliveries.length,state==='completed'?0:1);
   assert.equal(record.source_resend_count,state==='unanswered'?1:0);
   if(state==='unanswered') {
    assert.equal(deliveries[0].providerText,record.source_resend_body);
    assert.ok(record.source_resend_body.startsWith(CALLBACK_RESTART_PREFIX+'\n[Oysterun Complete message]'));
    assert.ok(record.source_resend_body.includes('Callback ID: '+f.id));
   }
   if(state==='absent')assert.ok(deliveries[0].providerText.startsWith('[Oysterun Complete message]'));
   if(state==='completed')assert.ok(record.source_recovery_completed_at);
   assert.equal(record.callback_result_message_id,'result-message');
  }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
 });
 test(`${provider}: delivered but unanswered -> durable single resend, including crash during resend`,async()=>{
  const f=recoveryFixture(true);let count=0;
  try {
   const first=integration(f,provider,'unanswered',async()=>{count++;assert.equal(f.store.getInternal(f.id).source_resend_count,1);throw Error('Host crashed during resend');});
   const results=await first.reconcileSourceReady(sourceSession.id);
   assert.equal(results[0].disposition,'reconciliation_failed');
   f.db.close();f.db=openRouteCMatrixSQLiteStore({jsonStoragePath:f.jsonStoragePath});f.store=openDurableCallbackStore(f.db);
   await integration(f,provider,'unanswered',async()=>{count++;return {delivered:true};}).reconcileSourceReady(sourceSession.id);
   assert.equal(count,1);assert.equal(f.store.getInternal(f.id).source_resend_count,1);
  }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
 });
}

test('Claude: incomplete/compacted replay, tools, other turns and subagents are not completion',()=>{
 const classify=rows=>classifyClaudeCallbackReplay(rows,callback,{sessionId:'provider',complete:true});
 assert.equal(classifyClaudeCallbackReplay([],callback).status,'unknown');
 assert.equal(classify([{type:'system'},...claudeRows('other','completed')]).status,'unknown');
 assert.equal(classify(claudeRows(callback,'unanswered')).status,'accepted_unanswered');
 const rows=claudeRows(callback,'completed');rows[1].parent_tool_use_id='child';assert.equal(classify(rows).status,'accepted_unanswered');
 assert.equal(classify([...claudeRows(callback,'unanswered'),...claudeRows('other','completed')]).status,'accepted_unanswered');
 const tool=claudeRows(callback,'completed');tool[1].message.stop_reason='tool_use';assert.equal(classify(tool).status,'accepted_unanswered');
 assert.equal(classify([...claudeRows(callback,'unanswered'),{type:'system'}]).status,'unknown');
});

test('Grok: replay completion barrier, interrupted and compacted ranges',()=>{
 const replay=new GrokCallbackReplay('provider');assert.equal(replay.classify(callback).status,'unknown');
 const partial=grokReplay(callback,'unanswered');assert.equal(partial.classify(callback).status,'accepted_unanswered');
 const empty=grokReplay('other','completed');empty.restricted=true;assert.equal(empty.classify(callback).status,'unknown');
 const foreign=new GrokCallbackReplay('provider');foreign.consume({method:'session/update',params:{sessionId:'child',update:{sessionUpdate:'user_message_chunk',content:{type:'text',text:callback}}}});foreign.finish();assert.equal(foreign.classify(callback).status,'unknown');
});

test('Codex: page beyond first 20; exhausted cursor proves absence; malformed/cyclic page stays unknown',async()=>{
 let calls=0;const receiver={_ready:true,resumeSessionId:'provider',threadId:'provider',request:async(method,params)=>{
  assert.equal(method,'thread/turns/list');assert.equal(params.itemsView,'summary');calls++;
  return calls===1?{data:[],nextCursor:'older'}:{data:[{id:'old',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:callback}]},{type:'agentMessage',text:'done',phase:'final_answer'}]}],nextCursor:null};
 }};
 assert.equal((await CodexAppServerSession.prototype.reconcileCallbackAcceptance.call(receiver,callback)).status,'accepted_completed');assert.equal(calls,2);
 receiver.request=async()=>({data:[]});assert.equal((await CodexAppServerSession.prototype.reconcileCallbackAcceptance.call(receiver,callback)).status,'unknown');
 receiver.request=async()=>({data:[],nextCursor:'same'});assert.equal((await CodexAppServerSession.prototype.reconcileCallbackAcceptance.call(receiver,callback)).status,'unknown');
});

test('concurrent recovery triggers reserve only one resend',async()=>{
 const f=recoveryFixture(true);let count=0;try{
  const run=integration(f,'claude','unanswered',async()=>{count++;return {delivered:true};});
  await Promise.all([run.reconcileSourceReady(sourceSession.id),run.reconcileSourceReady(sourceSession.id)]);assert.equal(count,1);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

for (const provider of ['claude','xai','codex']) test(`${provider}: crash after reserving resend but before provider acceptance resumes the same persisted resend`, async () => {
 const f=recoveryFixture(true);try {
  const original=formatCallbackResultMessage({replyToMessageId:f.store.getInternal(f.id).reply_to_message_id,targetSessionName:targetSession.sessionName,callbackId:f.id,outcome:'completed',body:'answer'});
  const marked=CALLBACK_RESTART_PREFIX+'\n'+original;
  f.store.reserveSourceResend(f.id,marked);
  f.db.close();f.db=openRouteCMatrixSQLiteStore({jsonStoragePath:f.jsonStoragePath});f.store=openDurableCallbackStore(f.db);
  const deliveries=[];
  await integration(f,provider,'absent',async d=>{deliveries.push(d);return {delivered:true};}).reconcileSourceReady(sourceSession.id);
  assert.equal(deliveries.length,1);assert.equal(deliveries[0].providerText,marked);assert.equal(f.store.getInternal(f.id).source_resend_count,1);
  let repeated=0;await integration(f,provider,'unanswered',async()=>{repeated++;return {delivered:true};}).reconcileSourceReady(sourceSession.id);assert.equal(repeated,0);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

for (const provider of ['claude','xai','codex']) test(`${provider}: crash before first dispatch sends original without consulting old replay`,async()=>{
 const f=recoveryFixture(false,false);let count=0;try{
  const run=integration(f,provider,'completed',async d=>{count++;assert.ok(d.providerText.startsWith('[Oysterun Complete message]'));return {delivered:true};});
  await run.reconcileSourceReady(sourceSession.id);assert.equal(count,1);assert.equal(f.store.getInternal(f.id).source_resend_count,0);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test('unknown replay and cancellation do not grant a resend',async()=>{
 const f=recoveryFixture();let count=0;try{
  const run=createCallbackHostIntegration({store:f.store,getSession:()=>sourceSession,getRoomId:()=>sourceRoomId,commitMatrixMessage:async()=>{},deliverProvider:async()=>{count++;},reconcileProviderAcceptance:async()=>({status:'unknown'})});
  await run.reconcileSourceReady(sourceSession.id);assert.equal(count,0);assert.equal(f.store.getInternal(f.id).source_resend_count,0);
  f.store.cancel(f.id);await run.reconcileSourceReady(sourceSession.id);assert.equal(count,0);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test('Grok binds completion to the preceding root prompt and rejects interrupted results and replay gaps',()=>{
 const replay=new GrokCallbackReplay('provider');
 const push=(method,update)=>replay.consume({method,params:{sessionId:'provider',update}});
 const user=(text,index)=>push('session/update',{sessionUpdate:'user_message_chunk',content:{type:'text',text},_meta:{promptIndex:index}});
 user(callback,0);push('_x.ai/session/update',{sessionUpdate:'turn_completed',prompt_id:'old',stop_reason:'interrupted',agent_result:'Previous turn interrupted'});
 user('other',1);push('_x.ai/session/update',{sessionUpdate:'turn_completed',prompt_id:'other',stop_reason:'end_turn',agent_result:'other answer'});
 user('gap',3);replay.finish();assert.equal(replay.classify(callback).status,'accepted_unanswered');assert.equal(replay.classify('absent').status,'unknown');
});

test('Codex commentary, tool output and interrupted final text are not completed callback replies',async()=>{
 for(const [status,item] of [['completed',{type:'commandExecution',text:'tool'}],['completed',{type:'agentMessage',text:'progress',phase:'commentary'}],['interrupted',{type:'agentMessage',text:'partial',phase:'final_answer'}]]) {
  const result=await CodexAppServerSession.prototype.reconcileCallbackAcceptance.call({_ready:true,resumeSessionId:'provider',threadId:'provider',request:async()=>({data:[{id:'turn',status,items:[{type:'userMessage',content:[{type:'text',text:callback}]},item]}],nextCursor:null})},callback);
  assert.equal(result.status,'accepted_unanswered');
 }
});


import { MAX_SOURCE_RECOVERY_RECONCILES } from './callback-host-integration.mjs';
import { SessionManager } from './session-manager.mjs';

function reopenRecovery(f) {
 f.db.close(); f.db=openRouteCMatrixSQLiteStore({jsonStoragePath:f.jsonStoragePath});
 f.store=openDurableCallbackStore(f.db);
}
function countedRecovery(f) {
 const counts={reconciles:0,sends:0};
 const run=createCallbackHostIntegration({store:f.store,getSession:()=>sourceSession,
  getRoomId:()=>sourceRoomId,commitMatrixMessage:async()=>{},
  reconcileProviderAcceptance:async()=>{counts.reconciles++;return {status:'accepted_unanswered'};},
  deliverProvider:async()=>{counts.sends++;return {delivered:true};}});
 return {run,counts};
}
function terminalEvent(f,state='completed') {
 return {type:'outbox.message',sessionId:sourceSession.id,state,
  routec_matrix_delivery:{delivery_kind:'callback_result',provider_turn_id:'source-turn',
   session_correlation:{callback_id:f.id}}};
}

test('v3 delivered rows migrate closed, remain closed after repeated opens, and never reconcile or resend',async()=>{
 const f=recoveryFixture(true);try {
  for(const column of ['source_resend_count','source_resend_body','source_recovery_completed_at'])
   f.db.exec(`ALTER TABLE matrix_callbacks DROP COLUMN ${column}`);
  f.db.prepare("UPDATE matrix_schema_meta SET value='3' WHERE key='callback_schema_version'").run();
  reopenRecovery(f);
  const stamp=f.store.getInternal(f.id).source_recovery_completed_at;assert.ok(stamp);
  reopenRecovery(f);assert.equal(f.store.getInternal(f.id).source_recovery_completed_at,stamp);
  const {run,counts}=countedRecovery(f);await run.reconcileSourceReady(sourceSession.id);
  assert.deepEqual(counts,{reconciles:0,sends:0});
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const state of ['completed','interrupted','failed','canceled','cancelled'])
 test(`live source ${state} closes recovery before restart, without consulting reply classifier`,async()=>{
 const f=recoveryFixture(true);try {
  const {run}=countedRecovery(f);const e=terminalEvent(f,state);
  // Exercise the production SessionManager outbox emitter and its correlation shape.
  SessionManager.prototype.emitOutboxMessageEvent.call({
   emit:(_name,_agent,event)=>run.observeSourceRuntimeEvent(event),
   decorateEvent:(_session,event)=>({...event,sessionId:sourceSession.id}),
   canonicalDeliveryStateForMessageState:s=>s,canRetryOutboxMessage:()=>false,canSkipOutboxMessage:()=>false,
  },{...sourceSession,_outbox:[]},{id:'result-message',state,routeCMatrixDelivery:e.routec_matrix_delivery});
  assert.ok(f.store.getInternal(f.id).source_recovery_completed_at);
  reopenRecovery(f);const restored=countedRecovery(f);await restored.run.reconcileSourceReady(sourceSession.id);
  assert.deepEqual(restored.counts,{reconciles:0,sends:0});
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test('correlated turn completion closes even without final output; unrelated/replay events do not',async()=>{
 const f=recoveryFixture(true);try {
  const {run}=countedRecovery(f);const event={...terminalEvent(f),type:'turn.completed'};
  run.observeSourceRuntimeEvent({...event,sessionId:'other'});
  run.observeSourceRuntimeEvent(event,{historyReplay:true});
  assert.equal(f.store.getInternal(f.id).source_recovery_completed_at,null);
  run.observeSourceRuntimeEvent(event);assert.ok(f.store.getInternal(f.id).source_recovery_completed_at);
  reopenRecovery(f);const restored=countedRecovery(f);await restored.run.reconcileSourceReady(sourceSession.id);
  assert.deepEqual(restored.counts,{reconciles:0,sends:0});
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

for(const started of [false,true])test(`Host shutdown preserves open callback (provider started=${started}) for crash recovery`,async()=>{
 const f=recoveryFixture(started);try {
  const {run}=countedRecovery(f);run.beginHostShutdown();
  run.observeSourceRuntimeEvent(terminalEvent(f,'interrupted'));
  run.observeSourceRuntimeEvent({...terminalEvent(f),type:'turn.completed'});
  assert.equal(f.store.getInternal(f.id).source_recovery_completed_at,null);
  reopenRecovery(f);const restored=countedRecovery(f);await restored.run.reconcileSourceReady(sourceSession.id);
  assert.deepEqual(restored.counts,{reconciles:1,sends:1});
  assert.equal(f.store.getInternal(f.id).source_resend_count,1);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test('reconcile calls bounded per runtime, including repeated ready and unknown verdicts',async()=>{
 const f=recoveryFixture(true);try {
  const rows=Array.from({length:MAX_SOURCE_RECOVERY_RECONCILES+5},(_,i)=>({...f.store.getInternal(f.id),callback_id:`budget-${i}`}));
  let runtime={...sourceSession};let calls=0;
  const run=createCallbackHostIntegration({store:{...f.store,listPendingPage:()=>rows,getInternal:id=>rows.find(r=>r.callback_id===id)},
   getSession:()=>runtime,getRoomId:()=>sourceRoomId,commitMatrixMessage:async()=>{},
   reconcileProviderAcceptance:async()=>{calls++;return {status:'unknown'};},deliverProvider:async()=>{throw Error('must not send');}});
  await run.reconcileSourceReady(sourceSession.id);await run.reconcileSourceReady(sourceSession.id);
  assert.equal(calls,MAX_SOURCE_RECOVERY_RECONCILES);
  runtime={...sourceSession};await run.reconcileSourceReady(sourceSession.id);
  assert.equal(calls,2*MAX_SOURCE_RECOVERY_RECONCILES);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test('live terminal event wins over an in-flight acceptance reconcile',async()=>{
 const f=recoveryFixture(true);try {
  let release,entered;const started=new Promise(resolve=>{entered=resolve;});let sends=0;
  const run=createCallbackHostIntegration({store:f.store,getSession:()=>sourceSession,getRoomId:()=>sourceRoomId,
   commitMatrixMessage:async()=>{},deliverProvider:async()=>{sends++;return {delivered:true};},
   reconcileProviderAcceptance:async()=>{entered();return await new Promise(resolve=>{release=resolve;});}});
  const recovery=run.reconcileSourceReady(sourceSession.id);await started;
  run.observeSourceRuntimeEvent(terminalEvent(f,'interrupted'));
  release({status:'accepted_unanswered'});await recovery;
  assert.equal(sends,0);assert.equal(f.store.getInternal(f.id).source_resend_count,0);
  assert.ok(f.store.getInternal(f.id).source_recovery_completed_at);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});
