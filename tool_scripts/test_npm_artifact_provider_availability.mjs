// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProviderCommand } from '../host-service/provider-command-detection.mjs';
import { assertInstalledProviderAvailability } from './test_oysterun_npm_artifact.mjs';
const root=realpathSync(mkdtempSync(join(tmpdir(),'p262-provider-observer-')));
try {
  // No Host, account, provider, service or network calls. Actual canonical resolver
  // sees an isolated empty HOME/PATH. The original guest response is the regression.
  const expected=Object.fromEntries(['claude','codex'].map(id=>[id,resolveProviderCommand(id,{config:{},env:{HOME:root,PATH:root},homeDir:root,fallbackDirectories:[]}).status==='resolved']));
  assert.deepEqual(expected,{claude:false,codex:false});
  const body={providers:[{id:'claude',command_available:false},{id:'codex',command_available:false},{id:'xai',command_available:false}]};
  assert.deepEqual(assertInstalledProviderAvailability(body,expected),{...expected,xai:false});
  assert.throws(()=>assertInstalledProviderAvailability(body,{claude:true,codex:false}),/claude availability differs/);
  assert.throws(()=>assertInstalledProviderAvailability({providers:[{id:'claude',command_available:false},{id:'codex',command_available:true}]},expected),/codex availability differs/);
  assert.throws(()=>assertInstalledProviderAvailability({providers:[{id:'claude',command_available:false}]},expected),/codex availability differs/);
  assert.throws(()=>assertInstalledProviderAvailability({providers:[...body.providers,{id:'codex',command_available:false}]},expected),/codex availability differs/);
  assert.throws(()=>assertInstalledProviderAvailability({providers:[{id:'claude',command_available:'false'},{id:'codex',command_available:false}]},expected),/claude availability differs/);
  assert.throws(()=>assertInstalledProviderAvailability({},expected),/provider catalog/);
  // An executable absolute user command must still yield true; no provider runs.
  const available=Object.fromEntries(['claude','codex'].map(id=>[id,resolveProviderCommand(id,{config:{[id+'_command']:process.execPath},env:{HOME:root,PATH:root},homeDir:root,fallbackDirectories:[]}).status==='resolved']));
  assert.deepEqual(available,{claude:true,codex:true});
  assert.deepEqual(assertInstalledProviderAvailability({providers:[{id:'claude',command_available:true},{id:'codex',command_available:true}]},available),available);
  console.log(JSON.stringify({status:'PASS',cases:8,original_guest_false_false_regression:true,no_Host_Cloud_provider_service_account_operations:true,isolated_HOME:root}));
} finally {rmSync(root,{recursive:true,force:true});}
