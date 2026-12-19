// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { hostStoragePath, resolveHostStorage } from "./storage-layout.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readSetupInputFile, applySetupInput} from './setup-input-file.mjs';
import {verifyDashboardPassword} from './dashboard-password.mjs';
import {DROP_NODE_FOLDER_FROM_PATH} from './test-fixtures/fake-codex-provider.mjs';
const repo=fileURLToPath(new URL('..',import.meta.url));
const configPath=f=>hostStoragePath(f.cfg,'config.json');
const identityPath=f=>hostStoragePath(f.cfg,'cloud_identity.json');
const grantPath=f=>resolveHostStorage(f.cfg).version===2?path.join(f.cfg,'credentials/dashboard.json'):configPath(f);
const runtimeConfig=f=>({...JSON.parse(fs.readFileSync(configPath(f))),...JSON.parse(fs.readFileSync(grantPath(f)))});
const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('OYSTERUN_')&&!k.startsWith('P262_')&&!k.startsWith('MATRIX_')&&!k.startsWith('SYNAPSE_')&&!['NODE_OPTIONS','NODE_ENV'].includes(k)));
function fixture(t) {
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-secure-file-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const home=path.join(root,'home'),cfg=path.join(root,'config'),agent=path.join(root,'agent'),file=path.join(root,'input'),calls=path.join(root,'calls'),service=path.join(root,'service.sh'),preload=path.join(root,'boundaries.mjs');fs.mkdirSync(home);fs.mkdirSync(agent);
 const password=randomBytes(24).toString('hex');
 const content=`display_name=secure fixture\ndefault_browse_root=${agent}\ndashboard_password=${password}\ndaily_telemetry_enabled=false\n`;
 fs.writeFileSync(file,content,{mode:0o600});
 fs.writeFileSync(service,`#!/bin/sh\nprintf 'service:%s\\n' "$*" >> "$P262_CALLS"\nprintf 'service-input-fd:%s next:%s\\n' "\${OYSTERUN_SETUP_INPUT_FD+present}" "\${OYSTERUN_SETUP_INPUT_NEXT_FD+present}" >> "$P262_CALLS"\ncase "$1" in\nstatus) if test -f "$P262_STARTED"; then printf '%s\\n' 'loaded=yes' 'pid=262' 'health=yes' 'url=http://localhost:8802';else printf '%s\\n' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:8802';fi;;\nrestart) touch "$P262_RESTARTED"; printf '%s\\n' '{"status":"restart_scheduled","operation_id":"fixture-restart"}';;\ninstall|start) touch "$P262_STARTED";;\nlifecycle-status) if test -f "$P262_RESTARTED";then printf '%s\\n' '{"status":"restart_complete","operation_id":"fixture-restart","blocking":false,"running":false}';else printf 'null\\n';fi;;\n*) exit 92;;\nesac\n`,{mode:0o700});
 fs.writeFileSync(preload,`import fs from 'node:fs';import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';${DROP_NODE_FOLDER_FROM_PATH}const secret=fs.readFileSync(${JSON.stringify(file)},'utf8').split('\\n').find(x=>x.startsWith('dashboard_password='))?.slice(19);fs.appendFileSync(process.env.P262_CALLS,JSON.stringify({boundary:'process',secret_in_argv:!!secret&&process.argv.some(x=>x.includes(secret)),secret_in_env:!!secret&&Object.values(process.env).some(x=>x.includes(secret)),argv:process.argv})+'\\n');net.createServer=()=>{const x=new EventEmitter();x.listen=()=>queueMicrotask(()=>x.emit('listening'));x.close=cb=>cb();return x;};syncBuiltinESMExports();global.fetch=async(url,opt={})=>{const u=new URL(url);fs.appendFileSync(process.env.P262_CALLS,JSON.stringify({boundary:'fetch',path:u.pathname,method:opt.method||'GET'})+'\\n');if(u.pathname==='/api/device/register')return new Response(JSON.stringify({device_id:'secure-file-fixture',device_token:'synthetic-fixture-token'}));if(u.pathname==='/api/connectivity/host/route')return new Response(JSON.stringify({host_id:'secure-file-fixture',route_id:'fixture-route',route_token:'synthetic-route-token',managed_endpoint:'https://h-securefixture.tunnel.invalid',healthy:true,status:'healthy'}));if(u.pathname==='/health')return new Response(JSON.stringify({device_id:'secure-file-fixture',matrix_storage:{status:'ok'}}));throw Error('unexpected external route');};`);
 const providerBin=path.join(root,'provider-bin');fs.mkdirSync(providerBin);fs.writeFileSync(path.join(providerBin,'codex'),`#!${process.execPath}
import readline from 'node:readline';
if(process.argv.includes('--version')){console.log('codex-cli synthetic');process.exit(0);}
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;const result=m.method==='model/list'?{data:[{id:'synthetic-model',label:'Synthetic',reasoningEffortOptions:['medium'],defaultReasoningEffort:'medium',isDefault:true}],nextCursor:null}:{};console.log(JSON.stringify({id:m.id,result}));});
`,{mode:0o700});
 const env={...clean,HOME:home,PATH:providerBin+':/usr/bin:/bin:/usr/sbin:/sbin',NODE_ENV:'test',NODE_OPTIONS:`--import=${preload}`,OYSTERUN_CONFIG_DIR:cfg,OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH:path.join(cfg,'matrix/homeserver.db'),OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS:'',OYSTERUN_ONBOARD_RELEASE_SERVICE_SCRIPT:service,OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT:service,P262_CALLS:calls,P262_STARTED:path.join(root,'started'),P262_RESTARTED:path.join(root,'restarted')};
 return {root,home,cfg,agent,file,calls,password,content,env,run(args=[]){return spawnSync(process.execPath,[path.join(repo,'bin/oysterun.mjs'),'onboard',...args],{env,detached:true,encoding:'utf8'});}};
}
test('actual unattended onboard → setup file completion, repeat and protected source precedence',t=>{
 const f=fixture(t);const r=f.run(['--setup-input-file',f.file]);assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/Oysterun is ready/);assert.equal((r.stdout+r.stderr).includes(f.password),false);
 assert.equal(resolveHostStorage(f.cfg).version,2,'fresh setup must select v2 before model refresh writes');for(const legacy of ['config.json','params.json','cloud_identity.json','operation_logs'])assert.equal(fs.existsSync(path.join(f.cfg,legacy)),false,'fresh setup must not create legacy '+legacy);
 const cfg=runtimeConfig(f);assert.equal(fs.existsSync(identityPath(f)),false,'P848 unattended local-first setup must not register Cloud identity');assert.equal(cfg.managed_tunnel_enabled,false);assert.equal(cfg.display_name,'secure fixture');assert.equal(cfg.default_browse_path,f.agent);assert.equal(cfg.daily_telemetry_enabled,false);assert.ok(cfg.daily_telemetry_consent_recorded_at);assert.ok(cfg.local_host_id);assert.equal(verifyDashboardPassword(f.password,cfg.dashboard_password_hash),true);assert.equal(JSON.stringify(cfg).includes(f.password),false);
 const configBytes=fs.readFileSync(configPath(f));const repeated=f.run();assert.equal(repeated.status,0,repeated.stdout+repeated.stderr);assert.deepEqual(fs.readFileSync(configPath(f)),configBytes);
 // Repair one ordinary field with a different incoming credential/consent; retained values win.
 // P296: dashboard_user is an internal account name and no longer gates readiness; repair a readiness field instead.
 const partial=JSON.parse(fs.readFileSync(configPath(f)));delete partial.default_browse_path;fs.writeFileSync(configPath(f),JSON.stringify(partial));const alternate=randomBytes(24).toString('hex');fs.writeFileSync(f.file,f.content.replace(f.password,alternate).replace('enabled=false','enabled=true'));
 const repair=f.run(['--setup-input-file',f.file]);assert.equal(repair.status,0,repair.stdout+repair.stderr);const after=runtimeConfig(f);assert.equal(after.default_browse_path,f.agent);assert.equal(after.dashboard_password_hash,cfg.dashboard_password_hash);assert.equal(after.daily_telemetry_enabled,false);assert.equal(after.daily_telemetry_consent_recorded_at,cfg.daily_telemetry_consent_recorded_at);assert.equal(after.local_host_id,cfg.local_host_id);assert.equal(fs.existsSync(identityPath(f)),false);
 const calls=fs.readFileSync(f.calls,'utf8');assert.equal(calls.includes(f.password)||calls.includes(alternate),false);assert.doesNotMatch(calls,/"secret_in_(?:argv|env)":true/);assert.equal((calls.match(/"path":"\/api\/device\/register"/g)||[]).length,0,'P848 unattended local-first setup must make zero Cloud registration calls');
 if(process.env.P262_RECEIPT_DIR)fs.writeFileSync(path.join(process.env.P262_RECEIPT_DIR,'secure-completion.json'),JSON.stringify({first_exit:r.status,repeat_exit:repeated.status,repair_exit:repair.status,protected_fields:true,secret_output_argv_env_absent:true,registration_calls:0,local_first:true,scope:'actual canonical onboard/setup; all fetch/net/service boundaries stubbed',output:r.stdout}));
});
test('actual absent/incomplete input gives one consolidated list before config or service effects',t=>{
 const f=fixture(t);for(const args of [[],['--setup-input-file',f.file]]) {
 if(args.length)fs.writeFileSync(f.file,'display_name=only name\n');
 const r=f.run(args);assert.equal(r.status,1);assert.equal((r.stderr.match(/Missing onboarding inputs:/g)||[]).length,1);for(const key of ['default_browse_root','dashboard_password','daily_telemetry_enabled'])assert.ok(r.stderr.includes(key));assert.equal(fs.existsSync(f.cfg),false);assert.doesNotMatch(fs.readFileSync(f.calls,'utf8'),/fetch|service:/);
 }
});
test('unsafe mode, symlink, foreign uid and malformed source refuse without echoing secrets',t=>{
 const f=fixture(t);for(const mode of [0o644,0o640]){fs.chmodSync(f.file,mode);assert.throws(()=>readSetupInputFile({file:f.file,configDir:f.cfg}),/private permissions/);}fs.chmodSync(f.file,0o600);
 assert.throws(()=>readSetupInputFile({file:f.file,configDir:f.cfg,uid:process.getuid()+1}),/target user/);const alias=path.join(f.root,'alias');fs.symlinkSync(f.file,alias);assert.throws(()=>readSetupInputFile({file:alias,configDir:f.cfg}),/symlink/);
 for(const text of [f.content+'dashboard_password=duplicate\n',`${f.password}=unknown\n`,f.content.replace('enabled=false','enabled=maybe')]){fs.writeFileSync(f.file,text);try{readSetupInputFile({file:f.file,configDir:f.cfg});assert.fail('must refuse');}catch(e){assert.equal(e.message.includes(f.password),false);}}
});

test('secure source permits 0400, refuses symlink parent, and never exposes parsed values through Bash xtrace',t=>{
 const f=fixture(t);fs.chmodSync(f.file,0o400);assert.equal(readSetupInputFile({file:f.file,configDir:f.cfg}).dashboard_password,f.password);
 const alias=path.join(f.root,'parent-alias');fs.symlinkSync(f.root,alias);assert.throws(()=>readSetupInputFile({file:path.join(alias,'input'),configDir:f.cfg}),/symlinks/);
 const script=path.join(repo,'tool_scripts/oysterun_setup_input.sh');const traced=spawnSync('/bin/bash',['-x','-c','source "$1"; setup_input_validate "$2" "$3" "$4"','probe',script,f.file,String(process.getuid()),f.cfg],{env:clean,encoding:'utf8'});assert.equal(traced.status,0,traced.stderr);assert.equal((traced.stdout+traced.stderr).includes(f.password),false);
});
test('unattended direct setup misuse and corrupt existing config refuse before external effects',t=>{
 const f=fixture(t);const r=spawnSync(process.execPath,[path.join(repo,'host-service/setup.mjs'),'--setup-input-file',f.file],{env:f.env,encoding:'utf8'});assert.equal(r.status,1);assert.match(r.stderr,/for release onboarding/);assert.equal(fs.existsSync(f.cfg),false);
 fs.mkdirSync(f.cfg);fs.writeFileSync(path.join(f.cfg,'config.json'),'not JSON');assert.throws(()=>readSetupInputFile({file:f.file,configDir:f.cfg}),/invalid JSON/);assert.equal(fs.readFileSync(path.join(f.cfg,'config.json'),'utf8'),'not JSON');assert.doesNotMatch(fs.readFileSync(f.calls,'utf8'),/fetch|service:/);
});


test('file absence never manufactures consent and explicit supported action remains prior to fill-only data',()=>{
 const opts={setupInputFile:'/synthetic/path'};applySetupInput(opts,{}, {daily_telemetry_enabled:true});assert.equal(Object.hasOwn(opts,'setupTelemetryConsent'),false);
 const retained={setupInputFile:'/synthetic/path',hostPassword:'explicit-supported-action'};applySetupInput(retained,{dashboard_password:'file-fill',daily_telemetry_enabled:'true'},{dashboard_password_hash:'retained-hash',daily_telemetry_enabled:false,daily_telemetry_consent_recorded_at:'2026-09-01'});assert.equal(retained.hostPassword,'explicit-supported-action');assert.equal(Object.hasOwn(retained,'setupTelemetryConsent'),false);
});

test('invalid UTF-8 or NUL source refuses before mutation without value disclosure',t=>{
 const f=fixture(t);for(const bytes of [Buffer.from(f.content.replace(f.password,f.password+'\0')),Buffer.concat([Buffer.from(f.content),Buffer.from([0xff])])]){fs.writeFileSync(f.file,bytes);const r=f.run(['--setup-input-file',f.file]);assert.equal(r.status,1);assert.match(r.stderr,/UTF-8 text without NULs/);assert.equal(r.stderr.includes(f.password),false);assert.equal(fs.existsSync(f.cfg),false);assert.doesNotMatch(fs.readFileSync(f.calls,'utf8'),/fetch|service:/);}
});

test('actual Ubuntu read-only JSON parser accepts null-bearing objects and rejects nonobject config',t=>{
 const f=fixture(t);fs.mkdirSync(f.cfg);const cfg=path.join(f.cfg,'config.json');fs.writeFileSync(cfg,JSON.stringify({display_name:'retained',default_browse_path:f.agent,dashboard_password_hash:'synthetic-hash',daily_telemetry_enabled:false,daily_telemetry_consent_recorded_at:'2026-09-01',optional:null}));const script=path.join(repo,'tool_scripts/oysterun_setup_input.sh');const run=()=>spawnSync('/bin/bash',['-c','uname(){ echo Linux; }; source "$1"; setup_input_validate "" "$2" "$3"','probe',script,String(process.getuid()),f.cfg],{env:clean,encoding:'utf8'});assert.equal(run().status,0);
 fs.writeFileSync(cfg,'[]');const invalid=run();assert.equal(invalid.status,1);assert.match(invalid.stderr,/invalid JSON/);assert.equal(fs.readFileSync(cfg,'utf8'),'[]');
});

test('consumed bytes changed after open are authoritative: invalid consent/root or missing credential refuses without protected writes',t=>{
 const f=fixture(t),nativeStat=fs.fstatSync;
 for(const changed of [f.content.replace('enabled=false','enabled=not-a-consent'),f.content.replace(f.agent,'relative-root'),f.content.replace(`dashboard_password=${f.password}\n`,'')]) {
  fs.writeFileSync(f.file,f.content);
  let changedOnce=false;
  fs.fstatSync=(fd,...args)=>{const result=nativeStat(fd,...args);if(!changedOnce){changedOnce=true;fs.writeFileSync(f.file,changed);}return result;};
  try {assert.throws(()=>readSetupInputFile({file:f.file,configDir:f.cfg}),/consent must be true or false|Browse Root must be absolute|Missing onboarding inputs: dashboard_password/);}
  finally {fs.fstatSync=nativeStat;}
  assert.equal(fs.existsSync(f.cfg),false);
 }
 assert.throws(()=>applySetupInput({setupInputFile:f.file},{daily_telemetry_enabled:'invalid'},{}),/consent must be true or false/);
});
test('pathname replacement cannot substitute new bytes for the already opened private snapshot',t=>{
 const f=fixture(t),nativeStat=fs.fstatSync;let replaced=false;
 fs.fstatSync=(fd,...args)=>{const result=nativeStat(fd,...args);if(!replaced){replaced=true;fs.renameSync(f.file,f.file+'.original');fs.writeFileSync(f.file,f.content.replace('enabled=false','enabled=invalid'),{mode:0o600});}return result;};
 try {const values=readSetupInputFile({file:f.file,configDir:f.cfg});assert.equal(values.daily_telemetry_enabled,'false');assert.equal(values.dashboard_password,f.password);}
 finally {fs.fstatSync=nativeStat;}
 assert.equal(fs.existsSync(f.cfg),false);
});
test('a public user cannot spoof the private root descriptor path with their own real anonymous pipe',t=>{
 const f=fixture(t),probe=path.join(f.root,'descriptor-probe.mjs');
 fs.writeFileSync(probe,`import fs from 'node:fs';import {readSetupInputFile} from ${JSON.stringify(new URL('./setup-input-file.mjs',import.meta.url).href)};Object.defineProperty(process,'platform',{value:'linux'});const stat=fs.fstatSync(3);try{readSetupInputFile({file:process.argv[2],configDir:process.argv[3]});process.exit(91);}catch(e){if(!e.message.includes('invoking-root anonymous read pipe'))throw e;console.log(JSON.stringify({refused:true,real_pipe:stat.isFIFO(),real_uid:stat.uid,caller_uid:process.getuid(),no_config:!fs.existsSync(process.argv[3])}));}`);
 const r=spawnSync('/bin/bash',['-c','env OYSTERUN_SETUP_INPUT_FD=3 "$1" "$2" "$3" "$4" 3< <(builtin printf "oysterun-root-setup-v1:%s\\n" "$5"; cat "$3")','probe',process.execPath,probe,f.file,f.cfg,String(process.getuid())],{env:clean,encoding:'utf8'});assert.equal(r.status,0,r.stderr);const receipt=JSON.parse(r.stdout);assert.equal(receipt.real_pipe,true);assert.equal(receipt.real_uid,process.getuid());assert.equal(receipt.refused,true);assert.equal(r.stdout.includes(f.password),false);assert.equal(fs.existsSync(f.cfg),false);
});


test('fresh setup native service boundary drops consumed root-input descriptor pointers',t=>{
 const f=fixture(t),inject=path.join(f.root,'consumed-root-pointers.mjs');
 // The real FILE parser completes before the official registration boundary.
 // Retain the internal descriptor markers there, as a consumed root handoff
 // does. Privileged pipe provenance is covered separately; network/native
 // service remain isolated stubs, with service environment keys only recorded.
 fs.writeFileSync(inject,`const original=global.fetch;global.fetch=(...args)=>{if(new URL(args[0]).pathname==='/api/device/register'){process.env.OYSTERUN_SETUP_INPUT_FD='3';process.env.OYSTERUN_SETUP_INPUT_NEXT_FD='4';}return original(...args);};`);
 const env={...f.env,NODE_OPTIONS:f.env.NODE_OPTIONS+` --import=${inject}`};
 const r=spawnSync(process.execPath,[path.join(repo,'host-service/setup.mjs'),'--release-setup','--setup-input-file',f.file],{env,detached:true,encoding:'utf8'});
 assert.equal(r.status,0,r.stdout+r.stderr);assert.equal((r.stdout+r.stderr).includes(f.password),false);
 const calls=fs.readFileSync(f.calls,'utf8');assert.match(calls,/service:install/);assert.match(calls,/service-input-fd: next:/);assert.doesNotMatch(calls,/service-input-fd:present|next:present/);
 const cfg=runtimeConfig(f);assert.equal(verifyDashboardPassword(f.password,cfg.dashboard_password_hash),true);assert.equal(cfg.daily_telemetry_enabled,false);assert.equal(calls.includes(f.password),false);
});
