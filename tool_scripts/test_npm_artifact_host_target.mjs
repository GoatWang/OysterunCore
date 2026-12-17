// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, realpathSync, renameSync, unlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { loadArtifactHostTarget, preflightArtifactHostTarget } from './npm_artifact_host_target.mjs';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'p262-host-gate-')));
try {
  const testRoot = join(root, 'artifact'), pkg = join(testRoot, 'prefix/lib/node_modules/oysterun'), config = join(root, 'config'), Agent = join(root, 'Agent'), home = join(root, 'home');
  for (const p of [join(pkg,'host-service'),config,Agent,home]) mkdirSync(p,{recursive:true});
  // Only official/read/service boundaries are synthetic. No Host/Cloud/provider operations.
  writeFileSync(join(pkg,'package.json'),'{}');
  writeFileSync(join(pkg,'host-service/config.mjs'), 'export const buildCloudApiUrl=(base,path)=>base+path; export const resolveCloudBackendUrl=()=>"https://fixture.invalid"; export const resolveCloudBackendStage=()=>"fixture";');
  writeFileSync(join(pkg,'host-service/dashboard-password.mjs'), 'export const verifyDashboardPassword=(value,hash)=>value==="fixture-only-credential"&&hash==="fixture-hash";');
  const c={port:49124,managed_endpoint:'https://h-fixture.tunnel.oysterun.com',default_browse_path:Agent,dashboard_user:'fixture',dashboard_password_hash:'fixture-hash'};
  const identity={device_id:'fixture-issued-id',host_credential:'fixture-issued-credential'};
  const writeConfig=()=>writeFileSync(join(config,'config.json'),JSON.stringify(c));writeConfig();
  writeFileSync(join(config,'cloud_identity.json'),JSON.stringify(identity),{mode:0o600});
  writeFileSync(join(config,'config.dev.json'),JSON.stringify({dashboard_user:'fixture',dashboard_password:'fixture-only-credential'}),{mode:0o600});
  const artifact={schema:'oysterun.test_host_artifact.v1',task_ref:'P262-OFFLINE-FIXTURE',host_kind:'disposable_local',stack:'p262-offline-fixture',port:c.port,task_root:root,protected_roots:['/protected-production'],root_dir:pkg,host_dir:pkg,config_dir:config,host_folder:pkg,matrix_db:join(config,'matrix.db'),transcript_db:join(config,'transcript.db'),runtime_dir:join(config,'run'),log_dir:join(config,'logs'),cloud_identity:join(config,'cloud_identity.json'),browser_root:Agent,start_folder:Agent,provider_cwd:Agent,agent_folders:[Agent],saved_references:[],executable:process.execPath,wrappers:[join(root,'wrapper')],process_launch_settings:{OYSTERUN_STACK:'p262-offline-fixture',OYSTERUN_PORT:String(c.port),OYSTERUN_CONFIG_DIR:config,OYSTERUN_REPO_ROOT:pkg},home_dir:home,service_label:'p262-offline-raw-process',cleanup_ref:'exact-task-receipt',registered_device_sha256:createHash('sha256').update(identity.device_id).digest('hex'),test_root:testRoot};
  const targetFile=join(root,'target.json');writeFileSync(targetFile,JSON.stringify(artifact));
  assert.throws(()=>loadArtifactHostTarget({}),/requires OYSTERUN_NPM_ARTIFACT_TARGET_FILE/);
  const target=loadArtifactHostTarget({OYSTERUN_NPM_ARTIFACT_TARGET_FILE:targetFile});
  const before=['config.json','cloud_identity.json','config.dev.json'].map(p=>readFileSync(join(config,p)));
  let routeReads=0,ports=0;
  const boundaries={fetchImpl:async(url,options)=>{routeReads++;assert.equal(url,'https://fixture.invalid/api/connectivity/host/route');assert.equal(options.headers.Authorization,'Bearer fixture-issued-credential');return{ok:true,json:async()=>({host_id:identity.device_id})}},portCheck:async port=>{ports++;assert.equal(port,c.port)}};
  const proof=await preflightArtifactHostTarget(target,pkg,boundaries);assert.equal(proof.device,identity.device_id);assert.equal(routeReads,1);assert.equal(ports,1);
  await assert.rejects(preflightArtifactHostTarget({...target,registered_device_sha256:'wrong'},pkg,boundaries),/identity binding differs/);assert.equal(routeReads,1);
  await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,fetchImpl:async()=>({ok:false})}),/route read refused/);
  await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,fetchImpl:async()=>({ok:true,json:async()=>({host_id:'foreign'})})}),/route identity differs/);
  await assert.rejects(preflightArtifactHostTarget({...target,port:8802},pkg,boundaries),/reserved/);
  await assert.rejects(preflightArtifactHostTarget({...target,protected_roots:[Agent]},pkg,boundaries),/protected root/);
  await assert.rejects(preflightArtifactHostTarget({...target,host_dir:root},pkg,boundaries),/differs/);
  await assert.rejects(preflightArtifactHostTarget(target,pkg,{...boundaries,portCheck:async()=>{throw new Error('occupied holder')}}),/occupied holder/);
  const alias=join(root,'Agent-alias');symlinkSync(Agent,alias);await assert.rejects(preflightArtifactHostTarget({...target,browser_root:alias},pkg,boundaries),/canonical paths/);
  const idPath=join(config,'cloud_identity.json'), idSaved=join(config,'identity-saved.json');renameSync(idPath,idSaved);symlinkSync(idSaved,idPath);await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/protected source|unsupported type/);unlinkSync(idPath);renameSync(idSaved,idPath);
  chmodSync(join(config,'config.dev.json'),0o644);await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/regular0600/);chmodSync(join(config,'config.dev.json'),0o600);
  writeFileSync(join(config,'config.json'),JSON.stringify({...c,managed_endpoint:undefined,connection_mode:'direct'}));await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/mode\/port\/Agent differs/);writeConfig();
  c.dashboard_password_hash='drift';writeConfig();await assert.rejects(preflightArtifactHostTarget(target,pkg,boundaries),/source drift/);c.dashboard_password_hash='fixture-hash';writeConfig();
  for(const [i,p]of ['config.json','cloud_identity.json','config.dev.json'].entries())assert.deepEqual(readFileSync(join(config,p)),before[i]);
  const env={HOME:home,PATH:'/usr/bin:/bin',TMPDIR:root};
  let fail;try{execFileSync(process.execPath,['tool_scripts/test_oysterun_npm_artifact.mjs'],{env,encoding:'utf8',stdio:'pipe'})}catch(e){fail=e}
  assert.equal(fail.status,1);assert.match(fail.stderr,/requires OYSTERUN_NPM_ARTIFACT_TARGET_FILE/);
  console.log(JSON.stringify({status:'passed',cases:14,official_service_boundaries:'stubbed',no_Host_Cloud_account_provider_operations:true,canonical_default_command_refuses_before_build_or_start:true,protected_files_unchanged:true}));
}finally{rmSync(root,{recursive:true,force:true})}
