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


import { EventEmitter } from "node:events";
import { CodexAppServerSession } from "./adapters/codex-app-server-adapter.mjs";
import { ClaudeCodeSession } from "./adapters/claude-code-adapter.mjs";
import { SessionManager } from "./session-manager.mjs";
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
function codexPeer() {
  const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter(); proc.kill = () => {};
  const requests = []; let seq = 0;
  const send = p => proc.stdout.emit("data", Buffer.from(JSON.stringify(p) + "\n"));
  proc.stdin = { writable: true, write(line) {
    const m=JSON.parse(line); if (!m.method || m.id === undefined) return true;
    requests.push(m.method); setImmediate(() => {
      const result=m.method === "thread/start" ? {thread:{id:"thread"}} : m.method === "thread/resume" ? {thread:{id:"thread"},initialTurnsPage:{data:[]}} : m.method === "turn/start" ? {turn:{id:`turn-${++seq}`}} : {};
      send({jsonrpc:"2.0",id:m.id,result});
    }); return true;
  }};
  return {proc,requests,complete(s){send({jsonrpc:"2.0",method:"turn/completed",params:{threadId:"thread",turn:{id:s.activeTurnId,status:"completed"}}});}};
}
test("P280 first callback delivery works fresh/resumed and idle/busy without poisoning later Owner work", async()=>{
  for (const resumed of [false,true]) for (const busy of [false,true]) {
    const p=codexPeer(), s=new CodexAppServerSession("s",p.proc,{cwd:tmpdir(),resumeSessionId:resumed?"thread":null});
    const errors=[];s.on("error",e=>errors.push(e));s.on("event",()=>{});await tick();
    if(busy){s.send({messageId:"busy",text:"busy"});await tick();}
    s.send({messageId:"callback",text:"callback",reconcileProviderAcceptance:false});
    if(busy){await tick();p.complete(s);} await tick();
    assert.ok(s.activeTurnId);p.complete(s);await tick();s.send({messageId:"owner",text:"owner"});await tick();
    assert.ok(s.activeTurnId);assert.equal(errors.length,0);assert.equal(s._awaitingTurnStart,false);s.alive=false;
  }
});
test("P280 local restored-page rejection is pre-acceptance, removes exact message and permits next start",async()=>{
  const p=codexPeer(),s=new CodexAppServerSession("s",p.proc,{cwd:tmpdir()});const errors=[];s.on("error",e=>errors.push(e));s.on("event",()=>{});await tick();
  s.send({messageId:"uncertain",text:"uncertain",reconcileProviderAcceptance:true});await tick();
  assert.equal(errors[0].codexRequestOutcome,"pre_acceptance_rejected");assert.equal(s._awaitingTurnStart,false);assert.deepEqual(s._pendingMessages,[]);
  s.send({messageId:"owner",text:"owner"});await tick();assert.ok(s.activeTurnId);assert.equal(p.requests.filter(m=>m==="turn/start").length,1);s.alive=false;
});
function requestRecord(id, createdAt) {
 return {...createCallbackRequest({auth,targetSession,messageId:`request-${id}`,originalRequestMatrixEventId:`$request-${id}`,deliveryKind:"cross_session"},{idFactory:()=>id}),source_matrix_room_id:sourceRoomId,target_matrix_room_id:roomId,created_at:createdAt};
}
function insertRequest(db, id, seq) {
 insertEvent(db, {eventId:`$request-${id}`,seq,semanticType:"message.user"});
 const semantic={semantic_type:"message.user",callback_requested:true,callback_id:id,source_session_id:sourceSession.id,target_session_id:targetSession.id};
 db.prepare("UPDATE matrix_events SET content_json=? WHERE event_id=?").run(JSON.stringify({msgtype:"m.text",body:"synthetic", "org.oysterun.semantic.v1":semantic}),`$request-${id}`);
}
test("P280 source-ready recovery preserves chronology across 100-record boundary and repeated ready is idempotent",async()=>{
 const f=fixture();try{
  const store=openDurableCallbackStore(f.db);const delivered=[];let integration;
  integration=createCallbackHostIntegration({store,getSession:id=>id===sourceSession.id?sourceSession:targetSession,getRoomId:id=>id===sourceSession.id?sourceRoomId:roomId,
   commitMatrixMessage:async({correlation,messageId,deliveryKind})=>{
    const id=`$result-${correlation.callback_id}`;insertEvent(f.db,{eventId:id,seq:1000+delivered.length,sessionId:sourceSession.id,targetRoomId:sourceRoomId,body:"synthetic"});f.db.prepare("UPDATE matrix_events SET content_json=? WHERE event_id=?").run(JSON.stringify({msgtype:"m.text",body:"synthetic","org.oysterun.semantic.v1":{...correlation,delivery_kind:deliveryKind}}),id);return{event_id:id};
   },deliverProvider:async({correlation})=>{delivered.push(correlation.callback_id);integration.noteSourceProviderStart(correlation.callback_id,{sourceProviderTurnId:`source-${correlation.callback_id}`});return{delivered:true};}});
  const order=[];for(let i=0;i<103;i++){
   const id=`cb-${String(i).padStart(3,"0")}`;order.push(id);insertRequest(f.db,id,i);store.create(requestRecord(id,new Date(1700000000000+i).toISOString()));
   store.failBeforeTargetStart(id,{receiptId:`receipt-${id}`});
   // Leave the ready records untouched; recovery writes updated_at while paging.
  }
  await integration.reconcileSourceReady(sourceSession.id);assert.deepEqual(delivered,order);
  await integration.reconcileSourceReady(sourceSession.id);assert.equal(delivered.length,103);
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});
test("P281 first actual matching ACP prompt progress emits exactly one receipt, never claim/config/foreign/stale",()=>{
 const s=Object.create(ClaudeCodeSession.prototype);EventEmitter.call(s);Object.assign(s,{provider:"claude",providerSessionId:"c",activePromptCount:0,rpc:{request:()=>new Promise(()=>{})}});
 const events=[];s.on("event",e=>events.push(e));s.dispatchPrompt({text:"synthetic",messageId:"m"});
 // P346: dispatch records provider usage at once; it is accounting, not a turn receipt.
 assert.deepEqual(events,[{type:"usage.record",provider:"claude",key:"c:m",message_id:"m",usage:null,finalized:false}]);
 const update=(id,kind)=>({method:"session/update",params:{sessionId:id,update:{sessionUpdate:kind,toolCallId:"tool",status:"in_progress"}}});
 s.handleNotification(update("foreign","tool_call"));s.handleNotification(update("c","available_commands_update"));assert.equal(events.filter(e=>e.subtype==="turn.started").length,0);
 s.handleNotification(update("c","tool_call"));s.handleNotification(update("c","tool_call_update"));
 assert.equal(events.filter(e=>e.subtype==="turn.started").length,1);assert.equal(events.find(e=>e.subtype==="turn.started").payload.message_id,"m");
 s.activePromptState=null;s.handleNotification(update("c","agent_thought_chunk"));assert.equal(events.filter(e=>e.subtype==="turn.started").length,1);
});
test("P281 interrupt clears both timers and a terminal message is never enforceable even forced",async()=>{
 const m=Object.create(SessionManager.prototype);m.sessions=new Map();m.claudeClaimedTurnNoOutputTimeoutMs=20;
 const message={id:"m",state:"dispatching",routeCMatrixDelivery:{provider_id:"claude",provider_delivery_claimed:true}};
 const s={id:"s",provider:"claude",_outbox:[message],_activeOutboxMessageId:"m"};m.sessions.set("s",s);let fired=0;m.enforceClaimedClaudeNoOutputMessage=()=>{fired++};
 m.armClaimedClaudeNoOutputTimer(s,message);assert.ok(s._claimedProviderTurnNoOutputTimer);assert.ok(s._claimedProviderTurnNoOutputFailsafeTimer);
 message.state="interrupted";m.clearClaimedProviderTurnNoOutputTimer(s,"m");await tick(70);assert.equal(fired,0);
 for(const state of ["failed","canceled","interrupted","completed"]){message.state=state;assert.equal(m.isClaimedClaudeNoOutputEnforceable(s,message,{force:true}),false);}
});
test("P435 failed provider completions retain explicit source fields and the recorded reason",()=>{
 const cases=[
  [{type:"turn.completed",status:"error",error:{message:"Provider rejected request token=secret-value"}},"provider_reported_error","provider_error","Provider rejected request token=secret-value"],
  [{type:"turn.completed",status:"error",error:{message:"Provider process exited (code=7, signal=none)"}},"provider_process_exited","provider_exit","Provider process exited (code=7, signal=none)"],
  [{type:"turn.completed",status:"failed",diagnostic_reason:"claude_claimed_provider_turn_tool_result_no_assistant_completion",error:{message:"Oysterun timing diagnostic fired"}},"claude_claimed_provider_turn_tool_result_no_assistant_completion","oysterun_timing","Oysterun timing diagnostic fired"],
 ];
 for(const [event,classification,origin,reason] of cases){
  const m=Object.create(SessionManager.prototype);const message={id:"m",state:"running"};
  m.getActiveOutboxMessage=()=>message;m.noteOutboxProgress=()=>{};m.markProviderTerminalNoOutputFailure=()=>null;m.setActiveOutboxMessageState=()=>{};
  m.handleOutboxRuntimeEvent({id:"s",provider:"claude"},event);
  assert.equal(event.failure_classification,classification);assert.equal(event.error_origin,origin);assert.equal(event.semantic_body,reason);
 }
});
test("P280 Stop marks only queued ordinary prompts cancelled and prevents draining during removal",async()=>{
 const m=Object.create(SessionManager.prototype);const s={id:"s",agentId:"a",provider:"codex",alive:true,_deliveryState:"ready",_outbox:[{id:"owner",state:"queued"},{id:"callback",state:"queued",routeCMatrixDelivery:{delivery_kind:"callback_result"}},{id:"running",state:"running"}]};
 m.requireSession=()=>s;m.getAdapter=()=>({stopSession:()=>{}});m.waitForSessionExit=async()=>{};m.desiredOpenStateOwner={remove:()=>{}};m.desiredOpenRestoreOutcomes=new Map();const cancelled=[];
 m.cancelOutboxMessage=async(_,id)=>{assert.equal(m.canDrainOutbox(s),false);cancelled.push(id)};
 await m.stopSession("s");assert.deepEqual(cancelled,["owner"]);
});
test("P435 pre-start provider failure readies the exact old callback and never binds a later Continue",()=>{
 const f=fixture();try{
  const store=openDurableCallbackStore(f.db);insertRequest(f.db,"old",0);store.create(requestRecord("old",new Date().toISOString()));
  insertEvent(f.db,{eventId:"$failed",turnId:"failed-turn",seq:1,completion:true,status:"failed"});
  f.db.prepare(`UPDATE matrix_events SET content_json=json_set(content_json, '$."org.oysterun.semantic.v1".source_user_event_id', ?) WHERE event_id=?`).run("$request-old","$failed");
  const recovered=store.recover("old");assert.equal(recovered.record.callback_state,"result_ready");assert.equal(recovered.record.target_outcome,"failed");assert.equal(recovered.record.target_provider_turn_id,"failed-turn");assert.equal(recovered.record.callback_result_message_id,null);assert.match(recovered.record.failure_summary,/Failure source:/);
  insertEvent(f.db,{eventId:"$continue",turnId:"next-turn",seq:2,completion:true});assert.equal(store.recover("old").record.callback_state,"result_ready");
 }finally{f.db.close();rmSync(f.root,{recursive:true,force:true});}
});

test("P281 synthetic ACP error text cannot fabricate start, while API text and successful fallback qualify", async()=>{
 for (const mode of ["error", "api", "fallback"]) {
  const s=Object.create(ClaudeCodeSession.prototype);EventEmitter.call(s);
  let resolve,reject;
  Object.assign(s,{provider:"claude",providerSessionId:"c",activePromptCount:0,rpc:{request:()=>new Promise((a,b)=>{resolve=a;reject=b})},queue:[]});
  const events=[];s.on("event",e=>events.push(e));s.dispatchPrompt({text:"synthetic",messageId:"m"});
  s.handleNotification({method:"session/update",params:{sessionId:"c",update:{sessionUpdate:"agent_message_chunk",messageId:mode==="api"?"msg_actualAPI01":"synthetic-sdk-uuid",content:{type:"text",text:"fixture"}}}});
  assert.equal(events.filter(e=>e.subtype==="turn.started").length,mode==="api"?1:0);
  if(mode==="error")reject(new Error("controlled provider unavailable"));else resolve({stopReason:"end_turn"});
  await tick();assert.equal(events.filter(e=>e.subtype==="turn.started").length,mode==="error"?0:1);
  if(mode==="error") assert.equal(events.filter(e=>e.type === "message.assistant").length,0);
 }
});

test("P280 Stop cancellation carries accepted truth for the exact queued Matrix row",()=>{
 const m=Object.create(SessionManager.prototype);EventEmitter.call(m);m.decorateEvent=(_,e)=>e;
 const events=[];m.on("runtimeEvent",(_,e)=>events.push(e));
 m.emitOutboxCancelControlEvent({id:"s",agentId:"a",provider:"codex"},{id:"queued",createdAt:"t",routeCMatrixDelivery:{source_user_event_id:"$owner",matrix_room_id:"!s"}},{semanticType:"control.outcome",outcome:"accepted"});
 assert.equal(events.length,1);assert.equal(events[0].cancel_outcome,"accepted");assert.equal(events[0].target_user_event_id,"$owner");assert.equal(events[0].control_outcome,"accepted");
});
