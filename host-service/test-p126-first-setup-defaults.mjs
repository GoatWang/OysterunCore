// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProviderModelRefreshRunner} from './provider-model-refresh-runner.mjs';
import {readProviderModelParams} from './provider-model-params.mjs';
import {initializeFirstSetupProviderModels} from './setup-provider-model-defaults.mjs';
import {getProvider} from './provider-registry.mjs';
const config={codex_command:'/task/codex'};
const models=[{id:'catalog-first',defaultReasoningEffort:'medium',isDefault:false},{id:'later-default',defaultReasoningEffort:'high',isDefault:true}];
const success=(provider,list=models)=>({providers:[{provider,status:'success',model_count:list.length}],params:{provider_models:{[provider]:{models:list}}}});
test('fresh and credential-only setup refresh then prefer the provider default over the first model',async()=>{
 const calls=[];const result=await initializeFirstSetupProviderModels({retainedConfig:{dashboard_password_hash:'synthetic'},config,refreshProvider:async p=>{calls.push(p);return success(p)}});
 assert.deepEqual(calls,['codex']);assert.equal(result.updates.session_defaults.codex.model,'later-default');assert.equal(result.updates.session_defaults.codex.reasoning_effort,'high');assert.equal(result.updates.session_defaults.default_provider,'codex');
});
test('all configured provider catalogs initialized in returned order with own effort',async()=>{
 const r=await initializeFirstSetupProviderModels({config:{claude_command:'/task/claude',...config,grok_command:'/task/grok'},refreshProvider:async p=>success(p,[{id:p+'-first',defaultReasoningEffort:p==='xai'?null:'high'}])});
 assert.equal(r.providers.length,3);for(const p of ['claude','codex','xai'])assert.equal(r.updates.session_defaults[p].model,p+'-first');assert.equal(r.updates.session_defaults.xai.reasoning_effort,null);
});
test('existing choices and established legacy registration never refresh or overwrite',async()=>{
 for(const retainedConfig of [{session_defaults:{codex:{model:'user-choice',reasoning_effort:'high'}}},{device_id:'established'},{host_id:'legacy-direct'},{registered_at:'2026-01-01'}]){
  const before=JSON.stringify(retainedConfig);const r=await initializeFirstSetupProviderModels({retainedConfig,config,refreshProvider:()=>{throw Error('must not refresh')}});assert.equal(r.status,'preserved');assert.equal(r.updates,null);assert.equal(JSON.stringify(retainedConfig),before);
 }
});
test('failed/skipped refresh cannot select stale retained catalog; retry remains fresh',async()=>{
 const raw={};for(const state of ['error','skipped'])await assert.rejects(initializeFirstSetupProviderModels({retainedConfig:raw,config,refreshProvider:async p=>({providers:[{provider:p,status:state,error:'synthetic discovery failure',model_count:0}],params:{provider_models:{codex:{models}}}})}),/no fallback model was selected/);
 assert.deepEqual(raw,{});const r=await initializeFirstSetupProviderModels({retainedConfig:raw,config,refreshProvider:async p=>success(p)});assert.equal(r.updates.session_defaults.codex.model,'later-default');
});
test('empty/invalid first catalog of a configured provider produces factual failure',async()=>{
 for(const list of [[],[{id:'',defaultReasoningEffort:'medium'}]])await assert.rejects(initializeFirstSetupProviderModels({config,refreshProvider:async p=>success(p,list)}),/no (fallback|valid first) model/);
});
// P455 (Owner 2026-11-08): provider installation is decoupled from Setup.
test('no provider: setup completes, writes no model and refreshes nothing',async()=>{
 const reports=[];const r=await initializeFirstSetupProviderModels({config:{},report:m=>reports.push(m),refreshProvider:()=>{throw Error('must not refresh')}});
 assert.deepEqual(r,{status:'skipped_no_provider',updates:null,providers:[]});
 assert.equal(reports.filter(m=>/no configured provider command/.test(m)).length,3);assert.match(reports.at(-1),/model initialisation skipped/);
});
test('provider installed after a no-provider setup: Host start builds the catalog and Session Setup uses its default',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'p455-provider-later-'));
 try {
  const skipped=await initializeFirstSetupProviderModels({config:{},configDir:dir});assert.equal(skipped.updates,null);
  const list=[{id:'gpt-first-fixture',reasoningEffortOptions:['medium'],defaultReasoningEffort:'medium',isDefault:false},{id:'gpt-later-fixture',reasoningEffortOptions:['high'],defaultReasoningEffort:'high',isDefault:true}];
  let installed=false;
  const runner=new ProviderModelRefreshRunner({configDir:dir,readConfigFn:()=>installed?config:{},backgroundRefreshEnabled:false,getConfiguredProviderCommandFn:()=>installed?'/task/codex':null,isProviderCommandAvailableFn:(_,id)=>installed&&id==='codex',discoverCodexProviderModelsFn:async()=>({command_available:true,models:list}),appendOperationLogFn:()=>{}});
  await runner.refreshEmptyCatalogs({source:'host_start'});
  assert.equal(readProviderModelParams({configDir:dir}).params.provider_models?.codex?.models?.length||0,0);
  installed=true;await runner.refreshEmptyCatalogs({source:'host_start'});
  assert.deepEqual(readProviderModelParams({configDir:dir}).params.provider_models.codex.models.map(m=>m.id),['gpt-first-fixture','gpt-later-fixture']);
  const provider=getProvider('codex',{config:{...config,session_defaults:{codex:{model:null,reasoning_effort:null}}},configDir:dir});
  assert.equal(provider.defaultModel,'gpt-later-fixture');assert.equal(provider.defaultReasoningEffort,'high');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('setup invokes initial discovery before readConfig materializes persisted defaults',()=>{
 const source=readFileSync(process.env.P126_BASELINE_ROOT ? join(process.env.P126_BASELINE_ROOT,'host-service/setup.mjs') : new URL('./setup.mjs',import.meta.url),'utf8');const body=source.slice(source.indexOf('  const preconfirmationConfig = '));
 assert.ok(body.indexOf('await initializeFirstSetupProviderModels(')>=0,'first-setup refreshed catalog initializer must be wired');
 assert.ok(body.indexOf('await initializeFirstSetupProviderModels(')<body.indexOf('config = config || readConfig()'));
 assert.match(body,/retainedConfig: \{ \.\.\.inputRaw, \.\.\.readCloudIdentity\(\) \}/);
 assert.ok(body.indexOf('config = writeConfig(initialProviderModels.updates)')<body.indexOf('await configureCloudMode('));
});

test('actual refresh runner writes a fresh private catalog consumed by initializer',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'p126-initial-catalog-'));
 try {
  const list=[{id:'gpt-first-fixture',reasoningEffortOptions:['medium','high'],defaultReasoningEffort:'medium',isDefault:false},{id:'gpt-later-fixture',reasoningEffortOptions:['high'],defaultReasoningEffort:'high',isDefault:true}];
  const runner=new ProviderModelRefreshRunner({configDir:dir,readConfigFn:()=>config,backgroundRefreshEnabled:false,getConfiguredProviderCommandFn:()=>'/task/codex',isProviderCommandAvailableFn:()=>true,discoverCodexProviderModelsFn:async()=>({command_available:true,models:list}),appendOperationLogFn:()=>{}});
  const r=await initializeFirstSetupProviderModels({config,configDir:dir,refreshProvider:id=>runner.refreshProvider(id,{source:'first_setup'})});
  const stored=readProviderModelParams({configDir:dir}).params.provider_models.codex.models;
  assert.equal(stored[0].id,'gpt-first-fixture');assert.equal(r.updates.session_defaults.codex.model,stored[1].id);assert.equal(r.updates.session_defaults.codex.reasoning_effort,'high');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
