// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeProviderModelParams, loadProviderModelCatalogState } from './provider-model-params.mjs';
import { resolveProviderModelCatalogSelection, requireProvider } from './provider-registry.mjs';
import { ProviderModelRefreshRunner } from './provider-model-refresh-runner.mjs';
import { initializeFirstSetupProviderModels } from './setup-provider-model-defaults.mjs';
import { buildInitialSharedAgentConfig, normalizeSessionDefaults } from './config.mjs';
const models = [{id:'first', reasoningEffortOptions:['low','high'],defaultReasoningEffort:'low'},
  {id:'preferred',isDefault:true,reasoningEffortOptions:['low','high'],defaultReasoningEffort:'high'}];
for (const provider of ['claude','codex','xai']) {
  test(`${provider}: never fetched, failed, removed, and valid saved selections`, () => {
    const configDir=mkdtempSync(join(tmpdir(),'p370-'));
    try {
      const options={configDir,config:{session_defaults:{[provider]:{model:'removed',reasoning_effort:'low'}}}};
      assert.deepEqual(loadProviderModelCatalogState(provider,{configDir}).models,[]);
      assert.throws(()=>resolveProviderModelCatalogSelection(provider,{},options),/No available models/);
      writeProviderModelParams({provider_runtime:{[provider]:{probe_status:'error',last_error:'provider offline'}}},{configDir});
      assert.equal(loadProviderModelCatalogState(provider,{configDir}).status.error,'provider offline');
      assert.deepEqual(requireProvider(provider,options).models,[]);
      writeProviderModelParams({provider_models:{[provider]:{models}}},{configDir});
      const displayName = {claude:'Claude',codex:'Codex',xai:'Grok'}[provider];
      assert.throws(() => resolveProviderModelCatalogSelection(provider,{model:'not-in-catalog'},options),
        {message: 'Model "not-in-catalog" is not in the current ' + displayName + ' provider catalog'});
      let selected=resolveProviderModelCatalogSelection(provider,{},options);
      assert.equal(selected.model,'preferred');assert.equal(selected.reasoningEffort,'high');
      options.config.session_defaults[provider].model='first';
      selected=resolveProviderModelCatalogSelection(provider,{},options);
      assert.equal(selected.model,'first');assert.equal(selected.reasoningEffort,'low');
      options.config.session_defaults[provider].model_selection_source='provider_default';
      assert.equal(resolveProviderModelCatalogSelection(provider,{},options).model,'preferred');
      delete options.config.session_defaults[provider].model_selection_source;
      writeProviderModelParams({provider_models:{[provider]:{models:models.map(m=>({...m,isDefault:false}))}}},{configDir});
      options.config.session_defaults[provider].model='removed';
      assert.equal(resolveProviderModelCatalogSelection(provider,{},options).model,'first');
      writeProviderModelParams({provider_models:{[provider]:{models:[{id:'no-effort',reasoningEffortOptions:[]}]}}},{configDir});
      assert.equal(resolveProviderModelCatalogSelection(provider,{},options).reasoningEffort,null);
    } finally {rmSync(configDir,{recursive:true,force:true});}
  });
}
test('startup fetches missing lists once; concurrent Setup joins; populated lists do not refresh',async()=>{
  const configDir=mkdtempSync(join(tmpdir(),'p370-refresh-'));let calls=0;let release;
  const pending=new Promise(resolve=>release=resolve);
  const discover=async()=>{calls++;await pending;return {models};};
  const runner=new ProviderModelRefreshRunner({configDir,
    // Commands resolved from PATH also qualify when no command preference was saved.
    readConfigFn:()=>({}),
    isProviderCommandAvailableFn:()=>true,discoverClaudeAcpProviderModelsFn:discover,
    discoverCodexProviderModelsFn:discover,discoverGrokProviderModelsFn:discover,
    setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),clearTimeoutFn(){},logger:{warn(){}}});
  try {
    runner.start();assert.equal(calls,3);
    const setup=runner.refreshEmptyCatalogs({source:'session_setup'});assert.equal(calls,3);
    release();await runner.startupRefresh;await setup;
    await runner.refreshEmptyCatalogs({source:'session_setup'});assert.equal(calls,3);
    assert.ok(runner.nextRefreshAt);
  }finally{runner.stop();rmSync(configDir,{recursive:true,force:true});}
});
test('hung discovery has a bounded caller wait, remains owned, and can finish afterwards',async()=>{
  const configDir=mkdtempSync(join(tmpdir(),'p370-bound-'));let release;let calls=0;
  const runner=new ProviderModelRefreshRunner({configDir,requestTimeoutMs:20,
    readConfigFn:()=>({codex_command:'/bin/true'}),isProviderCommandAvailableFn:()=>true,
    discoverCodexProviderModelsFn:()=>{calls++;return new Promise(resolve=>release=resolve);},logger:{warn(){}}});
  try{
    await assert.rejects(runner.refreshProvider('codex'),/timed out/);
    assert.equal(calls,1);const retry=runner.refreshProvider('codex',{join:true});release({models});await retry;
    assert.equal(calls,1);assert.equal(loadProviderModelCatalogState('codex',{configDir}).models.length,2);
  }finally{rmSync(configDir,{recursive:true,force:true});}
});
test('first Setup uses provider default among P297 proven aliases',async()=>{
  const result=await initializeFirstSetupProviderModels({config:{claude_command:'/bin/true'},refreshProvider:async()=>({providers:[{provider:'claude',status:'success',model_count:2}],params:{provider_models:{claude:{models,proven_model_ids:['first','preferred']}}}})});
  assert.equal(result.updates.session_defaults.claude.model,'preferred');
  for(const provider of ['xai','debug-fixture']){
    const config=buildInitialSharedAgentConfig(undefined,provider);
    assert.equal(config.interface.provider,provider);assert.equal(config.interface.reasoning_effort,null);
    assert.equal(config.interface.permission_mode,undefined);assert.equal(config.interface.search_enabled,undefined);
  }
});

test('provider identifiers and structured Codex effort entries survive normalization',()=>{
  assert.equal(normalizeSessionDefaults({claude:{model:'default'}}).claude.model,'default');
  const configDir=mkdtempSync(join(tmpdir(),'p370-efforts-'));
  try{
    writeProviderModelParams({provider_models:{codex:{models:[{id:'live',reasoningEffortOptions:[{reasoningEffort:'low'},{reasoningEffort:'xhigh'}],defaultReasoningEffort:'xhigh'}]}}},{configDir});
    const m=loadProviderModelCatalogState('codex',{configDir}).models[0];
    assert.deepEqual(m.reasoningEffortOptions,['low','max']);assert.equal(m.defaultReasoningEffort,'max');
  }finally{rmSync(configDir,{recursive:true,force:true});}
});

test('Claude aliases and context variants require a provider-proven canonical model',()=>{
 const configDir=mkdtempSync(join(tmpdir(),'p370-alias-'));
 try{
  writeProviderModelParams({provider_models:{claude:{models:[{id:'opus'},{id:'sonnet'},{id:'haiku',isDefault:true}],excluded_models:[]}}},{configDir});
  const options={configDir,config:{session_defaults:{claude:{model:'default'}}}};
  assert.equal(resolveProviderModelCatalogSelection('claude',{},options).model,'opus');
  assert.equal(resolveProviderModelCatalogSelection('claude',{model:'sonnet[1m]'},options).model,'sonnet');
  writeProviderModelParams({provider_models:{claude:{models:[{id:'default',isDefault:true},{id:'haiku'}],excluded_models:[{id:'sonnet'}]}}},{configDir});
  assert.equal(resolveProviderModelCatalogSelection('claude',{model:'default'},options).model,'default');
  assert.throws(()=>resolveProviderModelCatalogSelection('claude',{model:'sonnet[1m]'},options),/not in the current/);
 }finally{rmSync(configDir,{recursive:true,force:true});}
});
