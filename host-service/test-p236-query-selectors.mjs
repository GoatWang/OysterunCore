// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import * as current from './completed-turn-navigation.mjs';
import * as original from './test-fixtures/p236-navigation-original.mjs';
import { openRouteCMatrixSQLiteStore, ensureCompletedTurnNavigationIndexMigration,
  readCompletedTurnNavigationIndexCapabilities, MATRIX_COMPLETED_TURN_CANDIDATE_INDEX as CI,
  MATRIX_COMPLETED_TURN_COMPLETION_INDEX as MI } from './routec-matrix-sqlite-store.mjs';

const root = process.env.P236_QUERY_EVIDENCE || mkdtempSync(join(tmpdir(), 'p236-query-'));
mkdirSync(root, { recursive: true });
const fixtureRoot = mkdtempSync(join(root, 'fixture-'));
const db = openRouteCMatrixSQLiteStore({ jsonStoragePath: join(fixtureRoot, 'matrix.json') });
const session = 'p236-query-test'; const room = '!query:oysterun.local';
const keys = { latest: 'readLatestCompletedTurnFinalMessageFromSQLite', exact: 'readCompletedTurnFinalMessageByEventIdFromSQLite', neighbors: 'readCompletedTurnFinalMessageNeighborsFromSQLite' };
let seq = 0, assertions = 0, hook = null, trace = null;
const nativePrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const statement = nativePrepare(sql);
  return new Proxy(statement, { get(target, key) {
    if (key === 'get' || key === 'all') return (...args) => {
      const entry = { sql, args, operation: key }; if (trace) trace.push(entry);
      const result = target[key](...args);
      if (hook) hook(sql, result);
      return result;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
};
function addRoom(id) { db.prepare(`INSERT INTO matrix_rooms(room_id,host_session_id,host_agent_id,matrix_user_id,actor_registry_version,actor_registry_source_of_truth,committed_sender_truth,semantic_role_is_sender,created_at,created_at_ms) VALUES (?,?,?,?,'routec.v1','fixture','matrix_sender',1,?,0)`).run(id,session,'agent','@assistant:oysterun.local',new Date(0).toISOString()); }
addRoom(room); addRoom('!other:oysterun.local'); addRoom('!empty:oysterun.local');
function event(turn, kind='candidate', options={}, connection=db) {
  const n=++seq; const id=options.id || `$q${n}`;
  const semantic = kind === 'noise' ? { semantic_type:'message.user' } : {
    semantic_type: kind === 'completion' ? 'session_lifecycle' : 'message.assistant',
    provider_turn_id:turn, provider_completion_marker:'oysterun_provider_complete_message_notification_v1',
    provider_completion_state:kind === 'completion' ? 'turn_completed' : 'pending_turn_completion',
    host_session_id:session, matrix_room_id:options.room || room,
    ...(kind === 'completion' ? {provider_completion_turn_id:turn,provider_completion_success:true,provider_completion_status:'completed'} : {}),
    ...options.semantic,
  };
  const content={ body:options.body ?? 'synthetic output',msgtype:'m.text',...(options.delta ? {delta:true}:{}),'org.oysterun.semantic.v1':semantic };
  connection.prepare(`INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES (?,?,'m.room.message','@assistant:oysterun.local',?,NULL,?,?,?,'',?,'{}')`).run(id,options.room||room,n,options.state?1:0,n, options.storedType || semantic.semantic_type,JSON.stringify(content));
  return id;
}
function call(mod, kind, opts={}) { return mod[keys[kind]](db,{roomId:room,hostSessionId:session,...opts}); }
function parity(kind,opts={},allowProofDifference=false) {
  let a,b,ea,eb;try{a=call(original,kind,opts);}catch(e){ea=e;}try{b=call(current,kind,opts);}catch(e){eb=e;}
  if(ea||eb){assert.equal(eb?.message,ea?.message);assertions++;return b;}
  // The original reports index capability. P236 reports the strategy actually
  // executed, so fallback after an indexed fast attempt may differ by design.
  if(kind==='neighbors' && (a.proof || b.proof)) {
    const compareOriginal={...a};const compareCurrent={...b};
    delete compareOriginal.proof;delete compareCurrent.proof;
    assert.deepEqual(compareCurrent,compareOriginal);assert.ok(b.proof);
  } else assert.deepEqual(b,a);
  assertions++;return b;
}
function indexes(mode) {
  db.exec(`DROP INDEX IF EXISTS ${CI}; DROP INDEX IF EXISTS ${MI}`);
  if(mode!=='none') { ensureCompletedTurnNavigationIndexMigration(db); if(mode==='completion')db.exec(`DROP INDEX ${CI}`);if(mode==='candidate')db.exec(`DROP INDEX ${MI}`); }
  if(mode==='wrong') {db.exec(`DROP INDEX ${MI}; CREATE INDEX ${MI} ON matrix_events(room_id,stream_seq)`);}
}
const modes=['both','completion','candidate','none','wrong'];
const events=[];
events.push(event('one'));event('one','completion');
events.push(event('cross'));events.push(event('anchor','noise'));events.push(event('cross'));event('cross','completion');
for(const type of ['tool.result','tool.failure','thinking.reasoning']) {events.push(event(type,'candidate',{semantic:{semantic_type:type}}));event(type,'completion');}
events.push(event('invalid-last'));event('invalid-last','completion');events.push(event('invalid-last','candidate',{id:'~local-final'}));
events.push(event('invalid-release'));event('invalid-release','completion');event('invalid-release','completion',{id:'~local-release'});
events.push(event('reasoning-empty','candidate',{body:'',semantic:{semantic_type:'thinking.reasoning'}}));event('reasoning-empty','completion');
events.push(event('one','candidate',{delta:true}));
events.push(event('failed'));event('failed','completion',{semantic:{provider_completion_status:'failed'}});
events.push(event('numeric-success'));event('numeric-success','completion',{semantic:{provider_completion_success:1}});
events.push(event('one','candidate',{state:true}));
events.push(event('pending'));event('old-late');event('old-late','completion');event('one','completion');event('one','completion');
for(const status of ['cancelled','interrupted','error']) {events.push(event(status));event(status,'completion',{semantic:{provider_completion_status:status}});}
events.push(event('foreign','candidate',{room:'!other:oysterun.local'}));event('foreign','completion',{room:'!other:oysterun.local'});
for(const turn of [' ',123]) {events.push(event(turn));event(turn,'completion');}
// A valid output with a later invalid raw final must never resurrect its earlier output.
events.push(event('resurrect'));event('resurrect','completion');events.push(event('resurrect','candidate',{id:'~resurrect-last'}));
for(const mode of modes) {
  indexes(mode);
  parity('latest');const latestNeighbors=parity('neighbors',{anchorPosition:'latest'},mode==='wrong');
  assert.equal(latestNeighbors.proof.lookup_strategy,
    'unindexed_completed_turn_final_message');
  for(const id of events) {parity('exact',{eventId:id});parity('neighbors',{anchorEventId:id},mode==='wrong');}
  for(const opts of [{eventId:'missing'},{eventId:events[0],roomId:'!other:oysterun.local'},{eventId:events[0],hostSessionId:''}])parity('exact',opts);
  for(const opts of [{anchorEventId:'missing'},{},{anchorPosition:'invalid'},{anchorPosition:'latest',roomId:'!empty:oysterun.local'},{anchorPosition:'latest',hostSessionId:''}])parity('neighbors',opts,mode==='wrong');
  assert.equal(call(current,'exact',{eventId:events.at(-2)}),null);
}
// Actual plans and statements, including removal of latest/checkpoint on event anchors.
indexes('both');trace=[];call(current,'neighbors',{anchorEventId:events[3]});const neighborsTrace=trace;trace=null;
assert.equal(neighborsTrace.filter(x=>x.sql.includes('SELECT c.event_id')).length,2);
assert.equal(neighborsTrace.filter(x=>/SELECT stream_seq\s+FROM matrix_events/.test(x.sql)).length,0);
trace=[];call(current,'neighbors',{anchorPosition:'latest'});const latestTrace=trace;trace=null;
// This fixture's rejected last raw candidate intentionally exercises original fallback.
assert.ok(latestTrace.some(x=>x.sql.includes('candidate_finals')));
const plans={};
for(const direction of ['previous','next']) {
 plans[direction]=current.explainCompletedTurnFinalMessageSelectorForTest(db,{roomId:room,anchorSeq:5,direction});
 const detail=plans[direction].map(x=>x.detail).join('\n');
 assert.match(detail,/SEARCH c USING INDEX idx_matrix_events_room_(?:type_)?seq .*stream_seq[<>]/);assert.match(detail,new RegExp(CI));assert.match(detail,new RegExp(MI));assert.doesNotMatch(detail,/USE TEMP B-TREE/);
}
trace=[];call(current,'exact',{eventId:events[0]});const exactTrace=trace;trace=null;
const exactEntry=exactTrace.find(x=>x.sql.includes('SELECT c.event_id'));
plans.exact=nativePrepare('EXPLAIN QUERY PLAN '+exactEntry.sql).all(...exactEntry.args);
assert.match(plans.exact.map(x=>x.detail).join('\n'),/sqlite_autoindex_matrix_events_1/);
// P436 (b99d00bfa) WAL: a separate writer commits in the middle of a read, and the
// read still answers from the snapshot it started with.
const writer=new Database(db.name,{timeout:0});let append=false;
const journalMode=db.pragma("journal_mode",{simple:true});assert.equal(journalMode,"wal");
function committedAppend(write) {writer.exec("BEGIN");write();writer.exec("COMMIT");}
const before=call(original,'neighbors',{anchorEventId:events[3]});
hook=(sql)=>{if(!append && /SELECT event_id, stream_seq/.test(sql)){append=true;committedAppend(()=>{event('snapshot-new','candidate',{},writer);event('snapshot-new','completion',{},writer);});}};
const during=call(current,'neighbors',{anchorEventId:events[3]});hook=null;assert.ok(append);assert.deepEqual(during,before);assertions++;
const previousLatest=call(current,'latest');append=false;
hook=(sql)=>{if(!append && /SELECT stream_seq\s+FROM matrix_events/.test(sql)){append=true;committedAppend(()=>event('snapshot-new','candidate',{},writer));}};
assert.deepEqual(call(current,'latest'),previousLatest);hook=null;assert.ok(append);assert.notDeepEqual(call(current,'latest'),previousLatest);assertions++;
writer.close();
const count=nativePrepare('SELECT COUNT(*) n FROM matrix_events').get().n;
assert.throws(()=>db.transaction(()=>{assert.ok(db.inTransaction);call(current,'latest');assert.ok(db.inTransaction);event('rollback');throw new Error('caller rollback');})(),/caller rollback/);
assert.equal(nativePrepare('SELECT COUNT(*) n FROM matrix_events').get().n,count);assert.equal(db.inTransaction,false);
hook=(sql)=>{if(sql.includes('SELECT c.event_id'))throw new Error('injected read error');};
assert.throws(()=>call(current,'latest'),/injected read error/);assert.equal(db.inTransaction,false);
db.transaction(()=>{assert.throws(()=>call(current,'latest'),/injected read error/);assert.equal(db.inTransaction,true);})();hook=null;
// Only final at anchor: no_completed_turns must be false even when both neighbors are null.
addRoom('!single:oysterun.local');const single=event('single','candidate',{room:'!single:oysterun.local'});event('single','completion',{room:'!single:oysterun.local'});
const only=parity('neighbors',{roomId:'!single:oysterun.local',anchorEventId:single});assert.equal(only.boundaries.no_completed_turns,false);
// The weaker latest capability must not inherit directional's two-index gate.
const strategyTraces=[];
for(const mode of modes) {
  indexes(mode);
  trace=[];call(current,'latest',{roomId:'!single:oysterun.local'});const reads=trace;trace=null;
  const selector=reads.find(x=>x.sql.includes('SELECT c.event_id'));
  if(mode==='both'||mode==='completion') {assert.doesNotMatch(selector.sql,/GROUP BY/);assert.match(selector.sql,/SELECT m.stream_seq/);}
  else {
    assert.match(selector.sql,/recent_candidates AS MATERIALIZED/);
    assert.match(selector.sql,/successful_recent AS MATERIALIZED/);
    assert.match(selector.sql,/candidate_finals AS MATERIALIZED/);
  }
  const schemaBefore=nativePrepare("SELECT name, sql FROM sqlite_master WHERE type='index' ORDER BY name").all();
  trace=[];const result=call(current,'neighbors',{roomId:'!single:oysterun.local',anchorEventId:single});const singleTrace=trace;trace=null;
  assert.equal(result.boundaries.no_completed_turns,false);
  assert.equal(singleTrace.filter(x=>x.sql.includes('SELECT c.event_id')).length,
    mode==='both'||mode==='completion' ? 3 : 4);
  assert.deepEqual(nativePrepare("SELECT name, sql FROM sqlite_master WHERE type='index' ORDER BY name").all(),schemaBefore);
  strategyTraces.push({mode,reads,singleTrace});
}
// Targeted malformed storage still raises; never convert SQL failures to null.
indexes('none');addRoom('!malformed:oysterun.local');const broken=event('broken','candidate',{room:'!malformed:oysterun.local'});
nativePrepare("UPDATE matrix_events SET content_json = 'invalid-json' WHERE event_id = ?").run(broken);
parity('latest',{roomId:'!malformed:oysterun.local'});parity('exact',{roomId:'!malformed:oysterun.local',eventId:broken});
nativePrepare("DELETE FROM matrix_events WHERE event_id = ?").run(broken);
// Gap and dense unfinished tail over 20k; no raw scan/candidate cap.
db.transaction(()=>{for(let i=0;i<20003;i++)event('gap','noise');})();const far=event('far');event('far','completion');
db.transaction(()=>{for(let i=0;i<20003;i++)event(i%2?'same-unfinished':`unfinished-${i}`);})();
for(const mode of ['both','none']) {indexes(mode);parity('latest');parity('exact',{eventId:far});parity('neighbors',{anchorEventId:events[0]});parity('neighbors',{anchorPosition:'latest'});}
writeFileSync(join(root,'query-correctness.json'),JSON.stringify({status:'PASS',asserted_oracle_comparisons:assertions,index_modes:modes,rows:nativePrepare('SELECT COUNT(*) n FROM matrix_events').get().n,plans,strategyTraces,neighborsTrace,latestFallbackTrace:latestTrace,exactTrace,snapshot_writer:true,journalMode,writer_commit_during_read:true,caller_rollback:true,read_errors_preserved:true,fixture_path:fixtureRoot},null,2));
db.close();console.log(JSON.stringify({status:'PASS',asserted_oracle_comparisons:assertions,fixtureRoot}));
