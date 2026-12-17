// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P558: schedules run in the Host time zone; these fixtures use UTC, so the Host runs in UTC.
process.env.TZ = "UTC";
import { writeProviderModelParams } from './provider-model-params.mjs';
writeProviderModelParams({provider_models:{codex:{models:[{id:'gpt-5.5',reasoningEffortOptions:['low','high'],defaultReasoningEffort:'low'}]}}});
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SchedulerService } from './scheduler-service.mjs';
import { SchedulerStore } from './scheduler-store.mjs';
import { normalizeScheduleWindow, nextScheduleRunInWindow } from './scheduler-time-window.mjs';

function fixture() {
  const root=mkdtempSync(join(tmpdir(),'p394-')); const folder=join(root,'agent');mkdirSync(folder);
  let now='2026-10-25T08:00:00.000Z'; const clock=()=>new Date(now);
  const store=new SchedulerStore({configDir:join(root,'host'),clock});
  const options={store,clock,getBrowserRootProjects:()=>[{agent_folder:folder,project_id:'agent'}],getProjectIndexGeneration:()=>1};
  const service=new SchedulerService(options);
  const input={agentId:'agent',prompt:'P394',enabled:true,timezone:'UTC',rule:{type:'daily',time:'09:00',timezone:'UTC'},targetBinding:{kind:'setup_snapshot',setup_snapshot:{provider:'codex',model:'gpt-5.5',reasoning_effort:'low',approval_policy:'never',agent_folder:folder,cwd:folder}}};
  return {root,folder,store,options,service,input,setTime:v=>now=v,close:()=>{store.close();rmSync(root,{recursive:true,force:true});}};
}

test('P394 portable bounds round-trip, due selection, cached expiry and restart; in-flight run completes',async()=>{
 const f=fixture();try {
  const row=f.service.createHostScheduleForDashboard({...f.input,end_at:'2026-10-25T09:01:00Z'}).schedule;
  assert.equal(row.end_at,'2026-10-25T09:01:00.000Z');
  const portable=JSON.parse(readFileSync(join(f.folder,'.oysterun/schedulers.json'))).schedulers[0];assert.equal(portable.end_at,row.end_at);
  assert.equal(f.service.portableDefinitionStore.listDueSchedules('2026-10-25T08:59:59Z').length,0);
  f.setTime('2026-10-25T09:00:00.000Z');let release;const done=new Promise(r=>release=r);let started;const entered=new Promise(r=>started=r);
  const dispatch=f.service.drainDueSchedules({dispatcher:{dispatchHostScheduleDirect:async()=>{started();await done;return {ok:true,exit_code:0,completed_at:'2026-10-25T09:02:00Z'};}}});
  await entered;f.setTime('2026-10-25T09:01:00.000Z');
  assert.equal(f.service.requireHostSchedule(row.id).status,'expired');release();const result=await dispatch;assert.equal(result.dispatched_count,1);
  assert.equal(f.service.requireHostSchedule(row.id).status,'expired');
  const restored=new SchedulerService(f.options);const after=restored.requireHostSchedule(row.id);assert.equal(after.status,'expired');assert.equal(after.stop_reason,'end_at_reached');assert.equal(after.next_run_at,null);
  assert.equal((await restored.drainDueSchedules({dispatcher:{dispatchHostScheduleDirect:()=>assert.fail('expired run')}})).due_count,0);
 }finally{f.close();}
});

test('P394 start skips matching runs before start, update and clear persist, absent P375-style bounds unchanged',()=>{
 const f=fixture();try {
  const legacy=f.service.createHostScheduleForDashboard(f.input).schedule;assert.equal(legacy.next_run_at,'2026-10-25T09:00:00.000Z');
  const row=f.service.createHostScheduleForDashboard({...f.input,start_at:'2026-10-26T10:00:00Z',end_at:'2026-10-28T00:00:00Z'}).schedule;
  assert.equal(row.next_run_at,'2026-10-27T09:00:00.000Z');assert.equal(row.start_at,'2026-10-26T10:00:00.000Z');
  assert.equal(f.service.portableDefinitionStore.listDueSchedules('2026-10-26T09:00:00Z').some(x=>x.id===row.id),false);
  const updated=f.service.updateHostScheduleForDashboard({scheduleId:row.id,start_at:'2026-10-25T08:30:00Z',end_at:'2026-10-25T10:00:00Z'}).schedule;assert.equal(updated.next_run_at,legacy.next_run_at);
  const cleared=f.service.updateHostScheduleForDashboard({scheduleId:row.id,start_at:null,end_at:null}).schedule;assert.equal(cleared.end_at,null);assert.equal(cleared.start_at,null);
  const file=JSON.parse(readFileSync(join(f.folder,'.oysterun/schedulers.json')));assert.equal(Object.hasOwn(file.schedulers[0],'end_at'),false);
  for(const type of ['daily','weekly','monthly']) {const rule={type,time:'09:00',timezone:'UTC',weekdays:[0],day_of_month:25};assert.ok(nextScheduleRunInWindow(rule,{},'2026-10-25T08:00:00Z'));}
 }finally{f.close();}
});

test('P394 rejects malformed, past, pre-first-run and inverted bounds atomically',()=>{
 const f=fixture();try{
  const row=f.service.createHostScheduleForDashboard(f.input).schedule;
  for(const fields of [{end_at:'bad'},{start_at:'2026-02-30T09:00:00Z'},{end_at:'2026-10-25T07:00:00Z'},{end_at:'2026-10-25T08:59:00Z'},{start_at:'2026-10-27T00:00:00Z',end_at:'2026-10-26T00:00:00Z'},{end_at:'2026-10-25T09:00:00Z'}]){
   assert.throws(()=>f.service.createHostScheduleForDashboard({...f.input,...fields}));
   assert.throws(()=>f.service.updateHostScheduleForDashboard({scheduleId:row.id,...fields}));
  }
  assert.equal(f.service.requireHostSchedule(row.id).end_at,null);
  assert.equal(normalizeScheduleWindow({end_at:'2026-10-25T18:00:00+08:00'}).end_at,'2026-10-25T10:00:00.000Z');
  assert.equal(nextScheduleRunInWindow({type:'once',at:'2026-10-25T09:00:00Z',timezone:'UTC'},{start_at:'2026-10-25T10:00:00Z'},'2026-10-25T08:00:00Z'),null);
 }finally{f.close();}
});

test('P394 last allowed run is not repeated while waiting for end, including restart',async()=>{
 const f=fixture();try{
 const row=f.service.createHostScheduleForDashboard({...f.input,end_at:'2026-10-25T10:00:00Z'}).schedule;
 f.setTime('2026-10-25T09:00:00.000Z');let count=0;const dispatcher={dispatchHostScheduleDirect:async()=>{count++;return {ok:true};}};
 await f.service.drainDueSchedules({dispatcher});assert.equal(count,1);
 f.setTime('2026-10-25T09:01:00.000Z');await f.service.drainDueSchedules({dispatcher});
 await new SchedulerService(f.options).drainDueSchedules({dispatcher});assert.equal(count,1);
 assert.equal(f.service.requireHostSchedule(row.id).next_run_at,null);
 }finally{f.close();}
});

test('P394 weekly delayed start and timezone window select the first matching instant',()=>{
 const rule={type:'weekly',weekdays:['monday'],time:'09:00',timezone:'Asia/Taipei'};
 assert.equal(nextScheduleRunInWindow(rule,{start_at:'2026-10-26T01:00:00.000Z'},'2026-10-25T00:00:00Z'),'2026-11-02T01:00:00.000Z');
 assert.equal(nextScheduleRunInWindow(rule,{start_at:'2026-10-25T01:00:00.000Z',end_at:'2026-10-26T02:00:00.000Z'},'2026-10-25T00:00:00Z'),'2026-10-26T01:00:00.000Z');
});

test('P394 queued due row rechecks edited start before dispatch',async()=>{
 const f=fixture();try {
 const row=f.service.createHostScheduleForDashboard(f.input).schedule;
 f.setTime('2026-10-25T09:00:00.000Z');const stale=f.service.requireHostSchedule(row.id);
 f.service.updateHostScheduleForDashboard({scheduleId:row.id,start_at:'2026-10-26T00:00:00Z'});
 const result=await f.service.drainSingleHostSchedule(stale,{now:'2026-10-25T09:00:00.000Z',dispatcher:{dispatchHostScheduleDirect:()=>assert.fail('must not dispatch before edited start')}});
 assert.equal(result.reason,'outside_schedule_window');
 }finally{f.close();}
});
