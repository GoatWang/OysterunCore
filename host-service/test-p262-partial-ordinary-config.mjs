// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {hashDashboardPassword} from './dashboard-password.mjs';import {hostStoragePath} from './storage-layout.mjs';import {writeFakeCodexProvider} from './test-fixtures/fake-codex-provider.mjs';
const repo=fileURLToPath(new URL('..',import.meta.url));
function python3Path(){const found=String(process.env.PATH).split(':').filter(Boolean).map(d=>path.join(d,'python3')).find(p=>{try{fs.accessSync(p,fs.constants.X_OK);return true;}catch{return false;}});if(!found)throw new Error(`These PTY tests need python3, but it is not on PATH: ${process.env.PATH}`);return found;}
const python=String.raw`import os,pty,select,sys,json,errno
pid,fd=pty.fork()
if pid==0:os.execvpe(sys.argv[1],sys.argv[1:],os.environ)
buf='';sent=set()
while True:
 r,_,_=select.select([fd],[],[],.1)
 if r:
  try:data=os.read(fd,65536)
  except OSError as e:
   if e.errno!=errno.EIO:raise
   data=b''
  if data:
   os.write(1,data);buf+=data.decode(errors='replace')
   for key,answer in [('Name this Host [','\n'),('Default Browse Root [','\n'),('Change Host password?','n\n')]:
    if key in buf and key not in sent:os.write(fd,answer.encode());sent.add(key)
 done,status=os.waitpid(pid,os.WNOHANG)
 if done:
  while True:
   try:data=os.read(fd,65536)
   except OSError:break
   if not data:break
   os.write(1,data)
  sys.exit(os.waitstatus_to_exitcode(status))
`;
// P296 (1c0d71c26): dashboard_user no longer gates readiness, so this repairs a field that does.
test('actual onboard/setup repairs only missing default_browse_path without re-asking retained ordinary values',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-ordinary-config-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const cfg=path.join(root,'config'),browse=path.join(root,'agent'),home=path.join(root,'home'),calls=path.join(root,'calls'),preload=path.join(root,'boundaries.mjs'),service=path.join(root,'service.sh');for(const p of[cfg,browse,home])fs.mkdirSync(p);
 const original={port:49181,display_name:'retained ordinary name',dashboard_password_hash:hashDashboardPassword('isolated-ordinary-config-password'),daily_telemetry_enabled:false,daily_telemetry_consent_recorded_at:'2026-09-01T00:00:00.000Z',managed_endpoint:'https://h-offline-p262.tunnel.invalid',managed_tunnel_enabled:true,tunnel_provider:'frp',unrelated_fixture:'retain'};fs.writeFileSync(path.join(cfg,'config.json'),JSON.stringify(original));const identity={version:1,device_id:'offline-p262-host',host_id:'offline-p262-host',device_token:'offline-p262-credential',host_credential:'offline-p262-credential',registered_at:'2026-09-01T00:00:00.000Z',cloud_registration_state:'registered'};fs.writeFileSync(path.join(cfg,'cloud_identity.json'),JSON.stringify(identity));
 fs.writeFileSync(preload,`import fs from 'node:fs';import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const x=new EventEmitter();x.listen=()=>queueMicrotask(()=>x.emit('listening'));x.close=cb=>cb();return x};syncBuiltinESMExports();global.fetch=async(url,opt={})=>{const u=new URL(url);fs.appendFileSync(process.env.P262_CALLS,JSON.stringify({boundary:'fetch',path:u.pathname,method:opt.method||'GET'})+'\\n');if((opt.method||'GET')!=='GET')throw Error('unexpected external mutation');if(u.pathname==='/api/connectivity/host/route')return new Response(JSON.stringify({host_id:'offline-p262-host',healthy:true,status:'healthy',managed_endpoint:'https://h-offline-p262.tunnel.invalid'}));if(u.pathname==='/health')return new Response(JSON.stringify({device_id:'offline-p262-host',matrix_storage:{status:'ok'}}));throw Error('unexpected network route');};`);
 fs.writeFileSync(service,`#!/bin/sh\nprintf 'service:%s\\n' "$*" >> "$P262_CALLS"\ncase "$1" in\nstatus) printf '%s\\n' 'loaded=yes' 'pid=262' 'health=yes' 'url=http://localhost:49181';;\nrestart) printf '%s\\n' '{"status":"restart_scheduled","operation_id":"offline-partial-restart"}';;\nlifecycle-status) printf '%s\\n' '{"status":"restart_complete","operation_id":"offline-partial-restart","running":false,"blocking":false}';;\n*)exit 91;;\nesac\n`,{mode:0o700});
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('OYSTERUN_')));Object.assign(env,{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',NODE_ENV:'test',NODE_OPTIONS:`--import=${preload}`,OYSTERUN_CONFIG_DIR:cfg,OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH:path.join(cfg,'matrix/homeserver.db'),OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS:'',OYSTERUN_ONBOARD_RELEASE_SERVICE_SCRIPT:service,OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT:service,P262_CALLS:calls,OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT:service});
 const browseAnswer=python.replace("('Default Browse Root [','\\n')",`('Default Browse Root [',${JSON.stringify(browse+'\n')})`);assert.notEqual(browseAnswer,python);const r=spawnSync(python3Path(),['-c',browseAnswer,process.execPath,path.join(repo,'bin/oysterun.mjs'),'onboard','--channel','latest'],{env,encoding:'utf8'});const after=JSON.parse(fs.readFileSync(path.join(cfg,'config.json'))),afterId=JSON.parse(fs.readFileSync(path.join(cfg,'cloud_identity.json')));const output=r.stdout+r.stderr;const boundaryCalls=fs.readFileSync(calls,'utf8');if(process.env.P262_RECEIPT_DIR)fs.writeFileSync(path.join(process.env.P262_RECEIPT_DIR,'partial-ordinary-config.json'),JSON.stringify({exit:r.status,output,boundaryCalls,protected_fields_preserved:Object.entries(original).every(([k,v])=>JSON.stringify(after[k])===JSON.stringify(v)),identity_fields_preserved:Object.entries(identity).every(([k,v])=>afterId[k]===v),completed_default_browse_path:after.default_browse_path,scope:'actual canonical onboard + setup CLI in PTY; all external network/service/net-listen boundaries stubbed; synthetic isolated identity'}));assert.equal(r.status,0,output);assert.equal(after.default_browse_path,browse);for(const[k,v]of Object.entries(original))assert.deepEqual(after[k],v,k);for(const[k,v]of Object.entries(identity))assert.equal(afterId[k],v,k);assert.doesNotMatch(boundaryCalls,/register|"method":"POST"/);assert.match(output,/Default Browse Root \[/);assert.doesNotMatch(output,/Name this Host \[|Change Host password\?/);assert.match(boundaryCalls,/service:restart --restore-sessions/);
});

test('fresh setup EOF is nonzero before config, Cloud or service effects',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'p262-fresh-eof-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const home=path.join(root,'home'),cfg=path.join(root,'config'),calls=path.join(root,'calls'),preload=path.join(root,'boundaries.mjs');fs.mkdirSync(home);
 fs.writeFileSync(preload,`import fs from 'node:fs';import net from 'node:net';import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';net.createServer=()=>{const x=new EventEmitter();x.listen=()=>queueMicrotask(()=>x.emit('listening'));x.close=cb=>cb();return x};syncBuiltinESMExports();global.fetch=async()=>{fs.appendFileSync(process.env.P262_CALLS,'unexpected network\\n');throw Error('external boundary forbidden before input');};`);
 const service=path.join(root,'service.sh');fs.writeFileSync(service,`#!/bin/sh\nprintf 'unexpected service:%s\\n' "$*" >> "$P262_CALLS"\nexit 91\n`,{mode:0o700});
 const eofPython=python.replace("[('Name this Host [','\\n'),('Default Browse Root [','\\n'),('Change Host password?','n\\n')]","[('Name this Host [','\\x04')]");
 assert.notEqual(eofPython,python);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('OYSTERUN_')&&!k.startsWith('P262_')));Object.assign(env,{HOME:home,PATH:writeFakeCodexProvider(root)+':/usr/bin:/bin:/usr/sbin:/sbin',NODE_ENV:'test',NODE_OPTIONS:`--import=${preload}`,OYSTERUN_CONFIG_DIR:cfg,OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH:path.join(cfg,'matrix/homeserver.db'),OYSTERUN_SETUP_PROVIDER_FALLBACK_DIRS:'',P262_CALLS:calls,OYSTERUN_SETUP_RELEASE_SERVICE_SCRIPT:service});
 const r=spawnSync(python3Path(),['-c',eofPython,process.execPath,path.join(repo,'host-service/setup.mjs'),'--release-setup'],{env,encoding:'utf8'});const configFile=hostStoragePath(cfg,'config.json'),readStored=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{},stored={...readStored(configFile),...readStored(path.join(cfg,'credentials/dashboard.json'))};const receipt={exit:r.status,output:r.stdout+r.stderr,config_created:fs.existsSync(configFile),protected_config_present:Boolean(stored.device_token||stored.host_credential||stored.dashboard_password_hash||stored.daily_telemetry_consent_recorded_at),cloud_created:fs.existsSync(hostStoragePath(cfg,'cloud_identity.json')),external_calls:fs.existsSync(calls)?fs.readFileSync(calls,'utf8'):'',scope:'actual canonical setup CLI, true PTY Ctrl-D at first name prompt; synthetic HOME, forbidden external boundary'};if(process.env.P262_RECEIPT_DIR)fs.writeFileSync(path.join(process.env.P262_RECEIPT_DIR,'fresh-EOF.json'),JSON.stringify(receipt));assert.notEqual(r.status,0,receipt.output);assert.equal(receipt.protected_config_present,false);assert.equal(receipt.cloud_created,false);assert.equal(receipt.external_calls,'');assert.match(receipt.output,/input ended/);
});
