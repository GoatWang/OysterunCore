// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openRouteCMatrixSQLiteStore, ensureCompletedTurnNavigationIndexMigration, withRouteCMatrixSQLiteRoomReadContext as scope,
  readRouteCMatrixSQLiteLatestTimelineSeq as checkpoint,
  readRouteCMatrixSQLiteLatestPreviewRows as previewRows,
  assertRouteCMatrixSQLiteRoomReadContext as validate,
  MATRIX_COMPLETED_TURN_CANDIDATE_INDEX as CI, MATRIX_COMPLETED_TURN_COMPLETION_INDEX as MI,
} from './routec-matrix-sqlite-store.mjs';
import { readLatestCompletedTurnFinalMessageFromSQLite as latest } from './completed-turn-navigation.mjs';
import { readLatestCompletedTurnFinalMessageFromSQLite as originalLatest } from './test-fixtures/p236-navigation-original.mjs';
import { createCompletedSessionUnreadReader, ensureCompletedSessionUnreadSchema,
  readCompletedSessionUnreadProjection, acknowledgeCompletedSessionRead } from './completed-session-unread.mjs';
const root = mkdtempSync(join(process.env.P236_HOST_DATA_EVIDENCE || tmpdir(), 'context-'));
process.env.OYSTERUN_CONFIG_DIR = join(root,'config');
process.env.OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH = join(root,'matrix.json');
mkdirSync(process.env.OYSTERUN_CONFIG_DIR);
const { createRouteCMatrixRoomBinding, getRouteCMatrixActorByKey } = await import('./matrix-room-binding.mjs');
const { SessionListPreviewService } = await import('./session-list-preview-service.mjs');
const { SessionListProjectionService } = await import('./session-list-projection-service.mjs');
const { readMatrixTranscriptLatestPreview } = await import('./matrix-transcript-read-adapter.mjs');
const db = openRouteCMatrixSQLiteStore({jsonStoragePath:join(root,'matrix.json')});
const binding = createRouteCMatrixRoomBinding({session:{id:'context-session',sessionName:'Context',provider:'codex'},agentId:'agent'});
const roomId=binding.matrix_room_id, hostSessionId=binding.host_session_id;
function room(id, session) {
  db.prepare(`INSERT INTO matrix_rooms(room_id,host_session_id,host_agent_id,matrix_user_id,actor_registry_version,actor_registry_source_of_truth,committed_sender_truth,semantic_role_is_sender,created_at,created_at_ms) VALUES (?,?,?,?,'routec.v1','fixture','matrix_sender',1,?,0)`).run(id,session,'agent','@assistant:oysterun.local',new Date(0).toISOString());
}
room(roomId,hostSessionId); room('!empty:oysterun.local','empty');room('!state:oysterun.local','state');
ensureCompletedSessionUnreadSchema(db);
ensureCompletedTurnNavigationIndexMigration(db);
let seq=0, passed=0;
function event(connection, turn, kind='candidate', room=roomId) {
  const n=++seq, id=`$context-${n}`;
  const semantic={ semantic_type:kind==='candidate'?'message.assistant':'status',provider_turn_id:turn,
    provider_completion_marker:'oysterun_provider_complete_message_notification_v1',
    provider_completion_state:kind==='candidate'?'pending_turn_completion':'turn_completed',host_session_id:hostSessionId,matrix_room_id:room,
    ...(kind==='completion'?{provider_completion_turn_id:turn,provider_completion_success:true,provider_completion_status:'completed'}:{}) };
  connection.prepare(`INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES (?,?,'m.room.message',?,?,NULL,0,?,?, '',?,?)`).run(id,room,getRouteCMatrixActorByKey(binding, kind==='candidate'?'assistant:codex':'host').matrix_user_id,n,1700000000000+n,semantic.semantic_type,JSON.stringify({msgtype:'m.text',body:kind==='candidate'?`answer ${turn}`:`${turn} completed`,'org.oysterun.semantic.v1':semantic}),JSON.stringify({host_session_id:hostSessionId}));
  return id;
}
const first=event(db,'first');event(db,'first','completion');
const nativePrepare=db.prepare.bind(db);let trace=null;
db.prepare=(sql)=>{
 const stmt=nativePrepare(sql);
 return new Proxy(stmt,{get(target,key){
  if(['get','all','run'].includes(key))return(...args)=>{if(trace)trace.push({sql,operation:key});return target[key](...args);};
  const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
 }});
};
const traces={};
function test(name,fn){fn();passed++;console.log(`PASS ${name}`);}
const readLatest=(context=null)=>latest(db,{roomId,hostSessionId,readContext:context});
const previewService=new SessionListPreviewService();
const ownerA=createCompletedSessionUnreadReader(db,{hostUserId:'a'});
const ownerB=createCompletedSessionUnreadReader(db,{hostUserId:'b'});
const schemaBefore=nativePrepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name").all();

test('opaque context wrong DB/room, forged and expired rejected; lazy empty scope',()=>{
 let expired;trace=[];
 scope(db,{roomId},ctx=>{expired=ctx;assert.equal(db.inTransaction,true);});
 assert.equal(trace.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,0);
 assert.throws(()=>checkpoint(db,{roomId,readContext:expired}),/expired/);
 const other=new Database(':memory:');
 scope(db,{roomId},ctx=>{
  assert.throws(()=>checkpoint(other,{roomId,readContext:ctx}),/mismatched/);
  assert.throws(()=>checkpoint(db,{roomId:'wrong',readContext:ctx}),/mismatched/);
  assert.throws(()=>checkpoint(db,{roomId,readContext:{}}),/Invalid/);
  assert.throws(()=>latest(db,{roomId,hostSessionId,readContext:{}}),/Invalid/);
 });other.close();trace=null;
});
test('same-scope preview + two owners: single checkpoint, single schema validation, same body/event ID',()=>{
 const standalonePreview=readMatrixTranscriptLatestPreview({binding});
 const original=originalLatest(db,{roomId,hostSessionId});
 trace=[];
 new SessionListPreviewService().readForBinding(binding);
 originalLatest(db,{roomId,hostSessionId});
 traces.separateConsumers=trace;
 assert.equal(trace.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,2);
 trace=[];
 scope(db,{roomId},ctx=>{
  const preview=previewService.readForBinding(binding,{readContext:ctx});
  assert.equal(preview.last_message_preview,standalonePreview.last_message_preview);
  assert.deepEqual(readLatest(ctx),original);
  assert.equal(ownerA.read(binding,ctx).latest_completed_event_id,first);
  assert.equal(ownerB.read(binding,ctx).latest_completed_event_id,first);
  assert.equal(checkpoint(db,{roomId,readContext:ctx}),2);
 });
 traces.shared=trace;trace=null;
 assert.equal(traces.shared.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,1);
 // One canonical compatibility check reads name and version separately.
 assert.equal(traces.shared.filter(x=>/FROM matrix_schema_meta/.test(x.sql)).length,2);
 assert.equal(traces.shared.filter(x=>/FROM matrix_completed_session_read_cursors/.test(x.sql)).length,2);
 assert.equal(traces.shared.filter(x=>/json_extract\(content_json, '\$\.body'/.test(x.sql)).length,1);
});
test('cache hit still fresh checkpoint; empty and state-only room return zero',()=>{
 trace=[];
 scope(db,{roomId},ctx=>assert.equal(previewService.readForBinding(binding,{readContext:ctx}).cache_status,'hit'));
 assert.equal(trace.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,1);
 assert.equal(trace.filter(x=>/json_extract\(content_json, '\$\.body'/.test(x.sql)).length,0);trace=null;
 db.prepare(`INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES ('$state','!state:oysterun.local','m.room.name','@human',?,'',1,0,NULL,'','{}','{}')`).run(++seq);
 for(const room of ['!empty:oysterun.local','!state:oysterun.local'])scope(db,{roomId:room},ctx=>assert.equal(checkpoint(db,{roomId:room,readContext:ctx}),0));
});
test('unread recomputes latest completion per request scope and keeps cursor fresh',()=>{
 trace=[];
 scope(db,{roomId},ctx=>assert.equal(ownerA.read(binding,ctx).latest_completed_event_id,first));
 assert(trace.some(x=>/provider_completion_marker/.test(x.sql)));
 assert.equal(trace.filter(x=>/FROM matrix_completed_session_read_cursors/.test(x.sql)).length,1);
 event(db,'unread-cache-invalidation');
 trace=[];
 scope(db,{roomId},ctx=>ownerA.read(binding,ctx));
 assert(trace.some(x=>/provider_completion_marker/.test(x.sql)));
 trace=null;
});
test('ACK commit produces new scope; separate owner cursors and exact projection parity',()=>{
 let expired;scope(db,{roomId},ctx=>{expired=ctx;ownerA.read(binding,ctx);});
 const ack=acknowledgeCompletedSessionRead(db,{hostSessionId,matrixRoomId:roomId,eventId:first,hostUserId:'a',bindings:[binding]});
 assert.equal(ack.advanced,true);assert.throws(()=>ownerA.read(binding,expired),/expired/);
 scope(db,{roomId},ctx=>{
  assert.equal(ownerA.read(binding,ctx).has_unread_completed_message,false);
  assert.equal(ownerB.read(binding,ctx).has_unread_completed_message,true);
  assert.throws(()=>ownerA.read({...binding,host_session_id:'wrong'},ctx),/binding mismatch/);
 });
 assert.deepEqual(ownerA.read(binding),readCompletedSessionUnreadProjection(db,{bindings:[binding],hostUserId:'a'}).resultBySessionId.get(hostSessionId));
});
test('caller transaction ownership and rollback; synchronous exception and async rejected',()=>{
 const before=readLatest();
 assert.throws(()=>db.transaction(()=>{
  const id=event(db,'rollback');event(db,'rollback','completion');
  scope(db,{roomId},ctx=>assert.equal(readLatest(ctx).event_id,id));
  assert.equal(db.inTransaction,true);throw Error('caller rollback');
 })(),/caller rollback/);
 assert.equal(db.inTransaction,false);assert.deepEqual(readLatest(),before);
 assert.throws(()=>scope(db,{roomId},()=>{throw Error('read failure');}),/read failure/);assert.equal(db.inTransaction,false);
 db.transaction(()=>{assert.throws(()=>scope(db,{roomId},()=>{throw Error('nested read failure');}),/nested read failure/);assert.equal(db.inTransaction,true);})();
 assert.throws(()=>scope(db,{roomId},()=>Promise.resolve()),/synchronous/);assert.equal(db.inTransaction,false);
});
// P436 (b99d00bfa): the store runs in WAL, so the second connection commits while
// the scope is open and the scope keeps reading its own snapshot.
test('real second connection append: writer commits during room scope, same snapshot until scope ends; rollback invisible',()=>{
 const writer=new Database(db.name,{timeout:0});const before=readLatest();let added;
 const mode=db.pragma('journal_mode',{simple:true});assert.equal(mode,'wal');
 scope(db,{roomId},ctx=>{
  const ck=checkpoint(db,{roomId,readContext:ctx});
  writer.exec('BEGIN');added=event(writer,'external');event(writer,'external','completion');
  writer.exec('COMMIT');
  assert.deepEqual(readLatest(ctx),before);assert.equal(checkpoint(db,{roomId,readContext:ctx}),ck);
 });
 assert.equal(readLatest().event_id,added);
 writer.exec('BEGIN');event(writer,'external-rollback');event(writer,'external-rollback','completion');writer.exec('ROLLBACK');
 assert.equal(readLatest().event_id,added);writer.close();
});
test('ordinary output invalidates preview but does not change successful-final unread',()=>{
 const before=readLatest();event(db,'unfinished');
 scope(db,{roomId},ctx=>{
  assert.equal(previewService.readForBinding(binding,{readContext:ctx}).last_message_preview,'answer unfinished');
  assert.deepEqual(readLatest(ctx),before);
 });
});
test('checkpoint and preview failure stale behavior never replaces unread truth',()=>{
 const service=new SessionListPreviewService();service.readForBinding(binding);
 const native=service.readCheckpoint;service.readCheckpoint=()=>{throw Error('checkpoint failure');};
 assert.equal(service.readForBinding(binding).status,'stale');
 const empty=new SessionListPreviewService({readCheckpoint:()=>{throw Error('failure');}});
 assert.equal(empty.readForBinding(binding).status,'unavailable');
 service.readCheckpoint=native;event(db,'preview-failure');service.readPreview=()=>{throw Error('preview failure');};
 const stale=service.readForBinding(binding);assert.equal(stale.status,'stale');assert.equal(stale.error_code,'session_preview_read_failed');
 assert.deepEqual(readLatest(),originalLatest(db,{roomId,hostSessionId}));
});
test('real projection service uses original preview/unread in per-room scope',()=>{
 const service=new SessionListProjectionService({readBindings:ids=>new Map(ids.map(id=>[id,binding])),previewService,
  prepareDecorationRead:()=>({schemaVersion:ownerA.schema_version,readUnread:(b,c)=>ownerA.read(b,c),withRoomRead:(r,fn)=>scope(db,{roomId:r},fn)})});
 const value=service.decorate([{sessionId:hostSessionId,agentId:'agent'}],[{id:hostSessionId}]);
 assert.equal(value.previews[0].last_message_preview,readMatrixTranscriptLatestPreview({binding}).last_message_preview);
 assert.equal(value.previews[0].latest_completed_event_id,readLatest().event_id);
});
test('P032 20-event window retained even when every latest row is skipped',()=>{
 const before=readLatest();
 for(let i=0;i<20;i++)event(db,`completion-only-${i}`,'completion');
 scope(db,{roomId},ctx=>{
  const rows=previewRows(db,{roomId,readContext:ctx});assert.equal(rows.length,20);
  assert.equal(previewService.readForBinding(binding,{readContext:ctx}).last_message_preview,null);
  assert.deepEqual(readLatest(ctx),before);
 });
});
test('no DDL in reads, unindexed completion parity and one shared checkpoint',()=>{
 assert.deepEqual(nativePrepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name").all(),schemaBefore);
 db.exec(`DROP INDEX ${CI}; DROP INDEX ${MI}`);
 const expected=originalLatest(db,{roomId,hostSessionId});trace=[];
 scope(db,{roomId},ctx=>{checkpoint(db,{roomId,readContext:ctx});assert.deepEqual(readLatest(ctx),expected);});
 traces.unindexed=trace;trace=null;
 assert.equal(traces.unindexed.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,1);
});
writeFileSync(join(root,'result.json'),JSON.stringify({passed,traces,journal_mode:'wal',native_second_connection:true,fixture:root},null,2));
db.close();console.log(JSON.stringify({passed,root}));
