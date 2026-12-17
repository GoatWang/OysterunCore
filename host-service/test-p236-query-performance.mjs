// Offline same-data SQL/reader evidence only. No Host/browser percentile claim.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import * as candidate from './completed-turn-navigation.mjs';
import * as original from './test-fixtures/p236-navigation-original.mjs';
import { openRouteCMatrixSQLiteStore,ensureCompletedTurnNavigationIndexMigration,MATRIX_COMPLETED_TURN_CANDIDATE_INDEX as CI,MATRIX_COMPLETED_TURN_COMPLETION_INDEX as MI } from './routec-matrix-sqlite-store.mjs';
const root=process.env.P236_QUERY_EVIDENCE || mkdtempSync(join(tmpdir(),'p236-perf-'));
mkdirSync(root,{recursive:true});const run=mkdtempSync(join(root,'performance-'));const raw=join(run,'raw.jsonl');
const room='!perf:oysterun.local',session='p236-perf';const summaries=[],planReceipts=[];
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const changedOnly=process.env.P236_QUERY_CHANGED_ONLY==='1';
const noSuccessIndexedOnly=process.env.P236_QUERY_NO_SUCCESS_INDEXED_ONLY==='1';
const operations={latest:{fn:'readLatestCompletedTurnFinalMessageFromSQLite',options:{}},previous_next:{fn:'readCompletedTurnFinalMessageNeighborsFromSQLite',options:{anchorEventId:'$c-15000'}},exact_old:{fn:'readCompletedTurnFinalMessageByEventIdFromSQLite',options:{eventId:'$c-2'}},exact_latest:{fn:'readCompletedTurnFinalMessageByEventIdFromSQLite',options:{eventId:'$c-29999'}}};
for(const scenario of ['dense','unfinished_tail','rejected_final','no_success']) {
 if(noSuccessIndexedOnly && scenario!=='no_success') continue;
 const dir=join(run,scenario);mkdirSync(dir);const db=openRouteCMatrixSQLiteStore({jsonStoragePath:join(dir,'matrix.json')});
 db.prepare(`INSERT INTO matrix_rooms(room_id,host_session_id,host_agent_id,matrix_user_id,actor_registry_version,actor_registry_source_of_truth,committed_sender_truth,semantic_role_is_sender,created_at,created_at_ms) VALUES (?,?, 'agent','@assistant:oysterun.local','routec.v1','fixture','matrix_sender',1,?,0)`).run(room,session,new Date(0).toISOString());
 const ins=db.prepare(`INSERT INTO matrix_events(event_id,room_id,type,sender,stream_seq,state_key,is_state,origin_server_ts,semantic_type,search_text,content_json,unsigned_json) VALUES (?,?,'m.room.message','@assistant:oysterun.local',?,NULL,0,?,?,'',?,'{}')`);
 let seq=0;
 function put(turn,complete=false,invalid=false) {const n=++seq;const semantic={semantic_type:complete?'session_lifecycle':'message.assistant',provider_turn_id:turn,host_session_id:session,matrix_room_id:room,provider_completion_marker:'oysterun_provider_complete_message_notification_v1',provider_completion_state:complete?'turn_completed':'pending_turn_completion',...(complete?{provider_completion_turn_id:turn,provider_completion_success:true,provider_completion_status:'completed'}:{})};ins.run(invalid?'~invalid-final':`$c-${n}`,room,n,n,semantic.semantic_type,JSON.stringify({msgtype:'m.text',body:'bounded synthetic content','org.oysterun.semantic.v1':semantic}));}
 db.transaction(()=>{
  if(scenario==='no_success') {for(let i=0;i<30000;i++)put(`unfinished-${i}`);}
  else {for(let i=0;i<10000;i++){put(`turn-${i}`);put(`turn-${i}`);put(`turn-${i}`,true);}}
  if(scenario==='unfinished_tail')for(let i=0;i<20003;i++)put(i%2?'unfinished-shared':`unfinished-${i}`);
  if(scenario==='rejected_final'){put('turn-9999',false,true);}
 })();
 const native=db.prepare.bind(db);let statements=0,collect=null;
 db.prepare=sql=>{const s=native(sql);return new Proxy(s,{get(target,k){if(k==='get'||k==='all')return(...args)=>{statements++;if(collect)collect.push({sql,args});return target[k](...args);};const v=Reflect.get(target,k,target);return typeof v==='function'?v.bind(target):v;}});};
 for(const mode of ['indexed','unindexed']) {
  if(mode==='indexed')ensureCompletedTurnNavigationIndexMigration(db);else db.exec(`DROP INDEX ${CI}; DROP INDEX ${MI}`);
  for(const [operation,{fn,options}] of Object.entries(operations)) {
   if(noSuccessIndexedOnly && !(mode==='indexed' &&
      (operation==='latest'||operation==='previous_next'))) continue;
   if(changedOnly && !(
    (mode==='indexed' && (operation==='latest'||operation==='previous_next')) ||
    (mode==='unindexed' && (operation==='latest'||operation.startsWith('exact_')))
   )) continue;
   const opts={roomId:room,hostSessionId:session,...options};
   // A known ordinary anchor even in the no-success fixture; strict side semantics.
   if(operation==='previous_next')opts.anchorEventId='$c-15000';
   const expected=original[fn](db,opts);assert.deepEqual(candidate[fn](db,opts),expected);
   collect=[];candidate[fn](db,opts);const captured=collect;collect=null;
   planReceipts.push({scenario,mode,operation,statements:captured.map(({sql,args})=>({sql,args,plan:native('EXPLAIN QUERY PLAN '+sql).all(...args)}))});
   const samples={original:[],candidate:[]};const counts={original:[],candidate:[]};
   for(let i=0;i<100;i++)for(const variant of i%2?['candidate','original']:['original','candidate']) {
    const mod=variant==='candidate'?candidate:original;statements=0;const cpu=process.cpuUsage();const start=performance.now();let result,error;
    try{result=mod[fn](db,opts);}catch(e){error={name:e.name,code:e.code??null,message:e.message};}
    const ms=performance.now()-start;const used=process.cpuUsage(cpu);const count=statements;
    appendFileSync(raw,JSON.stringify({scenario,mode,operation,variant,sample:i+1,elapsed_ms:ms,cpu_user_us:used.user,cpu_system_us:used.system,statement_reads:count,result_sha256:error?null:hash(result),error,rows:seq})+'\n');
    if(error)throw new Error(JSON.stringify(error));assert.deepEqual(result,expected);
    samples[variant].push(ms);counts[variant].push(count);
   }
   const statistics=Object.fromEntries(Object.entries(samples).map(([k,values])=>{const sorted=[...values].sort((a,b)=>a-b);return[k,{n:values.length,p50_ms:sorted[49],p95_ms:sorted[94],max_ms:sorted[99],statement_reads_min:Math.min(...counts[k]),statement_reads_max:Math.max(...counts[k])}];}));
   summaries.push({scenario,mode,operation,rows:seq,statistics});
   writeFileSync(join(run,'checkpoint.json'),JSON.stringify(summaries,null,2));
   console.log(JSON.stringify(summaries.at(-1)));
  }
 }
 db.close();
}
writeFileSync(join(run,'plans.json'),JSON.stringify(planReceipts,null,2));
writeFileSync(join(root,'performance-summary.json'),JSON.stringify({status:'PASS_PARITY',changed_cells_only:changedOnly,no_success_indexed_only:noSuccessIndexedOnly,run,raw,samples_per_variant_per_cell:100,cells:summaries,limitations:['Same-process warm/cache-uncontrolled offline synthetic SQL, not OS-cold or original full-scale fixture.','No Host/browser/E1 PASS from these measurements; failures/incomplete original runtime evidence unchanged.','All tail/fallback/no-success samples retained; no latency threshold abort.'],node:process.version,execPath:process.execPath,abi:process.versions.modules,rss:process.memoryUsage().rss},null,2));
