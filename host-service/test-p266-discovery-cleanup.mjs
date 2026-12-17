// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { discoverCodexProviderModels } from './codex-model-discovery.mjs';
import { ownDiscoveryProcess, spawnDiscoveryProcess, readDiscoveryProcessTable, collectDiscoveryCleanup } from './model-discovery-process.mjs';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const unknown = (error) => error.code === 'model_discovery_cleanup_failed' && error.details.process_cleanup.status === 'unknown';

test('anchored discovery: graceful/forced/timeout/abort/root exit/escape; unrelated sentinel survives', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p266-v4-'));
  const command = join(dir, 'codex-fixture');
  writeFileSync(command, `#!${process.execPath}\n` + `
const {spawn}=require('node:child_process');const fs=require('node:fs');
const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000);setTimeout(()=>process.exit(0),2200)'],{stdio:'ignore',detached:process.env.MODE==='escape'});
fs.writeFileSync(process.env.PIDS,JSON.stringify([process.pid,child.pid]));
if(process.env.MODE==='root-exit')setTimeout(()=>process.exit(0),50);
process.on('SIGTERM',()=>{if(process.env.MODE==='normal')process.exit(0)});
setTimeout(()=>process.exit(0),3000);
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);if(!m.id||['hang','abort','root-exit'].includes(process.env.MODE))return;
 process.stdout.write(JSON.stringify({id:m.id,result:m.method==='model/list'?{models:[{id:'fixture'}]}:{}})+'\\n');
});`, { mode: 0o755 });
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000);setTimeout(()=>process.exit(0),20000)'], { stdio: 'ignore' });
  const sentinelExit = new Promise(resolve => sentinel.once('exit', resolve));
  try {
    for (const mode of ['normal','resistant','hang','abort','root-exit','escape']) {
      const pidsPath=join(dir,mode);const controller=new AbortController();
      const result=discoverCodexProviderModels({command,timeoutMs:500,signal:controller.signal,env:{MODE:mode,PIDS:pidsPath}}).catch(error=>error);
      if(mode==='abort') { while(!existsSync(pidsPath))await sleep(10);controller.abort(); }
      const outcome=await result;
      const failed=['hang','abort','root-exit'].includes(mode);
      const cleanup=failed?outcome.details.process_cleanup:outcome.process_cleanup;
      assert.equal(cleanup.status,'unknown');
      assert.equal(cleanup.reason,'detached_descendants_unprovable');
      if(failed)assert.equal(outcome.code,({hang:'codex_discovery_timeout',abort:'codex_app_server_error','root-exit':'codex_app_server_exit'})[mode]);
      else assert.equal(outcome.models[0].id,'fixture');
      const pids=JSON.parse(readFileSync(pidsPath));
      const remaining=()=>readDiscoveryProcessTable().filter(row=>pids.includes(row.pid));
      if(mode==='escape') {
        assert(remaining().some(row=>row.pid===pids[1]),'escaped descendant must not be called absent');
        // Fixture owns its expiry; never signal its remembered numeric PID.
        await sleep(2300);
      }
      assert.deepEqual(remaining(),[],mode);
      assert(readDiscoveryProcessTable().some(row=>row.pid===sentinel.pid),'unrelated sentinel survives');
    }
  } finally { sentinel.kill();await sentinelExit;rmSync(dir,{recursive:true,force:true}); }
});

function transportFixture() {
  const guardian=new EventEmitter();Object.assign(guardian,{pid:42,connected:true,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const sent=[];const numeric=[];
  guardian.kill=(...args)=>numeric.push(args);
  guardian.send=(message,callback)=>{sent.push(message);callback?.();if(message.type==='cleanup')queueMicrotask(()=>guardian.emit('exit',null,'SIGKILL'));};
  guardian.disconnect=()=>{guardian.connected=false;guardian.emit('disconnect');};
  return {guardian,sent,numeric,proc:spawnDiscoveryProcess('fixture',[],{},()=>guardian)};
}
test('identity change cannot redirect private IPC; cleanup idempotent; no numeric signaling', async()=>{
 const f=transportFixture();f.proc.on('error',()=>{});f.guardian.emit('message',{type:'ready'});f.guardian.emit('message',{type:'root_spawn'});
 f.guardian.pid=999;const owner=ownDiscoveryProcess(f.proc);const first=owner.cleanup();assert.equal(owner.cleanup(),first);
 await assert.rejects(first,unknown);assert.deepEqual(f.numeric,[]);assert.equal(f.sent.at(-1).type,'cleanup');
});
test('lost anchor and reused same-second numeric identity cannot be reacquired',async()=>{
 for(const kind of ['disconnect','exit']) {
  const f=transportFixture();f.proc.on('error',()=>{});f.guardian.emit('message',{type:'ready'});
  if(kind==='disconnect')f.guardian.disconnect();
  f.guardian.emit('exit',0,null);f.guardian.pid=42;
  const count=f.sent.length;await assert.rejects(ownDiscoveryProcess(f.proc).cleanup(),e=>unknown(e)&&e.details.process_cleanup.reason==='guardian_control_lost');
  assert.equal(f.sent.length,count);assert.deepEqual(f.numeric,[]);
 }
});
test('unmanaged child/table cannot authorize any cleanup signal',async()=>{
 const proc=new EventEmitter();proc.pid=42;proc.kill=()=>assert.fail('numeric signal');
 await assert.rejects(ownDiscoveryProcess(proc,{readTable:()=>[{pid:42,generation:'same second'}]}).cleanup(),unknown);
});
test('provider spawn failure forwarded; no provider tree invented',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'p266-v4-spawn-'));const cmd=join(dir,'bad');writeFileSync(cmd,'#!/p266/missing-interpreter\n',{mode:0o755});
 try {await assert.rejects(discoverCodexProviderModels({command:cmd}),e=>e.code==='codex_app_server_error'&&e.details.process_cleanup.status==='not_spawned');}
 finally {rmSync(dir,{recursive:true,force:true});}
});
test('guardian exit before startup never launches provider and reports unknown authority',async()=>{
 const f=transportFixture();const errors=[];f.proc.on('error',e=>errors.push(e));
 f.guardian.emit('exit',1,null);await assert.rejects(ownDiscoveryProcess(f.proc).cleanup(),unknown);assert.deepEqual(f.sent,[]);
});

test('already-aborted signal is forwarded before provider start',async()=>{
 const controller=new AbortController();controller.abort();
 const f=transportFixture();const guardian=f.guardian;
 // Retire the first fixture without starting it.
 guardian.emit('exit',0,null);
 const proc=spawnDiscoveryProcess('must-not-launch',[],{signal:controller.signal},()=>guardian);
 const errors=[];proc.on('error',error=>errors.push(error));
 guardian.emit('message',{type:'ready'});
 await assert.rejects(ownDiscoveryProcess(proc).cleanup(),unknown);
 assert(errors.some(error=>error.code==='ABORT_ERR'));
 assert(!f.sent.some(message=>message.type==='start'&&message.command==='must-not-launch'));
 assert.deepEqual(f.numeric,[]);
});
test('lost control during shutdown is bounded and never falls back to a PID',async()=>{
 const f=transportFixture();f.proc.on('error',()=>{});
 f.guardian.send=()=>{throw new Error('closed IPC');};
 await assert.rejects(ownDiscoveryProcess(f.proc).cleanup(),error=>unknown(error)&&error.details.process_cleanup.reason==='guardian_shutdown_unconfirmed');
 assert.equal(f.guardian.connected,false);assert.deepEqual(f.numeric,[]);
 f.guardian.emit('exit',0,null);
});
test('guardian startup error is forwarded and cleanup stays unknown',async()=>{
 const f=transportFixture();const errors=[];f.proc.on('error',error=>errors.push(error));
 f.guardian.emit('error',new Error('fixture transport spawn failed'));f.guardian.emit('exit',1,null);
 await assert.rejects(ownDiscoveryProcess(f.proc).cleanup(),unknown);assert.equal(errors.length,1);assert.deepEqual(f.numeric,[]);
});

test('discovery outcome and cleanup evidence remain separate in response, status and one attempt record',async()=>{
 const {ProviderModelRefreshRunner}=await import('./provider-model-refresh-runner.mjs');
 const {writeProviderModelParams,loadProviderModelCatalogState}=await import('./provider-model-params.mjs');
 const configDir=mkdtempSync(join(tmpdir(),'p266-v5-refresh-'));
 const cleanupError=await ownDiscoveryProcess(new EventEmitter()).cleanup().catch(e=>e);
 const cleanup=cleanupError.details.process_cleanup;
 const discoveryError=new Error('fixture original discovery timeout');discoveryError.code='codex_discovery_timeout';discoveryError.details={process_cleanup:cleanup};
 let fail=false;const warnings=[];
 const runner=new ProviderModelRefreshRunner({configDir,readConfigFn:()=>({codex_command:'/fixture'}),isProviderCommandAvailableFn:()=>true,discoverCodexProviderModelsFn:async()=>{if(fail)throw discoveryError;return {models:[{id:'new-valid'}],process_cleanup:cleanup};},logger:{warn(line){warnings.push(line)}}});
 try {
  writeProviderModelParams({provider_models:{codex:{refreshed_at:'2020-01-01T00:00:00.000Z',models:[{id:'retained'}]}}},{configDir});
  const success=await runner.refreshProvider('codex',{source:'manual'});
  assert.equal(success.status,'refreshed');assert.equal(success.providers[0].status,'success');assert.equal(success.providers[0].process_cleanup.status,'unknown');
  const state=()=>loadProviderModelCatalogState('codex',{configDir});
  assert.equal(state().models[0].id,'new-valid');assert.equal(state().status.last_attempt_status,'success');assert.equal(state().status.using_previous_catalog,false);
  assert.equal(state().status.process_cleanup.status,'unknown');
  // P541: a successful refresh shows no reason; the cleanup diagnostic goes to the Host log only.
  assert.equal(state().status.last_attempt_reason,null);
  assert.ok(warnings.some(line=>/codex model discovery process cleanup unknown: owned descendant absence is not confirmed/.test(line)),warnings.join('\n'));
  assert.equal(runner.getProviderRefreshStatus('codex').process_cleanup.status,'unknown');
  const successTime=state().status.last_success_at;assert.notEqual(successTime,'2020-01-01T00:00:00.000Z');
  const logs=()=>readFileSync(join(configDir,'operation_logs/provider_model_refresh.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(logs().length,1);assert.equal(logs()[0].status,'success');assert.equal(logs()[0].process_cleanup.status,'unknown');
  fail=true;const failure=await runner.refreshProvider('codex',{source:'manual'});
  assert.equal(failure.providers[0].status,'error');assert.match(failure.providers[0].error,/fixture original discovery timeout/);
  assert.equal(state().models[0].id,'new-valid');assert.equal(state().status.last_attempt_status,'error');assert.equal(state().status.last_success_at,successTime);assert.equal(state().status.using_previous_catalog,true);
  assert.match(state().status.last_attempt_reason,/fixture original discovery timeout/);assert.doesNotMatch(state().status.last_attempt_reason,/Process cleanup|owned descendant/);
  assert.equal(logs().length,2);assert.equal(logs()[1].status,'error');assert.equal(logs()[1].process_cleanup.status,'unknown');
 }finally{runner.stop();rmSync(configDir,{recursive:true,force:true});}
});

test('unexpected cleanup failure remains a bounded diagnostic instead of replacing discovery',async()=>{
 const result=await collectDiscoveryCleanup({cleanup:async()=>{throw new Error('private implementation detail');}});
 assert.deepEqual(result,{status:'failed',proof_scope:'unknown',reason:'cleanup_diagnostic_unavailable',survivor_count:null});
});
