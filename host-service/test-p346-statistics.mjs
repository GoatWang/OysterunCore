// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UsageStore} from './usage-store.mjs';
import {readUsageStatistics} from './usage-statistics.mjs';
function fixture(t,now='2026-10-25T02:00:00Z',timezone='Asia/Taipei'){
 const root=mkdtempSync(join(tmpdir(),'p346-stats-'));const store=new UsageStore({dbPath:join(root,'data/oysterun.sqlite'),clock:()=>new Date(now),timezone});t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});return store;
}
function record(store,key,at,{schedule_id=null,session_id=key,agent_folder='/fixture',tokens=100}={}){
 return store.record({provider:'claude',key,completed_at:at,finalized:true,usage:{inputTokens:tokens,outputTokens:10,cachedReadTokens:20,cachedWriteTokens:5}}, {session_id,session_title:'Session '+session_id,schedule_id,schedule_name:schedule_id?'Daily report':null,agent_folder,source:schedule_id?'scheduler':'chat'});
}
test('Host midnight, hourly totals, shared range and schedule/folder grouping',t=>{
 const s=fixture(t);record(s,'old','2026-10-24T15:59:59Z');record(s,'a','2026-10-24T16:00:00Z',{schedule_id:'s1'});record(s,'b','2026-10-25T00:00:00Z',{schedule_id:'s1'});record(s,'c','2026-10-25T01:00:00Z');
 const today=readUsageStatistics(s);assert.equal(today.totals.total,405);assert.equal(today.providers[0].top.length,2);assert.equal(today.providers[0].top[0].name,'Daily report');assert.equal(today.providers[0].top[0].total,270);assert.equal(today.buckets[0].providers.claude.total,135);
 const week=readUsageStatistics(s,{range:'week'});assert.equal(week.start_day,'2026-10-19');assert.equal(week.totals.total,540);assert.equal(readUsageStatistics(s,{group:'folder'}).providers[0].top.length,1);
});
test('archiving does not change chart or ranking totals; interval changes only buckets',t=>{
 const s=fixture(t);record(s,'old','2026-10-20T01:00:00Z');record(s,'now','2026-10-25T01:00:00Z');
 const before=readUsageStatistics(s,{range:'month'});s.archive();assert.deepEqual(readUsageStatistics(s,{range:'month'}),before);
 const weeks=readUsageStatistics(s,{range:'month',interval:'week'});assert.deepEqual(weeks.providers,before.providers);assert.deepEqual(weeks.totals,before.totals);assert.ok(weeks.buckets.length<before.buckets.length);
});
test('calendar year handles leap day; invalid queries rejected; empty and not-recorded distinct',t=>{
 const s=fixture(t,'2024-02-29T12:00:00Z','UTC');const year=readUsageStatistics(s,{range:'year',interval:'month'});assert.equal(year.start_day,'2023-03-01');assert.equal(year.buckets.length,12);assert.equal(year.buckets[0].recorded,false);assert.equal(year.buckets.at(-1).recorded,true);assert.equal(year.totals.input_uncached,null);assert.equal(year.providers[0].top.length,0);
 for(const query of [{range:'bad'},{range:'week',interval:'hour'},{group:'bad'}])assert.throws(()=>readUsageStatistics(s,query),/Invalid usage/);
});
test('Top 5 is deterministic, provider-separated, and preserves unknown categories',t=>{
 const s=fixture(t);for(let i=0;i<7;i++)record(s,'s'+i,'2026-10-25T01:00:00Z',{tokens:i*10});
 s.record({provider:'codex',key:'cx',completed_at:'2026-10-25T01:00:00Z',finalized:true,usage:{input_tokens:100,cached_input_tokens:80,output_tokens:10}},{session_id:'cx',session_title:'Codex',source:'chat'});
 const result=readUsageStatistics(s);assert.equal(result.providers[0].top.length,5);assert.equal(result.providers[0].work_count,7);assert.equal(result.providers[0].top[0].name,'Session s6');assert.equal(result.providers[1].cache_write,null);assert.equal(result.providers[2].turns,0);
});
// R1022-OF7/OF9: rows stay keyed by Session/schedule id and absolute folder; display names resolve when read.
import {mkdirSync,realpathSync} from 'node:fs';
import {createUsageDisplayResolver} from './usage-statistics.mjs';
import {deriveBrowserRootProjectId} from './browser-root-project-index.mjs';
test('R1022-OF9 current Session/schedule names at read time; recorded name only when gone',t=>{
 const s=fixture(t);
 record(s,'k1','2026-10-25T01:00:00Z',{session_id:'live'});record(s,'k2','2026-10-25T01:00:00Z',{session_id:'live'});
 record(s,'k3','2026-10-25T01:00:00Z',{session_id:'stopped'});record(s,'k4','2026-10-25T01:00:00Z',{session_id:'gone'});
 record(s,'k5','2026-10-25T01:00:00Z',{schedule_id:'sched'});record(s,'k6','2026-10-25T01:00:00Z',{schedule_id:'deleted'});
 const resolver=createUsageDisplayResolver({liveSession:id=>id==='live'?{sessionName:'Renamed live'}:null,
  historySessions:()=>[{session_id:'stopped',session_name:'Renamed history'},{session_id:'live',session_name:'Older history name'}],
  schedules:()=>[{id:'sched',name:'Renamed schedule'}],projectForFolder:()=>{throw new Error('none');},browseRoot:()=>'/nowhere',realpath:p=>p,deriveAgentId:deriveBrowserRootProjectId});
 const top=readUsageStatistics(s,{resolver}).providers[0].top;const byId=Object.fromEntries(top.map(i=>[i.id,i.name]));
 assert.deepEqual(byId,{'session:live':'Renamed live','session:stopped':'Renamed history','session:gone':'Session gone','scheduler:sched':'Renamed schedule','scheduler:deleted':'Daily report'});
 assert.equal(top.find(i=>i.id==='session:live').turns,2);
 const plain=readUsageStatistics(s).providers[0].top;assert.equal(plain.find(i=>i.id==='session:live').name,'Session live');
 // A failing lookup source falls back to the recorded name instead of failing the page.
 const broken=createUsageDisplayResolver({liveSession:()=>{throw new Error('x');},historySessions:()=>{throw new Error('bad json');},schedules:()=>{throw new Error('x');},projectForFolder:()=>{throw new Error('x');},browseRoot:()=>{throw new Error('x');},realpath:p=>p,deriveAgentId:deriveBrowserRootProjectId});
 assert.equal(readUsageStatistics(s,{resolver:broken}).providers[0].top.find(i=>i.id==='session:live').name,'Session live');
});
test('R1022-OF7 Folder rows: Agent ID title, path relative to the Browser Root, full path outside it',t=>{
 const base=realpathSync(mkdtempSync(join(tmpdir(),'p346-of7-')));t.after(()=>rmSync(base,{recursive:true,force:true}));
 const root=join(base,'Root'),inside=join(root,'My Project'),nested=join(root,'group','Deep_Folder'),outside=join(base,'elsewhere','Other'),startFolder=join(inside,'reports');
 for(const dir of [inside,nested,outside,startFolder])mkdirSync(dir,{recursive:true});
 const s=fixture(t);record(s,'a','2026-10-25T01:00:00Z',{agent_folder:inside,tokens:500});record(s,'b','2026-10-25T01:00:00Z',{agent_folder:nested,tokens:400});
 record(s,'c','2026-10-25T01:00:00Z',{agent_folder:outside,tokens:300});record(s,'d','2026-10-25T01:00:00Z',{agent_folder:join(base,'deleted','Old Agent'),tokens:200});record(s,'e','2026-10-25T01:00:00Z',{agent_folder:null,tokens:100});record(s,'f','2026-10-25T01:00:00Z',{agent_folder:startFolder,tokens:450});
 const resolver=createUsageDisplayResolver({liveSession:()=>null,historySessions:()=>[{session_id:'x',agent_id:'other-agent',agent_folder:outside}],schedules:()=>[],
  projectForFolder:f=>{if(f===inside)return {project_id:'my-project'};throw Object.assign(new Error('nf'),{code:'browser_root_project_not_found'});},browseRoot:()=>root,realpath:realpathSync,deriveAgentId:deriveBrowserRootProjectId});
 const top=readUsageStatistics(s,{group:'folder',resolver}).providers[0].top;
 assert.deepEqual(top.map(i=>[i.id,i.name,i.subtitle]),[[inside,'my-project','My Project'],[startFolder,'my-project','My Project/reports'],[nested,'group','group/Deep_Folder'],[outside,'other-agent',outside],[join(base,'deleted','Old Agent'),'old-agent',join(base,'deleted','Old Agent')]]);
 assert.ok(top.every(i=>i.kind==='folder'&&i.path===i.id));
});
