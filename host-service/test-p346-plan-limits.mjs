// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlanLimitService, normalizePlanLimits } from './plan-limit-service.mjs';
import { createPlanLimitReaders, QuotaRpcClient } from './plan-limit-readers.mjs';
import { UsageStore } from './usage-store.mjs';
const limits = { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1800000000 }, secondary: { usedPercent: 30, windowDurationMins: 300 } } };
test('Codex labels follow duration, preserve limit IDs and omit private account fields', () => {
 const result=normalizePlanLimits('codex',{...limits,email:'secret@example.com'});
 assert.deepEqual(result.windows.map(w=>w.label),['Weekly','5-hour']);assert.doesNotMatch(JSON.stringify(result),/secret/);
 assert.equal(normalizePlanLimits('codex',{rateLimitsByLimitId:{codex:limits.rateLimits,other:{primary:{usedPercent:5,windowDurationMins:60}}}}).windows.length,3);
 assert.equal(normalizePlanLimits('codex',{account:{type:'apiKey'}}).reason,'api_key_login');
});
test('Claude plan windows, missing scope and malformed values remain explicit',()=>{
 const result=normalizePlanLimits('claude',{rate_limits_available:true,rate_limits:{five_hour:{utilization:90,resets_at:'2026-10-25T05:00:00Z'},seven_day_opus:{utilization:10},model_scoped:[{display_name:'model',utilization:4}]}});
 assert.equal(result.windows.length,3);assert.equal(result.windows[1].label,'Weekly Opus');
 assert.equal(normalizePlanLimits('claude',{rate_limits_available:false}).status,'no_data');
 assert.equal(normalizePlanLimits('claude',{rate_limits:{five_hour:{utilization:'90'}}}).status,'no_data');
});
test('Grok billing percentage and period are independent of token totals',()=>{
 const data=normalizePlanLimits('xai',{config:{creditUsagePercent:42,currentPeriod:{start:'2026-10-01T00:00:00Z',end:'2026-11-01T00:00:00Z'}}});
 assert.equal(data.windows[0].label,'Billing period');assert.equal(data.windows[0].used_percent,42);
 assert.equal(normalizePlanLimits('xai',{monthlyLimit:{val:100},usage:{totalUsed:{val:25}}}).windows[0].used_percent,25);
 assert.equal(normalizePlanLimits('xai',{config:{creditUsagePercent:null}}).status,'no_data');
});
test('at exact expiry callers receive the cached result while a shared query refreshes it', async () => {
  let now = 0;
  let calls = 0;
  let release;
  const service = new PlanLimitService({
    clock: () => now,
    readers: { codex: () => {
      calls++;
      return new Promise(resolve => { release = resolve; });
    } },
  });
  const first = service.get('codex');
  const second = service.get('codex');
  await Promise.resolve();
  assert.equal(calls, 1);
  release(limits);
  const saved = await first;
  assert.deepEqual(await second, saved);
  now = 59999;
  assert.deepEqual(await service.get('codex'), saved);
  assert.equal(calls, 1);
  now = 60000;
  assert.deepEqual(await service.get('codex'), { ...saved, refreshing: true });
  const refreshed = service.get('codex', { wait: true });
  assert.equal(calls, 2);
  release(limits);
  assert.equal((await refreshed).fetched_at, new Date(now).toISOString());
});
test('failures back off 60/120/240 seconds, recover independently, never expose raw errors',async()=>{
 let now=0,calls=0,fail=true;const service=new PlanLimitService({wait:async()=>{},clock:()=>now,readers:{codex:async()=>{calls++;if(fail)throw Error('429 secret-token');return limits;},claude:async()=>({rate_limits_available:false}),xai:async()=>({creditUsagePercent:3})}});
 for(const delay of [60000,120000,240000]){const r=await service.get('codex');assert.equal(r.backoff_ms,delay);assert.equal(r.reason,'provider_query_failed');assert.doesNotMatch(JSON.stringify(r),/secret/);await service.get('codex');now+=delay;}
 assert.equal(calls,6,'P668: each failed get reads once more after a short wait');assert.equal((await service.get('xai')).status,'available');fail=false;assert.equal((await service.get('codex')).backoff_ms,0);
});
test('push update beats an older in-flight read and shares its cached result',async()=>{
 let release;const service=new PlanLimitService({wait:async()=>{},clock:()=>1000,readers:{codex:()=>new Promise(r=>release=r)}});
 const pending=service.get('codex');await Promise.resolve();service.observeCodexUpdate(limits);release({rateLimits:{}});
 const result=await pending;assert.equal(result.status,'available');assert.equal(result.source,'account/rateLimits/updated');
 assert.deepEqual(await service.get('codex'),result);
});
function fakeRpc(handler, frames) {
 const proc=new EventEmitter();proc.stdout=new PassThrough();proc.stderr=new PassThrough();
 proc.stdin=new Writable({write(chunk,_encoding,done){const msg=JSON.parse(String(chunk));frames.push(msg);if(msg.id){queueMicrotask(()=>{const result=handler(msg);proc.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,...result})+'\n');});}done();}});
 return proc;
}
test('Codex/Grok probes send only quota methods; API-key read never requests limits or starts a thread',async()=>{
 const frames=[];let api=false;let cleaned=0;
 const readers=createPlanLimitReaders({getConfig:()=>({codex_command:process.execPath,grok_command:process.execPath}),spawnFn:()=>fakeRpc(m=>({result:m.method==='account/read'?{account:{type:api?'apiKey':'chatgpt'}}:m.method==='account/rateLimits/read'?limits:m.method==='_x.ai/billing'?{creditUsagePercent:40}:{} }),frames),cleanupFn:async()=>{cleaned++;return {status:'fixture_closed'};}});
 assert.deepEqual(await readers.codex(),limits);assert.deepEqual(frames.map(m=>m.method),['initialize','initialized','account/read','account/rateLimits/read']);
 frames.length=0;api=true;assert.equal((await readers.codex()).account.type,'apiKey');assert.ok(!frames.some(m=>m.method==='account/rateLimits/read'));
 frames.length=0;await readers.xai();assert.deepEqual(frames.map(m=>m.method),['initialize','_x.ai/billing']);assert.equal(cleaned,3);
 const client=new QuotaRpcClient(fakeRpc(()=>({result:{}}),[]));assert.throws(()=>client.request('turn/start'),/Non-quota/);
});
test('installed Claude SDK emits initialize/get_usage only, never a prompt/model call',async()=>{
 const frames=[];let proc;
 const readers=createPlanLimitReaders({getConfig:()=>({claude_command:process.execPath}),timeoutMs:2000,
  spawnFn:()=>{proc=new EventEmitter();proc.stdout=new PassThrough();proc.stderr=new PassThrough();proc.stdin=new Writable({write(chunk,_enc,done){for(const line of String(chunk).trim().split('\n')){const msg=JSON.parse(line);frames.push(msg);if(msg.type==='control_request'){const response=msg.request.subtype==='get_usage'?{rate_limits_available:true,rate_limits:{five_hour:{utilization:11}}}:{};queueMicrotask(()=>proc.stdout.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:msg.request_id,response}})+'\n'));}}done();}});return proc;},
  cleanupFn:async()=>{proc.emit('exit',0,null);proc.stdout.end();proc.stderr.end();return {status:'fixture_closed'};}});
 const result=await readers.claude();assert.equal(result.rate_limits.five_hour.utilization,11);
 assert.ok(frames.some(m=>m.request?.subtype==='get_usage'&&m.request.skip_behaviors===true));
 assert.ok(frames.every(m=>m.type==='control_request'||m.type==='control_cancel_request'));
 assert.ok(!frames.some(m=>m.type==='user'));
});
test('hung quota transport times out and executes cleanup',async()=>{
 let cleaned=false;const readers=createPlanLimitReaders({getConfig:()=>({codex_command:process.execPath}),timeoutMs:10,spawnFn:()=>{const p=new EventEmitter();p.stdout=new PassThrough();p.stderr=new PassThrough();p.stdin=new Writable({write(_c,_e,d){d();}});return p;},cleanupFn:async()=>{cleaned=true;return {};}});
 await assert.rejects(readers.codex(),{code:'plan_limit_timeout'});assert.equal(cleaned,true);
});
test('fresh UsageStore prepares private DB before SQLite creates WAL/SHM; sanitized snapshots persist',()=>{
 const root=mkdtempSync(join(tmpdir(),'p346-permissions-'));const old=process.umask(0o022);let store;
 try{store=new UsageStore({dbPath:join(root,'data','oysterun.sqlite')});for(const suffix of ['','-wal','-shm'])assert.equal(statSync(join(root,'data','oysterun.sqlite'+suffix)).mode&0o777,0o600);
 const snapshot={provider:'codex',...normalizePlanLimits('codex',limits),next_refresh_at:new Date(Date.now()+60000).toISOString()};store.saveLimitSnapshot('codex',snapshot);assert.deepEqual(store.loadLimitSnapshot('codex'),snapshot);
 const service=new PlanLimitService({wait:async()=>{},readers:{codex:()=>{throw Error('should be cached');}},loadSnapshot:p=>store.loadLimitSnapshot(p)});return service.get('codex').then(r=>assert.deepEqual(r,snapshot));
 }finally{process.umask(old);store?.close();rmSync(root,{recursive:true,force:true});}
});

test('Codex adapter quota notifications update the shared cache without emitting a Chat event', async()=>{
 const {CodexAppServerSession}=await import('./adapters/codex-app-server-adapter.mjs');
 const session=Object.create(CodexAppServerSession.prototype);EventEmitter.call(session);
 const service=new PlanLimitService({wait:async()=>{},readers:{codex:()=>{throw Error('unexpected read');}}});const events=[];
 session.on('event',event=>{events.push(event);if(event.type==='usage.plan_limit')service.observeCodexUpdate(event.limits);});
 session.handleNotification('account/rateLimits/updated',limits);
 assert.deepEqual(events.map(e=>e.type),['usage.plan_limit']);assert.equal((await service.get('codex')).windows[0].used_percent,20);
});
test('repeated provider failures cap backoff at fifteen minutes',async()=>{
 let now=0;const service=new PlanLimitService({wait:async()=>{},clock:()=>now,readers:{xai:async()=>{throw Error('offline');}}});
 for(const expected of [60000,120000,240000,480000,900000,900000]){const result=await service.get('xai');assert.equal(result.backoff_ms,expected);now+=expected;}
});
