// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProviderModelRefreshRunner} from './provider-model-refresh-runner.mjs';
import {readProviderModelParams,writeProviderModelParams} from './provider-model-params.mjs';

for (const provider of ['claude','codex']) for (const failure of [false,true]) for (const ownerFirst of [false,true]) {
  test(`${provider}: owned ${failure?'error':'success'} survives ${ownerFirst?'earlier':'later'} completion than overlapping batch`,async()=>{
    const configDir=mkdtempSync(join(tmpdir(),'p234-overlap-ownership-'));
    let releaseOwner,releaseOther;
    const ownerGate=new Promise(r=>releaseOwner=r),otherGate=new Promise(r=>releaseOther=r);
    let now=new Date(2026,9,4,8,59).getTime();const calls={claude:0,codex:0,xai:0,agy:0,opencode:0};
    const cleanup={status:'unknown',proof_scope:'anchored_process_group_only',reason:'detached_descendants_unprovable',guardian_reaped:true};
    const oldCleanup={status:'unknown',proof_scope:'anchored_process_group_only',reason:'previous-cleanup'};
    const originalError=new Error('original discovery failure');originalError.details={process_cleanup:cleanup,runner_available:true,claude_cli_available:true};
    const discover=id=>async()=>{
      calls[id]++;
      if(id===provider){await ownerGate;if(failure)throw originalError;}
      else if(id!=='xai'&&id!=='agy'&&id!=='opencode')await otherGate;
      return {models:[{id:id+'-new'}],runner_available:true,claude_cli_available:true,acp_config_discovery_supported:true,command_available:true,app_server_discovery_supported:true,process_cleanup:cleanup};
    };
    const runner=new ProviderModelRefreshRunner({configDir,nowFn:()=>now,
      readConfigFn:()=>({claude_command:'/bin/true',codex_command:'/bin/true',grok_command:'/bin/true',agy_command:'/bin/true',opencode_command:'/bin/true'}),isProviderCommandAvailableFn:()=>true,
      discoverClaudeAcpProviderModelsFn:discover('claude'),discoverCodexProviderModelsFn:discover('codex'),discoverGrokProviderModelsFn:discover('xai'),discoverAgyProviderModelsFn:discover('agy'),discoverOpencodeProviderModelsFn:discover('opencode'),
      setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),clearTimeoutFn(){},logger:{warn(){}}});
    const state=()=>readProviderModelParams({configDir}).params;
    try {
      writeProviderModelParams({provider_models:{[provider]:{models:[{id:'previous-valid'}],refreshed_at:'2026-10-01T00:00:00.000Z'}},provider_runtime:{[provider]:{runner_available:true,auth_compatibility_source:'existing-auth',process_cleanup:oldCleanup}}},{configDir});
      for(const id of ["claude","codex","xai","agy","opencode"]) if(!readProviderModelParams({configDir}).params.provider_models?.[id]?.models?.length)
        writeProviderModelParams({provider_models:{[id]:{models:[{id:"previous-valid"}]}}},{configDir});
      runner.start();const next=runner.nextRefreshAt;
      const manual=runner.refreshProvider(provider,{source:'manual'});
      now=Date.parse(next);const background=runner.timer.fn();
      // This skip exists at admission, even when the busy provider occurs after
      // another blocked provider in normal batch order. Preserve discovery metadata.
      const admitted=state().provider_runtime[provider];
      assert.equal(admitted.probe_status,'skipped');
      assert.equal(admitted.auth_compatibility_source,'existing-auth');
      assert.deepEqual(admitted.process_cleanup,oldCleanup);
      let owned;
      if(ownerFirst){releaseOwner();await manual;owned=state();releaseOther();await background;}
      else {releaseOther();await background;releaseOwner();await manual;owned=state();}
      const final=state();assert.deepEqual(final.provider_runtime[provider],owned.provider_runtime[provider]);
      assert.equal(final.provider_runtime[provider].probe_status,failure?'error':'success');
      assert.equal(final.provider_runtime[provider].last_attempt_source,'manual');
      assert.deepEqual(final.provider_runtime[provider].process_cleanup,cleanup);
      assert.equal(final.provider_runtime[provider].last_error,failure?'original discovery failure':null);
      assert.ok(final.provider_models[provider].models.some(m=>m.id===(failure?'previous-valid':provider+'-new')));
      if(provider==='claude')assert.equal(final.provider_runtime[provider].auth_compatibility_source,'claude_cli');
      const rows=readFileSync(join(configDir,'operation_logs/provider_model_refresh.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(rows.length,6);const skips=rows.filter(r=>r.provider===provider&&r.source==='background');
      assert.equal(skips.length,1);assert.equal(skips[0].reason,'refresh_already_running');assert.equal(skips[0].error,null);
      const ownedRows=rows.filter(r=>r.provider===provider&&r.source==='manual');assert.equal(ownedRows.length,1);assert.deepEqual(ownedRows[0].process_cleanup,cleanup);
      assert.deepEqual(calls,{claude:1,codex:1,xai:1,agy:1,opencode:1});assert.equal(runner.getStatus().refresh_running,false);
      assert.equal(runner.nextRefreshAt,new Date(2026,9,5,9).toISOString());
    } finally {releaseOwner();releaseOther();runner.stop();rmSync(configDir,{recursive:true,force:true});}
  });
}
