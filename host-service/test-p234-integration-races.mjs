// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnDiscoveryProcess, ownDiscoveryProcess } from './model-discovery-process.mjs';
function fixture(options={}) {
 const guardian=new EventEmitter();Object.assign(guardian,{pid:42,connected:true,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
 const sent=[];guardian.send=(message,callback)=>{sent.push(message);callback?.();};
 guardian.disconnect=()=>{guardian.connected=false;guardian.emit('disconnect');};
 guardian.kill=()=>assert.fail('must never signal remembered PID');
 const proc=spawnDiscoveryProcess('fixture',[],options,()=>guardian);const errors=[],exits=[];
 proc.on('error',e=>errors.push(e));proc.on('exit',(...args)=>exits.push(args));
 return {guardian,proc,sent,errors,exits,finish(){guardian.emit('exit',0,null);}};
}
test('root exit and guardian exit forward one terminal root event',()=>{
 const f=fixture();try {
  f.guardian.emit('message',{type:'ready'});f.guardian.emit('message',{type:'root_spawn'});
  f.guardian.emit('message',{type:'root_exit',code:7,signal:null});f.finish();
  assert.deepEqual(f.exits,[[7,null]]);
 }finally{f.finish();}
});
test('IPC loss immediately fails pending discovery without numeric fallback',()=>{
 const f=fixture();try {
  f.guardian.emit('message',{type:'ready'});f.guardian.disconnect();
  assert.equal(f.errors.length,1);assert.equal(f.errors[0].code,'model_discovery_guardian_control_lost');
  f.finish();assert.equal(f.exits.length,0,'control error remains original terminal outcome');
 }finally{f.finish();}
});
test('pipe errors are forwarded once instead of uncaught Host errors',()=>{
 const f=fixture();try {
  const e=Object.assign(new Error('fixture broken pipe'),{code:'EPIPE'});
  assert.doesNotThrow(()=>f.guardian.stdin.emit('error',e));
  f.guardian.stdout.emit('error',e);f.finish();assert.deepEqual(f.errors,[e]);assert.deepEqual(f.exits,[]);
 }finally{f.finish();}
});
test('cleanup before readiness never sends a later start',async()=>{
 const f=fixture();const promise=ownDiscoveryProcess(f.proc).cleanup().catch(e=>e);
 try {
  f.guardian.emit('message',{type:'ready'});f.finish();await promise;
  assert(!f.sent.some(m=>m.type==='start'));
 }finally{f.finish();}
});
test('failed start IPC send forwards error rather than waiting for RPC timeout',()=>{
 const f=fixture();try {
  f.guardian.send=(_message,callback)=>callback(new Error('fixture send failed'));
  f.guardian.emit('message',{type:'ready'});assert.equal(f.errors.length,1);
  assert.equal(f.errors[0].code,'model_discovery_guardian_control_lost');
 }finally{f.finish();}
});
test('startup timeout prevents late-ready launch',context=>{
 context.mock.timers.enable({apis:['setTimeout']});const f=fixture();
 try {
  context.mock.timers.tick(5000);f.guardian.emit('message',{type:'ready'});
  assert(!f.sent.some(m=>m.type==='start'));assert.equal(f.errors.length,1);
  assert.equal(f.errors[0].code,'model_discovery_guardian_startup_timeout');
 }finally{f.finish();context.mock.timers.reset();}
});
test('abort then late readiness produces one error and no start',()=>{
 const controller=new AbortController();const f=fixture({signal:controller.signal});
 try {
  controller.abort();f.guardian.emit('message',{type:'ready'});f.finish();
  assert.equal(f.errors.length,1);assert.equal(f.errors[0].code,'ABORT_ERR');assert.deepEqual(f.exits,[]);
  assert(!f.sent.some(m=>m.type==='start'));
 }finally{f.finish();}
});

import { discoverCodexProviderModels } from './codex-model-discovery.mjs';
import { discoverClaudeAcpProviderModels } from './claude-acp-model-discovery.mjs';
import { discoverGrokProviderModels } from './grok-acp-model-discovery.mjs';
function protocolFixture() {
 const proc=new EventEmitter();proc.stdout=new PassThrough();proc.stderr=new PassThrough();
 proc.stdin={writable:true,write(){proc.emit('error',new Error('original fixture transport error'));},end(){}};
 return proc;
}
test('synchronous transport error during first RPC preserves original Codex/Claude errors',async()=>{
 const keepAlive=setTimeout(()=>{},1000);
 try {
  for(const [provider,discover,options,code] of [
   ['codex',discoverCodexProviderModels,{command:process.execPath},'codex_app_server_error'],
   ['claude',discoverClaudeAcpProviderModels,{config:{},runnerResolution:{runner_path:'fixture'},claudeCliResolution:{resolved_command:'fixture'}},'claude_acp_runner_error'],
  ]) {
   const proc=protocolFixture();const error=await discover({...options,timeoutMs:50,spawnFn:()=>proc}).catch(e=>e);
   assert.equal(error.code,code,provider);assert.match(error.message,/original fixture transport error/);assert.equal(error.details.process_cleanup.status,'unknown');
  }
 }finally{clearTimeout(keepAlive);}
});
test('Grok discovery consumes asynchronous process errors instead of crashing Host',async()=>{
 const proc=protocolFixture();proc.stdin.write=()=>{};
 const promise=discoverGrokProviderModels({command:process.execPath,config:{provider_command_intent:{xai:'manual'}},versionProbe:()=>({supported:true,version:'1.0.25',minimum_version:'1.0.25'}),spawnFn:()=>proc,timeoutMs:50}).catch(e=>e);
 try {
  assert(proc.listenerCount('error')>0);
  proc.emit('error',new Error('original Grok transport error'));
  const error=await promise;assert.equal(error.code,'grok_acp_discovery_error');assert.match(error.message,/original Grok transport error/);assert.equal(error.details.process_cleanup.status,'unknown');
 }finally{proc.emit('exit',1,null);await promise;}
});

test('asynchronous cleanup send failure remains control loss, not a confirmed group request',async()=>{
 const f=fixture();let callback;
 f.guardian.emit('message',{type:'ready'});f.guardian.send=(_message,cb)=>{callback=cb;};
 const result=ownDiscoveryProcess(f.proc).cleanup().catch(e=>e);
 callback(new Error('fixture queued cleanup delivery failed'));f.guardian.emit('exit',null,'SIGKILL');
 const error=await result;assert.equal(error.details.process_cleanup.reason,'guardian_control_lost');
 assert.equal(error.details.process_cleanup.group_shutdown_requested,false);
});
test('transport error between successful initialization and next RPC is preserved',async()=>{
 const proc=protocolFixture();proc.stdin.write=line=>{
  const m=JSON.parse(line);proc.stdout.emit('data',JSON.stringify({id:m.id,result:{}})+'\n');
  proc.emit('error',new Error('original error between RPCs'));
 };
 const keepAlive=setTimeout(()=>{},1000);
 try {
  const error=await discoverCodexProviderModels({command:process.execPath,spawnFn:()=>proc,timeoutMs:50}).catch(e=>e);
  assert.equal(error.code,'codex_app_server_error');assert.match(error.message,/original error between RPCs/);assert.equal(error.details.process_cleanup.status,'unknown');
 }finally{clearTimeout(keepAlive);}
});
